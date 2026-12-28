import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { appendMessage, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

const KEY = 'sk-giong-bi-mat-9876'
let api: TestApi
let lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>, khac: ReturnType<typeof rpcClient>
let lanCookie: string, thaoCookie: string, otherCookie: string
let orgId: string, botId: string, threadId: string, thaoId: string
const calls: Array<{ url: string; auth: string | null }> = []
const reply: (url: string) => Response = () => new Response('', { status: 500 })

const mp3 = () => new Response(new Uint8Array([0x49, 0x44, 0x33, 9, 9]), { headers: { 'content-type': 'audio/mpeg' } })
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
/** Hãng giả: server tương thích OpenAI ở tts.vd.vn; khoá sai trả 401. */
function provider(url: string, auth: string | null): Response {
  if (auth !== `Bearer ${KEY}`) return json({ error: 'bad key' }, 401)
  if (url.endsWith('/v1/models')) return json({ data: [] })
  if (url.endsWith('/v1/audio/voices')) return json({ voices: ['lan', 'minh'] })
  if (url.endsWith('/v1/audio/speech')) return mp3()
  if (url.endsWith('/v1/audio/transcriptions')) return json({ text: 'xin chào bot' })
  return reply(url)
}

beforeAll(async () => {
  api = await startTestApi()
  const eg = api.deps.env.modelEgress as { fetch?: unknown; lookup?: unknown }
  eg.lookup = async () => ['203.0.113.7']
  eg.fetch = async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization')
    calls.push({ url, auth })
    return provider(url, auth)
  }
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan'); lan = rpcClient(api, lanCookie)
  otherCookie = await api.signUp('x@khac.vn', 'Khác'); khac = rpcClient(api, otherCookie)
  const me = await lan.me.get(); orgId = me.org.id
  const spaceId = (await lan.spaces.create({ name: 'Kế toán' })).id
  botId = (await lan.bots.create({ spaceId, name: 'Tín', mascot: 'lam' })).id
  await lan.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  thaoCookie = await api.signUp('thao@anphat.vn', 'Thảo'); thao = rpcClient(api, thaoCookie)
  thaoId = (await thao.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: thaoId, orgId, role: 'member' })
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  threadId = th!.id
})
afterAll(async () => { await api?.close() })

const compat = { kind: 'openai_compat' as const, apiKey: KEY, baseUrl: 'https://tts.vd.vn/v1', canSpeak: true, canListen: true }
let orgKeyId = ''

test('connect: quản trị thêm khoá công ty; khoá không ra khỏi server; có nhật ký', async () => {
  const k = await lan.voice.connect({ ...compat, label: 'Server giọng' })
  orgKeyId = k.id
  expect(k).toMatchObject({ scope: 'org', kind: 'openai_compat', keyHint: '9876', baseUrl: 'https://tts.vd.vn/v1', voiceCount: 2, status: 'ok', canManage: true })
  expect(JSON.stringify(k)).not.toContain(KEY)
  const [row] = await api.deps.systemDb.select().from(schema.voiceCredential).where(eq(schema.voiceCredential.id, k.id))
  expect(row!.apiKey).not.toContain(KEY)
  const [a] = await api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.action, 'voice_credential.add')))
  expect(a!.detail).toEqual({ label: 'Server giọng', kind: 'openai_compat' })
  expect(JSON.stringify(a)).not.toContain(KEY)
  // Thành viên thấy khoá công ty nhưng không thấy địa chỉ, không quản lý được.
  const tl = await thao.voice.list()
  expect(tl.keys).toEqual([expect.objectContaining({ id: k.id, baseUrl: null, canManage: false })])
  expect(JSON.stringify(tl)).not.toContain(KEY)
  expect(tl.canAddOrg).toBe(false)
  await expect(thao.voice.connect({ ...compat, scope: 'org' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(thao.voice.check({ credentialId: k.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(thao.voice.remove({ credentialId: k.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(khac.voice.check({ credentialId: k.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('connect: khoá sai báo lỗi không lộ khoá; địa chỉ nội bộ bị chặn trước khi gọi', async () => {
  const e = await lan.voice.connect({ ...compat, apiKey: 'sk-sai-0000' }).catch((x: unknown) => x as { code: string; message: string })
  expect(e).toMatchObject({ code: 'BAD_REQUEST', message: 'Khoá giọng không hợp lệ hoặc hết quyền' })
  const n = calls.length
  for (const baseUrl of ['https://10.0.0.5', 'https://169.254.169.254', 'http://tts.vd.vn']) {
    await expect(lan.voice.connect({ ...compat, baseUrl })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  }
  expect(calls.length).toBe(n)
})

test('khoá riêng: thành viên thêm được khi công ty cho; quản trị không thấy khoá riêng; tắt công tắc thì chặn thêm mới', async () => {
  const mine = await thao.voice.connect({ ...compat, label: 'Của Thảo' })
  expect(mine.scope).toBe('personal')
  expect((await lan.voice.list()).keys.map((k) => k.id)).not.toContain(mine.id)
  expect((await thao.voice.list()).keys.map((k) => k.id)).toContain(mine.id)
  await expect(thao.admin.voice.get({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const v = await lan.admin.voice.set({ memberVoiceKeys: false })
  expect(v.memberVoiceKeys).toBe(false)
  await expect(thao.voice.connect({ ...compat })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await thao.voice.list()).canAddPersonal).toBe(false)
  // Khoá riêng không dùng được cho bot ở space thường.
  await expect(lan.voice.setBotVoice({ botId, credentialId: mine.id, voiceId: 'lan' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Quản trị xoá được khoá riêng khi có sự cố; không ghi nhật ký khoá công ty.
  expect(await lan.voice.remove({ credentialId: mine.id })).toEqual({ ok: true })
  await lan.admin.voice.set({ memberVoiceKeys: true })
  const acts = (await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.orgId, orgId))).map((a) => a.action)
  expect(acts.filter((a) => a === 'org.member_voice_keys')).toHaveLength(2)
  // Quản trị xoá khoá riêng của người khác: có nhật ký.
  expect(acts.filter((a) => a === 'voice_credential.remove')).toHaveLength(1)
})

test('giọng của bot: chỉ chủ bot/quản trị đổi; giọng phải có trong khoá', async () => {
  await expect(thao.voice.setBotVoice({ botId, credentialId: orgKeyId, voiceId: 'lan' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(lan.voice.setBotVoice({ botId, credentialId: orgKeyId, voiceId: 'khong-co' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(khac.voice.voices({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  let v = await thao.voice.voices({ botId })
  expect(v).toMatchObject({ canEdit: false, current: null, orgDefault: null })
  expect(v.options[0]!.voices.map((x) => x.id)).toEqual(['lan', 'minh'])
  await lan.admin.voice.set({ voice: { credentialId: orgKeyId, voiceId: 'minh' } })
  expect((await thao.voice.voices({ botId })).orgDefault).toMatchObject({ voiceId: 'minh', name: 'minh', label: 'Server giọng' })
  await lan.voice.setBotVoice({ botId, credentialId: orgKeyId, voiceId: 'lan' })
  v = await lan.voice.voices({ botId })
  expect(v).toMatchObject({ canEdit: true, current: { credentialId: orgKeyId, voiceId: 'lan' } })
})

async function botSays(text: string) {
  const id = crypto.randomUUID()
  await api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { id, threadId, role: 'bot', blocks: [{ type: 'text', text }] }))
  return id
}
const get = (path: string, cookie: string) => api.request(path, { headers: { cookie } })

test('đọc to: trả mp3 theo đoạn, ghi sổ; lần hai trúng lưu tạm không gọi hãng, không ghi sổ; người ngoài 404; chọn trình duyệt 409', async () => {
  const long = Array.from({ length: 30 }, (_, i) => `Câu số ${i + 1} của bản tin sáng nay có nhiều chữ để chia đoạn.`).join(' ')
  const id = await botSays(`**Bản tin**\n\n${long}`)
  const before = calls.length
  const r = await get(`/api/voice/read?messageId=${id}&part=0`, lanCookie)
  expect(r.status).toBe(200)
  expect(r.headers.get('content-type')).toBe('audio/mpeg')
  expect(Number(r.headers.get('x-parts'))).toBeGreaterThan(1)
  expect(Buffer.from(await r.arrayBuffer()).subarray(0, 3).toString()).toBe('ID3')
  expect(calls.length).toBe(before + 1)
  const usage = async () => api.deps.systemDb.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.orgId, orgId), eq(schema.usageRecord.kind, 'tts_read')))
  const u1 = await usage()
  expect(u1).toHaveLength(1)
  expect(u1[0]).toMatchObject({ unit: 'char', model: 'openai_compat', botId })
  expect(u1[0]!.units).toBeGreaterThan(100)
  expect(u1[0]!.units).toBeLessThanOrEqual(1000)
  // Thread riêng của Lan: Thảo cùng space cũng không đọc được tin.
  expect((await get(`/api/voice/read?messageId=${id}&part=0`, thaoCookie)).status).toBe(404)
  // Đọc lại: trúng lưu tạm.
  const r2 = await get(`/api/voice/read?messageId=${id}&part=0`, lanCookie)
  expect(r2.status).toBe(200)
  expect(calls.length).toBe(before + 1)
  expect(await usage()).toHaveLength(1)
  expect((await get(`/api/voice/read?messageId=${id}&part=99`, lanCookie)).status).toBe(404)
  expect((await get(`/api/voice/read?messageId=${id}&part=0`, otherCookie)).status).toBe(404)
  await lan.voice.setPref({ readWith: 'browser' })
  const r3 = await get(`/api/voice/read?messageId=${id}&part=0`, lanCookie)
  expect(r3.status).toBe(409)
  expect(await r3.json()).toEqual({ code: 'BROWSER' })
  await lan.voice.setPref({ readWith: 'bot' })
  expect((await get(`/api/voice/read?messageId=${id}&part=0`, '')).status).toBe(401)
})

test('đọc to: hãng lỗi trả 502 kèm mã, không lộ gì', async () => {
  const id = await botSays('Một câu khác chưa có trong lưu tạm.')
  const eg = api.deps.env.modelEgress as { fetch?: unknown }
  const keep = eg.fetch
  eg.fetch = async () => json({ error: KEY }, 429)
  try {
    const r = await get(`/api/voice/read?messageId=${id}&part=0`, lanCookie)
    expect(r.status).toBe(502)
    expect(await r.text()).toBe(JSON.stringify({ code: 'QUOTA' }))
  } finally { eg.fetch = keep }
})

test('nghe thử: chỉ giọng của khoá bot dùng được', async () => {
  const ok = await get(`/api/voice/preview?botId=${botId}&credentialId=${orgKeyId}&voiceId=lan`, thaoCookie)
  expect(ok.status).toBe(200)
  expect((await get(`/api/voice/preview?botId=${botId}&credentialId=${orgKeyId}&voiceId=x`, thaoCookie)).status).toBe(404)
  expect((await get(`/api/voice/preview?botId=${botId}&credentialId=${orgKeyId}&voiceId=lan`, otherCookie)).status).toBe(404)
})

function audioForm(o: { size?: number; botId?: string; seconds?: number } = {}) {
  const f = new FormData()
  f.set('audio', new Blob([new Uint8Array(o.size ?? 2000)], { type: 'audio/webm;codecs=opus' }), 'ghi-am.webm')
  f.set('lang', 'vi-VN'); f.set('seconds', String(o.seconds ?? 4.2))
  if (o.botId) f.set('botId', o.botId)
  return f
}
const post = (cookie: string, body: FormData) => api.request('/api/voice/transcribe', { method: 'POST', headers: { cookie }, body })

test('nhận giọng: chưa có khoá → 409; có khoá công ty → chữ, ghi sổ giây; quá cỡ 413; bot người ngoài 404', async () => {
  expect((await post(lanCookie, audioForm({ botId }))).status).toBe(409)
  await lan.admin.voice.set({ sttCredentialId: orgKeyId })
  const r = await post(lanCookie, audioForm({ botId }))
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ text: 'xin chào bot' })
  const [u] = await api.deps.systemDb.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.orgId, orgId), eq(schema.usageRecord.kind, 'stt')))
  expect(u).toMatchObject({ units: 5, unit: 'second', botId })
  expect((await post(lanCookie, audioForm({ botId, seconds: 999 }))).status).toBe(200)
  const all = await api.deps.systemDb.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.orgId, orgId), eq(schema.usageRecord.kind, 'stt')))
  expect(all.map((x) => x.units ?? 0).sort((a, b) => a - b)).toEqual([5, 60])
  expect((await post(lanCookie, audioForm({ botId, size: 3 * 1024 * 1024 }))).status).toBe(413)
  // Khai 0 giây: sổ ước theo dung lượng (128 kbps), không ghi 0.
  expect((await post(lanCookie, audioForm({ botId, size: 160_000, seconds: 0 }))).status).toBe(200)
  const zero = await api.deps.systemDb.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.orgId, orgId), eq(schema.usageRecord.kind, 'stt')))
  expect(zero.map((x) => x.units)).toContain(10)
  // Người ngoài: không có khoá nhận giọng của công ty mình.
  expect((await post(otherCookie, audioForm({ botId }))).status).toBe(409)
  await thao.voice.setPref({ sttWith: 'org' })
  expect((await post(thaoCookie, audioForm({}))).status).toBe(404)
  // Khoá không có / không thấy thì từ chối.
  await expect(thao.voice.setPref({ sttWith: 'khong-co' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('NC15b: chạm trần chi tiêu → đọc to và nhận giọng trả 402, không gọi hãng', async () => {
  const { setBudget } = await import('@aris/db')
  const me = await lan.me.get()
  await setBudget(api.deps.systemDb, { orgId, scope: 'org', monthlyUsd: 1, by: me.user.id })
  const month = new Date().toISOString().slice(0, 7)
  await api.deps.systemDb.insert(schema.spendMonth).values({ orgId, month, scope: 'org', scopeId: orgId, usd: '2' }).onConflictDoNothing()
  try {
    const id = await botSays('Một câu mới hoàn toàn để không trúng lưu tạm nào cả.')
    const before = calls.length
    const r = await get(`/api/voice/read?messageId=${id}&part=0`, lanCookie)
    expect(r.status).toBe(402)
    expect(await r.json()).toEqual({ message: 'Đã chạm trần chi tiêu.' })
    const t = await post(lanCookie, audioForm({ botId }))
    expect(t.status).toBe(402)
    expect(calls.length).toBe(before)
  } finally {
    await api.deps.systemDb.delete(schema.spendMonth).where(eq(schema.spendMonth.orgId, orgId))
    await api.deps.systemDb.delete(schema.budget).where(eq(schema.budget.orgId, orgId))
  }
})

test('quản trị: đổi giọng mặc định và khoá nhận giọng ghi nhật ký trước/sau; xoá khoá công ty ghi nhật ký và bot về theo công ty', async () => {
  const acts = async () => (await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.orgId, orgId)))
  const vd = (await acts()).filter((a) => a.action === 'org.voice_default')
  expect(vd.at(-1)!.detail).toEqual({ before: null, after: { credentialId: orgKeyId, voiceId: 'minh' } })
  expect((await acts()).find((a) => a.action === 'org.stt_default')!.detail).toEqual({ before: null, after: orgKeyId })
  await lan.voice.remove({ credentialId: orgKeyId })
  expect((await acts()).filter((a) => a.action === 'voice_credential.remove')).toHaveLength(2)
  expect((await acts()).filter((a) => a.action === 'org.voice_default').at(-1)!.detail).toEqual({ before: { credentialId: orgKeyId, voiceId: 'minh' }, after: null })
  expect((await acts()).filter((a) => a.action === 'org.stt_default').at(-1)!.detail).toEqual({ before: orgKeyId, after: null })
  const [b] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId))
  expect(b!.voiceCredentialId).toBeNull()
  expect(await lan.admin.voice.get({})).toMatchObject({ voiceCredentialId: null, sttCredentialId: null, speakKeys: [] })
})

test('tệp âm thanh xem inline khi ?view=1', async () => {
  const f = new FormData()
  f.set('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }), 'ban-tin.mp3'); f.set('botId', botId)
  const up = await api.request('/api/files', { method: 'POST', headers: { cookie: lanCookie }, body: f })
  const { id } = await up.json() as { id: string }
  expect((await get(`/api/files/${id}?view=1`, lanCookie)).headers.get('content-disposition')).toMatch(/^inline/)
  expect((await get(`/api/files/${id}`, lanCookie)).headers.get('content-disposition')).toMatch(/^attachment/)
  // Range cho Safari: 206 đúng khoảng; ngoài cỡ 416.
  const part = await api.request(`/api/files/${id}?view=1`, { headers: { cookie: lanCookie, range: 'bytes=1-' } })
  expect(part.status).toBe(206)
  expect(part.headers.get('content-range')).toBe('bytes 1-2/3')
  expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([2, 3])
  expect((await api.request(`/api/files/${id}`, { headers: { cookie: lanCookie, range: 'bytes=9-' } })).status).toBe(416)
})
