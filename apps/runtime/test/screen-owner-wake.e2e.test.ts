// Lượt do runner tự mở (cha được con đánh thức) không có mục lượt trong Supervisor. Con cuối xong giữa lượt đó không được nhả màn hình của cha:
// childEnded chỉ là lưới cho cửa sổ race của Dừng. Runtime, bridge và dsh thật; máy là giả.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { RecordedRequest } from '@aris/testkit'
import { HandError } from '../src/computers/hub.ts'
import { groupSession, privateSession } from '../src/session-key.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r }); return { p, open } }
const waitOrAbort = (p: Promise<void>, signal?: AbortSignal) => Promise.race([p, new Promise<never>((_, rej) => signal?.addEventListener('abort', () => rej(new HandError('CANCELLED', 'đã huỷ')), { once: true }))])

beforeAll(async () => { h = await startSubagentHarness(); await h.setMode('never') })
afterAll(async () => { vi.restoreAllMocks(); await h?.close() })

test('cha được con đánh thức (lượt do runner mở, không có mục lượt), đang giữ màn hình thì con cuối xong không nhả màn hình giữa lượt', async () => {
  const S = privateSession('b1')
  const capture = gate(), slowKid = gate()
  let captures = 0
  const childEnded = vi.spyOn(h.rt.supervisor, 'childEnded')
  const enterOnce = h.rt.screens.enter.bind(h.rt.screens)
  vi.spyOn(h.rt.computers, 'forBot').mockResolvedValue('c1' as never)
  vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params, _t, opts) => {
    if (method === 'screen.capture') { captures++; await waitOrAbort(capture.p, opts?.signal); return { same: true, jpeg: '' } as never }
    if (method === 'shell.exec' && (params as { command: string }).command === 'cho con chậm') { await waitOrAbort(slowKid.p, opts?.signal); return { exitCode: 0, stdout: 'ok', stderr: '', truncated: false, durationMs: 1, timedOut: false } as never }
    return {} as never
  })
  // Con nhanh trả lời chậm 1,5 giây để cha kịp hết lượt trước; con chậm chờ tới khi test cho chạy.
  h.mock.script({ when: h.childAsked('việc nhanh W'), reply: { text: 'Nhanh xong' }, delayMs: 1500 })
  h.mock.script({ when: h.once(h.childAsked('việc chậm W')), reply: { toolCall: { name: 'shell', args: { command: 'cho con chậm' } } } })
  h.mock.script({ when: h.said('giao hai con'), reply: { toolCalls: [
    { name: 'subagent', args: { description: 'Nhãn nhanh W', prompt: 'việc nhanh W' } },
    { name: 'subagent', args: { description: 'Nhãn chậm W', prompt: 'việc chậm W' } },
  ] } })
  // Lượt đánh thức W: cha dùng màn hình.
  h.mock.script({ when: h.once((r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes('Nhanh xong')), reply: { toolCall: { name: 'computer_observe', args: {} } } })

  await h.prompt('w1', 'giao hai con')
  await h.until(async () => (await h.runOf('w1'))?.status === 'completed', 30_000)
  // W đang chạy: lời gọi chụp màn hình treo, cha giữ màn hình mà không có mục lượt nào.
  await h.until(() => captures === 1, 30_000)
  const before = childEnded.mock.calls.length
  slowKid.open()
  await h.until(() => childEnded.mock.calls.length > before, 30_000)
  expect(childEnded).toHaveBeenLastCalledWith(S)
  // Con cuối đã xong giữa lượt W: phiên nhóm của cùng bot vẫn phải chờ.
  const other = groupSession('b1', 'tx')
  const ac = new AbortController()
  const during = await Promise.race([
    enterOnce('b1', other, ac.signal).then(() => 'vào được' as const),
    sleep(1_500).then(() => 'bị chặn' as const),
  ])
  ac.abort()
  expect(during).toBe('bị chặn')
  // W xong thì turn/end nhả màn hình như thường.
  capture.open()
  await h.quiet()
  const ac2 = new AbortController()
  const after = await Promise.race([
    enterOnce('b1', other, ac2.signal).then(() => 'vào được' as const),
    sleep(3_000).then(() => 'bị chặn' as const),
  ])
  ac2.abort()
  expect(after).toBe('vào được')
  h.rt.screens.leave(other)
}, 180_000)
