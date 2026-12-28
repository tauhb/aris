import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { AppError, countView, createDb, listPages, newWrappedSpaceKey, pageDetail, pageForServe, pinVersion, publishVersion, restoreVersion, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Na' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const pub = (slug: string, html: string, assets: Array<{ name: string; mime: string; data: Buffer }> = [], botId = 'b1', title = 'Doanh số') =>
  sys.transaction((tx) => publishVersion(tx, master, { botId, slug, title, html, assets, runId: null, userId: null }))
const img = (name: string, s: string) => ({ name, mime: 'image/png', data: Buffer.from(s) })
const pageOf = async (slug: string, botId = 'b1') => (await sys.select().from(schema.appPage).where(eq(schema.appPage.slug, slug)).then((r) => r.find((p) => p.botId === botId)))!
const fileCount = async (ids: string[]) => (await sys.select({ id: schema.file.id }).from(schema.file)).filter((f) => ids.includes(f.id)).length

test('đăng lần đầu tạo trang v1; cùng nội dung thì unchanged; khác thì v2', async () => {
  expect(await pub('doanh-so', '<h1>1</h1>')).toMatchObject({ version: 1, unchanged: false })
  expect(await pub('doanh-so', '<h1>1</h1>')).toMatchObject({ version: 1, unchanged: true })
  expect((await pub('doanh-so', '<h1>2</h1>')).version).toBe(2)
  expect((await pub('doanh-so', '<h1>2</h1>', [img('a.png', 'x')])).version).toBe(3)
  expect((await pub('doanh-so', '<h1>2</h1>', [img('a.png', 'x')])).unchanged).toBe(true)
  expect((await pub('doanh-so', '<h1>2</h1>', [img('a.png', 'y')])).version).toBe(4)
})

test('giữ 20 bản, không xoá bản ghim, xoá tệp tài sản mồ côi', async () => {
  await pub('giu-20', '<p>1</p>', [img('chi-v1.png', 'v1')])
  await pub('giu-20', '<p>2</p>', [img('chi-v2.png', 'v2')])
  await pub('giu-20', '<p>3</p>')
  const p0 = await pageOf('giu-20')
  const v = await sys.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p0.id))
  const f1 = v.find((x) => x.n === 1)!.assets.map((a) => a.fileId), f2 = v.find((x) => x.n === 2)!.assets.map((a) => a.fileId)
  await sys.transaction((tx) => pinVersion(tx, { pageId: p0.id, n: 2 }))
  for (let i = 4; i < 24; i++) await pub('giu-20', `<p>${i}</p>`)
  const left = (await sys.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p0.id))).map((x) => x.n).sort((a, b) => a - b)
  expect(left).toEqual([2, ...Array.from({ length: 20 }, (_, i) => i + 4)])
  expect(await fileCount(f1)).toBe(0)
  expect(await fileCount(f2)).toBe(1)
  await sys.transaction((tx) => pinVersion(tx, { pageId: p0.id, n: null }))
  await pub('giu-20', '<p>24</p>')
  expect(await fileCount(f2)).toBe(0)
})

test('tài sản còn bản khác dùng thì không bị xoá', async () => {
  await pub('chung-tep', '<p>0</p>', [img('logo.png', 'l')])
  const p = await pageOf('chung-tep')
  const [v1] = await sys.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p.id))
  await sys.transaction((tx) => restoreVersion(tx, { pageId: p.id, n: 1, userId: 'u1' }))
  for (let i = 1; i < 20; i++) await pub('chung-tep', `<p>${i}</p>`)
  const left = await sys.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p.id))
  expect(left.some((x) => x.n === 1)).toBe(false)
  expect(left.some((x) => x.n === 2)).toBe(true)
  expect(await fileCount(v1!.assets.map((a) => a.fileId))).toBe(1)
})

test('HTML quá 2 MB, slug sai, quá 10 tài sản hoặc quá 5 MB: ném lỗi có câu tiếng Việt', async () => {
  const e = async (fn: Promise<unknown>) => (await fn.then(() => null, (x: unknown) => x)) as AppError
  expect((await e(pub('to', 'x'.repeat(2 * 1024 * 1024 + 1)))).message).toBe('Trang quá 2 MB.')
  expect(await e(pub('Sai Slug', '<p/>'))).toBeInstanceOf(AppError)
  expect((await e(pub('Sai Slug', '<p/>'))).message).toContain('Tên trang')
  expect((await e(pub('nhieu', '<p/>', Array.from({ length: 11 }, (_, i) => img(`a${i}.png`, 'x'))))).message).toBe('Tối đa 10 tệp kèm.')
  expect((await e(pub('nang', '<p/>', [img('a.png', 'x'.repeat(3 * 1024 * 1024)), img('b.png', 'x'.repeat(3 * 1024 * 1024))]))).message).toBe('Tệp kèm tối đa 5 MB tổng.')
  expect((await e(pub('ten', '<p/>', [img('../a.png', 'x')]))).message).toContain('Tên tệp kèm chưa đúng')
  expect(await sys.select().from(schema.appPage).then((r) => r.filter((p) => ['to', 'nhieu', 'nang', 'ten'].includes(p.slug)))).toEqual([])
})

test('khôi phục tạo bản mới có restored_from', async () => {
  await pub('khoi-phuc', '<p>a</p>'); await pub('khoi-phuc', '<p>b</p>')
  const p = await pageOf('khoi-phuc')
  expect(await sys.transaction((tx) => restoreVersion(tx, { pageId: p.id, n: 1, userId: 'u1' }))).toEqual({ version: 3 })
  const d = await sys.transaction((tx) => pageDetail(tx, p.id))
  expect(d!.versions.map((v) => v.n)).toEqual([3, 2, 1])
  expect(d!.versions[0]).toMatchObject({ html: '<p>a</p>', restoredFrom: 1, userId: 'u1' })
  expect(d!.page.latestVersionId).toBe(d!.versions[0]!.id)
  expect(await pub('khoi-phuc', '<p>a</p>')).toMatchObject({ unchanged: true, version: 3 })
  await expect(sys.transaction((tx) => restoreVersion(tx, { pageId: p.id, n: 99, userId: 'u1' }))).rejects.toBeInstanceOf(AppError)
})

test('pageForServe: khoá đúng thì trả bản ghim hoặc mới nhất; lưu trữ hoặc khoá cũ thì null', async () => {
  await pub('phuc-vu', '<p>1</p>'); await pub('phuc-vu', '<p>2</p>')
  const p = await pageOf('phuc-vu')
  expect(await pageForServe(sys, 'khoa-1')).toBeNull()
  await sys.update(schema.appPage).set({ publicKey: 'khoa-1' }).where(eq(schema.appPage.id, p.id))
  expect((await pageForServe(sys, 'khoa-1'))!.version.n).toBe(2)
  await sys.transaction((tx) => pinVersion(tx, { pageId: p.id, n: 1 }))
  expect((await pageForServe(sys, 'khoa-1'))!.version.n).toBe(1)
  await sys.update(schema.appPage).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.appPage.id, p.id))
  expect(await pageForServe(sys, 'khoa-1')).not.toBeNull()
  await sys.update(schema.appPage).set({ publicKey: 'khoa-2' }).where(eq(schema.appPage.id, p.id))
  expect(await pageForServe(sys, 'khoa-1')).toBeNull()
  await sys.update(schema.appPage).set({ archivedAt: new Date() }).where(eq(schema.appPage.id, p.id))
  expect(await pageForServe(sys, 'khoa-2')).toBeNull()
})

test('countView cộng một, đặt last_viewed_at', async () => {
  await pub('xem', '<p/>')
  const p = await pageOf('xem')
  expect(p).toMatchObject({ viewCount: 0, lastViewedAt: null })
  await countView(sys, p.id); await countView(sys, p.id)
  expect(await pageOf('xem')).toMatchObject({ viewCount: 2, lastViewedAt: expect.any(Date) })
})

test('listPages: lọc theo bot, tên, công khai, riêng, hết hạn; không thấy trang lưu trữ', async () => {
  await pub('ds-a', '<p/>', [], 'b2', 'Báo cáo tuần'); await pub('ds-b', '<p/>', [], 'b2', 'Kế hoạch'); await pub('ds-c', '<p/>', [], 'b2', 'Cũ')
  const a = await pageOf('ds-a', 'b2'), b = await pageOf('ds-b', 'b2'), c = await pageOf('ds-c', 'b2')
  await sys.update(schema.appPage).set({ publicKey: 'ka' }).where(eq(schema.appPage.id, a.id))
  await sys.update(schema.appPage).set({ publicKey: 'kb', expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.appPage.id, b.id))
  await sys.update(schema.appPage).set({ archivedAt: new Date() }).where(eq(schema.appPage.id, c.id))
  const l = (o: Parameters<typeof listPages>[2]) => withTenant(sys, { userId: 'u1', orgId: 'o1' }, (tx) => listPages(tx, 's1', { botId: 'b2', ...o })).then((r) => r.map((x) => x.page.slug).sort())
  expect(await l({})).toEqual(['ds-a', 'ds-b'])
  expect(await l({ filter: 'public' })).toEqual(['ds-a'])
  expect(await l({ filter: 'expired' })).toEqual(['ds-b'])
  expect(await l({ filter: 'private' })).toEqual([])
  expect(await l({ q: 'KẾ' })).toEqual(['ds-b'])
  const [item] = await withTenant(sys, { userId: 'u1', orgId: 'o1' }, (tx) => listPages(tx, 's1', { botId: 'b2', q: 'tuần' }))
  expect(item).toMatchObject({ botName: 'Na', latestN: 1 })
})

test('đăng vào slug đã lưu trữ: bỏ lưu trữ, vẫn riêng tư, thêm bản', async () => {
  await pub('luu-tru', '<p>1</p>')
  const p = await pageOf('luu-tru')
  await sys.update(schema.appPage).set({ archivedAt: new Date(), publicKey: null }).where(eq(schema.appPage.id, p.id))
  expect(await pub('luu-tru', '<p>2</p>')).toMatchObject({ pageId: p.id, version: 2, unchanged: false })
  expect(await pageOf('luu-tru')).toMatchObject({ archivedAt: null, publicKey: null })
})

test('mime lấy theo tên tệp, không theo người gọi', async () => {
  await pub('mime', '<p/>', [{ name: 'a.png', mime: 'text/html', data: Buffer.from('x') }])
  const p = await pageOf('mime')
  const [v] = await sys.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p.id))
  expect(v!.assets[0]!.mime).toBe('image/png')
  const [f] = await sys.select().from(schema.file).where(eq(schema.file.id, v!.assets[0]!.fileId))
  expect(f!.mime).toBe('image/png')
})

test('chỉ đổi tiêu đề: cập nhật tiêu đề, không thêm bản', async () => {
  await pub('tieu-de', '<p/>', [], 'b1', 'Cũ')
  expect(await pub('tieu-de', '<p/>', [], 'b1', 'Mới')).toMatchObject({ version: 1, unchanged: true })
  expect((await pageOf('tieu-de')).title).toBe('Mới')
})

test('tài sản giống bản mới nhất dùng lại fileId, không ghi bản mã hoá mới', async () => {
  await pub('dung-lai', '<p>1</p>', [img('a.png', 'aa'), img('b.png', 'bb')])
  await pub('dung-lai', '<p>2</p>', [img('a.png', 'aa'), img('b.png', 'khac')])
  const p = await pageOf('dung-lai')
  const v = await sys.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p.id)).orderBy(schema.appVersion.n)
  const id = (n: number, name: string) => v[n]!.assets.find((a) => a.name === name)!.fileId
  expect(id(1, 'a.png')).toBe(id(0, 'a.png'))
  expect(id(1, 'b.png')).not.toBe(id(0, 'b.png'))
})

test('ghim, khôi phục trang đã lưu trữ: NOT_FOUND, không ghi', async () => {
  await pub('ghim-luu-tru', '<p>1</p>')
  const p = await pageOf('ghim-luu-tru')
  await sys.update(schema.appPage).set({ archivedAt: new Date() }).where(eq(schema.appPage.id, p.id))
  await expect(sys.transaction((tx) => pinVersion(tx, { pageId: p.id, n: 1 }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(sys.transaction((tx) => restoreVersion(tx, { pageId: p.id, n: 1, userId: 'u1' }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await pageOf('ghim-luu-tru')).pinnedVersionId).toBeNull()
  expect((await sys.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p.id))).length).toBe(1)
})

test('ghim chạy cùng lúc với cắt bản (khoá hàng trang): không để ghim trỏ vào bản đã xoá', async () => {
  await pub('ghim-cat', '<p>1</p>'); await pub('ghim-cat', '<p>2</p>')
  const p = await pageOf('ghim-cat')
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  let locked!: () => void
  const isLocked = new Promise<void>((r) => { locked = r })
  // Giao dịch 1 giữ khoá hàng trang (như publishVersion) rồi xoá bản 1 (như pruneVersions).
  const prune = sys.transaction(async (tx) => {
    await tx.select().from(schema.appPage).where(eq(schema.appPage.id, p.id)).for('update')
    locked()
    await held
    await tx.delete(schema.appVersion).where(and(eq(schema.appVersion.pageId, p.id), eq(schema.appVersion.n, 1)))
  })
  await isLocked
  const pin = sys.transaction((tx) => pinVersion(tx, { pageId: p.id, n: 1 })).then(() => 'ok', (e: AppError) => e.code)
  await new Promise((r) => setTimeout(r, 100))
  release()
  await prune
  expect(await pin).toBe('NOT_FOUND')
  expect((await pageOf('ghim-cat')).pinnedVersionId).toBeNull()
})
