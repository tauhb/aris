import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  appendMessage, companyModelRefs, createDb, isMemorySavedCard, isReviewBy, memoryPolicyOf, newWrappedSpaceKey, readMessage, reviewBy, runMigrations, schema,
  undoReviewItems, withTenant, type Db, type MemoryItem,
} from '../src/index.ts'

const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const minh = { userId: 'minh', orgId: 'o1' }, lan = { userId: 'lan', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'minh', role: 'owner' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'lan' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('cột mới: bot.memory_review và org_policy.memory_review mặc định bật, helper_model rỗng', async () => {
  expect((await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!.memoryReview).toBe(true)
  expect(await memoryPolicyOf(sys, 'o1')).toEqual({ memoryReview: true, chatSuggest: true, helperModel: null })
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', memoryReview: false, helperModel: 'cr1/deepseek-flash' })
  expect(await memoryPolicyOf(sys, 'o1')).toEqual({ memoryReview: false, chatSuggest: true, helperModel: 'cr1/deepseek-flash' })
})

test('org_policy: quản trị đọc được cột tự nhớ qua tenant, thành viên không; aris_app không ghi được', async () => {
  expect((await withTenant(app, minh, (tx) => tx.select().from(schema.orgPolicy)))[0]).toMatchObject({ memoryReview: false, helperModel: 'cr1/deepseek-flash' })
  expect(await withTenant(app, lan, (tx) => tx.select().from(schema.orgPolicy))).toEqual([])
  await failsWith(withTenant(app, minh, (tx) => tx.update(schema.orgPolicy).set({ memoryReview: true }).where(eq(schema.orgPolicy.orgId, 'o1'))), /permission denied/)
  await failsWith(withTenant(app, minh, (tx) => tx.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))), /permission denied/)
})

test('appendMessage nhận id cho trước; isMemorySavedCard nhận đúng khuôn thẻ', async () => {
  const id = crypto.randomUUID()
  const card = { kind: 'memory_saved', id, botId: 'b1', revisionBefore: 1, revisionAfter: 2, ops: [{ op: 'add', id: 'ab12', text: 'Thích báo cáo ngắn' }], ownerUserId: 'lan' }
  const m = await sys.transaction((tx) => appendMessage(tx, master, { id, threadId: 'th1', role: 'bot', blocks: [{ type: 'card', card }] }))
  expect(m.id).toBe(id)
  const back = await sys.transaction((tx) => readMessage(tx, master, id))
  const b = back!.blocks[0]!
  expect(isMemorySavedCard(b.type === 'card' ? b.card : null)).toBe(true)
  expect(isMemorySavedCard({ kind: 'skill_saved' })).toBe(false)
  expect(isMemorySavedCard({ ...card, ops: [{ op: 'drop', id: 'x', text: 'y' }] })).toBe(false)
  expect(isMemorySavedCard({ ...card, ownerUserId: 1 })).toBe(false)
})

test('reviewBy / isReviewBy', () => {
  expect(reviewBy('b1')).toBe('review:b1')
  expect(isReviewBy('review:b1')).toBe(true)
  expect(isReviewBy('user:lan')).toBe(false)
  expect(isReviewBy(undefined)).toBe(false)
})

const R = reviewBy('b1'), at = '2026-11-10T01:00:00.000Z', now = '2026-11-10T02:00:00.000Z'
const OPS = [
  { op: 'add' as const, id: 'aa11', text: 'Thích báo cáo gạch đầu dòng ngắn' },
  { op: 'update' as const, id: 'bb22', text: 'Gửi báo cáo trước 8 giờ sáng', before: 'Gửi báo cáo trước 9 giờ sáng' },
  { op: 'delete' as const, id: 'dd44', text: 'Thích bảng màu xanh' },
]

test('undoReviewItems: xoá mục đã thêm nếu vẫn là tự nhớ, trả nội dung cũ nếu chưa ai sửa, thêm lại mục đã xoá; chạy lại không đổi gì', () => {
  const items: MemoryItem[] = [
    { id: 'aa11', text: 'Thích báo cáo gạch đầu dòng ngắn', by: R, at },
    { id: 'bb22', text: 'Gửi báo cáo trước 8 giờ sáng', by: R, at },
    { id: 'cc33', text: 'Gọi tôi là chị Lan', by: 'user:lan', at },
  ]
  const r = undoReviewItems(items, OPS, 'b1', now)
  expect(r.changed).toBe(3)
  expect(r.items).toEqual([
    { id: 'bb22', text: 'Gửi báo cáo trước 9 giờ sáng', by: R, at: now },
    { id: 'cc33', text: 'Gọi tôi là chị Lan', by: 'user:lan', at },
    { id: 'dd44', text: 'Thích bảng màu xanh', by: R, at: now },
  ])
  expect(undoReviewItems(r.items, OPS, 'b1', now)).toEqual({ items: r.items, changed: 0 })
})

test('undoReviewItems: mục người dùng đã sửa sau lượt rà thì để yên', () => {
  const items: MemoryItem[] = [
    { id: 'aa11', text: 'Thích báo cáo rất ngắn', by: 'user:lan', at },
    { id: 'bb22', text: 'Gửi báo cáo trước 7 giờ', by: 'user:lan', at },
    { id: 'dd44', text: 'Thích bảng màu xanh lá', by: 'user:lan', at },
  ]
  const r = undoReviewItems(items, OPS, 'b1', now)
  // dd44 đã có (người dùng tự thêm lại cùng id): thêm lại bằng id mới, không đè mục của người dùng.
  expect(r.changed).toBe(1)
  expect(r.items.slice(0, 3)).toEqual(items)
  expect(r.items[3]).toEqual({ id: expect.stringMatching(/^[a-z0-9]{4}$/), text: 'Thích bảng màu xanh', by: R, at: now })
})

test('companyModelRefs: chỉ khoá công ty, API key, chưa hỏng; trùng tên model thì kèm tên khoá', () => {
  const c = (id: string, o: Partial<{ spaceId: string | null; authKind: string; models: string[]; lastCheckOk: boolean | null }> = {}) =>
    ({ id, label: id.toUpperCase(), spaceId: null, authKind: 'api_key', models: ['deepseek-flash'], lastCheckOk: true, ...o })
  expect(companyModelRefs([c('cr1'), c('cr2', { spaceId: 's1' }), c('cr3', { authKind: 'chatgpt' }), c('cr4', { lastCheckOk: false })]))
    .toEqual([{ ref: 'cr1/deepseek-flash', model: 'deepseek-flash', label: 'deepseek-flash' }])
  expect(companyModelRefs([c('cr1'), c('cr5', { models: ['deepseek-flash', 'deepseek-pro'], lastCheckOk: null })]).map((m) => m.label))
    .toEqual(['deepseek-flash · CR1', 'deepseek-flash · CR5', 'deepseek-pro'])
})
