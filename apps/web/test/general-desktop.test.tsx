import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { General } from '../src/settings/General.tsx'

afterEach(() => { vi.unstubAllGlobals(); delete (window as { arisDesktop?: unknown }).arisDesktop })
const info = (o: Record<string, string | null>) => ({ app: 'aris', version: '0.2.0', mac: null, macIntel: null, windows: null, ...o })
const stub = (res: unknown) => vi.stubGlobal('fetch', vi.fn(() => (res instanceof Error ? Promise.reject(res) : Promise.resolve({ ok: true, json: () => Promise.resolve(res) }))))
const href = (n: string) => (screen.getByRole('link', { name: n }) as HTMLAnchorElement).getAttribute('href')
const OPEN = `aris://ket-noi?may-chu=${encodeURIComponent(location.origin)}`

test('trình duyệt, đủ bản: ba link tải + nút mở bằng app', async () => {
  stub(info({ mac: '/api/desktop/dl/a-arm64.dmg', macIntel: '/api/desktop/dl/a.dmg', windows: '/api/desktop/dl/a.exe' }))
  render(<General />)
  await waitFor(() => expect(href('Tải cho Mac (chip Apple)')).toBe('/api/desktop/dl/a-arm64.dmg'))
  expect(href('Tải cho Mac (chip Intel)')).toBe('/api/desktop/dl/a.dmg')
  expect(href('Tải cho Windows')).toBe('/api/desktop/dl/a.exe')
  expect(href('Mở bằng app desktop')).toBe(OPEN)
})

test('chỉ có bản Windows: một nút tải', async () => {
  stub(info({ windows: '/api/desktop/dl/a.exe' }))
  render(<General />)
  await waitFor(() => expect(href('Tải cho Windows')).toBe('/api/desktop/dl/a.exe'))
  expect(screen.queryByRole('link', { name: /Tải cho Mac/ })).toBeNull()
})

test('chưa có bản nào: báo máy chủ chưa có, vẫn có nút mở', async () => {
  stub(info({}))
  render(<General />)
  expect(await screen.findByText('Máy chủ chưa có bản app desktop nào')).toBeTruthy()
  expect(href('Mở bằng app desktop')).toBe(OPEN)
})

test('trong app desktop: chỉ ghi bản, không nút, không gọi fetch', () => {
  const f = vi.fn(); vi.stubGlobal('fetch', f)
  ;(window as { arisDesktop?: unknown }).arisDesktop = { version: '0.2.0', setBadge: () => {}, update: null, onUpdate: () => () => {} }
  render(<General />)
  expect(screen.getByText('Bạn đang dùng app desktop 0.2.0')).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Mở bằng app desktop' })).toBeNull()
  expect(f).not.toHaveBeenCalled()
})

test('fetch lỗi: như chưa có bản', async () => {
  stub(new Error('net'))
  render(<General />)
  expect(await screen.findByText('Máy chủ chưa có bản app desktop nào')).toBeTruthy()
  expect(href('Mở bằng app desktop')).toBe(OPEN)
})
