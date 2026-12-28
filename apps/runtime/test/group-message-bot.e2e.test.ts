import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { addBotMessage, personOfTurn, schema } from '@aris/db'
import { BotMessages } from '../src/bots/messages.ts'
import type { PromptInput } from '../src/supervisor.ts'
import { groupSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness({ extraBots: [['b3', 'Cam']] }) })
afterAll(async () => { await h.close() })

const includes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)
const msg = (to: string, text: string) => ({ name: 'message_bot', args: { to, text } })
const runOf = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
/** Seq lớn nhất của tin bot mà một lượt đã đăng trong thread nhóm. */
const seqOfRun = async (runId: string) => {
  const rows = await h.db.select({ seq: schema.message.seq }).from(schema.message).where(and(eq(schema.message.runId, runId), eq(schema.message.role, 'bot')))
  return Math.max(...rows.map((r) => r.seq))
}

/** Luật tần suất cặp bot (NC5) đếm xuyên chuỗi và xuyên test: harness chung dồn mọi lời giao b1-b2 vào cùng một cửa sổ 10 phút. Đẩy dòng cũ về 1 giờ trước để test sau không dính trần của test trước. */
const relaxPairRate = () => h.db.update(schema.botMessage).set({ createdAt: new Date(Date.now() - 3_600_000) })

test('đăng vào nhóm, bot đích trả lời trong nhóm, đủ kết quả thì bot gọi được đánh thức đúng một lần, không có gì ở thread riêng', async () => {
  h.mock.script({ when: includes('giao đi'), reply: { toolCall: msg('Binh', 'tính giúp 2+2') } })
  h.mock.script({ when: includes('tính giúp 2+2'), reply: { text: 'BẰNG-4' } })
  h.mock.script({ when: includes('Kết quả các việc bạn đã giao'), reply: { text: 'TỔNG-HỢP-XONG' } })
  const before = h.mock.requests.length
  await h.wakeUser('giao đi', ['b1'])
  await h.until(async () => JSON.stringify(await h.msgs(h.threadId)).includes('TỔNG-HỢP-XONG'))
  const all = JSON.stringify(await h.msgs(h.threadId))
  expect(all).toContain('@Binh tính giúp 2+2')
  expect(all).toContain('BẰNG-4')
  expect(JSON.stringify(await h.msgs('th-b2'))).not.toContain('BẰNG-4')
  expect(JSON.stringify(await h.msgs('th-b1'))).not.toContain('TỔNG-HỢP-XONG')
  const runs = await h.db.select().from(schema.run).where(eq(schema.run.threadId, h.threadId))
  expect(runs.filter((r) => r.botId === 'b1' && r.trigger === 'bot_message').length).toBe(1)
  expect(runs.find((r) => r.botId === 'b2' && r.trigger === 'bot_message')?.quiet).toBe(true)
  // Bot đích không đọc lời giao hai lần, bot gọi không đọc kết quả hai lần.
  const toB2 = h.mock.requests.slice(before).find((r) => r.lastUserText?.includes('tính giúp 2+2'))!
  expect(toB2.lastUserText!.match(/tính giúp 2\+2/g)?.length).toBe(1)
  const back = h.mock.requests.slice(before).find((r) => r.lastUserText?.includes('Kết quả các việc bạn đã giao'))!
  expect(back.lastUserText!.match(/BẰNG-4/g)?.length).toBe(1)
  // Câu trả lời ngắn không gọi tool vẫn là kết quả: lượt của bot đích xong sau đúng một lời gọi model, không có lời nhắc nào nữa.
  expect(runs.find((r) => r.botId === 'b2' && r.trigger === 'bot_message')?.status).toBe('completed')
  expect(h.mock.requests.slice(before).filter((r) => JSON.stringify(r.messages).includes('CHI-DAN-Binh')).length).toBe(1)
})

// Phải chạy ngay sau test đầu, khi b1 đã đọc hết nhóm: tin nhiễm nào khác b1 chưa đọc sẽ làm test này đúng vì lý do khác.
test('kết quả từ lượt nhiễm bị skip khi đọc nhóm mà lượt của bot gọi vẫn mang nhiễm và sàn', async () => {
  // Trễ một chút: lượt gọi đóng sau lời gọi, kết quả về trước lúc đó thì không giao.
  h.mock.script({ when: includes('NHỜ-RIÊNG'), reply: { text: 'KQ-RIÊNG' }, delayMs: 500 })
  await h.seedBot('b1', 'nguồn nhiễm', { tainted: true, source: 'web-kq' })
  const before = h.mock.requests.length
  const r = await h.sendInGroup('b1', 'Binh', 'NHỜ-RIÊNG', { status: 'completed' })
  const m = schema.botMessage
  await h.until(async () => { const [x] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, r.messageId)); return !!x?.d })
  const [row] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, r.messageId))
  await h.done(row!.d!)
  // Lượt của b2 nhiễm vì đọc tin nhiễm của b1 trong nhóm.
  expect(await runOf(r.newRunId)).toMatchObject({ tainted: true, taintSource: 'web-kq' })
  const back = h.mock.requests.slice(before).find((x) => x.lastUserText?.includes('Kết quả các việc bạn đã giao'))!
  expect(back.lastUserText!.match(/KQ-RIÊNG/g)?.length).toBe(1)
  expect(back.lastUserText).not.toContain('<group')
  // Tin của b2 đã bị skip nhưng read_seq vẫn đi qua, nên nhiễm chỉ có thể đến từ đường giao kết quả.
  expect(await h.readSeq('b1')).toBeGreaterThanOrEqual(await seqOfRun(r.newRunId))
  expect(await runOf(row!.d!)).toMatchObject({ tainted: true, taintSource: 'web-kq', approvalFloor: 'ask', threadId: h.threadId })
})

test('lời giao trong nhóm mang người khởi động (R13): lượt nhận và lượt nhận kết quả có started_by, tin giao có origin; không có người thì vẫn không có', async () => {
  h.mock.script({ when: includes('NHỜ-CÓ-NGƯỜI'), reply: { text: 'KQ-CÓ-NGƯỜI' }, delayMs: 500 })
  const r = await h.sendInGroup('b1', 'Binh', 'NHỜ-CÓ-NGƯỜI', { status: 'completed', startedBy: 'u1' })
  expect(await runOf(r.newRunId)).toMatchObject({ startedBy: 'u1', threadId: h.threadId })
  const m = schema.botMessage
  const [ask] = await h.db.select({ origin: m.originUserId }).from(m).where(eq(m.id, r.messageId))
  expect(ask?.origin).toBe('u1')
  expect(await personOfTurn(h.db, { session: groupSession('b2', h.threadId), runId: r.newRunId })).toBe('u1')
  await h.until(async () => { const [x] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, r.messageId)); return !!x?.d })
  const [row] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, r.messageId))
  await h.done(row!.d!)
  expect(await runOf(row!.d!)).toMatchObject({ startedBy: 'u1', botId: 'b1' })
  expect(await personOfTurn(h.db, { session: groupSession('b1', h.threadId), runId: row!.d! })).toBe('u1')

  h.mock.script({ when: includes('NHỜ-KHÔNG-NGƯỜI'), reply: { text: 'KQ-KHÔNG-NGƯỜI' }, delayMs: 500 })
  const n = await h.sendInGroup('b1', 'Binh', 'NHỜ-KHÔNG-NGƯỜI', { status: 'completed' })
  expect((await runOf(n.newRunId)).startedBy).toBeNull()
  expect(await personOfTurn(h.db, { session: groupSession('b2', h.threadId), runId: n.newRunId })).toBeNull()
  await h.until(async () => { const [x] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, n.messageId)); return !!x?.d })
  const [nrow] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, n.messageId))
  await h.done(nrow!.d!)
})

test('lượt nhóm đã có lời người khác (others_joined): lời giao và lượt nhận kết quả không mang người khởi động, cờ đi theo', async () => {
  h.mock.script({ when: includes('NHỜ-CÓ-NGƯỜI-KHÁC'), reply: { text: 'KQ-NGƯỜI-KHÁC' }, delayMs: 500 })
  const r = await h.sendInGroup('b1', 'Binh', 'NHỜ-CÓ-NGƯỜI-KHÁC', { status: 'completed', startedBy: 'u1', othersJoined: true })
  expect(await runOf(r.newRunId)).toMatchObject({ startedBy: null })
  const m = schema.botMessage
  const [ask] = await h.db.select({ origin: m.originUserId }).from(m).where(eq(m.id, r.messageId))
  expect(ask?.origin).toBeNull()
  expect(await personOfTurn(h.db, { session: groupSession('b2', h.threadId), runId: r.newRunId })).toBeNull()
  await h.until(async () => { const [x] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, r.messageId)); return !!x?.d })
  const [row] = await h.db.select({ d: m.deliveredRunId }).from(m).where(eq(m.id, r.messageId))
  await h.done(row!.d!)
  expect(await runOf(row!.d!)).toMatchObject({ startedBy: null, othersJoined: true, botId: 'b1' })
  expect(await personOfTurn(h.db, { session: groupSession('b1', h.threadId), runId: row!.d! })).toBeNull()
})

test('nudge: lượt nhắc kế thừa others_joined và không chép started_by', async () => {
  h.mock.script({ when: includes('NHẮC-CỜ'), reply: { text: 'ĐÃ-NHẮC' } })
  const [src] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'completed', startedBy: 'u1', othersJoined: true }).returning({ id: schema.run.id })
  const id = await h.rt.botMessages.nudge(src!.id, 'NHẮC-CỜ')
  expect(id).not.toBeNull()
  expect(await runOf(id!)).toMatchObject({ startedBy: null, othersJoined: true, trigger: 'done_check' })
  await h.done(id!)
})

test('chỉ gửi được cho thành viên, list_bots chỉ trả thành viên', async () => {
  const session = `b1~${h.threadId}` as never
  const r = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1' }).returning()
  const res = await h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: 'x', botId: 'b1', session, runId: r[0]!.id, tool: 'bot.message', args: { to: 'Cam', text: 'x' } } as never)
  expect(res.ok).toBe(false)
  expect(res.text).toContain('[NOT_FOUND]')
  expect(res.text).toContain('Binh')
  expect(res.text).not.toContain('Cam,')
  const list = await h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: 'y', botId: 'b1', session, runId: r[0]!.id, tool: 'bot.list', args: {} } as never)
  expect(JSON.parse(list.text).map((b: { name: string }) => b.name)).toEqual(['Binh'])
})

test('bot ngoài nhóm hoặc lượt thuộc thread khác không gửi được vào nhóm', async () => {
  const send = (botId: string, runId: string) => h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: 'o', botId, session: `${botId}~${h.threadId}` as never, runId, tool: 'bot.message', args: { to: 'An', text: 'lọt vào' } } as never)
  const [out] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b3' }).returning()
  expect((await send('b3', out!.id)).text).toContain('[DENIED]')
  const [priv] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-b2', botId: 'b2' }).returning()
  expect((await send('b2', priv!.id)).text).toContain('[DENIED]')
  expect(JSON.stringify(await h.msgs(h.threadId))).not.toContain('lọt vào')
})

test('phiên riêng vẫn như cũ: list_bots có cả bot ngoài nhóm, lượt nhận nằm ở thread riêng', async () => {
  const r = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1' }).returning()
  const call = (tool: string, args: object) => h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: 'z', botId: 'b1', session: 'b1' as never, runId: r[0]!.id, tool, args } as never)
  const list = await call('bot.list', {})
  expect(JSON.parse(list.text).map((b: { name: string }) => b.name).sort()).toEqual(['Binh', 'Cam'])
  expect((await call('bot.message', { to: 'Cam', text: 'việc riêng' })).ok).toBe(true)
  const [m] = await h.db.select({ toRunId: schema.botMessage.toRunId }).from(schema.botMessage).where(eq(schema.botMessage.fromRunId, r[0]!.id))
  expect((await runOf(m!.toRunId!)).threadId).toBe('th-b3')
  expect(JSON.stringify(await h.msgs(h.threadId))).not.toContain('việc riêng')
})

test('trần 4 hop, 12 lượt vẫn chạy trong nhóm', async () => {
  // Dựng sẵn chuỗi 12 lượt bằng addBotMessage rồi gọi bot.message từ lượt cuối: CHAIN_LIMIT, thẻ chặn nằm trong thread nhóm, không tạo lượt mới.
  const runsOfB2 = async () => (await h.db.select().from(schema.run).where(eq(schema.run.botId, 'b2'))).length
  const before = await runsOfB2()
  const res = await h.sendInFullChain('b1', 'Binh')
  expect(res.text).toContain('[CHAIN_LIMIT]')
  expect(await runsOfB2()).toBe(before)
  expect(JSON.stringify(await h.msgs(h.threadId))).toContain('"direction":"stopped"')
  expect(JSON.stringify(await h.msgs('th-b1'))).not.toContain('"direction":"stopped"')
  expect(JSON.stringify(await h.msgs(h.threadId))).not.toContain('@Binh thêm việc')
})

test('nhiễm và sàn đi theo lời giao trong nhóm, dù tin giao bị skip khi đọc nhóm', async () => {
  await relaxPairRate()
  const before = h.mock.requests.length
  const res = await h.sendFromTaintedRun('b1', 'Binh', 'nhờ việc', 'web-giao')
  expect(await runOf(res.newRunId)).toMatchObject({ tainted: true, taintSource: 'web-giao', approvalFloor: 'ask', threadId: h.threadId })
  await h.until(() => h.mock.requests.slice(before).some((r) => r.lastUserText?.includes('nhờ việc')))
  const got = h.mock.requests.slice(before).find((r) => r.lastUserText?.includes('nhờ việc'))!
  // Tin giao không vào phần đọc nhóm, read_seq vẫn đi qua nó, nên đường giao phải tự mang nhiễm và sàn.
  expect(got.lastUserText!.match(/nhờ việc/g)?.length).toBe(1)
  expect(got.lastUserText).not.toContain('@Binh nhờ việc')
  expect(await h.readSeq('b2')).toBeGreaterThanOrEqual(await seqOfRun(res.fromRunId))
  expect(await runOf(res.newRunId)).toMatchObject({ tainted: true, taintSource: 'web-giao', approvalFloor: 'ask' })
})

test('thành viên nhóm đọc được lời giao dài, bot ngoài nhóm thì không', async () => {
  await relaxPairRate()
  const long = 'A'.repeat(9000)
  const r = await h.sendInGroup('b1', 'Binh', long)
  const read = (botId: string, session: string, runId: string) => h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: 'r', botId, session: session as never, runId, tool: 'bot.read', args: { id: r.messageId, offset: 6000 } } as never)
  const mine = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b2' }).returning()
  expect((await read('b2', `b2~${h.threadId}`, mine[0]!.id)).ok).toBe(true)
  const out = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-b3', botId: 'b3' }).returning()
  expect((await read('b3', 'b3', out[0]!.id)).ok).toBe(false)
  // b2 là bot nhận nên đọc được ở phiên riêng cũng được; thành viên không phải bên nào của lời giao mới đo đúng nhánh nhóm.
  const gm = schema.groupMember
  const [{ groupId }] = await h.db.select({ groupId: gm.groupId }).from(gm).where(eq(gm.botId, 'b1')) as [{ groupId: string }]
  await h.db.insert(gm).values({ groupId, orgId: 'o1', spaceId: 's1', botId: 'b3', position: 9 })
  const third = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b3' }).returning()
  expect((await read('b3', `b3~${h.threadId}`, third[0]!.id)).ok).toBe(true)
  await h.db.update(gm).set({ removedAt: new Date() }).where(eq(gm.botId, 'b3'))
  expect((await read('b3', `b3~${h.threadId}`, third[0]!.id)).ok).toBe(false)
})

test('lượt nhận bị huỷ lúc còn trong hàng thì không đọc nhóm, read_seq đứng yên', async () => {
  await relaxPairRate()
  const prompts: PromptInput[] = []
  const projector = { onFinish() {}, postSystem: async () => '', postBotText: async () => {}, failRun: async () => {}, hasLiveSubagents: () => false, isCancelRequested: () => false }
  const bm = new BotMessages({ db: h.db, master: h.master, projector: projector as never, supervisor: { prompt: async (p: PromptInput) => { prompts.push(p) } } as never, groups: h.rt.groups, redact: async () => (t: string) => t })
  const [from] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1' }).returning()
  await bm.send('b1', from!.id, { to: 'Binh', text: 'việc sẽ huỷ' }, `b1~${h.threadId}` as never)
  await h.until(() => prompts.length === 1)
  await h.seedUser('tin chưa đọc')
  const seq = await h.readSeq('b2')
  await h.db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, prompts[0]!.runId))
  expect(await prompts[0]!.onStart!()).toBe('')
  expect(await h.readSeq('b2')).toBe(seq)
  // Lượt không bị huỷ thì đọc đúng lúc chạy: lời giao đứng đầu, sau đó là phần mới của nhóm.
  await h.db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, prompts[0]!.runId))
  const text = await prompts[0]!.onStart!() as string
  expect(text.indexOf('việc sẽ huỷ')).toBeLessThan(text.indexOf('tin chưa đọc'))
  expect(await h.readSeq('b2')).toBeGreaterThan(seq)
})

test('tin người gắn vào lượt của bot nhận vẫn tới bot gọi khi kết quả gom về', async () => {
  // Tin người trong nhóm mang runId của lượt nó mở hoặc lái. Lượt đó thuộc nhánh trả lời thì skip kết quả không được nuốt tin người.
  // Harness riêng: ở harness chung, việc giao của các test trước có thể về b1 trong lúc này và đọc mất tin người trước lượt cần đo.
  const g = await startGroupHarness()
  try {
    g.mock.script({ when: includes('NHỜ-CHẬM'), reply: { text: 'KQ-CHẬM' }, delayMs: 1500 })
    g.mock.script({ when: includes('Kết quả các việc bạn đã giao'), reply: { text: 'TỔNG-HỢP' } })
    const r = await g.sendInGroup('b1', 'Binh', 'NHỜ-CHẬM', { status: 'completed' })
    await g.seedUser('NGƯỜI-CHEN-VÀO', r.newRunId)
    const back = () => g.mock.requests.find((x) => x.lastUserText?.includes('Kết quả các việc bạn đã giao'))
    await g.until(() => !!back())
    expect(back()!.lastUserText).toContain('NGƯỜI-CHEN-VÀO')
    expect(back()!.lastUserText!.match(/KQ-CHẬM/g)?.length).toBe(1)
  } finally { await g.close() }
})

test('nối lại lượt nhóm do message_bot mở đang queued: đọc lại đuôi nhóm dù read_seq đã đi qua', async () => {
  const g = await startGroupHarness()
  try {
    await g.seedUser('TIN-TRƯỚC')
    const last = await g.seedUser('TIN-CUỐI-NHÓM')
    const run = schema.run
    await g.db.insert(run).values({ id: 'from-q', orgId: 'o1', spaceId: 's1', threadId: g.threadId, botId: 'b1', status: 'completed' })
    await g.db.insert(run).values({ id: 'to-q', orgId: 'o1', spaceId: 's1', threadId: g.threadId, botId: 'b2', trigger: 'bot_message', status: 'queued', quiet: true })
    await g.db.transaction((tx) => addBotMessage(tx, g.master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'from-q', toRunId: 'to-q', text: 'VIỆC-NỐI-LẠI' }))
    // Runtime chết sau khi onStart đã đẩy read_seq qua tin cuối mà lượt chưa tới runner.
    await g.db.update(schema.groupMember).set({ readSeq: last.seq }).where(eq(schema.groupMember.botId, 'b2'))
    const before = g.mock.requests.length
    const again = await g.restart()
    try {
      await g.until(() => g.mock.requests.slice(before).some((x) => x.lastUserText?.includes('VIỆC-NỐI-LẠI')))
      const got = g.mock.requests.slice(before).find((x) => x.lastUserText?.includes('VIỆC-NỐI-LẠI'))!
      expect(got.lastUserText).toContain('TIN-CUỐI-NHÓM')
    } finally { await again.close() }
  } finally { await g.close() }
})

test('Dừng nhóm rơi giữa lúc bot gọi message_bot: lời giao bị từ chối, bot nhận không chạy, bot gọi không bị đánh thức lại', async () => {
  // Harness riêng: Dừng cả nhóm không được chạm lượt nền của các test khác.
  const g = await startGroupHarness()
  try {
    g.mock.script({ when: includes('giao giữa lúc dừng'), reply: { toolCall: msg('Binh', 'VIỆC-SAU-DỪNG') } })
    // Giữ lời gọi lại ngay trước transaction ghi lời giao, cho Dừng rơi vào giữa.
    const bm = g.rt.botMessages as unknown as { o: { redact(botId: string): Promise<(t: string) => string> } }
    const redact = bm.o.redact.bind(bm.o)
    let entered = false, release!: () => void
    const gate = new Promise<void>((ok) => { release = ok })
    bm.o.redact = async (botId) => { entered = true; await gate; return redact(botId) }
    const w = await g.wakeUser('giao giữa lúc dừng', ['b1'])
    await g.until(() => entered)
    await g.rt.groups.stop({ threadId: g.threadId })
    const after = g.mock.requests.length
    release()
    await g.until(async () => ['cancelled', 'completed', 'failed'].includes((await g.statusOf(w.runIds[0]!)) ?? ''))
    await new Promise((ok) => setTimeout(ok, 1500))
    const runs = await g.db.select().from(schema.run).where(eq(schema.run.threadId, g.threadId))
    expect(runs.filter((r) => r.trigger === 'bot_message')).toEqual([])
    expect(await g.db.select().from(schema.botMessage).where(eq(schema.botMessage.fromRunId, w.runIds[0]!))).toEqual([])
    expect(g.mock.requests.slice(after).filter((r) => JSON.stringify(r.messages).includes('VIỆC-SAU-DỪNG') && r.lastRole === 'user')).toEqual([])
  } finally { await g.close() }
})
