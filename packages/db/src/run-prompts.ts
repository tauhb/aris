import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import { keyFor } from './approvals.ts'
import { open, seal } from './crypto.ts'
import { neverParked } from './parked.ts'
import { run, runPrompt, thread } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

/** Điểm trong phiên mà lượt đỗ giữa chừng phải thấy lại đúng mới được làm tiếp. */
export interface ResumePoint { segment: number; seq: number; hash: string }
export interface StoredPrompt { resume?: ResumePoint; text: string; files?: Array<{ id: string; name: string }>; /** Bộ tool của lượt lúc đỗ vì tiền. */ toolset?: 'watch' | 'workflow' }

const aad = (id: string, spaceId: string) => `run_prompt:${id}:${spaceId}`
/** Lượt của người (web, kênh chế độ Thành viên, phòng, API) và lượt hẹn lời hứa (GĐ 4). Routine, việc giao, nhóm và workflow có đường nối lại riêng. */
const USER_TRIGGERS = ['user', 'room', 'api', 'promise_check']

/** Thay mọi lời đã lưu của lượt bằng một lời (đường hệ thống: lượt đỗ vì tiền đã từng chạy nên hàm `aris_save_run_prompt` không nhận). */
export async function replaceRunPrompt(tx: Tx, master: Buffer, p: { runId: string; orgId: string; spaceId: string; prompt: StoredPrompt }): Promise<void> {
  const id = crypto.randomUUID()
  const payload = seal(await keyFor(tx, master, p.spaceId), JSON.stringify(p.prompt), aad(id, p.spaceId))
  await tx.delete(runPrompt).where(eq(runPrompt.runId, p.runId))
  await tx.insert(runPrompt).values({ id, orgId: p.orgId, spaceId: p.spaceId, runId: p.runId, seq: 1, payload })
}

/**
 * Gọi trong transaction tạo lượt, bằng quyền của người gửi (`withTenant`). Ghi qua hàm `aris_save_run_prompt` vì `aris_app` không có quyền trên bảng;
 * hàm chỉ ghi cho lượt chưa từng bắt đầu ở thread của chính người gọi.
 */
export async function saveRunPrompt(tx: Tx, master: Buffer, p: { runId: string; spaceId: string; prompt: StoredPrompt }): Promise<void> {
  const id = crypto.randomUUID()
  const payload = seal(await keyFor(tx, master, p.spaceId), JSON.stringify(p.prompt), aad(id, p.spaceId))
  await tx.execute(sql`select aris_save_run_prompt(${id}, ${p.runId}, ${payload})`)
}

/** Lời đã lưu của một lượt đỗ vì tiền (một dòng). null: không còn. */
export async function readRunPrompt(tx: Tx, master: Buffer, runId: string): Promise<StoredPrompt | null> {
  const [p] = await tx.select().from(runPrompt).where(eq(runPrompt.runId, runId)).orderBy(desc(runPrompt.seq)).limit(1)
  if (!p) return null
  return JSON.parse(open(await keyFor(tx, master, p.spaceId), p.payload, aad(p.id, p.spaceId))) as StoredPrompt
}

/** Thêm một lời vào cuối các lời đã lưu của lượt (đường hệ thống). Lời y hệt còn đó (API tự lưu khi lượt chưa chạy) thì thôi. Trả id của lời. */
export async function addRunPrompt(tx: Tx, master: Buffer, p: { runId: string; orgId: string; spaceId: string; prompt: StoredPrompt }): Promise<string> {
  const key = await keyFor(tx, master, p.spaceId)
  const rows = await tx.select().from(runPrompt).where(eq(runPrompt.runId, p.runId)).orderBy(asc(runPrompt.seq))
  const same = (x: StoredPrompt) => JSON.stringify([x.text, (x.files ?? []).map((f) => f.id)])
  const saved = rows.find((r) => same(JSON.parse(open(key, r.payload, aad(r.id, p.spaceId)))) === same(p.prompt))
  if (saved) return saved.id
  const id = crypto.randomUUID()
  await tx.insert(runPrompt).values({ id, orgId: p.orgId, spaceId: p.spaceId, runId: p.runId, seq: (rows.at(-1)?.seq ?? 0) + 1, payload: seal(key, JSON.stringify(p.prompt), aad(id, p.spaceId)) })
  return id
}

/** Bỏ các lời đã vào phiên của bot. */
export async function dropReadPrompts(tx: Db | Tx, runId: string, ids: string[]): Promise<void> {
  await tx.delete(runPrompt).where(and(eq(runPrompt.runId, runId), inArray(runPrompt.id, ids)))
}

/** Mọi lời đã lưu của một lượt theo thứ tự, gộp thành một: lời gốc rồi các tin người gửi thêm khi lượt còn `queued`. `before`: bỏ tin tới sau mốc. null: không còn. */
export async function readAllRunPrompts(tx: Tx, master: Buffer, runId: string, before?: Date): Promise<StoredPrompt | null> {
  const rows = await tx.select().from(runPrompt).where(and(eq(runPrompt.runId, runId), before ? lt(runPrompt.createdAt, before) : undefined)).orderBy(asc(runPrompt.seq))
  if (!rows.length) return null
  const key = await keyFor(tx, master, rows[0]!.spaceId)
  const all = rows.map((p) => JSON.parse(open(key, p.payload, aad(p.id, p.spaceId))) as StoredPrompt)
  return { text: all.map((p) => p.text).join('\n\n'), files: all.flatMap((p) => p.files ?? []) }
}

export async function dropRunPrompts(tx: Db | Tx, runId: string): Promise<void> {
  await tx.delete(runPrompt).where(eq(runPrompt.runId, runId))
}

/** Dọn lời nhắn của lượt đã kết thúc ngoài đường projector (bấm Dừng ở API, huỷ từ workflow). */
export async function pruneRunPrompts(tx: Db | Tx): Promise<void> {
  await tx.execute(sql`delete from run_prompt p using run r where r.id = p.run_id and r.status in ('completed', 'failed', 'cancelled')`)
}

export interface PendingUserRun {
  runId: string; botId: string; threadId: string
  /** Rỗng: không còn lời nhắn để gửi lại. */
  prompts: StoredPrompt[]
}

/**
 * Lượt của người chưa bắt đầu (`waiting` hay `queued`), tạo trước `before`: lượt `queued` (đang giữ phiên) trước, rồi theo lúc tạo; nhiều tin của một lượt theo seq.
 * Bỏ lượt từng đỗ: lượt đó đã chạy một phần và do đường nối lại lượt đỗ lo.
 */
export async function pendingRunPrompts(tx: Tx, master: Buffer, before: Date): Promise<PendingUserRun[]> {
  const runs = await tx.select({ runId: run.id, botId: run.botId, threadId: run.threadId, spaceId: run.spaceId }).from(run).innerJoin(thread, eq(thread.id, run.threadId))
    .where(and(inArray(run.status, ['waiting', 'queued']), inArray(run.trigger, USER_TRIGGERS), inArray(thread.kind, ['bot', 'room', 'api', 'work', 'sealed']), lt(run.createdAt, before), neverParked()))
    .orderBy(desc(sql`${run.status} = 'queued'`), asc(run.createdAt), asc(run.id))
  const out: PendingUserRun[] = []
  for (const { spaceId, ...r } of runs) {
    const rows = await tx.select().from(runPrompt).where(and(eq(runPrompt.runId, r.runId), lt(runPrompt.createdAt, before))).orderBy(asc(runPrompt.seq))
    // Một dòng không giải mã được chỉ làm hỏng lượt của nó, không chặn lượt của người khác.
    let prompts: StoredPrompt[] = []
    try {
      const key = rows.length ? await keyFor(tx, master, spaceId) : undefined
      prompts = rows.map((x) => JSON.parse(open(key!, x.payload, aad(x.id, spaceId))) as StoredPrompt)
    } catch (e) { console.error(`[run_prompt] không đọc được lời nhắn của lượt ${r.runId}:`, (e as Error).message) }
    out.push({ ...r, prompts })
  }
  return out
}
