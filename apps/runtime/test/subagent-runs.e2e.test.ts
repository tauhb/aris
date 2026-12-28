// Một lời gọi tool có thể mang nhiều lượt: lượt chính cộng các lượt liên quan. Sàn và nhiễm lấy mức chặt nhất; không lượt nào được "rửa" lượt khác.
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { fileRules } from './helpers/file-rules.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const WEB = { url: 'https://anphat.test/', title: 'Trang', elements: [], truncated: false, text: 'nội dung ngoài' }
// write_file hỏi đường dẫn thật và đọc thử tệp đích trước khi ghi (xem file-guard.ts): máy giả coi tệp ghi là tệp mới.
const stubMachine = () => vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params) => {
  const rule = fileRules(method, params)
  if (rule) return rule as never
  return (method === 'browser.snapshot' ? WEB : { content: 'x', size: 1 }) as never
})
const wrote = (spy: ReturnType<typeof stubMachine>) => spy.mock.calls.some((c) => c[1] === 'fs.write')
const write = (path: string) => ({ toolCall: { name: 'write_file', args: { path, content: 'x' } } })
const read = { toolCall: { name: 'read_file', args: { path: 'a.txt' } } }

/** Sự kiện của lượt dsh cũ được gắn vào lượt mới nhất của bot nên lượt cũ không tự kết thúc (ngoài phạm vi test này). */
const closeOld = (id: string) => h.db.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, id))

beforeAll(async () => { h = await startSubagentHarness(); await h.setMode('never') })
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('cửa duyệt lấy sàn và nhiễm chặt nhất của lượt chính cộng lượt liên quan, quyết định ghi theo lượt chính', async () => {
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Khác' })
  await h.db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' })
  const run = (id: string, o: Record<string, unknown> = {}) => ({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', ...o })
  await h.db.insert(schema.run).values([
    run('g-sach'), run('g-sach2'), run('g-nhiem', { tainted: true, taintSource: 'web' }), run('g-san', { approvalFloor: 'ask' }),
    { ...run('g-khac', { tainted: true, taintSource: 'web', approvalFloor: 'ask' }), threadId: 'th2', botId: 'b2' },
  ])
  const args = { path: 'g.txt', content: 'x' }
  const check = (toolCallId: string, relatedRunIds: string[]) => h.rt.gate.check({ botId: 'b1', runId: 'g-sach', relatedRunIds, toolCallId, tool: 'write_file', args })
  // Không có lượt liên quan, bot ở Không hỏi: chạy luôn. Lượt của bot khác không tính.
  await expect(check('g0', [])).resolves.toMatchObject({ verdict: 'allow' })
  await expect(check('g1', ['g-khac'])).resolves.toMatchObject({ verdict: 'allow' })
  for (const [id, related, source] of [['g2', 'g-nhiem', 'taint'], ['g3', 'g-san', 'mode']] as const) {
    const from = h.cards.length
    const done = check(id, [related])
    await h.waitingCard('write_file', from)
    expect(h.cardOf('write_file', from)).toMatchObject({ source })
    const [d] = await h.db.select().from(schema.approvalDecision).where(and(eq(schema.approvalDecision.runId, 'g-sach'), eq(schema.approvalDecision.toolCallId, id)))
    expect(d).toBeTruthy()
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await expect(done).resolves.toMatchObject({ verdict: 'deny' })
  }
  // Chép nhiễm: chỉ khi lượt nguồn đã nhiễm và cùng bot; lượt đích giữ nguồn của nó.
  const inherit = (fromRunIds: string[], toRunId: string) => h.rt.gate.handleCall('space:s1', { type: 'computer.call', callId: 'c', botId: 'b1', tool: 'run.inheritTaint', args: { fromRunIds, toRunId } })
  await expect(inherit(['g-khac', 'g-san'], 'g-sach2')).resolves.toMatchObject({ ok: true })
  expect(await h.runOf('g-sach2')).toMatchObject({ tainted: false })
  await inherit(['g-san', 'g-nhiem'], 'g-sach2')
  expect(await h.runOf('g-sach2')).toMatchObject({ tainted: true, taintSource: 'web' })
  await expect(h.rt.gate.handleCall('space:khac', { type: 'computer.call', callId: 'c', botId: 'b1', tool: 'run.inheritTaint', args: { fromRunIds: ['g-nhiem'], toRunId: 'g-san' } })).resolves.toMatchObject({ ok: false })
  expect(await h.runOf('g-san')).toMatchObject({ tainted: false })
  await h.db.update(schema.run).set({ status: 'completed' }).where(inArray(schema.run.id, ['g-sach', 'g-sach2', 'g-nhiem', 'g-san', 'g-khac']))
}, 60_000)

test('I3: cha nhắn con đang sống từ lượt có sàn: con mang thêm lượt đó, ghi phải qua thẻ', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc i3'), reply: read, delayMs: 2500 })
    h.mock.script({ when: h.once((r) => r.lastUserText.includes('i3 ghi đi')), reply: write('i3.txt') })
    h.giao('giao i3', 'việc i3')
    await h.prompt('i3a', 'giao i3')
    const childId = await h.childOf('việc i3')
    await h.runIs('i3a', 'completed')
    h.mock.script({ when: h.said('nhắn i3'), reply: { toolCall: { name: 'send_message', args: { agent_id: childId, message: 'i3 ghi đi' } } } })
    const from = h.cards.length
    await h.prompt('i3b', 'nhắn i3', 'ask')
    await h.waitingCard('write_file', from)
    expect(wrote(spy)).toBe(false)
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await h.runIs('i3b', 'completed')
  } finally { spy.mockRestore() }
}, 120_000)

test('I5: lượt mới vào khi lượt cũ có sàn còn chạy: tool của lượt cũ mang cả hai lượt nên vẫn có thẻ, quyết định ghi theo lượt mới', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.said('i5 một'), reply: read, delayMs: 1500 })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'i5 một'), reply: write('i5.txt') })
    const from = h.cards.length
    await h.prompt('i5a', 'i5 một', 'ask')
    await h.until(() => h.mock.requests.some(h.said('i5 một')))
    await h.prompt('i5b', 'i5 hai')
    await h.waitingCard('write_file', from)
    expect(wrote(spy)).toBe(false)
    const rows = await h.db.select({ runId: schema.approvalDecision.runId }).from(schema.approvalDecision).where(and(eq(schema.approvalDecision.tool, 'write_file'), eq(schema.approvalDecision.runId, 'i5b')))
    expect(rows).toHaveLength(1)
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await h.runIs('i5b', 'completed')
    await closeOld('i5a')
  } finally { spy.mockRestore() }
}, 120_000)

test('I5: con sinh ra lúc đang chuyển lượt mang cả hai lượt', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.said('i5c một'), reply: read, delayMs: 1500 })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'i5c một'), reply: { toolCall: { name: 'subagent', args: { description: 'việc i5c', prompt: 'việc i5c' } } } })
    h.mock.script({ when: h.childAsked('việc i5c'), reply: write('i5c.txt') })
    const from = h.cards.length
    await h.prompt('i5ca', 'i5c một', 'ask')
    await h.until(() => h.mock.requests.some(h.said('i5c một')))
    await h.prompt('i5cb', 'i5c hai')
    await h.waitingCard('write_file', from)
    expect(wrote(spy)).toBe(false)
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await h.until(() => h.cards.some((c) => c.kind === 'subagent' && c.task === 'việc i5c' && c.state !== 'running'))
    await h.runIs('i5cb', 'completed')
    await closeOld('i5ca')
  } finally { spy.mockRestore() }
}, 120_000)

test('I4: con đọc web rồi xong trong lượt khác: lượt đó bị nhiễm, ghi sau đó có thẻ', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc i4'), reply: { toolCall: { name: 'browser_snapshot', args: {} } }, delayMs: 1500 })
    h.giao('giao i4', 'việc i4')
    await h.prompt('i4a', 'giao i4')
    await h.childOf('việc i4')
    await h.runIs('i4a', 'completed')
    // Lượt sau đang đợi model khi con xong: thông báo của con vào đúng lượt này.
    h.mock.script({ when: h.said('i4 hai'), reply: read, delayMs: 5000 })
    h.mock.script({ when: h.once((r) => JSON.stringify(r.messages).includes('i4 hai') && !h.said('i4 hai')(r)), reply: write('i4.txt') })
    const from = h.cards.length
    await h.prompt('i4b', 'i4 hai')
    await h.waitingCard('write_file', from)
    expect(h.cardOf('write_file', from)).toMatchObject({ source: 'taint' })
    expect(await h.runOf('i4b')).toMatchObject({ tainted: true, taintSource: 'web' })
    expect(wrote(spy)).toBe(false)
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await h.runIs('i4b', 'completed')
  } finally { spy.mockRestore() }
}, 120_000)

test('I4: con đã nhiễm nhắn lên cha: lượt của cha bị nhiễm trước khi tin tới nơi', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc nhắn lên'), reply: { toolCall: { name: 'browser_snapshot', args: {} } }, delayMs: 1500 })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText.startsWith('việc nhắn lên')), reply: { toolCall: { name: 'send_message', args: { agent_id: 'bot-b1#1', message: 'báo cha i4c' } } } })
    // Con còn sống khi cha đọc tin: chứng minh nhiễm đến từ lúc nhắn, không phải lúc con xong.
    h.mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText.startsWith('việc nhắn lên') && JSON.stringify(r.messages).includes('báo cha i4c'), reply: { text: 'xong' }, delayMs: 9000 })
    h.giao('giao nhắn lên', 'việc nhắn lên')
    await h.prompt('i4ca', 'giao nhắn lên')
    await h.childOf('việc nhắn lên')
    await h.runIs('i4ca', 'completed')
    h.mock.script({ when: h.said('i4c hai'), reply: read, delayMs: 5000 })
    h.mock.script({ when: h.once((r) => JSON.stringify(r.messages).includes('i4c hai') && !h.said('i4c hai')(r)), reply: write('i4c.txt') })
    const from = h.cards.length
    await h.prompt('i4cb', 'i4c hai')
    // Lượt của con đã nhiễm nên chính lời nhắn cũng phải qua thẻ.
    await h.waitingCard('send_message', from)
    expect(await h.runOf('i4cb')).toMatchObject({ tainted: false })
    await h.rt.gate.answer({ cardId: h.cardOf('send_message', from).id, userId: 'u1', decision: 'once' })
    await h.waitingCard('write_file', from)
    expect(h.cardOf('write_file', from)).toMatchObject({ source: 'taint' })
    expect(h.cards.some((c) => c.kind === 'subagent' && c.task === 'việc nhắn lên' && c.state !== 'running')).toBe(false)
    expect(wrote(spy)).toBe(false)
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await h.runIs('i4cb', 'completed')
    await h.until(() => h.cards.some((c) => c.kind === 'subagent' && c.task === 'việc nhắn lên' && c.state !== 'running'))
  } finally { spy.mockRestore() }
}, 120_000)

test('I6: hai con trả trùng mã lời gọi: mỗi con một thẻ, quyết định không lẫn sang nhau; bot chính giữ mã gốc', async () => {
  await h.setMode('ask')
  const spy = stubMachine()
  try {
    const dup = { name: 'write_file', id: 'call_trung' }
    h.mock.script({ when: h.childAsked('việc trùng a'), reply: { toolCall: { ...dup, args: { path: 'trung-a.txt', content: 'a' } } } })
    h.mock.script({ when: h.childAsked('việc trùng b'), reply: { toolCall: { ...dup, args: { path: 'trung-b.txt', content: 'b' } } } })
    h.mock.script({ when: h.said('giao trùng'), reply: { toolCalls: ['việc trùng a', 'việc trùng b'].map((t) => ({ name: 'subagent', args: { description: t, prompt: t } })) } })
    h.mock.script({ when: h.said('bot gọi trùng'), reply: { toolCall: { ...dup, args: { path: 'trung-cha.txt', content: 'c' } } } })
    const from = h.cards.length
    await h.prompt('i6', 'giao trùng')
    const waiting = () => h.cards.slice(from).filter((c) => c.kind === 'tool-approval' && c.state === 'waiting')
    await h.until(() => waiting().length === 2)
    const [a, b] = ['trung-a.txt', 'trung-b.txt'].map((p) => waiting().find((c) => c.summary === p)!)
    expect(a.id).not.toBe(b.id)
    await h.rt.gate.answer({ cardId: a.id, userId: 'u1', decision: 'deny' })
    await h.until(() => h.cards.some((c) => c.task === 'việc trùng a' && c.state === 'done'))
    expect(wrote(spy)).toBe(false)
    expect(h.cards.filter((c) => c.id === b.id).at(-1)?.state).toBe('waiting')
    await h.rt.gate.answer({ cardId: b.id, userId: 'u1', decision: 'once' })
    await h.until(() => spy.mock.calls.some((c) => c[1] === 'fs.write' && (c[2] as { path?: string }).path === 'trung-b.txt'))
    const [childA, childB] = [await h.childOf('việc trùng a'), await h.childOf('việc trùng b')]
    const ids = (await h.db.select({ id: schema.approvalDecision.toolCallId }).from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, 'i6'))).map((r) => r.id)
    expect(ids).toEqual(expect.arrayContaining([`${childA}:call_trung`, `${childB}:call_trung`]))
    await h.quiet()
    const fromMain = h.cards.length
    await h.prompt('i6b', 'bot gọi trùng')
    await h.waitingCard('write_file', fromMain)
    const [mine] = await h.db.select({ id: schema.approvalDecision.toolCallId }).from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, 'i6b'))
    expect(mine.id).toBe('call_trung')
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', fromMain).id, userId: 'u1', decision: 'deny' })
    await h.runIs('i6b', 'completed')
  } finally { spy.mockRestore(); await h.setMode('never') }
}, 120_000)

test('con đã xong được nối lại ở lượt sau: sàn của lượt cũ vẫn theo con', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc nối i3'), reply: { text: 'xong lần một' } })
    h.giao('giao nối i3', 'việc nối i3')
    await h.prompt('i3ca', 'giao nối i3', 'ask')
    const childId = await h.childOf('việc nối i3')
    await h.until(() => h.cards.some((c) => c.childId === childId && c.state === 'done'))
    await h.runIs('i3ca', 'completed')
    h.mock.script({ when: h.once((r) => r.lastUserText.includes('nối i3 ghi đi')), reply: write('noi-i3.txt') })
    h.mock.script({ when: h.said('nhắn nối i3'), reply: { toolCall: { name: 'send_message', args: { agent_id: childId, message: 'nối i3 ghi đi' } } } })
    const from = h.cards.length
    await h.prompt('i3cb', 'nhắn nối i3')
    await h.waitingCard('write_file', from)
    expect(wrote(spy)).toBe(false)
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await h.runIs('i3cb', 'completed')
  } finally { spy.mockRestore() }
}, 120_000)
