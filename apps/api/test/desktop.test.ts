import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { desktopRoutes } from '../src/desktop.ts'

const mk = async (files: Record<string, string>) => {
  const dir = await mkdtemp(join(tmpdir(), 'aris-desktop-'))
  for (const [n, c] of Object.entries(files)) await writeFile(join(dir, n), c)
  return desktopRoutes({ dir })
}

test('chưa có bản nào: info trả version null, các link null', async () => {
  const app = await mk({})
  expect(await (await app.request('/info')).json()).toEqual({ app: 'aris', version: null, mac: null, macIntel: null, windows: null })
})

test('có bản: version lấy từ latest-mac.yml (hoặc latest.yml), link theo tệp có thật', async () => {
  const app = await mk({ 'latest-mac.yml': 'version: 0.2.0\nfiles: []\n', 'latest.yml': 'version: 0.2.0\n', 'aris-0.2.0-arm64.dmg': 'x', 'aris-0.2.0-x64.exe': 'y' })
  expect(await (await app.request('/info')).json()).toEqual({ app: 'aris', version: '0.2.0', mac: '/api/desktop/dl/aris-0.2.0-arm64.dmg', macIntel: null, windows: '/api/desktop/dl/aris-0.2.0-x64.exe' })
})

test('tải tệp không cần đăng nhập; tên lạ hay thoát thư mục thì 404', async () => {
  const app = await mk({ 'latest.yml': 'version: 0.2.0\n', 'aris-0.2.0-x64.exe': 'NOI-DUNG' })
  const ok = await app.request('/dl/aris-0.2.0-x64.exe')
  expect(ok.status).toBe(200)
  expect(await ok.text()).toBe('NOI-DUNG')
  expect(ok.headers.get('content-disposition')).toContain('aris-0.2.0-x64.exe')
  for (const bad of ['/dl/..%2Fsecret', '/dl/.env', '/dl/khong-co.exe', '/dl/a%00b']) expect((await app.request(bad)).status).toBe(404)
  expect((await app.request('/dl/latest.yml')).headers.get('content-type')).toMatch(/yaml|text/)
})

test('tệp lớn phát theo luồng: đúng nội dung, có content-length, accept-ranges', async () => {
  const big = Buffer.alloc(3 * 1024 * 1024 + 7)
  for (let i = 0; i < big.length; i++) big[i] = i % 251
  const dir = await mkdtemp(join(tmpdir(), 'aris-desktop-'))
  await writeFile(join(dir, 'aris-0.2.0-arm64.dmg'), big)
  const res = await desktopRoutes({ dir }).request('/dl/aris-0.2.0-arm64.dmg')
  expect(res.status).toBe(200)
  expect(res.headers.get('content-length')).toBe(String(big.length))
  expect(res.headers.get('accept-ranges')).toBe('bytes')
  expect(res.headers.get('content-type')).toBe('application/x-apple-diskimage')
  expect(Buffer.from(await res.arrayBuffer()).equals(big)).toBe(true)
})

test('Range một đoạn: 206 + content-range; đoạn sai thì 416', async () => {
  const app = await mk({ 'aris-0.2.0-x64.exe': '0123456789' })
  const get = (range: string) => app.request('/dl/aris-0.2.0-x64.exe', { headers: { range } })
  const a = await get('bytes=2-5')
  expect(a.status).toBe(206)
  expect(a.headers.get('content-range')).toBe('bytes 2-5/10')
  expect(a.headers.get('content-length')).toBe('4')
  expect(await a.text()).toBe('2345')
  const b = await get('bytes=7-')
  expect(b.status).toBe(206)
  expect(await b.text()).toBe('789')
  const c = await get('bytes=-3')
  expect(c.status).toBe(206)
  expect(c.headers.get('content-range')).toBe('bytes 7-9/10')
  expect(await c.text()).toBe('789')
  const d = await get('bytes=8-100')
  expect(d.status).toBe(206)
  expect(await d.text()).toBe('89')
  for (const bad of ['bytes=10-', 'bytes=5-2', 'bytes=-0', 'bytes=abc']) {
    const r = await get(bad)
    expect(r.status, bad).toBe(416)
    expect(r.headers.get('content-range')).toBe('bytes */10')
  }
  // Nhiều đoạn: không hỗ trợ, trả cả tệp.
  const m = await get('bytes=0-1,4-5')
  expect(m.status).toBe(200)
  expect(await m.text()).toBe('0123456789')
})

test('tệp rỗng: 200, content-length 0; Range thì 416', async () => {
  const app = await mk({ 'latest.yml': '' })
  const ok = await app.request('/dl/latest.yml')
  expect(ok.status).toBe(200)
  expect(ok.headers.get('content-length')).toBe('0')
  expect(await ok.text()).toBe('')
  expect((await app.request('/dl/latest.yml', { headers: { range: 'bytes=0-' } })).status).toBe(416)
})

test('HEAD chỉ trả header (content-length, accept-ranges), không có body', async () => {
  const app = await mk({ 'latest.yml': 'version: 0.2.0\n', 'aris-0.2.0-x64.exe': 'NOI-DUNG' })
  const r = await app.request('/dl/aris-0.2.0-x64.exe', { method: 'HEAD' })
  expect(r.status).toBe(200)
  expect(r.headers.get('content-length')).toBe('8')
  expect(r.headers.get('accept-ranges')).toBe('bytes')
  expect(await r.text()).toBe('')
})
