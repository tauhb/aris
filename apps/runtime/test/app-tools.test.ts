// Tool trang App (NC8b): publish_app, list_apps, read_app — schema, phân loại duyệt, loại khỏi lượt khách và bot con, đăng bản, đọc tệp trên máy bot.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { APP_PUBLIC_TOOLS, APP_TOOLS, CHILD_TOOLS, GUEST_ALLOWED } from '../bridge/index.js'
import { classify } from '../src/approvals/classify.ts'
import { TAINT_FREE } from '../src/approvals/policy.ts'
import { guestCallAllowed } from '../src/guest/policy.ts'
import { handleBridgeCall, type BridgeCall } from '../src/computers/bridge-calls.ts'
import { AppTools, isAppCall } from '../src/app-tools.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const cards: Array<Record<string, unknown>> = []
const projector = { postCard: vi.fn(async (_s: string, _r: string | undefined, c: Record<string, unknown>) => { cards.push(c); return 'm1' }), attachFile: vi.fn(async () => {}) }
const files = new Map<string, string>()
const manager = {
  forBot: async () => 'c1',
  call: vi.fn(async (_b: string, method: string, p: { path: string; length?: number }) => {
    if (method !== 'fs.read') return {}
    const c = files.get(p.path)
    if (c === undefined) throw new Error(`không có ${p.path}`)
    // Như aris-hand: đọc tối đa `length` byte.
    const b = Buffer.from(c).subarray(0, p.length ?? Infinity)
    return { content: b.toString('base64'), size: c.length }
  }),
}
const call = (tool: string, args: Record<string, unknown>, botId = 'b1') =>
  handleBridgeCall({ manager, projector, db, master, baseUrl: 'https://aris.vn', scope: 'space:s1' } as never, { type: 'computer.call', callId: 'c1', botId, runId: 'r1', tool, args } as BridgeCall)
let at: AppTools
const appCall = (tool: 'app.list' | 'app.read', args: Record<string, unknown> = {}, o: { scope?: string; botId?: string } = {}) =>
  at.handleCall(o.scope ?? 'space:s1', { type: 'computer.call', callId: 'c2', botId: o.botId ?? 'b1', runId: 'r1', tool, args } as never)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'o1' }])
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u1' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Na' }])
  at = new AppTools({ db })
})
afterAll(async () => { await end?.(); await t?.drop() })

test('schema và phân loại duyệt', () => {
  expect(APP_TOOLS.map((x: { name: string }) => x.name)).toEqual(['publish_app', 'list_apps', 'read_app'])
  expect(APP_TOOLS.map((x: { call: string }) => x.call)).toEqual(['app.publish', 'app.list', 'app.read'])
  for (const x of APP_TOOLS) expect(x.parameters.additionalProperties).toBe(false)
  expect(classify('list_apps')).toBe('read'); expect(classify('read_app')).toBe('read')
  expect(classify('publish_app')).toBe('write'); expect(TAINT_FREE.has('publish_app')).toBe(true)
  expect(isAppCall('app.list')).toBe(true); expect(isAppCall('app.read')).toBe(true); expect(isAppCall('app.publish')).toBe(false)
  // request_public_app: thẻ duyệt riêng, không qua cửa duyệt tool.
  expect(APP_PUBLIC_TOOLS.map((x: { name: string; call: string }) => [x.name, x.call])).toEqual([['request_public_app', 'app.requestPublic']])
  expect(APP_PUBLIC_TOOLS[0].parameters).toMatchObject({ additionalProperties: false, required: ['slug'] })
  expect(Object.keys(APP_PUBLIC_TOOLS[0].parameters.properties).sort()).toEqual(['expiresAt', 'needPassword', 'pin', 'slug'])
  expect(classify('request_public_app')).toBe('internal')
  // Lượt nhiễm: thẻ app-public tự ghi cảnh báo, không hỏi thêm ở cửa duyệt (tránh hỏi hai lần).
  expect(TAINT_FREE.has('request_public_app')).toBe(true)
})

test('không có trong lượt khách và bot con (cả ba lớp)', () => {
  for (const n of ['publish_app', 'list_apps', 'read_app', 'request_public_app']) {
    expect(GUEST_ALLOWED.has(n)).toBe(false)
    expect(CHILD_TOOLS.has(n)).toBe(false)
  }
  for (const c of ['app.publish', 'app.list', 'app.read', 'publish_app', 'app.requestPublic', 'request_public_app']) expect(guestCallAllowed(c)).toBe(false)
})

test('publish_app với html: tạo bản, đăng thẻ app-preview; lần hai cùng nội dung không đăng thẻ', async () => {
  const r = await call('publish_app', { slug: 'doanh-so', title: 'Doanh số', html: '<h1>Tuần 47</h1>' })
  expect(r.ok).toBe(true)
  const j = JSON.parse(r.text)
  expect(j).toMatchObject({ version: 1, unchanged: false })
  expect(j.previewUrl).toMatch(/^https:\/\/aris\.vn\/app\/app-pages\/[^/]+$/)
  expect(cards).toEqual([expect.objectContaining({ kind: 'app-preview', title: 'Doanh số', version: 1, public: false })])
  const r2 = await call('publish_app', { slug: 'doanh-so', title: 'Doanh số', html: '<h1>Tuần 47</h1>' })
  expect(JSON.parse(r2.text)).toMatchObject({ version: 1, unchanged: true })
  expect(cards).toHaveLength(1)
})

test('publish_app với path đọc tệp trên máy bot; tài sản kèm theo; thiếu cả html và path thì lỗi', async () => {
  files.set('/w/bao-cao.html', '<img src="asset/Logo.png">'); files.set('/w/Logo.PNG', 'png-bytes')
  const r = await call('publish_app', { slug: 'bao-cao', title: 'Báo cáo', path: '/w/bao-cao.html', assets: ['/w/Logo.PNG'] })
  expect(r.ok).toBe(true)
  const { pageId } = JSON.parse(r.text)
  const d = await at.handleCall('space:s1', { type: 'computer.call', callId: 'c3', botId: 'b1', runId: 'r1', tool: 'app.read', args: { slug: 'bao-cao' } } as never)
  expect(JSON.parse(d.text)).toMatchObject({ slug: 'bao-cao', version: 1, html: '<img src="asset/Logo.png">' })
  const vs = await db.select().from(schema.appVersion)
  expect(vs.find((v) => v.pageId === pageId)!.assets).toEqual([expect.objectContaining({ name: 'logo.png', mime: 'image/png' })])
  const none = await call('publish_app', { slug: 'x', title: 'X' })
  expect(none).toMatchObject({ ok: false }); expect(none.text).toMatch(/^\[BAD_ARGS\]/)
  const both = await call('publish_app', { slug: 'x', title: 'X', html: '<p/>', path: '/w/bao-cao.html' })
  expect(both.text).toMatch(/^\[BAD_ARGS\]/)
  files.set('/w/a.txt', 'x')
  // Đọc có trần: tệp HTML quá 2 MB bị chặn, tài sản vượt 5 MB tổng bị chặn.
  files.set('/w/lon.html', 'a'.repeat(2 * 1024 * 1024 + 1))
  expect((await call('publish_app', { slug: 'x', title: 'X', path: '/w/lon.html' })).text).toMatch(/^\[TOO_LARGE\]/)
  files.set('/w/b1.png', 'a'.repeat(3 * 1024 * 1024)); files.set('/w/b2.png', 'a'.repeat(3 * 1024 * 1024))
  expect((await call('publish_app', { slug: 'x', title: 'X', html: '<p/>', assets: ['/w/b1.png', '/w/b2.png'] })).text).toMatch(/^\[ASSETS_TOO_LARGE\]/)
  expect((await call('publish_app', { slug: 'x', title: 'X', path: '/w/a.txt' })).text).toMatch(/^\[BAD_ARGS\]/)
  expect((await call('publish_app', { slug: 'Sai Tên', title: 'X', html: '<p/>' })).text).toMatch(/^\[BAD_SLUG\]/)
})

test('bot khác space: [DENIED]', async () => {
  const r = await appCall('app.list', {}, { botId: 'b2' })
  expect(r).toMatchObject({ ok: false }); expect(r.text).toMatch(/^\[DENIED\]/)
  const r2 = await appCall('app.read', { slug: 'doanh-so' }, { scope: 'space:s2' })
  expect(r2.text).toMatch(/^\[DENIED\]/)
  // publish_app: runner của space s2 không đăng được vào bot của s1.
  const p = await handleBridgeCall({ manager, projector, db, master, scope: 'space:s2' } as never, { type: 'computer.call', callId: 'c9', botId: 'b1', runId: 'r1', tool: 'publish_app', args: { slug: 'xam-nhap', title: 'X', html: '<p/>' } } as BridgeCall)
  expect(p).toMatchObject({ ok: false }); expect(p.text).toMatch(/^\[DENIED\]/)
  // Thiếu scope: từ chối (fail-closed), không coi là được phép.
  const noScope = await handleBridgeCall({ manager, projector, db, master } as never, { type: 'computer.call', callId: 'c10', botId: 'b1', runId: 'r1', tool: 'publish_app', args: { slug: 'xam-nhap', title: 'X', html: '<p/>' } } as BridgeCall)
  expect(noScope.text).toMatch(/^\[DENIED\]/)
  expect((await db.select().from(schema.appPage)).some((x) => x.slug === 'xam-nhap')).toBe(false)
})

test('read_app trả HTML của bản yêu cầu và cắt khi quá 200 KB; list_apps liệt kê', async () => {
  await call('publish_app', { slug: 'doanh-so', title: 'Doanh số 2', html: '<h1>Tuần 48</h1>' })
  const v1 = JSON.parse((await appCall('app.read', { slug: 'doanh-so', version: 1 })).text)
  expect(v1).toMatchObject({ version: 1, html: '<h1>Tuần 47</h1>' })
  const latest = JSON.parse((await appCall('app.read', { slug: 'doanh-so' })).text)
  expect(latest).toMatchObject({ version: 2, html: '<h1>Tuần 48</h1>' })
  expect((await appCall('app.read', { slug: 'khong-co' })).text).toMatch(/^\[NOT_FOUND\]/)
  await call('publish_app', { slug: 'to', title: 'To', html: 'a'.repeat(250_000) })
  const big = JSON.parse((await appCall('app.read', { slug: 'to' })).text)
  expect(big.truncated).toBe(true); expect(Buffer.byteLength(big.html)).toBe(200_000)
  // Cắt theo byte, không xé ký tự: 'ế' là 3 byte, 200 000 không chia hết cho 3 nên phải lùi về ranh giới ký tự.
  await call('publish_app', { slug: 'dau', title: 'Dấu', html: 'ế'.repeat(70_000) })
  const vi_ = JSON.parse((await appCall('app.read', { slug: 'dau' })).text)
  expect(vi_.truncated).toBe(true); expect(vi_.html).not.toContain('\uFFFD'); expect(Buffer.byteLength(vi_.html)).toBe(199_998)
  const list = JSON.parse((await appCall('app.list')).text)
  expect(list).toEqual(expect.arrayContaining([{ slug: 'doanh-so', title: 'Doanh số 2', version: 2, public: false }]))
  expect(list.every((x: { slug: string }) => ['doanh-so', 'bao-cao', 'to', 'dau'].includes(x.slug))).toBe(true)
})

test('publish_app với data: lưu bindings theo mã; cột tệp/người, bảng không có, tên trùng → lỗi rõ và không tạo bản', async () => {
  await db.insert(schema.dataTable).values({ id: 'tbA', orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', createdBy: 'u1', columns: [
    { id: 'c_k', name: 'Khách', type: 'text' }, { id: 'c_t', name: 'Tiền', type: 'number', number: { decimals: 0 } }, { id: 'c_f', name: 'Hoá đơn', type: 'file' }, { id: 'c_p', name: 'Phụ trách', type: 'person', person: { multi: false } }] })
  const base = { slug: 'co-data', title: 'Có dữ liệu', html: '<p>d</p>' }
  const file = await call('publish_app', { ...base, data: [{ name: 'don', table: 'Đơn hàng', columns: ['Khách', 'Hoá đơn'] }] })
  expect(file.ok).toBe(false); expect(file.text).toBe('[INVALID] Trang App không được đọc cột người hay tệp: "Hoá đơn".')
  const person = await call('publish_app', { ...base, data: [{ name: 'don', table: 'Đơn hàng', columns: ['Phụ trách'] }] })
  expect(person.text).toMatch(/^\[INVALID\] Trang App không được đọc cột người hay tệp/)
  expect((await call('publish_app', { ...base, data: [{ name: 'don', table: 'Không có', columns: ['Khách'] }] })).text).toMatch(/^\[NOT_FOUND\]/)
  expect((await call('publish_app', { ...base, data: [{ name: 'Sai Tên', table: 'Đơn hàng', columns: ['Khách'] }] })).text).toMatch(/^\[BAD_ARGS\]/)
  const dup = { name: 'don', table: 'Đơn hàng', columns: ['Khách'] }
  expect((await call('publish_app', { ...base, data: [dup, dup] })).text).toMatch(/^\[INVALID\]/)
  expect((await db.select().from(schema.appPage)).some((x) => x.slug === 'co-data')).toBe(false)
  const ok = await call('publish_app', { ...base, data: [{ name: 'don', table: 'Đơn hàng', columns: ['Khách', 'Tiền'], sort: [{ column: 'Tiền', dir: 'desc' }], limit: 20 }] })
  expect(ok.ok).toBe(true)
  const [v] = await db.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, JSON.parse(ok.text).pageId))
  expect(v!.bindings).toEqual([{ name: 'don', tableId: 'tbA', columnIds: ['c_k', 'c_t'], filters: [], sort: [{ column: 'c_t', dir: 'desc' }], limit: 20 }])
  // Đăng lại không khai data: bản mới không có dữ liệu.
  const again = await call('publish_app', base)
  expect(JSON.parse(again.text)).toMatchObject({ version: 2, unchanged: false })
})

test('bridge publish_app khai tham số data (tối đa 5 mục)', () => {
  const pub = APP_TOOLS.find((x: { name: string }) => x.name === 'publish_app')
  expect(pub.parameters.properties.data).toMatchObject({ type: 'array', maxItems: 5 })
  expect(pub.parameters.properties.data.items).toMatchObject({ additionalProperties: false, required: ['name', 'table', 'columns'] })
})
