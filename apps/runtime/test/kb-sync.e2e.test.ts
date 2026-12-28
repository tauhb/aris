// Đồng bộ website của Kho chạy thật trong runtime: webFetch qua máy chủ http giả (DNS giả), probe qua route nội bộ, nạp lại khi trang đổi.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createCollection, createDb, createSync, newWrappedSpaceKey, requestSyncRun, runMigrations, schema, sourceChunks, withTenant, type Db } from '@aris/db'
import { isBlockedIp } from '@aris/contracts/model-egress'
import { startRuntime, type Runtime } from '../src/index.ts'

const master = randomBytes(32)
const u1 = { userId: 'u1', orgId: 'o1' }
let t: TestDatabase, db: Db, app: Db, ends: Array<() => Promise<void>> = [], rt: Runtime, mock: MockGateway, site: Server, port: number, kid: string
let step = 'Bước 1'

beforeAll(async () => {
  site = createServer((req, res) => {
    const u = req.url ?? '/'
    if (u === '/ho-tro') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<html><body><h1>Hỗ trợ</h1><p>Xem <a href="/ho-tro/dang-ky">đăng ký</a></p></body></html>'); return }
    if (u === '/ho-tro/dang-ky') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<html><body><h1>Đăng ký</h1><p>${step}: điền họ tên.</p></body></html>`); return }
    if (u === '/nhieu') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<html><body>${Array.from({ length: 15 }, (_, i) => `<a href="/nhieu/${i}">x</a>`).join('')}</body></html>`); return }
    if (u.startsWith('/nhieu/')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<html><body><p>Trang ${u}</p></body></html>`); return }
    res.writeHead(404); res.end()
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  port = (site.address() as AddressInfo).port
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); db = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  kid = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))).id
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-kbsync-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000,
    testing: { kbSyncMs: 50, kbIngestMs: 50, kbSyncNets: { web: { timeoutMs: 10_000, maxBytes: 5_000_000, maxBodyChars: 100_000, maxRedirects: 5, userAgent: 'x', lookup: async (h) => (h === 'trang.test.vn' ? ['127.0.0.1'] : ['93.184.216.34']), ports: [port], isBlocked: (ip) => ip !== '127.0.0.1' && isBlockedIp(ip) }, gapMs: 0 } } })
})
afterAll(async () => { await rt?.close(); await mock?.close(); for (const e of ends) await e(); await t?.drop(); site?.closeAllConnections(); site?.close() })

const probe = (body: unknown) => fetch(`${rt.internalUrl}/internal/kb/sync/probe`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(body) })

test('probe website qua /internal/kb/sync/probe', async () => {
  const r = await probe({ orgId: 'o1', kind: 'website', link: `http://trang.test.vn:${port}/ho-tro`, config: { mode: 'prefix' } }).then((x) => x.json())
  expect(r).toMatchObject({ ok: true, count: 2, config: { mode: 'prefix', maxPages: 100 } })
})

test('probe website chỉ dò tối đa 10 trang (giữ hạn 60 giây của API)', async () => {
  const r = await probe({ orgId: 'o1', kind: 'website', link: `http://trang.test.vn:${port}/nhieu`, config: { mode: 'prefix', maxPages: 100 } }).then((x) => x.json())
  expect(r).toMatchObject({ ok: true, count: 10, note: 'Có hơn 10 trang, chỉ lấy 10', config: { maxPages: 100 } })
})

test('probe: tham số sai bị từ chối; link sai trả ok:false', async () => {
  expect((await probe({ orgId: 'o1', kind: 'ftp' })).status).toBe(400)
  expect((await probe({ kind: 'website' })).status).toBe(400)
  expect(await probe({ orgId: 'o1', kind: 'website', link: 'khong phai url' }).then((x) => x.json())).toEqual({ ok: false, message: 'Địa chỉ không hợp lệ' })
  expect(await probe({ orgId: 'o1', kind: 'github', link: 'https://gitlab.com/a/b' }).then((x) => x.json())).toEqual({ ok: false, message: 'Link repo không hợp lệ' })
})

test('đồng bộ rồi nạp: trang đổi thì đoạn đổi', async () => {
  const sid = (await withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'website', title: 'Hỗ trợ', schedule: { every: 'day', at: '03:00' }, createdBy: 'u1',
    config: { startUrl: `http://trang.test.vn:${port}/ho-tro`, mode: 'prefix', prefix: `http://trang.test.vn:${port}/ho-tro`, maxPages: 100 } }))).id
  const sources = () => db.select().from(schema.kbSource).where(eq(schema.kbSource.syncId, sid))
  const text = async () => (await Promise.all((await sources()).filter((s) => s.status.startsWith('ready')).map((s) => sourceChunks(db, master, { sourceId: s.id })))).flatMap((c) => c.items.map((i) => i.text)).join('\n')
  await vi.waitFor(async () => { expect(await text()).toContain('Bước 1') }, { timeout: 15_000, interval: 100 })
  expect((await sources()).length).toBe(2)
  step = 'Bước 2'
  await db.update(schema.kbSync).set({ lastRunAt: new Date(Date.now() - 10 * 60_000) }).where(eq(schema.kbSync.id, sid))
  await withTenant(app, u1, (tx) => requestSyncRun(tx, sid))
  await vi.waitFor(async () => { const x = await text(); expect(x).toContain('Bước 2'); expect(x).not.toContain('Bước 1') }, { timeout: 15_000, interval: 100 })
  expect((await db.select().from(schema.kbSync).where(eq(schema.kbSync.id, sid)))[0]).toMatchObject({ lastStatus: 'ok' })
}, 60_000)
