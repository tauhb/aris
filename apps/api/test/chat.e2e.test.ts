import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { ProductEventT } from '@aris/contracts'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, botId: string

async function collect(rpc: ReturnType<typeof rpcClient>, afterSeq: number, until: (e: ProductEventT) => boolean, ms = 60_000) {
  const seen: Array<{ seq: number; event: ProductEventT }> = []
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), ms)
  try {
    for await (const it of await rpc.threads.subscribe({ botId, afterSeq }, { signal: ac.signal })) {
      seen.push(it); if (until(it.event)) break
    }
  } finally { clearTimeout(timer) }
  return seen
}

beforeAll(async () => {
  mock = await startMockGateway({ chunkDelayMs: 10 })
  api = await startTestApi({ runtime: 'real' })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Người Khác'))
  const cred = await a.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })
  const [aris] = await a.bots.list({})
  botId = aris.id
  await a.bots.update({ id: botId, patch: { modelProvider: cred.id, modelId: 'mock-a', instructions: 'Luôn xưng em.' } })
})
afterAll(async () => { await api?.close(); await mock?.close() })

test('gửi tin → stream progress → tin bot → run.completed; khoá thật qua gateway; instructions vào prompt', async () => {
  const done = collect(a, 0, (e) => e.type === 'run.completed')
  const sent = await a.threads.send({ botId, text: 'xin chào', clientNonce: 'n-1' })
  expect(sent.mode).toBe('followup')
  const seen = await done
  const types = seen.map((s) => s.event.type)
  expect(types[0]).toBe('thread.message.created')
  expect(types).toContain('run.started')
  expect(types.at(-1)).toBe('run.completed')
  const streamed = seen.flatMap((s) => (s.event.type === 'thread.progress' ? [s.event.delta] : [])).join('')
  expect(streamed).toBe('OK: xin chào')
  const botMsg = seen.find((s) => s.event.type === 'thread.message.created' && s.event.message.role === 'bot')
  expect(botMsg).toBeTruthy()
  expect(mock.requests.at(-1)?.auth).toBe('Bearer sk-that')
  expect(JSON.stringify(mock.requests.at(-1)?.messages[0])).toContain('Luôn xưng em.')
  const h = await a.threads.history({ botId })
  expect(h.messages.map((m) => m.role)).toEqual(['user', 'bot'])
})

test('gửi lại cùng clientNonce thì không chạy thêm lượt', async () => {
  const again = await a.threads.send({ botId, text: 'xin chào', clientNonce: 'n-1' })
  const h = await a.threads.history({ botId })
  expect(h.messages).toHaveLength(2)
  expect(again.messageId).toBe(h.messages[0].id)
})

test('nhắn thêm khi bot đang trả lời → steer vào cùng run', async () => {
  mock.script({ when: (r) => r.lastUserText === 'kể chuyện dài', reply: { text: 'Ngày xửa ngày xưa có một bot tên Aris làm việc rất chăm chỉ ở công ty An Phát…' } })
  const { seq: start } = (await a.threads.history({ botId })).messages.at(-1)!
  void start
  const first = await a.threads.send({ botId, text: 'kể chuyện dài', clientNonce: 'n-2' })
  const progress = await collect(a, 0, (e) => e.type === 'thread.progress' && e.runId === first.runId)
  const second = await a.threads.send({ botId, text: 'ngắn thôi em', clientNonce: 'n-3' })
  expect(second).toMatchObject({ mode: 'steer', runId: first.runId })
  await collect(a, progress.at(-1)!.seq, (e) => e.type === 'run.completed' && e.runId === first.runId)
  expect(mock.requests.some((r) => JSON.stringify(r.messages).includes('ngắn thôi em'))).toBe(true)
})

test('Stop dừng lượt đang chạy trong vòng 3 giây', async () => {
  const s = await a.threads.send({ botId, text: 'kể chuyện dài', clientNonce: 'n-4' })
  const seen = await collect(a, 0, (e) => e.type === 'thread.progress' && e.runId === s.runId)
  const t0 = Date.now()
  expect(await a.threads.stop({ botId })).toEqual({ stopped: true })
  await collect(a, seen.at(-1)!.seq, (e) => e.type === 'run.cancelled' && e.runId === s.runId)
  expect(Date.now() - t0).toBeLessThan(3000)
})

test('lỗi 2: Stop dừng được lượt đang chờ thẻ duyệt', async () => {
  // Bot tạo trên web ở "Chỉ việc rủi ro" nên write_file không hỏi: đặt "Hỏi" để có thẻ.
  await a.approvals.setMode({ botId, mode: 'ask' })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'ghi đi', reply: { toolCall: { name: 'write_file', args: { path: 'cho.txt', content: 'x' } } } })
  const s = await a.threads.send({ botId, text: 'ghi đi', clientNonce: 'n-the' })
  const card = async () => (await a.threads.history({ botId })).messages.flatMap((m) => m.blocks).flatMap((b) => (b.type === 'card' && b.card.kind === 'tool-approval' ? [b.card] : [])).at(-1)
  await vi.waitFor(async () => expect(await card()).toMatchObject({ state: 'waiting' }), { timeout: 10_000 })
  expect((await a.threads.history({ botId })).active?.runId).toBe(s.runId)
  expect(await a.threads.stop({ botId })).toEqual({ stopped: true })
  await collect(a, 0, (e) => e.type === 'run.cancelled' && e.runId === s.runId)
  await vi.waitFor(async () => expect((await card())?.state).not.toBe('waiting'), { timeout: 10_000 })
}, 60_000)

test('Stop khi lượt đã xong mà subagent còn sống: dừng con thật, báo stopped; không còn gì thì stopped=false', async () => {
  const said = (text: string) => (r: { lastRole?: string; lastUserText: string }) => r.lastRole === 'user' && r.lastUserText === text
  mock.script({ when: said('giao việc nền'), reply: { toolCall: { name: 'subagent', args: { description: 'việc nền', prompt: 'việc nền' } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('việc nền'), reply: { toolCall: { name: 'read_file', args: { path: 'nen.txt' } } }, delayMs: 2500 })
  const s = await a.threads.send({ botId, text: 'giao việc nền', clientNonce: 'n-nen' })
  await collect(a, 0, (e) => e.type === 'run.completed' && e.runId === s.runId)
  const subCard = async () => (await a.threads.history({ botId })).messages.flatMap((m) => m.blocks).flatMap((b) => (b.type === 'card' && b.card.kind === 'subagent' && b.card.task === 'việc nền' ? [b.card] : []))[0]
  await vi.waitFor(async () => expect(await subCard()).toMatchObject({ state: 'running' }), { timeout: 10_000 })
  await vi.waitFor(() => expect(mock.requests.some((r) => r.lastUserText.startsWith('việc nền'))).toBe(true), { timeout: 10_000 })
  const count = mock.requests.length
  expect(await a.threads.stop({ botId })).toEqual({ stopped: true })
  await vi.waitFor(async () => expect(await subCard()).toMatchObject({ state: 'failed' }), { timeout: 10_000 })
  await new Promise((r) => setTimeout(r, 3000))
  expect(mock.requests.length).toBe(count)
  expect((await a.threads.history({ botId })).active).toBeNull()
  expect(await a.threads.stop({ botId })).toEqual({ stopped: false })
}, 60_000)

test('tải lại: subscribe từ 0 phát lại đủ sự kiện đã lưu', async () => {
  // Đọc lại từ đầu: dừng khi đã thấy đủ hai lượt hoàn tất được phát lại.
  let done = 0
  const all = await collect(a, 0, (e) => e.type === 'run.completed' && ++done >= 2)
  expect(all[0].seq).toBe(1)
  expect(done).toBe(2)
})

test('người tổ chức khác không gửi được, không nghe được', async () => {
  await expect(b.threads.send({ botId, text: 'xâm nhập', clientNonce: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect((async () => { for await (const _ of await b.threads.subscribe({ botId, afterSeq: 0 })) break })()).rejects.toMatchObject({ code: 'NOT_FOUND' })
})
