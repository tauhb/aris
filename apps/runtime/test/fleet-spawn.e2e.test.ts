import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { listBotVersions, openJson, putSecret, recordDecision, schema, unwrapSpaceKey } from '@aris/db'
import { personSession } from '../src/session-key.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && 'text' in x ? String((x as { text: unknown }).text) : '')).join('') : JSON.stringify(c)
/** Kết quả tool cuối cùng trong request gần nhất của model. */
const lastToolText = () => textOf(h.mock.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '')
const spawn = (ask: string, args: Record<string, unknown> = {}) => h.mock.script({ when: h.once(h.said(ask)), reply: { toolCall: { name: 'spawn_bot', args: { name: 'Tín', description: 'Lấy số liệu', instructions: 'CHI_DAN_TIN', ...args } } } })
const kids = () => h.db.select().from(schema.bot).where(eq(schema.bot.createdByBotId, 'b1'))
const check = (toolCallId: string, args: Record<string, unknown>, botId = 'b1') => h.rt.gate.check({ botId, runId: 'g1', toolCallId, tool: 'spawn_bot', args: { name: 'X', description: 'd', instructions: 'i', ...args } })
const fill = async (n: number, tag: string) => {
  const have = (await kids()).filter((k) => !k.archivedAt).length
  for (let i = have; i < n; i++) await h.db.insert(schema.bot).values({ id: `${tag}${i}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `${tag}${i}`, instructions: 'x', modelProvider: 'c1', modelId: 'mock-a', createdByBotId: 'b1' })
}
const clearKids = async () => { await h.db.delete(schema.bot).where(eq(schema.bot.createdByBotId, 'b1')) }

beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'b1'))
  await h.db.insert(schema.run).values({ id: 'g1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
})
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('có thẻ ở Không hỏi; cho phép thì tạo đúng định nghĩa bot con', async () => {
  await h.setMode('never')
  const from = h.cards.length
  spawn('tạo tín')
  await h.prompt('s1', 'tạo tín')
  await h.waitingCard('spawn_bot', from)
  expect(await kids()).toEqual([])
  await h.rt.gate.answer({ cardId: h.cardOf('spawn_bot', from).id, userId: 'u1', decision: 'once' })
  await h.runIs('s1', 'completed')
  const [c] = await kids()
  expect(c).toMatchObject({ name: 'Tín', spaceId: 's1', ownerId: 'u1', instructions: 'CHI_DAN_TIN', approvalMode: 'risky', computerKind: 'team', computerId: null, fleetEnabled: false, modelProvider: 'c1', modelId: 'mock-a' })
  expect(h.cards.slice(from).some((x) => x.kind === 'bot-spawned' && x.botId === c!.id && x.byName === 'Aris')).toBe(true)
  expect((await h.db.select().from(schema.thread).where(eq(schema.thread.botId, c!.id))).length).toBe(1)
  expect(h.cards.slice(from).some((x) => x.kind === 'bot-created' && x.byName === 'Aris')).toBe(true)
  // NC16: bot con có ngay bản 1 do bot cha tạo.
  expect(await listBotVersions(h.db, h.master, { botId: c!.id, limit: 5 })).toMatchObject([{ version: 1, source: 'initial', by: 'bot:b1' }])
}, 120_000)
test('bot cha đang Hỏi thì bot con cũng Hỏi', async () => {
  await h.setMode('ask')
  const from = h.cards.length
  spawn('tạo con hỏi', { name: 'ConHoi' })
  await h.prompt('s1b', 'tạo con hỏi'); await h.waitingCard('spawn_bot', from)
  await h.rt.gate.answer({ cardId: h.cardOf('spawn_bot', from).id, userId: 'u1', decision: 'once' })
  await h.runIs('s1b', 'completed')
  expect((await kids()).find((k) => k.name === 'ConHoi')?.approvalMode).toBe('ask')
  await h.db.delete(schema.bot).where(eq(schema.bot.name, 'ConHoi'))
}, 120_000)
test('Tự động không tự cho phép; "always" bị từ chối', async () => {
  await h.setMode('auto'); const from = h.cards.length
  spawn('tạo hà', { name: 'Hà' })
  await h.prompt('s2', 'tạo hà'); await h.waitingCard('spawn_bot', from)
  const id = h.cardOf('spawn_bot', from).id
  await expect(h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'always' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'deny' })
  await h.runIs('s2', 'completed')
  expect((await kids()).some((k) => k.name === 'Hà')).toBe(false)
}, 120_000)
test('luật Cho phép không bỏ qua được thẻ', async () => {
  await h.setMode('ask')
  await h.db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool: 'spawn_bot', pattern: '*', createdBy: 'u1' })
  const from = h.cards.length
  spawn('tạo lan', { name: 'Lan' })
  await h.prompt('s3', 'tạo lan'); await h.waitingCard('spawn_bot', from)
  await h.rt.gate.answer({ cardId: h.cardOf('spawn_bot', from).id, userId: 'u1', decision: 'deny' }); await h.runIs('s3', 'completed')
  expect((await kids()).some((k) => k.name === 'Lan')).toBe(false)
}, 120_000)
test('áp dụng nội dung người sửa trên thẻ, không phải tham số bot', async () => {
  const from = h.cards.length
  spawn('tạo sửa', { name: 'Sửa' })
  await h.prompt('s4', 'tạo sửa'); await h.waitingCard('spawn_bot', from)
  await h.rt.gate.answer({ cardId: h.cardOf('spawn_bot', from).id, userId: 'u1', decision: 'once', edited: 'NGUOI_SUA' })
  await h.runIs('s4', 'completed')
  expect((await kids()).find((k) => k.name === 'Sửa')?.instructions).toBe('NGUOI_SUA')
}, 120_000)
test('trùng tên bot đang hoạt động: từ chối, không có thẻ', async () => {
  const from = h.cards.length
  spawn('tạo trùng', { name: 'Aris' })
  await h.prompt('s5', 'tạo trùng'); await h.runIs('s5', 'completed')
  expect(h.cards.slice(from).some((x) => x.kind === 'tool-approval' && x.tool === 'spawn_bot')).toBe(false)
  expect(lastToolText()).toContain('trùng')
  expect((await kids()).some((k) => k.name === 'Aris')).toBe(false)
}, 120_000)
test('bot con không tạo được bot cháu', async () => {
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'ConB2', instructions: 'x', modelProvider: 'c1', modelId: 'mock-a', createdByBotId: 'b1', fleetEnabled: true })
  await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b2' })
  await h.db.insert(schema.run).values({ id: 'g2', orgId: 'o1', spaceId: 's1', threadId: (await h.db.select().from(schema.thread).where(eq(schema.thread.botId, 'b2')))[0]!.id, botId: 'b2', status: 'completed' })
  const d = await h.rt.gate.check({ botId: 'b2', runId: 'g2', toolCallId: 'k1', tool: 'spawn_bot', args: { name: 'Chau', description: 'd', instructions: 'i' } })
  expect(d).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('bot cháu') })
})
test('đủ 10 con thì từ chối', async () => {
  await clearKids(); await fill(10, 'full')
  const d = await check('k2', { name: 'Mười một' })
  expect(d).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('10') })
  await expect(h.rt.fleet.preview('b1', 'g1', 'spawn_bot', { name: 'Mười một', description: 'd', instructions: 'i' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await clearKids()
})
test('chỉ dẫn quá 20.000 ký tự hoặc chứa bí mật: từ chối', async () => {
  const long = await check('k3', { instructions: 'x'.repeat(20001) })
  expect(long).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('20000') })
  const secret = 'GIA_TRI_BI_MAT_SPACE_12345'
  await h.db.transaction((tx) => putSecret(tx, h.master, { spaceId: 's1', name: 'api/khoa', value: secret, createdBy: 'u1' }))
  const d = await check('k4', { instructions: `dùng ${secret} nhé` })
  expect(d).toMatchObject({ verdict: 'deny' })
  expect((d as { reason: string }).reason).not.toContain(secret)
})
test('chạy lại không tạo hai lần', async () => {
  await clearKids()
  const from = h.cards.length
  spawn('tạo hai', { name: 'Hai' })
  await h.prompt('s6', 'tạo hai'); await h.waitingCard('spawn_bot', from)
  const card = h.cardOf('spawn_bot', from)
  await h.rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' })
  await h.runIs('s6', 'completed')
  const [d] = await h.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, card.id))
  const again = await h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'r', botId: 'b1', runId: 's6', tool: 'fleet.spawn', args: { toolCallId: d!.toolCallId } } as never)
  expect(again.ok).toBe(true)
  expect((await kids()).filter((k) => k.name === 'Hai').length).toBe(1)
}, 120_000)
test('thẻ chờ mà đã đủ 10 lúc bấm: từ chối lúc áp dụng', async () => {
  await clearKids()
  const from = h.cards.length
  spawn('tạo muộn', { name: 'Muộn' })
  await h.prompt('s7', 'tạo muộn'); await h.waitingCard('spawn_bot', from)
  await fill(10, 'late')
  await h.rt.gate.answer({ cardId: h.cardOf('spawn_bot', from).id, userId: 'u1', decision: 'once' })
  await h.runIs('s7', 'completed')
  expect(lastToolText()).toContain('10')
  expect((await kids()).some((k) => k.name === 'Muộn')).toBe(false)
}, 120_000)

// Sửa sau review Task 4.
const approved = (toolCallId: string, args: Record<string, unknown>) => h.db.transaction((tx) => recordDecision(tx, h.master, {
  spaceId: 's1', botId: 'b1', runId: 'g1', toolCallId, tool: 'spawn_bot', verdict: 'allow', source: 'user', decidedBy: 'u1', decidedAt: new Date(),
  summary: JSON.stringify({ action: 'spawn', name: 'X', description: 'd', mascot: 'aris', model: 'c1/mock-a', instructions: 'i', ...args }),
}))
const apply = (toolCallId: string) => h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'a', botId: 'b1', runId: 'g1', tool: 'fleet.spawn', args: { toolCallId } } as never)
test('hai quyết định đồng thời cùng tên: đúng một bot được tạo', async () => {
  await clearKids()
  await approved('p1', { name: 'Song Song' }); await approved('p2', { name: 'song song' })
  const r = await Promise.all([apply('p1'), apply('p2')])
  expect(r.filter((x) => x.ok).length).toBe(1)
  expect(r.find((x) => !x.ok)!.text).toContain('trùng')
  expect((await kids()).length).toBe(1)
})
test('hai quyết định đồng thời khi có 9 con: không vượt 10', async () => {
  await clearKids(); await fill(9, 'nine')
  await approved('p3', { name: 'Mười A' }); await approved('p4', { name: 'Mười B' })
  const r = await Promise.all([apply('p3'), apply('p4')])
  expect(r.filter((x) => x.ok).length).toBe(1)
  expect(r.find((x) => !x.ok)!.text).toContain('10')
  expect((await kids()).length).toBe(10)
  await clearKids()
})
test('chạy lại qua cửa duyệt: allow, kết quả lặp vẫn có tên, kể cả khi đó là con thứ 10', async () => {
  await clearKids(); await fill(9, 'rep')
  const from = h.cards.length
  spawn('tạo mười', { name: 'Con Mười' })
  await h.prompt('s8', 'tạo mười'); await h.waitingCard('spawn_bot', from)
  const cardId = h.cardOf('spawn_bot', from).id
  await h.rt.gate.answer({ cardId, userId: 'u1', decision: 'once' }); await h.runIs('s8', 'completed')
  expect((await kids()).length).toBe(10)
  const [d] = await h.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, cardId))
  const again = await h.rt.gate.check({ botId: 'b1', runId: 's8', toolCallId: d!.toolCallId, tool: 'spawn_bot', args: { name: 'Con Mười', description: 'Lấy số liệu', instructions: 'CHI_DAN_TIN' } })
  expect(again).toEqual({ verdict: 'allow' })
  const r = await h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'a', botId: 'b1', runId: 's8', tool: 'fleet.spawn', args: { toolCallId: d!.toolCallId } } as never)
  expect(r.ok).toBe(true); expect(r.text).toContain('Con Mười'); expect(r.text).toContain('message_bot')
  expect((await kids()).length).toBe(10)
  await clearKids()
}, 120_000)
test('update_bot_settings chạy lại qua cửa duyệt sau khi đã áp dụng: allow', async () => {
  const from = h.cards.length
  h.mock.script({ when: h.once(h.said('đổi mô tả')), reply: { toolCall: { name: 'update_bot_settings', args: { description: 'MO_TA_MOI_CUA_ARIS' } } } })
  await h.prompt('s9', 'đổi mô tả'); await h.waitingCard('update_bot_settings', from)
  const cardId = h.cardOf('update_bot_settings', from).id
  await h.rt.gate.answer({ cardId, userId: 'u1', decision: 'once' }); await h.runIs('s9', 'completed')
  const [d] = await h.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, cardId))
  expect(d!.appliedAt).toBeTruthy()
  const again = await h.rt.gate.check({ botId: 'b1', runId: 's9', toolCallId: d!.toolCallId, tool: 'update_bot_settings', args: { description: 'MO_TA_MOI_CUA_ARIS' } })
  expect(again).toEqual({ verdict: 'allow' })
}, 120_000)
test('chỉ dẫn đúng 20.000 ký tự đi trọn vòng; thinking chép từ cha', async () => {
  await clearKids()
  await h.db.update(schema.bot).set({ thinking: 'high' }).where(eq(schema.bot.id, 'b1'))
  const from = h.cards.length
  spawn('tạo dài', { name: 'Dài', instructions: 'x'.repeat(20000) })
  await h.prompt('s10', 'tạo dài'); await h.waitingCard('spawn_bot', from)
  await h.rt.gate.answer({ cardId: h.cardOf('spawn_bot', from).id, userId: 'u1', decision: 'once' }); await h.runIs('s10', 'completed')
  const c = (await kids()).find((k) => k.name === 'Dài')
  expect(c?.instructions.length).toBe(20000); expect(c?.thinking).toBe('high')
  await h.db.update(schema.bot).set({ thinking: null }).where(eq(schema.bot.id, 'b1'))
}, 120_000)
test('edited chứa bí mật hoặc quá dài bị từ chối, thẻ vẫn chờ', async () => {
  const from = h.cards.length
  spawn('tạo sửa xấu', { name: 'SửaXấu' })
  await h.prompt('s11', 'tạo sửa xấu'); await h.waitingCard('spawn_bot', from)
  const id = h.cardOf('spawn_bot', from).id
  await expect(h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'once', edited: 'dùng GIA_TRI_BI_MAT_SPACE_12345' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await expect(h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'once', edited: 'x'.repeat(20001) })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await expect(h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'once', edited: '   \n ' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'deny' }); await h.runIs('s11', 'completed')
}, 120_000)
test('trùng tên khác hoa thường bị từ chối; model và mascot mặc định cũng được kiểm', async () => {
  const d = await check('q1', { name: 'ARIS' })
  expect(d).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('trùng') })
  const [orig] = await h.db.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  await h.db.update(schema.bot).set({ mascot: 'khong-co-linh-vat' }).where(eq(schema.bot.id, 'b1'))
  try {
    expect(await check('q2', { name: 'Mascot Hỏng' })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('linh vật') })
  } finally { await h.db.update(schema.bot).set({ mascot: orig!.mascot }).where(eq(schema.bot.id, 'b1')) }
})

test('Làm ở đây: không tạo bot, model được bảo tự làm, thẻ ghi đúng; lời gọi lặp nhận đúng câu đó', async () => {
  await clearKids()
  await h.setMode('never')
  const from = h.cards.length
  spawn('tạo để tự làm', { name: 'TựLàm' })
  await h.prompt('h1', 'tạo để tự làm'); await h.waitingCard('spawn_bot', from)
  const id = h.cardOf('spawn_bot', from).id
  await h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'here' })
  await h.runIs('h1', 'completed')
  expect(await kids()).toEqual([])
  expect(JSON.stringify(h.mock.requests.at(-1)!.messages)).toContain('tự làm việc này')
  expect(h.cards.slice(from).some((c) => c.kind === 'tool-approval' && c.id === id && c.state === 'here')).toBe(true)
  const [d] = await h.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, id))
  expect(d).toMatchObject({ verdict: 'deny', source: 'user' })
  const again = await h.rt.gate.check({ botId: 'b1', runId: 'h1', toolCallId: d!.toolCallId, tool: 'spawn_bot', args: { name: 'TựLàm', description: 'd', instructions: 'x' } })
  expect(again).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('tự làm việc này') })
}, 120_000)

test('Làm ở đây chỉ dùng được cho thẻ tạo bot, không kèm sửa chỉ dẫn', async () => {
  await h.setMode('never')
  const from = h.cards.length
  h.mock.script({ when: h.once(h.said('đổi mô tả để thử')), reply: { toolCall: { name: 'update_bot_settings', args: { description: 'THU_HERE' } } } })
  await h.prompt('h2', 'đổi mô tả để thử'); await h.waitingCard('update_bot_settings', from)
  const id = h.cardOf('update_bot_settings', from).id
  await expect(h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'here' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await h.rt.gate.answer({ cardId: id, userId: 'u1', decision: 'deny' }); await h.runIs('h2', 'completed')
  const from2 = h.cards.length
  spawn('tạo kèm sửa', { name: 'KèmSửa' })
  await h.prompt('h3', 'tạo kèm sửa'); await h.waitingCard('spawn_bot', from2)
  const id2 = h.cardOf('spawn_bot', from2).id
  await expect(h.rt.gate.answer({ cardId: id2, userId: 'u1', decision: 'here', edited: 'x' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await h.rt.gate.answer({ cardId: id2, userId: 'u1', decision: 'deny' }); await h.runIs('h3', 'completed')
}, 120_000)

// Thread riêng từng người: bot con mở thread đầu cho người bấm duyệt; không có người bấm thì người của lượt gọi.
const member = async (id: string, role: 'admin' | 'member') => {
  await h.db.insert(schema.user).values({ id, name: id.toUpperCase(), email: `${id}@x.vn` }).onConflictDoNothing()
  await h.db.insert(schema.spaceMember).values({ spaceId: 's1', userId: id, orgId: 'o1', role }).onConflictDoNothing()
  const [th] = await h.db.insert(schema.thread).values({ id: `th-${id}`, orgId: 'o1', spaceId: 's1', botId: 'b1', userId: id }).onConflictDoNothing().returning()
  return th?.id ?? `th-${id}`
}
const cardsIn = async (threadId: string) => {
  const key = unwrapSpaceKey(h.master, (await h.db.select().from(schema.spaceKey))[0]!.wrappedKey, 's1')
  const rows = await h.db.select().from(schema.message).where(eq(schema.message.threadId, threadId))
  return rows.flatMap((m) => openJson<any[]>(key, m.blocks, `message:${m.id}:${m.spaceId}`).filter((b) => b.type === 'card').map((b) => b.card.kind as string))
}

test('bot con tạo qua thẻ: thread đầu là của người bấm duyệt, chủ bot con vẫn là chủ bot cha', async () => {
  await clearKids()
  await member('u2', 'admin')
  const th3 = await member('u3', 'member')
  const from = h.cards.length
  spawn('tạo cho người duyệt', { name: 'Duyệt' })
  await h.db.insert(schema.run).values({ id: 'p-u3', orgId: 'o1', spaceId: 's1', threadId: th3, botId: 'b1', userId: 'u3' })
  await h.rt.supervisor.prompt({ botId: personSession('b1', th3), runId: 'p-u3', text: 'tạo cho người duyệt', mode: 'followup' })
  await h.waitingCard('spawn_bot', from)
  await h.rt.gate.answer({ cardId: h.cardOf('spawn_bot', from).id, userId: 'u2', decision: 'once' })
  await h.runIs('p-u3', 'completed')
  const c = (await kids()).find((k) => k.name === 'Duyệt')!
  expect(c.ownerId).toBe('u1')
  const ths = await h.db.select().from(schema.thread).where(eq(schema.thread.botId, c.id))
  expect(ths.map((t) => t.userId)).toEqual(['u2'])
  expect(await cardsIn(ths[0]!.id)).toContain('bot-created')
}, 120_000)

test('quyết định không ghi người bấm: thread đầu của bot con là của người ở lượt gọi', async () => {
  await clearKids()
  const th3 = await member('u3', 'member')
  await h.db.insert(schema.run).values({ id: 'g-u3', orgId: 'o1', spaceId: 's1', threadId: th3, botId: 'b1', userId: 'u3', status: 'completed' })
  await h.db.transaction((tx) => recordDecision(tx, h.master, {
    spaceId: 's1', botId: 'b1', runId: 'g-u3', toolCallId: 'n1', tool: 'spawn_bot', verdict: 'allow', source: 'user', decidedBy: null, decidedAt: new Date(),
    summary: JSON.stringify({ action: 'spawn', name: 'Tự Duyệt', description: 'd', mascot: 'aris', model: 'c1/mock-a', instructions: 'i' }),
  }))
  const r = await h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'a', botId: 'b1', runId: 'g-u3', tool: 'fleet.spawn', args: { toolCallId: 'n1' } } as never)
  expect(r.ok).toBe(true)
  const c = (await kids()).find((k) => k.name === 'Tự Duyệt')!
  expect(c.ownerId).toBe('u1')
  const ths = await h.db.select().from(schema.thread).where(and(eq(schema.thread.botId, c.id), eq(schema.thread.kind, 'bot')))
  expect(ths.map((t) => t.userId)).toEqual(['u3'])
  expect(await cardsIn(ths[0]!.id)).toContain('bot-created')
  await clearKids()
})
