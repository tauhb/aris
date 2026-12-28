// Dừng và gửi tin ở mức DB (runtime giả): thứ tự khoá giữa hai bên, và thứ tự tin khi phiên còn lượt xếp hàng.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { createDb, schema } from '@aris/db'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { sendMessage, type SendInput, type UserCtx } from '../src/send.ts'
import { stopThread } from '../src/stop.ts'
import type { createNoopRuntime } from '../src/runtime-client.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway, a: ReturnType<typeof rpcClient>, ctx: UserCtx, spaceId: string, credId: string, n = 0

beforeAll(async () => {
  mock = await startMockGateway()
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('minhanh@anphat.vn', 'Trần Minh Anh'))
  credId = (await a.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })).id
  spaceId = (await a.spaces.create({ name: 'Việc' })).id
  const [{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  const userId = (await a.me.get()).user.id
  ctx = { deps: api.deps, tenant: { userId, orgId }, user: { id: userId } }
}, 120_000)
afterAll(async () => { await api?.close(); await mock?.close() })

const mkBot = async () => {
  const id = (await a.bots.create({ spaceId, name: `Bot ${++n}` })).id
  await a.bots.update({ id, patch: { modelProvider: credId, modelId: 'mock-a' } })
  return id
}
const say = (botId: string, text: string, o: Partial<SendInput> = {}) => sendMessage(ctx, { botId, text, clientNonce: `${text}-${++n}`, ...o })
const run = async (id: string) => (await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const set = (id: string, v: Partial<typeof schema.run.$inferInsert>) => api.deps.systemDb.update(schema.run).set(v).where(eq(schema.run.id, id))

test('Dừng và tin lái cùng lúc khi còn lượt chờ: không khoá chéo nhau, cả hai cùng xong', async () => {
  const botId = await mkBot()
  const active = await say(botId, 'việc đang chạy')
  await set(active.runId, { status: 'running', quiet: true })
  // Lượt người xếp sau lượt của chỗ khác: Dừng phải huỷ nó, nên giữ hàng này thì Dừng dừng lại khi đang giữ lượt đang chạy.
  const { id: _id, ...base } = await run(active.runId)
  const waitingId = `cho-${++n}`
  await api.deps.systemDb.insert(schema.run).values({ ...base, id: waitingId, status: 'waiting', quiet: false, endReason: null })
  const { pool } = createDb(api.deps.env.databaseUrl, 1)
  const held = await pool.connect()
  const blocked = async (count: number) => {
    for (const end = Date.now() + 10_000; Date.now() < end;) {
      const r = await pool2.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")
      if (r.rows[0].n >= count) return
      await new Promise((ok) => setTimeout(ok, 20))
    }
    throw new Error(`không đủ ${count} phiên chờ khoá`)
  }
  const { pool: pool2 } = createDb(api.deps.env.databaseUrl, 1)
  try {
    await held.query('begin')
    await held.query('select id from run where id = $1 for update', [waitingId])
    const stopping = stopThread(ctx, botId, null)
    await blocked(1)
    // Tin gửi lúc Dừng chưa commit: chưa thấy dấu Dừng.
    const steering = say(botId, 'chen vào')
    await blocked(2)
    await held.query('commit')
    const [s, m] = await Promise.allSettled([stopping, steering])
    expect([s, m].map((x) => (x.status === 'rejected' ? String((x.reason as { cause?: Error }).cause?.message ?? x.reason) : 'xong'))).toEqual(['xong', 'xong'])
  } finally { await held.query('rollback'); held.release(); await pool.end(); await pool2.end() }
}, 60_000)

test('A đã xong mà B còn chờ: tin C xếp sau B, không chạy vượt', async () => {
  const botId = await mkBot()
  const first = await say(botId, 'việc A')
  await set(first.runId, { status: 'running', endReason: 'stopped' })
  const b = await say(botId, 'việc B')
  await set(first.runId, { status: 'completed' })
  expect((await run(b.runId)).status).toBe('waiting')
  const c = await say(botId, 'việc C')
  expect(c.mode).toBe('followup')
  expect((await run(c.runId)).status).toBe('waiting')
  expect((api.deps.runtime as ReturnType<typeof createNoopRuntime>).calls.at(-1)).toMatchObject(['prompt', { runId: c.runId, mode: 'queue' }])
})

test('có lượt của người đang chờ: tin mới không lái vào lượt đang chạy', async () => {
  const botId = await mkBot()
  const first = await say(botId, 'việc 1')
  await set(first.runId, { status: 'running', endReason: 'stopped' })
  const b = await say(botId, 'việc 2')
  await set(first.runId, { endReason: null })
  const c = await say(botId, 'việc 3')
  expect(c.mode).toBe('followup')
  expect(c.runId).not.toBe(first.runId)
  expect(c.runId).not.toBe(b.runId)
  expect((await run(c.runId)).status).toBe('waiting')
})

test('lượt chờ của chỗ khác (Slack) không đổi cách tin web và tin Slack đi', async () => {
  const botId = await mkBot()
  const member = { channelId: 'ch1', externalUserId: 'U9', channelThreadId: 't1' }
  const web = await say(botId, 'việc web')
  await set(web.runId, { status: 'running' })
  const slack = await say(botId, 'việc slack', { via: 'slack', member })
  expect((await run(slack.runId)).status).toBe('waiting')
  // Tin web vẫn lái lượt web đang chạy, dù lượt Slack còn chờ.
  const more = await say(botId, 'thêm ý web')
  expect(more).toMatchObject({ runId: web.runId, mode: 'steer' })
  await api.deps.systemDb.delete(schema.run).where(and(eq(schema.run.threadId, slack.threadId), eq(schema.run.id, web.runId)))
}, 30_000)

test('tin lái vào lượt còn `queued` đúng lúc lượt chuyển sang chạy: lời đã lưu không còn sót lại để gửi lần hai', async () => {
  const botId = await mkBot()
  const first = await say(botId, 'việc đầu')
  const { pool } = createDb(api.deps.env.databaseUrl, 3)
  const held = await pool.connect(), probe = await pool.connect(), projector = await pool.connect()
  const waiters = async () => (await probe.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rows[0].n as number
  try {
    // Giữ transaction của API ngay sau khi nó ghi lời của tin lái.
    await probe.query('create function stall_prompt() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(8); return new; end $$')
    await probe.query('create trigger stall_prompt after insert on run_prompt for each row execute function stall_prompt()')
    await held.query('begin'); await held.query('select pg_advisory_xact_lock(8)')
    const steering = say(botId, 'chen lúc còn queued')
    for (const end = Date.now() + 10_000; (await waiters()) < 1 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20))
    // Như `writeRunning` của projector: đổi trạng thái rồi bỏ lời đã lưu, trong một giao dịch.
    let done = false
    const running = (async () => {
      await projector.query('begin')
      await projector.query("update run set status = 'running' where id = $1 and status = 'queued'", [first.runId])
      await projector.query('delete from run_prompt where run_id = $1', [first.runId])
      await projector.query('commit')
      done = true
    })()
    for (const end = Date.now() + 10_000; !done && (await waiters()) < 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20))
    await held.query('commit')
    await running
    expect((await steering).mode).toBe('steer')
    expect((await probe.query('select count(*)::int as n from run_prompt where run_id = $1', [first.runId])).rows[0].n).toBe(0)
  } finally {
    await held.query('rollback')
    await probe.query('drop trigger if exists stall_prompt on run_prompt')
    held.release(); probe.release(); projector.release(); await pool.end()
  }
}, 60_000)

/**
 * Lượt chuyển `queued` → `running` (như `writeRunning` của projector) đúng lúc giao dịch Dừng đã bắt đầu: giữ giao dịch Dừng ở lần ghi `run` đầu tiên của nó,
 * rồi cho projector chạy. Trả về hàng của lượt sau khi cả hai xong.
 */
async function runsWhileStopping(runId: string, stop: () => Promise<unknown>) {
  const { pool } = createDb(api.deps.env.databaseUrl, 3)
  const held = await pool.connect(), probe = await pool.connect(), projector = await pool.connect()
  const waiters = async () => (await probe.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rows[0].n as number
  try {
    await probe.query("create function stall_stop() returns trigger language plpgsql as $$ begin if current_setting('application_name') <> 'projector' then perform pg_advisory_xact_lock(9); end if; return null; end $$")
    await probe.query('create trigger stall_stop after update on run for each statement execute function stall_stop()')
    await projector.query("set application_name = 'projector'")
    await held.query('begin'); await held.query('select pg_advisory_xact_lock(9)')
    const stopping = stop()
    for (const end = Date.now() + 10_000; (await waiters()) < 1 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20))
    let done = false
    const running = projector.query("update run set status = 'running' where id = $1 and status = 'queued'", [runId]).then(() => { done = true })
    for (const end = Date.now() + 10_000; !done && (await waiters()) < 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20))
    await held.query('commit')
    await Promise.all([stopping, running])
    return await run(runId)
  } finally {
    await held.query('rollback')
    await probe.query('drop trigger if exists stall_stop on run')
    await probe.query('drop function if exists stall_stop')
    held.release(); probe.release(); projector.release(); await pool.end()
  }
}

test('lượt chuyển sang chạy giữa giao dịch Dừng: vẫn bị huỷ hay mang dấu Dừng, tin sau không lái vào', async () => {
  const botId = await mkBot()
  const first = await say(botId, 'việc đầu')
  const row = await runsWhileStopping(first.runId, () => stopThread(ctx, botId, null))
  expect(row.status === 'cancelled' || row.endReason === 'stopped', JSON.stringify([row.status, row.endReason])).toBe(true)
  expect(await say(botId, 'việc sau')).toMatchObject({ mode: 'followup' })
}, 60_000)

test('Dừng ở nhóm lúc lượt chuyển sang chạy: lượt vẫn bị huỷ hay mang dấu Dừng', async () => {
  const g = await a.groups.create({ spaceId, name: `Đội ${++n}`, botIds: [await mkBot(), await mkBot()] })
  const sent = await a.groups.send({ id: g.id, text: 'việc nhóm', clientNonce: `nhom-${++n}` })
  const runId = sent.wakes[0]!.runId
  await set(runId, { status: 'queued' })
  const row = await runsWhileStopping(runId, () => a.groups.stop({ id: g.id }).catch(() => {}))
  expect(row.status === 'cancelled' || row.endReason === 'stopped', JSON.stringify([row.status, row.endReason])).toBe(true)
}, 60_000)

test('lời gọi huỷ hỏng khi còn lượt routine đã duyệt đang chờ: Dừng báo lỗi, lượt đó mang dấu Dừng', async () => {
  const botId = await mkBot()
  const first = await say(botId, 'việc đang xếp')
  const { id: _id, ...base } = await run(first.runId)
  const routine = `routine-${++n}`
  await api.deps.systemDb.insert(schema.run).values({ ...base, id: routine, status: 'waiting', trigger: 'routine', parkedMs: 5_000, endReason: null })
  const runtime = api.deps.runtime, cancel = runtime.cancel
  runtime.cancel = async () => { throw new Error('không gọi được runtime') }
  try {
    await expect(stopThread(ctx, botId, null)).rejects.toThrow('không gọi được runtime')
  } finally { runtime.cancel = cancel }
  expect((await run(routine)).endReason).toBe('stopped')
})
