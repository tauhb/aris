import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  createDb, listSkillRevisions, newWrappedSpaceKey, open, orgScopeOf, outOfScopeBots, promoteSkill, PromotionError, readSkill, rejectPromotion, requestPromotion, runMigrations,
  saveSkill, schema, setOrgSkillScope, SkillInputError, unwrapSpaceKey, withdrawPromotion, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl)
  sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'an-phat' }, { id: 'o2', name: 'Khác', slug: 'khac' }])
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'thao', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'minh', role: 'owner' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'minh' }, { id: 's2', orgId: 'o1', name: 'Bán hàng', ownerId: 'minh' }, { id: 's9', orgId: 'o2', name: 'Ngoài', ownerId: 'minh' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'lan', orgId: 'o1' }, { spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'thao', orgId: 'o1' }, { spaceId: 's2', userId: 'minh', orgId: 'o1', role: 'owner' }])
  for (const [sp, org] of [['s1', 'o1'], ['s2', 'o1'], ['s9', 'o2']] as const) await sys.insert(schema.spaceKey).values({ spaceId: sp, orgId: org, wrappedKey: newWrappedSpaceKey(master, sp) })
  await sys.insert(schema.department).values([{ id: 'd1', orgId: 'o1', name: 'Kế toán' }, { id: 'd9', orgId: 'o2', name: 'Ngoài' }])
  await sys.insert(schema.memberDepartment).values([{ orgId: 'o1', userId: 'lan', departmentId: 'd1' }, { orgId: 'o1', userId: 'thao', departmentId: 'd1' }])
  await sys.insert(schema.bot).values([{ id: 'bot-tin', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' }, { id: 'bot-mai', orgId: 'o1', spaceId: 's2', ownerId: 'minh', name: 'Mai' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const mine = (name: string, owner = 'lan', spaceId = 's1', body = 'thân') =>
  sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: owner, name, description: '', body, source: 'manual' }))
const spaceKeyOf = async (sp: string) => unwrapSpaceKey(master, (await sys.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, sp)))[0]!.wrappedKey, sp)
const reqOf = async (id: string) => (await sys.select().from(schema.skillPromotionRequest).where(eq(schema.skillPromotionRequest.id, id)))[0]
const failsWith = async (p: Promise<unknown>, cls: typeof SkillInputError, msg?: string | RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x)
  expect(e, 'phải lỗi').toBeInstanceOf(cls)
  if (msg) expect((e as Error).message).toMatch(msg)
}

test('duyệt: skill thành skill công ty, thân và bản cũ mã hoá lại bằng khoá công ty, đọc lại đúng; không còn mở được bằng khoá space', async () => {
  const s = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'viet-email-khach', description: 'Viết email', body: 'bản 1', source: 'manual', scope: { allSpaces: true, spaceIds: [] } }))
  await sys.transaction((tx) => saveSkill(tx, master, { id: s.id, spaceId: 's1', ownerUserId: 'lan', name: 'viet-email-khach', description: 'Viết email', body: 'bản 2', source: 'manual' }))
  const { id: requestId } = await sys.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: 'lan' }))
  const r = await sys.transaction((tx) => promoteSkill(tx, master, { skillId: s.id, orgId: 'o1', scope: { all: false, spaceIds: [], departmentIds: ['d1'] }, mandatory: false, decidedBy: 'minh', requestId }))
  expect(r.requestedBy).toBe('lan')
  const got = await sys.transaction((tx) => readSkill(tx, master, { id: s.id }))
  expect(got).toMatchObject({ ownerKind: 'org', spaceId: null, ownerUserId: 'lan', body: 'bản 2', allSpaces: false, departmentIds: ['d1'], spaceIds: [] })
  expect((await sys.transaction((tx) => listSkillRevisions(tx, master, s.id))).map((x) => x.body)).toEqual(['bản 1'])
  const [row] = await sys.select().from(schema.skill).where(eq(schema.skill.id, s.id))
  const spaceKeyBuf = await spaceKeyOf('s1')
  expect(() => open(spaceKeyBuf, row!.body, `skill:${s.id}:s1`)).toThrow()
  const [rev] = await sys.select().from(schema.skillRevision).where(eq(schema.skillRevision.skillId, s.id))
  expect(() => open(spaceKeyBuf, rev!.body, `skill_revision:${s.id}:${rev!.revision}:s1`)).toThrow()
  expect(await reqOf(requestId)).toMatchObject({ status: 'approved', decidedBy: 'minh' })
  expect(await sys.transaction((tx) => orgScopeOf(tx, s.id))).toEqual({ all: false, spaceIds: [], departmentIds: ['d1'] })
  // Lan tạo lại skill cá nhân cùng tên được (bản cá nhân đã chuyển hẳn lên công ty).
  await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'viet-email-khach', description: '', body: 'mới', source: 'manual' }))
})

test('duyệt không cần đề xuất (quản trị tự đưa lên): requestedBy null, mandatory ghi theo lựa chọn', async () => {
  const s = await mine('tu-dua-len')
  const r = await sys.transaction((tx) => promoteSkill(tx, master, { skillId: s.id, orgId: 'o1', scope: { all: true, spaceIds: [], departmentIds: [] }, mandatory: true, decidedBy: 'minh' }))
  expect(r).toEqual({ removedBotIds: [], requestedBy: null })
  expect(await sys.transaction((tx) => readSkill(tx, master, { id: s.id }))).toMatchObject({ ownerKind: 'org', mandatory: true, allSpaces: true, spaceIds: [], departmentIds: [] })
})

test('duyệt gỡ skill_bot của bot ngoài phạm vi mới, giữ bot trong phạm vi', async () => {
  const s = await mine('doi-soat')
  await sys.insert(schema.skillBot).values([{ skillId: s.id, botId: 'bot-tin', orgId: 'o1' }, { skillId: s.id, botId: 'bot-mai', orgId: 'o1' }])
  const r = await sys.transaction((tx) => promoteSkill(tx, master, { skillId: s.id, orgId: 'o1', scope: { all: false, spaceIds: [], departmentIds: ['d1'] }, mandatory: false, decidedBy: 'minh' }))
  expect(r.removedBotIds).toEqual(['bot-mai'])
  expect((await sys.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, s.id))).map((x) => x.botId)).toEqual(['bot-tin'])
})

test('outOfScopeBots: theo space của bot hoặc phòng ban của chủ bot; toàn công ty thì không bot nào ngoài', async () => {
  const s = await mine('ngoai-pham-vi')
  await sys.insert(schema.skillBot).values([{ skillId: s.id, botId: 'bot-tin', orgId: 'o1' }, { skillId: s.id, botId: 'bot-mai', orgId: 'o1' }])
  const out = (scope: { all: boolean; spaceIds: string[]; departmentIds: string[] }) => sys.transaction((tx) => outOfScopeBots(tx, { skillId: s.id, orgId: 'o1', scope }))
  expect(await out({ all: true, spaceIds: [], departmentIds: [] })).toEqual([])
  expect(await out({ all: false, spaceIds: ['s2'], departmentIds: [] })).toEqual(['bot-tin'])
  expect(await out({ all: false, spaceIds: ['s2'], departmentIds: ['d1'] })).toEqual([])
  // Không xoá gì.
  expect(await sys.select().from(schema.skillBot).where(eq(schema.skillBot.skillId, s.id))).toHaveLength(2)
})

test('duyệt hỏng giữa chừng thì không đổi gì (một giao dịch)', async () => {
  const s = await mine('hong-giua-chung', 'lan', 's1', 'giữ nguyên')
  const { id: requestId } = await sys.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: 'lan' }))
  await failsWith(sys.transaction((tx) => promoteSkill(tx, master, { skillId: s.id, orgId: 'o1', scope: { all: false, spaceIds: ['s9'], departmentIds: [] }, mandatory: true, decidedBy: 'minh', requestId })), SkillInputError)
  const [row] = await sys.select().from(schema.skill).where(eq(schema.skill.id, s.id))
  expect(row).toMatchObject({ ownerKind: 'user', spaceId: 's1', mandatory: false })
  expect(open(await spaceKeyOf('s1'), row!.body, `skill:${s.id}:s1`)).toBe('giữ nguyên')
  expect(await reqOf(requestId)).toMatchObject({ status: 'pending', decidedBy: null })
})

test('không duyệt được khi công ty đã có skill cùng tên, khi đề xuất không còn chờ, khi skill đã lưu trữ', async () => {
  const scope = { all: true, spaceIds: [], departmentIds: [] }
  const promote = (skillId: string, requestId?: string) => sys.transaction((tx) => promoteSkill(tx, master, { skillId, orgId: 'o1', scope, mandatory: false, decidedBy: 'minh', requestId }))
  // Trùng tên skill công ty.
  await sys.transaction((tx) => saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'minh', name: 'bang-gia', description: '', body: 'công ty', source: 'manual' }))
  const dup = await mine('bang-gia')
  await failsWith(promote(dup.id), PromotionError, 'Công ty đã có skill tên "bang-gia"')
  // Đề xuất đã bị từ chối.
  const a = await mine('da-tu-choi')
  const { id: rq } = await sys.transaction((tx) => requestPromotion(tx, { skillId: a.id, userId: 'lan' }))
  await sys.transaction((tx) => rejectPromotion(tx, { requestId: rq, orgId: 'o1', reason: 'không hợp', decidedBy: 'minh' }))
  await failsWith(promote(a.id, rq), PromotionError, 'Đề xuất không còn chờ duyệt')
  // Đề xuất của skill khác.
  const b = await mine('de-xuat-khac')
  const { id: rqB } = await sys.transaction((tx) => requestPromotion(tx, { skillId: b.id, userId: 'lan' }))
  await failsWith(promote(a.id, rqB), PromotionError, 'Đề xuất không còn chờ duyệt')
  // Skill đã lưu trữ.
  const c = await mine('da-luu-tru')
  await sys.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, c.id))
  await failsWith(promote(c.id), PromotionError, 'Không tìm thấy skill cá nhân này')
  // Skill của công ty khác.
  await failsWith(sys.transaction((tx) => promoteSkill(tx, master, { skillId: b.id, orgId: 'o2', scope, mandatory: false, decidedBy: 'minh' })), PromotionError, 'Không tìm thấy skill cá nhân này')
  // Đã là skill công ty.
  const d = await mine('da-len-roi')
  await promote(d.id)
  await failsWith(promote(d.id), PromotionError, 'Không tìm thấy skill cá nhân này')
})

test('đề xuất: chỉ chủ skill cá nhân; không đề xuất skill bị tắt; mỗi skill một đề xuất chờ; rút được; từ chối cần lý do rồi đề xuất lại được', async () => {
  const s = await mine('de-xuat')
  await failsWith(sys.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: 'thao' })), PromotionError, 'Không tìm thấy skill')
  const off = await mine('bi-tat')
  await sys.update(schema.skill).set({ disabledAt: new Date(), disabledBy: 'minh' }).where(eq(schema.skill.id, off.id))
  await failsWith(sys.transaction((tx) => requestPromotion(tx, { skillId: off.id, userId: 'lan' })), PromotionError, 'Skill đang bị quản trị tắt, không đề xuất được')
  const first = await sys.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: 'lan' }))
  await failsWith(sys.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: 'lan' })), PromotionError, 'Skill này đang chờ duyệt')
  expect(await sys.transaction((tx) => withdrawPromotion(tx, { skillId: s.id, userId: 'thao' }))).toBe(false)
  expect(await sys.transaction((tx) => withdrawPromotion(tx, { skillId: s.id, userId: 'lan' }))).toBe(true)
  expect(await reqOf(first.id)).toBeUndefined()
  expect(await sys.transaction((tx) => withdrawPromotion(tx, { skillId: s.id, userId: 'lan' }))).toBe(false)
  const second = await sys.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: 'lan' }))
  await failsWith(sys.transaction((tx) => rejectPromotion(tx, { requestId: second.id, orgId: 'o1', reason: '  ', decidedBy: 'minh' })), PromotionError, 'Cần lý do từ chối')
  await failsWith(sys.transaction((tx) => rejectPromotion(tx, { requestId: second.id, orgId: 'o2', reason: 'sai công ty', decidedBy: 'minh' })), PromotionError, 'Đề xuất không còn chờ duyệt')
  expect(await sys.transaction((tx) => rejectPromotion(tx, { requestId: second.id, orgId: 'o1', reason: ' Trùng với skill công ty ', decidedBy: 'minh' }))).toEqual({ skillId: s.id, requestedBy: 'lan' })
  expect(await reqOf(second.id)).toMatchObject({ status: 'rejected', reason: 'Trùng với skill công ty', decidedBy: 'minh' })
  await failsWith(sys.transaction((tx) => rejectPromotion(tx, { requestId: second.id, orgId: 'o1', reason: 'lần nữa', decidedBy: 'minh' })), PromotionError, 'Đề xuất không còn chờ duyệt')
  const third = await sys.transaction((tx) => requestPromotion(tx, { skillId: s.id, userId: 'lan' }))
  expect(third.id).not.toBe(second.id)
  expect(await reqOf(third.id)).toMatchObject({ status: 'pending', requestedBy: 'lan', orgId: 'o1' })
})

test('setOrgSkillScope: phải chọn ít nhất một phạm vi; space/phòng ban phải thuộc công ty', async () => {
  const { id } = await sys.transaction((tx) => saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'minh', name: 'pham-vi', description: '', body: 'x', source: 'manual' }))
  const set = (scope: { all: boolean; spaceIds: string[]; departmentIds: string[] }) => sys.transaction((tx) => setOrgSkillScope(tx, { id, scope }))
  await failsWith(set({ all: false, spaceIds: [], departmentIds: [] }), SkillInputError, 'Chọn Toàn công ty hoặc ít nhất một phòng ban hay space')
  await failsWith(set({ all: false, spaceIds: ['s9'], departmentIds: [] }), SkillInputError, 'Phòng ban hay space không thuộc công ty')
  await failsWith(set({ all: false, spaceIds: [], departmentIds: ['d9'] }), SkillInputError, 'Phòng ban hay space không thuộc công ty')
  await failsWith(set({ all: false, spaceIds: ['s1', 'nope'], departmentIds: [] }), SkillInputError)
  await set({ all: false, spaceIds: ['s2', 's1', 's1'], departmentIds: ['d1'] })
  expect(await sys.transaction((tx) => orgScopeOf(tx, id))).toEqual({ all: false, spaceIds: ['s1', 's2'], departmentIds: ['d1'] })
  await set({ all: true, spaceIds: [], departmentIds: [] })
  expect(await sys.transaction((tx) => orgScopeOf(tx, id))).toEqual({ all: true, spaceIds: [], departmentIds: [] })
  // Skill cá nhân không đổi phạm vi công ty ở đây.
  const p = await mine('ca-nhan-pham-vi')
  await expect(sys.transaction((tx) => setOrgSkillScope(tx, { id: p.id, scope: { all: true, spaceIds: [], departmentIds: [] } }))).rejects.toThrow()
})
