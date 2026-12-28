import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { parseTeamFile, serializeTeamFile } from '@aris/contracts'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, previewTeam, connectionHave, importTeam, exportTeam, teamBotReason, saveSkill, createGroup, createRoutine, runMigrations, schema, withTenant, type Db, type ModelChoice } from '../src/index.ts'

const master = randomBytes(32)
const u1 = { userId: 'u1', orgId: 'o1' }
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const a = createDb(t.ownerUrl), b = createDb(t.appUrl)
  sys = a.db; app = b.db; ends.push(() => a.pool.end(), () => b.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'u1', email: 'u1@x.vn' }, { id: 'u2', name: 'u2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'o1', slug: 'o1' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Bán hàng', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', spaceId: null, label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k', models: ['deepseek-chat', 'deepseek-flash'] })
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const TEAM = `---
format: aris.team
version: 1
name: Đội bán hàng
description: Hai bot lo báo giá và chăm khách.
bots:
  - name: Tín
    description: Soạn báo giá
    models: ["api.deepseek.com/deepseek-chat", "api.openai.com/gpt-5-mini"]
    playbooks: [soan-bao-gia, chot-don]
  - name: Lan
    playbooks: [chot-don]
groups:
  - name: Phòng bán hàng
    members: [Tín, Lan]
playbooks:
  - name: soan-bao-gia
    description: Quy trình soạn báo giá
  - name: chot-don
    description: Chốt đơn
  - name: mo-coi
routines:
  - bot: Tín
    name: Báo cáo thứ Hai
    schedule: { kind: schedule, every: week, weekday: 1, at: "08:00" }
    timezone: Asia/Ho_Chi_Minh
    notify: when_new
  - bot: Lan
    name: Lịch hỏng
    schedule: { kind: schedule, every: day, at: "09:00" }
    timezone: Không/Có
    notify: always
channels:
  - kind: telegram
    name: Khách hàng
    defaultBot: Tín
connections:
  - kind: google_gmail
    why: Tín gửi báo giá
    bots: [Tín]
  - kind: composio_app
    app: notion
    bots: [Lan]
---
# Đội bán hàng

## Bot: Tín
### Chỉ dẫn
Anh là Tín.
### Routine: Báo cáo thứ Hai
Tóm tắt tuần.

## Bot: Lan
### Chỉ dẫn
Anh là Lan.
### Routine: Lịch hỏng
Làm gì đó.

## Playbook: soan-bao-gia
Bước 1.

## Playbook: chot-don
Chốt.

## Playbook: mo-coi
Không ai dùng.
`
const team = () => { const r = parseTeamFile(TEAM); if (!r.ok) throw new Error(r.error); return r.file }
const available: ModelChoice[] = [
  { credentialId: 'c1', modelId: 'deepseek-chat', label: 'DeepSeek · deepseek-chat', host: 'api.deepseek.com' },
  { credentialId: 'c1', modelId: 'deepseek-flash', label: 'DeepSeek · deepseek-flash', host: 'api.deepseek.com' },
]

test('previewTeam: tên, model khớp, playbook, lịch, kênh, kết nối; không ghi gì', async () => {
  await sys.insert(schema.bot).values({ id: 'x1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  const before = await sys.select().from(schema.bot)
  const pv = await withTenant(app, u1, (tx) => previewTeam(tx, { spaceId: 's1', ownerId: 'u1', file: team(), available }))
  expect(pv.name).toBe('Đội bán hàng')
  expect(pv.bots.map((b) => [b.declaredName, b.name])).toEqual([['Tín', 'Tín'], ['Lan', 'Lan (2)']])
  expect(pv.bots[0]!.instructions).toBe('Anh là Tín.')
  expect(pv.bots[0]!.models).toEqual([
    { key: 'api.deepseek.com/deepseek-chat', provider: 'api.deepseek.com', model: 'deepseek-chat', match: { credentialId: 'c1', modelId: 'deepseek-chat' } },
    { key: 'api.openai.com/gpt-5-mini', provider: 'api.openai.com', model: 'gpt-5-mini', match: null },
  ])
  expect(pv.available).toEqual([{ credentialId: 'c1', modelId: 'deepseek-chat', label: 'DeepSeek · deepseek-chat' }, { credentialId: 'c1', modelId: 'deepseek-flash', label: 'DeepSeek · deepseek-flash' }])
  expect(pv.groups).toEqual([{ name: 'Phòng bán hàng', members: ['Tín', 'Lan'] }])
  expect(pv.playbooks.map((p) => [p.name, p.usedBy, p.existingId])).toEqual([
    ['soan-bao-gia', ['Tín'], null], ['chot-don', ['Tín', 'Lan'], null], ['mo-coi', [], null],
  ])
  expect(pv.routines.map((r) => [r.bot, r.name, r.error === null])).toEqual([['Tín', 'Báo cáo thứ Hai', true], ['Lan', 'Lịch hỏng', false]])
  expect(pv.routines[0]!.describe).toContain('08:00')
  expect(pv.channels).toEqual([{ kind: 'telegram', name: 'Khách hàng', defaultBot: 'Tín', note: null, have: false }])
  expect(pv.connections.map((c) => [c.kind, c.app, c.label, c.have])).toEqual([['google_gmail', null, null, false], ['composio_app', 'notion', null, false]])
  expect(await sys.select().from(schema.bot)).toHaveLength(before.length)
})

test('previewTeam: skill cùng tên đã có thì existingId; kênh cùng loại đang nối thì have', async () => {
  await sys.insert(schema.skill).values({ id: 'k1', orgId: 'o1', spaceId: 's2', ownerKind: 'user', ownerUserId: 'u1', name: 'chot-don', description: '', body: 'x', source: 'manual' } as never).catch(() => undefined)
  await sys.insert(schema.channel).values({ id: 'ch1', orgId: 'o1', spaceId: 's2', ownerId: 'u1', kind: 'telegram', name: 'Cũ', autoReplyStrangers: true, credential: 'enc', status: 'connected' } as never).catch(() => undefined)
  const pv = await withTenant(app, u1, (tx) => previewTeam(tx, { spaceId: 's2', ownerId: 'u1', file: team(), available }))
  expect(pv.channels[0]!.have).toBe(true)
  expect(pv.playbooks.find((p) => p.name === 'chot-don')!.existingId).not.toBeNull()
})

test('connectionHave: khớp theo loại, app composio, nhãn nguồn', () => {
  const mine = [
    { kind: 'google_gmail', composioApp: null, label: 'Gmail' },
    { kind: 'composio_app', composioApp: 'Notion', label: 'Notion' },
    { kind: 'mcp', composioApp: null, label: 'Kho Wiki' },
  ]
  expect(connectionHave({ kind: 'google_gmail' }, mine)).toBe(true)
  expect(connectionHave({ kind: 'google_calendar' }, mine)).toBe(false)
  expect(connectionHave({ kind: 'composio_app', app: 'notion' }, mine)).toBe(true)
  expect(connectionHave({ kind: 'composio_app', app: 'slack' }, mine)).toBe(false)
  expect(connectionHave({ kind: 'mcp', label: 'kho wiki' }, mine)).toBe(true)
  expect(connectionHave({ kind: 'mcp', label: 'Khác' }, mine)).toBe(false)
  expect(connectionHave({ kind: 'openapi' }, mine)).toBe(false)
})

const PICK = { instructions: true, models: true, playbooks: true, routines: true }
const run = (over: Partial<Parameters<typeof importTeam>[2]> = {}, spaceId = 's1', file = team()) =>
  withTenant(app, u1, (tx) => importTeam(tx, master, { orgId: 'o1', spaceId, ownerId: 'u1', file, pick: PICK, modelMap: {}, fallbackModel: null, skillMode: {}, skipBots: [], available, ...over }))

test('importTeam: bot, nhóm, playbook một lần, routine tạm dừng; bất biến an toàn', async () => {
  const r = await run({}, 's2')
  expect(r.bots.map((b) => b.name)).toEqual(['Tín', 'Lan'])
  expect(r.groups).toHaveLength(1)
  expect(r.droppedGroups).toEqual([])
  expect(r.skippedRoutines).toEqual([{ bot: 'Lan', name: 'Lịch hỏng' }])
  const bots = await sys.select().from(schema.bot).where(eq(schema.bot.spaceId, 's2'))
  expect(bots).toHaveLength(2)
  for (const b of bots) {
    expect(b.approvalMode).toBe('ask'); expect(b.fleetEnabled).toBe(false); expect(b.createdByBotId).toBeNull(); expect(b.ownerId).toBe('u1'); expect(b.engine).toBe('dsh')
  }
  const tin = bots.find((b) => b.name === 'Tín')!
  expect(tin.instructions).toBe('Anh là Tín.')
  expect(tin.modelProvider).toBe('c1'); expect(tin.modelId).toBe('deepseek-chat')
  // playbook chot-don dùng chung cho hai bot: một skill, hai lượt gán
  const skills = await sys.select().from(schema.skill).where(and(eq(schema.skill.spaceId, 's2'), eq(schema.skill.name, 'chot-don')))
  expect(skills).toHaveLength(1)
  const links = await sys.select().from(schema.skillBot)
  expect(links.filter((l) => l.skillId === skills[0]!.id)).toHaveLength(2)
  expect(await sys.select().from(schema.skill).where(eq(schema.skill.name, 'mo-coi'))).toHaveLength(0)
  // routine tạm dừng
  const routines = await sys.select().from(schema.routine).where(eq(schema.routine.spaceId, 's2'))
  expect(routines).toHaveLength(1)
  expect(routines[0]!.enabled).toBe(false)
  // không đụng kênh, kết nối, memory
  expect(await sys.select().from(schema.botConnection)).toHaveLength(0)
  expect((await sys.select().from(schema.channel)).filter((c) => c.spaceId === 's2' && c.name === 'Khách hàng')).toHaveLength(0)
  expect(await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.spaceId, 's2'))).toHaveLength(0)
  // nhóm: bot đầu là bot chính
  const g = (await sys.select().from(schema.botGroup).where(eq(schema.botGroup.spaceId, 's2')))[0]!
  expect(g.name).toBe('Phòng bán hàng'); expect(g.mainBotId).toBe(tin.id)
})

test('importTeam: tên trùng thành (2); pick tắt chỉ dẫn, model, playbook, routine', async () => {
  await sys.insert(schema.bot).values({ id: 'dup1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  const r = await run({ pick: { instructions: false, models: false, playbooks: false, routines: false } }, 's1')
  expect(r.bots.map((b) => b.name)).toEqual(['Tín', 'Lan (2)'])
  const tin = (await sys.select().from(schema.bot).where(eq(schema.bot.id, r.bots[0]!.botId)))[0]!
  expect(tin.instructions).toBe(''); expect(tin.modelProvider).toBeNull()
  expect(await sys.select().from(schema.routine).where(eq(schema.routine.botId, tin.id))).toHaveLength(0)
  expect(await sys.select().from(schema.skillBot).where(eq(schema.skillBot.botId, tin.id))).toHaveLength(0)
})

test('importTeam: bỏ bot làm nhóm còn dưới 2 bot bị bỏ; bỏ bot đầu thì bot kế là bot chính', async () => {
  const text = TEAM.replace('members: [Tín, Lan]', 'members: [Tín, Lan, Bảo]').replace('  - name: Lan\n    playbooks', '  - name: Bảo\n  - name: Lan\n    playbooks').replace('## Bot: Lan', '## Bot: Bảo\n\n## Bot: Lan')
  const file = (() => { const r = parseTeamFile(text); if (!r.ok) throw new Error(r.error); return r.file })()
  const a = await run({ skipBots: ['tín'] }, 's2', file)
  // Tên có thể thành "Lan (2)" vì các test trước đã tạo bot ở space này: so theo tên đã khai.
  expect(a.bots.map((b) => b.name.replace(/ \(\d+\)$/, ''))).toEqual(expect.arrayContaining(['Lan', 'Bảo']))
  expect(a.groups).toHaveLength(1)
  const b = await run({ skipBots: ['Tín', 'Bảo'] }, 's1', file)
  expect(b.groups).toEqual([]); expect(b.droppedGroups).toEqual(['Phòng bán hàng'])
})

test('importTeam: model chung cho bot chưa khớp; modelMap thắng; model ngoài available bị từ chối', async () => {
  const r = await run({ fallbackModel: { credentialId: 'c1', modelId: 'deepseek-flash' } }, 's2')
  const tin = (await sys.select().from(schema.bot).where(eq(schema.bot.id, r.bots[0]!.botId)))[0]!
  // deepseek-chat khớp nên là model chính; gpt-5-mini chưa khớp nên dùng model chung (deepseek-flash) ở chuỗi phụ
  expect(tin.modelId).toBe('deepseek-chat')
  const chain = await sys.select().from(schema.botModel).where(eq(schema.botModel.botId, tin.id))
  expect(chain.map((c) => c.modelId)).toContain('deepseek-flash')
  await expect(run({ modelMap: { 'api.openai.com/gpt-5-mini': { credentialId: 'c1', modelId: 'khong-co' } } }, 's2')).rejects.toThrow('Model này không dùng được ở space')
})

test('importTeam: một giao dịch, hỏng ở giữa thì không còn bot nào', async () => {
  const before = (await sys.select().from(schema.bot).where(eq(schema.bot.spaceId, 's2'))).length
  await expect(run({ modelMap: { 'api.openai.com/gpt-5-mini': { credentialId: 'c1', modelId: 'khong-co' } } }, 's2')).rejects.toThrow()
  expect((await sys.select().from(schema.bot).where(eq(schema.bot.spaceId, 's2'))).length).toBe(before)
})

test('importTeam: người ngoài space không nhập được (RLS)', async () => {
  await expect(withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => importTeam(tx, master, { orgId: 'o1', spaceId: 's2', ownerId: 'u2', file: team(), pick: PICK, modelMap: {}, fallbackModel: null, skillMode: {}, skipBots: [], available }))).rejects.toThrow()
})

test('importTeam: bot đầu đã tạo xong mà bot thứ hai lỗi thì hoàn tác cả bot đầu, playbook và nhóm', async () => {
  const text = TEAM.replace('  - name: Lan\n    playbooks', '  - name: Lan\n    models: ["api.x.com/ghost"]\n    playbooks')
  const r = parseTeamFile(text)
  if (!r.ok) throw new Error(r.error)
  const botsBefore = (await sys.select().from(schema.bot)).length
  const skillsBefore = (await sys.select().from(schema.skill)).length
  const groupsBefore = (await sys.select().from(schema.botGroup)).length
  await expect(run({ modelMap: { 'api.x.com/ghost': { credentialId: 'c1', modelId: 'khong-co' } } }, 's2', r.file)).rejects.toThrow('Model này không dùng được ở space')
  expect((await sys.select().from(schema.bot)).length).toBe(botsBefore)
  expect((await sys.select().from(schema.skill)).length).toBe(skillsBefore)
  expect((await sys.select().from(schema.botGroup)).length).toBe(groupsBefore)
})

async function seedTeam() {
  await sys.insert(schema.bot).values([
    { id: 'e1', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Mai', instructions: 'Anh là Mai.\n## Bot: Giả\nHết.', modelProvider: 'c1', modelId: 'deepseek-chat' },
    { id: 'e2', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Nam' },
    { id: 'e3', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Oanh' },
  ])
  for (const id of ['e1', 'e2', 'e3']) await sys.insert(schema.thread).values({ orgId: 'o1', spaceId: 's2', botId: id })
  const sk = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's2', ownerUserId: 'u1', name: 'ban-le', description: 'Bán lẻ', body: '# Bán lẻ', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: sk.id, botId: 'e1', orgId: 'o1' })
  await sys.transaction((tx) => createRoutine(tx, master, { spaceId: 's2', botId: 'e1', name: 'Tin sáng', instruction: 'Tóm tắt', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, notify: 'always', model: null, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1' }))
  await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's2', name: 'Nhóm A', createdBy: 'u1', botIds: ['e1', 'e2'] }))
  await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's2', name: 'Nhóm B', createdBy: 'u1', botIds: ['e2', 'e3'] }))
  await sys.insert(schema.channel).values({ id: 'ch9', orgId: 'o1', spaceId: 's2', ownerId: 'u1', kind: 'zalo_bot', name: 'Zalo shop', defaultBotId: 'e1', autoReplyStrangers: false, credential: 'KHOA-BI-MAT-ZALO', externalRef: 'ref-bi-mat', externalLabel: '0912 *** 456' } as never)
  // Kênh email có bot mặc định được xuất: phải bị lọc khỏi tệp (kind email không nằm trong CHANNEL_KINDS).
  await sys.insert(schema.channel).values({ id: 'ch10', orgId: 'o1', spaceId: 's2', ownerId: 'u1', kind: 'email', name: 'Hỗ trợ mail', defaultBotId: 'e1', autoReplyStrangers: true, credential: 'KHOA-BI-MAT-MAIL', externalRef: 'hotro@anphat.vn' } as never)
  await sys.insert(schema.connector).values({ id: 'cn1', orgId: 'o1', kind: 'mcp', label: 'Kho Wiki', url: 'https://noi-bo.example/mcp', createdBy: 'user:u1' } as never)
  await sys.insert(schema.connection).values({ id: 'cx1', orgId: 'o1', connectorId: 'cn1', userId: 'u1', accessToken: 'TOKEN-BI-MAT' } as never)
  await sys.insert(schema.botConnection).values({ botId: 'e1', connectorId: 'cn1', connectionId: 'cx1', setBy: 'u1' })
}

test('exportTeam: bot, playbook, routine, nhóm đủ thành viên, kênh, kết nối; nhóm dưới 2 bot bị bỏ và đếm', async () => {
  await seedTeam()
  const r = await withTenant(app, u1, (tx) => exportTeam(tx, master, { spaceId: 's2', userId: 'u1', botIds: ['e1', 'e2'], name: 'Đội Mai', description: 'Thử xuất' }))
  expect(r.data.bots.map((b) => b.name)).toEqual(['Mai', 'Nam'])
  expect(r.data.bots[0]!.models).toEqual(['api.deepseek.com/deepseek-chat'])
  expect(r.data.bots[0]!.playbooks).toEqual(['ban-le'])
  expect(r.data.playbooks).toEqual([{ name: 'ban-le', description: 'Bán lẻ', content: '# Bán lẻ' }])
  expect(r.data.routines.map((x) => [x.bot, x.name])).toEqual([['Mai', 'Tin sáng']])
  expect(r.data.groups).toEqual([{ name: 'Nhóm A', members: ['Mai', 'Nam'] }])
  expect(r.droppedGroups).toBe(1) // Nhóm B chỉ còn Nam
  expect(r.data.channels).toEqual([{ kind: 'zalo_bot', name: 'Zalo shop', defaultBot: 'Mai' }])
  expect(r.data.connections).toEqual([{ kind: 'mcp', label: 'Kho Wiki', bots: ['Mai'] }])
  const text = serializeTeamFile(r.data)
  for (const s of ['KHOA-BI-MAT-MAIL', 'hotro@anphat.vn', 'KHOA-BI-MAT-ZALO', 'ref-bi-mat', '0912', 'TOKEN-BI-MAT', 'noi-bo.example', 'cn1', 'cx1', 'ch9', 'e1', 'u1', 'o1', 's2']) expect(text).not.toContain(s)
})

test('exportTeam rồi nhập vào space khác ra đội tương đương', async () => {
  const out = await withTenant(app, u1, (tx) => exportTeam(tx, master, { spaceId: 's2', userId: 'u1', botIds: ['e1', 'e2', 'e3'], name: 'Đội Mai', description: '' }))
  const parsed = parseTeamFile(serializeTeamFile(out.data))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  await sys.insert(schema.space).values({ id: 's3', orgId: 'o1', name: 'Trống', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's3', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's3', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's3') })
  const r = await run({}, 's3', parsed.file)
  expect(r.bots.map((b) => b.name)).toEqual(['Mai', 'Nam', 'Oanh'])
  expect(r.groups.map((g) => g.name).sort()).toEqual(['Nhóm A', 'Nhóm B'])
  const mai = (await sys.select().from(schema.bot).where(eq(schema.bot.id, r.bots[0]!.botId)))[0]!
  expect(mai.instructions).toBe('Anh là Mai.\n## Bot: Giả\nHết.')  // dòng giả tiêu đề đi qua file nguyên vẹn
})

test('teamBotReason: không phải chủ hay quản trị, bot chạy bằng CLI', () => {
  expect(teamBotReason({ ownerId: 'u1', engine: 'dsh' }, { userId: 'u1', admin: false })).toBeNull()
  expect(teamBotReason({ ownerId: 'u2', engine: 'dsh' }, { userId: 'u1', admin: true })).toBeNull()
  expect(teamBotReason({ ownerId: 'u2', engine: 'dsh' }, { userId: 'u1', admin: false })).toBe('Anh không phải chủ bot hay quản trị space')
  expect(teamBotReason({ ownerId: 'u1', engine: 'agent' }, { userId: 'u1', admin: true })).toBe('Chạy bằng CLI trên máy, chưa đóng gói được')
})

test('file mẫu docs/doi-mau nhập được vào space trống: 3 bot, 1 nhóm, 2 skill, 1 lịch tạm dừng', async () => {
  const text = readFileSync(new URL('../../../docs/doi-mau/ban-hang.aris-team.md', import.meta.url), 'utf8')
  const parsed = parseTeamFile(text)
  if (!parsed.ok) throw new Error(parsed.error)
  await sys.insert(schema.space).values({ id: 's4', orgId: 'o1', name: 'Mẫu', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's4', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's4', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's4') })
  const r = await run({ available: [] }, 's4', parsed.file)
  expect(r.bots.map((b) => b.name)).toEqual(['Tín', 'Lan', 'Bảo'])
  expect(r.groups).toHaveLength(1)
  expect(r.skippedRoutines).toEqual([])
  expect(await sys.select().from(schema.skill).where(eq(schema.skill.spaceId, 's4'))).toHaveLength(2)
  const routines = await sys.select().from(schema.routine).where(eq(schema.routine.spaceId, 's4'))
  expect(routines).toHaveLength(1)
  expect(routines[0]!.enabled).toBe(false)
})
