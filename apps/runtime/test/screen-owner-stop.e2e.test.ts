// Dừng khi cha đã hết lượt mà con còn giữ màn hình: bridge đặt bot.stopped nên lượt đánh thức sau đó là quietTurn và turn/end bị nuốt,
// sweep không thấy vì run đã completed. Chỉ cancel(stop) (hoặc con kết thúc) mới nhả được màn hình. Runtime, bridge và dsh thật.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { RecordedRequest } from '@aris/testkit'
import { HandError } from '../src/computers/hub.ts'
import { groupSession, privateSession } from '../src/session-key.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const shellOf = (command: string) => ({ toolCall: { name: 'shell', args: { command } } })
const honourAbort = (signal?: AbortSignal) => new Promise<never>((_, reject) => {
  if (signal?.aborted) return reject(new HandError('CANCELLED', 'đã huỷ'))
  signal?.addEventListener('abort', () => reject(new HandError('CANCELLED', 'đã huỷ')), { once: true })
})

beforeAll(async () => { h = await startSubagentHarness(); await h.setMode('never') })
afterAll(async () => { vi.restoreAllMocks(); await h?.close() })

test('cha đã xong lượt, con đang dùng màn hình, bấm Dừng: màn hình được nhả, phiên nhóm của bot vào được', async () => {
  const S = privateSession('b1')
  let gate!: () => void
  const parentDone = new Promise<void>((r) => { gate = r })
  const entered: Array<[string, string]> = []
  const captures: Array<AbortSignal | undefined> = []
  // Dây thật: khi con xong, runtime báo supervisor.childEnded cho phiên của cha (lưới cho lời gọi màn hình của con đến muộn sau Dừng).
  const childEnded = vi.spyOn(h.rt.supervisor, 'childEnded')
  const enterOnce = h.rt.screens.enter.bind(h.rt.screens)
  h.rt.screens.enter = (botId, session, signal) => { entered.push([botId, session]); return enterOnce(botId, session, signal) }
  vi.spyOn(h.rt.computers, 'forBot').mockResolvedValue('c1' as never)
  // Máy giả: lệnh của cha chờ tới khi test cho chạy; lần chụp màn hình đầu của con xong ngay, lần hai treo tới khi bị huỷ.
  vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params, _t, opts) => {
    if (method === 'screen.capture') { captures.push(opts?.signal); return captures.length === 1 ? ({ same: true, jpeg: '' } as never) : (honourAbort(opts?.signal) as never) }
    if (method !== 'shell.exec') return {} as never
    if ((params as { command: string }).command === 'cho cha xong') { await parentDone; return { exitCode: 0, stdout: 'ok', stderr: '', truncated: false, durationMs: 1, timedOut: false } as never }
    return honourAbort(opts?.signal) as never
  })
  const kid = 'việc con màn hình'
  const kidStep = (r: RecordedRequest) => r.lastRole === 'tool' && r.lastUserText.startsWith(kid)
  h.mock.script({ when: h.childAsked(kid), reply: shellOf('cho cha xong') })
  h.mock.script({ when: h.once(kidStep), reply: { toolCall: { name: 'computer_observe', args: { lan: 2 } } } })
  h.mock.script({ when: h.once(kidStep), reply: { toolCall: { name: 'computer_observe', args: {} } } })
  h.giao('giao con dùng màn hình', kid)
  await h.prompt('r1', 'giao con dùng màn hình')
  await h.until(async () => (await h.runOf('r1'))?.status === 'completed', 30_000)
  gate()
  // Con vào màn hình bằng phiên của cha và đang treo ở lần chụp thứ hai.
  await h.until(() => captures.length === 2, 30_000)
  expect(entered).toContainEqual(['b1', S])
  await h.rt.supervisor.cancel(S, { stop: true })
  await h.until(() => captures[1]!.aborted)
  const other = groupSession('b1', 'tx')
  const ac = new AbortController()
  const outcome = await Promise.race([
    enterOnce('b1', other, ac.signal).then(() => 'vào được' as const),
    sleep(3_000).then(() => 'bị chặn' as const),
  ])
  ac.abort()
  expect(outcome).toBe('vào được')
  h.rt.screens.leave(other)
  await h.until(() => childEnded.mock.calls.length > 0, 30_000)
  expect(childEnded).toHaveBeenCalledWith(S)
}, 180_000)
