import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { AccountMenu } from '../src/shell/AccountMenu.tsx'

afterEach(() => history.replaceState(null, '', '/'))

test('Menu tài khoản: Quản trị công ty chỉ hiện với owner/admin, dẫn /admin', async () => {
  const onSettings = vi.fn(); const onToggleTheme = vi.fn(); const onSignOut = vi.fn()
  const { unmount } = render(<AccountMenu me={{ id: 'u1', name: 'Minh' }} role="owner" theme="light" onSettings={onSettings} onToggleTheme={onToggleTheme} onSignOut={onSignOut} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tài khoản Minh' }))
  const menu = screen.getByRole('menu', { name: 'Tài khoản' })
  expect(menu.querySelector('.acct-who b')?.textContent).toBe('Minh')
  expect(menu.querySelector('.acct-who small')?.textContent).toBe('Chủ sở hữu')
  expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Cài đặt', 'Quản trị công ty', 'Giao diện tối', 'Đăng xuất'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Quản trị công ty' }))
  expect(location.pathname).toBe('/admin')
  expect(screen.queryByRole('menu')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Tài khoản Minh' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Cài đặt' }))
  expect(onSettings).toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Tài khoản Minh' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Giao diện tối' }))
  expect(onToggleTheme).toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Tài khoản Minh' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đăng xuất' }))
  expect(onSignOut).toHaveBeenCalled()
  unmount()

  render(<AccountMenu me={{ id: 'u1', name: 'Minh' }} role="member" theme="dark" onSettings={() => {}} onToggleTheme={() => {}} onSignOut={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: 'Tài khoản Minh' }))
  expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Cài đặt', 'Giao diện sáng', 'Đăng xuất'])
  expect(screen.getByRole('menu').querySelector('.acct-who b')?.textContent).toBe('Minh')
  expect(screen.getByRole('menu').querySelector('.acct-who small')?.textContent).toBe('Thành viên')
})
