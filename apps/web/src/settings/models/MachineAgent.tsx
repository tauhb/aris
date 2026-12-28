import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { Mascot } from '../../components/Mascot.tsx'
import { ProviderLogo } from '../../components/ProviderLogo.tsx'
import { providerById } from '../../lib/providers.ts'
import { useRpc, type Rpc } from '../../lib/rpc.ts'
import { AGENTS, AGENT_NAMES } from '../../shell/agentModels.ts'
import { Head } from './Parts.tsx'

type Overview = Awaited<ReturnType<Rpc['models']['overview']>>
export type MachineAgentRow = Overview['machineAgents'][number]

const POLL_MS = 5000
const fmt = (n: number) => n.toLocaleString('vi-VN')
const monthName = () => `tháng ${new Date().getMonth() + 1}`
const weekReset = (at: number) => (at * 1000 > Date.now() ? `, đặt lại ${new Date(at * 1000).toLocaleDateString('vi-VN', { weekday: 'long' }).replace(/^T/, 't')}` : '')
const seenAt = (d: Date | null) => (d ? new Date(d).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false, day: '2-digit', month: '2-digit' }) : '')
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Gói đang đăng nhập; CLI không báo tên gói thì dùng tên chung của hãng. */
export const agentPlan = (m: Pick<MachineAgentRow, 'agent' | 'accountType' | 'planType'>) => {
  if (m.accountType === 'chatgpt') return `ChatGPT${m.planType ? ` ${capital(m.planType)}` : ''}`
  if (m.accountType === 'plan') return m.planType ?? AGENTS[m.agent].plan
  return m.accountType ? 'Khoá API' : null
}
/** Đã ghép từ hai máy có CLI thì "máy này" không còn rõ là máy nào. */
const cardTitle = (m: MachineAgentRow, many: boolean) => (many ? `${AGENT_NAMES[m.agent]} · ${m.machineName}` : `${AGENT_NAMES[m.agent]} trên máy này`)

/** Thẻ gói và thẻ CLI dùng chung: mũi tên mở ra thân thẻ, mặc định đóng. */
export function Collapsible({ title, logo, sub, off, actions, children }: { title: string; logo: ReactNode; sub: string; off?: boolean; actions: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={off ? 'prov-card off' : 'prov-card'}>
      <header>
        <button type="button" className="prov-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          {logo}
          <span className="meta"><strong>{title}</strong><span>{sub}</span></span>
        </button>
        {actions}
        <button type="button" className="prov-chev" aria-expanded={open} aria-label={`${open ? 'Thu gọn' : 'Mở'} ${title}`} onClick={() => setOpen(!open)}><Icon name="down" /></button>
      </header>
      {open && <div className="prov-body">{children}</div>}
    </div>
  )
}

function stateOf(m: MachineAgentRow, ready: boolean) {
  const name = AGENT_NAMES[m.agent]
  if (!m.measured) return { tag: <span className="tag warn">Chưa bật</span>, note: `Aris chưa kiểm xong ${name} bản thật nên chưa cho bot chạy. Cần đo được việc giữ các thư mục cấm trên máy trước khi bật.` }
  if (!m.active) return { tag: <span className="tag warn">Công ty đã tắt</span>, note: `Công ty đang tắt nhà cung cấp riêng nên bot không chạy bằng ${name} được.` }
  if (m.policyBlocks) return { tag: <span className="tag warn">Không chạy được</span>, note: `File ~/.config/aris/policy.json trên máy này tắt chạy lệnh hoặc có luật cấm lệnh. ${name} không áp được các luật đó nên Aris không chạy ${name} ở đây. Sửa file xong, thẻ tự cập nhật trong 10 phút.` }
  if (!m.online) return { tag: <span className="tag">Máy đang tắt</span>, note: `Bot chạy bằng ${name} trên máy này sẽ dừng tới khi máy bật lại. Thẻ tự cập nhật khi máy lên mạng.` }
  if (!ready) return { tag: <span className="tag warn">Chưa đăng nhập</span>, note: m.agent === 'codex' ? `Máy này đã có ${name} nhưng chưa đăng nhập. Đăng nhập là thẻ dùng được ngay.` : `Mở Terminal trên máy này, chạy ${AGENTS[m.agent].login}. Đăng nhập xong thẻ tự cập nhật, Aris không nhận và không giữ đăng nhập của bạn.` }
  return { tag: <span className="tag pos">Hoạt động</span>, note: m.versionTested ? null : `Aris mới kiểm với bản khác của ${name}. Bản này vẫn chạy được, nếu gặp lỗi lạ thì báo lại cho admin.` }
}

export function MachineAgentCard({ m, many, onLogin }: { m: MachineAgentRow; many: boolean; onLogin: () => void }) {
  const ready = !!m.accountType
  const { tag, note } = stateOf(m, ready)
  const plan = agentPlan(m)
  const sub = capital([plan, m.version && `bản ${m.version}`, !m.online && m.checkedAt && `thấy lần cuối ${seenAt(m.checkedAt)}`].filter(Boolean).join(' · '))
  return (
    <Collapsible title={cardTitle(m, many)} logo={<ProviderLogo provider={providerById(AGENTS[m.agent].provider)} />} sub={sub} off={!m.active}
      actions={<>{m.agent === 'codex' && m.active && m.online && !m.policyBlocks && !ready && <button type="button" className="ghost" onClick={onLogin}>Đăng nhập</button>}{tag}</>}>
      {note && <p className="prov-note">{note}</p>}
      {m.rateLimits && <p className="plan-usage"><span>5 giờ: đã dùng {m.rateLimits.shortPercent}%</span><span>Tuần: đã dùng {m.rateLimits.weekPercent}%{weekReset(m.rateLimits.weekResetAt)}</span></p>}
      {ready && m.models.length > 0 && (
        <table className="models-table">
          <thead><tr><th>Model</th><th>Bot đang dùng</th><th className="num">Token {monthName()}</th></tr></thead>
          <tbody>{m.models.map((x) => (
            <tr key={x.id}>
              <td className="id">{x.id}</td>
              <td>{x.bots.length ? <span className="bots">{x.bots.map((b) => <Mascot key={b.id} id={b.mascot} size={18} />)}<span>{x.bots.map((b) => b.name).join(', ')}</span></span> : <span className="none" style={{ color: 'var(--faint)' }}>—</span>}</td>
              <td className="num">{fmt(x.tokensThisMonth)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {ready && <p className="prov-foot">Bot chạy lệnh ngay trên máy này và hỏi bạn trước khi làm. Nội dung đi tới {AGENTS[m.agent].vendor} theo tài khoản của bạn.</p>}
    </Collapsible>
  )
}

/** Trạng thái dòng CLI và màn hướng dẫn: chưa ghép máy, chưa thấy CLI đó, hoặc đã thấy. */
export function agentStage(rows: MachineAgentRow[], agent: MachineAgentRow['agent']): 'nomachine' | 'notfound' | 'found' {
  return !rows.length ? 'nomachine' : rows.some((m) => m.agent === agent && m.found) ? 'found' : 'notfound'
}

/** Màn một CLI trong danh mục: không có gì để nhập, chỉ chỉ đường theo trạng thái. */
export function AgentGuide({ agent, rows, onBack, onList, onMachines }: { agent: MachineAgentRow['agent']; rows: MachineAgentRow[]; onBack: () => void; onList: () => void; onMachines?: () => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const { name, provider, install, login } = AGENTS[agent]
  const stage = agentStage(rows, agent)
  const recheck = useMutation({
    mutationFn: () => Promise.all([...new Set(rows.map((m) => m.computerId))].map((computerId) => rpc.models.machineAgentRefresh({ computerId }))),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['models', 'overview'] }) },
  })
  return (
    <section className="models-view">
      <Head title={<span className="title-logo"><ProviderLogo provider={providerById(provider)} />{name}</span>} back={{ label: 'Nhà cung cấp', onClick: onBack }} />
      <div className="plan-code">
        {stage === 'nomachine' && <>
          <p>Aris tự thấy {name} trên máy đã ghép, không phải nhập gì. Bạn chưa ghép máy nào.</p>
          <div className="plan-code-row"><button type="button" className="btn-primary" onClick={onMachines}>Ghép máy</button><span className="sum">Mở màn Máy tính</span></div>
        </>}
        {stage === 'notfound' && <>
          <p>1. Cài {name} trên máy này</p>
          <code className="plan-cmd">{install}</code>
          <p>2. Đăng nhập gói của bạn</p>
          <code className="plan-cmd">{login}</code>
          <div className="plan-code-row"><button type="button" className="btn-primary" disabled={recheck.isPending} onClick={() => recheck.mutate()}>Kiểm tra lại</button><span className="sum" role="status">{recheck.isPending ? 'Đang kiểm tra' : recheck.isError ? (recheck.error as Error).message : 'Aris cũng tự kiểm lại sau mỗi 10 phút'}</span></div>
        </>}
        {stage === 'found' && <>
          <p>Đã thấy {name} trên máy này, thẻ đang ở màn Models. Bạn không cần thêm gì nữa.</p>
          <div className="plan-code-row"><button type="button" className="btn-primary" onClick={onList}>Về màn Models</button></div>
        </>}
      </div>
      <p className="plan-risk">{name} chạy trên máy của bạn, Aris không nhận và không giữ đăng nhập của bạn. Máy tắt thì bot chạy bằng {name} sẽ dừng.</p>
    </section>
  )
}

/** Đăng nhập Codex trên máy: máy lấy mã từ OpenAI, người dùng xác nhận, đăng nhập nằm lại trong Codex trên máy đó. */
export function CodexLogin({ computerId, onBack }: { computerId: string; onBack: () => void }) {
  const agent = 'codex' as const
  const rpc = useRpc()
  const begin = useQuery({ queryKey: ['codex-login', computerId], queryFn: () => rpc.models.machineAgentLogin({ computerId, agent }), staleTime: Infinity, gcTime: 0, retry: false })
  const ov = useQuery({ queryKey: ['models', 'overview'], queryFn: () => rpc.models.overview(), refetchInterval: begin.data ? POLL_MS : false })
  const signedIn = !!ov.data?.machineAgents.find((m) => m.computerId === computerId && m.agent === agent)?.accountType
  const done = useRef(false)
  useEffect(() => { if (signedIn && begin.data && !done.current) { done.current = true; onBack() } }, [signedIn, begin.data, onBack])
  const leave = () => { void rpc.models.machineAgentLoginCancel({ computerId, agent }).catch(() => {}); onBack() }
  return (
    <section className="models-view">
      <Head title={<span className="title-logo"><ProviderLogo provider={providerById('chatgpt')} />Đăng nhập Codex trên máy này</span>} back={{ label: 'Models', onClick: leave }} />
      <div className="plan-code">
        <p>{begin.isError ? (begin.error as Error).message : 'Nhập mã này trên trang của OpenAI. Đăng nhập được lưu trong Codex trên máy đó, Aris không giữ.'}</p>
        {begin.data && <div className="plan-code-row"><span className="plan-code-value">{begin.data.userCode}</span></div>}
        {begin.data && <div className="plan-code-row"><a className="btn-primary" href={begin.data.verificationUrl} target="_blank" rel="noreferrer">Mở trang xác nhận</a><span className="sum" role="status">Đang chờ bạn xác nhận</span></div>}
      </div>
    </section>
  )
}
