// Trang quản trị (GĐ 5D): chuyển chủ bot, Đồ của nhân sự → Bot và Skill.
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, ensureBotThread, putConnection, saveSkill, schema, setBotConnection, setRunTitle, withTenant } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>, tin: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let minhId: string, lanId: string, thaoId: string, tinId: string, otherId: string, orgId: string, salesBot: string, kho: string
let mai: string, kien: string, ha: string, orgSkillId: string, lanSkills: string[], gmail: string, drive: string, lanGmail: string, minhDrive: string
const ALL = { all: true, spaceIds: [], departmentIds: [] }

const personal = (spaceId: string, owner: string, name: string) => api.deps.systemDb.transaction((tx) =>
  saveSkill(tx, api.deps.env.masterKey, { spaceId, ownerUserId: owner, name, description: '', body: `# ${name}`, source: 'manual' })).then((r) => r.id)
const connect = (userId: string, connectorId: string, account: string) => withTenant(api.deps.appDb, { userId, orgId }, (tx) =>
  putConnection(tx, api.deps.env.masterKey, { orgId, connectorId, userId, accountLabel: account, access: `AT-${account}`, refresh: null, expiresAt: null, scopes: [] })).then((r) => r.id)
const audit = (action: string) => api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.action, action)))
const botRow = async (id: string) => (await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, id)))[0]!
/** Bot cũ: thread của chủ chưa gắn người (trước khi có thread theo người). */
const legacyThread = async (botId: string) => {
  await api.deps.systemDb.delete(schema.thread).where(eq(schema.thread.botId, botId))
  return (await api.deps.systemDb.insert(schema.thread).values({ orgId, spaceId: salesBot, botId, userId: null }).returning({ id: schema.thread.id }))[0]!.id
}

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  for (const e of ['lan@anphat.vn', 'thao@anphat.vn', 'tin@anphat.vn']) await minh.members.invite({ email: e, role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  tin = rpcClient(api, await api.signUp('tin@anphat.vn', 'Tín'))
  other = rpcClient(api, await api.signUp('chu@khac.vn', 'Chủ khác'))
  minhId = (await minh.me.get()).user.id; lanId = (await lan.me.get()).user.id; thaoId = (await thao.me.get()).user.id; tinId = (await tin.me.get()).user.id
  otherId = (await other.me.get()).user.id
  orgId = (await minh.me.get()).org.id
  salesBot = (await minh.spaces.create({ name: 'Bán hàng', userIds: [lanId, thaoId] })).id
  kho = (await minh.spaces.create({ name: 'Kho hàng', userIds: [lanId] })).id
  mai = (await lan.bots.create({ spaceId: salesBot, name: 'Mai', mascot: 'lam' })).id
  kien = (await lan.bots.create({ spaceId: kho, name: 'Kiên', mascot: 'aris' })).id
  ha = (await lan.bots.create({ spaceId: salesBot, name: 'Hà', mascot: 'aris' })).id
  orgSkillId = (await minh.admin.skills.save({ name: 'quy-dinh-chung', description: '', body: '# Quy định', scope: ALL, mandatory: false })).id
  lanSkills = [await personal(salesBot, lanId, 'viet-email-khach'), await personal(salesBot, lanId, 'bao-gia-nhanh')]
  await personal(salesBot, thaoId, 'cua-thao')
  await api.deps.systemDb.insert(schema.skillBot).values([orgSkillId, ...lanSkills].map((skillId) => ({ skillId, botId: mai, orgId, assignedBy: lanId })))
  ;[gmail, drive] = (await api.deps.systemDb.insert(schema.connector).values([
    { orgId, kind: 'google_gmail', label: 'Gmail', createdBy: minhId }, { orgId, kind: 'composio_app', label: 'Google Drive', composioApp: 'googledrive', createdBy: minhId },
  ]).returning({ id: schema.connector.id })).map((r) => r.id) as [string, string]
  lanGmail = await connect(lanId, gmail, 'lan@anphat.vn')
  minhDrive = await connect(minhId, drive, 'ketoan@anphat.vn')
  await minh.admin.connections.setShared({ connectionId: minhDrive, shared: true, permissions: ['read'], scope: ALL })
  await api.deps.systemDb.transaction(async (tx) => {
    await setBotConnection(tx, { botId: mai, connectorId: gmail, connectionId: lanGmail, setBy: lanId })
    await setBotConnection(tx, { botId: mai, connectorId: drive, connectionId: minhDrive, setBy: lanId })
  })
}, 180_000)
afterAll(async () => { await api?.close() })

test('Đồ của nhân sự → Bot và Skill: chủ, space, số skill, số kết nối; skill cá nhân có bot dùng, lọc theo người và tên', async () => {
  const bots = await minh.admin.people.bots({})
  expect(bots.find((b) => b.id === mai)).toEqual({ id: mai, name: 'Mai', mascot: 'lam', spaceId: salesBot, spaceName: 'Bán hàng', ownerId: lanId, ownerName: 'Lan', skills: 3, connections: 2 })
  expect((await minh.admin.people.bots({ spaceId: kho })).map((b) => b.id)).toEqual([kien])
  expect((await minh.admin.people.bots({ userId: thaoId })).map((b) => b.name)).toEqual(['Aris']) // bot của space cá nhân
  const skills = await minh.admin.people.skills({})
  expect(skills.map((s) => s.name)).toEqual(['bao-gia-nhanh', 'cua-thao', 'viet-email-khach']) // không có skill công ty
  expect(skills.find((s) => s.name === 'viet-email-khach')).toMatchObject({ ownerId: lanId, ownerName: 'Lan', ownerKind: 'user', source: 'manual', disabled: false, pending: false, bots: [{ id: mai, name: 'Mai', mascot: 'lam' }] })
  expect(JSON.stringify(skills)).not.toContain('# viet-email-khach') // không có thân skill
  expect((await minh.admin.people.skills({ userId: thaoId })).map((s) => s.name)).toEqual(['cua-thao'])
  expect((await minh.admin.people.skills({ q: 'BAO' })).map((s) => s.name)).toEqual(['bao-gia-nhanh'])
  expect(await minh.admin.people.skills({ q: '%' })).toEqual([])
  expect((await other.admin.people.bots({})).some((b) => b.id === mai)).toBe(false)
  expect(await other.admin.people.skills({})).toEqual([])
})

test('chuyển chủ bot Mai từ Lan sang Thảo: gỡ kết nối cá nhân và skill cá nhân của Lan, giữ skill công ty và kết nối chung, ghi nhật ký, báo runtime', async () => {
  const lanThread = await legacyThread(mai)
  const minhThread = await api.deps.systemDb.transaction(async (tx) => {
    await appendMessage(tx, api.deps.env.masterKey, { threadId: lanThread, role: 'user', blocks: [{ type: 'text', text: 'chuyện riêng của Lan' }], authorId: lanId })
    const th = await ensureBotThread(tx, { botId: mai, userId: minhId })
    await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'user', blocks: [{ type: 'text', text: 'Minh hỏi Mai' }], authorId: minhId })
    return th.id
  })
  const prev = await minh.admin.bots.transferPreview({ botId: mai, newOwnerId: thaoId })
  expect(prev).toEqual({ removeConnections: [{ label: 'Gmail', account: 'lan@anphat.vn' }], removeSkills: ['bao-gia-nhanh', 'viet-email-khach'], joinSpace: false, spaceName: 'Bán hàng', keep: { orgSkills: 1, sharedConnections: 1, routines: 0 } })
  const segmentBefore = (await botRow(mai)).segment
  const before = runtimeCalls(api).length
  await minh.admin.bots.transfer({ botId: mai, newOwnerId: thaoId })
  const b = await botRow(mai)
  expect(b.ownerId).toBe(thaoId)
  expect(b.segment).toBe(segmentBefore + 1) // phiên dsh của chủ cũ không chuyển sang chủ mới
  expect((await api.deps.systemDb.select().from(schema.botConnection).where(eq(schema.botConnection.botId, mai))).map((r) => r.connectionId)).toEqual([minhDrive])
  expect((await api.deps.systemDb.select().from(schema.skillBot).where(eq(schema.skillBot.botId, mai))).map((r) => r.skillId)).toEqual([orgSkillId])
  // Thread cũ chưa gắn người (coi là của chủ bot) gắn về Lan: Thảo không đọc được lịch sử của Lan.
  expect(await api.deps.systemDb.select().from(schema.thread).where(and(eq(schema.thread.botId, mai), isNull(schema.thread.userId)))).toEqual([])
  expect(await api.deps.systemDb.select({ u: schema.thread.userId, hidden: schema.thread.ownerHidden }).from(schema.thread).where(eq(schema.thread.botId, mai)))
    .toEqual(expect.arrayContaining([{ u: lanId, hidden: true }, { u: minhId, hidden: false }]))
  // Thảo (chủ mới) không đọc được thread của Lan qua API, kể cả danh sách người; vẫn đọc thread của người khác như trước.
  await expect(thao.threads.history({ botId: mai, userId: lanId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const people = await thao.threads.people({ botId: mai })
  expect(people.canView).toBe(true)
  expect(people.people.map((p) => p.userId)).toEqual([minhId])
  expect(await thao.threads.history({ botId: mai, userId: minhId })).toMatchObject({ readOnly: true, person: { id: minhId } })
  // Lan vẫn đọc thread của mình.
  const mine = await lan.threads.history({ botId: mai })
  expect(mine).toMatchObject({ threadId: lanThread, readOnly: false, person: { id: lanId } })
  expect(JSON.stringify(mine.messages)).toContain('chuyện riêng của Lan')
  // RLS: truy vấn tenant của Thảo không thấy thread và tin của Lan; Lan thấy.
  const asThao = await withTenant(api.deps.appDb, { userId: thaoId, orgId }, async (tx) => ({
    threads: (await tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.botId, mai))).map((r) => r.id),
    lanMsgs: await tx.select({ id: schema.message.id }).from(schema.message).where(eq(schema.message.threadId, lanThread)),
    minhMsgs: await tx.select({ id: schema.message.id }).from(schema.message).where(eq(schema.message.threadId, minhThread)),
  }))
  expect(asThao.threads).not.toContain(lanThread)
  expect(asThao.threads).toContain(minhThread)
  expect(asThao.lanMsgs).toEqual([])
  expect(asThao.minhMsgs).toHaveLength(1)
  expect(await withTenant(api.deps.appDb, { userId: lanId, orgId }, (tx) => tx.select({ id: schema.message.id }).from(schema.message).where(eq(schema.message.threadId, lanThread)))).toHaveLength(1)
  // owner_hidden chỉ hệ thống đặt: tenant không gỡ được.
  await expect(withTenant(api.deps.appDb, { userId: lanId, orgId }, (tx) => tx.update(schema.thread).set({ ownerHidden: false }).where(eq(schema.thread.id, lanThread)))).rejects.toThrow()
  const [a] = await audit('bot.transfer')
  expect(a).toMatchObject({ actorUserId: minhId, targetKind: 'bot', targetId: mai, detail: { from: lanId, to: thaoId, removedConnections: 1, removedSkills: 2, joinedSpace: false } })
  const calls = runtimeCalls(api).slice(before)
  expect(calls.some(([k, x]) => k === 'botUpdated' && x === mai)).toBe(true)
  expect(calls.some(([k, x]) => k === 'cancel' && x?.botId === mai && x.all)).toBe(true)
  expect(calls.some(([k, x]) => k === 'skillsChanged' && x === salesBot)).toBe(true)
  expect(calls.some(([k, x]) => k === 'connectors.changed' && x.botIds?.includes(mai))).toBe(true)
  expect((await minh.admin.people.bots({ userId: thaoId, spaceId: salesBot })).map((x) => x.id)).toEqual([mai])
  expect((await minh.admin.audit({ action: 'bot.transfer', limit: 10 })).items[0]).toMatchObject({ actorName: 'Minh', targetKind: 'bot', targetName: 'Mai' })
})

test('chủ mới chưa ở space của bot: được thêm vào space với vai trò thành viên', async () => {
  expect((await minh.admin.bots.transferPreview({ botId: kien, newOwnerId: thaoId }))).toMatchObject({ joinSpace: true, spaceName: 'Kho hàng', removeConnections: [], removeSkills: [] })
  await minh.admin.bots.transfer({ botId: kien, newOwnerId: thaoId })
  const [m] = await api.deps.systemDb.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, kho), eq(schema.spaceMember.userId, thaoId)))
  expect(m).toMatchObject({ role: 'member', orgId })
  expect((await botRow(kien)).ownerId).toBe(thaoId)
  // Thread riêng của Lan (bot tạo sau khi có thread theo người) vẫn là của Lan.
  expect((await api.deps.systemDb.select({ u: schema.thread.userId }).from(schema.thread).where(eq(schema.thread.botId, kien))).map((r) => r.u)).toEqual([lanId])
  const rows = await audit('bot.transfer')
  expect(rows.find((r) => r.targetId === kien)?.detail).toMatchObject({ joinedSpace: true, removedConnections: 0, removedSkills: 0 })
})

test('chuyển chủ: gỡ xong không còn gán nào thì tắt hai công tắc "Chỉ dùng … được gán"; còn gán thì giữ', async () => {
  const setup = async (name: string, withShared: boolean) => {
    const id = (await lan.bots.create({ spaceId: salesBot, name, mascot: 'aris' })).id
    await api.deps.systemDb.insert(schema.skillBot).values([lanSkills[0]!, ...(withShared ? [orgSkillId] : [])].map((skillId) => ({ skillId, botId: id, orgId, assignedBy: lanId })))
    await api.deps.systemDb.transaction(async (tx) => {
      await setBotConnection(tx, { botId: id, connectorId: gmail, connectionId: lanGmail, setBy: lanId })
      if (withShared) await setBotConnection(tx, { botId: id, connectorId: drive, connectionId: minhDrive, setBy: lanId })
    })
    await api.deps.systemDb.update(schema.bot).set({ skillsOnlyAssigned: true, connectorsOnlyAssigned: true }).where(eq(schema.bot.id, id))
    return id
  }
  const bare = await setup('Vy', false)
  const kept = await setup('Ngân', true)
  await minh.admin.bots.transfer({ botId: bare, newOwnerId: thaoId })
  await minh.admin.bots.transfer({ botId: kept, newOwnerId: thaoId })
  expect(await botRow(bare)).toMatchObject({ ownerId: thaoId, skillsOnlyAssigned: false, connectorsOnlyAssigned: false })
  expect(await botRow(kept)).toMatchObject({ ownerId: thaoId, skillsOnlyAssigned: true, connectorsOnlyAssigned: true })
})

test('chủ mới không thuộc công ty, chủ mới trùng chủ cũ, bot đã xoá, bot công ty khác: BAD_REQUEST/NOT_FOUND, không ghi nhật ký', async () => {
  const n = (await audit('bot.transfer')).length
  await expect(minh.admin.bots.transferPreview({ botId: ha, newOwnerId: otherId })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Chủ mới phải là thành viên công ty.' })
  await expect(minh.admin.bots.transfer({ botId: ha, newOwnerId: otherId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.bots.transfer({ botId: ha, newOwnerId: lanId })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Người này đã là chủ bot.' })
  await expect(other.admin.bots.transfer({ botId: ha, newOwnerId: otherId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.admin.bots.transferPreview({ botId: ha, newOwnerId: otherId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await api.deps.systemDb.update(schema.bot).set({ deletedAt: new Date() }).where(eq(schema.bot.id, ha))
  await expect(minh.admin.bots.transfer({ botId: ha, newOwnerId: tinId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await api.deps.systemDb.update(schema.bot).set({ deletedAt: null }).where(eq(schema.bot.id, ha))
  expect(await audit('bot.transfer')).toHaveLength(n)
  expect((await botRow(ha)).ownerId).toBe(lanId)
})

test('chủ cũ đã có thread riêng với bot và còn thread chưa gắn người: CONFLICT, không đổi gì, không có nhật ký', async () => {
  const n = (await audit('bot.transfer')).length
  await api.deps.systemDb.insert(schema.thread).values({ orgId, spaceId: salesBot, botId: ha, userId: null })
  await api.deps.systemDb.insert(schema.skillBot).values({ skillId: lanSkills[0]!, botId: ha, orgId, assignedBy: lanId })
  const seg = (await botRow(ha)).segment
  const before = runtimeCalls(api).length
  await expect(minh.admin.bots.transfer({ botId: ha, newOwnerId: tinId })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Bot có hai thread của chủ cũ nên không chuyển được. Xoá bot này rồi làm lại.' })
  // Chuyển hỏng: không dừng lượt nào của bot, không báo runtime.
  expect(runtimeCalls(api).slice(before)).toEqual([])
  expect(await botRow(ha)).toMatchObject({ ownerId: lanId, segment: seg })
  expect((await api.deps.systemDb.select().from(schema.skillBot).where(eq(schema.skillBot.botId, ha))).map((r) => r.skillId)).toEqual([lanSkills[0]])
  expect(await api.deps.systemDb.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, salesBot), eq(schema.spaceMember.userId, tinId)))).toEqual([])
  expect(await audit('bot.transfer')).toHaveLength(n)
})

test('chủ mới là quản trị space: Hoạt động không lộ lượt (tiêu đề) ở thread của chủ cũ, kể cả khi tìm chữ; chủ cũ vẫn thấy lượt của mình', async () => {
  const na = (await lan.bots.create({ spaceId: salesBot, name: 'Na', mascot: 'aris' })).id
  const [lanTh] = await api.deps.systemDb.select({ id: schema.thread.id }).from(schema.thread).where(and(eq(schema.thread.botId, na), eq(schema.thread.userId, lanId)))
  const minhTh = await api.deps.systemDb.transaction((tx) => ensureBotThread(tx, { botId: na, userId: minhId }))
  await api.deps.systemDb.insert(schema.run).values([
    { id: 'na-lan', orgId, spaceId: salesBot, threadId: lanTh!.id, botId: na, userId: lanId, status: 'completed' },
    { id: 'na-minh', orgId, spaceId: salesBot, threadId: minhTh.id, botId: na, userId: minhId, status: 'completed' },
  ])
  await api.deps.systemDb.transaction(async (tx) => {
    await setRunTitle(tx, api.deps.env.masterKey, { runId: 'na-lan', title: 'Lương riêng của Lan' })
    await setRunTitle(tx, api.deps.env.masterKey, { runId: 'na-minh', title: 'Minh hỏi tồn kho' })
  })
  await api.deps.systemDb.update(schema.spaceMember).set({ role: 'admin' }).where(and(eq(schema.spaceMember.spaceId, salesBot), eq(schema.spaceMember.userId, thaoId)))
  try {
    await minh.admin.bots.transfer({ botId: na, newOwnerId: thaoId })
    const seen = await thao.activity.list({ botId: na })
    expect(seen.items.map((i) => i.runId)).toEqual(['na-minh'])
    expect(JSON.stringify(seen)).not.toContain('Lương riêng')
    expect((await thao.activity.list({ botId: na, text: 'lương' })).items).toEqual([])
    expect((await lan.activity.list({ botId: na })).items).toEqual([expect.objectContaining({ runId: 'na-lan', title: 'Lương riêng của Lan' })])
    // Quản trị space không phải chủ bot vẫn thấy mọi lượt như trước (chỉ chủ bot bị chặn).
    expect((await minh.activity.list({ botId: na })).items.map((i) => i.runId).sort()).toEqual(['na-lan', 'na-minh'])
  } finally {
    await api.deps.systemDb.update(schema.spaceMember).set({ role: 'member' }).where(and(eq(schema.spaceMember.spaceId, salesBot), eq(schema.spaceMember.userId, thaoId)))
  }
})
