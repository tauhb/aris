// Model sập giữa lượt: lượt đỗ, tới giờ (hay đổi model) thì chạy tiếp trên cùng lượt; thao tác đã chạy không chạy lại, kể cả khi runtime bị SIGKILL lúc đang đỗ.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { appendMessage, listMessages, schema } from '@aris/db'
import { OUTAGE_RESUME_TEXT } from '../src/budget-parks.ts'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness, model: MockGateway, gate: Server
/** Lời gọi nào bị gate trả lỗi, và mã trả về theo model. */
let down: (body: string) => number | undefined = () => undefined
const bodies: string[] = []
/** Giữ lời gọi model của agent con tới khi test thả. */
let releaseChild: () => void = () => {}
let childHeld: Promise<void> = Promise.resolve()
/** Giữ lời gọi model của lượt từ Slack tới khi test thả. */
let releaseSlack: () => void = () => {}
let slackHeld: Promise<void> = Promise.resolve()
const isChild = (body: string) => body.includes('VIEC-CON') && !body.includes('"role":"tool"')

beforeEach(async () => {
  down = () => undefined; bodies.length = 0
  childHeld = new Promise((r) => { releaseChild = r })
  slackHeld = new Promise((r) => { releaseSlack = r })
  model = await startMockGateway()
  gate = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    if (isChild(body)) await childHeld
    if (body.includes('CAU-SLACK')) await slackHeld
    const status = down(body)
    if (status) {
      res.writeHead(status, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: `${status} gateway thử` } }))
    }
    bodies.push(body)
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => typeof v === 'string' && !['host', 'content-length', 'connection', 'upgrade'].includes(k))) as Record<string, string>
    const r = await fetch(new URL(req.url!.replace(/^\/v1/, ''), `${model.url.replace(/\/$/, '')}/`.replace(/\/v1\/$/, '/v1/')).href, { method: req.method, headers, ...(body ? { body } : {}) })
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((r) => gate.listen(0, '127.0.0.1', () => r()))
  h = await startRestartHarness({ gatewayUrl: `http://127.0.0.1:${(gate.address() as AddressInfo).port}${new URL(model.url).pathname.replace(/\/$/, '')}` })
  model.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'ghi rồi báo', reply: { toolCall: { name: 'shell', args: { command: `echo MARK-A >> ${join(h.dir, 'a.txt')}; echo MARK-A` } } } })
  await h.db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  await h.db.update(schema.modelCredential).set({ models: ['mock-a', 'mock-b'] })
  await h.start()
}, 60_000)
afterEach(async () => {
  releaseChild(); releaseSlack()
  await h?.close(); await model.close()
  gate.closeAllConnections(); await new Promise<void>((r) => gate.close(() => r()))
}, 60_000)

const run = async () => (await h.db.select().from(schema.run).where(eq(schema.run.id, 'r1')))[0]!
const until = (status: string) => vi.waitFor(async () => expect((await run()).status).toBe(status), { timeout: 60_000, interval: 100 })
    .catch(async (e) => { throw new Error(`${(e as Error).message} ${JSON.stringify(await run())} REQS=${bodies.length}`) })
/** Tới giờ thử lại rồi quét. */
async function retryNow() {
  await h.db.update(schema.run).set({ outageRetryAt: new Date(Date.now() - 1000) }).where(eq(schema.run.id, 'r1'))
  await h.send('budget')
}
async function parkAfterTool() {
  down = (body) => (body.includes('"role":"tool"') ? 503 : undefined)
  await h.send('send', { runId: 'r1', text: 'ghi rồi báo' })
  await until('parked')
  expect(await run()).toMatchObject({ parkReason: 'model_outage', outageAttempts: 1 })
  expect(h.lines('a.txt')).toBe(1)
}
async function resumed() {
  await until('completed')
  expect(h.lines('a.txt')).toBe(1)
  const last = bodies.at(-1)!
  expect(last).toContain(OUTAGE_RESUME_TEXT.slice(0, 20))
  expect(last).toContain('MARK-A')
  expect(await h.db.select().from(schema.run)).toHaveLength(1)
}

test('503 sau khi công cụ đã chạy: đỗ, model hồi phục thì chạy tiếp, công cụ đúng một lần', async () => {
  await parkAfterTool()
  down = () => undefined
  await retryNow()
  await resumed()
}, 120_000)

test('còn gián đoạn ở lần thử thì đỗ lại; SIGKILL lúc đang đỗ, bật lại vẫn thử đúng hạn', async () => {
  await parkAfterTool()
  await retryNow()
  await vi.waitFor(async () => expect(await run()).toMatchObject({ status: 'parked', outageAttempts: 2 }), { timeout: 60_000, interval: 100 })
  await h.kill()
  down = () => undefined
  await h.start()
  await h.send('budget')
  expect((await run()).status).toBe('parked')
  await retryNow()
  await resumed()
}, 180_000)

test('khoá sai (401) thì lỗi ngay, không đỗ', async () => {
  down = () => 401
  await h.send('send', { runId: 'r1', text: 'ghi rồi báo' })
  await until('failed')
}, 120_000)

test('chuỗi hai model, một khoá sai một 503: đỗ; đổi model khi chưa chạy công cụ thì thử ngay bằng model mới', async () => {
  await h.db.insert(schema.botModel).values({ botId: 'b1', orgId: 'o1', position: 1, credentialId: 'c1', modelId: 'mock-b' })
  down = (body) => (body.includes('"model":"c1/mock-b"') || body.includes('"model":"mock-b"') ? 503 : 401)
  await h.send('send', { runId: 'r1', text: 'ghi rồi báo' })
  await until('parked')
  expect(await run()).toMatchObject({ parkReason: 'model_outage' })
  await h.db.delete(schema.botModel)
  await h.db.update(schema.bot).set({ modelId: 'mock-b' })
  await h.send('models')
  down = () => undefined
  await h.send('budget')
  await until('completed')
  // Phiên mới theo model mới vẫn biết đang làm yêu cầu nào.
  const last = bodies.at(-1)!
  expect(last).toMatch(/"model":"(c1\/)?mock-b"/)
  expect(last).toContain(OUTAGE_RESUME_TEXT.slice(0, 20))
  expect(last).toContain('ghi rồi báo')
}, 120_000)

/** Cha giao việc cho agent con rồi chết vì 503 trong lúc con còn đang chạy. */
async function parkWithChild() {
  model.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'giao con', reply: { toolCall: { name: 'subagent', args: { description: 'VIEC-CON', prompt: 'VIEC-CON' } } } })
  model.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('VIEC-CON'), reply: { text: 'con xong rồi' } })
  down = (body) => (!isChild(body) && body.includes('"role":"tool"') ? 503 : undefined)
  await h.send('send', { runId: 'r1', text: 'giao con' })
  await until('parked')
}
const parentCalls = () => bodies.filter((b) => !isChild(b))
const cardState = async (id: string) => (await h.cardAt(id))?.state
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function doneOnce(card: string, parents: number) {
  await until('completed')
  // Chờ thêm một nhịp và quét lại: không còn gì được gửi lần hai.
  await h.send('budget')
  await sleep(1500)
  expect(parentCalls()).toHaveLength(parents)
  expect(await h.db.select().from(schema.run)).toHaveLength(1)
  expect(await run()).toMatchObject({ status: 'completed', parkReason: null, outageSince: null, outageCardId: null })
  expect(await cardState(card)).toBe('resumed')
}

test('agent con còn sống: quét và nút Thử lại không gửi; con xong thì cha chạy tiếp đúng một lần, kể cả quét ngay lúc đó', async () => {
  await parkWithChild()
  const card = (await run()).outageCardId!
  const before = parentCalls().length
  await h.db.update(schema.run).set({ outageRetryAt: new Date(Date.now() - 1000) })
  await h.send('budget')
  await expect(h.send('retry', { runId: 'r1' })).rejects.toThrow('CHUA_THU_DUOC')
  await sleep(1000)
  expect(parentCalls()).toHaveLength(before)
  expect((await run()).status).toBe('parked')
  down = () => undefined
  releaseChild()
  await h.send('budget')
  await doneOnce(card, before + 1)
  expect(bodies.join('')).not.toContain(OUTAGE_RESUME_TEXT.slice(0, 20))
}, 180_000)

test('lượt đánh thức của agent con vẫn gián đoạn: đỗ lại, hồi phục thì chạy đúng một lần', async () => {
  await parkWithChild()
  const card = (await run()).outageCardId!
  releaseChild()
  await vi.waitFor(async () => expect(await run()).toMatchObject({ status: 'parked', outageAttempts: 2 }), { timeout: 60_000, interval: 100 })
  const before = parentCalls().length
  down = () => undefined
  await retryNow()
  await doneOnce(card, before + 1)
}, 180_000)

// Cùng một thread riêng nhận tin từ web và từ Slack/Lark: mỗi yêu cầu phải được trả lời ở đúng lượt của nó.
test('lượt web đỗ, tin Slack tới sau: không gộp yêu cầu, lượt web chờ rồi thử lại ngay và trả lời ở lượt của mình', async () => {
  model.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('CAU-SLACK'), reply: { text: 'đáp cho Slack' } })
  model.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith(OUTAGE_RESUME_TEXT), reply: { text: 'đáp cho web' } })
  down = () => 503
  await h.send('send', { runId: 'r1', text: 'việc riêng trên web' })
  // Như API: tin của người nằm trong thread, gắn với lượt.
  await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'th1', role: 'user', runId: 'r1', blocks: [{ type: 'text', text: 'việc riêng trên web' }] }))
  await until('parked')
  down = () => undefined
  await h.send('send', { runId: 'r2', text: 'CAU-SLACK' })
  const status = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!.status
  await vi.waitFor(async () => expect(await status('r2')).toBe('running'), { timeout: 60_000, interval: 100 })
  await h.db.update(schema.run).set({ outageRetryAt: new Date(Date.now() - 1000) }).where(eq(schema.run.id, 'r1'))
  await h.send('budget')
  expect((await run()).status).toBe('parked')
  await h.db.update(schema.run).set({ outageRetryAt: new Date(Date.now() + 3_600_000) }).where(eq(schema.run.id, 'r1'))
  releaseSlack()
  await vi.waitFor(async () => expect(await status('r2')).toBe('completed'), { timeout: 60_000, interval: 100 })
  expect((await run()).status).toBe('parked')
  expect(bodies.join('')).not.toContain('Yêu cầu gửi trước đó chưa được trả lời')
  // Lượt Slack chạy được model thật nên lượt web tới hạn ngay.
  await h.send('budget')
  await until('completed')
  const said = async (runId: string) => (await h.db.transaction((tx) => listMessages(tx, h.master, { threadId: 'th1' })))
    .filter((m) => m.runId === runId && m.role === 'bot').flatMap((m) => m.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])))
  expect(await said('r2')).toEqual(['đáp cho Slack'])
  expect(await said('r1')).toEqual(['đáp cho web'])
}, 180_000)
