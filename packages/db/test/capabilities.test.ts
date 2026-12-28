import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appKeyOf, createDb, resolveBotCapabilities, runMigrations, schema, sharedConnectionMatch, skillChoicesForBot, type ConnReason, type Db, type SkillReason, type Tx } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'thao', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'minh', role: 'owner' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'minh' }, { id: 's2', orgId: 'o1', name: 'Bán hàng', ownerId: 'minh' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'lan', orgId: 'o1' }, { spaceId: 's1', userId: 'thao', orgId: 'o1' }, { spaceId: 's2', userId: 'minh', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.department).values([{ id: 'd1', orgId: 'o1', name: 'Kế toán' }, { id: 'd2', orgId: 'o1', name: 'Kinh doanh' }])
  await sys.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'lan', departmentId: 'd1' })
  await sys.insert(schema.bot).values({ id: 'tin', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' })
  await sys.insert(schema.connector).values({ id: 'cn-gmail', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'minh' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

class Rollback extends Error {}
async function inRollback(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await sys.transaction(async (tx) => { await fn(tx); throw new Rollback() }).catch((e) => { if (!(e instanceof Rollback)) throw e })
}
function cartesian<T extends Record<string, readonly unknown[]>>(dims: T): Array<{ [K in keyof T]: T[K][number] }> {
  return Object.entries(dims).reduce<Array<Record<string, unknown>>>((acc, [k, vs]) => acc.flatMap((a) => vs.map((v) => ({ ...a, [k]: v }))), [{}]) as never
}
const RANK: Record<SkillReason, number> = { mandatory: 0, assigned: 1, org: 2, own: 3, builtin: 4 }
function pick(cands: Array<[string, SkillReason]>): Map<string, SkillReason> {
  const out = new Map<string, SkillReason>()
  for (const [n, r] of [...cands].sort((a, b) => RANK[a[1]] - RANK[b[1]])) if (!out.has(n)) out.set(n, r)
  return out
}

// ===== Skill: gán × công tắc × bắt buộc × bị tắt × phạm vi × trùng tên = 2·2·2·2·5·2 = 160 =====
const SCOPES = ['all', 'dept-yes', 'dept-no', 'space-yes', 'space-no'] as const
const SKILL_CASES = cartesian({ assigned: [false, true], only: [false, true], mandatory: [false, true], disabled: [false, true], scope: SCOPES, clash: [false, true] })

/** Lời giải theo Phần 2 của spec: chung = công ty khớp ∪ cá nhân; gán rỗng → chung; ON → gán; + bắt buộc, có sẵn; trùng tên theo thứ hạng. */
function expectSkills(c: (typeof SKILL_CASES)[number]) {
  const tLive = !c.disabled && (c.scope === 'all' || c.scope === 'dept-yes' || c.scope === 'space-yes')
  const own: [string, SkillReason] = [c.clash ? 'muc-tieu' : 'rieng', 'own']
  const chung: Array<[string, SkillReason]> = [...(tLive && !c.mandatory ? [['muc-tieu', 'org'] as [string, SkillReason]] : []), own]
  const only = c.assigned && c.only
  const cands: Array<[string, SkillReason]> = [
    ...(tLive && c.mandatory ? [['muc-tieu', 'mandatory'] as [string, SkillReason]] : []),
    ...(c.assigned ? [['gan', 'assigned'] as [string, SkillReason]] : []),
    ...(only ? [] : chung),
    ['office', 'builtin'],
    ...(c.clash ? [['muc-tieu', 'builtin'] as [string, SkillReason]] : []),
  ]
  const skills = pick(cands)
  const hidden = only ? [...pick(chung).keys()].filter((n) => !skills.has(n)).sort() : []
  return { skills: Object.fromEntries([...skills].sort()), hidden, only }
}

async function seedSkillCase(tx: Tx, c: (typeof SKILL_CASES)[number]) {
  const base = { orgId: 'o1', ownerUserId: 'lan', body: 'v1.x.y', source: 'manual' as const }
  await tx.insert(schema.skill).values({ ...base, id: 'k-t', spaceId: null, ownerKind: 'org', name: 'muc-tieu', allSpaces: c.scope === 'all', mandatory: c.mandatory, disabledAt: c.disabled ? new Date() : null })
  if (c.scope === 'dept-yes' || c.scope === 'dept-no') await tx.insert(schema.skillDepartment).values({ skillId: 'k-t', departmentId: c.scope === 'dept-yes' ? 'd1' : 'd2', orgId: 'o1' })
  if (c.scope === 'space-yes' || c.scope === 'space-no') await tx.insert(schema.skillSpace).values({ skillId: 'k-t', spaceId: c.scope === 'space-yes' ? 's1' : 's2', orgId: 'o1' })
  // Skill cá nhân của chủ bot, có hiệu lực mọi space (vào "chung").
  await tx.insert(schema.skill).values({ ...base, id: 'k-p', spaceId: 's1', ownerKind: 'user', name: c.clash ? 'muc-tieu' : 'rieng', allSpaces: true })
  if (c.assigned) {
    // Skill cá nhân chỉ có hiệu lực khi được gán (không có phạm vi ở s1): kiểm luôn quy tắc "gán không cần phạm vi".
    await tx.insert(schema.skill).values({ ...base, id: 'k-g', spaceId: 's2', ownerKind: 'user', name: 'gan', allSpaces: false })
    await tx.insert(schema.skillBot).values({ skillId: 'k-g', botId: 'tin', orgId: 'o1', assignedBy: 'lan' })
  }
  await tx.update(schema.bot).set({ skillsOnlyAssigned: c.only }).where(eq(schema.bot.id, 'tin'))
}

describe('bảng chân trị skill', () => {
  test('đủ 160 trường hợp', () => expect(SKILL_CASES).toHaveLength(160))
  for (const c of SKILL_CASES) {
    test(`skill ${JSON.stringify(c)}`, async () => {
      await inRollback(async (tx) => {
        await seedSkillCase(tx, c)
        const builtins = [{ name: 'office', description: 'Bộ Office' }, ...(c.clash ? [{ name: 'muc-tieu', description: 'có sẵn trùng tên' }] : [])]
        const got = await resolveBotCapabilities(tx, { botId: 'tin', personId: null, builtins })
        const want = expectSkills(c)
        expect(Object.fromEntries(got!.skills.map((s) => [s.name, s.reason]).sort())).toEqual(want.skills)
        expect(got!.hiddenSkills.map((s) => s.name).sort()).toEqual(want.hidden)
        expect(got!.skillsOnlyAssigned).toBe(want.only)
        const t = got!.skills.find((s) => s.id === 'k-t')
        if (t && c.scope === 'dept-yes') expect(t.match).toEqual({ kind: 'department', id: 'd1', name: 'Kế toán' })
        if (t && c.scope === 'space-yes') expect(t.match).toEqual({ kind: 'space', id: 's1', name: 'Kế toán' })
        if (t && c.scope === 'all') expect(t.match).toEqual({ kind: 'all' })
      })
    })
  }
})

// ===== Kết nối: gán (không/ok/tắt/thu hồi) × công tắc × người nhắn có kết nối × kết nối công ty khớp × blocked × company_only × chat nhóm = 4·2·2·2·2·2·2 = 256 =====
const CONN_CASES = cartesian({ assigned: ['none', 'ok', 'disabled', 'revoked'], only: [false, true], personHas: [false, true], companyMatch: [false, true], blocked: [false, true], companyOnly: [false, true], group: [false, true] })

function expectConn(c: (typeof CONN_CASES)[number]): { reason: ConnReason; connectionId: string | null; connectable: boolean; permissions: string[] | null } {
  const none = (connectable: boolean) => ({ reason: 'none' as const, connectionId: null, connectable, permissions: null })
  if (c.blocked) return { reason: 'blocked', connectionId: null, connectable: false, permissions: null }
  // Kết nối được gán ở đây là kết nối riêng của chủ bot: app company_only thì bỏ qua (đi tiếp như chưa gán).
  if (c.assigned === 'ok' && !c.companyOnly) return { reason: 'assigned', connectionId: 'c-lan', connectable: false, permissions: null }
  if (c.only) return none(false)
  if (!c.group && !c.companyOnly && c.personHas) return { reason: 'person', connectionId: 'c-thao', connectable: false, permissions: null }
  if (c.companyMatch) return { reason: 'company', connectionId: 'c-minh', connectable: false, permissions: ['read'] }
  return none(!c.group && !c.companyOnly)
}

async function seedConnCase(tx: Tx, c: (typeof CONN_CASES)[number]) {
  const conn = (id: string, userId: string, extra: Partial<typeof schema.connection.$inferInsert> = {}) =>
    tx.insert(schema.connection).values({ id, orgId: 'o1', connectorId: 'cn-gmail', userId, accountLabel: `${userId}@anphat.vn`, ...extra })
  if (c.assigned !== 'none') {
    await conn('c-lan', 'lan', { status: c.assigned === 'revoked' ? 'revoked' : 'ok', disabledAt: c.assigned === 'disabled' ? new Date() : null })
    await tx.insert(schema.botConnection).values({ botId: 'tin', connectorId: 'cn-gmail', connectionId: 'c-lan', setBy: 'lan' })
  }
  if (c.personHas) await conn('c-thao', 'thao')
  await conn('c-minh', 'minh', { shared: true, permissions: ['read'], connectionAll: c.companyMatch })
  if (!c.companyMatch) await tx.insert(schema.connectionSpace).values({ connectionId: 'c-minh', spaceId: 's2', orgId: 'o1' })
  if (c.blocked || c.companyOnly) await tx.insert(schema.orgAppPolicy).values({ orgId: 'o1', appKey: 'google_gmail', blocked: c.blocked, companyOnly: c.companyOnly })
  await tx.update(schema.bot).set({ connectorsOnlyAssigned: c.only }).where(eq(schema.bot.id, 'tin'))
}

describe('bảng chân trị kết nối', () => {
  test('đủ 256 trường hợp', () => expect(CONN_CASES).toHaveLength(256))
  for (const c of CONN_CASES) {
    test(`kết nối ${JSON.stringify(c)}`, async () => {
      await inRollback(async (tx) => {
        await seedConnCase(tx, c)
        const got = await resolveBotCapabilities(tx, { botId: 'tin', personId: c.group ? null : 'thao' })
        const g = got!.connections.find((x) => x.connectorId === 'cn-gmail')!
        const want = expectConn(c)
        expect({ reason: g.reason, connectionId: g.connectionId, connectable: g.connectable, permissions: g.permissions }).toEqual(want)
        expect(g.appKey).toBe('google_gmail')
      })
    })
  }
})

describe('các ca ngoài bảng', () => {
  const base = { orgId: 'o1', body: 'v1.x.y', source: 'manual' as const }
  const names = (xs: Array<{ name: string }>) => xs.map((x) => x.name).sort()

  test('skill cá nhân của chủ đã rời space của bot không còn hiệu lực, kể cả khi được gán', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.skill).values([
        { ...base, id: 'k-p', spaceId: 's1', ownerUserId: 'lan', ownerKind: 'user', name: 'rieng', allSpaces: true },
        { ...base, id: 'k-g', spaceId: 's2', ownerUserId: 'lan', ownerKind: 'user', name: 'gan', allSpaces: false },
      ])
      await tx.insert(schema.skillBot).values({ skillId: 'k-g', botId: 'tin', orgId: 'o1', assignedBy: 'lan' })
      const before = await resolveBotCapabilities(tx, { botId: 'tin', personId: null })
      expect(names(before!.skills)).toEqual(['gan', 'rieng'])
      expect(before!.skills.find((s) => s.id === 'k-g')!.assigned).toMatchObject({ by: 'lan' })
      await tx.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'lan')))
      const got = await resolveBotCapabilities(tx, { botId: 'tin', personId: null })
      expect(got!.skills).toEqual([])
      expect(got!.skillsOnlyAssigned).toBe(false)
      expect((await skillChoicesForBot(tx, 'tin'))!.own).toEqual([])
    })
  })

  test('skill lưu trữ và skill cá nhân của người khác được gán thì bỏ', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.skill).values([
        { ...base, id: 'k-a', spaceId: 's1', ownerUserId: 'lan', ownerKind: 'user', name: 'luu-tru', allSpaces: true, archivedAt: new Date() },
        { ...base, id: 'k-d', spaceId: 's1', ownerUserId: 'lan', ownerKind: 'user', name: 'bi-tat', allSpaces: true, disabledAt: new Date() },
        { ...base, id: 'k-th', spaceId: 's1', ownerUserId: 'thao', ownerKind: 'user', name: 'cua-thao', allSpaces: true },
      ])
      await tx.insert(schema.skillBot).values(['k-a', 'k-d', 'k-th'].map((skillId) => ({ skillId, botId: 'tin', orgId: 'o1', assignedBy: 'lan' })))
      await tx.update(schema.bot).set({ skillsOnlyAssigned: true }).where(eq(schema.bot.id, 'tin'))
      const got = await resolveBotCapabilities(tx, { botId: 'tin', personId: 'lan' })
      expect(got!.skills).toEqual([])
      expect(got!.hiddenSkills).toEqual([])
      // Không còn gán hợp lệ nào → công tắc không có hiệu lực.
      expect(got!.skillsOnlyAssigned).toBe(false)
      const choices = await skillChoicesForBot(tx, 'tin')
      expect(choices!.own).toEqual([])
    })
  })

  test('skill công ty ngoài phạm vi dù có hàng skill_bot thì bỏ', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.skill).values([
        { ...base, id: 'k-t', spaceId: null, ownerUserId: 'minh', ownerKind: 'org', name: 'muc-tieu' },
        { ...base, id: 'k-m', spaceId: null, ownerUserId: 'minh', ownerKind: 'org', name: 'bat-buoc', mandatory: true },
      ])
      await tx.insert(schema.skillDepartment).values([{ skillId: 'k-t', departmentId: 'd2', orgId: 'o1' }, { skillId: 'k-m', departmentId: 'd2', orgId: 'o1' }])
      await tx.insert(schema.skillSpace).values({ skillId: 'k-t', spaceId: 's2', orgId: 'o1' })
      await tx.insert(schema.skillBot).values([{ skillId: 'k-t', botId: 'tin', orgId: 'o1', assignedBy: 'minh' }, { skillId: 'k-m', botId: 'tin', orgId: 'o1', assignedBy: 'minh' }])
      const got = await resolveBotCapabilities(tx, { botId: 'tin', personId: null })
      expect(got!.skills).toEqual([])
      expect((await skillChoicesForBot(tx, 'tin'))!.org).toEqual([])
    })
  })

  test('kho chọn skill: công ty khớp không gồm bắt buộc; cá nhân chỉ của chủ bot, kể cả không có phạm vi ở space', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.skill).values([
        { ...base, id: 'k-t', spaceId: null, ownerUserId: 'minh', ownerKind: 'org', name: 'muc-tieu', allSpaces: true },
        { ...base, id: 'k-m', spaceId: null, ownerUserId: 'lan', ownerKind: 'org', name: 'bat-buoc', allSpaces: true, mandatory: true },
        { ...base, id: 'k-g', spaceId: 's2', ownerUserId: 'lan', ownerKind: 'user', name: 'gan', allSpaces: false },
        { ...base, id: 'k-th', spaceId: 's1', ownerUserId: 'thao', ownerKind: 'user', name: 'cua-thao', allSpaces: true },
      ])
      const c = await skillChoicesForBot(tx, 'tin')
      expect(c!.org.map((s) => [s.id, s.reason, s.match])).toEqual([['k-t', 'org', { kind: 'all' }]])
      expect(c!.own.map((s) => [s.id, s.ownerKind])).toEqual([['k-g', 'user']])
    })
  })

  test('kết nối được gán của chủ đã rời công ty thì không dùng, rơi xuống kết nối của người đang nhắn', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connection).values([
        { id: 'c-lan', orgId: 'o1', connectorId: 'cn-gmail', userId: 'lan', accountLabel: 'lan@anphat.vn' },
        { id: 'c-thao', orgId: 'o1', connectorId: 'cn-gmail', userId: 'thao', accountLabel: 'thao@anphat.vn' },
      ])
      await tx.insert(schema.botConnection).values({ botId: 'tin', connectorId: 'cn-gmail', connectionId: 'c-lan', setBy: 'lan' })
      const before = await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' })
      expect(before!.connections[0]).toMatchObject({ reason: 'assigned', connectionId: 'c-lan', connectionOwner: 'lan', account: 'lan@anphat.vn', status: 'ok' })
      await tx.delete(schema.member).where(eq(schema.member.id, 'm1'))
      const got = await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' })
      expect(got!.connections[0]).toMatchObject({ reason: 'person', connectionId: 'c-thao', connectionOwner: 'thao' })
    })
  })

  test('kết nối công ty khớp theo phòng ban của chủ bot; nhiều kết nối khớp lấy cái tạo sớm nhất', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connection).values([
        { id: 'c-thao', orgId: 'o1', connectorId: 'cn-gmail', userId: 'thao', accountLabel: 'thao@anphat.vn', shared: true, permissions: ['read', 'send'], connectionAll: true, createdAt: new Date('2026-11-02') },
        { id: 'c-minh', orgId: 'o1', connectorId: 'cn-gmail', userId: 'minh', accountLabel: 'minh@anphat.vn', shared: true, permissions: ['read'], createdAt: new Date('2026-11-01') },
      ])
      await tx.insert(schema.connectionDepartment).values({ connectionId: 'c-minh', departmentId: 'd1', orgId: 'o1' })
      const got = await resolveBotCapabilities(tx, { botId: 'tin', personId: null })
      expect(got!.connections[0]).toMatchObject({ reason: 'company', connectionId: 'c-minh', permissions: ['read'], match: { kind: 'department', id: 'd1', name: 'Kế toán' } })
      expect(await sharedConnectionMatch(tx, { connectionId: 'c-minh', botId: 'tin' })).toEqual({ kind: 'department', id: 'd1', name: 'Kế toán' })
      expect(await sharedConnectionMatch(tx, { connectionId: 'c-thao', botId: 'tin' })).toEqual({ kind: 'all' })
      // Kết nối dùng chung sớm nhất bị tắt → lấy cái kế tiếp.
      await tx.update(schema.connection).set({ disabledAt: new Date() }).where(eq(schema.connection.id, 'c-minh'))
      const next = await resolveBotCapabilities(tx, { botId: 'tin', personId: null })
      expect(next!.connections[0]).toMatchObject({ reason: 'company', connectionId: 'c-thao', permissions: ['read', 'send'], match: { kind: 'all' } })
      // Không dùng chung thì không khớp.
      await tx.update(schema.connection).set({ shared: false }).where(eq(schema.connection.id, 'c-thao'))
      expect(await sharedConnectionMatch(tx, { connectionId: 'c-thao', botId: 'tin' })).toBeNull()
    })
  })

  test('no_member_connect: thành viên không nối được (connectable false), quản trị vẫn nối được', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.orgAppPolicy).values({ orgId: 'o1', appKey: 'google_gmail', noMemberConnect: true })
      const member = await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' })
      expect(member!.connections[0]).toMatchObject({ reason: 'none', connectable: false })
      const admin = await resolveBotCapabilities(tx, { botId: 'tin', personId: 'minh' })
      expect(admin!.connections[0]).toMatchObject({ reason: 'none', connectable: true })
      // Kết nối đã thu hồi của thành viên không được chọn để mời nối lại.
      await tx.insert(schema.connection).values({ id: 'c-thao', orgId: 'o1', connectorId: 'cn-gmail', userId: 'thao', status: 'revoked' })
      const revoked = await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' })
      expect(revoked!.connections[0]).toMatchObject({ reason: 'none', connectionId: null, connectable: false })
    })
  })

  test('nguồn MCP riêng: chỉ chủ nguồn thấy khi là người đang nhắn; gán vào bot thì ai nhắn cũng dùng', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connector).values({ id: 'cn-mcp', orgId: 'o1', kind: 'mcp', label: 'MCP của Lan', ownerUserId: 'lan', createdBy: 'lan', url: 'https://mcp.anphat.vn' })
      await tx.insert(schema.connection).values([
        { id: 'c-mcp-lan', orgId: 'o1', connectorId: 'cn-mcp', userId: 'lan', accountLabel: 'lan' },
        { id: 'c-mcp-thao', orgId: 'o1', connectorId: 'cn-mcp', userId: 'thao', accountLabel: 'thao', shared: true, connectionAll: true },
      ])
      const mcp = async (personId: string | null) => (await resolveBotCapabilities(tx, { botId: 'tin', personId }))!.connections.find((x) => x.connectorId === 'cn-mcp')!
      expect(await mcp('lan')).toMatchObject({ reason: 'person', connectionId: 'c-mcp-lan', appKey: 'mcp:cn-mcp', connectorOwner: 'lan' })
      expect(await mcp('thao')).toMatchObject({ reason: 'none', connectionId: null, connectable: false })
      expect(await mcp(null)).toMatchObject({ reason: 'none', connectionId: null, connectable: false })
      await tx.insert(schema.botConnection).values({ botId: 'tin', connectorId: 'cn-mcp', connectionId: 'c-mcp-lan', setBy: 'lan' })
      expect(await mcp('thao')).toMatchObject({ reason: 'assigned', connectionId: 'c-mcp-lan' })
      expect(await mcp(null)).toMatchObject({ reason: 'assigned', connectionId: 'c-mcp-lan' })
    })
  })

  test('người đang nhắn đã rời công ty: không dùng kết nối riêng, không tự nối được', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connection).values({ id: 'c-thao', orgId: 'o1', connectorId: 'cn-gmail', userId: 'thao', accountLabel: 'thao@anphat.vn' })
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' }))!.connections[0]).toMatchObject({ reason: 'person', connectionId: 'c-thao' })
      await tx.delete(schema.member).where(eq(schema.member.id, 'm2'))
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' }))!.connections[0]).toMatchObject({ reason: 'none', connectionId: null, connectable: false })
      // Có kết nối công ty khớp thì rơi xuống kết nối công ty.
      await tx.insert(schema.connection).values({ id: 'c-minh', orgId: 'o1', connectorId: 'cn-gmail', userId: 'minh', shared: true, connectionAll: true })
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' }))!.connections[0]).toMatchObject({ reason: 'company', connectionId: 'c-minh', permissions: ['read'] })
    })
  })

  test('app company_only: kết nối riêng được gán bị bỏ qua, kết nối chung của công ty được gán vẫn dùng', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connection).values([
        { id: 'c-lan', orgId: 'o1', connectorId: 'cn-gmail', userId: 'lan', accountLabel: 'lan@anphat.vn' },
        { id: 'c-minh', orgId: 'o1', connectorId: 'cn-gmail', userId: 'minh', accountLabel: 'minh@anphat.vn', shared: true, permissions: ['read'], connectionAll: true },
      ])
      await tx.insert(schema.orgAppPolicy).values({ orgId: 'o1', appKey: 'google_gmail', companyOnly: true })
      await tx.insert(schema.botConnection).values({ botId: 'tin', connectorId: 'cn-gmail', connectionId: 'c-lan', setBy: 'lan' })
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'lan' }))!.connections[0]).toMatchObject({ reason: 'company', connectionId: 'c-minh' })
      await tx.update(schema.botConnection).set({ connectionId: 'c-minh' }).where(eq(schema.botConnection.botId, 'tin'))
      await tx.update(schema.bot).set({ connectorsOnlyAssigned: true }).where(eq(schema.bot.id, 'tin'))
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'lan' }))!.connections[0]).toMatchObject({ reason: 'assigned', connectionId: 'c-minh', permissions: ['read'] })
    })
  })

  test('kết nối dùng chung được gán vẫn giữ quyền của nó và phải còn khớp phạm vi', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connection).values({ id: 'c-minh', orgId: 'o1', connectorId: 'cn-gmail', userId: 'minh', accountLabel: 'minh@anphat.vn', shared: true, permissions: ['read'], connectionAll: true })
      await tx.insert(schema.botConnection).values({ botId: 'tin', connectorId: 'cn-gmail', connectionId: 'c-minh', setBy: 'lan' })
      await tx.update(schema.bot).set({ connectorsOnlyAssigned: true }).where(eq(schema.bot.id, 'tin'))
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'lan' }))!.connections[0]).toMatchObject({ reason: 'assigned', connectionId: 'c-minh', permissions: ['read'], match: { kind: 'all' } })
      // Thu hẹp phạm vi sang space khác: gán không còn dùng được.
      await tx.update(schema.connection).set({ connectionAll: false }).where(eq(schema.connection.id, 'c-minh'))
      await tx.insert(schema.connectionSpace).values({ connectionId: 'c-minh', spaceId: 's2', orgId: 'o1' })
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'lan' }))!.connections[0]).toMatchObject({ reason: 'none', connectionId: null, permissions: null, connectable: false })
      // Công tắc tắt: rơi xuống kết nối của người đang nhắn.
      await tx.update(schema.bot).set({ connectorsOnlyAssigned: false }).where(eq(schema.bot.id, 'tin'))
      await tx.insert(schema.connection).values({ id: 'c-thao', orgId: 'o1', connectorId: 'cn-gmail', userId: 'thao' })
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' }))!.connections[0]).toMatchObject({ reason: 'person', connectionId: 'c-thao', permissions: null })
    })
  })

  test('kết nối riêng (không dùng chung) của người khác chủ bot được gán thì bỏ', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connection).values({ id: 'c-thao', orgId: 'o1', connectorId: 'cn-gmail', userId: 'thao', accountLabel: 'thao@anphat.vn' })
      await tx.insert(schema.botConnection).values({ botId: 'tin', connectorId: 'cn-gmail', connectionId: 'c-thao', setBy: 'thao' })
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: null }))!.connections[0]).toMatchObject({ reason: 'none', connectionId: null })
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'minh' }))!.connections[0]).toMatchObject({ reason: 'none', connectionId: null, connectable: true })
      // Chính Thảo nhắn thì dùng như kết nối của người đang nhắn, không phải "được gán".
      expect((await resolveBotCapabilities(tx, { botId: 'tin', personId: 'thao' }))!.connections[0]).toMatchObject({ reason: 'person', connectionId: 'c-thao' })
    })
  })

  test('nguồn MCP riêng của thành viên khác không hiện trong danh sách kết nối của bot', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connector).values({ id: 'cn-mcp-minh', orgId: 'o1', kind: 'mcp', label: 'MCP của Minh', ownerUserId: 'minh', createdBy: 'minh', url: 'https://mcp.minh.vn' })
      const ids = async (personId: string | null) => (await resolveBotCapabilities(tx, { botId: 'tin', personId }))!.connections.map((x) => x.connectorId).sort()
      expect(await ids(null)).toEqual(['cn-gmail'])
      expect(await ids('thao')).toEqual(['cn-gmail'])
      expect(await ids('lan')).toEqual(['cn-gmail'])
      // Chính Minh đang nhắn thì thấy nguồn của mình (nối được để bot dùng).
      expect(await ids('minh')).toEqual(['cn-gmail', 'cn-mcp-minh'])
      const m = (await resolveBotCapabilities(tx, { botId: 'tin', personId: 'minh' }))!.connections.find((x) => x.connectorId === 'cn-mcp-minh')
      expect(m).toMatchObject({ reason: 'none', connectable: true })
    })
  })

  test('Drive (chỉ Kho dùng): có kết nối ok của người nhắn hay kết nối chung vẫn không vào năng lực bot', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connector).values({ id: 'cn-drive', orgId: 'o1', kind: 'google_drive', label: 'Google Drive', createdBy: 'minh' })
      await tx.insert(schema.connection).values([
        { id: 'c-drive-thao', orgId: 'o1', connectorId: 'cn-drive', userId: 'thao', accountLabel: 'thao@anphat.vn' },
        { id: 'c-drive-minh', orgId: 'o1', connectorId: 'cn-drive', userId: 'minh', accountLabel: 'minh@anphat.vn', shared: true, connectionAll: true },
      ])
      for (const personId of [null, 'thao', 'minh', 'lan']) {
        const ids = (await resolveBotCapabilities(tx, { botId: 'tin', personId }))!.connections.map((x) => x.connectorId)
        expect(ids).not.toContain('cn-drive')
      }
    })
  })

  test('appKeyOf theo loại nguồn', () => {
    expect(appKeyOf({ id: 'x', kind: 'google_calendar', composioApp: null })).toBe('google_calendar')
    expect(appKeyOf({ id: 'x', kind: 'composio_app', composioApp: 'slack' })).toBe('composio:slack')
    expect(appKeyOf({ id: 'x', kind: 'mcp', composioApp: null })).toBe('mcp:x')
  })

  test('bot đã xoá: null', async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.connection).values({ id: 'c-minh', orgId: 'o1', connectorId: 'cn-gmail', userId: 'minh', shared: true, connectionAll: true })
      await tx.update(schema.bot).set({ deletedAt: new Date() }).where(eq(schema.bot.id, 'tin'))
      expect(await resolveBotCapabilities(tx, { botId: 'tin', personId: 'lan' })).toBeNull()
      expect(await skillChoicesForBot(tx, 'tin')).toBeNull()
      expect(await sharedConnectionMatch(tx, { connectionId: 'c-minh', botId: 'tin' })).toBeNull()
      expect(await resolveBotCapabilities(tx, { botId: 'khong-co', personId: null })).toBeNull()
    })
  })
})

test('module: trả bộ module của bot; skill built-in của module đang tắt bị lọc', async () => {
  const builtins = [{ name: 'data-tables', description: 'Bảng' }, { name: 'office-xlsx', description: 'Excel' }, { name: 'ngoai-module', description: 'X' }]
  const before = await resolveBotCapabilities(sys, { botId: 'tin', personId: null, builtins })
  expect(before!.modules).toContain('tables')
  expect(before!.skills.map((s) => s.name)).toEqual(expect.arrayContaining(['data-tables', 'office-xlsx', 'ngoai-module']))
  await sys.insert(schema.botModule).values({ botId: 'tin', orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
  const after = await resolveBotCapabilities(sys, { botId: 'tin', personId: null, builtins })
  expect(after!.modules).not.toContain('tables')
  expect(after!.skills.map((s) => s.name)).not.toContain('data-tables')
  expect(after!.skills.map((s) => s.name)).toEqual(expect.arrayContaining(['office-xlsx', 'ngoai-module']))
  await sys.delete(schema.botModule).where(eq(schema.botModule.botId, 'tin'))
})
