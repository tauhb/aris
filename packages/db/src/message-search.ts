// NC11/NC23a: tìm tin nhắn. message.blocks được mã hoá bằng khoá space nên không tìm bằng SQL: quét tin của các thread đọc
// được từ mới tới cũ theo từng đợt, giải mã rồi so chữ (bỏ dấu, không phân biệt hoa thường). Dừng khi đủ kết quả, hết tin
// hoặc hết ngân sách thời gian; còn tin chưa quét thì trả con trỏ để quét tiếp.
// Thread của người: bot và api của chính người tìm; thêm thread nhóm trong các space đã cho khi `groups`.
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { messageDecoder } from './messages.ts'
import { botGroup, message, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

// Một đợt đọc BATCH tin trong một giao dịch ngắn, trả kết nối rồi mới giải mã; giải mã quá SLICE_MS thì nhường event loop.
// Cả tiến trình chạy cùng lúc tối đa SEARCH_CONCURRENCY lượt, mỗi người một lượt.
const BATCH = 1_000, SLICE_MS = 5, BUDGET_MS = 1_000, SNIPPET = 300
export const SEARCH_CONCURRENCY = 3
const TS_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?[+-](\d{2})(?::(\d{2}))?$/

export class SearchCursorError extends Error { constructor() { super('cursor không hợp lệ.') } }

/** Bỏ dấu tiếng Việt, đ→d, chữ thường (giữ nguyên dấu câu). */
export const foldSearch = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()

export const encodeSearchCursor = (createdAtText: string, id: string) => Buffer.from(`${createdAtText}|${id}`).toString('base64url')

/** Ngày giờ có thật và múi giờ trong khoảng Postgres nhận: con trỏ sửa tay phải bị từ chối ở đây chứ không thành lỗi 500. */
function validTimestamp(ts: string) {
  const m = TS_RE.exec(ts)
  if (!m) return false
  const [y, mo, d, h, mi, sec] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number]
  const day = new Date(0)
  day.setUTCFullYear(y, mo - 1, d)
  return y > 0 && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d && h < 24 && mi < 60 && sec < 60 && Number(m[7]) <= 14 && Number(m[8] ?? 0) < 60
}

export function decodeSearchCursor(raw: string): { ts: string; id: string } {
  const s = Buffer.from(raw, 'base64url').toString('utf8')
  const i = s.indexOf('|')
  const ts = s.slice(0, i), id = s.slice(i + 1)
  if (i < 0 || !validTimestamp(ts) || !id || id.includes('\0')) throw new SearchCursorError()
  return { ts, id }
}

export interface MessageSearchHit { threadId: string; messageId: string; seq: number; kind: 'bot' | 'api' | 'group'; role: string; createdAt: string; snippet: string; at: string }

/** Giờ (ISO) của tin cuối đã xét, để người tìm biết đã quét lùi tới đâu. */
export const searchCursorTime = (cursor: string) => new Date(decodeSearchCursor(cursor).ts.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')).toISOString()

/** Cổng đồng thời, chung cho web và API công khai (một tiến trình). */
let running = 0
const waiting: Array<() => void> = []
const latest = new Map<string, { superseded: boolean; done: Promise<unknown> }>()

/** Chờ `p`, bỏ chờ khi yêu cầu bị huỷ. */
function until(p: Promise<unknown>, signal?: AbortSignal) {
  if (!signal) return p
  return new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    void p.then(() => { signal.removeEventListener('abort', stop); resolve() })
  })
}

async function takeSlot(signal?: AbortSignal) {
  if (running < SEARCH_CONCURRENCY) { running++; return }
  let wake!: () => void
  const turn = new Promise<void>((r) => { wake = r })
  waiting.push(wake)
  try { await until(turn, signal) } catch (e) {
    const i = waiting.indexOf(wake)
    if (i >= 0) waiting.splice(i, 1); else freeSlot()
    throw e
  }
}

/** Nhường thẳng chỗ cho người chờ đầu hàng. */
function freeSlot() {
  const next = waiting.shift()
  if (next) next(); else running--
}

/**
 * Mỗi người một lượt: lượt mới báo lượt đang chạy dừng sau đợt hiện tại rồi chờ nó trả lời. Gõ tiếp trên web không phải chờ cả
 * ngân sách, lượt cũ vẫn nhận kết quả kèm con trỏ đúng, và lượt nào cũng quét được ít nhất một đợt nên không ai bị bỏ đói.
 */
async function gated<T>(userId: string, signal: AbortSignal | undefined, run: (superseded: () => boolean) => Promise<T>): Promise<T> {
  const prev = latest.get(userId)
  if (prev) prev.superseded = true
  let finish!: () => void
  const me = { superseded: false, done: Promise.all([prev?.done, new Promise<void>((r) => { finish = r })]) as Promise<unknown> }
  latest.set(userId, me)
  try {
    if (prev) await until(prev.done, signal)
    await takeSlot(signal)
    try { return await run(() => me.superseded) } finally { freeSlot() }
  } finally {
    finish()
    if (latest.get(userId) === me) latest.delete(userId)
  }
}

/** `cursor` khác null nghĩa là còn tin cũ hơn chưa quét (kể cả khi `results` rỗng). `batch`, `budgetMs` chỉ để test đổi. */
export async function searchMessages(
  read: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>, master: Buffer,
  p: { userId: string; spaceIds: string[]; botId?: string; q: string; cursor?: string; groups: boolean; limit: number; signal?: AbortSignal; batch?: number; budgetMs?: number },
): Promise<{ results: MessageSearchHit[]; cursor: string | null }> {
  const started = performance.now()
  const batch = p.batch ?? BATCH, budget = p.budgetMs ?? BUDGET_MS
  const needle = foldSearch(p.q)
  let from = p.cursor ? decodeSearchCursor(p.cursor) : null
  return gated(p.userId, p.signal, async (superseded) => {
    const T = thread, M = message
    const results: MessageSearchHit[] = []
    const next = () => (from ? encodeSearchCursor(from.ts, from.id) : null)
    if (!p.spaceIds.length) return { results, cursor: null }
    for (;;) {
      // Một giao dịch cho một đợt: quyền (thread nào đọc được) tính lại mỗi đợt, kết nối trả về trước khi giải mã.
      const page = await read(async (tx) => {
        const mine = and(eq(T.userId, p.userId), inArray(T.kind, ['bot', 'api']), p.botId ? eq(T.botId, p.botId) : undefined)
        // Nhóm đã lưu trữ không mở được lịch sử nên không tìm trong đó.
        const liveGroup = and(eq(T.kind, 'group'), sql`exists (select 1 from ${botGroup} where ${botGroup.threadId} = ${T.id} and ${botGroup.archivedAt} is null)`)
        const scope = p.groups ? or(mine, liveGroup) : mine
        const threads = await tx.select({ id: T.id, kind: T.kind }).from(T).where(and(inArray(T.spaceId, p.spaceIds), scope))
        if (!threads.length) return null
        const rows = await tx.select({ row: M, at: sql<string>`${M.createdAt}::text` }).from(M)
          .where(and(inArray(M.threadId, threads.map((t) => t.id)), from ? sql`(${M.createdAt}, ${M.id}) < (${from.ts}::timestamptz, ${from.id})` : undefined))
          .orderBy(desc(M.createdAt), desc(M.id)).limit(batch)
        // Tin của một space dùng chung một khoá.
        const decoders = new Map<string, Awaited<ReturnType<typeof messageDecoder>>>()
        for (const spaceId of new Set(rows.map((r) => r.row.spaceId))) decoders.set(spaceId, await messageDecoder(tx, master, spaceId))
        return { rows, decoders, kindOf: new Map(threads.map((t) => [t.id, t.kind as 'bot' | 'api' | 'group'])) }
      })
      if (!page) return { results, cursor: null }
      const { rows, decoders, kindOf } = page
      const lastBatch = rows.length < batch
      let sliceStart = performance.now()
      for (const [i, { row: r, at: atText }] of rows.entries()) {
        if (performance.now() - sliceStart >= SLICE_MS) {
          await yieldLoop()
          sliceStart = performance.now()
          if (p.signal?.aborted) return { results, cursor: next() }
        }
        from = { ts: atText, id: r.id }
        const m = decoders.get(r.spaceId)!(r)
        if (!m) continue
        const text = m.blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n')
        const folded = foldSearch(text)
        const hit = folded.indexOf(needle)
        if (hit < 0) continue
        // Cắt theo code point (không để lại nửa cặp surrogate); mép bị cắt có "…" để trimSnippet và người đọc biết.
        const cps = Array.from(text)
        const hitCp = Array.from(folded.slice(0, hit)).length
        const start = Math.max(0, hitCp - 100), end = start + SNIPPET
        const snippet = `${start > 0 ? '…' : ''}${cps.slice(start, end).join('')}${end < cps.length ? '…' : ''}`
        const iso = r.createdAt.toISOString()
        results.push({ threadId: r.threadId, messageId: r.id, seq: r.seq, kind: kindOf.get(r.threadId) ?? 'bot', role: m.role, createdAt: iso, snippet, at: iso })
        if (results.length >= p.limit) return { results, cursor: lastBatch && i === rows.length - 1 ? null : next() }
      }
      if (lastBatch) return { results, cursor: null }
      await yieldLoop()
      if (p.signal?.aborted || superseded() || performance.now() - started >= budget) return { results, cursor: next() }
    }
  })
}
