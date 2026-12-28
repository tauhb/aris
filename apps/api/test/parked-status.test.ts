// Lượt `parked` (đỗ chờ người duyệt sau khi runtime tắt): chưa xong, hiện là chờ người ở mọi nơi đọc lượt.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, createApiThread, schema, withTenant } from '@aris/db'
import { publicStatus, startRun } from '../src/public/run-stream.ts'
import { stopThread } from '../src/stop.ts'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>
let ctx: any, botId: string, spaceId: string, orgId: string, userId: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); userId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: userId, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  await a.bots.update({ id: botId, patch: { modelProvider: 'cred-1', modelId: 'm-1' } })
  ctx = { deps: api.deps, tenant: { userId, orgId }, user: { id: userId } }
})
afterAll(async () => { await api?.close() })

const d = () => ({ master: api.deps.env.masterKey, events: api.deps.events, baseUrl: api.deps.env.baseUrl, systemDb: api.deps.systemDb })
const read = <T,>(fn: (tx: any) => Promise<T>) => withTenant(api.deps.appDb, ctx.tenant, fn)
const runOf = async (id: string) => (await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, id)))[0]!

/** Một lượt api đã đỗ: thẻ duyệt `waiting` + `parked`. */
async function parkedRun(nonce: string, o: { role?: 'bot' | 'system'; card?: Record<string, unknown> } = {}) {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r = await startRun(ctx, { botId, threadId: th.id, input: 'gửi mail', clientNonce: nonce })
  await api.deps.systemDb.update(schema.run).set({ status: 'parked' }).where(eq(schema.run.id, r.runId))
  await api.deps.systemDb.transaction(async (tx) => {
    await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: o.role ?? 'bot', runId: r.runId, blocks: [{ type: 'card', card: o.card ?? { kind: 'tool-approval', state: 'waiting', parked: true, tool: 'mail.send' } }] })
  })
  return { th, runId: r.runId }
}

test('API công khai: lượt parked là needs_input kèm actionUrl, không phải queued, completed hay failed', async () => {
  const { th, runId } = await parkedRun('p1')
  expect(await publicStatus(read, d(), runId)).toMatchObject({ status: 'needs_input', waiting: { kind: 'approval', actionUrl: `${api.deps.env.baseUrl}/app/${botId}?api=${th.id}` } })
})

test('GĐ 3: lượt đỗ vì ngân sách là needs_input loại budget, không lộ số tiền', async () => {
  const { th, runId } = await parkedRun('p-budget', { role: 'system', card: { kind: 'budget_stop', state: 'waiting', spentUsd: 12, limitUsd: 10 } })
  const got = await publicStatus(read, d(), runId)
  expect(got).toMatchObject({ status: 'needs_input', waiting: { kind: 'budget', actionUrl: `${api.deps.env.baseUrl}/app/${botId}?api=${th.id}` } })
  expect(JSON.stringify(got)).not.toMatch(/spentUsd|limitUsd/)
})

test('nút Dừng huỷ được lượt parked: runtime nhận lệnh cancel để bỏ thẻ đỗ, lệnh không rơi vào chỗ im lặng', async () => {
  const { th } = await parkedRun('p2')
  const before = runtimeCalls(api).filter(([n]) => n === 'cancel').length
  expect(await stopThread(ctx, botId, th.id)).toEqual({ stopped: true })
  const calls = runtimeCalls(api).filter(([n]) => n === 'cancel')
  expect(calls.length).toBeGreaterThan(before)
  expect(calls.at(-1)![1]).toBe(`${botId}+${th.id}`)
})

test('Dừng báo lỗi khi runtime không nhận được lệnh bỏ thẻ đỗ (không báo đã dừng khi thẻ vẫn sống)', async () => {
  const { th } = await parkedRun('p3')
  const rt = api.deps.runtime as any
  const orig = rt.cancel
  rt.cancel = async () => { throw new Error('runtime không trả lời') }
  try { await expect(stopThread(ctx, botId, th.id)).rejects.toThrow() } finally { rt.cancel = orig }
})

test('tin mới khi lượt parked: không lái vào lượt đỗ, mở lượt mới chạy ngay (followup); runtime bỏ thẻ đỗ khi nhận prompt', async () => {
  const main = await a.threads.send({ botId, text: 'chào', clientNonce: 'pm0' })
  await api.deps.systemDb.update(schema.run).set({ status: 'parked' }).where(eq(schema.run.id, main.runId))
  const sent = await a.threads.send({ botId, text: 'tin mới', clientNonce: 'pm1' })
  expect(sent.runId).not.toBe(main.runId)
  expect((await runOf(sent.runId)).status).toBe('queued')
  expect(runtimeCalls(api).filter(([n]) => n === 'prompt').at(-1)![1]).toMatchObject({ runId: sent.runId, mode: 'followup' })
})
