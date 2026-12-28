import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listComputerEvents, listMessages, newWrappedSpaceKey, putSecret, runMigrations, schema, type Db } from '@aris/db'
import { handleBridgeCall } from '../src/computers/bridge-calls.ts'
import { HandError } from '../src/computers/hub.ts'
import { handleScreenCall } from '../src/computers/screen-calls.ts'
import { typeIntoFocused } from '../src/computers/secrets.ts'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'Minh Anh', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: 'http://127.0.0.1:1', internalSecret: 'bi-mat',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
})
afterAll(async () => { await rt?.close(); await end(); await t?.drop() })

/** Manager ghi lại lời gọi màn hình, các lời gọi khác chạy thật trên máy process. */
function spyManager() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  return {
    calls,
    forBot: (b: string) => rt.computers.forBot(b),
    call: (async (bot: string, method: string, params: Record<string, unknown>, ms: number) => {
      calls.push({ method, params })
      if (method.startsWith('browser.') || method.startsWith('screen.') || method === 'input.act') return method === 'browser.snapshot' ? { url: 'x', title: 'x', elements: [], truncated: false, text: '' } : { url: 'x', title: 'x', jpeg: '', same: true, done: 1 }
      return rt.computers.call(bot, method, params, ms)
    }) as typeof rt.computers.call,
  }
}
const settled = async (p: Promise<unknown>) => { let done = false; p.then(() => { done = true }, () => { done = true }); await new Promise((r) => setTimeout(r, 300)); return done }

test('người đang điều khiển: lệnh màn hình của bot chờ, rồi nhận lời nhắn khi trả máy', async () => {
  const m = spyManager()
  await rt.leases.take('b1', 'u1')
  const p = handleScreenCall({ manager: m, db, master, hasVision: async () => true, describe: async () => '', leases: rt.leases }, { botId: 'b1', tool: 'browser_snapshot', args: {} })
  expect(await settled(p)).toBe(false)
  await rt.leases.release('b1', 'u1', 'Anh nhập mã rồi')
  const r = await p
  expect(r.text).toMatch(/Minh Anh đã điều khiển máy \d+ phút\. Lời nhắn: Anh nhập mã rồi/)
  const kinds = (await db.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1' }))).map((e) => e.kind)
  expect(kinds).toEqual(expect.arrayContaining(['human']))
}, 60_000)

test('fill_secret điền giá trị nhưng kết quả và nhật ký không chứa giá trị', async () => {
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau', value: 'Bi-mat#2026', createdBy: 'u1' }))
  const m = spyManager()
  const r = await handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1', leases: rt.leases, needs: rt.needs }, { type: 'computer.call', callId: 'c1', botId: 'b1', tool: 'fill_secret', args: { name: 'anphat/mat-khau', ref: 'e2' } })
  expect(r.ok).toBe(true)
  expect(m.calls.find((c) => c.method === 'browser.act')?.params).toEqual(expect.objectContaining({ ref: 'e2', action: 'fill', text: 'Bi-mat#2026' }))
  expect(r.text).not.toContain('Bi-mat')
  expect(JSON.stringify(await db.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1' })))).not.toContain('Bi-mat')
  const miss = await handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1' }, { type: 'computer.call', callId: 'c2', botId: 'b1', tool: 'fill_secret', args: { name: 'khong-co', ref: 'e2' } })
  expect(miss.text).toContain('[SECRET_NOT_FOUND]')
  expect(miss.text).toContain('anphat/mat-khau')
})

test('request_takeover hiện thẻ Cần bạn, gửi mã an toàn thì bot làm tiếp và thẻ chuyển xong', async () => {
  const m = spyManager()
  const p = handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1', leases: rt.leases, needs: rt.needs }, { type: 'computer.call', callId: 'c3', botId: 'b1', tool: 'request_takeover', args: { reason: 'Cần mã xác minh SMS' } })
  let card: Record<string, unknown> | undefined
  for (let i = 0; i < 50 && !card; i++) {
    await new Promise((r) => setTimeout(r, 100))
    const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
    const b = msgs.flatMap((x) => x.blocks).find((x) => x.type === 'card' && x.card.kind === 'need')
    card = b?.type === 'card' ? b.card : undefined
  }
  expect(card).toEqual(expect.objectContaining({ reason: 'Cần mã xác minh SMS', state: 'waiting' }))
  // Máy process không có màn hình: gõ mã chạy thật ở kiểm Docker; ở đây giả lập bước gõ rồi báo thẻ.
  await typeIntoFocused({ manager: m }, 'b1', '246810', true)
  expect(m.calls.at(-1)).toEqual({ method: 'input.act', params: { botId: 'b1', actions: [{ type: 'type', text: '246810' }, { type: 'key', key: 'Return' }] } })
  expect(rt.needs.answer(String(card!.id), { kind: 'typed' })).toBe(true)
  expect((await p).text).toContain('ô an toàn')
  const after = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1' }))
  const done = after.flatMap((x) => x.blocks).find((x) => x.type === 'card' && x.card.id === card!.id)
  expect(done?.type === 'card' && done.card.state).toBe('done')
  expect(JSON.stringify(after)).not.toContain('246810')
  const [ev] = await db.select().from(schema.event).where(eq(schema.event.type, 'thread.message.updated'))
  expect(ev).toBeDefined()
}, 60_000)

/** Manager mà screen.capture do test quyết định; mọi lời gọi khác trả rỗng. */
const takeoverCall = (capture: () => unknown, signal?: AbortSignal) => {
  const m = { forBot: (b: string) => rt.computers.forBot(b), call: (async (_b: string, method: string) => (method === 'screen.capture' ? capture() : {})) as typeof rt.computers.call }
  return handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1', leases: rt.leases, needs: rt.needs }, { type: 'computer.call', callId: 'c9', botId: 'b1', tool: 'request_takeover', args: { reason: 'Cần mã OTP' } }, signal)
}

test('request_takeover: chụp màn bị huỷ (CANCELLED) thì không đăng thẻ Cần bạn, trả [CANCELLED]', async () => {
  const request = vi.spyOn(rt.needs, 'request').mockResolvedValue({ kind: 'timeout' })
  try {
    const r = await takeoverCall(() => { throw new HandError('CANCELLED', 'lệnh screen.capture đã bị huỷ giữa chừng') })
    expect(r.ok).toBe(false)
    expect(r.text).toMatch(/^\[CANCELLED\] /)
    expect(request).not.toHaveBeenCalled()
  } finally { request.mockRestore() }
})

test('request_takeover: đã huỷ lúc chụp màn dù lỗi chụp là lỗi khác thì cũng không đăng thẻ', async () => {
  const request = vi.spyOn(rt.needs, 'request').mockResolvedValue({ kind: 'timeout' })
  const ac = new AbortController()
  try {
    const r = await takeoverCall(() => { ac.abort(); throw new HandError('NO_SCREEN', 'máy chưa có màn hình') }, ac.signal)
    expect(r.text).toMatch(/^\[CANCELLED\] /)
    expect(request).not.toHaveBeenCalled()
  } finally { request.mockRestore() }
})

test('request_takeover: máy chưa có màn hình (lỗi chụp không phải huỷ) vẫn đăng thẻ, không có ảnh', async () => {
  const request = vi.spyOn(rt.needs, 'request').mockResolvedValue({ kind: 'skipped', userName: 'Minh Anh' })
  try {
    const r = await takeoverCall(() => { throw new HandError('NO_SCREEN', 'máy chưa có màn hình') }, new AbortController().signal)
    expect(r.ok).toBe(true)
    expect(request).toHaveBeenCalledTimes(1)
    // Tham số thứ năm là khoá phiên (session-cards.test.ts kiểm); lời gọi này không mang phiên nên là undefined.
    expect(request.mock.calls[0]!.slice(0, 4)).toEqual(['b1', undefined, 'Cần mã OTP', null])
  } finally { request.mockRestore() }
})
