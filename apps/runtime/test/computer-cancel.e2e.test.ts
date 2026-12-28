// Bấm Dừng hoặc quá giờ thì lệnh trên máy bị huỷ thật: signal tới ComputerManager.call, tool trả [CANCELLED], lượt không chờ lệnh.
import { createHash } from 'node:crypto'
import WebSocket from 'ws'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { HandError } from '../src/computers/hub.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'
import { privateSession } from '../src/session-key.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const OK = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', truncated: false, durationMs: 1, timedOut: false })
const shellOf = (command: string) => ({ toolCall: { name: 'shell', args: { command } } })

interface Seen { command: string; signal?: AbortSignal }
const seen: Seen[] = []
const ofCmd = (command: string) => seen.find((s) => s.command === command)
/** Máy giả: shell.exec treo cho tới khi hành vi của lệnh đó kết thúc nó. */
function stubMachine(behave: (command: string, signal?: AbortSignal) => Promise<unknown>) {
  return vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params, _t, opts) => {
    if (method !== 'shell.exec') return {} as never
    const command = (params as { command: string }).command
    seen.push({ command, signal: opts?.signal })
    return behave(command, opts?.signal) as never
  })
}
/** Như hub thật: abort thì reject CANCELLED. */
const honourAbort = (signal?: AbortSignal) => new Promise<never>((_, reject) => {
  if (signal?.aborted) return reject(new HandError('CANCELLED', 'đã huỷ'))
  signal?.addEventListener('abort', () => reject(new HandError('CANCELLED', 'đã huỷ')), { once: true })
})
const results: string[] = []
const botResult = (r: unknown) => (r as { eventType?: string; data?: { message?: { content?: Array<{ text?: string }> } } })

beforeAll(async () => {
  h = await startSubagentHarness({ turnTimeoutMs: 6000, sweepMs: 300 })
  await h.setMode('never')
  const handle = h.rt.projector.handle.bind(h.rt.projector)
  vi.spyOn(h.rt.projector, 'handle').mockImplementation(async (m) => {
    const x = botResult(m)
    if (x.eventType === 'tool/result') for (const c of x.data?.message?.content ?? []) if (c.text) results.push(c.text)
    return handle(m)
  })
})
afterEach(async () => { seen.length = 0; await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

test('bấm Dừng: lệnh của bot và của con đều bị huỷ, lượt kết thúc ngay dù máy không trả lời', async () => {
  // Lệnh của bot bỏ qua signal (máy bản cũ không hiểu frame huỷ): lượt vẫn không được chờ nó.
  const spy = stubMachine((command, signal) => (command === 'sleep bot' ? new Promise(() => {}) : honourAbort(signal)))
  try {
    h.mock.script({ when: h.childAsked('việc con chạy lệnh'), reply: shellOf('sleep con') })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'giao con chạy lệnh'), reply: shellOf('sleep bot') })
    h.giao('giao con chạy lệnh', 'việc con chạy lệnh')
    await h.prompt('c1', 'giao con chạy lệnh')
    await h.until(() => ofCmd('sleep bot') !== undefined && ofCmd('sleep con') !== undefined)
    expect(ofCmd('sleep bot')!.signal?.aborted).toBe(false)
    expect(ofCmd('sleep con')!.signal?.aborted).toBe(false)
    const t0 = Date.now()
    await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
    await h.runIs('c1', 'cancelled')
    expect(Date.now() - t0).toBeLessThan(4000)
    await h.until(() => ofCmd('sleep bot')!.signal!.aborted && ofCmd('sleep con')!.signal!.aborted, 5000)
    // Lệnh của bot không bao giờ được máy trả lời mà tool vẫn trả [CANCELLED] ngay: bridge không chờ runtime.
    await h.until(() => results.some((t) => t.includes('[CANCELLED] Lệnh đã bị huỷ giữa chừng.')), 5000)
  } finally { spy.mockRestore() }
}, 120_000)

test('quá giờ (sweep): lệnh của agent chính bị huỷ; kết quả đến muộn không lẫn vào lời gọi sau', async () => {
  const spy = stubMachine(async (command, signal) => {
    if (command === 'sleep chinh') {
      // Máy trả kết quả muộn sau khi lời gọi đã bị huỷ.
      await new Promise<void>((r) => signal?.addEventListener('abort', () => r(), { once: true }))
      await sleep(800)
      return OK('KET-QUA-MUON')
    }
    return OK(`xong ${command}`)
  })
  try {
    h.mock.script({ when: h.said('chạy lệnh quá giờ'), reply: shellOf('sleep chinh') })
    await h.prompt('c2', 'chạy lệnh quá giờ')
    await h.until(() => ofCmd('sleep chinh') !== undefined)
    // Quá giờ: sweep huỷ lượt (turnTimeoutMs 6 giây).
    await h.until(() => ofCmd('sleep chinh')!.signal!.aborted, 20_000)
    await h.runIs('c2', 'failed')
    await sleep(1200) // kết quả muộn của lệnh đã huỷ về tới runtime và bridge
    // Lượt sau: lệnh mới nhận đúng kết quả của nó.
    h.mock.script({ when: h.said('chạy lệnh mới'), reply: shellOf('echo moi') })
    await h.prompt('c2b', 'chạy lệnh mới')
    await h.runIs('c2b', 'completed')
    const last = JSON.stringify(h.mock.requests.at(-1)?.messages)
    expect(last).toContain('xong echo moi')
    expect(last).not.toContain('KET-QUA-MUON')
  } finally { spy.mockRestore() }
}, 120_000)

test('huỷ không có cờ dừng: chỉ lệnh của agent chính bị huỷ, lệnh của con chạy tiếp', async () => {
  const spy = stubMachine((_command, signal) => honourAbort(signal))
  try {
    h.mock.script({ when: h.childAsked('việc con tiếp tục'), reply: shellOf('sleep tiep') })
    h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && r.lastUserText === 'giao con tiếp tục'), reply: shellOf('sleep chinh') })
    h.giao('giao con tiếp tục', 'việc con tiếp tục')
    await h.prompt('c3', 'giao con tiếp tục')
    await h.until(() => ofCmd('sleep chinh') !== undefined && ofCmd('sleep tiep') !== undefined)
    await h.rt.supervisor.cancel(privateSession('b1'))
    await h.until(() => ofCmd('sleep chinh')!.signal!.aborted)
    await sleep(500)
    expect(ofCmd('sleep tiep')!.signal!.aborted).toBe(false)
    await h.rt.supervisor.cancel(privateSession('b1'), { stop: true }) // dọn con
    await h.until(() => ofCmd('sleep tiep')!.signal!.aborted)
  } finally { spy.mockRestore() }
}, 120_000)

/** Space riêng cho một runner giả, có bot của nó: runner chỉ gọi được bot trong space của mình. */
async function fakeSpace(id: string) {
  await h.db.insert(schema.space).values({ id, orgId: 'o1', name: id, ownerId: 'u1' })
  await h.db.insert(schema.bot).values({ id: `bot-${id}`, orgId: 'o1', spaceId: id, ownerId: 'u1', name: id })
}

test('computer.cancel của runner khác không huỷ được lời gọi không phải của nó, cũng không rơi xuống supervisor', async () => {
  const sha = (t: string) => createHash('sha256').update(t).digest('hex')
  const connect = async (scopeId: string) => {
    const spaceId = scopeId.slice('space:'.length)
    await fakeSpace(spaceId)
    await h.db.insert(schema.runner).values({ scopeId, orgId: 'o1', spaceId, tokenHash: sha(`tok-${scopeId}`), state: 'running' })
    const ws = new WebSocket(h.rt.hubUrl)
    await new Promise((r) => ws.once('open', r))
    const got: Array<Record<string, any>> = []
    ws.on('message', (raw) => got.push(JSON.parse(String(raw))))
    ws.send(JSON.stringify({ type: 'hello', scopeId, token: `tok-${scopeId}` }))
    await sleep(300) // hub xác thực hello bất đồng bộ, tin đến sớm hơn sẽ bị coi là chưa hello
    return { ws, got }
  }
  const x = await connect('space:cx'), y = await connect('space:cy')
  const spy = stubMachine((_command, signal) => honourAbort(signal))
  const observe = vi.spyOn(h.rt.supervisor, 'observe')
  try {
    // Cùng callId ở hai runner: khoá theo scope nên không đè nhau.
    for (const [r, cmd] of [[x, 'cho x'], [y, 'cho y']] as const) r.ws.send(JSON.stringify({ type: 'computer.call', callId: 'k1', botId: r === x ? 'bot-cx' : 'bot-cy', tool: 'shell', args: { command: cmd } }))
    await h.until(() => ofCmd('cho x') !== undefined && ofCmd('cho y') !== undefined)
    y.ws.send(JSON.stringify({ type: 'computer.cancel', callId: 'khong-co' }))
    y.ws.send(JSON.stringify({ type: 'computer.cancel', callId: 'k1' }))
    await h.until(() => ofCmd('cho y')!.signal!.aborted)
    await h.until(() => y.got.some((m) => m.type === 'computer.result' && m.callId === 'k1'))
    expect(y.got.find((m) => m.type === 'computer.result')?.text).toMatch(/^\[CANCELLED\]/)
    await sleep(300)
    expect(ofCmd('cho x')!.signal!.aborted).toBe(false)
    expect(x.got.some((m) => m.type === 'computer.result')).toBe(false)
    expect(observe.mock.calls.some((c) => (c[0] as { type?: string }).type === 'computer.cancel')).toBe(false)
    x.ws.send(JSON.stringify({ type: 'computer.cancel', callId: 'k1' }))
    await h.until(() => ofCmd('cho x')!.signal!.aborted)
    // Đã xong rồi thì cancel muộn không làm gì.
    y.ws.send(JSON.stringify({ type: 'computer.cancel', callId: 'k1' }))
  } finally { spy.mockRestore(); observe.mockRestore(); x.ws.terminate(); y.ws.terminate() }
}, 60_000)

test('runner mất kết nối thì lệnh của nó trên máy bị huỷ; runner khởi động lại thay kết nối cũ thì chỉ huỷ phần của kết nối cũ', async () => {
  const sha = (t: string) => createHash('sha256').update(t).digest('hex')
  const scopeId = 'space:cz'
  await fakeSpace('cz')
  await h.db.insert(schema.runner).values({ scopeId, orgId: 'o1', spaceId: 'cz', tokenHash: sha('tok-cz'), state: 'running' })
  const connect = async () => {
    const ws = new WebSocket(h.rt.hubUrl)
    await new Promise((r) => ws.once('open', r))
    ws.send(JSON.stringify({ type: 'hello', scopeId, token: 'tok-cz' }))
    await sleep(300) // hub xác thực hello bất đồng bộ
    return ws
  }
  const call = (ws: WebSocket, callId: string, command: string) => ws.send(JSON.stringify({ type: 'computer.call', callId, botId: 'bot-cz', tool: 'shell', args: { command } }))
  const spy = stubMachine((_command, signal) => honourAbort(signal))
  let b: WebSocket | undefined
  const a = await connect()
  try {
    call(a, 'ka', 'treo a')
    await h.until(() => ofCmd('treo a') !== undefined)
    expect(ofCmd('treo a')!.signal!.aborted).toBe(false)
    // Runner chết: lệnh không chạy tới hết giờ.
    a.terminate()
    await h.until(() => ofCmd('treo a')!.signal!.aborted, 5000)

    // Runner khởi động lại: kết nối mới thay kết nối cũ; lệnh của kết nối cũ bị huỷ, lệnh của kết nối mới thì không.
    const old = await connect()
    call(old, 'kc', 'treo cu')
    await h.until(() => ofCmd('treo cu') !== undefined)
    b = await connect()
    call(b, 'kd', 'treo moi')
    await h.until(() => ofCmd('treo moi') !== undefined)
    await h.until(() => ofCmd('treo cu')!.signal!.aborted, 5000)
    await sleep(500)
    expect(ofCmd('treo moi')!.signal!.aborted).toBe(false)
    b.terminate()
    await h.until(() => ofCmd('treo moi')!.signal!.aborted, 5000)
  } finally { spy.mockRestore(); a.terminate(); b?.terminate() }
}, 60_000)
