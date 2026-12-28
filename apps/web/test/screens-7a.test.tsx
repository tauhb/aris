import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Settings } from '../src/settings/Settings.tsx'
import { SleepNote } from '../src/computer/Viewer.tsx'
import { fakeRpc } from './fake-rpc.ts'

const mount = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={fakeRpc().rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)

test('7A Cài đặt: mỗi mục có icon 16px trước chữ, chữ và thứ tự giữ nguyên; điện thoại có nút Quay lại đóng hộp', () => {
  const onClose = vi.fn()
  mount(<Settings section="general" onClose={onClose} />)
  const nav = document.querySelector('.settings-nav') as HTMLElement
  const items = [...nav.querySelectorAll('button')]
  expect(items.map((b) => b.textContent)).toEqual(['Tài khoản', 'Chung', 'Models', 'Voice', 'Thông báo', 'Kênh', 'Usage', 'Space', 'Bí mật', 'Khoá API', 'Máy tính', 'Duyệt', 'Đã lưu trữ'])
  for (const b of items) expect(b.querySelector('svg.i')).toBeTruthy()
  within(document.querySelector('.settings-top') as HTMLElement).getByRole('button', { name: 'Quay lại' }).click()
  expect(onClose).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Đóng cài đặt' })).toBeTruthy()
})

test('7A máy tính: vùng màn hình khi máy ngủ có câu ở giữa (chữ có sẵn của thẻ máy tính)', () => {
  render(<SleepNote botName="Tín" />)
  const p = screen.getByText('Máy đang ngủ').closest('p')!
  expect(p.className).toBe('pc-sleep')
  expect(p.textContent).toBe('Máy đang ngủThức khi Tín cần, hoặc khi bạn mở')
})
