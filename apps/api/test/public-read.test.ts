// apps/api/test/public-read.test.ts
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, createApiThread, schema, upsertOpenWork } from '@aris/db'
import { foldVi } from '../src/public/search.ts'
import { issueKey, rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, cookieA: string, cookieB: string
let spaceId: string, otherSpace: string, botId: string, otherBot: string, kA: string, kB: string, apiThread: string

const get = async (path: string, key: string) => { const r = await api.request(path, { headers: { authorization: `Bearer ${key}` } }); return { status: r.status, body: await r.json() } }

beforeAll(async () => {
  api = await startTestApi()
  cookieA = await api.signUp('a@anphat.vn', 'Minh Anh'); a = rpcClient(api, cookieA)
  await a.members.invite({ email: 'b@anphat.vn', role: 'member' })
  cookieB = await api.signUp('b@anphat.vn', 'Bảo'); b = rpcClient(api, cookieB)
  const me = await a.me.get()
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  otherSpace = (await a.spaces.create({ name: 'Khác' })).id
  await a.spaces.addMembers({ spaceId, userIds: [(await b.me.get()).user.id], role: 'member' })
  await seedCredential(api, { id: 'cred-1', orgId: me.org.id, ownerId: me.user.id, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  otherBot = (await a.bots.create({ spaceId: otherSpace, name: 'Ngoài' })).id
  await a.bots.update({ id: botId, patch: { instructions: 'Soạn báo giá.' } })
  kA = await issueKey(api, cookieA, { spaceId, level: 'read' })
  kB = await issueKey(api, cookieB, { spaceId, level: 'read' })
  const th = await createApiThread(api.deps.systemDb, { orgId: me.org.id, spaceId, botId, userId: me.user.id }); apiThread = th.id
  await api.deps.systemDb.transaction(async (tx) => {
    for (let i = 0; i < 3; i++) await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: i % 2 ? 'bot' : 'user', blocks: [{ type: 'text', text: i === 1 ? 'Báo giá đơn #4821 là 18.600.000 đ' : `tin ${i}` }] })
  })
})
afterAll(async () => { await api?.close() })

test('bots: chỉ bot space của khoá; bot space khác 404; có instructions ở bản chi tiết', async () => {
  const l = await get('/v1/bots', kA)
  expect(l.body.bots.map((x: any) => x.name)).toEqual(['Tín'])
  expect(l.body.bots[0]).not.toHaveProperty('instructions')
  expect((await get(`/v1/bots/${botId}`, kA)).body.instructions).toBe('Soạn báo giá.')
  expect((await get(`/v1/bots/${otherBot}`, kA)).status).toBe(404)
})

test('conversations và messages: chủ thread thấy, người khác cùng space không thấy (404)', async () => {
  const cs = await get('/v1/conversations?kind=api', kA)
  expect(cs.body.conversations.map((x: any) => x.id)).toContain(apiThread)
  expect((await get('/v1/conversations?kind=api', kB)).body.conversations).toEqual([])
  const ms = await get(`/v1/conversations/${apiThread}/messages?limit=2`, kA)
  expect(ms.body.messages).toHaveLength(2)
  expect(ms.body.messages[0].text).toBe('tin 2') // mới nhất trước
  expect(ms.body.cursor).not.toBeNull()
  const more = await get(`/v1/conversations/${apiThread}/messages?limit=2&cursor=${ms.body.cursor}`, kA)
  expect(more.body.messages.map((m: any) => m.text)).toEqual(['tin 0'])
  expect((await get(`/v1/conversations/${apiThread}/messages`, kB)).status).toBe(404)
})

test('search: không phân biệt hoa thường và dấu; có snippet; q ngắn quá là 400', async () => {
  expect(foldVi('Báo GIÁ đơn')).toBe('bao gia don')
  const s = await get('/v1/search?q=bao%20gia', kA)
  expect(s.body.results).toHaveLength(1)
  expect(s.body.results[0]).toMatchObject({ conversationId: apiThread, role: 'bot' })
  expect(s.body.results[0].snippet).toContain('18.600.000')
  expect((await get('/v1/search?q=bao%20gia', kB)).body.results).toEqual([])
  expect((await get('/v1/search?q=a', kA)).status).toBe(400)
})

test('channels và tasks trả đúng dạng, không credential', async () => {
  const ch = await get('/v1/channels', kA)
  expect(ch.status).toBe(200); expect(Array.isArray(ch.body.channels)).toBe(true)
  const t = await get(`/v1/tasks?botId=${botId}`, kA)
  expect(t.body).toEqual({ tasks: [] })
  expect((await get(`/v1/tasks?botId=${otherBot}`, kA)).status).toBe(404)
})

test('conversations: phân trang qua nhiều thread tạo cùng một giao dịch, không sót không lặp', async () => {
  const me = await a.me.get()
  const made = await api.deps.systemDb.transaction(async (tx) => {
    const ids: string[] = []
    for (let i = 0; i < 5; i++) ids.push((await createApiThread(tx, { orgId: me.org.id, spaceId, botId, userId: me.user.id })).id)
    return ids
  })
  const seen: string[] = []
  let cursor: string | null = null
  for (let guard = 0; guard < 20; guard++) {
    const r = await get(`/v1/conversations?kind=api&limit=2${cursor ? `&cursor=${cursor}` : ''}`, kA)
    seen.push(...r.body.conversations.map((x: any) => x.id))
    cursor = r.body.cursor
    if (!cursor) break
  }
  expect(new Set(seen).size).toBe(seen.length)
  for (const id of [...made, apiThread]) expect(seen).toContain(id)
  expect((await get('/v1/conversations?cursor=khong-hop-le', kA)).status).toBe(400)
  for (const raw of ['2025-13-01 00:00:00+00|a', '2025-01-01 00:00:00+99|a', '0000-01-01 00:00:00+00|a', '2025-01-01 00:00:00+00|a\0b']) {
    const bad = Buffer.from(raw).toString('base64url')
    expect((await get(`/v1/search?q=bao%20gia&cursor=${bad}`, kA)).status, raw).toBe(400)
    expect((await get(`/v1/conversations?cursor=${bad}`, kA)).status, raw).toBe(400)
  }
  expect((await get('/v1/search?q=bao%20gia&cursor=khong-hop-le', kA)).status).toBe(400)
  expect((await get(`/v1/conversations/${apiThread}/messages?cursor=abc`, kA)).status).toBe(400)
  expect((await get(`/v1/conversations/${apiThread}/messages?cursor=1e300`, kA)).status).toBe(400)
})

test('search: cursor tiếp tục đúng, không sót tin cùng giây trong một giao dịch', async () => {
  const me = await a.me.get()
  const th = await createApiThread(api.deps.systemDb, { orgId: me.org.id, spaceId, botId, userId: me.user.id })
  await api.deps.systemDb.transaction(async (tx) => {
    for (let i = 0; i < 60; i++) await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: `hoa don so ${i}` }] })
  })
  const p1 = await get('/v1/search?q=hoa%20don%20so&botId=' + botId, kA)
  expect(p1.body.results).toHaveLength(50)
  expect(p1.body.cursor).not.toBeNull()
  const p2 = await get(`/v1/search?q=hoa%20don%20so&botId=${botId}&cursor=${p1.body.cursor}`, kA)
  const ids = [...p1.body.results, ...p2.body.results].map((x: any) => x.messageId)
  expect(ids).toHaveLength(60)
  expect(new Set(ids).size).toBe(60)
})

test('admin space (chủ bot) không thấy hội thoại api của thành viên khác; thread group/khác loại là 404', async () => {
  const meA = await a.me.get(), meB = await b.me.get()
  const thB = await createApiThread(api.deps.systemDb, { orgId: meB.org.id, spaceId, botId, userId: meB.user.id })
  expect((await get('/v1/conversations?kind=api', kA)).body.conversations.map((x: any) => x.id)).not.toContain(thB.id)
  expect((await get(`/v1/conversations/${thB.id}/messages`, kA)).status).toBe(404)
  const [grp] = await api.deps.systemDb.insert(schema.thread).values({ orgId: meA.org.id, spaceId, botId: null, userId: null, kind: 'group' }).returning()
  expect((await get(`/v1/conversations/${grp!.id}/messages`, kA)).status).toBe(404)
  expect((await get('/v1/conversations?kind=group', kA)).status).toBe(400)
})

test('channels: không có kênh của space khác; tasks: state sai là 400', async () => {
  const me = await a.me.get()
  const row = (id: string, sp: string) => ({ id, orgId: me.org.id, spaceId: sp, ownerId: me.user.id, kind: 'telegram', name: id, autoReplyStrangers: true, credential: 'x' })
  await api.deps.systemDb.insert(schema.channel).values([row('ch-in', spaceId), row('ch-out', otherSpace)])
  const ids = (await get('/v1/channels', kA)).body.channels.map((x: any) => x.id)
  expect(ids).toContain('ch-in')
  expect(ids).not.toContain('ch-out')
  expect((await get(`/v1/tasks?botId=${botId}&state=lung-tung`, kA)).status).toBe(400)
})

test('GĐ 4: /tasks chỉ trả việc của chủ khoá', async () => {
  const me = await a.me.get()
  await api.deps.systemDb.insert(schema.user).values({ id: 'u-khac', name: 'Khác', email: 'khac@x.vn' })
  await api.deps.systemDb.transaction(async (tx) => {
    await upsertOpenWork(tx, api.deps.env.masterKey, { spaceId, botId, userId: me.user.id, title: 'việc của chủ khoá' })
    await upsertOpenWork(tx, api.deps.env.masterKey, { spaceId, botId, userId: 'u-khac', title: 'việc người khác' })
  })
  expect((await get(`/v1/tasks?botId=${botId}`, kA)).body.tasks.map((t: any) => t.title)).toEqual(['việc của chủ khoá'])
})
