// Thời gian sống của con: không bị tắt runner oan khi còn việc, không giữ runner mãi khi treo, mọi đường tắt runner đều đánh lỗi thẻ.
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendMessage, botsWaiting, runningSubagentCards, listMessages, schema } from '@aris/db'
import { fileRules } from './helpers/file-rules.ts'
import { startRuntime } from '../src/index.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const TURN_MS = 4000
// write_file hỏi đường dẫn thật và đọc thử tệp đích trước khi ghi (xem file-guard.ts): máy giả coi tệp ghi là tệp mới.
const stubMachine = () => vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params) => {
  const rule = fileRules(method, params)
  if (rule) return rule as never
  return { content: 'x', size: 1 } as never
})
const readOf = (path: string) => ({ toolCall: { name: 'read_file', args: { path } } })
const cardState = (childId: string) => h.cards.filter((c) => c.childId === childId).at(-1)?.state
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pid = () => h.rt.supervisor.runnerOf('s1')?.pid

beforeAll(async () => { h = await startSubagentHarness({ turnTimeoutMs: TURN_MS, idleMs: 300, sweepMs: 200 }) })
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('I9: lượt xong mà con còn sống: runner rảnh quá idle vẫn không bị tắt, con làm tới xong', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc nền một'), reply: readOf('nen1.txt'), delayMs: 2000 })
    h.giao('giao nền một', 'việc nền một')
    await h.prompt('l1', 'giao nền một')
    const childId = await h.childOf('việc nền một')
    await h.runIs('l1', 'completed')
    const before = pid()
    expect(before).toBeTypeOf('number')
    // Chỉ xét lúc con còn sống: con xong rồi thì runner rảnh, idle ngắn có thể tắt đúng luật ngay.
    let lost = false
    await h.until(() => { const done = cardState(childId) === 'done'; if (!done && pid() !== before) lost = true; return done })
    expect(lost).toBe(false)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'nen1.txt')).toBe(true)
  } finally { spy.mockRestore() }
}, 60_000)

test('I9: thẻ duyệt đang chờ của lượt đã xong giữ runner; trả lời xong runner tắt được', async () => {
  // Thẻ phải có trước khi lượt xong: idle ngắn, đăng sau đó thì runner rảnh đã bị tắt đúng luật trước khi có thẻ.
  h.mock.script({ when: h.said('chào chậm'), reply: { text: 'xong' }, delayMs: 2000 })
  await h.prompt('l2', 'chào chậm')
  await h.runIs('l2', 'running')
  const before = pid()
  expect(before).toBeTypeOf('number')
  const from = h.cards.length
  const done = h.rt.gate.check({ botId: 'b1', runId: 'l2', toolCallId: 'l2-c', tool: 'write_file', args: { path: 'cho.txt', content: 'x' } })
  await h.waitingCard('write_file', from)
  await h.runIs('l2', 'completed')
  await sleep(1500)
  expect(pid()).toBe(before)
  await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
  await done
  await h.until(() => pid() === undefined)
}, 60_000)

test('runner vừa gửi tin thì chưa tính là rảnh: con vừa xong còn chờ bot nhận kết quả', async () => {
  await h.prompt('l9', 'chào')
  await h.runIs('l9', 'completed')
  const before = pid()
  expect(before).toBeTypeOf('number')
  for (let i = 0; i < 10; i++) { h.rt.supervisor.observe({ type: 'event.durable', botId: 'b1', eventType: 'subagent/end' }, 'space:s1'); await sleep(100) }
  expect(pid()).toBe(before)
  await h.until(() => pid() === undefined)
}, 60_000)

test('I9: con treo quá giờ, không có thẻ chờ: bị huỷ, thẻ lỗi, không chạy tool, runner được tắt', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc treo'), reply: readOf('treo.txt'), delayMs: TURN_MS * 3 })
    h.giao('giao treo', 'việc treo')
    await h.prompt('l3', 'giao treo')
    const childId = await h.childOf('việc treo')
    await h.runIs('l3', 'completed')
    expect(pid()).toBeTypeOf('number')
    await h.until(() => cardState(childId) === 'failed', TURN_MS * 2)
    await sleep(TURN_MS * 2)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'treo.txt')).toBe(false)
    await h.until(() => pid() === undefined)
  } finally { spy.mockRestore() }
}, 90_000)

test('I9: con chờ người duyệt lâu hơn giờ của lượt: không bị huỷ; người trả lời xong con làm tiếp', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc chờ duyệt'), reply: { toolCall: { name: 'write_file', args: { path: 'cho-duyet.txt', content: 'x' } } } })
    h.giao('giao chờ duyệt', 'việc chờ duyệt')
    const from = h.cards.length
    await h.prompt('l4', 'giao chờ duyệt')
    const childId = await h.childOf('việc chờ duyệt')
    await h.waitingCard('write_file', from)
    await sleep(TURN_MS + 1500)
    expect(cardState(childId)).toBe('running')
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'once' })
    await h.until(() => spy.mock.calls.some((c) => c[1] === 'fs.write'))
    await h.until(() => cardState(childId) === 'done')
  } finally { spy.mockRestore() }
}, 60_000)

test('lỗi 1: bot nhắn nối lại con đã xong: có thẻ running, giữ runner, tính giờ; con xong thì thẻ done', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc nối lại'), reply: { text: 'xong lần đầu' } })
    h.giao('giao nối lại', 'việc nối lại')
    await h.prompt('l7', 'giao nối lại')
    const childId = await h.childOf('việc nối lại')
    await h.until(() => cardState(childId) === 'done')
    await h.quiet()
    const before = h.cards.filter((c) => c.childId === childId).length
    // Lần nối lại: con đọc tệp chậm hơn idle của runner.
    h.mock.script({ when: h.childAsked('Agent bot-b1#1 sent a message: làm thêm phần nối lại'), reply: readOf('noi-lai.txt'), delayMs: 2000 })
    h.mock.script({ when: h.said('nhắn con đi'), reply: { toolCall: { name: 'send_message', args: { agent_id: childId, message: 'làm thêm phần nối lại' } } } })
    await h.prompt('l7b', 'nhắn con đi')
    await h.until(() => cardState(childId) === 'running')
    const card = h.cards.filter((c) => c.childId === childId).at(-1)!
    expect(card.task).toBe('việc nối lại')
    await h.until(() => h.rt.projector.hasLiveSubagentsInSpace('s1'))
    expect(h.rt.projector.overdueSubagents(0).map((c) => c.childId)).toContain(childId)
    const runner = pid()
    expect(runner).toBeTypeOf('number')
    await h.runIs('l7b', 'completed')
    let lost = false
    await h.until(() => { const done = cardState(childId) === 'done'; if (!done && pid() !== runner) lost = true; return done })
    expect(lost).toBe(false)
    expect(h.cards.filter((c) => c.childId === childId).length).toBe(before + 2)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'noi-lai.txt')).toBe(true)
    expect(h.rt.projector.hasLiveSubagentsInSpace('s1')).toBe(false)
  } finally { spy.mockRestore() }
}, 60_000)

test('lỗi 1: nhắn con đang chạy thì không thêm thẻ', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc đang chạy'), reply: readOf('dang-chay.txt'), delayMs: 2500 })
    h.giao('giao đang chạy', 'việc đang chạy')
    await h.prompt('l8', 'giao đang chạy')
    const childId = await h.childOf('việc đang chạy')
    await h.runIs('l8', 'completed')
    h.mock.script({ when: h.said('nhắn con đang chạy'), reply: { toolCall: { name: 'send_message', args: { agent_id: childId, message: 'thêm một ý' } } } })
    await h.prompt('l8b', 'nhắn con đang chạy')
    await h.runIs('l8b', 'completed')
    await h.until(() => cardState(childId) === 'done')
    expect(h.cards.filter((c) => c.childId === childId && c.state === 'running')).toHaveLength(1)
  } finally { spy.mockRestore() }
}, 60_000)

test('lỗi 1: con trong workflow có thẻ running đúng nhãn, giữ runner, xong thì thẻ done', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc trong script'), reply: readOf('wf-noi.txt'), delayMs: 2000 })
    h.mock.script({ when: h.said('giao workflow'), reply: { toolCall: { name: 'workflow', args: { script: "return await agent('việc trong script', { label: 'Nhãn workflow' })", meta: { name: 'thu-the', description: 'thử' } } } } })
    await h.prompt('l10', 'giao workflow')
    const childId = await h.childOf('Nhãn workflow')
    expect(cardState(childId)).toBe('running')
    await h.until(() => h.rt.projector.hasLiveSubagentsInSpace('s1'))
    const runner = pid()
    let lost = false
    await h.until(() => { const done = cardState(childId) === 'done'; if (!done && pid() !== runner) lost = true; return done })
    expect(lost).toBe(false)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'wf-noi.txt')).toBe(true)
    await h.runIs('l10', 'completed')
    expect(h.rt.projector.hasLiveSubagentsInSpace('s1')).toBe(false)
  } finally { spy.mockRestore() }
}, 60_000)

test('workflow nhiều agent(): mọi thẻ con cùng workflowId và tên, giữ nguyên khi xong', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc gộp'), reply: { text: 'con xong' } })
    h.mock.script({ when: h.said('giao ba việc'), reply: { toolCall: { name: 'workflow', args: { script: "for (const x of ['một', 'hai', 'ba']) await agent('việc gộp ' + x, { label: 'Gộp ' + x }); return 'xong'", meta: { name: 'thu-gop', description: 'Đọc ba báo cáo' } } } } })
    const from = h.cards.length
    await h.prompt('g1', 'giao ba việc')
    await h.until(() => new Set(h.cards.slice(from).filter((c) => c.kind === 'subagent' && c.state === 'done').map((c) => c.childId)).size === 3, 60_000)
    const subs = h.cards.slice(from).filter((c) => c.kind === 'subagent')
    expect(new Set(subs.map((c) => c.workflowId)).size).toBe(1)
    expect(subs[0]!.workflowId).toBeTruthy()
    expect(subs.every((c) => c.workflowName === 'Đọc ba báo cáo')).toBe(true)
    await h.runIs('g1', 'completed')
  } finally { spy.mockRestore() }
}, 90_000)

test('subagent thường không có workflowId', async () => {
  h.mock.script({ when: h.childAsked('việc lẻ'), reply: { text: 'xong' } })
  h.giao('giao việc lẻ', 'việc lẻ')
  const from = h.cards.length
  await h.prompt('g2', 'giao việc lẻ')
  await h.until(() => h.cards.slice(from).some((c) => c.kind === 'subagent' && c.state === 'done'), 60_000)
  expect(h.cards.slice(from).filter((c) => c.kind === 'subagent').every((c) => c.workflowId === undefined)).toBe(true)
  await h.runIs('g2', 'completed')
}, 90_000)

test('retire đang chạy (closing đã đặt) rồi gọi lại: thẻ vẫn thành lỗi, không kẹt', async () => {
  const task = 'việc tắt hai lần'
  h.mock.script({ when: h.childAsked(task), reply: readOf('tat2.txt'), delayMs: 3000 })
  h.giao('giao tắt hai lần', task)
  await h.prompt('l6', 'giao tắt hai lần')
  const childId = await h.childOf(task)
  await h.runIs('l6', 'completed')
  await Promise.all([h.rt.supervisor.restartRunners('o1'), h.rt.supervisor.restartRunners('o1')])
  await h.until(() => cardState(childId) === 'failed', 10_000)
}, 60_000)

// Ca stopAll để sau cùng trong các ca dùng runtime chung: tắt rồi thì supervisor không mở runner nữa.
test.each([
  ['đổi model (retire)', () => h.rt.supervisor.restartRunners('o1')],
  ['tắt runtime (stopAll)', () => h.rt.supervisor.stopAll()],
])('%s: thẻ subagent đang chạy thành lỗi', async (name, shut) => {
  const task = `việc tắt ${name}`
  h.mock.script({ when: h.childAsked(task), reply: readOf('tat.txt'), delayMs: 3000 })
  h.giao(`giao ${name}`, task)
  await h.prompt(`l5-${name}`, `giao ${name}`)
  const childId = await h.childOf(task)
  await h.runIs(`l5-${name}`, 'completed')
  await shut()
  await h.until(() => cardState(childId) === 'failed', 10_000)
  await h.until(() => pid() === undefined)
}, 60_000)

test('lỗi 3: runtime khởi động lại: thẻ chờ của lượt đã kết thúc và của lượt còn sót đều được đóng, sidebar hết báo chờ', async () => {
  const at = (id: string) => ({ kind: 'tool-approval', id: `the-${id}`, tool: 'write_file', state: 'waiting', since: new Date().toISOString() })
  await h.db.insert(schema.run).values([{ id: 'l11', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' }, { id: 'l12', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' }])
  const old = await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'th1', role: 'bot', runId: 'l11', blocks: [{ type: 'card', card: at('cu') }] }))
  const live = await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'th1', role: 'bot', runId: 'l12', blocks: [{ type: 'card', card: at('song') }] }))
  const again = await startRuntime({ db: h.db, master: h.master, dataDir: mkdtempSync(join(tmpdir(), 'aris-restart-')), gatewayUrl: h.mock.url, internalSecret: 's', routineTickMs: 3_600_000 })
  try {
    const stateOf = async (id: string) => {
      const msgs = await h.db.transaction((tx) => listMessages(tx, h.master, { threadId: 'th1', limit: 50 }))
      const block = msgs.find((m) => m.id === id)!.blocks[0]!
      return block.type === 'card' ? block.card.state : undefined
    }
    await h.until(async () => (await stateOf(old.id)) === 'cancelled' && (await stateOf(live.id)) === 'cancelled', 5000)
    expect((await h.runOf('l12'))?.status).toBe('failed')
    expect(await h.db.transaction((tx) => botsWaiting(tx, h.master, ['s1']))).toEqual([])
  } finally {
    await again.close()
  }
}, 60_000)

test('lỗi 2: thẻ subagent running trong DB, runtime khởi động lại: thẻ thành failed, kể cả khi không ai bấm Dừng', async () => {
  const card = { kind: 'subagent', childId: 'con-cu', task: 'Việc dở', state: 'running' }
  await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'card', card }] }))
  expect(await h.db.transaction((tx) => runningSubagentCards(tx, h.master, 's1', 'th1'))).toHaveLength(1)
  const again = await startRuntime({ db: h.db, master: h.master, dataDir: mkdtempSync(join(tmpdir(), 'aris-restart-')), gatewayUrl: h.mock.url, internalSecret: 's', routineTickMs: 3_600_000 })
  try {
    await h.until(async () => (await h.db.transaction((tx) => runningSubagentCards(tx, h.master, 's1', 'th1'))).length === 0, 5000)
    const msgs = await h.db.transaction((tx) => listMessages(tx, h.master, { threadId: 'th1', limit: 50 }))
    const blocks = msgs.flatMap((m) => m.blocks).filter((b) => b.type === 'card' && b.card.childId === 'con-cu')
    expect(blocks).toMatchObject([{ card: { state: 'failed', task: 'Việc dở' } }])
  } finally { await again.close() }
}, 60_000)
