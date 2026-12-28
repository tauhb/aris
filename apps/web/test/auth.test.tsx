import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { AuthContext, httpAuth } from '../src/lib/auth.ts'
import { fakeAuth } from './fake-auth.ts'
import { AuthPage } from '../src/pages/AuthPage.tsx'


test('đăng ký gửi tên, email, mật khẩu rồi gọi onDone', async () => {
  const auth = fakeAuth(); const onDone = vi.fn()
  render(<AuthContext.Provider value={auth}><AuthPage mode="sign-up" onDone={onDone} /></AuthContext.Provider>)
  await userEvent.type(screen.getByLabelText('Tên của bạn'), 'Trần Minh Anh')
  await userEvent.type(screen.getByLabelText('Email'), 'minhanh@anphat.vn')
  await userEvent.type(screen.getByLabelText('Mật khẩu'), 'mat-khau-dai-123')
  await userEvent.click(screen.getByRole('button', { name: 'Tạo tài khoản' }))
  expect(auth.signUp).toHaveBeenCalledWith('Trần Minh Anh', 'minhanh@anphat.vn', 'mat-khau-dai-123')
  expect(onDone).toHaveBeenCalled()
})

test('đăng nhập sai hiện lỗi, không gọi onDone', async () => {
  const auth = fakeAuth({ signIn: vi.fn(async () => { throw new Error('Email hoặc mật khẩu không đúng.') }) }); const onDone = vi.fn()
  render(<AuthContext.Provider value={auth}><AuthPage mode="sign-in" onDone={onDone} /></AuthContext.Provider>)
  await userEvent.type(screen.getByLabelText('Email'), 'a@b.vn')
  await userEvent.type(screen.getByLabelText('Mật khẩu'), 'sai-sai-sai-1')
  await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Email hoặc mật khẩu không đúng.')
  expect(onDone).not.toHaveBeenCalled()
})

test('đăng nhập bằng mã qua email: gửi mã → nhập 6 số → đăng nhập', async () => {
  const f = fakeAuth(); const onDone = vi.fn()
  render(<AuthContext.Provider value={f}><AuthPage mode="sign-in" onDone={onDone} /></AuthContext.Provider>)
  await userEvent.click(screen.getByRole('tab', { name: 'Mã qua email' }))
  await userEvent.type(screen.getByLabelText('Email'), 'minhanh@anphat.vn')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi mã' }))
  await userEvent.type(await screen.findByLabelText('Mã 6 số'), '123456')
  await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }))
  expect(f.calls).toEqual([['sendOtp', 'minhanh@anphat.vn'], ['signInOtp', 'minhanh@anphat.vn', '123456']])
  expect(onDone).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: /Gửi lại mã sau/ })).toHaveProperty('disabled', true)
})

test('có nút đăng nhập bằng passkey khi trình duyệt hỗ trợ', async () => {
  Object.assign(window, { PublicKeyCredential: () => {} })
  const f = fakeAuth()
  render(<AuthContext.Provider value={f}><AuthPage mode="sign-in" onDone={() => {}} /></AuthContext.Provider>)
  await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập bằng passkey' }))
  expect(f.calls).toEqual([['signInPasskey']])
})

const signUpPage = (auth: ReturnType<typeof fakeAuth>) => render(<AuthContext.Provider value={auth}><AuthPage mode="sign-up" onDone={() => {}} /></AuthContext.Provider>)
async function fill() {
  await userEvent.type(screen.getByLabelText('Tên của bạn'), 'Bảo')
  await userEvent.type(screen.getByLabelText('Email'), 'bao@anphat.vn')
  await userEvent.type(screen.getByLabelText('Mật khẩu'), 'mat-khau-dai-123')
  await userEvent.click(screen.getByRole('button', { name: 'Tạo tài khoản' }))
}

test('liên kết mời: gửi mã kèm đăng ký rồi xoá mã khỏi thanh địa chỉ', async () => {
  history.replaceState(null, '', '/sign-up#invite=ma-moi')
  const auth = fakeAuth({ signupMode: vi.fn(async () => 'invite' as const) })
  signUpPage(auth)
  expect(location.hash).toBe('')
  await fill()
  expect(auth.signUp).toHaveBeenCalledWith('Bảo', 'bao@anphat.vn', 'mat-khau-dai-123', 'ma-moi')
})

test('liên kết nhận quyền chủ: tiêu đề Nhận quyền chủ, gửi mã', async () => {
  history.replaceState(null, '', '/sign-up#claim=ma-chu')
  const auth = fakeAuth({ signupMode: vi.fn(async () => 'invite' as const) })
  signUpPage(auth)
  expect(screen.getByRole('heading', { name: 'Nhận quyền chủ' })).toBeTruthy()
  await fill()
  expect(auth.signUp).toHaveBeenCalledWith('Bảo', 'bao@anphat.vn', 'mat-khau-dai-123', 'ma-chu')
})

test('chỉ mời được mà không có mã: nói cần liên kết, không có form', async () => {
  history.replaceState(null, '', '/sign-up')
  signUpPage(fakeAuth({ signupMode: vi.fn(async () => 'invite' as const) }))
  expect(await screen.findByText('Cần liên kết mời từ quản trị công ty.')).toBeTruthy()
  expect(screen.queryByLabelText('Mật khẩu')).toBeNull()
})

test('chỉ mời được: màn đăng nhập không có Tạo tài khoản', async () => {
  const auth = fakeAuth({ signupMode: vi.fn(async () => 'invite' as const) })
  render(<AuthContext.Provider value={auth}><AuthPage mode="sign-in" onDone={() => {}} /></AuthContext.Provider>)
  await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Tạo tài khoản' })).toBeNull())
})

test('liên kết mời mà email đã có tài khoản: chuyển sang đăng nhập rồi nhận lời mời', async () => {
  history.replaceState(null, '', '/sign-up#invite=ma-moi')
  const taken = Object.assign(new Error('User already exists'), { code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' })
  const auth = fakeAuth({ signupMode: vi.fn(async () => 'invite' as const), signUp: vi.fn(async () => { throw taken }) })
  signUpPage(auth)
  await fill()
  expect(await screen.findByText('Email này đã có tài khoản. Đăng nhập để nhận lời mời.')).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Mật khẩu'), 'mat-khau-dai-123')
  await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }))
  expect(auth.signIn).toHaveBeenCalledWith('bao@anphat.vn', 'mat-khau-dai-123')
  await vi.waitFor(() => expect(auth.rejoin).toHaveBeenCalledWith('ma-moi'))
})

test('đăng nhập sai: câu tiếng Việt theo mã lỗi của better-auth, giữ nguyên code', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' }, { status: 401 })))
  try {
    await expect(httpAuth.signIn('a@b.vn', 'sai')).rejects.toMatchObject({ message: 'Email hoặc mật khẩu không đúng.', code: 'INVALID_EMAIL_OR_PASSWORD' })
  } finally { vi.unstubAllGlobals() }
})
