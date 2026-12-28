// Cài đặt → Skills (GĐ 5D): đề xuất skill lên công ty, rút, bị từ chối; skill công ty trong phạm vi của người gọi.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { rejectPromotion, saveSkill, schema, setOrgSkillScope } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>
let minhId: string, lanId: string, thaoId: string, orgId: string, accountingBot: string
let lanSkill: string, thaoSkill: string, orgKt: string, orgKd: string

const personal = (spaceId: string, owner: string, name: string) => api.deps.systemDb.transaction((tx) =>
  saveSkill(tx, api.deps.env.masterKey, { spaceId, ownerUserId: owner, name, description: `Mô tả ${name}`, body: `# ${name}`, source: 'manual' })).then((r) => r.id)
const company = (name: string, departmentIds: string[]) => api.deps.systemDb.transaction(async (tx) => {
  const r = await saveSkill(tx, api.deps.env.masterKey, { ownerKind: 'org', orgId, spaceId: null, ownerUserId: minhId, name, description: `Mô tả ${name}`, body: `# Thân ${name}`, source: 'manual' })
  await setOrgSkillScope(tx, { id: r.id, scope: { all: false, spaceIds: [], departmentIds } })
  return r.id
})
const mineOf = async (id: string) => (await lan.skills.list({})).find((s) => s.id === id)!

beforeAll(async () => {
  api = await startTestApi({ runtime: 'real' })
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  await minh.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  minhId = (await minh.me.get()).user.id; lanId = (await lan.me.get()).user.id; thaoId = (await thao.me.get()).user.id
  orgId = (await minh.me.get()).org.id
  accountingBot = (await minh.spaces.create({ name: 'Kế toán', userIds: [lanId, thaoId] })).id
  const [dKt, dKd] = await api.deps.systemDb.insert(schema.department).values([{ orgId, name: 'Kế toán' }, { orgId, name: 'Kinh doanh' }]).returning()
  await api.deps.systemDb.insert(schema.memberDepartment).values({ orgId, userId: lanId, departmentId: dKt!.id })
  lanSkill = await personal(accountingBot, lanId, 'viet-email-khach')
  thaoSkill = await personal(accountingBot, thaoId, 'cua-thao')
  orgKt = await company('doi-soat-hoa-don', [dKt!.id])
  orgKd = await company('bao-gia-kinh-doanh', [dKd!.id])
}, 120_000)
afterAll(async () => { await api?.close() })

test('đề xuất, đề xuất lại khi đang chờ, rút đề xuất', async () => {
  expect(await mineOf(lanSkill)).toMatchObject({ promotion: null, disabled: false })
  expect(await lan.skills.propose({ id: lanSkill })).toEqual({ ok: true })
  expect((await mineOf(lanSkill)).promotion).toMatchObject({ status: 'pending', reason: null, decidedByName: null, decidedAt: null })
  expect((await mineOf(lanSkill)).promotion!.createdAt).toBeInstanceOf(Date)
  await expect(lan.skills.propose({ id: lanSkill })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Skill này đang chờ duyệt' })
  expect(await lan.skills.withdraw({ id: lanSkill })).toEqual({ ok: true })
  expect((await mineOf(lanSkill)).promotion).toBeNull()
})

test('skill người khác: NOT_FOUND; skill công ty: NOT_FOUND; skill bị tắt: BAD_REQUEST', async () => {
  await expect(lan.skills.propose({ id: thaoSkill })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(lan.skills.withdraw({ id: thaoSkill })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.skills.propose({ id: orgKt })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await api.deps.systemDb.update(schema.skill).set({ disabledAt: new Date(), disabledBy: minhId }).where(eq(schema.skill.id, lanSkill))
  await expect(lan.skills.propose({ id: lanSkill })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await mineOf(lanSkill)).disabled).toBe(true)
  await api.deps.systemDb.update(schema.skill).set({ disabledAt: null, disabledBy: null }).where(eq(schema.skill.id, lanSkill))
  // Người công ty khác: như không có skill.
  const other = rpcClient(api, await api.signUp('khac@khac.vn', 'Khác'))
  await expect(other.skills.propose({ id: lanSkill })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bị từ chối: hiện lý do, người từ chối, ngày; đề xuất lại được', async () => {
  await lan.skills.propose({ id: lanSkill })
  const [r] = await api.deps.systemDb.select().from(schema.skillPromotionRequest).where(eq(schema.skillPromotionRequest.skillId, lanSkill))
  await api.deps.systemDb.transaction((tx) => rejectPromotion(tx, { requestId: r!.id, orgId, reason: 'Trùng skill công ty', decidedBy: minhId }))
  const p = (await mineOf(lanSkill)).promotion
  expect(p).toMatchObject({ status: 'rejected', reason: 'Trùng skill công ty', decidedByName: 'Minh' })
  expect(p!.decidedAt).toBeInstanceOf(Date)
  await lan.skills.propose({ id: lanSkill })
  expect((await mineOf(lanSkill)).promotion?.status).toBe('pending')
  await lan.skills.withdraw({ id: lanSkill })
  // Bỏ đề xuất đang chờ thì lại thấy lần bị từ chối gần nhất.
  expect((await mineOf(lanSkill)).promotion?.status).toBe('rejected')
})

test('orgList chỉ có skill công ty khớp phạm vi của người gọi; orgGet đọc thân trong phạm vi, ngoài phạm vi NOT_FOUND', async () => {
  expect(await lan.skills.orgList({})).toEqual([expect.objectContaining({ id: orgKt, name: 'doi-soat-hoa-don', mandatory: false, scopeText: 'Phòng Kế toán', authorName: 'Minh' })])
  expect(await thao.skills.orgList({})).toEqual([])
  expect(await lan.skills.orgGet({ id: orgKt })).toEqual({ id: orgKt, name: 'doi-soat-hoa-don', description: 'Mô tả doi-soat-hoa-don', body: '# Thân doi-soat-hoa-don' })
  await expect(lan.skills.orgGet({ id: orgKd })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(thao.skills.orgGet({ id: orgKt })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Skill cá nhân không đọc qua orgGet.
  await expect(lan.skills.orgGet({ id: lanSkill })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('đường sửa skill cá nhân từ chối skill công ty', async () => {
  await expect(minh.skills.update({ id: orgKt, body: '# đổi' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.skills.archive({ id: orgKt })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.skills.get({ id: orgKt })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.skills.undoSave({ skillId: orgKt, revision: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
