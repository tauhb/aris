import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTopic, logKbSearch, markGrouped, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, owner: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let orgId: string, ownerSpace: string, memberSpace: string
const master = () => api.deps.env.masterKey

beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('chu@anphat.vn', 'Chủ'))
  await owner.members.invite({ email: 'nv@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('nv@anphat.vn', 'Nhân viên'))
  other = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  orgId = (await owner.me.get()).org.id
  ownerSpace = (await owner.spaces.list({}))[0]!.id
  memberSpace = (await member.spaces.list({}))[0]!.id
})
afterAll(async () => { await api?.close() })

const botOf = async (spaceId: string) => (await api.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.spaceId, spaceId)))[0]!.id
/** Chủ đề có một câu hỏi trong log (listGapTopics chỉ liệt kê chủ đề có dòng log). */
async function seedTopic(spaceId: string, title: string, collectionIds: string[] = []) {
  const sys = api.deps.systemDb
  const id = await createTopic(sys, master(), { orgId, spaceId, title, collectionIds, embedding: null, embedModel: null })
  await logKbSearch(sys, master(), { orgId, spaceId, botId: await botOf(spaceId), runId: null, query: `${title}?`, collectionIds, hits: 0, topSimilarity: null, guest: false })
  const rows = await sys.select({ id: schema.kbSearchLog.id, topic: schema.kbSearchLog.gapTopicId, grouped: schema.kbSearchLog.groupedAt }).from(schema.kbSearchLog).where(eq(schema.kbSearchLog.spaceId, spaceId))
  await markGrouped(sys, rows.filter((l) => !l.grouped).map((l) => l.id), id)
  return id
}
const setHelper = (helperModel: string | null) => api.deps.systemDb.insert(schema.orgPolicy).values({ orgId, helperModel }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel } })

test('list/get chủ đề của space; người space khác NOT_FOUND', async () => {
  const col = await owner.kb.create({ spaceId: ownerSpace, name: 'Sổ tay' })
  const id = await seedTopic(ownerSpace, 'Nghỉ phép', [col.id])
  const r = await owner.kb.gaps.list({ spaceId: ownerSpace })
  expect(r.topics.map((t) => t.id)).toEqual([id])
  expect(r.helperReady).toBe(false)
  expect((await owner.kb.gaps.list({ spaceId: ownerSpace, collectionId: col.id })).topics).toHaveLength(1)
  expect((await owner.kb.gaps.list({ spaceId: ownerSpace, status: 'dismissed' })).topics).toHaveLength(0)
  expect((await owner.kb.gaps.list({ spaceId: ownerSpace, createdSince: new Date(Date.now() - 86_400_000).toISOString(), limit: 500 })).topics).toHaveLength(1)
  expect((await owner.kb.gaps.list({ spaceId: ownerSpace, createdSince: new Date(Date.now() + 86_400_000).toISOString() })).topics).toHaveLength(0)
  const d = await owner.kb.gaps.get({ id })
  expect(d).toMatchObject({ topic: { id, title: 'Nghỉ phép', status: 'open' }, draft: null, blanks: [] })
  expect(d.questions).toHaveLength(1)
  expect(d.questions[0]!.collectionIds).toEqual([col.id])
  await expect(member.kb.gaps.get({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.kb.gaps.get({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.kb.gaps.list({ spaceId: ownerSpace })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await owner.kb.gaps.rename({ id, title: 'Nghỉ phép năm' })
  await owner.kb.gaps.setStatus({ id, status: 'dismissed' })
  expect((await owner.kb.gaps.get({ id })).topic).toMatchObject({ title: 'Nghỉ phép năm', status: 'dismissed' })
  await owner.kb.gaps.setStatus({ id, status: 'open' })
})

test('ungrouped chỉ đếm dòng đủ điều kiện gom: đã biết trích hay chưa, hoặc quá 1 giờ', async () => {
  const sys = api.deps.systemDb
  const count = async () => (await owner.kb.gaps.list({ spaceId: ownerSpace })).ungrouped
  const before = await count()
  const bot = await botOf(ownerSpace)
  await logKbSearch(sys, master(), { orgId, spaceId: ownerSpace, botId: bot, runId: null, query: 'còn chờ', collectionIds: [], hits: 0, topSimilarity: null, guest: false })
  expect(await count()).toBe(before)
  await sys.update(schema.kbSearchLog).set({ answerCited: false }).where(eq(schema.kbSearchLog.query, (await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.spaceId, ownerSpace))).filter((r) => r.groupedAt === null && r.answerCited === null).at(-1)!.query))
  expect(await count()).toBe(before + 1)
  await logKbSearch(sys, master(), { orgId, spaceId: ownerSpace, botId: bot, runId: null, query: 'quá hạn', collectionIds: [], hits: 0, topSimilarity: null, guest: false })
  const [fresh] = (await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.spaceId, ownerSpace))).filter((r) => r.groupedAt === null && r.answerCited === null)
  await sys.update(schema.kbSearchLog).set({ createdAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(schema.kbSearchLog.id, fresh!.id))
  expect(await count()).toBe(before + 2)
  await sys.update(schema.kbSearchLog).set({ groupedAt: new Date() }).where(eq(schema.kbSearchLog.spaceId, ownerSpace))
  expect(await count()).toBe(0)
})

test('draft: thiếu Model phụ BAD_REQUEST; có thì queued, bấm lại queued=false', async () => {
  const id = await seedTopic(ownerSpace, 'Hoàn tiền')
  await expect(owner.kb.gaps.draft({ id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Công ty chưa chọn Model phụ' })
  await setHelper('cred/model')
  expect((await owner.kb.gaps.list({ spaceId: ownerSpace })).helperReady).toBe(true)
  expect(await owner.kb.gaps.draft({ id })).toEqual({ queued: true })
  expect(await owner.kb.gaps.draft({ id })).toEqual({ queued: false })
  expect((await owner.kb.gaps.get({ id })).topic.draftState).toBe('queued')
  await expect(owner.kb.gaps.saveDraft({ id, title: 'x', body: 'y' })).rejects.toMatchObject({ code: 'CONFLICT' })
  await setHelper(null)
})

test('addToCollection: còn chỗ trống BAD_REQUEST; số điện thoại chưa xác nhận CONFLICT kèm personal; xác nhận thì tạo nguồn note gap_topic_id và chủ đề covered', async () => {
  const col = await owner.kb.create({ spaceId: ownerSpace, name: 'FAQ' })
  const id = await seedTopic(ownerSpace, 'Giờ làm', [col.id])
  await expect(owner.kb.gaps.addToCollection({ id, collectionId: col.id, title: 'Giờ làm', body: 'Từ {{cần điền: giờ mở cửa}}' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Còn chỗ cần điền' })
  const body = 'Gọi 0912345678 để hỏi giờ làm.'
  await expect(owner.kb.gaps.addToCollection({ id, collectionId: col.id, title: 'Giờ làm', body: 'x'.repeat(20_001) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const err = await owner.kb.gaps.addToCollection({ id, collectionId: col.id, title: 'Giờ làm', body }).catch((e) => e)
  expect(err).toMatchObject({ code: 'CONFLICT', data: { personal: expect.any(Array) } })
  expect(err.data.personal.length).toBeGreaterThan(0)
  expect(await owner.kb.sources({ collectionId: col.id })).toHaveLength(0)
  const { sourceId } = await owner.kb.gaps.addToCollection({ id, collectionId: col.id, title: 'Giờ làm', body, confirmPersonal: true })
  const [src] = await api.deps.systemDb.select({ gapTopicId: schema.kbSource.gapTopicId, kind: schema.kbSource.kind }).from(schema.kbSource).where(eq(schema.kbSource.id, sourceId))
  expect(src).toEqual({ gapTopicId: id, kind: 'note' })
  const d = await owner.kb.gaps.get({ id })
  expect(d.topic).toMatchObject({ status: 'covered', coveredSourceId: sourceId })
  expect(d.draft).toMatchObject({ title: 'Giờ làm', body, edited: true })
})

test('thành viên thêm vào bộ công ty FORBIDDEN; admin thêm được kể cả khi bộ chưa nằm trong collection_ids', async () => {
  const org = await owner.admin.kb.create({ name: 'Quy chế', scope: { all: true, spaceIds: [], departmentIds: [] } })
  const mId = await seedTopic(memberSpace, 'Thưởng tết')
  await expect(member.kb.gaps.addToCollection({ id: mId, collectionId: org.id, title: 'Thưởng', body: 'Tháng 13' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await member.kb.gaps.get({ id: mId })).draft).toBeNull()
  const id = await seedTopic(ownerSpace, 'Lương tháng 13')
  expect((await owner.kb.gaps.get({ id })).topic.collectionIds).toEqual([])
  const { sourceId } = await owner.kb.gaps.addToCollection({ id, collectionId: org.id, title: 'Lương tháng 13', body: 'Chi trả cuối năm.' })
  const d = await owner.kb.gaps.get({ id })
  expect(d.topic).toMatchObject({ status: 'covered', coveredSourceId: sourceId })
  expect(d.topic.collectionIds).toEqual([org.id])
  const acts = (await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.targetId, org.id))).map((a) => a.action)
  expect(acts).toContain('org.kb_source')
})

test('admin.kb.gaps: admin thấy chủ đề nhiều space; member FORBIDDEN', async () => {
  const org = await owner.admin.kb.create({ name: 'Chính sách', scope: { all: true, spaceIds: [], departmentIds: [] } })
  const a = await seedTopic(ownerSpace, 'Đổi trả', [org.id])
  const b = await seedTopic(memberSpace, 'Bảo hành', [org.id])
  const noOrg = await seedTopic(memberSpace, 'Không liên quan')
  const r = await owner.admin.kb.gaps({ collectionId: org.id })
  expect(r.topics.map((t) => t.id).sort()).toEqual([a, b].sort())
  expect(r.topics.find((t) => t.id === b)!.spaceName).toBeTruthy()
  expect(typeof r.helperReady).toBe('boolean')
  expect((await owner.admin.kb.gaps({ collectionId: org.id, spaceId: memberSpace })).topics.map((t) => t.id)).toEqual([b])
  expect((await owner.admin.kb.gap({ id: b })).topic.title).toBe('Bảo hành')
  // canEdit: thành viên space của chủ đề mới sửa được; quản trị ngoài space chỉ đọc, kèm tên space.
  expect(await owner.admin.kb.gap({ id: a })).toMatchObject({ canEdit: true })
  expect(await owner.admin.kb.gap({ id: b })).toMatchObject({ canEdit: false, spaceName: expect.any(String) })
  await expect(owner.admin.kb.gap({ id: noOrg })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(member.admin.kb.gaps({ collectionId: org.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.admin.kb.gap({ id: b })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('group gọi runtime.kbGapGroup; quá hạn báo lỗi tiếng Việt, không treo', async () => {
  runtimeCalls(api).length = 0
  expect(await owner.kb.gaps.group({ spaceId: ownerSpace })).toEqual({ grouped: 0 })
  expect(runtimeCalls(api)).toContainEqual(['kbGapGroup', { orgId, spaceId: ownerSpace }])
  await expect(other.kb.gaps.group({ spaceId: ownerSpace })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const rt = api.deps.runtime
  const orig = rt.kbGapGroup
  try {
    rt.kbGapGroup = async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }) }
    await expect(owner.kb.gaps.group({ spaceId: ownerSpace })).rejects.toMatchObject({ code: 'TIMEOUT', message: expect.stringContaining('chưa xong kịp') })
    rt.kbGapGroup = async () => { throw new Error('boom') }
    await expect(owner.kb.gaps.group({ spaceId: ownerSpace })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'Chưa gom được lỗ hổng, anh thử lại sau.' })
  } finally { rt.kbGapGroup = orig }
})

test('draftError ở cấp chủ đề: state error chưa từng có nháp vẫn trả lý do', async () => {
  const id = await seedTopic(ownerSpace, 'Giờ làm thứ Bảy')
  await api.deps.systemDb.update(schema.kbGapTopic).set({ draftState: 'error', draftError: 'Đã chạm trần ngân sách.' }).where(eq(schema.kbGapTopic.id, id))
  const d = await owner.kb.gaps.get({ id })
  expect(d).toMatchObject({ draft: null, draftError: 'Đã chạm trần ngân sách.', canEdit: true, topic: { draftState: 'error' } })
})

test('kb.list trả openGaps và facts; kb.sources trả gapTopicId và tên chủ đề (null khi nguồn thường)', async () => {
  const col = await owner.kb.create({ spaceId: ownerSpace, name: 'Số liệu thẻ' })
  const find = async () => (await owner.kb.list({ spaceId: ownerSpace })).find((c) => c.id === col.id)!
  expect(await find()).toMatchObject({ facts: null, openGaps: 0 })
  const id = await seedTopic(ownerSpace, 'Phụ cấp xăng', [col.id])
  expect((await find()).openGaps).toBe(1)
  await owner.kb.addNote({ collectionId: col.id, title: 'Nguồn thường', body: 'abc' })
  const { sourceId } = await owner.kb.gaps.addToCollection({ id, collectionId: col.id, title: 'Phụ cấp xăng', body: 'Mỗi tháng 500.000đ.' })
  expect((await find()).openGaps).toBe(0)
  const rows = await owner.kb.sources({ collectionId: col.id })
  expect(rows.find((s) => s.id === sourceId)).toMatchObject({ gapTopicId: id, gapTopicTitle: 'Phụ cấp xăng' })
  expect(rows.find((s) => s.title === 'Nguồn thường')).toMatchObject({ gapTopicId: null })
  expect(rows.find((s) => s.title === 'Nguồn thường')!.gapTopicTitle).toBeUndefined()
})

test('admin: bộ công ty trong admin.kb.list có openGaps; kb.sources của admin trả tên chủ đề dù chủ đề ở space khác', async () => {
  const org = await owner.admin.kb.create({ name: 'Nội quy', scope: { all: true, spaceIds: [], departmentIds: [] } })
  const t = await seedTopic(memberSpace, 'Đi muộn', [org.id])
  expect((await owner.admin.kb.list({})).find((c) => c.id === org.id)).toMatchObject({ openGaps: 1, facts: null })
  const sid = await api.deps.systemDb.insert(schema.kbSource).values({ orgId, collectionId: org.id, kind: 'note', title: 'Từ chủ đề', charCount: 0, addedBy: (await owner.me.get()).user.id, gapTopicId: t }).returning({ id: schema.kbSource.id })
  const s = (await owner.kb.sources({ collectionId: org.id })).find((x) => x.id === sid[0]!.id)!
  expect(s).toMatchObject({ gapTopicId: t, gapTopicTitle: 'Đi muộn' })
})
