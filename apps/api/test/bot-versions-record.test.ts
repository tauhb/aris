// NC16: mọi đường đổi cài đặt theo từng bot ở API ra đúng một phiên bản (nguồn panel, người đổi, nhãn thay đổi) và không để lại drift.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { ensureBotVersion, listBotVersions, putConnection, saveSkill, schema, withTenant } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string, botId: string
const master = () => api.deps.env.masterKey
const VOICE_KEY = 'sk-giong-thu-1234'

const list = () => listBotVersions(api.deps.systemDb, master(), { botId, limit: 50 })
const latest = async () => (await list())[0]

beforeAll(async () => {
  api = await startTestApi()
  // Hãng giọng giả để thêm được khoá giọng.
  const eg = api.deps.env.modelEgress as { fetch?: unknown; lookup?: unknown }
  eg.lookup = async () => ['203.0.113.7']
  eg.fetch = async (url: string, init: RequestInit) => {
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (new Headers(init.headers).get('authorization') !== `Bearer ${VOICE_KEY}`) return json({ error: 'bad key' }, 401)
    if (url.endsWith('/v1/models')) return json({ data: [] })
    if (url.endsWith('/v1/audio/voices')) return json({ voices: ['lan', 'minh'] })
    return new Response('', { status: 500 })
  }
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await seedCredential(api, { id: 'c1', orgId, ownerId: aId, models: ['mock-a', 'mock-b'] })
  await ensureBotVersion(api.deps.systemDb, master(), botId)
})
afterAll(async () => { await api?.close() })

/** Gọi một đường ghi rồi khẳng định đúng một bản mới: nguồn panel, người đổi, có nhãn, và cấu hình không lệch bản đó. */
async function expectOneVersion(call: () => Promise<unknown>, label: string) {
  const before = (await latest())!.version
  await call()
  const v = (await latest())!
  expect(v.version).toBe(before + 1)
  expect(v).toMatchObject({ source: 'panel', by: `user:${aId}` })
  expect(v.changes, label).toEqual(expect.arrayContaining([expect.stringContaining(label)]))
  expect(await ensureBotVersion(api.deps.systemDb, master(), botId)).toBe(v.version)
}

test('bản đầu của bot đã có (initial) trước khi đổi cài đặt', async () => {
  expect(await list()).toMatchObject([{ version: 1, source: 'initial', by: 'system' }])
})

test('bots.update: chỉ dẫn, mô tả, mức suy nghĩ', async () => {
  await expectOneVersion(() => a.bots.update({ id: botId, patch: { instructions: 'Mới' } }), 'chỉ dẫn')
  await expectOneVersion(() => a.bots.update({ id: botId, patch: { description: 'Báo giá' } }), 'mô tả')
  await expectOneVersion(() => a.bots.update({ id: botId, patch: { thinking: 'high' } }), 'mức suy nghĩ')
})

test('bots.update không đổi gì thì không ra bản mới', async () => {
  const before = (await latest())!.version
  await a.bots.update({ id: botId, patch: { description: 'Báo giá' } })
  expect((await latest())!.version).toBe(before)
})

test('bots.setModels', async () => {
  await expectOneVersion(() => a.bots.setModels({ id: botId, chain: [{ credentialId: 'c1', modelId: 'mock-a' }, { credentialId: 'c1', modelId: 'mock-b' }] }), 'model')
})

test('approvals.setMode', async () => {
  await expectOneVersion(() => a.approvals.setMode({ botId, mode: 'auto' }), 'chế độ duyệt Chỉ việc rủi ro → Tự động')
})

test('memory.setReview', async () => {
  await expectOneVersion(() => a.memory.setReview({ botId, on: false }), 'tự nhớ')
})

test('bots.kb.set', async () => {
  const { id } = await a.kb.create({ spaceId, name: 'Quy chế' })
  await expectOneVersion(() => a.bots.kb.set({ botId, collectionIds: [id], docsOnly: true }), 'chỉ theo tài liệu')
})

test('botCaps.setSkills, setSkillsOnly', async () => {
  // skills.create đi qua runtime thật (noop ở đây), nên tạo skill bằng saveSkill như bot-caps.test.
  const { id } = await api.deps.systemDb.transaction((tx) => saveSkill(tx, master(), { spaceId, ownerUserId: aId, name: 'viet-email', description: 'Viết email', body: '# Viết email', source: 'manual' }))
  await expectOneVersion(() => a.botCaps.setSkills({ botId, skillIds: [id] }), 'thêm skill viet-email')
  await expectOneVersion(() => a.botCaps.setSkillsOnly({ botId, on: false }), 'chỉ dùng skill được gán')
})

test('botCaps.setConnections, setConnectionsOnly, connections.setBotShared', async () => {
  const sys = api.deps.systemDb
  const [gm, cal] = await sys.insert(schema.connector).values([
    { orgId, kind: 'google_gmail', label: 'Gmail', createdBy: aId },
    { orgId, kind: 'google_calendar', label: 'Lịch Google', createdBy: aId },
  ]).returning()
  const connect = (connectorId: string, tag: string) => withTenant(api.deps.appDb, { userId: aId, orgId }, (tx) =>
    putConnection(tx, master(), { orgId, connectorId, userId: aId, accountLabel: `${tag}@anphat.vn`, access: `AT-${tag}`, refresh: `RT-${tag}`, expiresAt: null, scopes: [] })).then((r) => r.id)
  const gmConn = await connect(gm!.id, 'gm'), calConn = await connect(cal!.id, 'cal')
  await expectOneVersion(() => a.botCaps.setConnections({ botId, picks: [{ connectorId: gm!.id, connectionId: gmConn }] }), 'thêm kết nối gm@anphat.vn')
  await expectOneVersion(() => a.botCaps.setConnectionsOnly({ botId, on: true }), 'chỉ dùng kết nối được gán')
  await expectOneVersion(() => a.connections.setBotShared({ botId, connectorId: cal!.id, connectionId: calConn }), 'thêm kết nối cal@anphat.vn')
})

test('voice.setBotVoice', async () => {
  const k = await a.voice.connect({ kind: 'openai_compat', apiKey: VOICE_KEY, baseUrl: 'https://tts.vd.vn/v1', canSpeak: true, canListen: true, label: 'Server giọng' })
  await expectOneVersion(() => a.voice.setBotVoice({ botId, credentialId: k.id, voiceId: 'lan' }), 'giọng')
})

test('bots.restoreRevision (quay về chỉ dẫn cũ)', async () => {
  const revs = await a.bots.revisions({ botId, field: 'instructions' })
  await expectOneVersion(() => a.bots.restoreRevision({ botId, revisionId: revs[0]!.id, side: 'before' }), 'chỉ dẫn')
})

test('mỗi lần ghi đúng một bản, đánh số liên tục, không có bản drift', async () => {
  const all = await list()
  expect(all.map((v) => v.version)).toEqual(all.map((_, i) => all.length - i))
  expect(all.filter((v) => v.source === 'drift')).toEqual([])
})

test('ghi phiên bản lỗi: lần lưu vẫn thành công và đã lưu, lần ensure sau ghi bản drift', async () => {
  const before = (await latest())!.version
  // Chặn lần ghi phiên bản: khoá bản ghi bằng cách làm hỏng giao dịch của riêng nó.
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  const spy = vi.spyOn(api.deps.systemDb, 'transaction').mockRejectedValueOnce(new Error('hỏng thử'))
  try {
    await a.approvals.setMode({ botId, mode: 'never' })
  } finally { spy.mockRestore(); err.mockRestore() }
  expect((await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId)))[0]!.approvalMode).toBe('never')
  expect((await latest())!.version).toBe(before)
  expect(await ensureBotVersion(api.deps.systemDb, master(), botId)).toBe(before + 1)
  expect(await latest()).toMatchObject({ source: 'drift' })
})
