import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRoutine, newWrappedSpaceKey, runMigrations, schema, WATCH_ONLY_TEXT, type Db } from '@aris/db'
import { isWatchCall, WatchTools } from '../../src/watch/tools.ts'
import { privateSession } from '../../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, tools: WatchTools
const watching = new Set<string>()
let seq = 0

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  for (const [id, email] of [['u1', 'chu@x.vn'], ['u2', 'lan@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: email! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  // Bot của chủ u1; Theo dõi do u2 (Lan) đặt: mục phải thuộc Lan.
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  tools = new WatchTools({ db, isWatchRun: (id) => watching.has(id) })
}, 120_000)
afterAll(async () => { await end?.(); await t?.drop() })

/** Một lượt Theo dõi của Lan: routine kind watch_account + run + routine_run. */
async function watchRun(kind: 'watch_account' | 'routine' = 'watch_account') {
  const n = ++seq
  const r = await db.transaction((tx) => createRoutine(tx, master, {
    spaceId: 's1', botId: 'b1', name: `Theo dõi ${n}`, instruction: 'Xem thư', trigger: { kind: 'schedule', every: 'hour' }, createdBy: 'user:u2', kind,
  }))
  const runId = `wr${n}`
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: r.id, runId, scheduledFor: new Date(), trigger: 'schedule', status: 'running' })
  watching.add(runId)
  return { runId, routineId: r.id }
}
const call = (runId: string | undefined, args: Record<string, unknown>) =>
  tools.handleCall('space:s1', { type: 'computer.call', callId: `c${++seq}`, botId: 'b1', session: privateSession('b1'), runId, tool: 'watch.report' as never, args })

test('isWatchCall', () => { expect(isWatchCall('watch.report')).toBe(true); expect(isWatchCall('routine.skip')).toBe(false) })

test('ngoài lượt Theo dõi: WATCH_ONLY_TEXT, không ghi gì', async () => {
  const r1 = await call(undefined, { title: 'a', summary: 'b' })
  expect(r1).toMatchObject({ ok: false, text: WATCH_ONLY_TEXT })
  const r2 = await call('khong-co-run', { title: 'a', summary: 'b' })
  expect(r2).toMatchObject({ ok: false, text: WATCH_ONLY_TEXT })
  const w = await watchRun(); watching.delete(w.runId)
  expect(await call(w.runId, { title: 'a', summary: 'b' })).toMatchObject({ ok: false, text: WATCH_ONLY_TEXT })
  expect(await db.select().from(schema.watchItem).where(eq(schema.watchItem.runId, w.runId))).toHaveLength(0)
})

test('ghi mục cho người của routine (không phải chủ bot), tối đa 5 mỗi lượt', async () => {
  const w = await watchRun()
  const r = await call(w.runId, { title: 'Thư gấp từ khách', summary: 'Khách hỏi báo giá' })
  expect(r).toMatchObject({ ok: true, text: 'Đã ghi mục Theo dõi.' })
  const [it] = await db.select().from(schema.watchItem).where(eq(schema.watchItem.runId, w.runId))
  expect(it).toMatchObject({ userId: 'u2', orgId: 'o1', spaceId: 's1', botId: 'b1', routineId: w.routineId, urgent: false, title: 'Thư gấp từ khách' })
  for (let i = 0; i < 4; i++) expect((await call(w.runId, { title: `m${i}`, summary: 's' })).ok).toBe(true)
  const sixth = await call(w.runId, { title: 'm6', summary: 's' })
  expect(sixth).toMatchObject({ ok: false, text: 'Đã báo đủ 5 mục trong lượt này.' })
  expect(await db.select().from(schema.watchItem).where(eq(schema.watchItem.runId, w.runId))).toHaveLength(5)
})

test('tiêu đề hoặc tóm tắt rỗng bị từ chối', async () => {
  const w = await watchRun()
  expect((await call(w.runId, { title: '   ', summary: 'x' })).ok).toBe(false)
  expect((await call(w.runId, { title: 'x', summary: '' })).ok).toBe(false)
  expect((await call(w.runId, {})).ok).toBe(false)
  expect(await db.select().from(schema.watchItem).where(eq(schema.watchItem.runId, w.runId))).toHaveLength(0)
})

test('urgent: tạo thông báo today.watch_urgent cho đúng người, link Hôm nay', async () => {
  const w = await watchRun()
  expect((await call(w.runId, { title: 'Hợp đồng sắp hết hạn', summary: 'Cần ký trong 3 giờ', urgent: true })).ok).toBe(true)
  const [it] = await db.select().from(schema.watchItem).where(eq(schema.watchItem.runId, w.runId))
  expect(it!.urgent).toBe(true)
  const ns = await db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, `watch:${it!.id}`))
  expect(ns).toHaveLength(1)
  expect(ns[0]).toMatchObject({ userId: 'u2', type: 'today.watch_urgent', title: 'Hợp đồng sắp hết hạn', body: 'Cần ký trong 3 giờ', link: '/app/today' })
  // Không gấp thì không có thông báo.
  const w2 = await watchRun()
  await call(w2.runId, { title: 'Thường', summary: 'x' })
  const [it2] = await db.select().from(schema.watchItem).where(eq(schema.watchItem.runId, w2.runId))
  expect(await db.select().from(schema.notification).where(eq(schema.notification.dedupeKey, `watch:${it2!.id}`))).toHaveLength(0)
})
