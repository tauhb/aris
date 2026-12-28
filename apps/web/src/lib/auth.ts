import { createContext, useContext } from 'react'
import { createAuthClient } from 'better-auth/client'
import { passkeyClient } from '@better-auth/passkey/client'

export interface SessionUser { id: string; name: string; email: string }
export interface AuthApi {
  signIn(email: string, password: string): Promise<void>
  /** `token`: mã trong liên kết nhận quyền chủ hay liên kết mời (bản tự cài). */
  signUp(name: string, email: string, password: string, token?: string): Promise<void>
  /** Đã có tài khoản (từng bị gỡ khỏi công ty): nhận lời mời mới bằng phiên đang đăng nhập. */
  rejoin(token: string): Promise<void>
  /** `invite`: chỉ tạo tài khoản bằng liên kết. */
  signupMode(): Promise<'open' | 'invite'>
  signOut(): Promise<void>
  session(): Promise<{ user: SessionUser } | null>
  sendOtp(email: string): Promise<void>
  signInOtp(email: string, otp: string): Promise<void>
  signInPasskey(): Promise<void>
  addPasskey(name: string): Promise<void>
  listPasskeys(): Promise<Array<{ id: string; name: string | null; createdAt: string }>>
  removePasskey(id: string): Promise<void>
}

/** Câu tiếng Việt theo mã lỗi của better-auth (máy chủ trả câu tiếng Anh). */
const AUTH_ERRORS: Record<string, string> = { INVALID_EMAIL_OR_PASSWORD: 'Email hoặc mật khẩu không đúng.' }

const client = createAuthClient({ baseURL: typeof location === 'undefined' ? 'http://localhost' : location.origin, plugins: [passkeyClient()] })
async function unwrap(p: Promise<{ error: { message?: string } | null }>, fallback: string) {
  const r = await p
  if (r.error) throw new Error(r.error.message || fallback)
}

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  if (!res.ok) {
    const j = await res.json().catch(() => ({}))
    if (path.includes('email-otp') && (res.status === 400 || res.status === 401)) throw new Error('Mã không đúng hoặc đã hết hạn.')
    const message = AUTH_ERRORS[j.code] ?? j.message ?? (res.status === 401 ? 'Email hoặc mật khẩu không đúng.' : 'Không thực hiện được, thử lại sau.')
    throw Object.assign(new Error(message), { code: j.code as string | undefined })
  }
}

export const httpAuth: AuthApi = {
  signIn: (email, password) => post('/api/auth/sign-in/email', { email, password }),
  signUp: (name, email, password, token) => post('/api/auth/sign-up/email', { name, email, password }, token ? { 'x-aris-signup-token': token } : {}),
  rejoin: (token) => post('/api/signup/rejoin', {}, { 'x-aris-signup-token': token }),
  async signupMode() {
    const res = await fetch('/api/signup')
    return res.ok && (await res.json()).mode === 'invite' ? 'invite' : 'open'
  },
  signOut: () => post('/api/auth/sign-out', {}),
  sendOtp: (email) => post('/api/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }),
  signInOtp: (email, otp) => post('/api/auth/sign-in/email-otp', { email, otp }),
  signInPasskey: () => unwrap(client.signIn.passkey(), 'Không đăng nhập được bằng passkey.'),
  addPasskey: (name) => unwrap(client.passkey.addPasskey({ name }), 'Không thêm được passkey.'),
  async listPasskeys() {
    const res = await fetch('/api/auth/passkey/list-user-passkeys', { credentials: 'include' })
    return res.ok ? res.json() : []
  },
  removePasskey: (id) => post('/api/auth/passkey/delete-passkey', { id }),
  async session() {
    const res = await fetch('/api/auth/get-session', { credentials: 'include' })
    if (!res.ok) return null
    return (await res.json()) ?? null
  },
}
export const AuthContext = createContext<AuthApi>(httpAuth)
export const useAuth = () => useContext(AuthContext)
