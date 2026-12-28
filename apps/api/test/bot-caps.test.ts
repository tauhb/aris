// Ngăn bot → Skills và Kết nối (GĐ 5D): gán, công tắc, ai gán được gì, không lộ token.
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { putConnection, saveSkill, schema, setOrgSkillScope, withTenant } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>
let minhId: string, lanId: string, thaoId: string, orgId: string, accountingBot: string, salesBot: string, tin: string
let ownSkillId: string, autoSkillId: string, thaoSkillId: string, orgAll: string, orgKd: string
let gmail: string, cal: string, drive: string
let lanGmail: string, thaoGmail: string, minhGmail: string, minhDrive: string, lanCal: string
const SECRETS = ['AT-lan', 'RT-lan', 'AT-thao', 'RT-thao', 'AT-minh', 'RT-minh']

const userOf = async (c: ReturnType<typeof rpcClient>) => (await c.me.get()).user.id
const connect = (userId: string, connectorId: string, tag: string) => withTenant(api.deps.appDb, { userId, orgId }, (tx) =>
  putConnection(tx, api.deps.env.masterKey, { orgId, connectorId, userId, accountLabel: `${tag}@anphat.vn`, access: `AT-${tag}`, refresh: `RT-${tag}`, expiresAt: null, scopes: [] })).then((r) => r.id)
const personal = (spaceId: string, owner: string, name: string, source: 'manual' | 'bot' = 'manual') => api.deps.systemDb.transaction((tx) =>
  saveSkill(tx, api.deps.env.masterKey, { spaceId, ownerUserId: owner, name, description: `Mô tả ${name}`, body: `# ${name}`, source })).then((r) => r.id)
async function company(name: string, scope: { all: boolean; spaceIds: string[]; departmentIds: string[] }, mandatory = false) {
  return api.deps.systemDb.transaction(async (tx) => {
    const r = await saveSkill(tx, api.deps.env.masterKey, { ownerKind: 'org', orgId, spaceId: null, ownerUserId: minhId, name, description: `Mô tả ${name}`, body: `# ${name}`, source: 'manual' })
    await setOrgSkillScope(tx, { id: r.id, scope })
    if (mandatory) await tx.update(schema.skill).set({ mandatory: true }).where(eq(schema.skill.id, r.id))
    return r.id
  })
}
const share = (id: string, p: { all?: boolean; spaceIds?: string[]; permissions?: Array<'read' | 'write' | 'send'> }) => api.deps.systemDb.transaction(async (tx) => {
  await tx.update(schema.connection).set({ shared: true, connectionAll: !!p.all, permissions: p.permissions ?? ['read'] }).where(eq(schema.connection.id, id))
  if (p.spaceIds?.length) await tx.insert(schema.connectionSpace).values(p.spaceIds.map((spaceId) => ({ connectionId: id, spaceId, orgId })))
})

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  await minh.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  minhId = await userOf(minh); lanId = await userOf(lan); thaoId = await userOf(thao)
  orgId = (await minh.me.get()).org.id
  accountingBot = (await minh.spaces.create({ name: 'Kế toán', userIds: [lanId, thaoId] })).id
  salesBot = (await minh.spaces.create({ name: 'Bán hàng' })).id
  tin = (await lan.bots.create({ spaceId: accountingBot, name: 'Tín', mascot: 'lam' })).id
  const sys = api.deps.systemDb
  const [dKt, dKd] = await sys.insert(schema.department).values([{ orgId, name: 'Kế toán' }, { orgId, name: 'Kinh doanh' }]).returning()
  await sys.insert(schema.memberDepartment).values({ orgId, userId: lanId, departmentId: dKt!.id })
  ownSkillId = await personal(accountingBot, lanId, 'viet-email-khach')
  autoSkillId = await personal(accountingBot, lanId, 'bao-cao-cong-no', 'bot')
  thaoSkillId = await personal(accountingBot, thaoId, 'cua-thao')
  orgAll = await company('quy-trinh-chung', { all: true, spaceIds: [], departmentIds: [] })
  orgKd = await company('bao-gia-kinh-doanh', { all: false, spaceIds: [], departmentIds: [dKd!.id] })
  const [g, c, d] = await sys.insert(schema.connector).values([
    { orgId, kind: 'google_gmail', label: 'Gmail', createdBy: minhId },
    { orgId, kind: 'google_calendar', label: 'Lịch Google', createdBy: minhId },
    { orgId, kind: 'composio_app', composioApp: 'googledrive', label: 'Google Drive', createdBy: minhId },
  ]).returning()
  gmail = g!.id; cal = c!.id; drive = d!.id
  lanGmail = await connect(lanId, gmail, 'lan'); thaoGmail = await connect(thaoId, gmail, 'thao')
  minhGmail = await connect(minhId, gmail, 'minh'); minhDrive = await connect(minhId, drive, 'minh-drive')
  lanCal = await connect(lanId, cal, 'lan-cal')
  await share(minhGmail, { spaceIds: [salesBot], permissions: ['read', 'write', 'send'] })
  await share(minhDrive, { all: true })
})
afterAll(async () => { await api?.close() })

test('chưa gán: công tắc khoá, bật thì PRECONDITION_FAILED; gán bằng tay skill đầu tiên thì công tắc tự bật; gỡ hết thì tự tắt', async () => {
  const v0 = await lan.botCaps.skills({ botId: tin })
  expect(v0).toMatchObject({ canEdit: true, only: false, assigned: [], spaceName: 'Kế toán' })
  // Dùng chung khi chưa gán: skill công ty toàn công ty và skill cá nhân của Lan có hiệu lực ở Kế toán.
  expect(v0.effective.map((s) => [s.name, s.reason, s.scopeText])).toEqual([
    ['bao-cao-cong-no', 'own', 'Kế toán'], ['quy-trinh-chung', 'org', 'Toàn công ty'], ['viet-email-khach', 'own', 'Kế toán'],
  ])
  expect(v0.sharedCount).toBe(3)
  await expect(lan.botCaps.setSkillsOnly({ botId: tin, on: true })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  const before = runtimeCalls(api).length
  const v1 = await lan.botCaps.setSkills({ botId: tin, skillIds: [ownSkillId] })
  expect(v1.only).toBe(true)
  expect(v1.assigned.map((s) => [s.name, s.reason, s.assigned?.byName])).toEqual([['viet-email-khach', 'assigned', 'Lan']])
  expect(v1.hidden.map((s) => s.name)).toEqual(['bao-cao-cong-no', 'quy-trinh-chung'])
  const v2 = await lan.botCaps.setSkills({ botId: tin, skillIds: [] })
  expect(v2.only).toBe(false)
  expect(v2.assigned).toEqual([])
  const calls = runtimeCalls(api).slice(before)
  expect(calls.some(([k, a]) => k === 'skillsChanged' && a === accountingBot)).toBe(true)
  expect(calls.some(([k, a]) => k === 'botUpdated' && a === tin)).toBe(true)
})

test('save_skill tự gán không bật công tắc; gán tay sau đó mới bật; tắt tay rồi bật lại được khi còn gán', async () => {
  await api.deps.systemDb.insert(schema.skillBot).values({ skillId: autoSkillId, botId: tin, orgId, assignedBy: null })
  const v = await lan.botCaps.skills({ botId: tin })
  expect(v.only).toBe(false)
  expect(v.assigned.map((s) => [s.name, s.source, s.assigned?.byName])).toEqual([['bao-cao-cong-no', 'bot', null]])
  // Gỡ skill tự gán khỏi danh sách đầy đủ cũng gỡ khỏi bot; ở đây giữ nó và thêm skill công ty.
  const v1 = await lan.botCaps.setSkills({ botId: tin, skillIds: [autoSkillId, orgAll] })
  expect(v1.only).toBe(true)
  expect(v1.assigned.map((s) => s.name).sort()).toEqual(['bao-cao-cong-no', 'quy-trinh-chung'])
  expect((await lan.botCaps.setSkillsOnly({ botId: tin, on: false })).only).toBe(false)
  // Lưu lại cùng danh sách: không có gán tay mới nên công tắc giữ nguyên.
  expect((await lan.botCaps.setSkills({ botId: tin, skillIds: [autoSkillId, orgAll] })).only).toBe(false)
  expect((await lan.botCaps.setSkillsOnly({ botId: tin, on: true })).only).toBe(true)
  expect((await lan.botCaps.setSkills({ botId: tin, skillIds: [] })).only).toBe(false)
})

test('skill bắt buộc: luôn trong assigned (sau skill được gán), không gỡ được, bị bỏ qua khi gán', async () => {
  const must = await company('quy-dinh-hoa-don', { all: true, spaceIds: [], departmentIds: [] }, true)
  const v = await lan.botCaps.setSkills({ botId: tin, skillIds: [ownSkillId, must] })
  expect(v.assigned.map((s) => [s.name, s.reason])).toEqual([['viet-email-khach', 'assigned'], ['quy-dinh-hoa-don', 'mandatory']])
  expect(await api.deps.systemDb.select().from(schema.skillBot).where(and(eq(schema.skillBot.botId, tin), eq(schema.skillBot.skillId, must)))).toHaveLength(0)
  expect((await lan.botCaps.setSkills({ botId: tin, skillIds: [] })).assigned.map((s) => s.name)).toEqual(['quy-dinh-hoa-don'])
  await api.deps.systemDb.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, must))
})

test('chỉ gán được skill công ty khớp phạm vi và skill cá nhân của chủ bot; thành viên không phải chủ bot: FORBIDDEN', async () => {
  await expect(lan.botCaps.setSkills({ botId: tin, skillIds: [orgKd] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Có skill không gán được cho bot này.' })
  await expect(lan.botCaps.setSkills({ botId: tin, skillIds: [thaoSkillId] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Có skill không gán được cho bot này.' })
  await expect(thao.botCaps.setSkills({ botId: tin, skillIds: [orgAll] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(thao.botCaps.setSkillsOnly({ botId: tin, on: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Minh quản trị space (không phải chủ bot): gán được skill công ty, không gán được skill cá nhân của Lan.
  await expect(minh.botCaps.setSkills({ botId: tin, skillIds: [ownSkillId] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const v = await minh.botCaps.setSkills({ botId: tin, skillIds: [orgAll] })
  expect(v.assigned.map((s) => [s.name, s.assigned?.byName])).toEqual([['quy-trinh-chung', 'Minh']])
  // Bảng chọn: Thảo xem được nhưng không có mục "Của tôi" của Lan; Lan có.
  const forLan = await lan.botCaps.skillChoices({ botId: tin })
  expect(forLan.org.map((s) => [s.name, s.scopeText, s.authorName, s.assigned])).toEqual([['quy-trinh-chung', 'Toàn công ty', 'Minh', true]])
  expect(forLan.mine.map((s) => s.name).sort()).toEqual(['bao-cao-cong-no', 'viet-email-khach'])
  expect((await minh.botCaps.skillChoices({ botId: tin })).mine).toEqual([])
  expect((await thao.botCaps.skills({ botId: tin })).canEdit).toBe(false)
  await lan.botCaps.setSkills({ botId: tin, skillIds: [] })
})

test('kết nối: gán kết nối của mình, kết nối dùng chung khớp phạm vi; không gán được kết nối người khác, kết nối chung ngoài phạm vi, app bị chặn, kết nối bị tắt', async () => {
  const before = runtimeCalls(api).length
  const v = await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: gmail, connectionId: lanGmail }] })
  expect(v.items.find((i) => i.connectorId === gmail)).toMatchObject({ reason: 'assigned', account: 'lan@anphat.vn', ownerName: 'Lan', permissions: null })
  expect(runtimeCalls(api).slice(before)).toContainEqual(['connectors.changed', { orgId, botIds: [tin], only: true }])
  await expect(lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: gmail, connectionId: thaoGmail }] }))
    .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ gán được kết nối của chính bạn hoặc kết nối chung của công ty.' })
  await expect(lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: gmail, connectionId: minhGmail }] }))
    .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Kết nối chung này không mở cho bot này.' })
  await api.deps.systemDb.insert(schema.orgAppPolicy).values({ orgId, appKey: 'google_gmail', blocked: true })
  await expect(lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: gmail, connectionId: lanGmail }] }))
    .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Công ty đã chặn ứng dụng này.' })
  expect((await lan.botCaps.connections({ botId: tin })).items.find((i) => i.connectorId === gmail)).toMatchObject({ reason: 'blocked', account: null })
  expect((await lan.botCaps.connectionChoices({ botId: tin })).map((g) => g.connectorId)).not.toContain(gmail)
  await api.deps.systemDb.delete(schema.orgAppPolicy).where(eq(schema.orgAppPolicy.orgId, orgId))
  await api.deps.systemDb.update(schema.connection).set({ disabledAt: new Date() }).where(eq(schema.connection.id, lanCal))
  await expect(lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: cal, connectionId: lanCal }] }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Kết nối này đã bị tắt hoặc thu hồi.' })
  await expect(lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: cal, connectionId: lanGmail }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Kết nối chung toàn công ty: gán được, giữ quyền của nó.
  const v2 = await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: drive, connectionId: minhDrive }] })
  expect(v2.items.find((i) => i.connectorId === drive)).toMatchObject({ reason: 'assigned', permissions: ['read'], account: 'minh-drive@anphat.vn', ownerName: 'Minh' })
  // Bảng chọn: Gmail có "Của tôi" (đang gán), Drive có kết nối chung kèm phạm vi; Gmail chung của Bán hàng không có.
  const choices = await lan.botCaps.connectionChoices({ botId: tin })
  expect(choices.find((g) => g.connectorId === gmail)).toMatchObject({ current: lanGmail, options: [{ connectionId: lanGmail, kind: 'mine', account: 'lan@anphat.vn' }] })
  expect(choices.find((g) => g.connectorId === drive)).toMatchObject({ current: minhDrive, options: [{ connectionId: minhDrive, kind: 'company', permissions: ['read'], scopeText: 'Toàn công ty' }] })
  // connectionId null: gỡ gán.
  const n = runtimeCalls(api).length
  const v3 = await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: drive, connectionId: null }] })
  expect(v3.items.find((i) => i.connectorId === drive)?.reason).toBe('company')
  expect(runtimeCalls(api).slice(n)).toEqual([['connectors.changed', { orgId, botIds: [tin], only: true }]])
  // Thảo không điều khiển bot: không gán, không đổi công tắc.
  await expect(thao.botCaps.setConnections({ botId: tin, picks: [{ connectorId: gmail, connectionId: null }] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(thao.botCaps.setConnectionsOnly({ botId: tin, on: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await lan.botCaps.setConnectionsOnly({ botId: tin, on: true })).only).toBe(true)
  expect((await lan.botCaps.setConnectionsOnly({ botId: tin, on: false })).only).toBe(false)
})

test('quản trị space không phải chủ bot: gán được kết nối chung, không gán được kết nối riêng của mình', async () => {
  await expect(minh.botCaps.setConnections({ botId: tin, picks: [{ connectorId: drive, connectionId: minhDrive }] })).resolves.toBeTruthy()
  const [minhCal] = [await connect(minhId, cal, 'minh-cal')]
  await expect(minh.botCaps.setConnections({ botId: tin, picks: [{ connectorId: cal, connectionId: minhCal }] }))
    .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ chủ bot gán được kết nối riêng của mình cho bot.' })
  await minh.botCaps.setConnections({ botId: tin, picks: [{ connectorId: drive, connectionId: null }] })
})

test('chủ bot gán được nguồn MCP riêng của mình; quản trị space (không phải chủ bot) thì không', async () => {
  const sys = api.deps.systemDb
  const [lanMcp, minhMcp] = await sys.insert(schema.connector).values([
    { orgId, kind: 'mcp', label: 'Riêng Lan', url: 'https://mcp.lan.vn/mcp', ownerUserId: lanId, createdBy: lanId },
    { orgId, kind: 'mcp', label: 'Riêng Minh', url: 'https://mcp.minh.vn/mcp', ownerUserId: minhId, createdBy: minhId },
  ]).returning()
  const lc = await connect(lanId, lanMcp!.id, 'lan-mcp'), mc = await connect(minhId, minhMcp!.id, 'minh-mcp')
  const v = await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: lanMcp!.id, connectionId: lc }] })
  expect(v.items.find((i) => i.connectorId === lanMcp!.id)?.reason).toBe('assigned')
  await expect(minh.botCaps.setConnections({ botId: tin, picks: [{ connectorId: minhMcp!.id, connectionId: mc }] }))
    .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ chủ bot gán được nguồn MCP riêng của mình.' })
  await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: lanMcp!.id, connectionId: null }] })
})

test('app company_only: không gán được kết nối riêng (cả của chủ bot), bảng chọn không có "Của tôi"; kết nối chung vẫn gán được', async () => {
  const sys = api.deps.systemDb
  await sys.insert(schema.orgAppPolicy).values([{ orgId, appKey: 'google_gmail', companyOnly: true }, { orgId, appKey: 'composio:googledrive', companyOnly: true }])
  await expect(lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: gmail, connectionId: lanGmail }] }))
    .rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Công ty bắt buộc dùng kết nối của công ty cho app này.' })
  await expect(lan.connections.setBotShared({ botId: tin, connectorId: gmail, connectionId: lanGmail })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await lan.botCaps.connectionChoices({ botId: tin })).find((g) => g.connectorId === gmail)!.options).toEqual([])
  const v = await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: drive, connectionId: minhDrive }] })
  expect(v.items.find((i) => i.connectorId === drive)).toMatchObject({ reason: 'assigned', permissions: ['read'] })
  // Gán riêng có từ trước khi bật company_only: bot bỏ qua.
  await sys.insert(schema.botConnection).values({ botId: tin, connectorId: gmail, connectionId: lanGmail, setBy: lanId }).onConflictDoNothing()
  expect(await sys.select().from(schema.botConnection).where(and(eq(schema.botConnection.botId, tin), eq(schema.botConnection.connectorId, gmail)))).toEqual([expect.objectContaining({ connectionId: lanGmail })])
  expect((await lan.botCaps.connections({ botId: tin })).items.find((i) => i.connectorId === gmail)?.reason).not.toBe('assigned')
  await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: drive, connectionId: null }, { connectorId: gmail, connectionId: null }] })
  await sys.delete(schema.orgAppPolicy).where(eq(schema.orgAppPolicy.orgId, orgId))
})

test('connections hiện lý do và không lộ token; tài khoản kết nối được gán của người khác chỉ hiện với chủ bot/quản trị', async () => {
  await lan.botCaps.setConnections({ botId: tin, picks: [{ connectorId: gmail, connectionId: lanGmail }] })
  const forLan = await lan.botCaps.connections({ botId: tin })
  const forThao = await thao.botCaps.connections({ botId: tin })
  const forMinh = await minh.botCaps.connections({ botId: tin })
  expect(forThao.canEdit).toBe(false)
  expect(forThao.items.find((i) => i.connectorId === gmail)).toMatchObject({ reason: 'assigned', account: null, ownerName: 'Lan' })
  expect(forMinh.items.find((i) => i.connectorId === gmail)).toMatchObject({ reason: 'assigned', account: 'lan@anphat.vn' })
  // Drive: kết nối chung toàn công ty, tài khoản công ty hiện cho mọi người; Lịch: kết nối của Lan bị tắt nên không có gì, nối được.
  expect(forThao.items.find((i) => i.connectorId === drive)).toMatchObject({ reason: 'company', account: 'minh-drive@anphat.vn', permissions: ['read'] })
  expect(forLan.items.find((i) => i.connectorId === cal)).toMatchObject({ reason: 'none', connectable: true, account: null })
  const sealed = (await api.deps.systemDb.select({ a: schema.connection.accessToken, r: schema.connection.refreshToken }).from(schema.connection)).flatMap((r) => [r.a, r.r]).filter((x): x is string => !!x)
  const all = JSON.stringify([forLan, forThao, forMinh, await lan.botCaps.connectionChoices({ botId: tin }), await minh.botCaps.connectionChoices({ botId: tin })])
  for (const x of [...SECRETS, ...sealed]) expect(all).not.toContain(x)
})

test('người công ty khác không thấy bot', async () => {
  const other = rpcClient(api, await api.signUp('khac@khac.vn', 'Khác'))
  await expect(other.botCaps.skills({ botId: tin })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.botCaps.setConnections({ botId: tin, picks: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
