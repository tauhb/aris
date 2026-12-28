// GĐ 3 tiêu chí 8: hết ngân sách giữa lượt thì đỗ, nâng trần thì chạy tiếp trên cùng lượt; thao tác đã chạy không chạy lại, kể cả khi runtime bị SIGKILL lúc đang đỗ.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { rmSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { BUDGET_MARK, DEFAULT_TIMEZONE, monthOf, schema, setBudget } from '@aris/db'
import { BUDGET_RESUME_TEXT } from '../src/budget-parks.ts'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness, model: MockGateway, gate: Server
/** Lời gọi model có kết quả tool đi qua khi còn chặn thì nhận 402 như gateway thật. */
let blocked = true
const bodies: string[] = []

beforeEach(async () => {
  blocked = true; bodies.length = 0
  model = await startMockGateway()
  gate = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    if (blocked && body.includes('"role":"tool"')) {
      res.writeHead(402, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { code: 'BUDGET_EXCEEDED', message: `${BUDGET_MARK.exceeded} Công ty: đã dùng 2 trên trần 1 USD` } }))
    }
    bodies.push(body)
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => typeof v === 'string' && !['host', 'content-length', 'connection'].includes(k))) as Record<string, string>
    const r = await fetch(new URL(req.url!.replace(/^\/v1/, ''), `${model.url.replace(/\/$/, '')}/`.replace(/\/v1\/$/, '/v1/')).href, { method: req.method, headers, ...(body ? { body } : {}) })
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((r) => gate.listen(0, '127.0.0.1', () => r()))
  h = await startRestartHarness({ gatewayUrl: `http://127.0.0.1:${(gate.address() as AddressInfo).port}${new URL(model.url).pathname.replace(/\/$/, '')}` })
  model.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'ghi rồi báo', reply: { toolCall: { name: 'shell', args: { command: `echo MARK-A >> ${join(h.dir, 'a.txt')}; echo MARK-A` } } } })
  await h.db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  await h.db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'mock-a', input: '1', output: '1' })
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await h.db.insert(schema.spendMonth).values({ orgId: 'o1', month: monthOf(new Date(), DEFAULT_TIMEZONE), scope: 'org', scopeId: 'o1', usd: '0' })
  await h.start()
}, 60_000)
afterEach(async () => {
  await h?.close(); await model.close()
  gate.closeAllConnections(); await new Promise<void>((r) => gate.close(() => r()))
}, 60_000)

const run = async () => (await h.db.select().from(schema.run).where(eq(schema.run.id, 'r1')))[0]!
const overspend = () => h.db.update(schema.spendMonth).set({ usd: '2' })
const until = (status: string) => vi.waitFor(async () => expect((await run()).status).toBe(status), { timeout: 30_000, interval: 100 })

/** Lượt chạy tool A rồi hết tiền ở lời gọi model kế tiếp: đỗ. */
async function parkAfterTool() {
  // Còn tiền lúc gửi, hết tiền khi tool đã chạy.
  await h.send('send', { runId: 'r1', text: 'ghi rồi báo' })
  await vi.waitFor(() => expect(h.lines('a.txt')).toBe(1), { timeout: 30_000, interval: 50 })
  await overspend()
  await until('parked')
  expect(await run()).toMatchObject({ parkReason: 'budget' })
}
async function resumed() {
  await until('completed').catch(async (e) => { throw new Error(`${(e as Error).message} ${JSON.stringify(await run())} REQS=${bodies.length}`) })
  expect(h.lines('a.txt')).toBe(1)
  // Lời gửi lại cho model còn nguyên kết quả của tool A.
  const last = bodies.at(-1)!
  expect(last).toContain(BUDGET_RESUME_TEXT.slice(0, 20))
  expect(last).toContain('MARK-A')
  expect(await h.db.select().from(schema.run)).toHaveLength(1)
}

test('nâng trần thì chạy tiếp trên cùng lượt, tool A đúng một lần', async () => {
  await parkAfterTool()
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
  blocked = false
  await h.send('budget')
  await resumed()
}, 120_000)

test('SIGKILL lúc đang đỗ, nâng trần khi runtime tắt: bật lại thì chạy tiếp', async () => {
  await parkAfterTool()
  await h.kill()
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
  blocked = false
  await h.start()
  await h.send('budget')
  await resumed()
}, 120_000)

/** Đổi điều gì đó làm phiên đang dở không còn: lượt phải lỗi rõ ràng, không được "làm tiếp" trong phiên khác. */
async function refused() {
  await until('failed')
  expect(((await run()).error as { message: string }).message).toContain('không chạy tiếp được')
  expect(bodies.some((b) => b.includes(BUDGET_RESUME_TEXT.slice(0, 20)))).toBe(false)
  expect(h.lines('a.txt')).toBe(1)
}

test('đổi model lúc đang đỗ: không làm tiếp trong phiên mới', async () => {
  await parkAfterTool()
  await h.kill()
  await h.db.update(schema.modelCredential).set({ models: ['mock-a', 'mock-b'] })
  await h.db.update(schema.bot).set({ modelId: 'mock-b' })
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
  blocked = false
  await h.start()
  await h.send('budget')
  await refused()
}, 120_000)

test('mất phiên rồi có tin mới trước khi đánh thức: không làm tiếp', async () => {
  await parkAfterTool()
  await h.kill()
  rmSync(join(h.dir, 'data', 'runners', 's1', 'dsh-home', 'sessions'), { recursive: true, force: true })
  blocked = false
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
  await h.start()
  await h.send('prompt', { runId: 'r2', text: 'hỏi thêm' })
  await vi.waitFor(async () => expect((await h.db.select().from(schema.run).where(eq(schema.run.id, 'r2')))[0]!.status).toBe('completed'), { timeout: 30_000, interval: 100 })
  await h.send('budget')
  await refused()
}, 120_000)

test('tin mới sau khi chat đã nghỉ lâu không đổi phiên khi còn lượt đỗ: lượt đỗ vẫn chạy tiếp', async () => {
  await parkAfterTool()
  await h.db.update(schema.chatSession).set({ lastTurnAt: new Date(Date.now() - 7 * 3_600_000) })
  blocked = false
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
  await h.send('prompt', { runId: 'r2', text: 'hỏi thêm' })
  await vi.waitFor(async () => expect((await h.db.select().from(schema.run).where(eq(schema.run.id, 'r2')))[0]!.status).toBe('completed'), { timeout: 30_000, interval: 100 })
  await h.send('budget')
  await until('completed')
}, 120_000)
