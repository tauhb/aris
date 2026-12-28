import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { parseBotFile } from '@aris/contracts'
import { saveSkill, schema, seal, writeMemory } from '@aris/db'
import { createRoutine, providerOf } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string, botId: string, skillId: string, webhookKey: string, routineId: string
const API_KEY = 'sk-test-KHOA-API-0912'
const SECRET = 'mat-khau-kho-0912'

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Tín', mascot: 'lam' })).id
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  await sys.insert(schema.modelCredential).values({ id: 'cred-xk', orgId, ownerId: aId, label: 'DeepSeek công ty', baseUrl: 'https://api.deepseek.com/v1', apiKey: seal(master, API_KEY, 'model_credential:cred-xk'), models: ['deepseek-chat'] })
  await sys.update(schema.bot).set({ modelProvider: 'cred-xk', modelId: 'deepseek-chat', instructions: 'Theo dõi công nợ.' }).where(eq(schema.bot.id, botId))
  await a.secrets.create({ spaceId, name: 'kho/mat-khau', kind: 'text', value: SECRET, botId })
  skillId = (await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: aId, name: 'doi-soat', description: 'Đối soát', body: '# Đối soát', source: 'manual' }))).id
  await sys.insert(schema.skillBot).values({ skillId, botId, orgId })
  routineId = (await a.routines.create({ botId, name: 'Tin sáng', instruction: 'Tóm tắt', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, notify: 'always', model: 'cred-xk/deepseek-chat', timezone: 'Asia/Ho_Chi_Minh' })).routine.id
  webhookKey = (await a.routines.create({ botId, name: 'Hook', instruction: 'Nhận', trigger: { kind: 'webhook' }, notify: 'always', model: null, timezone: 'Asia/Ho_Chi_Minh' })).key!
  await sys.transaction((tx) => writeMemory(tx, master, { spaceId, scope: 'bot', botId, userId: aId, by: `user:${aId}`, change: () => [{ id: 'kh01', text: 'Khách An Phát nợ 128 triệu.' }] }))
})
afterAll(async () => { await api?.close() })

const keysOf = (v: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(v)) for (const x of v) keysOf(x, out)
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out) }
  return out
}
const ALLOWED = ['format', 'version', 'exportedAt', 'bot', 'name', 'mascot', 'description', 'instructions', 'thinking', 'approvalMode', 'disabledTools', 'models', 'provider', 'model', 'skills', 'content', 'routines', 'schedule', 'kind', 'every', 'at', 'instruction', 'timezone', 'notify', 'memory', 'text']

test('export đúng định dạng, đọc lại được, tên tệp không dấu', async () => {
  const out = await a.bots.export({ id: botId, withMemory: false })
  expect(out.fileName).toBe('tin.aris.json')
  const r = parseBotFile(out.content)
  expect(r.ok).toBe(true)
  if (!r.ok) return
  expect(r.file.models).toEqual([{ provider: 'api.deepseek.com', model: 'deepseek-chat' }])
  expect(r.file.skills).toEqual([{ name: 'doi-soat', description: 'Đối soát', content: '# Đối soát' }])
  expect(r.file.routines.map((x) => x.name)).toEqual(['Tin sáng']) // webhook không vào tệp
  expect(r.file.memory).toBeUndefined()
  const withMem = parseBotFile((await a.bots.export({ id: botId, withMemory: true })).content)
  expect(withMem.ok && withMem.file.memory).toEqual([{ text: 'Khách An Phát nợ 128 triệu.' }])
})

test('tệp export không có bí mật, khoá API hay id nội bộ', async () => {
  const text = (await a.bots.export({ id: botId, withMemory: true })).content
  for (const s of [API_KEY, SECRET, webhookKey, orgId, spaceId, aId, botId, 'cred-xk', skillId, routineId]) expect(text).not.toContain(s)
  for (const k of keysOf(JSON.parse(text))) expect(ALLOWED).toContain(k)
})

test('thành viên space khác không export được', async () => {
  const b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  await expect(b.bots.export({ id: botId, withMemory: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('providerOf chỉ lấy host:cổng, bỏ thông tin đăng nhập và query; URL hỏng thì rỗng', () => {
  expect(providerOf('https://k@h:8443/v1?api_key=x')).toBe('h:8443')
  expect(providerOf('không phải url')).toBe('')
})

test('nhà cung cấp có base URL hỏng: model đó không vào tệp', async () => {
  const id = (await a.bots.create({ spaceId, name: 'Hỏng', mascot: 'lam' })).id
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  await sys.insert(schema.modelCredential).values({ id: 'cred-hong', orgId, ownerId: aId, label: 'Hỏng', baseUrl: 'không phải url', apiKey: seal(master, 'sk-hong', 'model_credential:cred-hong'), models: ['m1'] })
  await sys.update(schema.bot).set({ modelProvider: 'cred-hong', modelId: 'm1' }).where(eq(schema.bot.id, id))
  const r = parseBotFile((await a.bots.export({ id, withMemory: false })).content)
  expect(r.ok && r.file.models).toEqual([])
})

test('thành viên cùng space không phải chủ bot hay quản trị: FORBIDDEN', async () => {
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  const d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await d.me.get()).user.id, orgId, role: 'member' })
  await expect(d.bots.export({ id: botId, withMemory: false })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('lịch một lần: chỉ lịch còn chờ chạy vào tệp; bỏ lời nhắc, lịch đã chạy, đã qua giờ, lịch lưu trữ', async () => {
  const id = (await a.bots.create({ spaceId, name: 'Nhắc', mascot: 'lam' })).id
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const at = new Date(Date.now() + 2 * 86_400_000).toISOString()
  const add = (name: string, trigger: unknown) => sys.transaction((tx) => createRoutine(tx, master, { spaceId, botId: id, name, instruction: 'Làm', trigger, createdBy: `user:${aId}`, timezone: 'Asia/Ho_Chi_Minh' }))
  await add('Sắp tới', { kind: 'once', at })
  await add('Nhắc riêng', { kind: 'once', at, remind: true })
  const ran = await add('Đã chạy', { kind: 'once', at })
  await sys.update(schema.routine).set({ lastRunAt: new Date(), enabled: false }).where(eq(schema.routine.id, ran.id))
  const past = await add('Qua giờ', { kind: 'once', at })
  await sys.update(schema.routine).set({ trigger: { kind: 'once', at: '2020-01-01T00:00:00.000Z' } }).where(eq(schema.routine.id, past.id))
  const old = await add('Lưu trữ', { kind: 'schedule', every: 'day', at: '07:00' })
  await sys.update(schema.routine).set({ archivedAt: new Date() }).where(eq(schema.routine.id, old.id))
  const r = parseBotFile((await a.bots.export({ id, withMemory: false })).content)
  expect(r.ok).toBe(true)
  if (!r.ok) return
  expect(r.file.routines.map((x) => [x.name, x.schedule])).toEqual([['Sắp tới', { kind: 'once', at }]])
})

test('export chỉ có skill của người export; skill của người khác bỏ ra và đếm để báo', async () => {
  const id = (await a.bots.create({ spaceId, name: 'Chung Skill', mascot: 'lam' })).id
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  await a.members.invite({ email: 'e@anphat.vn', role: 'member' })
  const e = rpcClient(api, await api.signUp('e@anphat.vn', 'Én'))
  const eId = (await e.me.get()).user.id
  await sys.insert(schema.spaceMember).values({ spaceId, userId: eId, orgId, role: 'member' })
  const mine = await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: aId, name: 'cua-toi', description: '', body: '# Của tôi', source: 'manual' }))
  const theirs = await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: eId, name: 'cua-en', description: '', body: '# BÍ-QUYẾT-CỦA-ÉN', source: 'manual' }))
  await sys.insert(schema.skillBot).values([{ skillId: mine.id, botId: id, orgId }, { skillId: theirs.id, botId: id, orgId }])
  const out = await a.bots.export({ id, withMemory: false })
  expect(out.otherSkills).toBe(1)
  const r = parseBotFile(out.content)
  expect(r.ok && r.file.skills.map((x) => x.name)).toEqual(['cua-toi'])
  expect(out.content).not.toContain('BÍ-QUYẾT-CỦA-ÉN')
  expect((await a.bots.export({ id: botId, withMemory: false })).otherSkills).toBe(0)
})

test('bot vượt giới hạn tệp (quá 50 skill): BAD_REQUEST nói rõ giới hạn', async () => {
  const id = (await a.bots.create({ spaceId, name: 'Nhiều', mascot: 'lam' })).id
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  for (let i = 0; i < 51; i++) {
    const s = await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: aId, name: `nhieu-${i}`, description: '', body: 'x', source: 'manual' }))
    await sys.insert(schema.skillBot).values({ skillId: s.id, botId: id, orgId })
  }
  await expect(a.bots.export({ id, withMemory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Bot có 51 skill, tệp bot chứa tối đa 50 skill. Bớt skill rồi export lại.' })
})

test('bot quá 1 MB khi export thì báo lỗi, không đưa ra tệp import không đọc được', async () => {
  const big = (await a.bots.create({ spaceId, name: 'Lớn', mascot: 'lam' })).id
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  for (let i = 0; i < 18; i++) {
    const id = (await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: aId, name: `lon-${i}`, description: '', body: 'ệ'.repeat(20_000), source: 'manual' }))).id
    await sys.insert(schema.skillBot).values({ skillId: id, botId: big, orgId })
  }
  await expect(a.bots.export({ id: big, withMemory: false })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Bot này quá 1 MB khi export. Bớt skill hoặc ghi chú rồi thử lại.' })
})

const fileOf = async (withMemory = true) => (await a.bots.export({ id: botId, withMemory })).content

test('xem trước: khớp model cùng host, skill trùng tên, lịch, số ghi chú, tên trùng thêm số', async () => {
  const p = await a.bots.importPreview({ spaceId, file: await fileOf() })
  expect(p.name).toBe('Tín (2)')
  expect(p.models).toEqual([{ key: 'api.deepseek.com/deepseek-chat', provider: 'api.deepseek.com', model: 'deepseek-chat', match: { credentialId: 'cred-xk', modelId: 'deepseek-chat' } }])
  expect(p.skills).toEqual([{ name: 'doi-soat', description: 'Đối soát', existingId: skillId, newName: 'doi-soat-imported' }])
  expect(p.routines).toEqual([{ name: 'Tin sáng', describe: expect.any(String), error: null, warning: null }])
  expect(p.memory).toEqual({ count: 1, skipped: 0 })
})

test('nhập: bot mới chế độ Hỏi, dùng skill có sẵn, lịch tạm dừng, ghi chú khi chọn', async () => {
  const r = await a.bots.import({ spaceId, file: await fileOf(), pick: { instructions: true, models: true, skills: true, routines: true, memory: false }, modelMap: {}, skillMode: {} })
  const b = (await a.bots.list({ spaceId })).find((x) => x.id === r.botId)!
  expect(b).toMatchObject({ name: 'Tín (2)', instructions: 'Theo dõi công nợ.', approvalMode: 'ask', modelProvider: 'cred-xk', modelId: 'deepseek-chat' })
  expect(await api.deps.systemDb.select().from(schema.skillBot).where(eq(schema.skillBot.botId, r.botId))).toEqual([expect.objectContaining({ skillId })])
  const rs = await api.deps.systemDb.select().from(schema.routine).where(eq(schema.routine.botId, r.botId))
  expect(rs.map((x) => [x.name, x.enabled, x.model])).toEqual([['Tin sáng', false, null]])
  expect((await a.memory.get({ scope: 'bot', botId: r.botId })).items).toEqual([])
  expect(r.skippedRoutines).toEqual([])
  expect(r.skippedMemory).toBe(0)
})

test('nhập: tệp ghi chế độ tự duyệt vẫn thành chế độ Hỏi', async () => {
  const f = JSON.parse(await fileOf(false))
  f.bot.approvalMode = 'auto'
  const r = await a.bots.import({ spaceId, file: JSON.stringify(f), pick: { instructions: false, models: false, skills: false, routines: false, memory: false } })
  const [row] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, r.botId))
  expect(row).toMatchObject({ approvalMode: 'ask', ownerId: aId, fleetEnabled: false, createdByBotId: null, modelProvider: null })
})

test('nhập: skill tạo bản mới tên -imported, model không dùng thì bot chưa có model, bỏ chỉ dẫn', async () => {
  const r = await a.bots.import({ spaceId, file: await fileOf(), pick: { instructions: false, models: true, skills: true, routines: false, memory: true },
    modelMap: { 'api.deepseek.com/deepseek-chat': null }, skillMode: { 'doi-soat': 'new' } })
  const b = (await a.bots.list({ spaceId })).find((x) => x.id === r.botId)!
  expect(b).toMatchObject({ instructions: '', modelProvider: null, modelId: null })
  const names = await api.deps.systemDb.select({ name: schema.skill.name }).from(schema.skillBot).innerJoin(schema.skill, eq(schema.skill.id, schema.skillBot.skillId)).where(eq(schema.skillBot.botId, r.botId))
  expect(names).toEqual([{ name: 'doi-soat-imported' }])
  expect((await a.memory.get({ scope: 'bot', botId: r.botId })).items.map((i) => i.text)).toEqual(['Khách An Phát nợ 128 triệu.'])
})

test('tệp xấu: câu tiếng Việt, không tạo gì', async () => {
  const before = (await a.bots.list({ spaceId })).length
  await expect(a.bots.importPreview({ spaceId, file: '{' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Tệp không phải JSON hợp lệ.' })
  await expect(a.bots.import({ spaceId, file: JSON.stringify({ format: 'aris.bot', version: 9 }), pick: { instructions: true, models: true, skills: true, routines: true, memory: true } }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Tệp bot bản 9 chưa đọc được, aris đọc bản 1.' })
  await expect(a.bots.importPreview({ spaceId, file: 'x'.repeat(1_100_000) })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Tệp quá 1 MB.' })
  await expect(a.bots.import({ spaceId, file: await fileOf(), pick: { instructions: true, models: true, skills: false, routines: false, memory: false }, modelMap: { 'api.deepseek.com/deepseek-chat': { credentialId: 'khong-co', modelId: 'x' } } }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Model này không dùng được ở space.' })
  expect((await a.bots.list({ spaceId })).length).toBe(before)
})

test('lịch một lần đã qua giờ: xem trước có lỗi, nhập thì bỏ', async () => {
  const f = JSON.parse(await fileOf(false))
  f.routines.push({ name: 'Nhắc cũ', schedule: { kind: 'once', at: '2020-01-01T00:00:00.000Z' }, instruction: 'Nhắc', timezone: 'Asia/Ho_Chi_Minh', notify: 'always' })
  const text = JSON.stringify(f)
  expect((await a.bots.importPreview({ spaceId, file: text })).routines.find((r) => r.name === 'Nhắc cũ')?.error).toBeTruthy()
  const r = await a.bots.import({ spaceId, file: text, pick: { instructions: true, models: false, skills: false, routines: true, memory: false } })
  expect(r.skippedRoutines).toEqual(['Nhắc cũ'])
})

test('người không ở space đích không nhập được', async () => {
  const c = rpcClient(api, await api.signUp('c@khac.vn', 'Ngoài'))
  const file = await fileOf(false)
  await expect(c.bots.importPreview({ spaceId, file })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(c.bots.import({ spaceId, file, pick: { instructions: true, models: true, skills: true, routines: true, memory: true } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

const pickNone = { instructions: false, models: false, skills: false, routines: false, memory: false }

test('tên "everyone" (mọi kiểu viết) thành "everyone (2)" ở xem trước và khi nhập', async () => {
  const f = JSON.parse(await fileOf(false))
  f.bot.name = '  EveryOne '
  const text = JSON.stringify(f)
  expect((await a.bots.importPreview({ spaceId, file: text })).name).toBe('EveryOne (2)')
  const r = await a.bots.import({ spaceId, file: text, pick: pickNone })
  const [row] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, r.botId))
  expect(row?.name).toBe('EveryOne (2)')
})

test('skillMode không đọc nhầm thuộc tính Object.prototype: skill tên "constructor" có sẵn thì dùng lại', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const existing = (await sys.transaction((tx) => saveSkill(tx, master, { spaceId, ownerUserId: aId, name: 'constructor', description: '', body: '# x', source: 'manual' }))).id
  const f = JSON.parse(await fileOf(false))
  f.skills = [{ name: 'constructor', description: '', content: '# y' }]
  const r = await a.bots.import({ spaceId, file: JSON.stringify(f), pick: { ...pickNone, skills: true } })
  expect(await sys.select({ skillId: schema.skillBot.skillId }).from(schema.skillBot).where(eq(schema.skillBot.botId, r.botId))).toEqual([{ skillId: existing }])
})

test('ghi chú không hợp lệ: xem trước đếm số bị bỏ, nhập bỏ các mục đó và báo số', async () => {
  const f = JSON.parse(await fileOf(false))
  const big = 'ệ'.repeat(500) // 1500 byte mỗi mục: 16 KiB chứa được 10 mục
  f.memory = [{ text: 'Mục tốt.' }, { text: '   ' }, { text: 'hai\ndòng' }, { text: 'có <!-- comment' }, ...Array.from({ length: 12 }, () => ({ text: big }))]
  const text = JSON.stringify(f)
  expect((await a.bots.importPreview({ spaceId, file: text })).memory).toEqual({ count: 11, skipped: 5 })
  const r = await a.bots.import({ spaceId, file: text, pick: { ...pickNone, memory: true } })
  expect(r.skippedMemory).toBe(5)
  const items = (await a.memory.get({ scope: 'bot', botId: r.botId })).items
  expect(items).toHaveLength(11)
  expect(items[0]?.text).toBe('Mục tốt.')
})

test('lịch theo dõi chạy lệnh hoặc đọc tệp: xem trước có cảnh báo; theo dõi URL và lịch giờ thì không', async () => {
  const f = JSON.parse(await fileOf(false))
  const w = (source: string) => ({ name: `Theo dõi ${source}`, schedule: { kind: 'watch', source, target: source === 'url' ? 'https://vi.wikipedia.org' : 'ls', intervalMin: 30 }, instruction: 'Báo khi đổi', timezone: 'Asia/Ho_Chi_Minh', notify: 'when_new' })
  f.routines.push(w('command'), w('file'), w('url'))
  const p = await a.bots.importPreview({ spaceId, file: JSON.stringify(f) })
  const warn = 'Lịch theo dõi chạy lệnh hoặc đọc tệp trên máy khi bật. Kiểm lại trước khi bật.'
  expect(p.routines.map((r) => [r.name, r.warning])).toEqual([['Tin sáng', null], ['Theo dõi command', warn], ['Theo dõi file', warn], ['Theo dõi url', null]])
})

test('modelMap trỏ tới nhà cung cấp thật của tổ chức khác: BAD_REQUEST, không tạo gì', async () => {
  const o = rpcClient(api, await api.signUp('o@khac.vn', 'Tổ chức khác'))
  const other = await o.me.get()
  await api.deps.systemDb.insert(schema.modelCredential).values({ id: 'cred-khac', orgId: other.org.id, ownerId: other.user.id, label: 'Khác', baseUrl: 'https://api.deepseek.com/v1', apiKey: seal(api.deps.env.masterKey, 'sk-khac', 'model_credential:cred-khac'), models: ['deepseek-chat'] })
  const before = (await api.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot)).length
  await expect(a.bots.import({ spaceId, file: await fileOf(), pick: { instructions: true, models: true, skills: true, routines: true, memory: true }, modelMap: { 'api.deepseek.com/deepseek-chat': { credentialId: 'cred-khac', modelId: 'deepseek-chat' } } }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Model này không dùng được ở space.' })
  expect((await api.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot)).length).toBe(before)
})

test('lịch có chỉ dẫn quá 16 KiB: xem trước báo lỗi, nhập thì bỏ', async () => {
  const f = JSON.parse(await fileOf(false))
  f.routines.push({ name: 'Dài', schedule: { kind: 'schedule', every: 'day', at: '08:00' }, instruction: 'x'.repeat(16 * 1024 + 1), timezone: 'Asia/Ho_Chi_Minh', notify: 'always' })
  const text = JSON.stringify(f)
  expect((await a.bots.importPreview({ spaceId, file: text })).routines.find((r) => r.name === 'Dài')?.error).toBeTruthy()
  const r = await a.bots.import({ spaceId, file: text, pick: { ...pickNone, routines: true } })
  expect(r.skippedRoutines).toEqual(['Dài'])
})
