// Khoá phiên đi xuyên bridge-calls tới máy, thẻ Cần bạn, tệp đính kèm và fill_secret: thiếu một chỗ là thẻ rơi nhầm thread hoặc nhầm sổ mà không có lỗi nào.
import { describe, expect, test, vi } from 'vitest'
import { handleBridgeCall, type BridgeCall } from '../src/computers/bridge-calls.ts'
import { Needs } from '../src/computers/need.ts'
import { EphemeralSecrets } from '../src/secrets/request.ts'
import { groupSession } from '../src/session-key.ts'

const G = groupSession('b1', 'th-nhom')
const meta = { id: 'f1', name: 'a.txt', mime: 'text/plain', size: 1 }
/** db giả: transaction trả meta (putFile, lưu ảnh); select trả bot thuộc s1. */
const db = { transaction: async () => meta, select: () => ({ from: () => ({ where: async () => [{ spaceId: 's1' }] }) }) }

function fakes() {
  const calls: Array<{ method: string; opts: Record<string, any> }> = []
  const manager = {
    forBot: async () => 'c1',
    call: vi.fn(async (_b: string, method: string, _p: unknown, _t: number, opts: Record<string, any> = {}) => {
      calls.push({ method, opts })
      switch (method) {
        case 'shell.exec': return { exitCode: 0, stdout: '', stderr: '', truncated: false, durationMs: 1, timedOut: false }
        case 'fs.resolve': return { path: '/p/a.txt' }
        case 'screen.capture': return { jpeg: '', same: false }
        case 'browser.snapshot': return { url: 'https://vd.vn', title: 't', elements: [] }
        case 'fs.read': return { content: Buffer.from('x').toString('base64'), size: 1 }
        default: return {}
      }
    }),
  }
  const projector = { attachFile: vi.fn(async () => {}) }
  const needs = { request: vi.fn(async () => ({ kind: 'timeout' as const })) }
  const ephemeral = new EphemeralSecrets()
  const d = { manager, projector, db, master: Buffer.alloc(32), needs, ephemeral } as never
  return { calls, manager, projector, needs, ephemeral, d }
}
const run = (d: never, tool: string, args: Record<string, unknown>, session?: string) =>
  handleBridgeCall(d, { type: 'computer.call', callId: 'c1', botId: 'b1', ...(session ? { session } : {}), runId: 'r1', tool, args } as BridgeCall)

describe('bridge-calls mang khoá phiên', () => {
  test('lệnh tới máy (kể cả fs.resolve và fs.read nội bộ của write_file) đều mang session, để thẻ duyệt máy ngoài đúng phiên', async () => {
    const f = fakes()
    await run(f.d, 'shell', { command: 'ls' }, G)
    await run(f.d, 'write_file', { path: 'a.txt', content: 'x' }, G)
    expect(f.calls.map((c) => c.method)).toEqual(expect.arrayContaining(['shell.exec', 'fs.resolve', 'fs.read']))
    expect(f.calls.every((c) => c.opts.session === G)).toBe(true)
  })

  test('request_takeover: thẻ Cần bạn nhận khoá phiên; chụp màn hình cũng mang session', async () => {
    const f = fakes()
    await run(f.d, 'request_takeover', { reason: 'OTP' }, G)
    expect(f.needs.request).toHaveBeenCalledTimes(1)
    expect((f.needs.request.mock.calls[0] as unknown[]).slice(0, 2)).toEqual(['b1', 'r1'])
    expect((f.needs.request.mock.calls[0] as unknown[])[4]).toBe(G)
    expect(f.calls.find((c) => c.method === 'screen.capture')?.opts.session).toBe(G)
  })

  test('attach_file: tin tệp đăng theo khoá phiên; thiếu session thì theo bot', async () => {
    const f = fakes()
    await run(f.d, 'attach_file', { path: 'a.txt' }, G)
    expect((f.projector.attachFile.mock.calls[0] as unknown[])[0]).toBe(G)
    await run(f.d, 'attach_file', { path: 'a.txt' })
    expect((f.projector.attachFile.mock.calls[1] as unknown[])[0]).toBe('b1')
  })

  test('tool màn hình (browser_snapshot): lệnh tới máy mang session', async () => {
    const f = fakes()
    const r = await run(f.d, 'browser_snapshot', {}, G)
    expect(r.ok).toBe(true)
    expect(f.calls.find((c) => c.method === 'browser.snapshot')?.opts.session).toBe(G)
  })
})

test('fill_secret: lệnh điền vào trang mang session (browser.act có thể kéo thẻ duyệt site trên máy ngoài)', async () => {
  const f = fakes()
  const secret = { id: 'tmp:1', name: 'tam', kind: 'text' as const, value: 'v', origins: [], botId: 'b1', headerName: null, envName: null, fields: null }
  ;(f.ephemeral as EphemeralSecrets).put('r1', 'b1', 's1', secret)
  const r = await run(f.d, 'fill_secret', { name: 'tam', ref: 'e1' }, G)
  expect(r.ok).toBe(true)
  expect(f.calls.filter((c) => c.method === 'browser.act').map((c) => c.opts.session)).toEqual([G])
})

describe('Needs', () => {
  const needs = () => {
    const projector = { postCard: vi.fn(async () => 'm1'), updateCard: vi.fn(async () => {}) }
    return { projector, needs: new Needs({ projector, leases: { onRelease: () => () => {} } as never, timeoutMs: 300 }) }
  }

  test('thẻ Cần bạn đăng theo khoá phiên; thiếu session thì theo phiên riêng của bot', async () => {
    const { projector, needs: n } = needs()
    await n.request('b1', undefined, 'OTP', null, G)
    await n.request('b1', undefined, 'OTP', null)
    expect(projector.postCard.mock.calls.map((c) => (c as unknown[])[0])).toEqual([G, 'b1'])
  })

  test('thẻ chờ tính theo bot thật dù gọi từ phiên nhóm (máy và lease thuộc bot)', async () => {
    const { needs: n } = needs()
    const p = n.request('b1', undefined, 'OTP', null, G)
    await vi.waitFor(() => expect(n.hasWaitingOf('b1')).toBe(true), { interval: 5 })
    await p
    expect(n.hasWaitingOf('b1')).toBe(false)
  })
})
