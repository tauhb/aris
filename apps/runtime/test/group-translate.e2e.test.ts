// Điểm dịch ở biên (index.ts) và sổ thẻ theo phiên, thử bằng runner giả nói thẳng với hub: không cần model, khoá phiên do test tự đặt.
import { createHash } from 'node:crypto'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { HUMAN_TEXT } from '../src/human.ts'
import { groupSession, privateSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
let ws: WebSocket
const got: Array<Record<string, any>> = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const sha = (t: string) => createHash('sha256').update(t).digest('hex')
const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m))

beforeAll(async () => {
  h = await startGroupHarness()
  // Runner giả giữ scope của space: chưa có prompt nào nên runner thật chưa chạy.
  await h.db.insert(schema.runner).values({ scopeId: 'space:s1', orgId: 'o1', spaceId: 's1', tokenHash: sha('tok'), state: 'running' })
  ws = new WebSocket(h.rt.hubUrl)
  await new Promise((r) => ws.once('open', r))
  ws.on('message', (raw) => got.push(JSON.parse(String(raw))))
  send({ type: 'hello', scopeId: 'space:s1', token: 'tok' })
  await sleep(300) // hub xác thực hello bất đồng bộ
})
afterAll(async () => { ws?.terminate(); await h?.close() })

let seq = 0
/** Gửi computer.call như bridge và chờ computer.result của đúng callId. */
const call = async (tool: string, args: Record<string, unknown>, botId?: string, extra: Record<string, unknown> = {}) => {
  const callId = `k${++seq}`
  send({ type: 'computer.call', callId, ...(botId === undefined ? {} : { botId }), tool, args, ...extra })
  await vi.waitFor(() => expect(got.some((m) => m.type === 'computer.result' && m.callId === callId)).toBe(true), { timeout: 30_000, interval: 30 })
  return got.find((m) => m.type === 'computer.result' && m.callId === callId)!
}
/** Gửi computer.call mà chưa chờ kết quả (thẻ chờ người): trả hàm chờ. */
const callLater = (tool: string, args: Record<string, unknown>, botId: string) => {
  const callId = `k${++seq}`
  send({ type: 'computer.call', callId, botId, tool, args })
  return Object.assign(async () => {
    await vi.waitFor(() => expect(got.some((m) => m.type === 'computer.result' && m.callId === callId)).toBe(true), { timeout: 30_000, interval: 30 })
    return got.find((m) => m.type === 'computer.result' && m.callId === callId)!
  }, { callId })
}
/** Lời gọi (callLater) đã có kết quả chưa: thẻ đang chờ thì chưa. */
const answered = (w: { callId: string }) => got.some((m) => m.type === 'computer.result' && m.callId === w.callId)
const cardsIn = async (thread: string, kind: string, state: string, mark: string) => (await h.msgs(thread)).flatMap((m) => m.blocks.filter((b: any) => b.type === 'card' && b.card.kind === kind && b.card.state === state && JSON.stringify(b.card).includes(mark)))
const textsIn = async (thread: string) => (await h.msgs(thread)).flatMap((m) => m.blocks.flatMap((b: any) => (b.type === 'text' ? [b.text as string] : [])))

test('computer.call của phiên nhóm được dịch: bot thật cho DB, khoá phiên cho thread (không có lượt vẫn đúng thread)', async () => {
  const g = groupSession('b1', h.threadId)
  expect(await call('human.message', { text: 'TIN-NHOM' }, g)).toMatchObject({ ok: true })
  expect(await call('human.message', { text: 'TIN-RIENG' }, 'b1')).toMatchObject({ ok: true })
  expect(await textsIn(h.threadId)).toContain('TIN-NHOM')
  expect(await textsIn(h.threadId)).not.toContain('TIN-RIENG')
  expect(await textsIn('th-b1')).toContain('TIN-RIENG')
  expect(await textsIn('th-b1')).not.toContain('TIN-NHOM')
})

test('khoá phiên sai không làm sập runtime: lời gọi nhận lỗi, tin khác bị bỏ và ghi log', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  try {
    // Quá nhiều dấu phân tách, và các khoá có phần rỗng (b1~ : isGroupSession đúng nhưng không có thread; ~t : không có bot).
    const bad = ['b1~x~y', 'a~b~c~d', 'b1~', '~t', '~', '']
    for (const botId of bad) {
      const r = await call('human.message', { text: 'XAU' }, botId)
      expect(r.ok, `botId ${JSON.stringify(botId)}`).toBe(false)
      expect(r.text).toMatch(/^\[BAD_PARAMS\] khoá phiên sai/)
    }
    // Thiếu hẳn botId: cũng là lỗi của lời gọi đó.
    expect(await call('human.message', { text: 'XAU' })).toMatchObject({ ok: false })
    // Tin không phải lời gọi mà mang khoá sai, và tin không phải JSON.
    for (const botId of bad) {
      send({ type: 'event.durable', botId, runId: 'r-xau', eventType: 'turn/end' })
      send({ type: 'bot.text', botId, text: 'XAU' })
    }
    ws.send('không phải json')
    await sleep(300)
    expect(log.mock.calls.flat().join('\n')).toContain('khoá phiên sai')
    expect(unhandled).not.toHaveBeenCalled()
    // supervisor.observe cũng không ném với khoá sai.
    for (const botId of bad) expect(() => h.rt.supervisor.observe({ type: 'error', botId, runId: 'r-xau' })).not.toThrow()
    // Runtime vẫn sống và vẫn nhận lời gọi đúng.
    expect(await call('human.message', { text: 'VẪN-SỐNG' }, 'b1')).toMatchObject({ ok: true })
    expect(await textsIn('th-b1')).toContain('VẪN-SỐNG')
    expect([...await textsIn('th-b1'), ...await textsIn(h.threadId)]).not.toContain('XAU')
  } finally { log.mockRestore(); process.off('unhandledRejection', unhandled) }
})

test('message_user của phiên nhóm xếp sau đoạn chữ đang chờ ghi của chính phiên đó, không chen lên trước', async () => {
  const g = groupSession('b1', h.threadId)
  // Có lượt thật: thread lấy từ lượt nên SAU vẫn vào thread nhóm dù đi nhầm hàng đợi; chỉ còn thứ tự để kiểm.
  await h.db.insert(schema.run).values({ id: 'r-thu-tu', orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1' })
  const real = (h.rt.projector as any).process.bind(h.rt.projector)
  // Đoạn chữ TRUOC chậm ghi: nếu message_user đi vào hàng đợi khác (bot thật) thì SAU sẽ ghi xong trước.
  const slow = vi.spyOn(h.rt.projector as any, 'process').mockImplementation(async (msg: any) => {
    if (msg.type === 'bot.text' && msg.text === 'TRUOC') await sleep(500)
    return real(msg)
  })
  try {
    send({ type: 'bot.text', botId: g, runId: 'r-thu-tu', text: 'TRUOC' })
    expect(await call('human.message', { text: 'SAU' }, g, { runId: 'r-thu-tu' })).toMatchObject({ ok: true })
    const texts = await textsIn(h.threadId)
    expect(texts).toContain('TRUOC')
    expect(texts.indexOf('TRUOC')).toBeLessThan(texts.indexOf('SAU'))
  } finally { slow.mockRestore() }
})

test('thẻ duyệt: Dừng phiên nhóm chỉ huỷ thẻ của phiên nhóm, thẻ phiên riêng cùng bot vẫn chờ', async () => {
  const g = groupSession('b2', h.threadId)
  const args = (path: string) => ({ toolCallId: path, tool: 'write_file', args: { path, content: 'x' } })
  const wait = callLater('approval.check', args('duyet-rieng.txt'), 'b2')
  const waitG = callLater('approval.check', args('duyet-nhom.txt'), g)
  await h.until(async () => (await cardsIn('th-b2', 'tool-approval', 'waiting', 'duyet-rieng.txt')).length === 1 && (await cardsIn(h.threadId, 'tool-approval', 'waiting', 'duyet-nhom.txt')).length === 1)
  await h.rt.supervisor.cancel(g, { stop: true })
  expect(JSON.parse((await waitG()).text)).toMatchObject({ verdict: 'deny' })
  expect(await cardsIn(h.threadId, 'tool-approval', 'cancelled', 'duyet-nhom.txt')).toHaveLength(1)
  expect(await cardsIn('th-b2', 'tool-approval', 'waiting', 'duyet-rieng.txt')).toHaveLength(1)
  await h.rt.supervisor.cancel(privateSession('b2'), { stop: true })
  expect(JSON.parse((await wait()).text)).toMatchObject({ verdict: 'deny' })
  expect(await cardsIn('th-b2', 'tool-approval', 'cancelled', 'duyet-rieng.txt')).toHaveLength(1)
})

test('thẻ hỏi: Dừng phiên nhóm chỉ huỷ thẻ hỏi của phiên nhóm', async () => {
  const g = groupSession('b1', h.threadId)
  const wait = callLater('human.ask', { question: 'HOI-RIENG?', options: ['a'] }, 'b1')
  const waitG = callLater('human.ask', { question: 'HOI-NHOM?', options: ['a'] }, g)
  await h.until(async () => (await cardsIn('th-b1', 'ask', 'waiting', 'HOI-RIENG')).length === 1 && (await cardsIn(h.threadId, 'ask', 'waiting', 'HOI-NHOM')).length === 1)
  await h.rt.supervisor.cancel(g, { stop: true })
  expect((await waitG()).text).toBe(HUMAN_TEXT.stopped)
  expect(await cardsIn(h.threadId, 'ask', 'cancelled', 'HOI-NHOM')).toHaveLength(1)
  expect(await cardsIn('th-b1', 'ask', 'waiting', 'HOI-RIENG')).toHaveLength(1)
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  expect((await wait()).text).toBe(HUMAN_TEXT.stopped)
})

test('thẻ xin bí mật: Dừng phiên nhóm chỉ huỷ thẻ của phiên nhóm', async () => {
  const g = groupSession('b1', h.threadId)
  const req = (name: string) => ({ name, kind: 'text', reason: 'thử' })
  const wait = callLater('secrets.request', req('khoa/rieng'), 'b1')
  const waitG = callLater('secrets.request', req('khoa/nhom'), g)
  await h.until(async () => (await cardsIn('th-b1', 'secret-request', 'waiting', 'khoa/rieng')).length === 1 && (await cardsIn(h.threadId, 'secret-request', 'waiting', 'khoa/nhom')).length === 1)
  await h.rt.supervisor.cancel(g, { stop: true })
  expect((await waitG()).ok).toBe(true)
  expect(await cardsIn(h.threadId, 'secret-request', 'cancelled', 'khoa/nhom')).toHaveLength(1)
  expect(await cardsIn('th-b1', 'secret-request', 'waiting', 'khoa/rieng')).toHaveLength(1)
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  await wait()
  expect(await cardsIn('th-b1', 'secret-request', 'cancelled', 'khoa/rieng')).toHaveLength(1)
})

// Khoá phiên riêng trùng id bot, nên chiều "Dừng phiên riêng" là chiều một bộ lọc theo bot (`w.botId === khoá`) làm sai: nó huỷ luôn thẻ của phiên nhóm.
// Dừng phiên riêng khi cả hai thẻ cùng chờ, đợi một nhịp (thẻ nhóm bị huỷ nhầm sẽ có kết quả ngay), rồi mới đóng thẻ nhóm.
test('thẻ duyệt: Dừng phiên riêng không huỷ thẻ của phiên nhóm cùng bot', async () => {
  const g = groupSession('b2', h.threadId)
  const args = (path: string) => ({ toolCallId: path, tool: 'write_file', args: { path, content: 'x' } })
  const wait = callLater('approval.check', args('duyet-rieng-2.txt'), 'b2')
  const waitG = callLater('approval.check', args('duyet-nhom-2.txt'), g)
  await h.until(async () => (await cardsIn('th-b2', 'tool-approval', 'waiting', 'duyet-rieng-2.txt')).length === 1 && (await cardsIn(h.threadId, 'tool-approval', 'waiting', 'duyet-nhom-2.txt')).length === 1)
  await h.rt.supervisor.cancel(privateSession('b2'), { stop: true })
  expect(JSON.parse((await wait()).text)).toMatchObject({ verdict: 'deny' })
  await sleep(300)
  expect(answered(waitG)).toBe(false)
  expect(await cardsIn(h.threadId, 'tool-approval', 'waiting', 'duyet-nhom-2.txt')).toHaveLength(1)
  expect(await cardsIn('th-b2', 'tool-approval', 'cancelled', 'duyet-rieng-2.txt')).toHaveLength(1)
  await h.rt.supervisor.cancel(g, { stop: true })
  expect(JSON.parse((await waitG()).text)).toMatchObject({ verdict: 'deny' })
})

test('thẻ hỏi: Dừng phiên riêng không huỷ thẻ hỏi của phiên nhóm cùng bot', async () => {
  const g = groupSession('b1', h.threadId)
  const wait = callLater('human.ask', { question: 'HOI-RIENG-2?', options: ['a'] }, 'b1')
  const waitG = callLater('human.ask', { question: 'HOI-NHOM-2?', options: ['a'] }, g)
  await h.until(async () => (await cardsIn('th-b1', 'ask', 'waiting', 'HOI-RIENG-2')).length === 1 && (await cardsIn(h.threadId, 'ask', 'waiting', 'HOI-NHOM-2')).length === 1)
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  expect((await wait()).text).toBe(HUMAN_TEXT.stopped)
  await sleep(300)
  expect(answered(waitG)).toBe(false)
  expect(await cardsIn(h.threadId, 'ask', 'waiting', 'HOI-NHOM-2')).toHaveLength(1)
  expect(await cardsIn('th-b1', 'ask', 'cancelled', 'HOI-RIENG-2')).toHaveLength(1)
  await h.rt.supervisor.cancel(g, { stop: true })
  expect((await waitG()).text).toBe(HUMAN_TEXT.stopped)
})

test('thẻ xin bí mật: Dừng phiên riêng không huỷ thẻ của phiên nhóm cùng bot', async () => {
  const g = groupSession('b1', h.threadId)
  const req = (name: string) => ({ name, kind: 'text', reason: 'thử' })
  const wait = callLater('secrets.request', req('khoa/rieng-2'), 'b1')
  const waitG = callLater('secrets.request', req('khoa/nhom-2'), g)
  await h.until(async () => (await cardsIn('th-b1', 'secret-request', 'waiting', 'khoa/rieng-2')).length === 1 && (await cardsIn(h.threadId, 'secret-request', 'waiting', 'khoa/nhom-2')).length === 1)
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  expect((await wait()).ok).toBe(true)
  await sleep(300)
  expect(answered(waitG)).toBe(false)
  expect(await cardsIn(h.threadId, 'secret-request', 'waiting', 'khoa/nhom-2')).toHaveLength(1)
  expect(await cardsIn('th-b1', 'secret-request', 'cancelled', 'khoa/rieng-2')).toHaveLength(1)
  await h.rt.supervisor.cancel(g, { stop: true })
  await waitG()
  expect(await cardsIn(h.threadId, 'secret-request', 'cancelled', 'khoa/nhom-2')).toHaveLength(1)
})

test('đổi cài đặt bot từ phiên nhóm: thẻ bot-change đăng theo khoá phiên của lời gọi', async () => {
  const g = groupSession('b1', h.threadId)
  await h.db.insert(schema.run).values({ id: 'r-caidat', orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1' })
  const post = vi.spyOn(h.rt.projector, 'postCard')
  try {
    const verdict = h.rt.gate.check({ botId: 'b1', session: g, runId: 'r-caidat', toolCallId: 'tc-caidat', tool: 'update_bot_settings', args: { instructions: 'CHI-DAN-NHOM-MOI' } })
    await h.until(() => post.mock.calls.some((c) => (c[2] as any).kind === 'tool-approval'))
    const approval = post.mock.calls.find((c) => (c[2] as any).kind === 'tool-approval')!
    expect(approval[0]).toBe(g)
    await h.rt.gate.answer({ cardId: (approval[2] as any).id, userId: 'u1', decision: 'once' })
    expect(await verdict).toEqual({ verdict: 'allow' })
    const r = await h.rt.botSettings.handleCall('space:s1', { type: 'computer.call', callId: 'cd', botId: 'b1', session: g, runId: 'r-caidat', tool: 'bot.updateSettings', args: { toolCallId: 'tc-caidat' } })
    expect(r.ok).toBe(true)
    expect(post.mock.calls.find((c) => (c[2] as any).kind === 'bot-change')?.[0]).toBe(g)
  } finally { post.mockRestore() }
})
