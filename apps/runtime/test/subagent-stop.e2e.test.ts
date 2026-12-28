// Người dùng bấm Dừng: bot và mọi con dừng hẳn, không gọi model thêm; thông báo con xong nằm lại cho lượt sau. Quá giờ thì khác: chỉ huỷ agent chính, con làm tiếp.
import { fileRules } from './helpers/file-rules.ts'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { listEvents, schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'
import { privateSession } from '../src/session-key.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const WEB = { url: 'https://anphat.test/', title: 'Trang', elements: [], truncated: false, text: 'nội dung ngoài' }
const stubMachine = () => vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? (method === 'browser.snapshot' ? WEB : { content: 'x', size: 1 })) as never)
const readOf = (path: string) => ({ toolCall: { name: 'read_file', args: { path } } })
const cardState = (childId: string) => h.cards.filter((c) => c.childId === childId).at(-1)?.state
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

beforeAll(async () => { h = await startSubagentHarness() })
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('dừng lúc con đang chạy: lượt cancelled, thẻ lỗi, cha không gọi model thêm, thông báo nằm lại cho lượt sau', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc dừng một'), reply: readOf('dung1.txt'), delayMs: 2000 })
    // Cha còn đang chạy khi bấm dừng: nó gọi tool chờ lâu ngay sau khi giao việc.
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'giao dừng một'), reply: { text: 'cha trả lời chậm' }, delayMs: 2000 })
    h.giao('giao dừng một', 'việc dừng một')
    await h.prompt('s1', 'giao dừng một')
    const childId = await h.childOf('việc dừng một')
    await h.until(() => h.mock.requests.some(h.childAsked('việc dừng một')))
    await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
    await h.until(() => cardState(childId) === 'failed')
    await h.runIs('s1', 'cancelled')
    const count = h.mock.requests.length
    await sleep(3000)
    expect(h.mock.requests.length).toBe(count)
    expect((await h.runOf('s1'))?.status).toBe('cancelled')
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'dung1.txt')).toBe(false)
    // Lượt sau đọc được thông báo của con.
    await h.prompt('s1b', 'sau dừng một')
    await h.runIs('s1b', 'completed')
    const next = h.mock.requests.find(h.said('sau dừng một'))
    expect(next).toBeTruthy()
    expect(JSON.stringify(next!.messages)).toContain(childId)
    expect((await h.runOf('s1'))?.status).toBe('cancelled')
  } finally { spy.mockRestore() }
}, 120_000)

test('con xong khi cha đang giữa bước: lần Dừng đầu không xoá thông báo của con, lượt sau model vẫn thấy', async () => {
  const spy = stubMachine()
  try {
    // Cha chờ model lâu sau khi giao việc; con xong trong lúc đó nên thông báo nằm ở inbox của cha.
    h.mock.script({ when: h.childAsked('việc xong giữa bước'), reply: { text: 'KET_QUA_CON_GIUA_BUOC' } })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'giao xong giữa bước'), reply: { text: 'cha trả lời chậm' }, delayMs: 5000 })
    h.giao('giao xong giữa bước', 'việc xong giữa bước')
    await h.prompt('s7', 'giao xong giữa bước')
    const childId = await h.childOf('việc xong giữa bước')
    await h.until(() => cardState(childId) === 'done')
    await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
    await h.runIs('s7', 'cancelled')
    await h.prompt('s7b', 'sau xong giữa bước')
    await h.runIs('s7b', 'completed')
    const next = h.mock.requests.find(h.said('sau xong giữa bước'))
    expect(next).toBeTruthy()
    // childId còn nằm trong kết quả tool của lượt trước, nên kiểm thêm lời kết của con: chỉ có trong thông báo.
    expect(JSON.stringify(next!.messages)).toContain(childId)
    expect(JSON.stringify(next!.messages)).toContain('KET_QUA_CON_GIUA_BUOC')
  } finally { spy.mockRestore() }
}, 120_000)

test('lượt bị đánh lỗi quá giờ mà con chạy tiếp: con xong đánh thức cha, run vẫn failed giữ lỗi và không phát run.completed', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc sau lỗi'), reply: readOf('sau-loi.txt'), delayMs: 2500 })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'giao sau lỗi'), reply: { text: 'cha chậm' }, delayMs: 5000 })
    h.giao('giao sau lỗi', 'việc sau lỗi')
    await h.prompt('s8', 'giao sau lỗi')
    const childId = await h.childOf('việc sau lỗi')
    await h.until(() => h.mock.requests.some(h.childAsked('việc sau lỗi')))
    // Trạng thái sau khi sweep xử lý lượt quá giờ: run failed, agent chính bị huỷ không cờ dừng, con làm tiếp.
    // Đánh lỗi trước rồi mới huỷ: sweep thật huỷ trước, và turn/end aborted đến sớm hơn lúc failRun ghi xong thì run thành cancelled (xem báo cáo, lo ngại).
    await h.rt.projector.failRun('s8', 'quá thời gian cho một lượt')
    await h.rt.supervisor.cancel(privateSession('b1'))
    await h.until(() => cardState(childId) === 'done')
    const types = async () => (await h.db.transaction((tx) => listEvents(tx, h.master, { threadId: 'th1', afterSeq: 0, limit: 5000 })))
      .filter((e) => 'runId' in e.event && e.event.runId === 's8' && e.event.type.startsWith('run.')).map((e) => e.event.type)
    // Cha chạy lượt đánh thức (thấy thông báo của con) rồi kết thúc: lượt này kết thúc lại bằng đúng lỗi cũ.
    await h.until(async () => (await types()).filter((t) => t === 'run.failed').length >= 2)
    expect(await types()).not.toContain('run.completed')
    expect(await h.runOf('s8')).toMatchObject({ status: 'failed', error: { message: 'quá thời gian cho một lượt' } })
  } finally { spy.mockRestore() }
}, 120_000)

test('dừng khi lượt của cha đã xong mà con còn sống: báo còn con sống, lượt giữ nguyên completed, cha không chạy thêm', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc dừng hai'), reply: readOf('dung2.txt'), delayMs: 2000 })
    h.giao('giao dừng hai', 'việc dừng hai')
    await h.prompt('s2', 'giao dừng hai')
    const childId = await h.childOf('việc dừng hai')
    await h.runIs('s2', 'completed')
    await h.until(() => h.mock.requests.some(h.childAsked('việc dừng hai')))
    await expect(h.rt.supervisor.cancel(privateSession('b1'), { stop: true })).resolves.toMatchObject({ liveSubagents: 1 })
    await h.until(() => cardState(childId) === 'failed')
    const count = h.mock.requests.length
    await sleep(3000)
    expect(h.mock.requests.length).toBe(count)
    expect(await h.runOf('s2')).toMatchObject({ status: 'completed', error: null })
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'dung2.txt')).toBe(false)
    await expect(h.rt.supervisor.cancel(privateSession('b1'), { stop: true })).resolves.toMatchObject({ liveSubagents: 0 })
    await h.prompt('s2b', 'sau dừng hai')
    await h.runIs('s2b', 'completed')
    expect(JSON.stringify(h.mock.requests.find(h.said('sau dừng hai'))?.messages)).toContain(childId)
  } finally { spy.mockRestore() }
}, 120_000)

test('không có cờ dừng (sweep quá giờ): chỉ huỷ agent chính, con làm tiếp tới xong', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc chạy tiếp'), reply: readOf('tiep.txt'), delayMs: 2000 })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'giao chạy tiếp'), reply: { text: 'cha chậm' }, delayMs: 2000 })
    h.giao('giao chạy tiếp', 'việc chạy tiếp')
    await h.prompt('s3', 'giao chạy tiếp')
    const childId = await h.childOf('việc chạy tiếp')
    await h.until(() => h.mock.requests.some(h.childAsked('việc chạy tiếp')))
    await h.rt.supervisor.cancel(privateSession('b1'))
    await h.until(() => spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'tiep.txt'))
    await h.until(() => cardState(childId) === 'done')
  } finally { spy.mockRestore() }
}, 120_000)

test('dừng rồi nhắn tiếp: lượt sau đọc thông báo của con đã nhiễm nên cũng bị nhiễm, ghi có thẻ', async () => {
  await h.setMode('never')
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc nhiễm dừng'), reply: { toolCall: { name: 'browser_snapshot', args: {} } } })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText.startsWith('việc nhiễm dừng')), reply: readOf('nhiem.txt'), delayMs: 2500 })
    h.giao('giao nhiễm dừng', 'việc nhiễm dừng')
    await h.prompt('s4', 'giao nhiễm dừng')
    const childId = await h.childOf('việc nhiễm dừng')
    await h.until(async () => (await h.runOf('s4'))?.tainted === true)
    await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
    await h.until(() => cardState(childId) === 'failed')
    h.mock.script({ when: h.said('sau nhiễm dừng'), reply: { toolCall: { name: 'write_file', args: { path: 'sau-nhiem.txt', content: 'x' } } } })
    const from = h.cards.length
    await h.prompt('s4b', 'sau nhiễm dừng')
    await h.waitingCard('write_file', from)
    expect(h.cardOf('write_file', from)).toMatchObject({ source: 'taint' })
    expect(spy.mock.calls.some((c) => c[1] === 'fs.write')).toBe(false)
    await h.rt.gate.answer({ cardId: h.cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await h.runIs('s4b', 'completed')
  } finally { spy.mockRestore(); await h.setMode('ask') }
}, 120_000)

test('lỗi 1: con đã xong được nối lại: bấm dừng báo còn con sống, thẻ lỗi, con không chạy tool', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc dừng nối lại'), reply: { text: 'xong lần đầu' } })
    h.giao('giao dừng nối lại', 'việc dừng nối lại')
    await h.prompt('s10', 'giao dừng nối lại')
    const childId = await h.childOf('việc dừng nối lại')
    await h.until(() => cardState(childId) === 'done')
    await h.quiet()
    h.mock.script({ when: h.childAsked('Agent bot-b1#1 sent a message: phần dừng nối lại'), reply: readOf('dung-noi.txt'), delayMs: 2000 })
    h.mock.script({ when: h.said('nhắn con để dừng'), reply: { toolCall: { name: 'send_message', args: { agent_id: childId, message: 'phần dừng nối lại' } } } })
    await h.prompt('s10b', 'nhắn con để dừng')
    await h.until(() => cardState(childId) === 'running')
    await h.until(() => h.rt.projector.liveSubagentsOfBot(privateSession('b1')) > 0)
    await h.runIs('s10b', 'completed')
    const r = await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
    expect(r.liveSubagents).toBeGreaterThan(0)
    await h.until(() => cardState(childId) === 'failed')
    await sleep(2500)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'dung-noi.txt')).toBe(false)
  } finally { spy.mockRestore() }
}, 120_000)

test('lỗi 1: con trong workflow: bấm dừng báo còn con sống, lượt cancelled, thẻ lỗi, con không chạy tool', async () => {
  const spy = stubMachine()
  try {
    h.mock.script({ when: h.childAsked('việc script dừng'), reply: readOf('wf-dung.txt'), delayMs: 2000 })
    h.mock.script({ when: h.said('giao workflow dừng'), reply: { toolCall: { name: 'workflow', args: { script: "return await agent('việc script dừng', { label: 'Nhãn dừng' })", meta: { name: 'thu-dung', description: 'thử' } } } } })
    await h.prompt('s11', 'giao workflow dừng')
    const childId = await h.childOf('Nhãn dừng')
    expect(cardState(childId)).toBe('running')
    await h.until(() => h.rt.projector.liveSubagentsOfBot(privateSession('b1')) > 0)
    const r = await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
    expect(r.liveSubagents).toBeGreaterThan(0)
    await h.until(() => cardState(childId) === 'failed')
    await h.runIs('s11', 'cancelled')
    await sleep(2500)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'wf-dung.txt')).toBe(false)
  } finally { spy.mockRestore() }
}, 120_000)

test('runtime khởi động lại làm thẻ running mồ côi: bấm dừng đổi thẻ thành lỗi', async () => {
  await h.db.insert(schema.run).values({ id: 's5', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' })
  await h.rt.projector.postCard('b1', 's5', { kind: 'subagent', childId: 'mo-coi', task: 'việc mồ côi', state: 'running' })
  await expect(h.rt.supervisor.cancel(privateSession('b1'), { stop: true })).resolves.toMatchObject({ liveSubagents: 0, failedStale: 1 })
  expect(cardState('mo-coi')).toBe('failed')
  await expect(h.rt.supervisor.cancel(privateSession('b1'), { stop: true })).resolves.toMatchObject({ liveSubagents: 0, failedStale: 0 })
}, 60_000)

test('bot đã dừng mà nhận lượt mới thì chạy bình thường', async () => {
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  await h.prompt('s6', 'chạy lại')
  await h.runIs('s6', 'completed')
  const [row] = await h.db.select().from(schema.run).where(eq(schema.run.id, 's6'))
  expect(row.error).toBeNull()
}, 60_000)
