// Người đã bị gỡ khỏi công ty đăng nhập lại: thấy thông báo dễ hiểu, không phải màn hỏng.
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { App } from '../src/App.tsx'
import { fakeAuth } from './fake-auth.ts'
import { fakeRpc } from './fake-rpc.ts'

test('tài khoản không còn công ty nào: nói rõ và cho đăng xuất', async () => {
  window.history.pushState({}, '', '/app')
  const f = fakeRpc({})
  f.rpc.onboarding.get = async () => { throw Object.assign(new Error('Tài khoản chưa thuộc tổ chức nào'), { code: 'FORBIDDEN' }) }
  const auth = { ...fakeAuth(), session: vi.fn(async () => ({}) as never), signOut: vi.fn(async () => {}) }
  render(<App rpc={f.rpc} auth={auth} />)
  expect(await screen.findByRole('heading', { name: 'Bạn không còn trong công ty nào' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
  expect(auth.signOut).toHaveBeenCalled()
})
