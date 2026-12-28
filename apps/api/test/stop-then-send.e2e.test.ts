// Bấm Dừng rồi nhắn ngay khi lượt cũ chưa dừng xong: tin tới bot đúng một lần dù runner hay runtime tắt giữa chừng, thao tác cũ không chạy.
// Dừng và gửi tin bằng đúng hàm của API; runtime nằm ở tiến trình con để giết được.
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startRestartHarness, type RestartHarness } from '../../runtime/test/restart-harness.ts'
import { sendMessage, type UserCtx } from '../src/send.ts'
import { stopThread } from '../src/stop.ts'

let h: RestartHarness, ctx: UserCtx, reach: boolean
/** Chạy giữa lúc API đã ghi xong Dừng và lúc runtime nhận lệnh; `lost`: lời gọi huỷ hỏng, runtime vẫn sống. */
let beforeCancel: (() => Promise<void>) | undefined, lost: boolean
/** Giữ lời giao cho runtime: tin đã ghi ở DB mà runtime chưa nhận. */
let beforePrompt: Promise<void> | undefined
const run = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const waitStatus = (id: string, status: string) => vi.waitFor(async () => expect((await run(id)).status).toBe(status), { timeout: 30_000, interval: 50 })
// Lượt rà memory chạy sau mỗi lượt xong cũng chép lại tin: không phải lời gửi cho bot.
const asked = (text: string) => h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes(text) && !r.lastUserText.startsWith('Hôm nay:')).length

beforeEach(async () => {
  h = await startRestartHarness()
  reach = false; beforeCancel = undefined; lost = false; beforePrompt = undefined
  const runtime = {
    cancel: async (_session: string, o?: { runIds?: string[] }) => {
      if (lost) throw new Error('không gọi được runtime')
      await beforeCancel?.()
      await h.send('stop', { ...(reach ? { reach: '1' } : {}), ...(o?.runIds ? { runIds: JSON.stringify(o.runIds) } : {}) })
      return { liveSubagents: 0, failedStale: 0 }
    },
    prompt: async (p: { runId: string; text: string; mode: string }) => { await beforePrompt; await h.send('deliver', { runId: p.runId, text: p.text, mode: p.mode }) },
  }
  ctx = { deps: { env: { masterKey: h.master }, systemDb: h.db, appDb: h.db, runtime } as unknown as UserCtx['deps'], tenant: { userId: 'u1', orgId: 'o1' }, user: { id: 'u1' } }
  await h.start()
}, 60_000)
afterEach(async () => { await h?.close() }, 60_000)

const command = () => `echo A >> ${join(h.dir, 'out.txt')}`
const shell = () => ({ toolCall: { name: 'shell', args: { command: command() } } })
const say = (text: string) => sendMessage(ctx, { botId: 'b1', text, clientNonce: text })

/** Lượt thường, bot đang nghĩ và sắp gọi thao tác. */
async function ordinary() {
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', delayMs: 4_000, reply: shell() })
  const { runId } = await say('làm A')
  await vi.waitFor(() => expect(asked('làm A')).toBe(1), { timeout: 20_000, interval: 20 })
  await waitStatus(runId, 'running')
  return runId
}

/** Lượt từng đỗ, thao tác đã được duyệt, bot đang nghĩ và sắp gọi lại. */
async function resumed() {
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: shell() })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Đã duyệt'), delayMs: 4_000, reply: shell() })
  const { runId } = await say('làm A')
  const card = await h.waitCard('shell')
  await h.kill(); await h.start()
  await waitStatus(runId, 'parked')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(asked('Đã duyệt')).toBe(1), { timeout: 20_000, interval: 20 })
  await waitStatus(runId, 'running')
  return runId
}

describe.each([['lượt thường', ordinary], ['lượt từng đỗ chờ duyệt', resumed]] as const)('%s', (_name, begin) => {
  test.each([
    ['runner đang tắt', async () => { void h.send('models').catch(() => {}) }, async () => {}],
    ['runner tắt ngay sau tin', async () => {}, async () => { await h.send('models') }],
    ['runtime chết đột ngột ngay sau tin', async () => {}, async () => { await h.kill(); await h.start() }],
    ['runtime tắt êm ngay sau tin', async () => {}, async () => { await h.terminate(); await h.start() }],
    ['không có gì tắt', async () => { }, async () => {}],
  ] as const)('Dừng rồi nhắn, %s: lượt cũ đã huỷ, tin tới bot một lần, thao tác cũ không chạy', async (name, before, after) => {
    reach = name === 'không có gì tắt'
    const old = await begin()
    expect(await stopThread(ctx, 'b1', null)).toEqual({ stopped: true })
    await before()
    const sent = await say('tin mới')
    await after()
    await waitStatus(old, 'cancelled')
    await waitStatus(sent.runId, 'completed')
    await new Promise((r) => setTimeout(r, 5_000))
    expect(asked('tin mới')).toBe(1)
    expect(sent.runId).not.toBe(old)
    expect((await run(old)).status).toBe('cancelled')
    expect(asked('Đã duyệt')).toBeLessThanOrEqual(1)
    expect(h.lines('out.txt')).toBe(0)
  }, 120_000)
})

const answer = (when: string, text: string, delayMs = 0) => h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === when, delayMs, reply: { text } })
const asking = (text: string) => vi.waitFor(() => expect(asked(text)).toBe(1), { timeout: 20_000, interval: 20 })

test.each([
  ['bot đang rảnh', false],
  ['lượt cũ vừa xong', true],
])('lệnh Dừng tới runtime muộn, %s: lượt của tin gửi trong lúc đó vẫn chạy', async (_name, old) => {
  reach = true
  let before: string | undefined
  if (old) {
    answer('việc trước', 'xong việc trước', 2_000)
    before = (await say('việc trước')).runId
    await asking('việc trước')
    await waitStatus(before, 'running')
  }
  answer('tin sau Dừng', 'trả lời tin sau Dừng', 4_000)
  let sent: { runId: string } | undefined
  beforeCancel = async () => {
    if (before) await waitStatus(before, 'completed')
    sent = await say('tin sau Dừng')
    await asking('tin sau Dừng')
    await waitStatus(sent.runId, 'running')
  }
  await stopThread(ctx, 'b1', null)
  await waitStatus(sent!.runId, 'completed')
  expect(asked('tin sau Dừng')).toBe(1)
}, 120_000)

test('lượt còn `queued` ở DB mà đã ở trong runner: Dừng vẫn dừng nó, thao tác không chạy', async () => {
  reach = true
  const old = await ordinary()
  await h.db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, old))
  await stopThread(ctx, 'b1', null)
  await new Promise((r) => setTimeout(r, 6_000))
  expect((await run(old)).status).toBe('cancelled')
  expect(h.lines('out.txt')).toBe(0)
}, 120_000)

test('Dừng, nhắn A và B (cùng xếp hàng), rồi nhắn C khi A đang chạy: bot đọc A, B, C', async () => {
  reach = true
  const old = await ordinary()
  answer('tin A', 'trả lời A', 4_000)
  answer('tin B', 'trả lời B')
  answer('tin C', 'trả lời C')
  let release!: () => void
  const hold = new Promise<void>((r) => { release = r })
  beforeCancel = () => hold
  const stopping = stopThread(ctx, 'b1', null)
  await vi.waitFor(async () => expect((await run(old)).endReason).toBe('stopped'), { timeout: 10_000, interval: 20 })
  // Cả hai cùng xếp hàng: giữ lời giao tới khi B đã ghi, không thì tin A tới runtime đã làm nó dừng lượt cũ trước khi B được gửi.
  let deliver!: () => void
  beforePrompt = new Promise<void>((r) => { deliver = r })
  const written = (count: number) => vi.waitFor(async () => expect(await h.db.select().from(schema.run)).toHaveLength(count), { timeout: 10_000, interval: 20 })
  const first = say('tin A')
  await written(2)
  const second = say('tin B')
  await written(3)
  beforePrompt = undefined
  deliver()
  const a = await first, b = await second
  expect(b.runId).not.toBe(a.runId)
  release()
  await stopping
  await asking('tin A')
  await waitStatus(a.runId, 'running')
  const c = await say('tin C')
  for (const r of [a, b, c]) await waitStatus(r.runId, 'completed')
  // Xét thứ tự trong cuộc trò chuyện bot đọc, không theo từng lời gọi.
  const read = h.mock.requests.map((r) => JSON.stringify((r.body as { messages: unknown[] }).messages)).filter((m) => m.includes('tin C') && !m.includes('Tin người dùng trong lượt này')).at(-1)!
  expect(read.indexOf('tin A')).toBeGreaterThan(-1)
  expect(read.indexOf('tin A')).toBeLessThan(read.indexOf('tin B'))
  expect(read.indexOf('tin B')).toBeLessThan(read.indexOf('tin C'))
}, 120_000)

test('lời gọi huỷ hỏng khi runtime còn sống: tin sau đó làm lượt cũ bị huỷ, không đợi nó chạy xong', async () => {
  answer('việc dài', 'xong việc dài', 40_000)
  const old = (await say('việc dài')).runId
  await asking('việc dài')
  await waitStatus(old, 'running')
  lost = true
  await expect(stopThread(ctx, 'b1', null)).rejects.toThrow('không gọi được runtime')
  answer('tin mới', 'trả lời tin mới')
  const sent = await say('tin mới')
  await vi.waitFor(async () => expect((await run(sent.runId)).status).toBe('completed'), { timeout: 15_000, interval: 50 })
  expect((await run(old)).status).toBe('cancelled')
}, 120_000)

test('lượt routine đỗ vừa được duyệt, đang chờ phiên rảnh: Dừng huỷ nó; lượt routine chưa từng đỗ để nguyên', async () => {
  reach = true
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm A', reply: shell() })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Đã duyệt'), reply: shell() })
  const a = (await say('làm A')).runId
  const card = await h.waitCard('shell')
  await h.kill(); await h.start()
  await waitStatus(a, 'parked')
  await h.db.update(schema.run).set({ trigger: 'routine' }).where(eq(schema.run.id, a))
  answer('làm B', 'xong B', 8_000)
  await h.send('send', { runId: 'rb', text: 'làm B', mode: 'queue' })
  await asking('làm B')
  answer('làm C', 'xong C')
  await h.send('send', { runId: 'rc', text: 'làm C', mode: 'queue' })
  await h.db.update(schema.run).set({ trigger: 'routine' }).where(eq(schema.run.id, 'rc'))
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await waitStatus(a, 'waiting')
  expect((await run(a)).parkedMs).toBeGreaterThan(0)
  expect(await stopThread(ctx, 'b1', null)).toEqual({ stopped: true })
  await waitStatus('rc', 'completed')
  await new Promise((r) => setTimeout(r, 3_000))
  expect((await run(a)).status).toBe('cancelled')
  expect(asked('Đã duyệt')).toBe(0)
  expect(h.lines('out.txt')).toBe(0)
  expect(h.finished()).toContainEqual({ runId: a, status: 'cancelled' })
}, 120_000)

test('lệnh Dừng tới runtime khi lượt của tin mới đã mở thẻ duyệt: thẻ đó còn chờ, duyệt xong thao tác chạy', async () => {
  reach = true
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'làm mới', reply: shell() })
  let sent: { runId: string } | undefined, card: { id: string } | undefined
  beforeCancel = async () => {
    sent = await say('làm mới')
    card = await h.waitCard('shell')
  }
  await stopThread(ctx, 'b1', null)
  await h.send('answer', { cardId: card!.id, decision: 'once' })
  await waitStatus(sent!.runId, 'completed')
  expect(h.lines('out.txt')).toBe(1)
}, 120_000)
