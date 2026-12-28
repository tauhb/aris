// apps/api/test/kb-librarian.test.ts
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createPage, editPage, schema } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, owner: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let orgId: string, ownerId: string, memberId: string, spaceId: string, kid: string, orgKid: string, pageId: string, orgPageId: string, botId: string
const draft = (body: string) => ({ title: 'Đổi trả', summary: 'Đổi trả', body, cites: [], inputs: [] })

beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('chu@anphat.vn', 'Chủ'))
  await owner.members.invite({ email: 'nv@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('nv@anphat.vn', 'Nhân viên'))
  other = rpcClient(api, await api.signUp('x@khac.vn', 'Khác'))
  const sys = api.deps.systemDb
  const users = await sys.select().from(schema.user)
  ownerId = users.find((u) => u.email === 'chu@anphat.vn')!.id; memberId = users.find((u) => u.email === 'nv@anphat.vn')!.id
  orgId = (await sys.select().from(schema.member).where(eq(schema.member.userId, ownerId)))[0]!.organizationId
  botId = (await owner.bots.list({}))[0]!.id
  spaceId = (await sys.select({ s: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId)))[0]!.s
  await sys.insert(schema.spaceMember).values({ spaceId, userId: memberId, orgId, role: 'member' }).onConflictDoNothing()
  kid = (await owner.kb.create({ spaceId, name: 'Sản phẩm' })).id
  orgKid = (await owner.admin.kb.create({ name: 'Quy chế', scope: { all: true, spaceIds: [], departmentIds: [] } })).id
  pageId = (await createPage(sys, api.deps.env.masterKey, { collectionId: kid, topicKey: 'doi-tra', draft: draft('Đổi 7 ngày.') }))!.sourceId
  orgPageId = (await createPage(sys, api.deps.env.masterKey, { collectionId: orgKid, topicKey: 'nghi-phep', draft: draft('Nghỉ 12 ngày.') }))!.sourceId
})
afterAll(async () => { await api?.close() })

test('bật Thủ thư: cần model phụ; chỉ người tạo, người phụ trách, chủ space; thành viên chỉ đọc trạng thái', async () => {
  await expect(owner.kb.librarian.set({ collectionId: kid, enabled: true })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Chọn model phụ ở Cài đặt → Model để Thủ thư chạy' })
  await seedCredential(api, { id: 'cr-help', orgId, ownerId, models: ['mini'] })
  await api.deps.systemDb.insert(schema.orgPolicy).values({ orgId, helperModel: 'cr-help/mini' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cr-help/mini' } })
  expect(await owner.kb.librarian.set({ collectionId: kid, enabled: true })).toMatchObject({ enabled: true, hasHelper: true, canManage: true })
  expect(await member.kb.librarian.get({ collectionId: kid })).toMatchObject({ enabled: true, canManage: false, canWrite: true })
  await expect(member.kb.librarian.set({ collectionId: kid, enabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await owner.kb.librarian.set({ collectionId: kid, stewards: [memberId] })
  expect(await member.kb.librarian.set({ collectionId: kid, enabled: true })).toMatchObject({ canManage: true })
  await expect(other.kb.librarian.get({ collectionId: kid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('thành viên space xem, sửa trang, duyệt đề xuất; sai bản thì CONFLICT', async () => {
  expect((await member.kb.librarian.pages({ collectionId: kid })).map((p) => p.title)).toEqual(['Đổi trả'])
  const p = await member.kb.librarian.page({ sourceId: pageId })
  await expect(member.kb.librarian.editPage({ sourceId: pageId, body: 'x', baseRevision: p.revision + 5 })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(await member.kb.librarian.editPage({ sourceId: pageId, body: 'Đổi 10 ngày.', baseRevision: p.revision, note: 'Theo thông báo mới' })).toEqual({ revision: 2 })
  const revs = await member.kb.librarian.revisions({ sourceId: pageId })
  expect(revs.map((r) => [r.revision, r.note])).toEqual([[2, 'Theo thông báo mới'], [1, '']])
  expect((await member.kb.librarian.revision({ id: revs[1]!.id })).body).toBe('Đổi 7 ngày.')
  expect(await member.kb.librarian.restoreRevision({ id: revs[1]!.id })).toEqual({ revision: 3 })
  await member.kb.librarian.releasePage({ sourceId: pageId })
  expect((await member.kb.librarian.page({ sourceId: pageId })).humanEditedAt).toBeNull()
  await expect(other.kb.librarian.page({ sourceId: pageId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('duyệt đề xuất: trang đã đổi phải xác nhận', async () => {
  const sys = api.deps.systemDb, m = api.deps.env.masterKey
  await editPage(sys, m, { sourceId: pageId, body: 'Chủ sửa.', baseRevision: 3, by: ownerId })
  const { commitLibrarianPage } = await import('@aris/db')
  const r = await commitLibrarianPage(sys, m, { sourceId: pageId, baseRevision: 4, draft: draft('Thủ thư đề xuất.') })
  if (r.kind !== 'proposed') throw new Error('phải là đề xuất')
  await editPage(sys, m, { sourceId: pageId, body: 'Chủ sửa lần nữa.', baseRevision: 4, by: ownerId })
  expect(await member.kb.librarian.proposal({ id: r.proposalId })).toMatchObject({ changed: true, reason: 'stale' })
  await expect(member.kb.librarian.decide({ id: r.proposalId, accept: true })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Trang đã có người sửa sau khi Thủ thư viết đề xuất này' })
  expect(await member.kb.librarian.decide({ id: r.proposalId, accept: true, confirmChanged: true })).toEqual({ status: 'accepted', revision: 6 })
})

test('bộ công ty: nhân viên chỉ đọc trang; quản trị sửa, bật Thủ thư, xoá trang', async () => {
  expect((await member.kb.librarian.page({ sourceId: orgPageId })).body).toBe('Nghỉ 12 ngày.')
  await expect(member.kb.librarian.editPage({ sourceId: orgPageId, body: 'x', baseRevision: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.kb.librarian.set({ collectionId: orgKid, enabled: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await owner.kb.librarian.editPage({ sourceId: orgPageId, body: 'Nghỉ 14 ngày.', baseRevision: 1 })).toEqual({ revision: 2 })
  expect(await owner.kb.librarian.get({ collectionId: orgKid })).toMatchObject({ canManage: true, scope: 'org' })
  await owner.kb.librarian.deletePage({ sourceId: orgPageId })
  expect((await owner.kb.librarian.get({ collectionId: orgKid })).dismissedTopics).toEqual(['nghi-phep'])
  await owner.kb.librarian.restoreTopic({ collectionId: orgKid, topicKey: 'nghi-phep' })
  expect((await owner.kb.librarian.get({ collectionId: orgKid })).dismissedTopics).toEqual([])
})

test('"Chưng cất ngay", vấn đề lint, review: đọc và thao tác qua RPC', async () => {
  expect(await member.kb.librarian.runNow({ collectionId: kid })).toEqual({ ok: true })
  await expect(member.kb.librarian.runNow({ collectionId: kid })).rejects.toMatchObject({ code: 'CONFLICT' })
  const sys = api.deps.systemDb
  await sys.insert(schema.kbLintIssue).values({ id: 'iss1', orgId, collectionId: kid, spaceId, kind: 'duplicate', subjectId: pageId, dedupeKey: 'dup:x' })
  expect((await member.kb.librarian.issues({ collectionId: kid })).map((i) => i.id)).toEqual(['iss1'])
  await member.kb.librarian.dismissIssue({ id: 'iss1' })
  expect((await member.kb.librarian.issues({ collectionId: kid, status: 'dismissed' })).map((i) => i.id)).toEqual(['iss1'])
  await sys.insert(schema.kbReview).values({ id: 'rv1', orgId, collectionId: kid, spaceId, week: '2026-11-23', sections: { pages: { created: [pageId], updated: [], humanEdits: 0 } } })
  expect((await member.kb.librarian.reviews({ collectionId: kid })).map((r) => r.week)).toEqual(['2026-11-23'])
  expect((await member.kb.librarian.review({ id: 'rv1' })).labels).toEqual({ [pageId]: 'Đổi trả' })
})

test('bộ bắt buộc: bots.kb.get trả required, bots.kb.set bỏ qua; bỏ bắt buộc thì tắt docs-only khi bot hết bộ', async () => {
  await owner.admin.kb.update({ id: orgKid, required: true })
  expect(await owner.bots.kb.get({ botId })).toMatchObject({ collectionIds: [], required: [orgKid] })
  expect(await owner.bots.kb.set({ botId, collectionIds: [orgKid], docsOnly: true })).toMatchObject({ collectionIds: [], docsOnly: true })
  await owner.admin.kb.update({ id: orgKid, required: false })
  expect(await owner.bots.kb.get({ botId })).toMatchObject({ required: [], docsOnly: false })
  expect((await owner.admin.kb.list({})).find((c) => c.id === orgKid)).toMatchObject({ required: false })
})

test('nguồn của 6a không đụng được trang wiki: xoá, đổi tên, thử lại báo chỗ đúng; bộ công ty thành viên thường không ghi được', async () => {
  const msg = 'Trang wiki xoá/đổi tên ở tab Trang wiki'
  await expect(owner.kb.deleteSource({ id: pageId })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining(msg) })
  await expect(owner.kb.renameSource({ id: pageId, title: 'x' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining(msg) })
  await expect(owner.kb.retrySource({ id: pageId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const org2 = (await createPage(api.deps.systemDb, api.deps.env.masterKey, { collectionId: orgKid, topicKey: 'cong-tac', draft: draft('Công tác phí.') }))!.sourceId
  await expect(member.kb.librarian.releasePage({ sourceId: org2 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(member.kb.librarian.runNow({ collectionId: orgKid })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await owner.kb.librarian.page({ sourceId: pageId })).sourceId).toBe(pageId)
})
