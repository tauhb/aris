import { userEvent } from '@testing-library/user-event'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Settings, type Section } from '../src/settings/Settings.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(() => vi.restoreAllMocks())

// Màn 390px: mục cài đặt là dải ngang cuộn được. Mở thẳng Cài đặt → Máy tính thì mục Máy tính được chọn và cuộn vào tầm nhìn.
test('mở thẳng một mục: chỉ mục đó được chọn và được cuộn vào giữa dải; đổi mục thì cuộn theo', () => {
  const seen: Array<{ text: string | null; opts: unknown }> = []
  Element.prototype.scrollIntoView = vi.fn(function (this: Element, opts?: unknown) { seen.push({ text: this.textContent, opts }) }) as never
  const f = fakeRpc()
  const ui = (s: Section) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Settings section={s} onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>
  const { rerender } = render(ui('computers'))
  const nav = screen.getByRole('button', { name: 'Máy tính' }).closest('nav')!
  expect([...nav.querySelectorAll('[aria-current="page"]')].map((b) => b.textContent)).toEqual(['Máy tính'])
  expect(screen.getByRole('button', { name: 'Tài khoản' }).getAttribute('aria-current')).toBeNull()
  expect(seen.at(-1)).toEqual({ text: 'Máy tính', opts: { block: 'nearest', inline: 'center' } })
  rerender(ui('approvals'))
  expect(seen.at(-1)?.text).toBe('Duyệt')
})

test('Cài đặt không còn mục Thành viên; ?settings=members hiện dòng Quản trị công ty (mở Thành viên) cho quản trị, câu ngắn cho thành viên', async () => {
  const ui = (role: 'owner' | 'member') => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={fakeRpc({ role }).rpc}><Settings section="members" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>
  const { unmount } = render(ui('owner'))
  expect(screen.queryByRole('button', { name: 'Thành viên' })).toBeNull()
  expect(await screen.findByText('Quản trị công ty')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /Mở trang quản trị/ }))
  expect(location.pathname).toBe('/admin/members')
  history.replaceState(null, '', '/')
  unmount()
  render(ui('member'))
  expect(await screen.findByText('Danh sách thành viên do quản trị công ty quản lý.')).toBeTruthy()
  expect(screen.queryByText('Quản trị công ty')).toBeNull()
})
