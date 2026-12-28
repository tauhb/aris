import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRoutine, newWrappedSpaceKey, runMigrations, schema, TURN_LIMIT_MARK, WATCH_RECONNECT_TITLE, type Db } from '@aris/db'
import { Scheduler } from '../../src/routines/scheduler.ts'
import type { PromptInput } from '../../src/supervisor.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let nBot = 0

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.connector).values({ id: 'cn-gmail', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
})
afterAll(async () => { await end(); await t?.drop() })

async function setup(o: { kind: 'routine' | 'watch_account'; gmail: boolean; maxTurns?: number }) {
  const botId = `sw${++nBot}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: `th-${botId}`, orgId: 'o1', spaceId: 's1', botId })
  // Kết nối thuộc về người, không về bot: dọn trước để ca "không có" không dính ca trước.
  await db.delete(schema.connection)
  if (o.gmail) await db.insert(schema.connection).values({ id: `c-${botId}`, orgId: 'o1', connectorId: 'cn-gmail', userId: 'u1', accountLabel: 'u1@x.vn' }).onConflictDoNothing()
  const now = new Date('2026-11-29T10:00:00Z')
  const r = await db.transaction((tx) => createRoutine(tx, master, {
    spaceId: 's1', botId, name: 'Theo dõi thư', instruction: 'Xem thư mới', trigger: { kind: 'schedule', every: 'hour' }, createdBy: 'user:u1', now, kind: o.kind, ...(o.maxTurns ? { maxTurns: o.maxTurns } : {}),
  }))
  const clock = { now }
  const prompts: PromptInput[] = []
  const calls: string[] = []
  let finish: (runId: string, status: 'completed' | 'failed' | 'cancelled', error?: string) => Promise<void> = async () => {}
  const projector: any = {
    onFinish: (fn: typeof finish) => { finish = fn },
    holdText: (id: string) => calls.push(`hold:${id}`), skipRun: (id: string) => calls.push(`skip:${id}`),
    postSystem: async () => {}, postText: async () => {}, failRun: async () => {},
  }
  const scheduler = new Scheduler({ db, master, projector, now: () => clock.now, supervisor: { prompt: async (p) => { prompts.push(p) } } })
  const step = async () => {
    const [row] = await db.select().from(schema.routine).where(eq(schema.routine.id, r.id))
    clock.now = new Date(row!.nextRunAt!.getTime() + 1_000)
    await scheduler.tick()
  }
  const runs = () => db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, r.id))
  return { routineId: r.id, scheduler, prompts, calls, step, runs, finish: (id: string, s: 'completed' | 'failed' | 'cancelled', e?: string) => finish(id, s, e) }
}

test('Theo dõi có Gmail ok: trần lượt, prompt Theo dõi, giữ chữ, không đăng thẻ', async () => {
  const w = await setup({ kind: 'watch_account', gmail: true })
  await w.step()
  const [rr] = await w.runs()
  expect(rr).toMatchObject({ status: 'running' })
  const [run] = await db.select().from(schema.run).where(eq(schema.run.id, rr!.runId!))
  expect(run!.maxModelCalls).toBe(3)
  expect(w.prompts).toHaveLength(1)
  expect(w.prompts[0]!.text).toContain('lượt Theo dõi')
  expect(w.prompts[0]!.text).toContain('tối đa 3 lượt model')
  expect(w.prompts[0]!.onStart).toBeUndefined()
  // Bridge chỉ để bot thấy bốn tool của Theo dõi theo cờ này.
  expect(w.prompts[0]!.toolset).toBe('watch')
  expect(w.calls).toEqual([`hold:${rr!.runId}`, `skip:${rr!.runId}`])
  expect(w.scheduler.isWatchRun(rr!.runId!)).toBe(true)
  await w.finish(rr!.runId!, 'completed')
  expect(w.scheduler.isWatchRun(rr!.runId!)).toBe(false)
})

test('maxTurns của routine được dùng làm trần', async () => {
  const w = await setup({ kind: 'watch_account', gmail: true, maxTurns: 5 })
  await w.step()
  const [rr] = await w.runs()
  const [run] = await db.select().from(schema.run).where(eq(schema.run.id, rr!.runId!))
  expect(run!.maxModelCalls).toBe(5)
})

test('Không có Gmail/Lịch ok: bỏ lượt, một mục nối lại mỗi ngày', async () => {
  const w = await setup({ kind: 'watch_account', gmail: false })
  await w.step()
  let runs = await w.runs()
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({ status: 'skipped', note: 'cần nối lại Google' })
  expect(w.prompts).toHaveLength(0)
  await w.step()
  runs = await w.runs()
  expect(runs).toHaveLength(2)
  const items = await db.select().from(schema.watchItem).where(eq(schema.watchItem.routineId, w.routineId))
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ title: WATCH_RECONNECT_TITLE, runId: null, urgent: false })
})

test('Lượt hết lượt model: done, failCount giữ nguyên', async () => {
  const w = await setup({ kind: 'watch_account', gmail: true })
  await w.step()
  const [rr] = await w.runs()
  await w.finish(rr!.runId!, 'failed', `gateway: ${TURN_LIMIT_MARK} đã hết lượt`)
  const [after] = await w.runs()
  expect(after).toMatchObject({ status: 'done', note: 'hết lượt model' })
  const [r] = await db.select().from(schema.routine).where(eq(schema.routine.id, w.routineId))
  expect(r!.failCount).toBe(0)
})

test('Routine thường không đổi: có onStart, không trần lượt', async () => {
  const w = await setup({ kind: 'routine', gmail: false })
  await w.step()
  const [rr] = await w.runs()
  const [run] = await db.select().from(schema.run).where(eq(schema.run.id, rr!.runId!))
  expect(run!.maxModelCalls).toBeNull()
  expect(w.prompts[0]!.onStart).toBeTypeOf('function')
  expect(w.prompts[0]!.toolset).toBeUndefined()
  expect(w.prompts[0]!.text).not.toContain('lượt Theo dõi')
  expect(w.calls).toEqual([])
  expect(w.scheduler.isWatchRun(rr!.runId!)).toBe(false)
})

test('Chạy ngay Theo dõi không có Google: PRECONDITION, không ghi lượt, không có mục nối lại', async () => {
  const w = await setup({ kind: 'watch_account', gmail: false })
  await expect(w.scheduler.runNow(w.routineId, 'u1')).rejects.toMatchObject({ code: 'PRECONDITION' })
  expect(await w.runs()).toHaveLength(0)
  expect(await db.select().from(schema.watchItem).where(eq(schema.watchItem.routineId, w.routineId))).toHaveLength(0)
  expect(w.prompts).toHaveLength(0)
})

test('M7: resume() lượt Theo dõi lấy mốc "mới sau" từ lần Theo dõi trước, không phải chính lượt này', async () => {
  const w = await setup({ kind: 'watch_account', gmail: true })
  await w.step()
  const [first] = await w.runs()
  await w.finish(first!.runId!, 'completed')
  await w.step()
  const rows = await w.runs()
  const second = rows.find((r) => r.id !== first!.id)!
  const firstAt = (await db.select().from(schema.routineRun).where(eq(schema.routineRun.id, first!.id)))[0]!.startedAt!
  const hhmmOf = (d: Date) => new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Ho_Chi_Minh' }).format(d)
  expect(hhmmOf(firstAt)).not.toBe(hhmmOf(second.scheduledFor))
  const before = w.prompts.length
  await w.scheduler.resume()
  const text = w.prompts.at(-1)!.text
  expect(w.prompts.length).toBeGreaterThan(before)
  expect(w.prompts.at(-1)!.toolset).toBe('watch')
  const since = text.match(/Chỉ báo thứ mới sau ([^.\n]*)\./)?.[1] ?? ''
  expect(since).toContain(hhmmOf(firstAt))
  expect(since).not.toContain(hhmmOf(second.scheduledFor))
})
