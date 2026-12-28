import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { schema, type Db } from '@aris/db'
import type { ComputerHub } from './hub.ts'
import type { ComputerProvider } from './provider.ts'

const sleep = (ms: number) => new Promise<void>((r) => { if (ms > 0) setTimeout(r, ms).unref(); else r() })

/**
 * Lúc runtime khởi động: đối chiếu máy thật (provider) với DB.
 * Chỉ động vào máy provider báo (Docker: container nhãn aris.computer).
 */
export async function reconcile(o: { db: Db; provider: ComputerProvider; hub: Pick<ComputerHub, 'online'>; graceMs?: number; signal?: AbortSignal }) {
  const c = schema.computer
  const live = await o.provider.running()
  const known = new Set(live.length ? (await o.db.select({ id: c.id }).from(c).where(inArray(c.id, live.map((l) => l.computerId)))).map((r) => r.id) : [])
  for (const l of live) {
    if (known.has(l.computerId)) continue
    try { await o.provider.stop(l.computerId) } catch (e) { console.error(`xoá máy mồ côi ${l.computerId}:`, (e as Error).message) }
  }
  try { await o.provider.prune?.() } catch (e) { console.error('dọn mạng mồ côi:', (e as Error).message) }
  // Máy ngoài không do provider quản: bỏ qua.
  const was = await o.db.select({ id: c.id }).from(c).where(and(inArray(c.state, ['running', 'starting']), ne(c.provider, 'external')))
  await sleep(o.graceMs ?? 30_000)
  if (o.signal?.aborted) return
  for (const { id } of was) {
    if (o.hub.online(id)) continue
    const [r] = await o.db.select({ state: c.state }).from(c).where(eq(c.id, id))
    if (r?.state !== 'running' && r?.state !== 'starting') continue
    try { await o.provider.stop(id) } catch (e) { console.error(`dừng máy mất kết nối ${id}:`, (e as Error).message) }
    // Runtime tự dừng máy (nó vừa chết hoặc cả host khởi động lại), máy tự bật khi bot cần: không ghi mốc để khỏi báo mọi chủ bot.
    // Máy đã mất từ trước và đang được bật lại dở thì giữ mốc cũ.
    await o.db.update(c).set({ state: 'stopped', stoppedReason: 'lost', lostAt: sql`case when ${c.stoppedReason} = 'lost' then ${c.lostAt} end`, ramMb: null }).where(and(eq(c.id, id), inArray(c.state, ['running', 'starting'])))
  }
  // Stack tắt êm đã ghi stopped/lost nên `was` không có máy này; container vẫn sống mà không nối lại thì dừng.
  // Đọc lại trạng thái sau thời gian chờ: máy vừa được bật lại thì để yên.
  for (const l of live) {
    if (!known.has(l.computerId) || o.hub.online(l.computerId)) continue
    const [r] = await o.db.select({ state: c.state }).from(c).where(eq(c.id, l.computerId))
    if (r?.state !== 'stopped') continue
    try { await o.provider.stop(l.computerId) } catch (e) { console.error(`dừng máy không nối lại ${l.computerId}:`, (e as Error).message) }
  }
  await o.db.update(c).set({ state: 'stopped' }).where(eq(c.state, 'error'))
}
