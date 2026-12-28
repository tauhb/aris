// GĐ 3 đợt 3: huỷ việc đang chờ ngân sách và thông tin của thẻ ở "Chờ bạn".
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, ensureBotThread, parkRunForBudget, schema } from '@aris/db'
import { RuntimeError } from '../src/runtime-client.ts'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, m: ReturnType<typeof rpcClient>, out: ReturnType<typeof rpcClient>
let orgId: string, aId: string, mId: string, spaceId: string, botId: string, privateThread: string, groupThread: string
const calls: Array<[string, any]> = []
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
let n = 0

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: aId, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  const other = (await a.bots.create({ spaceId, name: 'Lan' })).id
  for (const [email, name] of [['m@anphat.vn', 'Thảo'], ['o@anphat.vn', 'Ngoài']] as const) await a.members.invite({ email, role: 'member' })
  m = rpcClient(api, await api.signUp('m@anphat.vn', 'Thảo'))
  out = rpcClient(api, await api.signUp('o@anphat.vn', 'Ngoài'))
  mId = (await m.me.get()).user.id
  await a.spaces.addMembers({ spaceId, userIds: [mId], role: 'member' })
  privateThread = (await sys().transaction((tx) => ensureBotThread(tx, { botId, userId: aId }))).id
  groupThread = (await a.groups.create({ spaceId, name: 'Đội', botIds: [botId, other] })).threadId
  const orig = api.deps.runtime.internal.bind(api.deps.runtime)
  api.deps.runtime.internal = (async (path: string, body: any) => {
    if (path !== 'budget/cancel' && path !== 'budget/retry') return orig(path, body)
    calls.push([path, body])
    if (body.runId === 'gone') throw new RuntimeError('CONFLICT', 'Việc này đã được xử lý', 409)
    return { ok: true }
  }) as never
})
afterAll(async () => { await api?.close() })

/** Lượt đỗ vì tiền có thẻ chờ trong thread. */
async function parked(threadId: string, scope = 'org', id = `bp-${++n}`) {
  await sys().insert(schema.run).values({ id, orgId, spaceId, threadId, botId, userId: aId, status: 'running' })
  await sys().transaction((tx) => parkRunForBudget(tx, master(), { runId: id, prompt: { text: 'tiếp' } }))
  const msg = await sys().transaction((tx) => appendMessage(tx, master(), { threadId, role: 'system', runId: id, blocks: [{ type: 'card', card: { kind: 'budget_stop', id: `c-${id}`, state: 'waiting', botId, scope, scopeId: scope === 'bot' ? botId : orgId, expiresAt: new Date(Date.now() + 86_400_000).toISOString() } }] }))
  return { runId: id, messageId: msg.id }
}

test('huỷ: người thấy thẻ thì được, người không thấy thì không; runtime nói đã xử lý thì 409', async () => {
  const mine = await parked(privateThread), shared = await parked(groupThread)
  await expect(m.runs.cancelParked({ runId: mine.runId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(out.runs.cancelParked({ runId: shared.runId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.runs.cancelParked({ runId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(calls).toEqual([])
  await m.runs.cancelParked({ runId: shared.runId })
  expect(calls).toEqual([['budget/cancel', { runId: shared.runId, userId: mId }]])
  const gone = await parked(privateThread, 'org', 'gone')
  await expect(a.runs.cancelParked({ runId: gone.runId })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Việc này đã được xử lý' })
})

test('Chờ bạn: lý do đỗ và quyền nâng trần theo đúng luật đặt trần', async () => {
  const org = await parked(privateThread, 'org'), bot = await parked(privateThread, 'bot')
  const of = async (messageId: string) => (await a.waiting.list({})).cards.find((c) => c.messageId === messageId)
  expect(await of(org.messageId)).toMatchObject({ kind: 'budget_stop', parked: true, parkReason: 'budget', canRaise: true })
  expect(await of(bot.messageId)).toMatchObject({ canRaise: true })
  // Thành viên thường: trần công ty không nâng được, trần bot của người khác cũng không.
  const memberCard = await parked(groupThread, 'bot')
  await sys().update(schema.waitingCard).set({ assigneeUserId: mId })
  const seen = (await m.waiting.list({})).cards.find((c) => c.messageId === memberCard.messageId)
  expect(seen).toMatchObject({ canRaise: false, parkReason: 'budget' })
  await expect(m.bots.setBudget({ id: botId, amount: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(m.admin.budget.set({ scope: 'org', amount: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('chờ model: không có thẻ chờ người; ai đọc được dòng trạng thái thì thử lại hay dừng được, và không vào "Chờ bạn"', async () => {
  const runId = `mo-${++n}`
  await sys().insert(schema.run).values({ id: runId, orgId, spaceId, threadId: groupThread, botId, userId: aId, status: 'parked', parkReason: 'model_outage' })
  const msg = await sys().transaction((tx) => appendMessage(tx, master(), { threadId: groupThread, role: 'system', runId, blocks: [{ type: 'card', card: { kind: 'model_outage', id: `c-${runId}`, state: 'waiting', botId, retryAt: new Date().toISOString() } }] }))
  await sys().update(schema.run).set({ outageCardId: msg.id }).where(eq(schema.run.id, runId))
  calls.length = 0
  await expect(out.runs.retryParked({ runId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await m.runs.retryParked({ runId })
  await m.runs.cancelParked({ runId })
  expect(calls).toEqual([['budget/retry', { runId }], ['budget/cancel', { runId, userId: mId }]])
  expect((await a.waiting.list({})).cards.find((c) => c.messageId === msg.id)).toBeUndefined()
})
