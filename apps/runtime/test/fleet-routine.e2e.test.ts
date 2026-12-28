import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { createRoutine, putSecret, recordDecision, schema } from '@aris/db'
import { RoutineTools } from '../src/routines/tools.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === 'object' && 'text' in x ? String((x as { text: unknown }).text) : '')).join('') : JSON.stringify(c)
const lastToolText = () => textOf(h.mock.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '')
const DAY = { kind: 'schedule', every: 'day', at: '07:30' }
const future = () => new Date(Date.now() + 24 * 3600_000).toISOString()
const routine = (ask: string, trigger: unknown, extra = {}) => h.mock.script({ when: h.once(h.said(ask)), reply: { toolCall: { name: 'create_child_routine', args: { bot_id: 'con', name: 'Bảng sáng', instruction: 'Lập bảng', trigger, ...extra } } } })
const mkChild = async (id: string) => {
  await h.db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: id.toUpperCase(), description: 'mô tả', instructions: 'x', modelProvider: 'c1', modelId: 'mock-a', createdByBotId: 'b1' })
  await h.db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: id })
}
let n = 0
const check = (args: Record<string, unknown>, botId = 'b1', runId = 'g1') => h.rt.gate.check({ botId, runId, toolCallId: `rc${++n}`, tool: 'create_child_routine', args: { bot_id: 'con', name: 'N', instruction: 'I', ...args } })
const rows = (botId: string) => h.db.select().from(schema.routine).where(eq(schema.routine.botId, botId))
const seed = (botId: string, o: { createdBy?: string; enabled?: boolean } = {}) =>
  h.db.transaction((tx) => createRoutine(tx, h.master, { spaceId: 's1', botId, name: 'S', instruction: 'i', trigger: DAY, createdBy: o.createdBy ?? 'bot:b1', enabled: o.enabled }))
const approved = (toolCallId: string, childId: string) => h.db.transaction((tx) => recordDecision(tx, h.master, {
  spaceId: 's1', botId: 'b1', runId: 'g1', toolCallId, tool: 'create_child_routine', verdict: 'allow', source: 'user', decidedBy: 'u1', decidedAt: new Date(),
  summary: JSON.stringify({ action: 'routine', childId, childName: childId.toUpperCase(), childMascot: 'aris', name: `R-${toolCallId}`, instruction: 'Lập bảng', trigger: DAY, describe: 'x', used: 0 }),
}))
const apply = (toolCallId: string) => h.rt.fleet.handleCall('space:s1', { type: 'computer.call', callId: 'a', botId: 'b1', runId: 'g1', tool: 'fleet.createRoutine', args: { toolCallId } } as never)

beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'b1'))
  await h.db.insert(schema.run).values({ id: 'g1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  await mkChild('con')
  await h.setMode('never')
})
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('có thẻ ở Không hỏi; tạo routine của con, created_by là bot cha', async () => {
  const from = h.cards.length
  routine('đặt lịch', DAY)
  await h.prompt('r1', 'đặt lịch'); await h.waitingCard('create_child_routine', from)
  const card = h.cardOf('create_child_routine', from)
  expect(JSON.parse(card.summary)).toMatchObject({ action: 'routine', childId: 'con', childName: 'CON', name: 'Bảng sáng', instruction: 'Lập bảng', used: 0 })
  expect(await rows('con')).toEqual([])
  await h.rt.gate.answer({ cardId: card.id as string, userId: 'u1', decision: 'once' }); await h.runIs('r1', 'completed')
  const [r] = await rows('con')
  expect(r).toMatchObject({ botId: 'con', createdBy: 'bot:b1', name: 'Bảng sáng', enabled: true })
  expect(lastToolText()).toContain('applied')
}, 120_000)

test('kết quả tool nói rõ lịch đã tạo; chạy lại thì báo đã áp dụng, không tạo thêm', async () => {
  await mkChild('conlap')
  await approved('lap1', 'conlap')
  const first = await apply('lap1')
  expect(first).toMatchObject({ ok: true }); expect(first.text).toContain('R-lap1'); expect(first.text).toContain('conlap'.toUpperCase())
  const again = await apply('lap1')
  expect(again).toMatchObject({ ok: true })
  expect(again.text).toContain('repeat'); expect(again.text).toContain('R-lap1'); expect(again.text).toContain('không cần làm lại')
  expect((await rows('conlap')).length).toBe(1)
})

test.each([
  ['webhook', { kind: 'webhook' }],
  ['github', { kind: 'github', events: ['push'] }],
  ['watch', { kind: 'watch', source: 'url', target: 'https://x.vn', intervalMin: 60 }],
])('kiểu %s bị từ chối', async (_n, t) => {
  const d = await check({ trigger: t })
  expect(d).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('Chỉ kiểu lịch') })
})

test('every minutes dưới 30 bị từ chối, đúng 30 qua', async () => {
  expect(await check({ trigger: { kind: 'schedule', every: 'minutes', minutes: 29 } })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('30 phút') })
  const from = h.cards.length
  const p = check({ trigger: { kind: 'schedule', every: 'minutes', minutes: 30 } })
  await h.waitingCard('create_child_routine', from)
  await h.rt.gate.answer({ cardId: h.cardOf('create_child_routine', from).id as string, userId: 'u1', decision: 'deny' })
  expect(await p).toMatchObject({ verdict: 'deny' })
})

test('cron dày hơn 30 phút bị từ chối', async () => {
  expect(await check({ trigger: { kind: 'schedule', every: 'cron', cron: '*/10 * * * *' } })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('30 phút') })
})

test('chạy một lần (once) qua, nhắc hẹn remind bị từ chối, once quá khứ bị từ chối', async () => {
  const from = h.cards.length
  const p = check({ trigger: { kind: 'once', at: future() } })
  await h.waitingCard('create_child_routine', from)
  await h.rt.gate.answer({ cardId: h.cardOf('create_child_routine', from).id as string, userId: 'u1', decision: 'deny' })
  await p
  expect(await check({ trigger: { kind: 'once', at: future(), remind: true } })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('Chỉ kiểu lịch') })
  expect(await check({ trigger: { kind: 'once', at: new Date(Date.now() - 3600_000).toISOString() } })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('đã qua') })
})

test('đủ 3 lịch đang bật do bot tạo thì từ chối; lịch do người tạo, lịch đã tắt không tính', async () => {
  await mkChild('con3')
  await seed('con3'); await seed('con3')
  await seed('con3', { createdBy: 'user:u1' }); await seed('con3', { enabled: false })
  // Mới có 2 lịch tính: còn chỗ cho lịch thứ ba.
  const plan = JSON.parse(await h.rt.fleet.preview('b1', 'g1', 'create_child_routine', { bot_id: 'con3', name: 'N', instruction: 'I', trigger: DAY }))
  expect(plan.used).toBe(2)
  await seed('con3')
  expect(await check({ bot_id: 'con3', trigger: DAY })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('3') })
})

test('hai thẻ duyệt đồng thời khi con có 2 lịch: đúng một lịch được tạo, giới hạn 3 đứng vững', async () => {
  await mkChild('conss')
  await seed('conss'); await seed('conss')
  await approved('ss1', 'conss'); await approved('ss2', 'conss')
  const r = await Promise.all([apply('ss1'), apply('ss2')])
  expect(r.filter((x) => x.ok).length).toBe(1)
  expect(r.find((x) => !x.ok)!.text).toContain('3')
  expect((await rows('conss')).filter((x) => x.createdBy === 'bot:b1').length).toBe(3)
})

test('lượt routine không dùng được tool', async () => {
  await h.db.insert(schema.run).values({ id: 'g9', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed', trigger: 'routine' })
  const d = await check({ trigger: DAY }, 'b1', 'g9')
  expect(d).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('người dùng bắt đầu') })
})

test('bot cha không xem được: routine.list của cha không có lịch của con', async () => {
  await mkChild('conxem')
  const mine = await seed('conxem')
  const tools = new RoutineTools({ db: h.db, master: h.master, skip: () => {} })
  const r = await tools.handleCall('space:s1', { type: 'computer.call', callId: 'l', botId: 'b1', tool: 'routine.list', args: {} } as never)
  expect(r).toMatchObject({ ok: true }); expect(r.text).not.toContain(mine.id)
})

// Sửa sau review Task 6.
test.each([
  ['cron dày cuối ngày (20:50 và 21:00)', '0,50 0,5,10,15,20,21 * * *'],
  ['cron chỉ dày vào một tháng trong năm', '*/10 * * 11 *'],
])('khoảng cách đo hết năm: %s bị từ chối', async (_n, cron) => {
  expect(await check({ trigger: { kind: 'schedule', every: 'cron', cron } })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('30 phút') })
})
test.each([
  ['hour', { kind: 'schedule', every: 'hour' }],
  ['weekday', { kind: 'schedule', every: 'weekday', at: '08:00' }],
  ['đúng 30 phút', { kind: 'schedule', every: 'minutes', minutes: 30 }],
  ['cron hiếm (nhiều năm mới chạy)', { kind: 'schedule', every: 'cron', cron: '0 0 29 2 *' }],
])('dương tính: %s qua và ra thẻ', async (_n, trigger) => {
  const plan = JSON.parse(await h.rt.fleet.preview('b1', 'g1', 'create_child_routine', { bot_id: 'con', name: 'N', instruction: 'I', trigger }))
  expect(plan).toMatchObject({ action: 'routine', childId: 'con' })
})
test('name, instruction quá dài bị từ chối ngay ở preview', async () => {
  expect(await check({ name: 'x'.repeat(201), trigger: DAY })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('200') })
  expect(await check({ instruction: 'x'.repeat(16 * 1024 + 1), trigger: DAY })).toMatchObject({ verdict: 'deny', reason: expect.stringContaining('dài') })
})
test('instruction chứa bí mật cấp space bị từ chối, lý do không lộ giá trị', async () => {
  const secret = 'BI_MAT_ROUTINE_SPACE_98765'
  await h.db.transaction((tx) => putSecret(tx, h.master, { spaceId: 's1', name: 'api/lich', value: secret, createdBy: 'u1' }))
  const d = await check({ instruction: `gọi ${secret}`, trigger: DAY })
  expect(d).toMatchObject({ verdict: 'deny' }); expect((d as { reason: string }).reason).not.toContain(secret)
})
test('hai lần áp dụng cùng một quyết định đồng thời khi đã đủ 2 lịch: một tạo, một báo lặp', async () => {
  await mkChild('conlap2'); await seed('conlap2'); await seed('conlap2')
  await approved('same1', 'conlap2')
  const r = await Promise.all([apply('same1'), apply('same1')])
  expect(r.every((x) => x.ok)).toBe(true)
  expect(r.filter((x) => x.text.includes('repeat')).length).toBe(1)
  expect((await rows('conlap2')).length).toBe(3)
})

test('lượt routine của bot con: đặt, đổi, huỷ lịch và nhắc hẹn luôn qua thẻ không có "Luôn cho phép", kể cả Không hỏi; bot thường thì không', async () => {
  await mkChild('conr')
  await h.db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'conr'))
  const [th] = await h.db.select().from(schema.thread).where(eq(schema.thread.botId, 'conr'))
  await h.db.insert(schema.run).values({ id: 'rr-con', orgId: 'o1', spaceId: 's1', threadId: th!.id, botId: 'conr', trigger: 'routine', status: 'running' })
  for (const tool of ['schedule_create', 'schedule_update', 'schedule_cancel', 'remind_me']) {
    const from = h.cards.length
    const out = h.rt.gate.check({ botId: 'conr', runId: 'rr-con', toolCallId: `rr-${tool}`, tool, args: { id: 'x', name: 'n', instruction: 'i', trigger: DAY, text: 't' } })
    await h.waitingCard(tool, from)
    const card = h.cardOf(tool, from)
    expect(card).toMatchObject({ noAlways: true, reason: expect.stringContaining('Lịch của bot con') })
    await h.rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
    expect(await out).toMatchObject({ verdict: 'deny' })
  }
  await h.db.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, 'rr-con'))
  // Bot không phải con: lượt routine giữ quyền như chế độ của nó.
  await h.db.insert(schema.run).values({ id: 'rr-thuong', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'routine', status: 'completed' })
  expect(await h.rt.gate.check({ botId: 'b1', runId: 'rr-thuong', toolCallId: 'rr-t1', tool: 'schedule_create', args: { name: 'n', instruction: 'i', trigger: DAY } })).toEqual({ verdict: 'allow' })
}, 60_000)

test('lượt do bot giao: huỷ lịch cũng phải qua thẻ', async () => {
  await h.db.insert(schema.run).values({ id: 'bm-huy', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'bot_message', status: 'completed' })
  const from = h.cards.length
  const out = h.rt.gate.check({ botId: 'b1', runId: 'bm-huy', toolCallId: 'bm-h1', tool: 'schedule_cancel', args: { id: 'x' } })
  await h.waitingCard('schedule_cancel', from)
  await h.rt.gate.answer({ cardId: h.cardOf('schedule_cancel', from).id, userId: 'u1', decision: 'deny' })
  expect(await out).toMatchObject({ verdict: 'deny' })
}, 60_000)

test('schedule_update: lịch do bot khác đặt không đổi được trigger, đổi tên thì được; lịch của mình đổi được', async () => {
  await mkChild('conu')
  const tools = new RoutineTools({ db: h.db, master: h.master, skip: () => {} })
  const call = (id: string, args: Record<string, unknown>) => tools.handleCall('space:s1', { type: 'computer.call', callId: 'u', botId: 'conu', tool: 'routine.update', args: { id, ...args } } as never)
  const ofParent = await seed('conu')
  const dense = { kind: 'schedule', every: 'hour' }
  expect(await call(ofParent.id, { trigger: dense })).toMatchObject({ ok: false, text: expect.stringContaining('[DENIED]') })
  expect((await rows('conu')).find((r) => r.id === ofParent.id)?.trigger).toMatchObject(DAY)
  expect(await call(ofParent.id, { name: 'Tên mới' })).toMatchObject({ ok: true })
  const mine = await seed('conu', { createdBy: 'bot:conu' })
  expect(await call(mine.id, { trigger: dense })).toMatchObject({ ok: true })
  const byUser = await seed('conu', { createdBy: 'user:u1' })
  expect(await call(byUser.id, { trigger: dense })).toMatchObject({ ok: true })
}, 60_000)
