import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { applyBotChange, createDb, listBotRevisions, listBotVersions, newWrappedSpaceKey, putSecret, readDecision, recordDecision, runMigrations, schema, seal, undoBotChange, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
const SECRET = 'sk-gia-tri-bi-mat-9981'
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []
const posted: Array<{ messageId: string; card: Record<string, any> }> = []

const until = async (f: () => boolean | Promise<boolean>, ms = 30_000) => {
  const t0 = Date.now()
  while (!(await f())) { if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await new Promise((r) => setTimeout(r, 50)) }
}
const waitRun = async (id: string, status = 'completed', ms = 60_000) => {
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === status, ms)
}
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}
const waitingCard = async (from: number) => {
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'update_bot_settings' && c.state === 'waiting'))
  return cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
}
const botRow = async () => (await db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!
const toolTexts = (from = 0) => JSON.stringify(mock.requests.slice(from).flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
const undo = async (messageId: string, userId: string) => {
  const res = await fetch(`${rt.internalUrl}/internal/bots/undo`, { method: 'POST', headers: { 'x-aris-internal': 'bi-mat', 'content-type': 'application/json' }, body: JSON.stringify({ messageId, userId }) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}
const check = (id: string, args: unknown) => rt.gate.check({ botId: 'b1', runId: 'r-chk', toolCallId: id, tool: 'update_bot_settings', args })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
  const call = (text: string, args: Record<string, unknown>) => mock.script({ when: said(text), reply: { toolCall: { name: 'update_bot_settings', args } } })
  call('đổi tên', { name: 'Lan' })
  call('đổi instructions', { instructions: 'Trả lời bằng bảng' })
  call('tham số lạ', { approvalMode: 'never' })
  call('bật fleet', { fleetEnabled: true })
  call('lộ bí mật', { instructions: `khoá là ${SECRET}` })
  call('đổi model', { model: 'mock-b' })
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a', 'mock-b'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.run).values({ id: 'r-chk', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'api/khoa', value: SECRET, createdBy: 'u1' }))
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-botset-')), gatewayUrl: mock.url, internalSecret: 'bi-mat',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { const messageId = await post(b, r, card); cards.push(card); posted.push({ messageId, card }); return messageId })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('Không hỏi vẫn có thẻ; cho phép thì đổi tên, có thẻ bot-change; Hoàn tác trả tên cũ, thẻ undone', async () => {
  const from = cards.length
  await prompt('r1', 'đổi tên')
  const card = await waitingCard(from)
  expect(JSON.parse(card.summary)).toEqual({ changes: [{ field: 'name', before: 'Aris', after: 'Lan' }] })
  expect((await botRow()).name).toBe('Aris')
  await expect(rt.gate.answer({ cardId: card.id, userId: 'u2', decision: 'once' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' })
  await waitRun('r1')
  expect((await botRow()).name).toBe('Lan')
  const change = posted.find((p) => p.card.kind === 'bot-change')!
  expect(change.card).toMatchObject({ botId: 'b1', state: 'applied' })
  expect(change.card.summary).toContain('Lan')
  const revs = await db.transaction((tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 10 }))
  expect(change.card.revisionIds).toEqual([revs[0]!.id])
  expect(revs[0]).toMatchObject({ field: 'name', before: 'Aris', after: 'Lan', by: 'bot:b1', runId: 'r1' })
  // NC16: lần áp dụng ra một phiên bản nguồn chat, do chính bot.
  expect((await listBotVersions(db, master, { botId: 'b1', limit: 1 }))[0]).toMatchObject({ source: 'chat', by: 'bot:b1' })

  expect((await undo(change.messageId, 'u2')).status).toBe(403)
  expect((await botRow()).name).toBe('Lan')
  expect((await undo(change.messageId, 'u1')).body).toMatchObject({ ok: true })
  expect((await botRow()).name).toBe('Aris')
  expect(cards.filter((c) => c.kind === 'bot-change').at(-1)).toMatchObject({ state: 'undone' })
  expect((await listBotVersions(db, master, { botId: 'b1', limit: 1 }))[0]).toMatchObject({ source: 'undo', by: 'user:u1' })
  const after = await db.transaction((tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 10 }))
  expect(after[0]).toMatchObject({ undoOf: revs[0]!.id, by: 'user:u1' })
  // Bấm lại không tạo thêm revision.
  expect((await undo(change.messageId, 'u1')).body).toMatchObject({ ok: true })
  expect(await db.transaction((tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 10 }))).toHaveLength(2)
})

test('mỗi quyết định chỉ áp dụng một lần: lời gọi lặp lại sau Hoàn tác trả kết quả cũ, không đổi bot', async () => {
  const from = cards.length, postedFrom = posted.length
  await prompt('r1b', 'đổi tên')
  await rt.gate.answer({ cardId: (await waitingCard(from)).id, userId: 'u1', decision: 'once' })
  await waitRun('r1b')
  expect((await botRow()).name).toBe('Lan')
  const [d] = await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, 'r1b'))
  const repeat = () => rt.botSettings.handleCall('space:s1', { type: 'computer.call', callId: 'lap', botId: 'b1', runId: 'r1b', tool: 'bot.updateSettings', args: { toolCallId: d!.toolCallId } })
  const change = posted.slice(postedFrom).find((p) => p.card.kind === 'bot-change')!
  expect((await undo(change.messageId, 'u1')).body).toMatchObject({ ok: true })
  expect((await botRow()).name).toBe('Aris')
  const revs = (await db.transaction((tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 50 }))).length

  const cardsBefore = cards.length
  const again = await repeat()
  expect(again).toMatchObject({ ok: true })
  expect(JSON.parse(again.text!)).toEqual({ applied: { name: 'Lan' } })
  expect((await botRow()).name).toBe('Aris')
  expect(await db.transaction((tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 50 }))).toHaveLength(revs)
  expect(cards.length).toBe(cardsBefore)

  // Quá 10 phút: cửa duyệt cũng không hỏi lại một quyết định đã áp dụng.
  await db.update(schema.approvalDecision).set({ decidedAt: new Date(Date.now() - 3_600_000) }).where(eq(schema.approvalDecision.id, d!.id))
  expect(await rt.gate.check({ botId: 'b1', runId: 'r1b', toolCallId: d!.toolCallId, tool: 'update_bot_settings', args: { name: 'Lan' } })).toEqual({ verdict: 'allow' })
  expect(cards.length).toBe(cardsBefore)
})

test('hai lời gọi cùng lúc của một quyết định chỉ áp dụng một lần', async () => {
  const from = cards.length
  const p = check('song-song', { name: 'Mai' })
  await rt.gate.answer({ cardId: (await waitingCard(from)).id, userId: 'u1', decision: 'once' })
  await p
  const before = (await db.transaction((tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 50 }))).length
  const call = (callId: string) => rt.botSettings.handleCall('space:s1', { type: 'computer.call', callId, botId: 'b1', runId: 'r-chk', tool: 'bot.updateSettings', args: { toolCallId: 'song-song' } })
  const rs = await Promise.all([call('x1'), call('x2')])
  for (const r of rs) expect(JSON.parse(r.text!)).toEqual({ applied: { name: 'Mai' } })
  expect(await db.transaction((tx) => listBotRevisions(tx, master, { botId: 'b1', limit: 50 }))).toHaveLength(before + 1)
  expect(cards.filter((c) => c.kind === 'bot-change').length).toBe(cards.slice(0, from).filter((c) => c.kind === 'bot-change').length + 1)
  const change = posted.filter((x) => x.card.kind === 'bot-change').at(-1)!
  await undo(change.messageId, 'u1')
})

test('Hoàn tác báo cho model: lượt sau có ghi chú đã hoàn tác', async () => {
  const from = cards.length, postedFrom = posted.length
  await prompt('r1c', 'đổi tên')
  await rt.gate.answer({ cardId: (await waitingCard(from)).id, userId: 'u1', decision: 'once' })
  await waitRun('r1c')
  const change = posted.slice(postedFrom).find((p) => p.card.kind === 'bot-change')!
  await undo(change.messageId, 'u1')
  const mark = mock.requests.length
  await prompt('r1d', 'xin chào')
  await waitRun('r1d')
  const text = JSON.stringify(mock.requests.slice(mark).at(-1)!.messages)
  expect(text).toContain('đã hoàn tác')
  expect(text).toContain('tên thành Lan')
  // Bấm lại không chèn thêm.
  await undo(change.messageId, 'u1')
  const m2 = mock.requests.length
  await prompt('r1e', 'xin chào')
  await waitRun('r1e')
  expect(JSON.stringify(mock.requests.slice(m2).at(-1)!.messages).split('đã hoàn tác').length).toBe(text.split('đã hoàn tác').length)
})

test('Hoàn tác lúc runner đã tắt: ghi chú được chèn khi bot chạy lại', async () => {
  const from = cards.length, postedFrom = posted.length
  await prompt('r1f', 'đổi tên')
  await rt.gate.answer({ cardId: (await waitingCard(from)).id, userId: 'u1', decision: 'once' })
  await waitRun('r1f')
  const change = posted.slice(postedFrom).find((p) => p.card.kind === 'bot-change')!
  await rt.supervisor.restartRunners('o1')
  await undo(change.messageId, 'u1')
  const mark = mock.requests.length
  await prompt('r1g', 'xin chào')
  await waitRun('r1g')
  const text = JSON.stringify(mock.requests.slice(mark).at(-1)!.messages)
  expect(text.split('đã hoàn tác').length).toBeGreaterThan(1)
}, 60_000)

test('sửa instructions trên thẻ: lưu nội dung đã sửa, model nhận đúng; Hoàn tác sau khi trường đã đổi tiếp thì NEWER_CHANGE', async () => {
  const from = cards.length, mark = mock.requests.length, postedFrom = posted.length
  await prompt('r2', 'đổi instructions')
  const card = await waitingCard(from)
  expect(JSON.parse(card.summary).changes[0]).toMatchObject({ field: 'instructions', after: 'Trả lời bằng bảng' })
  await expect(rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once', edited: `khoá ${SECRET}` })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await expect(rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'always', edited: 'x' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once', edited: 'Trả lời bằng danh sách' })
  await waitRun('r2')
  expect((await botRow()).instructions).toBe('Trả lời bằng danh sách')
  expect(toolTexts(mark)).toContain('Trả lời bằng danh sách')
  expect(toolTexts(mark)).not.toContain('Trả lời bằng bảng')
  expect(JSON.parse(cards.slice(from).filter((c) => c.id === card.id).at(-1)!.summary).changes[0].after).toBe('Trả lời bằng danh sách')
  // Lượt sau system prompt có nội dung mới.
  await prompt('r2b', 'xin chào')
  await waitRun('r2b')
  expect(JSON.stringify(mock.requests.at(-1)!.messages)).toContain('Trả lời bằng danh sách')

  const change = posted.slice(postedFrom).find((p) => p.card.kind === 'bot-change')!
  await db.update(schema.bot).set({ instructions: 'Sửa thẳng ở màn bot' }).where(eq(schema.bot.id, 'b1'))
  expect((await undo(change.messageId, 'u1')).body).toEqual({ ok: false, reason: 'NEWER_CHANGE' })
  expect((await botRow()).instructions).toBe('Sửa thẳng ở màn bot')
  expect(cards.filter((c) => c.kind === 'bot-change').at(-1)).toMatchObject({ state: 'applied' })
})

test('tham số chế độ duyệt: lỗi, không có thẻ, bot không đổi', async () => {
  const from = cards.length, mark = mock.requests.length
  await prompt('r3', 'tham số lạ')
  await waitRun('r3')
  expect(cards.length).toBe(from)
  expect(toolTexts(mark)).toContain('approvalMode')
  expect((await botRow()).approvalMode).toBe('never')
})

test('fleetEnabled không đổi được bằng tool: lỗi, không có thẻ, bot không đổi', async () => {
  const from = cards.length, mark = mock.requests.length
  await prompt('r3f', 'bật fleet')
  await waitRun('r3f')
  expect(cards.length).toBe(from)
  expect(toolTexts(mark)).toContain('fleetEnabled')
  expect((await botRow()).fleetEnabled).toBe(false)
})

test('instructions chứa giá trị bí mật: lỗi, không lộ giá trị, không có thẻ', async () => {
  const from = cards.length, mark = mock.requests.length
  await prompt('r4', 'lộ bí mật')
  await waitRun('r4')
  expect(cards.length).toBe(from)
  const texts = toolTexts(mark)
  expect(texts).toContain('bí mật')
  expect(texts).not.toContain(SECRET)
})

test('kiểm tham số trước khi hiện thẻ', async () => {
  const from = cards.length
  const denied = async (id: string, args: unknown, text: string) => {
    const r = await check(id, args)
    expect(r).toMatchObject({ verdict: 'deny' })
    expect((r as { reason: string }).reason).toContain(text)
  }
  await denied('a1', { name: '   ' }, 'tên')
  await denied('a2', { name: 'x'.repeat(41) }, '40')
  await denied('a3', { mascot: 'khong-co' }, 'linh vật')
  await denied('a4', { model: 'model-la' }, 'model')
  await denied('a5', { model: 'c9/mock-a' }, 'model')
  await denied('a6', { instructions: 'x'.repeat(20_001) }, '20')
  await denied('a7', { description: 'x'.repeat(201) }, '200')
  await denied('a8', { name: 42 }, 'name')
  await denied('a9', { spaceId: 's2', name: 'Lan' }, 'spaceId')
  await denied('a10', {}, 'không có')
  await denied('a11', { mascot: 'aris' }, 'không có')
  expect(cards.length).toBe(from)
})

test('không nhận "Luôn cho phép" và không có nội dung sửa khi thẻ không đổi instructions', async () => {
  const from = cards.length
  const p = check('b1', { name: 'Tam' })
  const card = await waitingCard(from)
  await expect(rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'always' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await expect(rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once', edited: 'x' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
  expect(await p).toMatchObject({ verdict: 'deny' })
  expect(await db.select().from(schema.approvalRule).where(eq(schema.approvalRule.tool, 'update_bot_settings'))).toEqual([])
})

test('lượt bị nhiễm: thẻ ghi rõ nguồn nhiễm', async () => {
  await db.update(schema.run).set({ tainted: true, taintSource: 'web' }).where(eq(schema.run.id, 'r-chk'))
  const from = cards.length
  const p = check('c1', { name: 'Tam' })
  const card = await waitingCard(from)
  expect(card).toMatchObject({ source: 'taint' })
  expect(card.reason).toContain('web')
  await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
  await p
})

test('đổi model: lượt sau dùng model mới', async () => {
  const from = cards.length
  await prompt('r5', 'đổi model')
  const card = await waitingCard(from)
  expect(JSON.parse(card.summary)).toEqual({ changes: [{ field: 'model', before: 'c1/mock-a', after: 'c1/mock-b' }] })
  await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' })
  await waitRun('r5')
  expect(await botRow()).toMatchObject({ modelProvider: 'c1', modelId: 'mock-b' })
  // Thẻ hiện tên model, không lộ id credential.
  expect(posted.filter((p) => p.card.kind === 'bot-change').at(-1)!.card.summary).toBe('Đã đổi model thành mock-b')
  // Tin nhắn ngay sau khi lượt xong không được rơi vào session cũ đang đổi.
  const mark = mock.requests.length
  await prompt('r6', 'xin chào')
  await waitRun('r6')
  expect(mock.requests.slice(mark).at(-1)!.model).toContain('mock-b')
  await until(async () => (await botRow()).segment === 2)
})

test('Hoàn tác đổi model: session mới vẫn có ghi chú đã hoàn tác', async () => {
  const change = posted.filter((p) => p.card.kind === 'bot-change').at(-1)!
  expect(change.card.summary).toContain('model')
  expect((await undo(change.messageId, 'u1')).body).toMatchObject({ ok: true })
  await until(async () => (await botRow()).segment === 3)
  const mark = mock.requests.length
  await prompt('r6b', 'xin chào')
  await waitRun('r6b')
  const req = mock.requests.slice(mark).at(-1)!
  expect(req.model).toContain('mock-a')
  expect(JSON.stringify(req.messages)).toContain('đã hoàn tác')
}, 60_000)

test('thực thi không có quyết định người duyệt thì không áp dụng', async () => {
  const r = await rt.botSettings.handleCall('space:s1', { type: 'computer.call', callId: 'x', botId: 'b1', runId: 'r-chk', tool: 'bot.updateSettings', args: { toolCallId: 'chua-duyet', args: { name: 'Lan' } } })
  expect(r).toMatchObject({ ok: false })
  expect((await botRow()).name).toBe('Aris')
})

test('không đổi tên bot thành everyone', async () => {
  await expect(rt.botSettings.preview('b1', { name: ' Everyone ' })).rejects.toMatchObject({ code: 'BAD_PARAMS', message: expect.stringContaining('everyone') })
})

test('đổi tên trùng bot khác: từ chối lúc xem thẻ và lúc áp dụng, đổi kiểu chữ của chính nó thì được; hoàn tác không làm trùng', async () => {
  await db.insert(schema.bot).values({ id: 'trung', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Trùng Tên' })
  await db.insert(schema.bot).values({ id: 'luutru', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Đã Lưu Trữ', archivedAt: new Date() })
  // Lúc xem thẻ.
  await expect(rt.botSettings.preview('b1', { name: 'trùng TÊN' })).rejects.toMatchObject({ code: 'BAD_PARAMS', message: expect.stringContaining('trùng') })
  // Bot đã lưu trữ không tính; đổi kiểu chữ tên của chính nó được.
  await expect(rt.botSettings.preview('b1', { name: 'Đã Lưu Trữ' })).resolves.toContain('Đã Lưu Trữ')
  const cur = (await botRow()).name
  await expect(rt.botSettings.preview('b1', { name: cur.toLocaleUpperCase('vi') })).resolves.toContain(cur.toLocaleUpperCase('vi'))
  // Lúc áp dụng: tên trống lúc thẻ hiện, có bot khác lấy trong lúc thẻ chờ.
  await db.insert(schema.run).values({ id: 'r-ten', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
  await db.transaction((tx) => recordDecision(tx, master, { botId: 'b1', runId: 'r-ten', spaceId: 's1', tool: 'update_bot_settings', toolCallId: 'tc-ten', summary: JSON.stringify({ changes: [{ field: 'name', before: cur, after: 'Tên Vừa Có' }] }), verdict: 'allow', source: 'user', reason: null }))
  await db.insert(schema.bot).values({ id: 'chenvao', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'TÊN VỪA CÓ' })
  const r = await rt.botSettings.handleCall('space:s1', { type: 'computer.call', callId: 'c-ten', botId: 'b1', runId: 'r-ten', tool: 'bot.updateSettings', args: { toolCallId: 'tc-ten' } } as never)
  expect(r).toMatchObject({ ok: false, text: expect.stringContaining('trùng') })
  expect((await botRow()).name).toBe(cur)
  // Chưa bị coi là đã áp dụng: thông điệp lỗi không biến thành kết quả lặp.
  expect((await db.transaction((tx) => readDecision(tx, master, { runId: 'r-ten', toolCallId: 'tc-ten' })))?.appliedAt).toBeNull()
  // Hoàn tác: tên cũ đã có bot khác dùng thì từ chối, không tạo trùng.
  const { revisionIds } = await db.transaction((tx) => applyBotChange(tx, master, { botId: 'trung', changes: { name: 'Tên Mới Của Trung' }, by: 'bot:trung' }))
  await db.insert(schema.bot).values({ id: 'laytencu', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Trùng Tên' })
  await expect(db.transaction((tx) => undoBotChange(tx, master, { revisionId: revisionIds[0]!, by: 'user:u1' }))).rejects.toMatchObject({ code: 'INVALID', message: expect.stringContaining('trùng') })
  expect((await db.select().from(schema.bot).where(eq(schema.bot.id, 'trung')))[0]!.name).toBe('Tên Mới Của Trung')
  await db.delete(schema.bot).where(inArray(schema.bot.id, ['trung', 'luutru', 'chenvao', 'laytencu']))
})
