import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm'
import { openJson, sealJson, unwrapSpaceKey } from './crypto.ts'
import { computer, computerEvent, spaceKey } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type ComputerEventKind = 'navigate' | 'snapshot' | 'act' | 'input' | 'observe' | 'launch' | 'human' | 'hint' | 'need' | 'secret' | 'screen.closed' | 'fallback' | 'approval'
  | 'teach.start' | 'teach.step' | 'teach.note' | 'teach.stop'
export interface ComputerEventRow { id: string; seq: number; kind: ComputerEventKind; data: unknown; frameFileId: string | null; runId: string | null; createdAt: Date }

const aad = (id: string, spaceId: string) => `computer_event:${id}:${spaceId}`

async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

/** Ghi một thao tác của bot trên máy; seq tăng dần theo bot. */
export async function recordComputerEvent(tx: Tx, master: Buffer, input: { computerId: string; botId: string; runId?: string | null; kind: ComputerEventKind; data: unknown; frameFileId?: string | null }): Promise<{ id: string; seq: number }> {
  const [c] = await tx.select({ orgId: computer.orgId, spaceId: computer.spaceId }).from(computer).where(eq(computer.id, input.computerId))
  if (!c) throw new Error('không tìm thấy máy')
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`computer_event:${input.botId}`}))`)
  const [m] = await tx.select({ seq: sql<number>`coalesce(max(${computerEvent.seq}), 0)` }).from(computerEvent).where(eq(computerEvent.botId, input.botId))
  const key = await keyFor(tx, master, c.spaceId)
  const id = crypto.randomUUID()
  const seq = Number(m?.seq ?? 0) + 1
  await tx.insert(computerEvent).values({
    id, orgId: c.orgId, spaceId: c.spaceId, computerId: input.computerId, botId: input.botId, runId: input.runId ?? null,
    seq, kind: input.kind, data: sealJson(key, input.data, aad(id, c.spaceId)), frameFileId: input.frameFileId ?? null,
  })
  return { id, seq }
}

export async function listComputerEvents(tx: Tx, master: Buffer, input: { botId: string; afterSeq?: number; limit?: number; kinds?: ComputerEventKind[] }): Promise<ComputerEventRow[]> {
  const rows = await tx.select().from(computerEvent)
    .where(and(eq(computerEvent.botId, input.botId), gt(computerEvent.seq, input.afterSeq ?? 0), input.kinds ? inArray(computerEvent.kind, input.kinds) : undefined))
    .orderBy(asc(computerEvent.seq)).limit(Math.min(Math.max(input.limit ?? 200, 1), 1000))
  const keys = new Map<string, Buffer>()
  const out: ComputerEventRow[] = []
  for (const r of rows) {
    if (!keys.has(r.spaceId)) keys.set(r.spaceId, await keyFor(tx, master, r.spaceId))
    out.push({ id: r.id, seq: r.seq, kind: r.kind as ComputerEventKind, data: openJson(keys.get(r.spaceId)!, r.data, aad(r.id, r.spaceId)), frameFileId: r.frameFileId, runId: r.runId, createdAt: r.createdAt })
  }
  return out
}
