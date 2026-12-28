// NC23a: link chỉ đọc chia sẻ hội thoại: RPC threads.shares.* và GET /public/share/<key>.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { appendMessage, putSecret, schema } from '@aris/db'
import { SHARE_ACTIVE_MAX } from '@aris/contracts'
import { buildRedact, rangeFor, sharedCardOf } from '../src/chat-share.ts'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, spaceId: string, botId: string, orgId: string, threadId: string

const post = (role: 'user' | 'bot' | 'system', blocks: Array<Record<string, unknown>>) =>
  api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId, role, blocks: blocks as never }))
const get = (key: string) => api.request(`/public/share/${key}`)
test('đường cũ /public/chia-se/<key> vẫn trả như /public/share/<key>', async () => {
  const res = await api.request('/public/chia-se/abc')
  expect(res.status).toBe(404); expect(await res.json()).toEqual({ code: 'NOT_FOUND' })
})
const KEY = 'sk-abcdefghijklmnop1234567890'

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  ;[{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  const lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: lanId, orgId, role: 'member' })
  botId = (await minh.bots.create({ spaceId, name: 'Soạn thư' })).id
  const me = await minh.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
  threadId = (await minh.threads.history({ botId })).threadId
  await post('user', [{ type: 'text', text: 'Xin chào' }])
  await post('bot', [{ type: 'text', text: `Chào bạn, khoá của tôi là ${KEY} nhé` }, { type: 'card', card: { kind: 'approval', id: 'a1', title: 'Duyệt chi' } },
    { type: 'card', card: { kind: 'search', id: 's1', queries: ['q'], source: 'web', resultCount: 1, results: [{ title: 'T', url: 'https://x.vn' }] } }, { type: 'file', fileId: 'f1', name: 'bao-cao.pdf', mime: 'application/pdf', size: 9 }])
  await post('bot', [{ type: 'card', card: { kind: 'suggest', items: ['a'] } }])
  await post('system', [{ type: 'text', text: 'Tin hệ thống không được lộ' }])
})
afterAll(async () => { await api?.close() })

test('sharedCardOf: thẻ hiện được giữ, thẻ khác ẩn, drafts lấy bản cuối, citations chỉ tên', () => {
  expect(sharedCardOf({ kind: 'approval' })).toEqual({ kind: 'hidden' })
  expect(sharedCardOf({ kind: 'suggest', items: ['a'] })).toEqual({ kind: 'hidden' })
  expect(sharedCardOf({ kind: 'plot', id: 'p' })).toMatchObject({ kind: 'plot' })
  expect(sharedCardOf({ kind: 'citations', items: [{ n: 1, title: 'Sổ tay', chunkId: 'secret', sourceId: 's' }] })).toEqual({ kind: 'citations', items: [{ title: 'Sổ tay' }] })
  const d = sharedCardOf({ kind: 'drafts', id: 'd', type: 'post', chosen: 1, edited: { '1': { body: 'Sửa' } }, variants: [{ label: 'A', body: 'a' }, { label: 'B', body: 'b' }] }) as { variants: Array<{ body: string }>; edited: object }
  expect(d.variants.map((v) => v.body)).toEqual(['a', 'Sửa']); expect(d.edited).toEqual({})
})

test('preview và create: đếm tin, thẻ ẩn, chỗ bí mật; GET đúng số tin, che khoá, thẻ approval ẩn, không tin sau lúc tạo', async () => {
  const p = await minh.threads.shares.preview({ botId, scope: 'all' })
  expect(p).toMatchObject({ messages: 3, hiddenCards: 2, secrets: 1 })
  expect(typeof p.from).toBe('string')
  const s = await minh.threads.shares.create({ botId, scope: 'all', expiry: '30d' })
  expect(s.secrets).toBe(1); expect(s.url).toMatch(/^http:\/\/localhost:3100\/share\/[A-Za-z0-9_-]{32}$/)
  const key = s.url.split('/').pop()!
  await post('bot', [{ type: 'text', text: 'Tin sau lúc tạo' }])
  const r = await get(key)
  expect(r.status).toBe(200)
  const body = await r.json() as { botName: string; messages: Array<{ role: string; text: string; cards: Array<{ kind: string }>; files: string[] }> }
  expect(body.botName).toBe('Soạn thư'); expect(body.messages).toHaveLength(3)
  const raw = JSON.stringify(body)
  expect(raw).not.toContain(KEY); expect(raw).toContain('khoá bị che'); expect(raw).not.toContain('Tin sau lúc tạo'); expect(raw).not.toContain('Duyệt chi')
  expect(body.messages[1]!.cards.map((c) => c.kind)).toEqual(['hidden', 'search']); expect(body.messages[1]!.files).toEqual(['bao-cao.pdf'])
  expect(body.messages[2]!.cards).toEqual([{ kind: 'hidden' }])
  expect(r.headers.get('cache-control')).toBe('no-store'); expect(r.headers.get('x-robots-tag')).toBe('noindex, nofollow'); expect(r.headers.get('referrer-policy')).toBe('no-referrer')
  expect(r.headers.get('set-cookie')).toBeNull(); expect(r.headers.get('access-control-allow-origin')).toBeNull()
  expect((await minh.threads.shares.list({ botId }))[0]!.viewCount).toBe(1)
})

test('thẻ có trường lạ: trường đó không ra JSON; plot, search, drafts dựng theo danh sách cho phép', () => {
  const plot = sharedCardOf({ kind: 'plot', id: 'p', title: 'T', plotKind: 'bar', x: 'a', y: ['b'], rows: [{ a: 1, b: 2 }], rowCount: 1, runId: 'LA1', internal: 'LA2' })
  const search = sharedCardOf({ kind: 'search', id: 's', queries: ['q'], source: 'Brave', resultCount: 1, results: [{ title: 'T', url: 'https://x.vn', snippet: 'LA3' }], debug: 'LA4' })
  const drafts = sharedCardOf({ kind: 'drafts', id: 'd', type: 'email', to: 'a@b.vn', chosen: null, edited: {}, variants: [{ label: 'A', subject: 's', body: 'b', extra: 'LA5' }, { label: 'B', body: 'c' }], stray: 'LA6' })
  const raw = JSON.stringify([plot, search, drafts])
  for (const x of ['LA1', 'LA2', 'LA3', 'LA4', 'LA5', 'LA6', 'a@b.vn', '"id":"d"']) expect(raw).not.toContain(x)
  expect(plot).toMatchObject({ kind: 'plot', rows: [{ a: 1, b: 2 }], rowCount: 1 })
  expect(search).toMatchObject({ results: [{ title: 'T', url: 'https://x.vn' }] })
})

test('token 40 ký tự không tiền tố trong tin người bị che và được preview đếm; URL thường không bị che; tin system và tin sau không ra', async () => {
  const tok = 'Qx7LmN2pRs9TuVw3YzAb4CdEf5GhJk6MnPq8StUv'
  const url = 'https://example.com/docs/getting-started'
  const before = (await minh.threads.shares.preview({ botId, scope: 'all' })).secrets
  await post('user', [{ type: 'text', text: `token ${tok} và link ${url}` }])
  const p = await minh.threads.shares.preview({ botId, scope: 'all' })
  expect(p.secrets).toBeGreaterThanOrEqual(before + 1)
  const s = await minh.threads.shares.create({ botId, scope: 'all', expiry: '7d' })
  expect(s.secrets).toBe(p.secrets)
  const raw = await (await get(s.url.split('/').pop()!)).text()
  expect(raw).not.toContain(tok); expect(raw).toContain(url); expect(raw).not.toContain('Tin hệ thống')
  expect(JSON.parse(raw).messages.map((m: { role: string }) => m.role).every((r: string) => r === 'user' || r === 'bot')).toBe(true)
})

test('che chuỗi khoá trong query, fragment, userinfo của URL và dấu che giả do người gõ; path thường và dấu che thật được giữ, token trong path (Telegram, Discord) bị che', () => {
  const tok = 'Qx7LmN2pRs9TuVw3YzAb4CdEf5GhJk6MnPq8StUv'
  const r = buildRedact([{ name: 'mat_khau', value: 'huyen-thoai-2026' }])
  const q = r(`https://x.vn/a?token=${tok}`), f = r(`https://x.vn/a#${tok}`), u = r(`https://u:${tok}@h.vn/`), u2 = r(`https://${tok}@h.vn/`)
  for (const o of [q, f, u, u2]) expect(o).not.toContain(tok)
  expect(q).toContain('https://x.vn/a?token='); expect(f).toContain('https://x.vn/a#')
  expect(r('https://example.com/docs/getting-started')).toBe('https://example.com/docs/getting-started')
  const tg = 'bot123456789:AAEhBP0av28rZPsB4oM6yD3qWx7LmN2pRs9T', dc = 'Qx7LmN2pRs9TuVw3YzAb4CdEf5GhJk6MnPq8StUvWxYz0123456789_-abcd'
  const t1 = r(`https://api.telegram.org/${tg}/sendMessage`), t2 = r(`https://discord.com/api/webhooks/123456789012345678/${dc}`)
  expect(t1).not.toContain('AAEhBP0av28rZPsB4oM6yD3qWx7LmN2pRs9T'); expect(t1).toContain('https://api.telegram.org/');
  expect(t2).not.toContain(dc); expect(t2).toContain('https://discord.com')
  const sl = 'https://hooks.slack.com/services/T01ABCDEF/B02GHIJKL/Xy7Lm2Np9Rs4Tu6Vw8Yz0Ab1'
  const t3 = r(sl); expect(t3).not.toContain('Xy7Lm2Np9Rs4Tu6Vw8Yz0Ab1'); expect(t3).toContain('hooks.slack.com/services/T01ABCDEF/B02GHIJKL/')
  for (const u of ['https://github.com/anthropics/claude-code/blob/main/README.md', 'https://vnexpress.net/gia-vang-hom-nay-tang-manh-sau-phien-giam-sau-4801234.html', 'https://docs.example.com/docs/en/getting-started/installation']) expect(r(u)).toBe(u)
  const nt = r('https://www.notion.so/team/Ke-hoach-quy-4-2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e')
  expect(nt).toBe('https://www.notion.so/team/Ke-hoach-quy-4-[khoá bị che · 32 ký tự]')
  const gd = r('https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'), sha = r('https://github.com/a/b/commit/' + 'a1b2c3d4e5'.repeat(4))
  expect(gd).not.toContain('1BxiMVs0XRA5'); expect(gd).toContain('/edit'); expect(sha).not.toContain('a1b2c3d4e5a1b2')
  expect(r(`https://x.vn/a?token=${tok}`)).not.toContain(tok)
  for (const seg of [`live:${tok}`, `key;${tok}`, `${tok}~`]) expect(r(`https://h.io/v1/${seg}`)).not.toContain(tok)
  expect(r('https://h.io/v1/ve:abc')).toBe('https://h.io/v1/ve:abc')
  expect(r(`[bí mật: ${tok}]`)).not.toContain(tok)
  expect(r('mk huyen-thoai-2026')).toBe('mk [bí mật: mat_khau]')
  expect(r('đã có [bí mật: mat_khau] rồi')).toBe('đã có [bí mật: mat_khau] rồi')
})

test('bí mật đã lưu của space bị che trên link', async () => {
  const [u] = await api.deps.systemDb.select().from(schema.user).where(eq(schema.user.email, 'minh@anphat.vn'))
  await api.deps.systemDb.transaction((tx) => putSecret(tx, api.deps.env.masterKey, { orgId, spaceId, createdBy: u!.id, name: 'mat_khau', value: 'huyen-thoai-2026' } as never))
  await post('user', [{ type: 'text', text: 'mật khẩu là huyen-thoai-2026' }])
  const s = await minh.threads.shares.create({ botId, scope: 'all', expiry: '7d' })
  const raw = await (await get(s.url.split('/').pop()!)).text()
  expect(raw).not.toContain('huyen-thoai-2026'); expect(raw).toContain('[bí mật: mat_khau]')
})

test('key sai dạng 404; key không có 404 GONE; thu hồi 404', async () => {
  expect((await get('abc')).status).toBe(404)
  const miss = await get('A'.repeat(32)); expect(miss.status).toBe(404); expect(await miss.json()).toEqual({ code: 'GONE' })
  const s = await minh.threads.shares.create({ botId, scope: 'all', expiry: 'never' })
  const key = s.url.split('/').pop()!
  expect((await get(key)).status).toBe(200)
  await minh.threads.shares.revoke({ id: s.id })
  expect((await get(key)).status).toBe(404)
  await expect(minh.threads.shares.revoke({ id: s.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('hết hạn 404', async () => {
  const s = await minh.threads.shares.create({ botId, scope: 'all', expiry: '7d' })
  const key = s.url.split('/').pop()!
  await api.deps.systemDb.update(schema.threadShare).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.threadShare.id, s.id))
  expect((await get(key)).status).toBe(404)
})

test('scope session: phiên đầu (dòng tạo chậm sau tin đầu) vẫn tính từ tin đầu của thread', async () => {
  const all = (await minh.threads.shares.preview({ botId, scope: 'all' })).messages
  await api.deps.systemDb.execute(sql`select pg_sleep(0.05)`)
  await api.deps.systemDb.insert(schema.chatSession).values({ orgId, spaceId, threadId, segment: 1, reason: 'first', startedAt: sql`clock_timestamp()` as never })
  expect((await minh.threads.shares.preview({ botId, scope: 'session' })).messages).toBe(all)
})

test('scope session: từ tin đầu của segment đang mở', async () => {
  const before = (await minh.threads.shares.preview({ botId, scope: 'all' })).messages
  // Mốc phiên lấy theo đồng hồ DB, đặt sau mọi tin đã có và trước tin mới (không dùng đồng hồ JS).
  await api.deps.systemDb.execute(sql`select pg_sleep(0.05)`)
  await api.deps.systemDb.insert(schema.chatSession).values({ orgId, spaceId, threadId, segment: 2, reason: 'user', startedAt: sql`clock_timestamp()` as never })
  await api.deps.systemDb.execute(sql`select pg_sleep(0.05)`)
  await post('user', [{ type: 'text', text: 'Phiên mới' }])
  const p = await minh.threads.shares.preview({ botId, scope: 'session' })
  expect(p.messages).toBe(1); expect(before).toBeGreaterThan(1)
  const s = await minh.threads.shares.create({ botId, scope: 'session', expiry: '7d' })
  const body = await (await get(s.url.split('/').pop()!)).json() as { messages: Array<{ text: string }> }
  expect(body.messages.map((m) => m.text)).toEqual(['Phiên mới'])
})

test('người khác cùng space không list, revoke, create (thread của mình trống) được; link của người tạo vẫn mở', async () => {
  const s = await minh.threads.shares.create({ botId, scope: 'all', expiry: '7d' })
  await expect(lan.threads.shares.create({ botId, scope: 'all', expiry: '7d' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await lan.threads.shares.preview({ botId, scope: 'all' })).toMatchObject({ messages: 0 })
  expect(await api.deps.systemDb.select().from(schema.thread).where(and(eq(schema.thread.botId, botId), eq(schema.thread.userId, (await lan.me.get()).user.id)))).toHaveLength(0)
  expect(await lan.threads.shares.list({ botId })).toEqual([])
  await expect(lan.threads.shares.revoke({ id: s.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await get(s.url.split('/').pop()!)).status).toBe(200)
})

test('tối đa 20 link còn hiệu lực', async () => {
  const bot2 = (await minh.bots.create({ spaceId, name: 'Hai' })).id
  const th2 = (await minh.threads.history({ botId: bot2 })).threadId
  await api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: th2, role: 'user', blocks: [{ type: 'text', text: 'x' }] }))
  for (let i = 0; i < SHARE_ACTIVE_MAX; i++) await minh.threads.shares.create({ botId: bot2, scope: 'all', expiry: '7d' })
  await expect(minh.threads.shares.create({ botId: bot2, scope: 'all', expiry: '7d' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('Đã có 20 link') })
})

test('chat_share=false: create FORBIDDEN, link cũ 404; bật lại thì mở lại', async () => {
  const s = await minh.threads.shares.create({ botId, scope: 'all', expiry: '7d' })
  const key = s.url.split('/').pop()!
  await minh.admin.orgPolicy.set({ chatShare: false })
  await expect(minh.threads.shares.create({ botId, scope: 'all', expiry: '7d' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await get(key)).status).toBe(404)
  await minh.admin.orgPolicy.set({ chatShare: true })
  expect((await get(key)).status).toBe(200)
})

test('audit có chat_share.create và chat_share.revoke', async () => {
  const rows = await api.deps.systemDb.select({ a: schema.auditEvent.action }).from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId)))
  const acts = rows.map((r) => r.a)
  expect(acts).toContain('chat_share.create'); expect(acts).toContain('chat_share.revoke')
  expect(JSON.stringify(await api.deps.systemDb.select().from(schema.auditEvent))).not.toContain(KEY)
})

test('60 lần/phút từ một IP vẫn 200, lần 61 là 429 (IP riêng, không phụ thuộc test trước)', async () => {
  const h = { 'x-forwarded-for': '203.0.113.77' }
  const key = (await minh.threads.shares.create({ botId, scope: 'all', expiry: '7d' })).url.split('/').pop()!
  const hit = () => api.request(`/public/share/${key}`, { headers: h })
  const first = await Promise.all(Array.from({ length: 60 }, () => hit()))
  expect(first.every((r) => r.status === 200)).toBe(true)
  const last = await hit()
  expect(last.status).toBe(429); expect(last.headers.get('cache-control')).toBe('no-store')
})

test('scope session của phiên tự đổi idle: gồm tin người kích đổi (ghi trước dòng phiên) và các tin sau vạch, không gồm tin phiên cũ', async () => {
  await post('bot', [{ type: 'text', text: 'Trả lời phiên cũ' }])
  await post('user', [{ type: 'text', text: 'Câu mở phiên idle' }])
  await api.deps.systemDb.execute(sql`select pg_sleep(0.05)`)
  await api.deps.systemDb.insert(schema.chatSession).values({ orgId, spaceId, threadId, segment: 3, reason: 'idle', startedAt: sql`clock_timestamp()` as never })
  await post('system', [{ type: 'card', card: { kind: 'session_divider', reason: 'idle', segment: 3 } }])
  await post('bot', [{ type: 'text', text: 'Trả lời phiên idle' }])
  expect((await minh.threads.shares.preview({ botId, scope: 'session' })).messages).toBe(2)
  const s = await minh.threads.shares.create({ botId, scope: 'session', expiry: '7d' })
  const body = await (await get(s.url.split('/').pop()!)).json() as { messages: Array<{ text: string }> }
  expect(body.messages.map((m) => m.text)).toEqual(['Câu mở phiên idle', 'Trả lời phiên idle'])
})

test('preview cũng FORBIDDEN khi công ty tắt chia sẻ (M7)', async () => {
  await minh.admin.orgPolicy.set({ chatShare: false })
  try { await expect(minh.threads.shares.preview({ botId, scope: 'all' })).rejects.toMatchObject({ code: 'FORBIDDEN' }) }
  finally { await minh.admin.orgPolicy.set({ chatShare: true }) }
  await expect(minh.threads.shares.preview({ botId, scope: 'all' })).resolves.toBeTruthy()
})

test('quá trần: giữ tin MỚI nhất, from/to khớp phần hiện (M1)', async () => {
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  const msgs = await api.deps.systemDb.select({ seq: schema.message.seq }).from(schema.message).where(and(eq(schema.message.threadId, threadId), inArray(schema.message.role, ['user', 'bot']))).orderBy(schema.message.seq)
  expect(msgs.length).toBeGreaterThan(3)
  const r = await rangeFor(api.deps.systemDb, th!, 'all', 3)
  expect(r).toEqual({ from: msgs.at(-3)!.seq, to: Number(th!.nextSeq) - 1 })
  expect(await rangeFor(api.deps.systemDb, th!, 'all', msgs.length + 5)).toEqual({ from: 1, to: Number(th!.nextSeq) - 1 })
})

test('thu hồi link khi gỡ người tạo khỏi space (I1)', async () => {
  const lanId = (await lan.me.get()).user.id
  // Link của Lan trên thread riêng của Lan với bot của Minh.
  const lanTh = (await lan.threads.history({ botId })).threadId
  await api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: lanTh, role: 'user', blocks: [{ type: 'text', text: 'chào' }] }))
  const s = await lan.threads.shares.create({ botId, scope: 'all', expiry: 'never' })
  const key = s.url.split('/').pop()!
  expect((await get(key)).status).toBe(200)
  await minh.spaces.removeMember({ spaceId, userId: lanId })
  const [row] = await api.deps.systemDb.select().from(schema.threadShare).where(eq(schema.threadShare.id, s.id))
  expect(row!.revokedAt).not.toBeNull()
  expect((await get(key)).status).toBe(404)
})
