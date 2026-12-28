// GĐ 6B bổ sung: chọn giọng mặc định của khoá ngay sau khi lưu (khoá công ty → giọng công ty, khoá riêng → bot ở space cá nhân).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { resolveBotVoice, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

const KEY = 'sk-giong-mac-dinh-5555'
let api: TestApi
let lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>
let lanCookie: string, thaoCookie: string, orgId: string, thaoBot: string
const mp3 = () => new Response(new Uint8Array([0x49, 0x44, 0x33, 1]), { headers: { 'content-type': 'audio/mpeg' } })
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })

beforeAll(async () => {
  api = await startTestApi()
  const eg = api.deps.env.modelEgress as { fetch?: unknown; lookup?: unknown }
  eg.lookup = async () => ['203.0.113.8']
  eg.fetch = async (url: string, init: RequestInit) => {
    if (new Headers(init.headers).get('authorization') !== `Bearer ${KEY}`) return json({}, 401)
    if (url.endsWith('/v1/models')) return json({ data: [] })
    if (url.endsWith('/v1/audio/voices')) return json({ voices: ['zeta', 'Thu Hà', 'alpha'] })
    if (url.endsWith('/v1/audio/speech')) return mp3()
    return json({}, 404)
  }
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan'); lan = rpcClient(api, lanCookie)
  orgId = (await lan.me.get()).org.id
  await lan.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  thaoCookie = await api.signUp('thao@anphat.vn', 'Thảo'); thao = rpcClient(api, thaoCookie)
  const sp = (await thao.spaces.list()).find((s) => s.isPersonal)!
  thaoBot = (await thao.bots.create({ spaceId: sp.id, name: 'Bot của Thảo', mascot: 'lam' })).id
})
afterAll(async () => { await api?.close() })

const compat = { kind: 'openai_compat' as const, apiKey: KEY, baseUrl: 'https://tts.vd.vn', canSpeak: true, canListen: false }
let orgKey = '', thaoKey = ''

test('khoá công ty: giọng tiếng Việt lên đầu; quản trị đặt giọng mặc định → giọng công ty, có nhật ký; thành viên không đặt được', async () => {
  orgKey = (await lan.voice.connect({ ...compat, label: 'Server công ty' })).id
  const v = await lan.voice.keyVoices({ credentialId: orgKey })
  expect(v.voices.map((x) => x.id)).toEqual(['Thu Hà', 'alpha', 'zeta'])
  expect(v.current).toBeNull()
  let k = (await lan.voice.list()).keys.find((x) => x.id === orgKey)!
  expect(k).toMatchObject({ defaultVoice: null, canSetDefault: true })
  expect((await thao.voice.list()).keys.find((x) => x.id === orgKey)).toMatchObject({ canSetDefault: false })
  await expect(thao.voice.setDefault({ credentialId: orgKey, voiceId: 'alpha' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(lan.voice.setDefault({ credentialId: orgKey, voiceId: 'khong-co' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await lan.voice.setDefault({ credentialId: orgKey, voiceId: 'Thu Hà' })
  k = (await lan.voice.list()).keys.find((x) => x.id === orgKey)!
  expect(k.defaultVoice).toEqual({ id: 'Thu Hà', name: 'Thu Hà' })
  expect(await lan.admin.voice.get({})).toMatchObject({ voiceCredentialId: orgKey, voiceId: 'Thu Hà' })
  const [a] = await api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.action, 'org.voice_default')))
  expect(a!.detail).toEqual({ before: null, after: { credentialId: orgKey, voiceId: 'Thu Hà' } })
  // Bỏ giọng mặc định của khoá đang là khoá mặc định.
  await lan.voice.setDefault({ credentialId: orgKey, voiceId: null })
  expect((await lan.admin.voice.get({})).voiceCredentialId).toBeNull()
  await lan.voice.setDefault({ credentialId: orgKey, voiceId: 'alpha' })
})

test('khoá riêng: chủ khoá đặt giọng mặc định → bot ở space cá nhân đọc bằng giọng đó; quản trị không thấy, không đặt được', async () => {
  thaoKey = (await thao.voice.connect({ ...compat, label: 'Của Thảo' })).id
  // Quản trị thấy khoá riêng qua đường xoá khi có sự cố nhưng không đổi được giọng.
  await expect(lan.voice.setDefault({ credentialId: thaoKey, voiceId: 'zeta' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await lan.voice.list()).keys.map((x) => x.id)).not.toContain(thaoKey)
  expect((await thao.voice.list()).keys.find((x) => x.id === thaoKey)).toMatchObject({ canSetDefault: true, defaultVoice: null })
  expect(await resolveBotVoice(api.deps.systemDb, thaoBot)).toMatchObject({ source: 'org', voiceId: 'alpha' })
  await thao.voice.setDefault({ credentialId: thaoKey, voiceId: 'zeta' })
  expect((await thao.voice.list()).keys.find((x) => x.id === thaoKey)!.defaultVoice).toEqual({ id: 'zeta', name: 'zeta' })
  expect(await resolveBotVoice(api.deps.systemDb, thaoBot)).toMatchObject({ source: 'personal', voiceId: 'zeta', cred: { id: thaoKey } })
})

test('nghe thử theo khoá (không có bot): khoá mình thấy thì phát; khoá riêng người khác 404', async () => {
  const get = (cookie: string, cred: string, voice: string) => api.request(`/api/voice/preview?credentialId=${cred}&voiceId=${encodeURIComponent(voice)}`, { headers: { cookie } })
  const ok = await get(thaoCookie, thaoKey, 'zeta')
  expect(ok.status).toBe(200)
  expect(ok.headers.get('content-type')).toBe('audio/mpeg')
  expect((await get(lanCookie, orgKey, 'alpha')).status).toBe(200)
  expect((await get(lanCookie, thaoKey, 'zeta')).status).toBe(404)
  const [u] = await api.deps.systemDb.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.orgId, orgId), eq(schema.usageRecord.kind, 'tts_read'), eq(schema.usageRecord.botId, '')))
  expect(u).toMatchObject({ unit: 'char' })
})

test('quản trị không xem được giọng khoá riêng người khác; hai khoá riêng thì chỉ khoá đặt sau là mặc định', async () => {
  await expect(lan.voice.keyVoices({ credentialId: thaoKey })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const second = (await thao.voice.connect({ ...compat, label: 'Của Thảo 2' })).id
  await thao.voice.setDefault({ credentialId: second, voiceId: 'alpha' })
  const keys = (await thao.voice.list()).keys
  expect(keys.find((k) => k.id === thaoKey)!.defaultVoice).toBeNull()
  expect(keys.find((k) => k.id === second)!.defaultVoice).toEqual({ id: 'alpha', name: 'alpha' })
  expect(await resolveBotVoice(api.deps.systemDb, thaoBot)).toMatchObject({ source: 'personal', voiceId: 'alpha', cred: { id: second } })
})
