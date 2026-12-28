// save_skill đi hết đường thật: model gọi tool → bridge → runtime ghi skill → thẻ skill_saved trong thread, model nhận một câu ngắn;
// lượt sau danh mục skill có skill mới. Lượt đã nhiễm thì hỏi duyệt; bot con không có tool.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, ensureBotVersion, listBotVersions, listMessages, newWrappedSpaceKey, readSkill, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'
import { SKILL_DENIED } from '../src/skill-save.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []
let runSeq = 0

const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const childAsked = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.startsWith(text)
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
const runOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]
type RunMeta = { userId?: string | null; startedBy?: string; trigger?: string }
async function send(text: string, tainted = false, meta: RunMeta = { userId: 'u1' }) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', ...meta, ...(tainted ? { tainted: true, taintSource: 'web' } : {}) })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
  return id
}
async function turn(text: string, tainted = false, meta?: RunMeta) {
  const id = await send(text, tainted, meta)
  await until(async () => (await runOf(id))?.status === 'completed')
  return id
}
const toolResultAfter = (text: string) => {
  const r = mock.requests.filter((q) => q.messages.some((m) => m.role === 'user' && textOf(m).includes(text)) && q.lastRole === 'tool').at(-1)
  return r ? textOf(r.messages.filter((m) => m.role === 'tool').at(-1)!) : undefined
}
const savedCards = (from: number) => cards.slice(from).filter((c) => c.kind === 'skill_saved')
const live = async (name: string) => db.select().from(schema.skill).where(and(eq(schema.skill.name, name), isNull(schema.skill.archivedAt)))
const saveTool = (args: Record<string, unknown>) => ({ toolCall: { name: 'save_skill', args } })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  // u2 là quản trị space: bấm được thẻ duyệt thường của bot, nhưng không phải chủ bot.
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'admin' }])
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  // Chế độ Hỏi: lượt sạch không hỏi save_skill (ghi nội bộ), lượt nhiễm thì hỏi.
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'ask' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-skill-save-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { cards.push(card); return post(b, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('lượt sạch: skill có trong DB, thẻ skill_saved trong thread, không thẻ duyệt; lượt sau danh mục có skill mới', async () => {
  const from = cards.length
  mock.script({ when: said('lưu cách đối soát'), reply: saveTool({ name: 'doi-soat-kho', description: 'MO-TA-DOI-SOAT', body: '# Bước\n1. Mở sổ kho' }) })
  await turn('lưu cách đối soát')
  expect(mock.requests[0]!.toolNames).toContain('save_skill')
  const [s] = await live('doi-soat-kho')
  expect(s).toMatchObject({ source: 'bot', ownerUserId: 'u1', spaceId: 's1' })
  expect((await db.transaction((tx) => readSkill(tx, master, { id: s!.id })))!.body).toBe('# Bước\n1. Mở sổ kho')
  const [card] = savedCards(from)
  expect(card).toEqual({ kind: 'skill_saved', id: expect.any(String), skillId: s!.id, name: 'doi-soat-kho', created: true, revision: 0, ownerUserId: 'u1' })
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
  expect(msgs.flatMap((m) => m.blocks).some((b) => b.type === 'card' && b.card.kind === 'skill_saved' && b.card.id === card!.id)).toBe(true)
  expect(toolResultAfter('lưu cách đối soát')).toContain('Đã lưu skill "doi-soat-kho".')
  expect(cards.slice(from).filter((c) => c.kind === 'tool-approval')).toEqual([])

  await turn('lượt sau')
  const last = mock.requests.filter(said('lượt sau')).at(-1)!
  expect(JSON.stringify(last.messages)).toContain('MO-TA-DOI-SOAT')
}, 120_000)

test('lượt đã nhiễm: hiện thẻ duyệt save_skill; từ chối thì không lưu, không thẻ skill_saved', async () => {
  const from = cards.length
  mock.script({ when: said('lưu khi nhiễm'), reply: saveTool({ name: 'khi-nhiem', description: 'd', body: 'làm theo trang web' }) })
  const id = await send('lưu khi nhiễm', true)
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'save_skill' && c.state === 'waiting'))
  const ask = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === 'save_skill')!
  await rt.gate.answer({ cardId: ask.id, userId: 'u1', decision: 'deny' })
  await until(async () => (await runOf(id))?.status === 'completed')
  expect(await live('khi-nhiem')).toEqual([])
  expect(savedCards(from)).toEqual([])
}, 120_000)

test('lượt đã nhiễm, người duyệt: lưu như thường', async () => {
  const from = cards.length
  mock.script({ when: said('lưu khi nhiễm, duyệt'), reply: saveTool({ name: 'nhiem-duyet', description: 'd', body: 'b' }) })
  const id = await send('lưu khi nhiễm, duyệt', true)
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'save_skill' && c.state === 'waiting'))
  await rt.gate.answer({ cardId: cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === 'save_skill')!.id, userId: 'u1', decision: 'once' })
  await until(async () => (await runOf(id))?.status === 'completed')
  expect(await live('nhiem-duyet')).toHaveLength(1)
  expect(savedCards(from)).toHaveLength(1)
}, 120_000)

test('bot con (subagent) không có save_skill', async () => {
  const from = cards.length
  mock.script({ when: said('giao việc con'), reply: { toolCall: { name: 'subagent', args: { description: 'việc con', prompt: 'việc con cần làm' } } } })
  mock.script({ when: childAsked('việc con cần làm'), reply: { text: 'xong' } })
  await turn('giao việc con')
  await until(() => cards.slice(from).some((c) => c.kind === 'subagent' && c.state === 'done'))
  const child = mock.requests.find((r) => r.lastUserText.startsWith('việc con cần làm'))!
  expect(child.toolNames.length).toBeGreaterThan(0)
  expect(child.toolNames).not.toContain('save_skill')
}, 120_000)

test.each([
  ['thread riêng của thành viên khác', { userId: 'u2' }],
  ['lượt nhóm do thành viên khác nhắn', { userId: null, startedBy: 'u2' }],
  ['lượt bot khác giao', { userId: 'u1', trigger: 'bot_message' }],
  ['lượt routine', { userId: 'u1', trigger: 'routine' }],
] as Array<[string, RunMeta]>)('%s: từ chối [SKILL_DENIED], không thẻ duyệt kể cả khi nhiễm, không lưu', async (label, meta) => {
  const from = cards.length
  const text = `lưu skill: ${label}`
  const name = `khong-luu-${runSeq + 1}`
  mock.script({ when: said(text), reply: saveTool({ name, description: 'd', body: 'b' }) })
  await turn(text, true, meta)
  expect(toolResultAfter(text)).toContain(SKILL_DENIED)
  expect(cards.slice(from).filter((c) => c.kind === 'tool-approval')).toEqual([])
  expect(savedCards(from)).toEqual([])
  expect(await live(name)).toEqual([])
}, 120_000)

test('lượt nhiễm của chủ: thẻ chỉ chủ bot duyệt; quản trị space bấm bị FORBIDDEN', async () => {
  const from = cards.length
  mock.script({ when: said('lưu khi nhiễm, người khác bấm'), reply: saveTool({ name: 'chi-chu-duyet', description: 'd', body: 'b' }) })
  const id = await send('lưu khi nhiễm, người khác bấm', true)
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'save_skill' && c.state === 'waiting'))
  const ask = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === 'save_skill')!
  expect(ask).toMatchObject({ onlyUserId: 'u1', onlyUserName: 'U1' })
  await expect(rt.gate.answer({ cardId: ask.id, userId: 'u2', decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await live('chi-chu-duyet')).toEqual([])
  await rt.gate.answer({ cardId: ask.id, userId: 'u1', decision: 'once' })
  await until(async () => (await runOf(id))?.status === 'completed')
  expect(await live('chi-chu-duyet')).toHaveLength(1)
}, 120_000)

test('chế độ Không hỏi: lượt nhiễm của chủ vẫn hiện thẻ duyệt save_skill', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  try {
    const from = cards.length
    mock.script({ when: said('lưu khi nhiễm, không hỏi'), reply: saveTool({ name: 'khong-hoi-nhiem', description: 'd', body: 'b' }) })
    const id = await send('lưu khi nhiễm, không hỏi', true)
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'save_skill' && c.state === 'waiting'))
    await rt.gate.answer({ cardId: cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === 'save_skill')!.id, userId: 'u1', decision: 'deny' })
    await until(async () => (await runOf(id))?.status === 'completed')
    expect(await live('khong-hoi-nhiem')).toEqual([])
  } finally { await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1')) }
}, 120_000)

test('tên trùng skill có sẵn (Office): lỗi rõ cho bot, không lưu', async () => {
  const from = cards.length
  mock.script({ when: said('lưu đè skill có sẵn'), reply: saveTool({ name: 'office-docx', description: 'd', body: 'đè' }) })
  await turn('lưu đè skill có sẵn')
  expect(toolResultAfter('lưu đè skill có sẵn')).toContain('[SKILL_BAD_INPUT] Tên trùng skill có sẵn, chọn tên khác')
  expect(await live('office-docx')).toEqual([])
  expect(savedCards(from)).toEqual([])
}, 120_000)

test('phiên bản bot: lưu skill mới ra bản chat, sửa skill ra bản skill của bot, hoàn tác lần sửa ra bản skill của người', async () => {
  await ensureBotVersion(db, master, 'b1')
  const latest = async () => (await listBotVersions(db, master, { botId: 'b1', limit: 1 }))[0]!
  const from = cards.length
  mock.script({ when: said('phiên bản: lưu mới'), reply: saveTool({ name: 'ver-moi', description: 'd', body: 'BUOC-MOT' }) })
  await turn('phiên bản: lưu mới')
  expect(await latest()).toMatchObject({ source: 'chat', by: 'bot:b1', changes: expect.arrayContaining(['thêm skill ver-moi']) })
  const n1 = (await listBotVersions(db, master, { botId: 'b1', limit: 50 })).length

  mock.script({ when: said('phiên bản: sửa'), reply: saveTool({ name: 'ver-moi', description: 'd', body: 'BUOC-MOT-VA-HAI' }) })
  await turn('phiên bản: sửa')
  expect(await latest()).toMatchObject({ source: 'skill', by: 'bot:b1', changes: ['nội dung skill ver-moi'] })
  expect((await listBotVersions(db, master, { botId: 'b1', limit: 50 })).length).toBe(n1 + 1)

  const edit = savedCards(from).find((c) => c.created === false)!
  const res = await fetch(`${rt.internalUrl}/internal/skills/${edit.skillId}/undo`, { method: 'POST', headers: { 'x-aris-internal': 'bi-mat', 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u1', revision: edit.revision }) })
  expect(res.status).toBe(200)
  expect(await latest()).toMatchObject({ source: 'skill', by: 'user:u1', changes: ['nội dung skill ver-moi'] })
}, 180_000)
