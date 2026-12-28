import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { ProviderLogo } from '../../components/ProviderLogo.tsx'
import { providerById } from '../../lib/providers.ts'
import { useRpc, type Rpc } from '../../lib/rpc.ts'
import { Head, ScopePicker, type Scope } from './Parts.tsx'

type Polled = Awaited<ReturnType<Rpc['models']['planPoll']>>
export type PlanId = Parameters<Rpc['models']['planBegin']>[0]['plan']

/** Lời riêng từng gói. `provider` là id logo trong danh mục. */
const PLAN_TEXT: Record<PlanId, { title: string; provider: string; hint: string; risk: string }> = {
  chatgpt: {
    title: 'Kết nối ChatGPT', provider: 'chatgpt',
    hint: 'Nhập mã này trên trang của OpenAI, bằng tài khoản ChatGPT của bạn. Trang sẽ hiện tên Codex, đó là đúng.',
    risk: 'Kết nối này dùng API không công bố của OpenAI, có thể đổi đột ngột, và tài khoản có thể bị giới hạn.',
  },
  supergrok: {
    title: 'Kết nối SuperGrok', provider: 'supergrok',
    hint: 'Nhập mã này trên trang của xAI, bằng tài khoản có gói SuperGrok hoặc X Premium.',
    risk: 'Kết nối này dùng đăng nhập của Grok CLI, có thể đổi đột ngột, và tài khoản có thể bị giới hạn.',
  },
  copilot: {
    title: 'Kết nối GitHub Copilot', provider: 'copilot',
    hint: 'Nhập mã này trên trang của GitHub, bằng tài khoản có gói Copilot.',
    risk: 'Kết nối này dùng API nội bộ của GitHub, có thể đổi đột ngột, và tài khoản có thể bị giới hạn.',
  },
}
const SHOWN = 4
const POLL_MS = 5000
const fmtCtx = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M ngữ cảnh` : `${Math.round(n / 1000)}K ngữ cảnh`)

function PickModels({ plan, loginId, polled, isAdmin, allowPersonal, backLabel, onBack, onDone }: { plan: PlanId; loginId: string; polled: Polled; isAdmin: boolean; allowPersonal: boolean; backLabel: string; onBack: () => void; onDone: (credentialId: string) => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [chosen, setChosen] = useState<string[]>(() => polled.existing?.models.filter((m) => polled.models.some((x) => x.id === m)) ?? polled.models.slice(0, 2).map((m) => m.id))
  const [picked, setPicked] = useState<Scope | null>(polled.existing?.scope ?? null)
  const [all, setAll] = useState(() => polled.models.slice(SHOWN).some((m) => chosen.includes(m.id)))
  const scope: Scope | null = !isAdmin ? 'personal' : !allowPersonal ? 'org' : picked
  const finish = useMutation({
    mutationFn: (s: Scope) => rpc.models.planFinish({ loginId, models: chosen, scope: s }),
    onSuccess: (cred) => { void qc.invalidateQueries({ queryKey: ['models'] }); onDone(cred.id) },
  })
  const shown = all ? polled.models : polled.models.slice(0, SHOWN)
  const toggle = (id: string) => setChosen((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]))
  return (
    <section className="models-view">
      <Head title={<span className="title-logo"><ProviderLogo provider={providerById(PLAN_TEXT[plan].provider)} />{polled.planLabel}<span className="hint ok plan-signed"><Icon name="check" />Đã đăng nhập</span></span>} back={{ label: backLabel, onClick: onBack }} />
      <div className="form-grid">
        <div className="pick">
          <div className="pick-head"><strong>Chọn model cho bot dùng</strong><span className="sum">Đã chọn {chosen.length}</span></div>
          <ul className="pick-list">
            {shown.map((m) => <li key={m.id}><label><input type="checkbox" checked={chosen.includes(m.id)} onChange={() => toggle(m.id)} /><span className="id">{m.id}</span><span className="ctx">{fmtCtx(m.contextWindow)}</span></label></li>)}
            {!all && polled.models.length > SHOWN && <li className="more"><button type="button" className="text-act" onClick={() => setAll(true)}>Hiện thêm {polled.models.length - SHOWN} model</button></li>}
          </ul>
        </div>
        {chosen.length > 0 && (isAdmin
          ? <ScopePicker scope={scope} allowPersonal={allowPersonal} orgNote="Tính vào hạn mức gói của bạn." onScope={setPicked} />
          : <p className="scope-note">Chỉ bot trong space Cá nhân của bạn dùng được. Admin không xem được đăng nhập của bạn.</p>)}
        {finish.error && <p className="form-error" role="alert">{(finish.error as Error).message}</p>}
        <div className="form-foot">
          <button type="button" className="ghost" onClick={onBack}>Huỷ</button>
          <button type="button" className="btn-primary" disabled={!chosen.length || !scope || finish.isPending} onClick={() => { if (scope) finish.mutate(scope) }}>{chosen.length ? `Thêm ${chosen.length} model` : 'Thêm model'}</button>
        </div>
      </div>
    </section>
  )
}

/** Kết nối gói: hiện mã để nhập trên trang của hãng, xác nhận xong thì chọn model và phạm vi. */
export function PlanConnect({ plan, isAdmin, allowPersonal, backLabel = 'Nhà cung cấp', onBack, onDone }: { plan: PlanId; isAdmin: boolean; allowPersonal: boolean; backLabel?: string; onBack: () => void; onDone: (credentialId: string) => void }) {
  const rpc = useRpc()
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState(false)
  const begin = useQuery({ queryKey: ['plan-begin', plan, attempt], queryFn: () => rpc.models.planBegin({ plan }), staleTime: Infinity, gcTime: 0, retry: false })
  const loginId = begin.data?.loginId
  const poll = useQuery({
    queryKey: ['plan-poll', loginId], queryFn: () => rpc.models.planPoll({ loginId: loginId! }), enabled: !!loginId, retry: false, gcTime: 0,
    refetchInterval: (q) => (q.state.data?.state === 'pending' && q.state.status !== 'error' ? POLL_MS : false),
  })
  const leave = () => { if (loginId) void rpc.models.planCancel({ loginId }).catch(() => {}); onBack() }
  const retry = () => { setCopied(false); setAttempt((n) => n + 1) }
  if (loginId && poll.data?.state === 'done') return <PickModels key={loginId} plan={plan} loginId={loginId} polled={poll.data} isAdmin={isAdmin} allowPersonal={allowPersonal} backLabel={backLabel} onBack={leave} onDone={onDone} />
  const text = PLAN_TEXT[plan]
  // Phiên chỉ còn trong 15 phút: hết hạn hoặc API khởi động lại thì poll báo không tìm thấy.
  const lost = poll.isError || poll.data?.state === 'failed'
  const failure = poll.data?.state === 'failed' ? poll.data.message : begin.isError ? (begin.error as Error).message : null
  return (
    <section className="models-view">
      <Head title={<span className="title-logo"><ProviderLogo provider={providerById(text.provider)} />{text.title}</span>} back={{ label: backLabel, onClick: leave }} />
      <div className="plan-code">
        <p>{lost ? (failure ?? 'Mã này đã hết hạn. Lấy mã mới để thử lại.') : begin.isError ? failure : text.hint}</p>
        {begin.data && (
          <div className="plan-code-row">
            <span className={lost ? 'plan-code-value gone' : 'plan-code-value'}>{begin.data.userCode}</span>
            {!lost && <button type="button" className="ghost" onClick={() => { void navigator.clipboard.writeText(begin.data.userCode); setCopied(true) }}>{copied ? 'Đã sao chép' : 'Sao chép'}</button>}
          </div>
        )}
        <div className="plan-code-row">
          {lost || begin.isError
            ? <button type="button" className="btn-primary" onClick={retry}>Lấy mã mới</button>
            : begin.data && <a className="btn-primary" href={begin.data.verificationUrl} target="_blank" rel="noreferrer">Mở trang xác nhận</a>}
          {!lost && begin.data && <span className="sum" role="status">Đang chờ bạn xác nhận</span>}
        </div>
      </div>
      <p className="plan-risk">{text.risk}</p>
    </section>
  )
}
