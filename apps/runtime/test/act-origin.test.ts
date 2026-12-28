import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { HandError, type ComputerHub } from '../src/computers/hub.ts'
import { ComputerManager } from '../src/computers/manager.ts'
import type { ComputerProvider } from '../src/computers/provider.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceComputerPolicy).values({ spaceId: 's1', orgId: 'o1', allowDevice: true })
  await db.insert(schema.computer).values({ id: 'ext', orgId: 'o1', spaceId: 's1', kind: 'private', target: 'device', provider: 'external' })
  await db.insert(schema.computerDevice).values({ computerId: 'ext', orgId: 'o1', spaceId: 's1', ownerUserId: 'u1', name: 'Mac', os: 'darwin', arch: 'arm64', hostname: 'm' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B1', computerId: 'ext' })
})
afterAll(async () => { await end(); await t?.drop() })

/** Hub giả: trang đang ở `page`; click thì sang `after`. */
let page = 'https://ok.vn/', after = 'https://la.vn/x'
const calls: Array<[string, unknown]> = []
const hub = {
  online: () => true, info: () => ({ root: '/r' }), waitOnline: async () => {},
  call: async (_id: string, method: string, params: Record<string, unknown>) => {
    calls.push([method, params])
    if (method === 'screen.list') return { screens: [{ botId: 'b1', display: 0, lastActiveMs: 0 }] }
    if (method === 'browser.navigate') { page = String(params.url); return { url: page, title: '' } }
    if (method === 'browser.act') { page = after; return { url: page, title: '' } }
    if (method === 'input.act') { page = after; return { done: 1 } }
    if (method === 'browser.snapshot') return { url: page, title: '', elements: [] }
    return {}
  },
} as unknown as ComputerHub
const check = vi.fn(async (_p: { method: string; params: Record<string, unknown> }) => {})
const mgr = () => new ComputerManager({ db, hub, provider: { name: 'process' } as ComputerProvider, hubUrl: 'ws://x', approvals: { check } })

beforeEach(() => { calls.length = 0; check.mockReset(); check.mockImplementation(async () => {}); page = 'https://ok.vn/'; after = 'https://la.vn/x' })

test('browser.act đưa sang site khác: hỏi duyệt như browser.navigate trước khi trả kết quả', async () => {
  const m = mgr()
  await m.call('b1', 'browser.navigate', { botId: 'b1', url: 'https://ok.vn/' }, 5000)
  check.mockClear()
  const r = await m.call<{ url: string }>('b1', 'browser.act', { botId: 'b1', ref: 'e1', action: 'click' }, 5000)
  expect(r.url).toBe('https://la.vn/x')
  expect(check.mock.calls.map((c) => [c[0].method, c[0].params])).toEqual([['browser.act', expect.anything()], ['browser.navigate', { url: 'https://la.vn/x' }]])
})

test('ở lại cùng site đã duyệt thì không hỏi lại', async () => {
  const m = mgr()
  after = 'https://ok.vn/trang-2'
  await m.call('b1', 'browser.navigate', { botId: 'b1', url: 'https://ok.vn/' }, 5000)
  check.mockClear()
  await m.call('b1', 'browser.act', { botId: 'b1', ref: 'e1', action: 'click' }, 5000)
  expect(check.mock.calls.map((c) => c[0].method)).toEqual(['browser.act'])
})

test('input.act: đọc url qua snapshot; từ chối thì đưa trang về about:blank và trả DENIED', async () => {
  const m = mgr()
  check.mockImplementation(async (p) => { if (p.method === 'browser.navigate' && String(p.params.url).includes('la.vn')) throw new HandError('DENIED', 'người dùng từ chối lệnh này') })
  await expect(m.call('b1', 'input.act', { botId: 'b1', actions: [{ type: 'click', x: 1, y: 1 }] }, 5000)).rejects.toMatchObject({ code: 'DENIED' })
  expect(calls.some(([meth]) => meth === 'browser.snapshot')).toBe(true)
  expect(calls.at(-1)).toEqual(['browser.navigate', { botId: 'b1', url: 'about:blank' }])
})

test('signal abort trong lúc chờ duyệt: lệnh không chạy xuống máy', async () => {
  const m = mgr()
  const ac = new AbortController()
  check.mockImplementation(async () => { ac.abort() })
  await expect(m.call('b1', 'shell.exec', { command: 'true' }, 5000, { signal: ac.signal })).rejects.toMatchObject({ code: 'CANCELLED' })
  expect(calls.filter(([meth]) => meth === 'shell.exec')).toEqual([])
})

test('signal đã abort từ đầu: không duyệt, không gọi máy; chưa abort thì signal được truyền xuống hub', async () => {
  const m = mgr()
  const done = new AbortController(); done.abort()
  await expect(m.call('b1', 'shell.exec', { command: 'true' }, 5000, { signal: done.signal })).rejects.toMatchObject({ code: 'CANCELLED' })
  expect(check).not.toHaveBeenCalled()
  expect(calls).toEqual([])
  const spy = vi.spyOn(hub, 'call')
  const live = new AbortController()
  await m.call('b1', 'shell.exec', { command: 'true' }, 5000, { signal: live.signal })
  expect(spy.mock.calls.at(-1)?.[4]).toBe(live.signal)
  spy.mockRestore()
})
