import { afterAll, beforeAll, expect, test } from 'vitest'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
beforeAll(async () => { api = await startTestApi() })
afterAll(async () => { await api?.close() })

test('/health trả ok', async () => {
  const res = await api.request('/health')
  expect(await res.json()).toEqual({ ok: true })
})

test('đăng ký bằng email trả cookie phiên; get-session đọc được người dùng', async () => {
  const cookie = await api.signUp('minhanh@anphat.vn')
  expect(cookie).toMatch(/session_token/)
  const res = await api.request('/api/auth/get-session', { headers: { cookie } })
  const body = await res.json()
  expect(body.user.email).toBe('minhanh@anphat.vn')
})

test('mật khẩu sai thì đăng nhập thất bại', async () => {
  const res = await api.request('/api/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
    body: JSON.stringify({ email: 'minhanh@anphat.vn', password: 'sai-mat-khau-000' }),
  })
  expect(res.status).toBe(401)
})
test('OTP: gửi mã qua email, đăng nhập bằng mã; email mới được tạo tài khoản và tổ chức', async () => {
  const send = (email: string) => api.request('/api/auth/email-otp/send-verification-otp', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' }, body: JSON.stringify({ email, type: 'sign-in' }) })
  expect((await send('moi@anphat.vn')).status).toBe(200)
  const mail = api.deps.mailer.outbox.at(-1)!
  expect(mail.to).toBe('moi@anphat.vn')
  const otp = /\b(\d{6})\b/.exec(mail.text)![1]
  const res = await api.request('/api/auth/sign-in/email-otp', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' }, body: JSON.stringify({ email: 'moi@anphat.vn', otp }) })
  expect(res.status).toBe(200)
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  const me = await rpcClient(api, cookie).me.get()
  expect(me.user.email).toBe('moi@anphat.vn')
  expect(me.role).toBe('owner')
})

test('OTP sai bị từ chối', async () => {
  await api.request('/api/auth/email-otp/send-verification-otp', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' }, body: JSON.stringify({ email: 'sai@anphat.vn', type: 'sign-in' }) })
  const res = await api.request('/api/auth/sign-in/email-otp', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' }, body: JSON.stringify({ email: 'sai@anphat.vn', otp: '000000' }) })
  expect(res.status).toBeGreaterThanOrEqual(400)
})

test('passkey: người đã đăng nhập lấy được tuỳ chọn đăng ký (challenge)', async () => {
  const cookie = await api.signUp('pk@anphat.vn', 'Passkey')
  const res = await api.request('/api/auth/passkey/generate-register-options', { headers: { cookie, origin: 'http://localhost:3100' } })
  expect(res.status).toBe(200)
  expect((await res.json()).challenge).toEqual(expect.any(String))
})
