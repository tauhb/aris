import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { applyBotChange, instructionsVersion, recordDecision, schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && 'text' in x ? String((x as { text: unknown }).text) : '')).join('') : JSON.stringify(c)
/** Kết quả tool cuối cùng trong request gần nhất của model. */
const lastToolText = () => textOf(h.mock.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '')
const instr = (ask: string, args: Record<string, unknown>) => h.mock.script({ when: h.once(h.said(ask)), reply: { toolCall: { name: 'set_child_instructions', args } } })
const model = (ask: string, args: Record<string, unknown>) => h.mock.script({ when: h.once(h.said(ask)), reply: { toolCall: { name: 'set_child_bot_model', args } } })
const mkChild = async (id: string, instructions = 'CHI_DAN_CON') => {
  await h.db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: id.toUpperCase(), description: 'mô tả', instructions, modelProvider: 'c1', modelId: 'mock-a', createdByBotId: 'b1' })
  await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: id })
}
const botOf = async (id: string) => (await h.db.select().from(schema.bot).where(eq(schema.bot.id, id)))[0]!
const revs = (id: string) => h.db.select().from(schema.botRevision).where(eq(schema.botRevision.botId, id))
const answer = (card: Record<string, any>, decision: 'once' | 'deny' = 'once') => h.rt.gate.answer({ cardId: card.id as string, userId: 'u1', decision })

beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'b1'))
  await h.db.update(schema.modelCredential).set({ models: ['mock-a', 'mock-b'] }).where(eq(schema.modelCredential.id, 'c1'))
  await h.db.insert(schema.run).values({ id: 'g1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  await mkChild('con')
  await h.db.insert(schema.bot).values({ id: 'la', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lạ', instructions: 'BI_MAT_CUA_BOT_LA' })
  await h.setMode('never')
})
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('đổi chỉ dẫn: có thẻ ở Không hỏi, áp dụng, ghi revision bot:cha, thẻ bot-change ở luồng con', async () => {
  const from = h.cards.length
  instr('đổi chỉ dẫn', { bot_id: 'con', instructions: 'MOI', expected_version: 0 })
  await h.prompt('c1', 'đổi chỉ dẫn'); await h.waitingCard('set_child_instructions', from)
  const card = h.cardOf('set_child_instructions', from)
  expect(JSON.parse(card.summary)).toMatchObject({ childName: 'CON', before: 'CHI_DAN_CON', instructions: 'MOI', version: 0 })
  await answer(card); await h.runIs('c1', 'completed')
  expect((await botOf('con')).instructions).toBe('MOI')
  const [rev] = await revs('con')
  expect(rev).toMatchObject({ by: 'bot:b1', field: 'instructions', runId: 'c1' })
  expect(h.cards.slice(from).some((x) => x.kind === 'bot-change' && x.botId === 'con')).toBe(true)
}, 120_000)
test('sai expected_version: từ chối, không có thẻ', async () => {
  const from = h.cards.length
  instr('sai version', { bot_id: 'con', instructions: 'KHAC', expected_version: 99 })
  await h.prompt('c2', 'sai version'); await h.runIs('c2', 'completed')
  expect(h.cards.slice(from).some((x) => x.kind === 'tool-approval' && x.tool === 'set_child_instructions')).toBe(false)
  expect(lastToolText()).toContain('list_fleet')
  expect((await botOf('con')).instructions).toBe('MOI')
}, 120_000)
test('version đổi trong lúc thẻ chờ: từ chối lúc áp dụng', async () => {
  await mkChild('con4')
  const from = h.cards.length
  instr('version trễ', { bot_id: 'con4', instructions: 'CUA_BOT', expected_version: 0 })
  await h.prompt('c3', 'version trễ'); await h.waitingCard('set_child_instructions', from)
  await h.db.transaction((tx) => applyBotChange(tx, h.master, { botId: 'con4', changes: { instructions: 'CUA_NGUOI' }, by: 'user:u1' }))
  await answer(h.cardOf('set_child_instructions', from)); await h.runIs('c3', 'completed')
  expect((await botOf('con4')).instructions).toBe('CUA_NGUOI')
  expect(lastToolText()).toContain('list_fleet')
}, 120_000)
test('mỗi lượt một lần cho mỗi con', async () => {
  await mkChild('con5')
  const from = h.cards.length
  instr('hai lần', { bot_id: 'con5', instructions: 'LAN_1', expected_version: 0 })
  h.mock.script({ when: h.once((r) => r.lastRole === 'tool'), reply: { toolCall: { name: 'set_child_instructions', args: { bot_id: 'con5', instructions: 'LAN_2', expected_version: 1 } } } })
  await h.prompt('c4', 'hai lần'); await h.waitingCard('set_child_instructions', from)
  await answer(h.cardOf('set_child_instructions', from)); await h.runIs('c4', 'completed')
  expect(lastToolText()).toContain('một lần')
  expect((await botOf('con5')).instructions).toBe('LAN_1')
  expect(h.cards.slice(from).filter((x) => x.kind === 'tool-approval' && x.tool === 'set_child_instructions' && x.state === 'waiting').length).toBe(1)
}, 120_000)
test('không đổi được bot không phải con', async () => {
  const from = h.cards.length
  instr('đổi lạ', { bot_id: 'la', instructions: 'XAM_NHAP', expected_version: 0 })
  await h.prompt('c5', 'đổi lạ'); await h.runIs('c5', 'completed')
  expect(lastToolText()).toContain('không do bạn tạo')
  expect(h.cards.slice(from).some((x) => x.kind === 'tool-approval' && x.tool === 'set_child_instructions')).toBe(false)
  expect((await botOf('la')).instructions).toBe('BI_MAT_CUA_BOT_LA')
}, 120_000)
test('con bị lưu trữ khi thẻ đang chờ: từ chối lúc áp dụng', async () => {
  await mkChild('con6')
  const from = h.cards.length
  instr('lưu trữ trễ', { bot_id: 'con6', instructions: 'MUON', expected_version: 0 })
  await h.prompt('c6', 'lưu trữ trễ'); await h.waitingCard('set_child_instructions', from)
  await h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'con6'))
  await answer(h.cardOf('set_child_instructions', from)); await h.runIs('c6', 'completed')
  expect((await botOf('con6')).instructions).toBe('CHI_DAN_CON')
  expect(lastToolText()).toContain('không do bạn tạo')
}, 120_000)
test('đổi model: thẻ có before và model mới, áp dụng, updated được gọi', async () => {
  await mkChild('con7')
  const updated = vi.spyOn(h.rt.supervisor, 'botUpdated')
  const from = h.cards.length
  model('đổi model', { bot_id: 'con7', model: 'mock-b' })
  await h.prompt('c7', 'đổi model'); await h.waitingCard('set_child_bot_model', from)
  const card = h.cardOf('set_child_bot_model', from)
  expect(JSON.parse(card.summary)).toMatchObject({ action: 'model', childName: 'CON7', before: 'c1/mock-a', model: 'c1/mock-b' })
  await answer(card); await h.runIs('c7', 'completed')
  expect(await botOf('con7')).toMatchObject({ modelProvider: 'c1', modelId: 'mock-b' })
  expect(updated).toHaveBeenCalledWith('con7')
  expect(lastToolText()).toContain('lượt sau')
  updated.mockRestore()
}, 120_000)
test('model không có trong credential: từ chối, không có thẻ', async () => {
  const from = h.cards.length
  model('model lạ', { bot_id: 'con7', model: 'khong-co' })
  await h.prompt('c8', 'model lạ'); await h.runIs('c8', 'completed')
  expect(h.cards.slice(from).some((x) => x.kind === 'tool-approval' && x.tool === 'set_child_bot_model')).toBe(false)
  expect(lastToolText()).toContain('khong-co')
}, 120_000)
test('hoàn tác thẻ bot-change trả lại chỉ dẫn cũ', async () => {
  await mkChild('con8', 'BAN_TRUOC')
  const from = h.cards.length
  instr('đổi để hoàn tác', { bot_id: 'con8', instructions: 'BAN_SAU', expected_version: 0 })
  await h.prompt('c9', 'đổi để hoàn tác'); await h.waitingCard('set_child_instructions', from)
  await answer(h.cardOf('set_child_instructions', from)); await h.runIs('c9', 'completed')
  expect((await botOf('con8')).instructions).toBe('BAN_SAU')
  const posts = vi.mocked(h.rt.projector.postCard).mock
  const i = posts.calls.findIndex((c) => (c[2] as { kind: string; botId: string }).kind === 'bot-change' && (c[2] as { botId: string }).botId === 'con8')
  expect(i).toBeGreaterThanOrEqual(0)
  const messageId = await posts.results[i]!.value
  expect(await h.rt.botSettings.undo({ messageId, userId: 'u1' })).toEqual({ ok: true })
  expect((await botOf('con8')).instructions).toBe('BAN_TRUOC')
}, 120_000)

// Sửa theo yêu cầu thêm của Task 5.
const approved = (toolCallId: string, tool: string, plan: Record<string, unknown>) => h.db.transaction((tx) => recordDecision(tx, h.master, {
  spaceId: 's1', botId: 'b1', runId: 'g1', toolCallId, tool, verdict: 'allow', source: 'user', decidedBy: 'u1', decidedAt: new Date(), summary: JSON.stringify(plan),
}))
const apply = (toolCallId: string, call = 'fleet.setInstructions') => h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'a', botId: 'b1', runId: 'g1', tool: call, args: { toolCallId } } as never)
const plan = (id: string, instructions: string, version = 0) => ({ action: 'instructions', childId: id, childName: id.toUpperCase(), childMascot: 'aris', before: 'x', instructions, version })

test('hai thẻ cùng con cùng lượt duyệt đồng thời: chỉ ghi một lần', async () => {
  await mkChild('con9')
  await approved('d1', 'set_child_instructions', plan('con9', 'SONG_1')); await approved('d2', 'set_child_instructions', plan('con9', 'SONG_2'))
  const r = await Promise.all([apply('d1'), apply('d2')])
  expect(r.filter((x) => x.ok).length).toBe(1)
  expect(r.find((x) => !x.ok)!.text).toContain('một lần')
  expect((await revs('con9')).length).toBe(1)
  const [d] = await h.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.toolCallId, r[0]!.ok ? 'd2' : 'd1'))
  expect(d!.appliedAt).toBeNull()
})
test('expected_version kiểm lại trong transaction: thẻ cũ không ghi đè bản mới', async () => {
  await mkChild('con10')
  // Hai thẻ từ hai lượt khác nhau cùng version 0: thẻ sau phải bị từ chối vì bản đã đổi.
  await h.db.insert(schema.run).values({ id: 'g3', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  await approved('v1', 'set_child_instructions', plan('con10', 'V_1'))
  await h.db.transaction((tx) => recordDecision(tx, h.master, { spaceId: 's1', botId: 'b1', runId: 'g3', toolCallId: 'v2', tool: 'set_child_instructions', verdict: 'allow', source: 'user', decidedBy: 'u1', decidedAt: new Date(), summary: JSON.stringify(plan('con10', 'V_2')) }))
  const first = await apply('v1')
  const second = await h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'a', botId: 'b1', runId: 'g3', tool: 'fleet.setInstructions', args: { toolCallId: 'v2' } } as never)
  expect(first.ok).toBe(true); expect(second.ok).toBe(false); expect(second.text).toContain('list_fleet')
  expect((await botOf('con10')).instructions).toBe('V_1')
  expect(await h.db.transaction((tx) => instructionsVersion(tx, 'con10'))).toBe(1)
})
test('kết quả lặp cho biết đã áp dụng, không chỉ repeat', async () => {
  await mkChild('con11')
  await approved('r1', 'set_child_instructions', plan('con11', 'LAP'))
  const one = await apply('r1'); const again = await apply('r1')
  expect(one.ok).toBe(true); expect(again.ok).toBe(true)
  expect(JSON.parse(again.text)).toMatchObject({ applied: true, repeat: true, child: 'CON11' })
  expect(JSON.parse(again.text).note).toContain('đã áp dụng')
  expect((await revs('con11')).length).toBe(1)
  await approved('r2', 'set_child_bot_model', { action: 'model', childId: 'con11', childName: 'CON11', childMascot: 'aris', before: 'c1/mock-a', model: 'c1/mock-b' })
  await apply('r2', 'fleet.setModel')
  const m = JSON.parse((await apply('r2', 'fleet.setModel')).text)
  expect(m).toMatchObject({ applied: true, repeat: true }); expect(m.note).toContain('mock-b')
})
test('áp dụng mà giá trị đã đúng như vậy: không đăng thẻ bot-change, trả kết quả không có gì thay đổi', async () => {
  await mkChild('con15')
  await approved('s1', 'set_child_bot_model', { action: 'model', childId: 'con15', childName: 'CON15', childMascot: 'aris', before: 'c1/mock-b', model: 'c1/mock-a' })
  await approved('s2', 'set_child_instructions', plan('con15', 'CHI_DAN_CON'))
  const from = h.cards.length
  const m = await apply('s1', 'fleet.setModel')
  expect(m.ok).toBe(true)
  expect(JSON.parse(m.text)).toEqual({ applied: false, unchanged: true, note: expect.stringContaining('không có gì thay đổi') })
  const i = await apply('s2')
  expect(JSON.parse(i.text)).toMatchObject({ applied: false, unchanged: true })
  expect(h.cards.slice(from).filter((c) => c.kind === 'bot-change')).toEqual([])
  expect(await revs('con15')).toEqual([])
})
test('postCard lỗi sau khi ghi: vẫn thành công, ghi log', async () => {
  await mkChild('con12')
  await approved('e1', 'set_child_instructions', plan('con12', 'GHI_ROI'))
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  const post = vi.spyOn(h.rt.projector, 'postCard').mockRejectedValueOnce(new Error('hỏng thẻ'))
  try {
    const r = await apply('e1')
    expect(r.ok).toBe(true)
    expect((await botOf('con12')).instructions).toBe('GHI_ROI')
    expect(err).toHaveBeenCalledWith(expect.stringContaining('[fleet]'), 'hỏng thẻ')
  } finally { err.mockRestore(); post.mockRestore() }
})
