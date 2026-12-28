import { useEffect, useMemo, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrandMark } from './components/BrandMark.tsx'
import { AuthContext, type AuthApi } from './lib/auth.ts'
import { RpcContext, type Rpc } from './lib/rpc.ts'
import { useMotion } from './lib/motion.ts'
import { useTheme } from './lib/theme.ts'
import { navigate, useRoute } from './lib/route.ts'
import { ComputerPage } from './computer/ComputerPage.tsx'
import { SharedChatPage } from './pages/SharedChatPage.tsx'
import { AuthPage } from './pages/AuthPage.tsx'
import { Onboarding } from './pages/Onboarding.tsx'
import { Shell } from './shell/Shell.tsx'

type Stage = 'loading' | 'out' | 'none' | 'onboarding' | 'in'

/** NC23a: /share/<key> là trang công khai: không kiểm phiên, không gọi oRPC, nên rẽ trước mọi hook của vùng đăng nhập. */
export function App({ rpc, auth }: { rpc: Rpc; auth: AuthApi }) {
  const route = useRoute()
  if (route.name === 'shared') return <SharedChatPage keyId={route.key} />
  return <AuthedApp rpc={rpc} auth={auth} />
}

function AuthedApp({ rpc, auth }: { rpc: Rpc; auth: AuthApi }) {
  const qc = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 10_000 } } }), [])
  const route = useRoute()
  const [stage, setStage] = useState<Stage>('loading')
  // Giữ data-theme, data-motion khớp lựa chọn và máy, kể cả ở màn đăng nhập.
  useTheme()
  useMotion()
  const check = async () => {
    const s = await auth.session().catch(() => null)
    if (!s) return setStage('out')
    let removed = false
    // Đăng nhập được mà máy chủ từ chối: tài khoản không còn thuộc công ty nào (đã bị gỡ).
    const ob = await rpc.onboarding.get().catch((e: { code?: string }) => { removed = e?.code === 'FORBIDDEN'; return null })
    if (removed) return setStage('none')
    setStage(ob && !ob.done ? 'onboarding' : 'in')
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ kiểm tra phiên một lần khi mở app
  useEffect(() => { void check() }, [])

  useEffect(() => {
    if (stage === 'out' && (route.name === 'app' || route.name === 'onboarding' || route.name === 'admin')) navigate('/sign-in')
    if (stage === 'none' && route.name === 'sign-in') navigate('/app')
    if (stage === 'onboarding' && route.name !== 'onboarding') navigate('/onboarding')
    if (stage === 'in' && (route.name === 'sign-in' || route.name === 'sign-up' || route.name === 'onboarding')) navigate('/app')
  }, [stage, route.name])

  if (stage === 'loading') return null
  let body = null
  if ((stage === 'out' && (route.name === 'sign-in' || route.name === 'sign-up')) || (stage === 'none' && route.name === 'sign-up')) {
    body = <AuthPage mode={route.name as 'sign-in' | 'sign-up'} onDone={() => { void check() }} />
  } else if (stage === 'none' && route.name !== 'sign-in') {
    body = <NoCompany onSignOut={() => { void auth.signOut().finally(() => { setStage('out'); navigate('/sign-in') }) }} />
  } else if (stage === 'onboarding' && route.name === 'onboarding') {
    body = <Onboarding onDone={(botId) => { setStage('in'); navigate(`/app/${botId}`) }} />
  } else if (stage === 'in' && route.name === 'admin') {
    body = <Shell botId={null} admin={route.section} onSignedOut={() => { setStage('out'); navigate('/sign-in') }} />
  } else if (stage === 'in' && route.name === 'app') {
    body = route.botId && route.view ? <ComputerPage botId={route.botId} view={route.view} /> : <Shell botId={route.botId} groupId={route.groupId} inbox={route.inbox} page={route.page} onSignedOut={() => { setStage('out'); navigate('/sign-in') }} />
  }
  // Các tổ hợp còn lại là lúc đang chuyển trang: không vẽ gì để không nháy màn sai.
  return (
    <AuthContext.Provider value={auth}><RpcContext.Provider value={rpc}><QueryClientProvider client={qc}>
      {body}
    </QueryClientProvider></RpcContext.Provider></AuthContext.Provider>
  )
}

/** Người đã bị gỡ khỏi công ty vẫn đăng nhập được: nói rõ và chỉ đường vào lại. */
function NoCompany({ onSignOut }: { onSignOut: () => void }) {
  return (
    <main className="auth">
      <div className="auth-card">
        <div className="brand-row"><BrandMark size={28} /><span className="word">Aris</span></div>
        <div>
          <h1>Bạn không còn trong công ty nào</h1>
          <p className="sub">Quản trị đã gỡ tài khoản này khỏi công ty. Muốn vào lại, hãy nhờ quản trị gửi liên kết mời mới rồi mở liên kết đó.</p>
        </div>
        <button type="button" className="btn-primary full" onClick={onSignOut}>Đăng xuất</button>
      </div>
    </main>
  )
}
