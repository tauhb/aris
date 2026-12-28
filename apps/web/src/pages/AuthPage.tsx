import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Icon } from '../components/Icon.tsx'
import { BrandMark } from '../components/BrandMark.tsx'
import { useAuth } from '../lib/auth.ts'
import { navigate } from '../lib/route.ts'

type Method = 'password' | 'otp'
const RESEND_S = 30

export function AuthPage({ mode, onDone }: { mode: 'sign-in' | 'sign-up'; onDone: () => void }) {
  const auth = useAuth()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [method, setMethod] = useState<Method>('password')
  const [otp, setOtp] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [wait, setWait] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Liên kết mời mà email đã có tài khoản: đăng nhập ngay tại đây (mã chỉ còn trong bộ nhớ) rồi nhận lời mời.
  const [rejoin, setRejoin] = useState(false)
  const signUp = mode === 'sign-up' && !rejoin
  // Mã nằm sau dấu # nên không tới máy chủ; đọc một lần rồi xoá khỏi thanh địa chỉ.
  const [link] = useState(() => /^#(invite|claim)=([\w-]+)$/.exec(typeof location === 'undefined' ? '' : location.hash))
  const token = mode === 'sign-up' ? link?.[2] : undefined
  const claim = signUp && link?.[1] === 'claim'
  useEffect(() => { if (token) history.replaceState(history.state, '', location.pathname) }, [token])
  const [inviteOnly, setInviteOnly] = useState(false)
  useEffect(() => { let on = true; auth.signupMode().then((m) => { if (on) setInviteOnly(m === 'invite') }, () => {}); return () => { on = false } }, [auth])
  const blocked = signUp && inviteOnly && !token
  const otpRef = useRef<HTMLInputElement>(null)
  // Ô mã vừa hiện sau khi gửi mã: đưa con trỏ vào đó vì đó là bước tiếp theo.
  useEffect(() => { if (sentTo) otpRef.current?.focus() }, [sentTo])
  const canPasskey = typeof window !== 'undefined' && 'PublicKeyCredential' in window

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  async function run(fn: () => Promise<void>, done = true) {
    setBusy(true); setError(null)
    try { await fn(); if (done) { if (rejoin) await auth.rejoin(token!); onDone() } } catch (err) {
      if (link?.[1] === 'invite' && (err as { code?: string }).code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') { setRejoin(true); setPassword('') }
      else setError((err as Error).message)
    } finally { setBusy(false) }
  }
  const sendCode = () => run(async () => { await auth.sendOtp(email.trim()); setSentTo(email.trim()); setOtp(''); setWait(RESEND_S) }, false)

  function submit(e: FormEvent) {
    e.preventDefault()
    if (signUp) return void run(() => (token ? auth.signUp(name.trim(), email.trim(), password, token) : auth.signUp(name.trim(), email.trim(), password)))
    if (method === 'password') return void run(() => auth.signIn(email.trim(), password))
    if (!sentTo) return void sendCode()
    return void run(() => auth.signInOtp(sentTo, otp.trim()))
  }

  const pickMethod = (m: Method) => { setMethod(m); setError(null); setSentTo(null) }

  return (
    <main className="auth">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand-row"><BrandMark size={28} /><span className="word">Aris</span></div>
        <div>
          <h1>{claim ? 'Nhận quyền chủ' : signUp ? 'Tạo tài khoản aris' : 'Đăng nhập aris'}</h1>
          <p className="sub">{rejoin ? 'Email này đã có tài khoản. Đăng nhập để nhận lời mời.' : blocked ? 'Cần liên kết mời từ quản trị công ty.' : claim ? 'Tài khoản đầu tiên quản trị cả bản cài này.' : signUp ? 'Đồng đội AI của bạn sẽ sẵn sàng ngay sau bước này.' : 'Đồng đội AI của bạn đang chờ.'}</p>
        </div>
        {!blocked && (<>
        {!signUp && (
          <div className="seg auth-tabs" role="tablist" aria-label="Cách đăng nhập">
            <button type="button" role="tab" aria-selected={method === 'password'} onClick={() => pickMethod('password')}>Mật khẩu</button>
            <button type="button" role="tab" aria-selected={method === 'otp'} onClick={() => pickMethod('otp')}>Mã qua email</button>
          </div>
        )}
        {signUp && (
          <div className="field"><label htmlFor="name">Tên của bạn</label>
            <input id="name" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} /></div>
        )}
        <div className="field"><label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email webauthn" required value={email} readOnly={!!sentTo}
            onChange={(e) => setEmail(e.target.value)} /></div>
        {(signUp || method === 'password') && (
          <div className="field"><label htmlFor="password">Mật khẩu</label>
            <input id="password" type="password" autoComplete={signUp ? 'new-password' : 'current-password'} minLength={10} required
              aria-describedby={signUp ? 'pw-hint' : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
            {signUp && <span id="pw-hint" className="hint">Ít nhất 10 ký tự.</span>}
          </div>
        )}
        {!signUp && method === 'otp' && sentTo && (
          <div className="field"><label htmlFor="otp">Mã 6 số</label>
            <input id="otp" className="otp-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" required
              aria-describedby="otp-hint" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} ref={otpRef} />
            <span id="otp-hint" className="hint">Đã gửi mã tới {sentTo}. Mã có hiệu lực 10 phút.</span>
          </div>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="btn-primary full" disabled={busy}>
          {signUp ? 'Tạo tài khoản' : method === 'otp' && !sentTo ? 'Gửi mã' : 'Đăng nhập'}
        </button>
        {!signUp && method === 'otp' && sentTo && (
          <p className="resend">Chưa nhận được? <button type="button" disabled={wait > 0 || busy} onClick={() => void sendCode()}>
            {wait > 0 ? `Gửi lại mã sau ${wait} giây` : 'Gửi lại mã'}</button></p>
        )}
        {!signUp && canPasskey && (<>
          <p className="auth-or">hoặc</p>
          <button type="button" className="ghost full" disabled={busy} onClick={() => void run(() => auth.signInPasskey())}><Icon name="key" />Đăng nhập bằng passkey</button>
        </>)}
        </>)}
        <p className="switch-link">
          {signUp ? <>Đã có tài khoản? <a href="/sign-in" onClick={(e) => { e.preventDefault(); navigate('/sign-in') }}>Đăng nhập</a></>
            : inviteOnly ? 'Chưa có tài khoản? Hãy xin quản trị công ty một liên kết mời.'
              : <>Chưa có tài khoản? <a href="/sign-up" onClick={(e) => { e.preventDefault(); navigate('/sign-up') }}>Tạo tài khoản</a></>}
        </p>
      </form>
    </main>
  )
}
