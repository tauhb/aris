// NC25b Task 5: cài đặt "ai được gọi" (workflows.setCallers): chỉ thành viên space sửa, audit, bot cùng space, người không điều khiển bot không thêm hay bật tự gọi.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi
let a: Rpc, c: Rpc, d: Rpc
let aCookie: string
let aId: string, cId: string, orgId: string, spaceId: string, otherSpace: string
let botA: string, botC: string, botForeign: string
const sys = () => api.deps.systemDb
let n = 0
const mk = async () => (await a.workflows.create({ spaceId, name: `Quy trình ${++n}` })).id
const callersOf = async (id: string) => (await sys().select({ c: schema.workflow.callers }).from(schema.workflow).where(eq(schema.workflow.id, id)))[0]!.c
const auditDetail = async (id: string) => (await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, id), eq(schema.auditEvent.action, 'workflows.callers')))).map((r) => r.detail as Record<string, unknown>)
const audits = async (id: string) => (await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, id)))).map((r) => r.action)

beforeAll(async () => {
  api = await startTestApi()
  aCookie = await api.signUp('a@anphat.vn', 'Minh Anh')
  a = rpcClient(api, aCookie)
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  cId = (await c.me.get()).user.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho', userIds: [cId] })).id
  otherSpace = (await a.spaces.create({ name: 'Phòng Khác' })).id
  botA = (await a.bots.create({ spaceId, name: 'Trợ lý Kinh doanh' })).id
  botC = (await c.bots.create({ spaceId, name: 'Trợ lý của Bảo' })).id
  botForeign = (await a.bots.create({ spaceId: otherSpace, name: 'Bot phòng khác' })).id
})
afterAll(async () => { await api?.close() })

test('mặc định: workflow khác gọi được, không bot nào; detail trả callers kèm tên bot', async () => {
  const id = await mk()
  expect((await a.workflows.get({ id })).callers).toEqual({ workflows: true, bots: [] })
  await a.workflows.setCallers({ id, callers: { workflows: false, bots: [{ botId: botA, auto: true }] } })
  expect(await callersOf(id)).toEqual({ workflows: false, bots: [{ botId: botA, auto: true }] })
  expect((await a.workflows.get({ id })).callers).toEqual({ workflows: false, bots: [{ botId: botA, name: 'Trợ lý Kinh doanh', auto: true }] })
})

test('ghi audit workflows.callers khi đổi; người ngoài space bị NOT_FOUND và không đổi gì', async () => {
  const id = await mk()
  await a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: false }] } })
  expect(await audits(id)).toContain('workflows.callers')
  await expect(d.workflows.setCallers({ id, callers: { workflows: true, bots: [] } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await callersOf(id)).toEqual({ workflows: true, bots: [{ botId: botA, auto: false }] })
})

test('bot không thuộc space của workflow (hay không có) bị từ chối, không lưu', async () => {
  const id = await mk()
  await expect(a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botForeign, auto: false }] } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: 'khong-co', auto: false }] } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await callersOf(id)).toEqual({ workflows: true, bots: [] })
})

test('người không điều khiển bot không thêm bot hay bật Cho tự gọi; gỡ bot và tắt tự gọi thì được', async () => {
  const id = await mk()
  // Bảo (thành viên thường) không điều khiển bot của Minh Anh: không thêm được.
  await expect(c.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: false }] } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await callersOf(id)).toEqual({ workflows: true, bots: [] })
  // Bot của chính Bảo thì thêm và bật tự gọi được.
  await c.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botC, auto: true }] } })
  // Minh Anh (quản trị space) thêm bot của mình với tự gọi.
  await a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botC, auto: true }, { botId: botA, auto: true }] } })
  // Bảo giữ nguyên bot của Minh Anh (không đổi) thì lưu được; nâng từ không tự gọi lên tự gọi thì không.
  await c.workflows.setCallers({ id, callers: { workflows: false, bots: [{ botId: botC, auto: true }, { botId: botA, auto: true }] } })
  await a.workflows.setCallers({ id, callers: { workflows: false, bots: [{ botId: botC, auto: true }, { botId: botA, auto: false }] } })
  await expect(c.workflows.setCallers({ id, callers: { workflows: false, bots: [{ botId: botC, auto: true }, { botId: botA, auto: true }] } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Tắt tự gọi và gỡ bot của người khác: được.
  await c.workflows.setCallers({ id, callers: { workflows: false, bots: [{ botId: botC, auto: false }] } })
  expect(await callersOf(id)).toEqual({ workflows: false, bots: [{ botId: botC, auto: false }] })
})

test('quản trị space điều khiển được bot của người khác: thêm và bật tự gọi', async () => {
  const id = await mk()
  await sys().update(schema.spaceMember).set({ role: 'admin' }).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, cId)))
  try {
    await c.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: true }] } })
    expect(await callersOf(id)).toEqual({ workflows: true, bots: [{ botId: botA, auto: true }] })
  } finally {
    await sys().update(schema.spaceMember).set({ role: 'member' }).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, cId)))
  }
})

test('bot trùng chỉ giữ một; workflow đã lưu trữ không sửa được', async () => {
  const id = await mk()
  await a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: false }, { botId: botA, auto: true }] } })
  expect((await callersOf(id) as { bots: unknown[] }).bots).toEqual([{ botId: botA, auto: false }])
  await a.workflows.archive({ id })
  await expect(a.workflows.setCallers({ id, callers: { workflows: true, bots: [] } })).rejects.toMatchObject({ code: 'CONFLICT' })
  void aId
})

test('audit ghi id bot được thêm, gỡ, bật và tắt tự gọi (không chỉ số đếm)', async () => {
  const id = await mk()
  await a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: false }, { botId: botC, auto: true }] } })
  await a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: true }, { botId: botC, auto: false }] } })
  await a.workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: true }] } })
  const d = await auditDetail(id)
  expect(d).toHaveLength(3)
  expect(d[0]).toMatchObject({ added: [botA, botC].sort(), removed: [], autoOn: [botC], autoOff: [] })
  expect(d[1]).toMatchObject({ added: [], removed: [], autoOn: [botA], autoOff: [botC] })
  expect(d[2]).toMatchObject({ added: [], removed: [botC], autoOn: [], autoOff: [] })
})

test('CSRF: sec-fetch-site có mặt mà khác same-origin → FORBIDDEN, không đổi gì; same-origin và thiếu header thì qua', async () => {
  const id = await mk()
  for (const site of ['same-site', 'cross-site', 'none']) {
    const x = rpcClient(api, aCookie, { 'sec-fetch-site': site })
    await expect(x.workflows.setCallers({ id, callers: { workflows: false, bots: [{ botId: botA, auto: true }] } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  }
  expect(await callersOf(id)).toEqual({ workflows: true, bots: [] })
  await rpcClient(api, aCookie, { 'sec-fetch-site': 'same-origin' }).workflows.setCallers({ id, callers: { workflows: true, bots: [{ botId: botA, auto: false }] } })
  expect(await callersOf(id)).toEqual({ workflows: true, bots: [{ botId: botA, auto: false }] })
})
