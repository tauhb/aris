// Trang quản trị (GĐ 5D): skill công ty, duyệt/từ chối đề xuất, nâng thẳng, tắt/bật, đọc nội dung, tổng quan.
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { putConnection, saveSkill, schema, withTenant } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, tin: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let minhId: string, lanId: string, tinId: string, orgId: string, salesBot: string, ketoan: string, kinhdoanh: string, mai: string
let skillId: string, requestId: string, otherOrgSkill: string, otherDept: string
const ALL = { all: true, spaceIds: [], departmentIds: [] }

const personal = (spaceId: string, owner: string, name: string, body = `# ${name}`) => api.deps.systemDb.transaction((tx) =>
  saveSkill(tx, api.deps.env.masterKey, { spaceId, ownerUserId: owner, name, description: `Mô tả ${name}`, body, source: 'manual' })).then((r) => r.id)
const audit = (action: string) => api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.action, action)))
const pendingOf = async (id: string) => {
  const [r] = await api.deps.systemDb.select().from(schema.skillPromotionRequest).where(and(eq(schema.skillPromotionRequest.skillId, id), eq(schema.skillPromotionRequest.status, 'pending')))
  return r!.id
}

beforeAll(async () => {
  api = await startTestApi({ runtime: 'real' })
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  await minh.members.invite({ email: 'tin@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  tin = rpcClient(api, await api.signUp('tin@anphat.vn', 'Tín'))
  other = rpcClient(api, await api.signUp('chu@khac.vn', 'Chủ khác'))
  minhId = (await minh.me.get()).user.id; lanId = (await lan.me.get()).user.id; tinId = (await tin.me.get()).user.id
  orgId = (await minh.me.get()).org.id
  salesBot = (await minh.spaces.create({ name: 'Bán hàng', userIds: [lanId, tinId] })).id
  ketoan = (await minh.admin.departments.create({ name: 'Kế toán' })).id
  kinhdoanh = (await minh.admin.departments.create({ name: 'Kinh doanh' })).id
  await minh.admin.members.setDepartments({ userId: tinId, departmentIds: [kinhdoanh] })
  mai = (await lan.bots.create({ spaceId: salesBot, name: 'Mai', mascot: 'lam' })).id
  skillId = await personal(salesBot, lanId, 'viet-email-khach', '# Viết email cho khách')
  await api.deps.systemDb.insert(schema.skillBot).values({ skillId, botId: mai, orgId, assignedBy: lanId })
  await lan.skills.propose({ id: skillId })
  requestId = await pendingOf(skillId)
  // Công ty khác: một skill công ty và một phòng ban.
  otherDept = (await other.admin.departments.create({ name: 'Kế toán' })).id
  otherOrgSkill = (await other.admin.skills.save({ name: 'cua-cong-ty-khac', description: '', body: '# Bí mật công ty khác', scope: ALL, mandatory: false })).id
}, 180_000)
afterAll(async () => { await api?.close() })

test('danh sách chờ duyệt: tên, người đề xuất, bot đang dùng', async () => {
  const { pending } = await minh.admin.skills.list({})
  expect(pending).toEqual([expect.objectContaining({ requestId, skillId, name: 'viet-email-khach', requesterId: lanId, requesterName: 'Lan', bots: [{ id: mai, name: 'Mai', mascot: 'lam' }] })])
})

test('phạm vi có phòng ban hay space của công ty khác: BAD_REQUEST, không duyệt', async () => {
  await expect(minh.admin.skills.approvePreview({ requestId, scope: { all: false, spaceIds: [], departmentIds: [otherDept] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.skills.approve({ requestId, scope: { all: false, spaceIds: [], departmentIds: [otherDept] }, mandatory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await audit('skill.approve')).toEqual([])
  // Quản trị công ty khác không thấy đề xuất này.
  await expect(other.admin.skills.approve({ requestId, scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.admin.skills.reject({ requestId, reason: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('duyệt đề xuất: skill thành skill công ty, Lan mất bản cá nhân, bot ngoài phạm vi bị gỡ, nhật ký skill.approve', async () => {
  const prev = await minh.admin.skills.approvePreview({ requestId, scope: { all: false, spaceIds: [], departmentIds: [ketoan] } })
  expect(prev).toEqual({ requesterName: 'Lan', unassignBots: [{ id: mai, name: 'Mai' }] })
  expect(await minh.admin.skills.approvePreview({ requestId, scope: ALL })).toEqual({ requesterName: 'Lan', unassignBots: [] })
  await minh.admin.skills.approve({ requestId, scope: { all: false, spaceIds: [], departmentIds: [ketoan] }, mandatory: false })
  expect((await lan.skills.list({})).some((s) => s.name === 'viet-email-khach')).toBe(false)
  expect(await api.deps.systemDb.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, skillId))).toEqual([])
  expect((await minh.admin.skills.read({ id: skillId })).body).toBe('# Viết email cho khách')
  const [a] = await audit('skill.approve')
  expect(a).toMatchObject({ actorUserId: minhId, targetKind: 'skill', targetId: skillId, detail: { requestId, requestedBy: lanId, removedBotIds: [mai] } })
  expect(JSON.stringify(a!.detail)).not.toContain('Viết email cho khách') // không chép thân skill vào nhật ký
  const [r] = await api.deps.systemDb.select().from(schema.skillPromotionRequest).where(eq(schema.skillPromotionRequest.id, requestId))
  expect(r).toMatchObject({ status: 'approved', decidedBy: minhId })
  // Tác giả không sửa được skill công ty qua đường cá nhân.
  await expect(lan.skills.update({ id: skillId, body: 'sửa' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Đề xuất đã duyệt: duyệt lại không được.
  await expect(minh.admin.skills.approve({ requestId, scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const { org } = await minh.admin.skills.list({})
  expect(org.find((s) => s.id === skillId)).toMatchObject({ name: 'viet-email-khach', scope: { all: false, spaceIds: [], departmentIds: [ketoan] }, scopeText: 'Phòng Kế toán', authorName: 'Lan', mandatory: false, disabled: false })
})

test('duyệt không chọn phạm vi: mặc định Toàn công ty', async () => {
  const id = await personal(salesBot, lanId, 'mac-dinh-toan-cty')
  await lan.skills.propose({ id })
  await minh.admin.skills.approve({ requestId: await pendingOf(id), scope: { all: false, spaceIds: [], departmentIds: [] }, mandatory: true })
  expect((await lan.skills.orgList({})).find((s) => s.id === id)).toMatchObject({ scopeText: 'Toàn công ty', mandatory: true })
})

test('từ chối cần lý do; Lan thấy lý do và đề xuất lại được', async () => {
  const id = await personal(salesBot, lanId, 'tu-choi-thu')
  await lan.skills.propose({ id })
  const rq = await pendingOf(id)
  await expect(minh.admin.skills.reject({ requestId: rq, reason: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await minh.admin.skills.reject({ requestId: rq, reason: 'Trùng với skill doi-soat-hoa-don' })
  expect((await lan.skills.list({})).find((s) => s.id === id)?.promotion).toMatchObject({ status: 'rejected', reason: 'Trùng với skill doi-soat-hoa-don', decidedByName: 'Minh' })
  const [a] = await audit('skill.reject')
  expect(a).toMatchObject({ targetKind: 'skill', targetId: id, detail: { requestId: rq, requestedBy: lanId } })
  await lan.skills.propose({ id })
})

test('duyệt skill đang bị tắt: BAD_REQUEST', async () => {
  const id = await personal(salesBot, lanId, 'bi-tat-roi')
  await lan.skills.propose({ id })
  const rq = await pendingOf(id)
  await minh.admin.skills.setDisabled({ id, disabled: true })
  await expect(minh.admin.skills.approve({ requestId: rq, scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Skill đang bị tắt, bật lại rồi mới đưa lên công ty được.' })
  await expect(minh.admin.skills.promote({ skillId: id, scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('save tạo và sửa skill công ty; tên trùng trong công ty CONFLICT; bắt buộc; tắt/bật cả skill cá nhân; lưu trữ', async () => {
  const { id } = await minh.admin.skills.save({ name: 'doi-soat-hoa-don', description: 'Đối soát', body: '# Đối soát hoá đơn', scope: { all: false, spaceIds: [salesBot], departmentIds: [ketoan] }, mandatory: true })
  expect((await minh.admin.skills.read({ id }))).toEqual({ id, name: 'doi-soat-hoa-don', description: 'Đối soát', body: '# Đối soát hoá đơn', ownerKind: 'org', ownerName: 'Minh' })
  let row = (await minh.admin.skills.list({})).org.find((s) => s.id === id)!
  expect(row).toMatchObject({ mandatory: true, scope: { all: false, spaceIds: [salesBot], departmentIds: [ketoan] }, scopeText: 'Phòng Kế toán, Bán hàng', authorName: 'Minh' })
  await expect(minh.admin.skills.save({ name: 'doi-soat-hoa-don', description: '', body: '# x', scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Công ty đã có skill tên này' })
  await expect(minh.admin.skills.save({ name: 'Tên Sai', description: '', body: '# x', scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.skills.save({ name: 'pham-vi-sai', description: '', body: '# x', scope: { all: false, spaceIds: [], departmentIds: [otherDept] }, mandatory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await minh.admin.skills.save({ id, name: 'doi-soat-hoa-don', description: 'Đối soát mới', body: '# Bản mới', scope: ALL, mandatory: false })
  expect((await minh.admin.skills.read({ id })).body).toBe('# Bản mới')
  row = (await minh.admin.skills.list({})).org.find((s) => s.id === id)!
  expect(row).toMatchObject({ description: 'Đối soát mới', mandatory: false, scope: ALL, scopeText: 'Toàn công ty' })
  // Sửa skill cá nhân qua đường quản trị: NOT_FOUND.
  const lanOwn = await personal(salesBot, lanId, 'cua-lan-rieng')
  await expect(minh.admin.skills.save({ id: lanOwn, name: 'cua-lan-rieng', description: '', body: '# chiếm', scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Tắt/bật: cả skill cá nhân.
  await minh.admin.skills.setDisabled({ id: lanOwn, disabled: true })
  expect((await lan.skills.list({})).find((s) => s.id === lanOwn)?.disabled).toBe(true)
  await minh.admin.skills.setDisabled({ id: lanOwn, disabled: false })
  expect((await lan.skills.list({})).find((s) => s.id === lanOwn)?.disabled).toBe(false)
  await minh.admin.skills.setDisabled({ id, disabled: true })
  expect((await minh.admin.skills.list({})).org.find((s) => s.id === id)?.disabled).toBe(true)
  await minh.admin.skills.archive({ id })
  expect((await minh.admin.skills.list({})).org.some((s) => s.id === id)).toBe(false)
  await expect(minh.admin.skills.archive({ id: lanOwn })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const actions = (await api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId))).orderBy(schema.auditEvent.createdAt)).map((r) => r.action)
  expect(actions.slice(-6)).toEqual(['skill.save', 'skill.save', 'skill.disable', 'skill.enable', 'skill.disable', 'skill.archive'])
  const saves = await audit('skill.save')
  expect(saves.every((r) => !JSON.stringify(r.detail).includes('Đối soát hoá đơn') && !JSON.stringify(r.detail).includes('Bản mới'))).toBe(true)
  // Thất bại không để lại dòng nhật ký: chỉ hai lần lưu thành công.
  expect(saves).toHaveLength(2)
  // Lưu xong tên được dùng lại sau khi lưu trữ.
  await minh.admin.skills.save({ name: 'doi-soat-hoa-don', description: '', body: '# lại', scope: ALL, mandatory: false })
})

test('sửa skill công ty không tự nới phạm vi: phạm vi rỗng sau khi xoá phòng ban giữ rỗng; làm rỗng phạm vi đang có thì BAD_REQUEST', async () => {
  const tam = (await minh.admin.departments.create({ name: 'Tạm thời' })).id
  const { id } = await minh.admin.skills.save({ name: 'chi-phong-tam', description: 'Cũ', body: '# Tạm', scope: { all: false, spaceIds: [], departmentIds: [tam] }, mandatory: false })
  const empty = { all: false, spaceIds: [], departmentIds: [] }
  await expect(minh.admin.skills.save({ id, name: 'chi-phong-tam', description: 'Cũ', body: '# Tạm', scope: empty, mandatory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const before = (await audit('skill.save')).length
  await minh.admin.departments.remove({ id: tam })
  expect((await minh.admin.skills.list({})).org.find((s) => s.id === id)?.scope).toEqual(empty)
  // Sửa mô tả, gửi lại phạm vi đang có (rỗng): vẫn rỗng, không thành Toàn công ty.
  await minh.admin.skills.save({ id, name: 'chi-phong-tam', description: 'Mới', body: '# Tạm', scope: empty, mandatory: false })
  const row = (await minh.admin.skills.list({})).org.find((s) => s.id === id)!
  expect(row).toMatchObject({ description: 'Mới', scope: empty })
  expect(row.scopeText).not.toBe('Toàn công ty')
  expect(await audit('skill.save')).toHaveLength(before + 1)
  await minh.admin.skills.archive({ id })
})

test('promote thẳng từ Đồ của nhân sự: nhật ký skill.promote', async () => {
  const id = await personal(salesBot, lanId, 'nang-thang')
  await minh.admin.skills.promote({ skillId: id, scope: { all: false, spaceIds: [salesBot], departmentIds: [] }, mandatory: false })
  expect((await minh.admin.skills.read({ id })).ownerKind).toBe('org')
  expect(await audit('skill.promote')).toEqual([expect.objectContaining({ targetKind: 'skill', targetId: id, actorUserId: minhId })])
  // Trùng tên skill công ty đang có: CONFLICT, không ghi nhật ký.
  const dup = await personal(salesBot, tinId, 'nang-thang')
  await expect(minh.admin.skills.promote({ skillId: dup, scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(await audit('skill.promote')).toHaveLength(1)
})

test('đọc nội dung skill cá nhân của nhân sự được; skill công ty khác không thấy (NOT_FOUND)', async () => {
  const id = await personal(salesBot, tinId, 'cua-tin', '# Bí quyết của Tín')
  expect(await minh.admin.skills.read({ id })).toEqual({ id, name: 'cua-tin', description: 'Mô tả cua-tin', body: '# Bí quyết của Tín', ownerKind: 'user', ownerName: 'Tín' })
  await expect(minh.admin.skills.read({ id: otherOrgSkill })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.admin.skills.setDisabled({ id: otherOrgSkill, disabled: true })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.admin.skills.save({ id: otherOrgSkill, name: 'cua-cong-ty-khac', description: '', body: '# chiếm', scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.admin.skills.archive({ id: otherOrgSkill })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.admin.skills.read({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.admin.skills.promote({ skillId: id, scope: ALL, mandatory: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('tổng quan: số đếm, cần xử lý (đề xuất chờ, kết nối cá nhân còn chạy ở app cấm tự kết nối), thao tác gần đây, chi phí theo người quy dữ liệu cũ về chủ bot', async () => {
  const sys = api.deps.systemDb
  const [slack] = await sys.insert(schema.connector).values({ orgId, kind: 'composio_app', composioApp: 'slack', label: 'Slack', createdBy: minhId }).returning()
  const [gmail] = await sys.insert(schema.connector).values({ orgId, kind: 'google_gmail', label: 'Gmail', createdBy: minhId }).returning()
  const put = (userId: string, connectorId: string, tag: string) => withTenant(api.deps.appDb, { userId, orgId }, (tx) =>
    putConnection(tx, api.deps.env.masterKey, { orgId, connectorId, userId, accountLabel: `${tag}@anphat.vn`, access: `AT-${tag}`, refresh: `RT-${tag}`, expiresAt: null, scopes: [] })).then((r) => r.id)
  await put(lanId, slack!.id, 'lan'); await put(tinId, slack!.id, 'tin'); await put(minhId, slack!.id, 'minh') // Minh là quản trị: không tính
  const shared = await put(minhId, gmail!.id, 'minh-gmail')
  await sys.update(schema.connection).set({ shared: true, connectionAll: true, status: 'needs_reauth' }).where(eq(schema.connection.id, shared))
  await sys.insert(schema.orgAppPolicy).values({ orgId, appKey: 'composio:slack', noMemberConnect: true })
  const [minhSpace] = await sys.select().from(schema.space).where(and(eq(schema.space.ownerId, minhId), eq(schema.space.isPersonal, true)))
  // Lượt là số run khác nhau của dòng turn (cùng công thức với Usage theo người).
  const usage = (userId: string | null, botId: string, inputTokens: number, runId: string) => ({ orgId, spaceId: minhSpace!.id, botId, runId, model: 'm', inputTokens, outputTokens: 0, userId })
  await sys.insert(schema.usageRecord).values([usage(tinId, mai, 300, 'ov-1'), usage(null, mai, 200, 'ov-2'), usage(minhId, mai, 100, 'ov-3')])
  const o = await minh.admin.overview({})
  expect(o.month).toEqual({ tokens: 600, turns: 3, costUsd: 0 })
  expect(o.members).toBe(3)
  expect(o.todo.blockedStillConnected).toEqual([{ appKey: 'composio:slack', label: 'Slack', count: 2 }])
  expect(o.todo.sharedNeedsReauth).toBe(1)
  expect(o.todo.pendingSkills).toBe(2) // tu-choi-thu (đề xuất lại) và bi-tat-roi
  expect(o.sharedConnections).toBe(1)
  expect(o.orgSkills).toBeGreaterThanOrEqual(3)
  expect(o.byPerson).toEqual([{ userId: tinId, name: 'Tín', tokens: 300, costUsd: 0 }, { userId: lanId, name: 'Lan', tokens: 200, costUsd: 0 }, { userId: minhId, name: 'Minh', tokens: 100, costUsd: 0 }])
  expect(o.recent).toHaveLength(5)
  expect(o.recent[0]).toMatchObject({ actorName: 'Minh', action: 'skill.promote', targetKind: 'skill', targetName: 'nang-thang' })
  // Bot Aris cá nhân của Tín thuộc phòng Kinh doanh.
  expect(o.departments).toEqual([{ id: ketoan, name: 'Kế toán', members: 0, bots: 0 }, { id: kinhdoanh, name: 'Kinh doanh', members: 1, bots: 1 }])
  // Không lộ token, không lộ dữ liệu công ty khác.
  const text = JSON.stringify(o)
  for (const s of ['AT-lan', 'RT-lan', 'AT-minh-gmail', 'Bí mật công ty khác']) expect(text).not.toContain(s)
  const oo = await other.admin.overview({})
  expect(oo).toMatchObject({ members: 1, todo: { pendingSkills: 0, blockedStillConnected: [], sharedNeedsReauth: 0 }, byPerson: [] })
})

test('sửa và lưu trữ skill công ty ghi bản phiên bản cho bot đang gán skill', async () => {
  const { id } = await minh.admin.skills.save({ name: 'ghi-ban-skill', description: 'd', body: '# v1', scope: ALL, mandatory: false })
  await api.deps.systemDb.insert(schema.skillBot).values({ skillId: id, botId: mai, orgId, assignedBy: lanId })
  await lan.bots.versions.list({ botId: mai }) // bản nền có skill
  const before = (await lan.bots.versions.list({ botId: mai })).live
  await minh.admin.skills.save({ id, name: 'ghi-ban-skill', description: 'd', body: '# v2', scope: ALL, mandatory: false })
  const afterSave = await lan.bots.versions.list({ botId: mai })
  expect(afterSave.live).toBe(before + 1)
  expect(afterSave.items[0]).toMatchObject({ source: 'skill', by: { name: 'Minh' } })
  await minh.admin.skills.archive({ id })
  const afterArchive = await lan.bots.versions.list({ botId: mai })
  expect(afterArchive.live).toBe(before + 2)
  expect(afterArchive.items[0]).toMatchObject({ source: 'skill' })
})
