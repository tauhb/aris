import type { GroupRouteT } from '@aris/contracts'
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm'
import { openJson, sealJson, unwrapSpaceKey } from './crypto.ts'
import type { Reaction, StoredMessage } from './messages.ts'
import { event, spaceKey, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type ProductEvent =
  | { type: 'thread.message.created'; message: StoredMessage }
  | { type: 'thread.message.updated'; message: StoredMessage }
  | { type: 'thread.progress'; runId: string; delta: string }
  | { type: 'run.started'; runId: string; botId?: string }
  | { type: 'run.completed'; runId: string; skipped?: true }
  | { type: 'run.cancelled'; runId: string }
  | { type: 'run.model_stuck'; runId: string; model: string; canSwitch: boolean }
  | { type: 'run.failed'; runId: string; error: string }
  | { type: 'run.cost'; runId: string; cost: { usd: number; tokens: number; estimated: boolean; unpriced: boolean; share: number | null; show: boolean } }
  | { type: 'message.reactions'; messageId: string; reactions: Reaction[] }
  | { type: 'memory.revised'; spaceId: string; scope: 'bot' | 'shared'; botId?: string; revision: number }
  | { type: 'open_work.changed'; botId: string }
  | { type: 'group.routed'; route: GroupRouteT }

export interface StoredEvent { seq: number; event: ProductEvent; createdAt: Date }

const aad = (id: string, spaceId: string) => `event:${id}:${spaceId}`

async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

function revive(e: ProductEvent): ProductEvent {
  if (e.type === 'thread.message.created' || e.type === 'thread.message.updated') return { ...e, message: { ...e.message, createdAt: new Date(e.message.createdAt), authorId: e.message.authorId ?? null, via: e.message.via ?? null } }
  return e
}

export async function appendEvent(tx: Tx, master: Buffer, input: { threadId: string; event: ProductEvent; runId?: string }): Promise<StoredEvent> {
  const [th] = await tx.update(thread).set({ nextEventSeq: sql`${thread.nextEventSeq} + 1` })
    .where(eq(thread.id, input.threadId)).returning({ id: thread.id, orgId: thread.orgId, spaceId: thread.spaceId, seq: sql<number>`${thread.nextEventSeq} - 1` })
  if (!th) throw new Error('không tìm thấy thread')
  const key = await keyFor(tx, master, th.spaceId)
  const id = crypto.randomUUID()
  const [row] = await tx.insert(event).values({
    id, orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, seq: Number(th.seq), type: input.event.type,
    payload: sealJson(key, input.event, aad(id, th.spaceId)), runId: input.runId ?? null,
  }).returning()
  await tx.execute(sql`select pg_notify('aris_events', ${th.id})`)
  return { seq: row.seq, event: input.event, createdAt: row.createdAt }
}

export async function listEvents(tx: Tx, master: Buffer, input: { threadId: string; afterSeq: number; limit?: number }): Promise<StoredEvent[]> {
  const [th] = await tx.select().from(thread).where(eq(thread.id, input.threadId))
  if (!th) return []
  const key = await keyFor(tx, master, th.spaceId)
  const rows = await tx.select().from(event)
    .where(and(eq(event.threadId, th.id), gt(event.seq, input.afterSeq)))
    .orderBy(asc(event.seq)).limit(Math.min(Math.max(input.limit ?? 200, 1), 500))
  return rows.map((r) => ({ seq: r.seq, createdAt: r.createdAt, event: revive(openJson<ProductEvent>(key, r.payload, aad(r.id, r.spaceId))) }))
}

/** Phần chữ bot đang viết dở của một run: nối các progress sau tin bot cuối của run đó (dùng khi tải lại giữa lượt). */
export async function draftOfRun(tx: Tx, master: Buffer, threadId: string, runId: string): Promise<string> {
  const [th] = await tx.select().from(thread).where(eq(thread.id, threadId))
  if (!th) return ''
  const key = await keyFor(tx, master, th.spaceId)
  const rows = await tx.select().from(event)
    .where(and(eq(event.threadId, th.id), eq(event.runId, runId), inArray(event.type, ['thread.progress', 'thread.message.created'])))
    .orderBy(asc(event.seq))
  let draft = ''
  for (const r of rows) {
    const e = openJson<ProductEvent>(key, r.payload, aad(r.id, r.spaceId))
    if (e.type === 'thread.progress') draft += e.delta
    else if (e.type === 'thread.message.created' && e.message.role === 'bot') draft = ''
  }
  return draft
}
