// Thẻ duyệt mở link công khai trang App (NC8b): request_public_app đăng thẻ app-public và chờ; api ghi app_page rồi gọi answer.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, publishVersion, readMessage, runMigrations, schema, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { AppPublicRequests, isAppPublicCall } from '../src/app-public.ts'
import { internalApp } from '../src/internal-api.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let cards: Array<Record<string, any>>, updates: Array<Record<string, any>>
const projector = {
  postCard: async (_s: string, _r: string | undefined, c: Record<string, unknown>, _th?: string, messageId?: string) => { cards.push(c); return messageId ?? 'm1' },
  updateCard: async (_m: string, c: Record<string, unknown>) => { updates.push(c) },
}
let reqs: AppPublicRequests
const until = async (f: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await new Promise((r) => setTimeout(r, 10)) } }
const call = (args: Record<string, unknown>, o: { botId?: string; runId?: string; scope?: string } = {}) =>
  (o.scope ? reqs.request(o.scope, mk(args, o)) : reqs.request('space:s1', mk(args, o)))
const mk = (args: Record<string, unknown>, o: { botId?: string; runId?: string }) =>
  ({ type: 'computer.call' as const, callId: 'c', botId: o.botId ?? 'b1', runId: o.runId ?? 'r1', tool: 'request_public_app', args })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'o1' }])
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u1' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Na' }])
  await db.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' }])
  await db.insert(schema.run).values([{ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' }, { id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', tainted: true }])
  for (const [botId, slug] of [['b1', 'doanh-so'], ['b1', 'tu-choi'], ['b1', 'nhiem'], ['b1', 'het-gio'], ['b2', 'cua-khac']] as const)
    await db.transaction((tx) => publishVersion(tx, master, { botId, slug, title: `Trang ${slug}`, html: `<p>${slug}</p>`, assets: [], runId: null, userId: null }))
})
afterAll(async () => { await end?.(); await t?.drop() })
beforeEach(() => { cards = []; updates = []; reqs = new AppPublicRequests({ db, projector, baseUrl: 'https://aris.vn' }) })

it('nhận diện lời gọi của bridge', () => {
  expect(isAppPublicCall('app.requestPublic')).toBe(true)
  expect(isAppPublicCall('app.list')).toBe(false)
})

it('đăng thẻ app-public, chờ; trả lời duyệt thì bot nhận url, không có mật khẩu', async () => {
  const p = reqs.request('space:s1', mk({ slug: 'doanh-so', needPassword: true, pin: true, expiresAt: '2099-01-01T00:00:00.000Z' }, {}))
  await until(() => cards.length === 1)
  expect(cards[0]).toMatchObject({ kind: 'app-public', botId: 'b1', title: 'Trang doanh-so', needPassword: true, pin: true, state: 'waiting', version: 1, tainted: false, expiresAt: '2099-01-01T00:00:00.000Z' })
  expect(JSON.stringify(cards[0])).not.toMatch(/password"?:\s*"/)
  // api đã ghi app_page (giả lập: đặt public_key, băm và bản ghim trực tiếp) rồi gọi answer.
  const [v] = await db.select({ id: schema.appVersion.id }).from(schema.appVersion).innerJoin(schema.appPage, eq(schema.appPage.id, schema.appVersion.pageId)).where(eq(schema.appPage.slug, 'doanh-so'))
  await db.update(schema.appPage).set({ publicKey: 'K'.repeat(32), passwordHash: 'scrypt$x$y', pinnedVersionId: v!.id, expiresAt: new Date('2099-01-01T00:00:00.000Z') }).where(eq(schema.appPage.slug, 'doanh-so'))
  expect(await reqs.answer({ cardId: cards[0]!.id, decision: 'approved', userName: 'Minh' })).toBe(true)
  const r = JSON.parse((await p).text)
  expect(r).toEqual({ ok: true, url: `https://aris.vn/a/${'K'.repeat(32)}/`, version: 1, password: true, expiresAt: '2099-01-01T00:00:00.000Z' })
  expect(JSON.stringify(r)).not.toContain('scrypt')
  expect(updates.at(-1)).toMatchObject({ kind: 'app-public', state: 'approved', decidedBy: 'Minh' })
  // Đã xử lý: trả lời lần hai không còn tác dụng.
  expect(await reqs.answer({ cardId: cards[0]!.id, decision: 'approved', userName: 'Minh' })).toBe(false)
})

it('appOrigin có thì link theo appOrigin', async () => {
  reqs = new AppPublicRequests({ db, projector, baseUrl: 'https://aris.vn', appOrigin: 'https://app.aris.vn/' })
  const p = call({ slug: 'doanh-so' })
  await until(() => cards.length === 1)
  expect(await reqs.answer({ cardId: cards[0]!.id, decision: 'approved', userName: 'Minh' })).toBe(true)
  expect(JSON.parse((await p).text).url).toBe(`https://app.aris.vn/a/${'K'.repeat(32)}/`)
})

it('từ chối → ok false; thẻ không tồn tại hoặc đã xử lý → answer trả false', async () => {
  const p = call({ slug: 'tu-choi' })
  await until(() => cards.length === 1)
  expect(await reqs.answer({ cardId: 'khong-co', decision: 'denied', userName: 'Minh' })).toBe(false)
  expect(await reqs.answer({ cardId: cards[0]!.id, decision: 'denied', userName: 'Minh' })).toBe(true)
  const out = await p
  expect(out.ok).toBe(true)
  expect(JSON.parse(out.text)).toEqual({ ok: false, reason: 'denied' })
  expect(updates.at(-1)).toMatchObject({ state: 'denied', decidedBy: 'Minh' })
  expect(await reqs.answer({ cardId: cards[0]!.id, decision: 'approved', userName: 'Minh' })).toBe(false)
})

it('hết 24 giờ (rút ngắn trong test): thẻ expired, bot nhận reason expired', async () => {
  reqs = new AppPublicRequests({ db, projector, baseUrl: 'https://aris.vn', timeoutMs: 30 })
  const out = await call({ slug: 'het-gio' })
  expect(JSON.parse(out.text)).toEqual({ ok: false, reason: 'expired' })
  expect(updates.at(-1)).toMatchObject({ state: 'expired' })
  expect(await reqs.answer({ cardId: cards[0]!.id, decision: 'approved', userName: 'Minh' })).toBe(false)
})

it('lượt nhiễm: thẻ có tainted true', async () => {
  const p = call({ slug: 'nhiem' }, { runId: 'r2' })
  await until(() => cards.length === 1)
  expect(cards[0]).toMatchObject({ tainted: true, needPassword: false, pin: false, expiresAt: null })
  await reqs.answer({ cardId: cards[0]!.id, decision: 'denied', userName: 'Minh' }); await p
})

it('trang không thuộc bot: [NOT_FOUND]; bot khác space của runner: [DENIED]; tham số sai: [BAD_ARGS]', async () => {
  const nf = await call({ slug: 'cua-khac' })
  expect(nf).toMatchObject({ ok: false }); expect(nf.text).toMatch(/^\[NOT_FOUND\]/)
  const dn = await call({ slug: 'cua-khac' }, { botId: 'b2' })
  expect(dn.text).toMatch(/^\[DENIED\]/)
  for (const bad of [{}, { slug: 'doanh-so', expiresAt: 'mai' }, { slug: 'doanh-so', expiresAt: '2000-01-01T00:00:00Z' }, { slug: 'doanh-so', pin: 'co' }]) {
    const r = await call(bad)
    expect(r.text).toMatch(/^\[BAD_ARGS\]/)
  }
  expect(cards).toHaveLength(0)
})

it('Dừng phiên: thẻ chờ được đóng, bot nhận reason cancelled', async () => {
  const p = reqs.request('space:s1', { ...mk({ slug: 'tu-choi' }, {}), session: 'b1' as never })
  await until(() => cards.length === 1)
  expect(reqs.hasWaitingOf('b1')).toBe(true)
  reqs.cancelBot('b1' as never)
  expect(JSON.parse((await p).text)).toEqual({ ok: false, reason: 'cancelled' })
  expect(updates.at(-1)).toMatchObject({ state: 'expired' })
  expect(reqs.hasWaitingOf('b1')).toBe(false)
})

it('route nội bộ /internal/apps/answer: cần khoá nội bộ, kiểm thân, thẻ không chờ thì 404', async () => {
  const got: unknown[] = []
  const app = internalApp({} as never, 'bi-mat', { appAnswer: async (p) => { got.push(p); return p.cardId === 'the-cho' } })
  const post = (body: unknown, secret = 'bi-mat') => app.request('/internal/apps/answer', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })
  expect((await post({ cardId: 'the-cho', decision: 'approved', userName: 'Minh' }, 'sai')).status).toBe(403)
  expect((await post({ cardId: 'the-cho', decision: 'ok', userName: 'Minh' })).status).toBe(400)
  expect((await post({ cardId: 'the-cho', decision: 'approved', userName: 'Minh' })).status).toBe(200)
  expect((await post({ cardId: 'khac', decision: 'denied', userName: 'Minh' })).status).toBe(404)
  expect(got).toEqual([{ cardId: 'the-cho', decision: 'approved', userName: 'Minh' }, { cardId: 'khac', decision: 'denied', userName: 'Minh' }])
})

it('cập nhật thẻ lỗi sau khi duyệt: bot vẫn nhận url (link đã mở), không phải [INTERNAL]', async () => {
  reqs = new AppPublicRequests({ db, baseUrl: 'https://aris.vn', projector: { ...projector, updateCard: async () => { throw new Error('mất kết nối db') } } })
  const p = call({ slug: 'doanh-so' })
  await until(() => cards.length === 1)
  expect(await reqs.answer({ cardId: cards[0]!.id, decision: 'approved', userName: 'Minh' })).toBe(true)
  const out = await p
  expect(out.ok).toBe(true)
  expect(JSON.parse(out.text)).toMatchObject({ ok: true, url: `https://aris.vn/a/${'K'.repeat(32)}/` })
})

it('runtime khởi động lại: closeOrphanCards đóng thẻ app-public còn chờ của lượt đã kết thúc (expired)', async () => {
  await db.insert(schema.run).values({ id: 'r-cu', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'failed' })
  const id = crypto.randomUUID()
  const card = { kind: 'app-public', id, botId: 'b1', pageId: 'p', title: 'T', version: 1, pin: false, needPassword: false, expiresAt: null, tainted: false, state: 'waiting' }
  await db.transaction((tx) => appendMessage(tx, master, { id, threadId: 'th1', role: 'bot', blocks: [{ type: 'card', card }], runId: 'r-cu' }))
  await new Projector(db, master).closeOrphanCards()
  const m = await db.transaction((tx) => readMessage(tx, master, id))
  expect(m?.blocks[0]).toMatchObject({ type: 'card', card: { kind: 'app-public', state: 'expired' } })
})

it('thẻ app-public có dataWarning khi bản mới nhất đọc bảng; không có thì không có trường', async () => {
  await db.insert(schema.dataTable).values({ id: 'tbW', orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', createdBy: 'u1', columns: [{ id: 'c_k', name: 'Khách', type: 'text' }, { id: 'c_t', name: 'Tiền', type: 'number', number: { decimals: 0 } }] })
  await db.transaction((tx) => publishVersion(tx, master, { botId: 'b1', slug: 'co-bang', title: 'Có bảng', html: '<p>b</p>', assets: [], runId: null, userId: null,
    bindings: [{ name: 'don', tableId: 'tbW', columnIds: ['c_k', 'c_t'], filters: [], sort: [], limit: 10 }] }))
  const p = reqs.request('space:s1', mk({ slug: 'co-bang' }, {}))
  await until(() => cards.length === 1)
  expect(cards[0]!.dataWarning).toBe('Trang này hiện dữ liệu bảng cho bất kỳ ai có link: Đơn hàng (Khách, Tiền).')
  await reqs.answer({ cardId: cards[0]!.id, decision: 'denied', userName: 'Minh' }); await p
  const q = reqs.request('space:s1', mk({ slug: 'tu-choi' }, {}))
  await until(() => cards.length === 2)
  expect(cards[1]).not.toHaveProperty('dataWarning')
  await reqs.answer({ cardId: cards[1]!.id, decision: 'denied', userName: 'Minh' }); await q
})

it('dataWarning bỏ cột đã xoá và liệt kê cột lọc', async () => {
  await db.insert(schema.dataTable).values({ id: 'tbV', orgId: 'o1', spaceId: 's1', name: 'Kho', createdBy: 'u1', columns: [
    { id: 'c_a', name: 'Mã', type: 'text' }, { id: 'c_b', name: 'Cũ', type: 'text', archived: true }, { id: 'c_c', name: 'Ngày đặt', type: 'text' }] })
  await db.transaction((tx) => publishVersion(tx, master, { botId: 'b1', slug: 'co-kho', title: 'Có kho', html: '<p>k</p>', assets: [], runId: null, userId: null,
    bindings: [{ name: 'k', tableId: 'tbV', columnIds: ['c_a', 'c_b'], filters: [{ column: 'c_c', op: 'contains', value: 'x' }], sort: [], limit: 10 }] }))
  const p = reqs.request('space:s1', mk({ slug: 'co-kho' }, {}))
  await until(() => cards.length === 1)
  expect(cards[0]!.dataWarning).toBe('Trang này hiện dữ liệu bảng cho bất kỳ ai có link: Kho (Mã; lọc theo Ngày đặt).')
  await reqs.answer({ cardId: cards[0]!.id, decision: 'denied', userName: 'Minh' }); await p
})
