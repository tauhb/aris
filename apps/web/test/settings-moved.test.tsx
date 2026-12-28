import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'vitest'
import { openSkill } from '../src/lib/settings-param.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { Settings, useSettingsParam } from '../src/settings/Settings.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(() => history.replaceState(null, '', '/'))
let seen: string | null = null
function Probe() { seen = useSettingsParam()[0]; return null }

test('GĐ 7 P1: Cài đặt không còn Skills, Memory, Lịch việc tự động, Kết nối; thứ tự mục còn lại giữ nguyên', () => {
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={fakeRpc().rpc}><Settings section="general" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  const nav = [...document.querySelectorAll('.settings-nav button')].map((b) => b.textContent)
  expect(nav).toEqual(['Tài khoản', 'Chung', 'Models', 'Voice', 'Thông báo', 'Kênh', 'Usage', 'Space', 'Bí mật', 'Khoá API', 'Máy tính', 'Duyệt', 'Đã lưu trữ'])
})

test('GĐ 7 P1: ?settings=skills|connections|memory|routines cũ chuyển sang trang riêng, bỏ settings, giữ ?skill=; không mở hộp Cài đặt', async () => {
  for (const [s, path] of [['skills', '/app/skills/mine'], ['connections', '/app/skills/connections'], ['memory', '/app/memory'], ['routines', '/app/routines']] as const) {
    history.replaceState(null, '', `/app/b1?settings=${s}`)
    const { unmount } = render(<Probe />)
    await waitFor(() => expect(location.pathname).toBe(path))
    expect(location.search).toBe('')
    expect(seen).toBeNull()
    unmount()
  }
  history.replaceState(null, '', '/app/b1?settings=skills&skill=bao-cao-cong-no')
  render(<Probe />)
  await waitFor(() => expect(`${location.pathname}${location.search}`).toBe('/app/skills/mine?skill=bao-cao-cong-no'))
})

test('GĐ 7 P1: ?settings=models vẫn mở Cài đặt › Models như cũ', () => {
  history.replaceState(null, '', '/app/b1?settings=models')
  render(<Probe />)
  expect(seen).toBe('models')
  expect(location.pathname).toBe('/app/b1')
})

test('GĐ 7 P1: openSkill mở trang Skills của tôi ở skill đó', () => {
  history.replaceState(null, '', '/app/b1')
  openSkill('doi-soat-hoa-don')
  expect(location.pathname).toBe('/app/skills/mine')
  expect(location.search).toBe('?skill=doi-soat-hoa-don')
})

test('GĐ 7 P1: không còn chữ hướng dẫn "Cài đặt → Kết nối/Skills/Memory/Lịch việc" trong giao diện web', () => {
  // URL toàn cục của jsdom không giải đường file:, lấy thư mục src từ đường tệp test.
  const root = fileURLToPath(import.meta.url).replace(/test\/[^/]+$/, 'src')
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(`${d}/${f}`).isDirectory() ? files(`${d}/${f}`) : /\.tsx?$/.test(f) ? [`${d}/${f}`] : []))
  const bad = files(root).flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l, i) => [f, i + 1, l] as const))
    .filter(([, , l]) => !/^\s*(\/\/|\/?\*)/.test(l) && /Cài đặt → (Kết nối|Skills|Memory|Lịch việc)/.test(l))
  expect(bad.map(([f, n]) => `${f.slice(root.length)}:${n}`)).toEqual([])
})
