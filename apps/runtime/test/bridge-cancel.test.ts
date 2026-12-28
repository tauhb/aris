// Huỷ lời gọi tool máy tính: signal đi tới mọi manager.call, CANCELLED thành chữ cho model, và thao tác chờ người trả máy không chạy khi đã huỷ.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, vi } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { TIMEOUT_CANCEL, USER_CANCEL } from '../bridge/index.js'
import type { Db } from '@aris/db'
import { handleBridgeCall, type BridgeCall } from '../src/computers/bridge-calls.ts'
import { HandError } from '../src/computers/hub.ts'
import { resetScreenHistory } from '../src/computers/screen-calls.ts'

type CallArgs = [string, string, unknown, number, { signal?: AbortSignal; runId?: string }]
const SNAP = { url: 'https://vd.vn', title: 'T', elements: [], truncated: false, text: '' }

function deps(over: { call?: (...a: CallArgs) => unknown; leases?: { waitFree: () => Promise<null> } } = {}) {
  const calls: CallArgs[] = []
  const manager = {
    forBot: async () => 'c1',
    call: vi.fn(async (...a: CallArgs) => { calls.push(a); return over.call ? over.call(...a) : (a[1] === 'browser.snapshot' ? SNAP : a[1] === 'fs.read' ? { content: 'x' } : a[1] === 'fs.resolve' ? { path: '/h/a' } : {}) }),
  }
  const d = { manager, projector: {}, db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) } as unknown as Db, master: Buffer.alloc(32), leases: over.leases } as unknown as Parameters<typeof handleBridgeCall>[0]
  return { d, calls, manager }
}
const msg = (tool: string, args: Record<string, unknown> = {}): BridgeCall => ({ type: 'computer.call', callId: 'k1', botId: 'b1', tool: tool as never, args })

test('signal đi tới mọi lời gọi manager của tool máy (shell, tệp, màn hình)', async () => {
  const ac = new AbortController()
  const { d, calls } = deps({ call: (_b, m) => (m === 'shell.exec' ? { exitCode: 0, stdout: '', stderr: '', truncated: false, durationMs: 1, timedOut: false } : m === 'fs.read' ? { content: 'a' } : m === 'fs.resolve' ? { path: '/h/a' } : m === 'browser.snapshot' ? SNAP : m === 'browser.navigate' ? { url: 'u', title: 't' } : {}) })
  resetScreenHistory()
  await handleBridgeCall(d, msg('shell', { command: 'true' }), ac.signal)
  await handleBridgeCall(d, msg('read_file', { path: 'a' }), ac.signal)
  await handleBridgeCall(d, msg('edit_file', { path: 'a', old_string: 'a', new_string: 'b' }), ac.signal)
  await handleBridgeCall(d, msg('browser_navigate', { url: 'https://vd.vn' }), ac.signal)
  expect(calls.length).toBeGreaterThanOrEqual(6)
  for (const c of calls) expect(c[4].signal).toBe(ac.signal)
})

test('manager báo CANCELLED thì kết quả là [CANCELLED] cho model', async () => {
  const ac = new AbortController()
  const { d } = deps({ call: () => { throw new HandError('CANCELLED', 'lệnh shell.exec đã bị huỷ giữa chừng') } })
  const r = await handleBridgeCall(d, msg('shell', { command: 'sleep 9' }), ac.signal)
  expect(r).toMatchObject({ ok: false })
  expect(r.text).toMatch(/^\[CANCELLED\] /)
})

test('fill_secret: bị huỷ trong lúc người đang cầm máy thì khi trả máy không điền gì, không đọc bí mật', async () => {
  const ac = new AbortController()
  const leases = { waitFree: vi.fn(async () => { ac.abort(); return null }) }
  const { d, manager } = deps({ leases })
  const r = await handleBridgeCall(d, msg('fill_secret', { name: 'mat-khau', ref: 'e1' }), ac.signal)
  expect(leases.waitFree).toHaveBeenCalled()
  expect(r.text).toMatch(/^\[CANCELLED\] /)
  // Không đụng tới db (đọc bí mật) lẫn máy.
  expect(manager.call).not.toHaveBeenCalled()
})

test('tool màn hình: bị huỷ trong lúc người đang cầm máy thì không gửi thao tác xuống máy', async () => {
  const ac = new AbortController()
  const leases = { waitFree: vi.fn(async () => { ac.abort(); return null }) }
  const { d, manager } = deps({ leases })
  resetScreenHistory()
  const r = await handleBridgeCall(d, msg('computer_act', { actions: [{ type: 'click', x: 1, y: 1 }] }), ac.signal)
  expect(r.text).toMatch(/^\[CANCELLED\] /)
  expect(manager.call).not.toHaveBeenCalled()
})

test('không có signal thì mọi thứ chạy như cũ', async () => {
  const { d } = deps({ call: () => ({ exitCode: 0, stdout: 'ok', stderr: '', truncated: false, durationMs: 1, timedOut: false }) })
  const r = await handleBridgeCall(d, msg('shell', { command: 'true' }))
  expect(r.ok).toBe(true)
})

/** Hàm chép nguyên nhân của dsh (dsh-agent-loop abortedCancelCause): chỉ lấy trường kind (và reason của hook). */
const copyCause = (cause: { kind: string; reason?: string }) => (cause.kind === 'hook' ? { kind: 'hook', reason: cause.reason } : { kind: cause.kind })

/** Abort fetch khi server chưa trả header: Node gán `stack` lên reason, nên reason đóng băng làm fetch reject TypeError thay vì reason. */
async function abortFetchBeforeHeaders(reason: object) {
  const server = createServer(() => { /* không bao giờ trả lời */ })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const ac = new AbortController()
  try {
    const p = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { signal: ac.signal })
    await new Promise((r) => setTimeout(r, 100))
    ac.abort(reason)
    return await p.then(() => undefined, (e: unknown) => e)
  } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)) }
}

test('reason huỷ của Dừng và quá giờ: abort fetch trước khi có header reject đúng reason, không phải TypeError; dsh vẫn đọc ra nguyên nhân', async () => {
  // Đối chứng: reason đóng băng làm fetch ném TypeError (lỗi mà bridge từng gặp).
  expect(await abortFetchBeforeHeaders(Object.freeze({ kind: 'user' }))).toBeInstanceOf(TypeError)
  for (const cause of [USER_CANCEL, TIMEOUT_CANCEL] as Array<{ kind: string; reason?: string }>) {
    // Hai lần liền với cùng một đối tượng: bridge dùng chung hằng này cho mọi lần huỷ.
    for (let i = 0; i < 2; i++) expect(await abortFetchBeforeHeaders(cause)).toBe(cause)
  }
  expect(Object.isFrozen(USER_CANCEL) || Object.isFrozen(TIMEOUT_CANCEL)).toBe(false)
  expect(copyCause(USER_CANCEL)).toEqual({ kind: 'user' })
  expect(copyCause(TIMEOUT_CANCEL)).toEqual({ kind: 'hook', reason: 'subagent quá giờ' })
})
