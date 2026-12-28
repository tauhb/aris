import { afterAll, beforeAll, expect, test } from 'vitest'
import { saveSkill, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let aId: string, cId: string, spaceId: string, aBot: string, cBot: string, sessionId: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const me = await a.me.get(); aId = me.user.id
  const sys = api.deps.systemDb
  const sp = await a.spaces.create({ name: 'Phòng Kế toán' }); spaceId = sp.id
  aBot = (await a.bots.create({ spaceId, name: 'Kiểm Kho' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  cId = (await c.me.get()).user.id
  await sys.insert(schema.spaceMember).values({ spaceId, userId: cId, orgId: me.org.id, role: 'member' })
  cBot = (await sys.insert(schema.bot).values({ orgId: me.org.id, spaceId, ownerId: cId, name: 'Thu Ngân' }).returning())[0].id
  const [comp] = await sys.insert(schema.computer).values({ orgId: me.org.id, spaceId, kind: 'team' }).returning()
  sessionId = (await sys.insert(schema.teachSession).values({ orgId: me.org.id, spaceId, botId: aBot, computerId: comp.id, userId: aId, state: 'draft' }).returning())[0].id
})
afterAll(async () => { await api?.close() })

const draft = {
  name: 'xem-cong-no', description: 'Dùng khi cần xem công nợ', whenToUse: 'Khi cần', inputs: [{ key: 'thang', label: 'Tháng', example: '10' }],
  secrets: [], steps: [{ text: 'Chọn tháng {{thang}}', tool: 'browser_act' }], check: 'Có dòng Tổng', output: 'Số tiền', approval: 'Không gửi gì', onError: 'Báo lại',
}

test('teach.*: chỉ người có quyền control trên bot; người tổ chức khác không thấy', async () => {
  const calls = runtimeCalls(api)
  await expect(c.teach.start({ botId: aBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.teach.start({ botId: aBot })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.teach.start({ botId: aBot })
  expect(calls).toContainEqual(['computer.teach/start', { botId: aBot, userId: aId }])

  const bySession = [
    ['note', { sessionId, text: 'chọn tháng' }, 'teach/note'],
    ['stop', { sessionId }, 'teach/stop'],
    ['discard', { sessionId }, 'teach/discard'],
    ['trial', { sessionId, inputs: { thang: '9' } }, 'teach/trial'],
    ['save', { sessionId, draft }, 'teach/save'],
    ['get', { sessionId }, 'teach/get'],
  ] as const
  for (const [op, input, route] of bySession) {
    const call = (cl: typeof a) => (cl.teach[op] as (i: unknown) => Promise<unknown>)(input)
    await expect(call(c)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(call(b)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await call(a)
    expect(calls.some(([k, v]) => k === `computer.${route}` && v.sessionId === sessionId && (route === 'teach/get' || v.userId === aId))).toBe(true)
  }
  expect(calls).toContainEqual(['computer.teach/save', { sessionId, userId: aId, draft }])
  await expect(a.teach.get({ sessionId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('skills.*: chỉ chủ skill; gán và gỡ khỏi bot cần là chủ bot đó', async () => {
  const calls = runtimeCalls(api)
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const mine = await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: aId, name: 'xem-cong-no', description: 'Dùng khi', body: '# x', source: 'taught' }))
  const cs = await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: cId, name: 'doi-soat', description: 'Dùng khi', body: '# y', source: 'manual' }))

  await a.skills.list({})
  expect(calls).toContainEqual([`skills.GET ?userId=${aId}&orgId=${(await a.me.get()).org.id}`, undefined])

  await expect(c.skills.update({ id: mine.id, body: '# sửa' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.skills.update({ id: mine.id, body: '# sửa' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.skills.update({ id: mine.id, body: '# sửa' })
  expect(calls).toContainEqual([`skills.PATCH /${mine.id}`, { userId: aId, body: '# sửa' }])

  await expect(c.skills.get({ id: mine.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.skills.get({ id: mine.id })

  // GĐ 5D (ruling Task 5): gán và gỡ skill cá nhân cần là chủ skill và chủ bot; chủ space không gán được skill của mình cho bot của người khác.
  await expect(c.skills.assign({ id: mine.id, botId: cBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.skills.assign({ id: mine.id, botId: cBot })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ chủ bot gán được skill cá nhân của mình cho bot.' })
  await a.skills.assign({ id: mine.id, botId: aBot })
  expect(calls).toContainEqual([`skills.POST /${mine.id}/bots`, { userId: aId, botId: aBot }])
  await expect(c.skills.assign({ id: cs.id, botId: aBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await c.skills.assign({ id: cs.id, botId: cBot })

  await expect(c.skills.unassign({ id: mine.id, botId: aBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.skills.unassign({ id: cs.id, botId: cBot })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.skills.unassign({ id: mine.id, botId: aBot })
  expect(calls).toContainEqual([`skills.DELETE /${mine.id}/bots/${aBot}?userId=${aId}`, undefined])

  await expect(c.skills.archive({ id: mine.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await a.skills.archive({ id: mine.id })
  expect(calls).toContainEqual([`skills.DELETE /${mine.id}?userId=${aId}`, undefined])
})
