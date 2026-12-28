// Màn hình của bot (một Chromium): một phiên giữ tới hết lượt, phiên khác của cùng bot chờ rồi báo bận.
import { expect, test, vi } from 'vitest'
import type { Db } from '@aris/db'
import { handleBridgeCall, type BridgeCall } from '../src/computers/bridge-calls.ts'
import { HandError } from '../src/computers/hub.ts'
import { ScreenOwners, type Screens } from '../src/computers/screen-owner.ts'
import { handleScreenCall, resetScreenHistory, type ScreenDeps } from '../src/computers/screen-calls.ts'
import { groupSession, personSession, privateSession } from '../src/session-key.ts'

const A = privateSession('b1'), B = groupSession('b1', 't1')

test('cùng phiên vào lại ngay, kể cả gọi đồng thời', async () => {
  const s = new ScreenOwners()
  await Promise.all([s.enter('b1', A), s.enter('b1', A)])
  await s.enter('b1', A)
  s.leave(A)
})

test('phiên khác chờ, phiên giữ nhả thì vào', async () => {
  const s = new ScreenOwners()
  await s.enter('b1', A)
  let inB = false
  const p = s.enter('b1', B).then(() => { inB = true })
  await new Promise((r) => setTimeout(r, 20))
  expect(inB).toBe(false)
  s.leave(A)
  await p
  expect(inB).toBe(true)
})

test('chờ quá hạn thì BUSY, báo màn hình đang dùng ở nơi khác', async () => {
  const s = new ScreenOwners({ waitMs: 20 })
  await s.enter('b1', A)
  await expect(s.enter('b1', B)).rejects.toMatchObject({ code: 'BUSY' })
  await expect(s.enter('b1', B)).rejects.toBeInstanceOf(HandError)
})

test('bot khác không bị chặn; nhả phiên không giữ gì thì không sao', async () => {
  const s = new ScreenOwners({ waitMs: 20 })
  await s.enter('b1', A)
  await s.enter('b2', privateSession('b2'))
  s.leave(B)
})

test('BUSY nói về màn hình, không phải tệp; hết hạn xong phiên giữ vẫn là phiên cũ', async () => {
  const s = new ScreenOwners({ waitMs: 20 })
  await s.enter('b1', A)
  await expect(s.enter('b1', B)).rejects.toThrow(/Màn hình/)
  // Phiên chờ quá hạn không lấy mất chỗ: phiên giữ vẫn vào lại ngay, nhả rồi phiên kia vào được.
  await s.enter('b1', A)
  s.leave(A)
  await s.enter('b1', B)
})

test('huỷ khi đang chờ: CANCELLED nói về màn hình, không giữ chỗ trong hàng chờ', async () => {
  const s = new ScreenOwners({ waitMs: 5_000 })
  await s.enter('b1', A)
  const ac = new AbortController()
  const p = s.enter('b1', B, ac.signal)
  ac.abort()
  await expect(p).rejects.toMatchObject({ code: 'CANCELLED', message: expect.stringMatching(/màn hình/i) })
  // Hàng chờ sạch: nhả A thì phiên B (lời gọi mới) vào ngay, không kẹt sau lời gọi đã huỷ.
  s.leave(A)
  await s.enter('b1', B)
  await expect(s.enter('b1', A, AbortSignal.abort())).rejects.toMatchObject({ code: 'CANCELLED' })
})

test('hai lời gọi cùng phiên đang chờ: lời gọi dẫn đầu bị huỷ thì lời gọi kia (không bị huỷ) vẫn vào được, không nhận CANCELLED của người khác', async () => {
  const s = new ScreenOwners({ waitMs: 200 })
  await s.enter('b1', A)
  const ac = new AbortController()
  const first = s.enter('b1', B, ac.signal)
  const second = s.enter('b1', B)
  ac.abort()
  await expect(first).rejects.toMatchObject({ code: 'CANCELLED' })
  s.leave(A)
  await second
  // B đang giữ: A phải chờ rồi báo bận.
  await expect(s.enter('b1', A)).rejects.toMatchObject({ code: 'BUSY' })
})

// ── Nối dây vào lời gọi tool màn hình ──────────────────────────────────────

const SNAP = { url: 'https://vd.vn', title: 'T', elements: [], truncated: false, text: '' }

function screenDeps(extra: Partial<ScreenDeps> = {}) {
  const calls: string[] = []
  const d: ScreenDeps = {
    manager: { forBot: async () => 'c1', call: (async (_b: string, method: string) => { calls.push(method); return method === 'browser.snapshot' ? SNAP : {} }) as ScreenDeps['manager']['call'] },
    db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) } as unknown as Db,
    master: Buffer.alloc(32), hasVision: async () => true, describe: async () => '',
    record: (async () => ({ id: 'x', seq: 1 })) as ScreenDeps['record'],
    ...extra,
  }
  return { d, calls }
}

test('handleScreenCall: vào màn hình bằng bot thật và đúng phiên gọi, trước khi chờ người cầm máy và trước khi đụng máy', async () => {
  resetScreenHistory()
  const order: string[] = []
  const screens = { enter: vi.fn(async () => { order.push('enter') }) }
  const leases = { waitFree: vi.fn(async () => { order.push('waitFree'); return null }) }
  const { d, calls } = screenDeps({ screens, leases })
  const ac = new AbortController()
  await handleScreenCall(d, { botId: 'b1', session: B, tool: 'browser_snapshot', args: {}, signal: ac.signal })
  expect(screens.enter).toHaveBeenCalledTimes(1)
  expect(screens.enter).toHaveBeenCalledWith('b1', B, ac.signal)
  expect(order).toEqual(['enter', 'waitFree'])
  expect(calls).toContain('browser.snapshot')
})

test('handleScreenCall: lời gọi không có phiên thì coi là phiên riêng của bot', async () => {
  resetScreenHistory()
  const screens = { enter: vi.fn(async () => {}) }
  const { d } = screenDeps({ screens })
  await handleScreenCall(d, { botId: 'b1', tool: 'browser_snapshot', args: {} })
  expect(screens.enter).toHaveBeenCalledWith('b1', privateSession('b1'), undefined)
})

test('handleScreenCall: vào màn hình lỗi (bận) thì không đụng máy, không chờ người cầm máy', async () => {
  resetScreenHistory()
  const screens = { enter: vi.fn(async () => { throw new HandError('BUSY', 'bận') }) }
  const leases = { waitFree: vi.fn(async () => null) }
  const { d, calls } = screenDeps({ screens, leases })
  await expect(handleScreenCall(d, { botId: 'b1', session: A, tool: 'browser_snapshot', args: {} })).rejects.toMatchObject({ code: 'BUSY' })
  expect(leases.waitFree).not.toHaveBeenCalled()
  expect(calls).toEqual([])
})

function bridgeDeps(screens?: Screens) {
  const calls: string[] = []
  const manager = {
    forBot: async () => 'c1',
    call: vi.fn(async (_b: string, method: string) => { calls.push(method); return method === 'browser.snapshot' ? SNAP : {} }),
  }
  const d = { manager, projector: {}, db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) } as unknown as Db, master: Buffer.alloc(32), screens } as unknown as Parameters<typeof handleBridgeCall>[0]
  return { d, calls, manager }
}
const msg = (session: ReturnType<typeof privateSession> | undefined, tool = 'browser_snapshot'): BridgeCall => ({ type: 'computer.call', callId: 'k1', botId: 'b1', session, tool: tool as never, args: {} })

test('handleBridgeCall: tool màn hình truyền screens và phiên gọi xuống handleScreenCall', async () => {
  resetScreenHistory()
  const screens = { enter: vi.fn(async () => {}) }
  const { d } = bridgeDeps(screens)
  const ac = new AbortController()
  const r = await handleBridgeCall(d, msg(B), ac.signal)
  expect(r.ok).toBe(true)
  expect(screens.enter).toHaveBeenCalledWith('b1', B, ac.signal)
})

test('handleBridgeCall: tool không phải màn hình (shell, đọc tệp) không vào màn hình', async () => {
  const screens = { enter: vi.fn(async () => {}) }
  const { d } = bridgeDeps(screens)
  await handleBridgeCall(d, msg(B, 'list_files'))
  expect(screens.enter).not.toHaveBeenCalled()
})

test('hai phiên của một bot: phiên giữ màn hình làm tiếp, phiên kia nhận [BUSY] mà máy không bị đụng; nhả rồi thì phiên kia làm được', async () => {
  resetScreenHistory()
  const screens = new ScreenOwners({ waitMs: 30 })
  const { d, calls } = bridgeDeps(screens)
  expect((await handleBridgeCall(d, msg(A))).ok).toBe(true)
  const n = calls.length
  const busy = await handleBridgeCall(d, msg(B))
  expect(busy).toMatchObject({ ok: false })
  expect(busy.text).toMatch(/^\[BUSY\] /)
  expect(calls.length).toBe(n)
  // Phiên giữ gọi tiếp lượt sau trong cùng lượt: vẫn được.
  expect((await handleBridgeCall(d, msg(A))).ok).toBe(true)
  screens.leave(A)
  expect((await handleBridgeCall(d, msg(B))).ok).toBe(true)
})

// ── fill_secret và request_takeover cũng đụng Chromium của bot: cùng một cửa vào ──────────────

function toolDeps(screens: Screens, order: string[]) {
  const calls: string[] = []
  const leases = { waitFree: vi.fn(async () => { order.push('waitFree'); return null }) }
  const needs = { request: vi.fn(async () => { order.push('needs.request'); return { kind: 'skipped' as const, userName: 'An' } }) }
  const manager = {
    forBot: async () => 'c1',
    call: vi.fn(async (_b: string, method: string) => { calls.push(method); if (method === 'screen.capture') order.push('capture'); return method === 'screen.capture' ? { jpeg: '' } : {} }),
  }
  const d = { manager, projector: {}, db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) } as unknown as Db, master: Buffer.alloc(32), screens, leases, needs } as unknown as Parameters<typeof handleBridgeCall>[0]
  return { d, calls, leases, needs }
}
const toolMsg = (session: ReturnType<typeof privateSession>, tool: 'fill_secret' | 'request_takeover'): BridgeCall => ({
  type: 'computer.call', callId: 'k1', botId: 'b1', session, tool, args: tool === 'fill_secret' ? { name: 'mat-khau', ref: 'e1' } : { reason: 'cần mã OTP' },
})

for (const tool of ['fill_secret', 'request_takeover'] as const) {
  test(`${tool}: vào màn hình bằng bot thật và đúng phiên gọi, trước khi chờ người cầm máy / chụp màn hình`, async () => {
    const order: string[] = []
    const screens = { enter: vi.fn(async () => { order.push('enter') }) }
    const { d } = toolDeps(screens, order)
    const ac = new AbortController()
    await handleBridgeCall(d, toolMsg(B, tool), ac.signal)
    expect(screens.enter).toHaveBeenCalledWith('b1', B, ac.signal)
    expect(order[0]).toBe('enter')
    expect(order[1]).toBe(tool === 'fill_secret' ? 'waitFree' : 'capture')
  })

  test(`${tool}: lời gọi không có phiên thì coi là phiên riêng của bot`, async () => {
    const screens = { enter: vi.fn(async () => {}) }
    const { d } = toolDeps(screens, [])
    await handleBridgeCall(d, { ...toolMsg(A, tool), session: undefined })
    expect(screens.enter).toHaveBeenCalledWith('b1', A, undefined)
  })

  test(`${tool}: phiên khác đang giữ màn hình thì chờ rồi [BUSY], không gõ bí mật, không chụp ảnh, không đăng thẻ; phiên giữ vẫn làm được`, async () => {
    const order: string[] = []
    const screens = new ScreenOwners({ waitMs: 30 })
    await screens.enter('b1', A)
    const { d, calls, leases, needs } = toolDeps(screens, order)
    const busy = await handleBridgeCall(d, toolMsg(B, tool))
    expect(busy).toMatchObject({ ok: false })
    expect(busy.text).toMatch(/^\[BUSY\] /)
    expect(calls).toEqual([])
    expect(leases.waitFree).not.toHaveBeenCalled()
    expect(needs.request).not.toHaveBeenCalled()
    // Phiên giữ màn hình đi qua cửa vào (kết quả cuối có thể lỗi vì stub, nhưng không phải BUSY và đã tới bước sau).
    const own = await handleBridgeCall(d, toolMsg(A, tool))
    expect(own.text).not.toMatch(/^\[BUSY\]/)
    expect(order[0]).toBe(tool === 'fill_secret' ? 'waitFree' : 'capture')
  })
}

test('phiên giữ mà im lặng quá hạn thì phiên khác lấy được', async () => {
  const s = new ScreenOwners({ waitMs: 2000, maxIdleMs: 50 })
  await s.enter('b1', B)
  await s.enter('b1', A)
  expect(s.ownerOf('b1')).toBe(A)
  s.leave(A)
})

test('phiên giữ còn gọi thì không bị lấy', async () => {
  const s = new ScreenOwners({ waitMs: 80, maxIdleMs: 200 })
  await s.enter('b1', B)
  await new Promise((ok) => setTimeout(ok, 120))
  await s.enter('b1', B)
  await expect(s.enter('b1', A)).rejects.toMatchObject({ code: 'BUSY' })
  s.leave(B)
})

// ── GĐ 4: phiên việc nền nhường màn hình cho chat ───────────────────────────

const W = personSession('b1', 'w1')
const YIELDS = { yields: true }

test('chat lấy màn hình khi việc nền rảnh giữa hai lời gọi, không chen vào giữa một lời gọi', async () => {
  const s = new ScreenOwners({ waitMs: 2_000 })
  const done = await s.enter('b1', W, undefined, YIELDS)
  let inChat = false
  const p = s.enter('b1', A).then(() => { inChat = true })
  await new Promise((r) => setTimeout(r, 20))
  expect(inChat).toBe(false)
  done()
  await p
  expect(s.ownerOf('b1')).toBe(A)
  s.leave(W)
  expect(s.ownerOf('b1')).toBe(A)
  s.leave(A)
})

test('lời gọi của việc nền quá lâu thì chat nhận BUSY; huỷ khi đang chờ thì CANCELLED, việc nền vẫn giữ', async () => {
  const s = new ScreenOwners({ waitMs: 20 })
  const done = await s.enter('b1', W, undefined, YIELDS)
  await expect(s.enter('b1', A)).rejects.toMatchObject({ code: 'BUSY' })
  const ac = new AbortController()
  const p = s.enter('b1', A, ac.signal)
  ac.abort()
  await expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
  expect(s.ownerOf('b1')).toBe(W)
  done()
})

test('việc nền bị lấy màn hình: thao tác mù bị từ chối tới khi đọc lại, và lời bị từ chối không giữ chỗ', async () => {
  const s = new ScreenOwners({ waitMs: 20 })
  ;(await s.enter('b1', W, undefined, YIELDS))()
  ;(await s.enter('b1', A))()
  s.leave(A)
  const blind = { yields: true, blind: true }
  await expect(s.enter('b1', W, undefined, blind)).rejects.toMatchObject({ code: 'SCREEN_LOST', message: 'Người dùng vừa dùng màn hình. Đọc lại trang rồi làm tiếp' })
  await expect(s.enter('b1', W, undefined, blind)).rejects.toMatchObject({ code: 'SCREEN_LOST' })
  ;(await s.enter('b1', W, undefined, { yields: true, reads: true }))()
  ;(await s.enter('b1', W, undefined, blind))()
  // Lời bị từ chối đã báo xong: chat lấy được ngay.
  await s.enter('b1', A)
  s.leave(A)
})

test('hai việc nền chờ nhau như hai phiên thường', async () => {
  const s = new ScreenOwners({ waitMs: 20 })
  ;(await s.enter('b1', W, undefined, YIELDS))()
  await expect(s.enter('b1', B, undefined, YIELDS)).rejects.toMatchObject({ code: 'BUSY' })
  s.leave(W)
  await s.enter('b1', B, undefined, YIELDS)
})

test('lời gọi của lượt việc nền truyền yields và báo xong cả khi lỗi', async () => {
  resetScreenHistory()
  const done = vi.fn()
  const screens = { enter: vi.fn(async () => done) }
  const { d } = screenDeps({ screens, isWorkRun: async (id: string) => id === 'rw' })
  await handleScreenCall(d, { botId: 'b1', session: W, runId: 'rw', tool: 'browser_snapshot', args: {} })
  expect(screens.enter).toHaveBeenLastCalledWith('b1', W, undefined, { yields: true, blind: false, reads: true })
  await expect(handleScreenCall(d, { botId: 'b1', session: W, runId: 'rw', tool: 'browser_navigate', args: {} })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  expect(done).toHaveBeenCalledTimes(2)
  await handleScreenCall(d, { botId: 'b1', session: A, runId: 'r1', tool: 'browser_snapshot', args: {} })
  expect(screens.enter).toHaveBeenLastCalledWith('b1', A, undefined)
})

test('chat đã xếp hàng sau việc nền vẫn lấy được màn hình khi việc nền tới lượt giữ', async () => {
  const s = new ScreenOwners({ waitMs: 200 })
  await s.enter('b1', A)
  const work = s.enter('b1', W, undefined, YIELDS)
  let chat = false
  const person = s.enter('b1', B).then(() => { chat = true })
  s.leave(A)
  const done = await work
  await new Promise((r) => setTimeout(r, 20))
  expect(chat).toBe(false) // lời gọi của việc nền còn chạy
  done()
  await person
  expect(s.ownerOf('b1')).toBe(B)
})
