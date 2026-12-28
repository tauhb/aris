import { useState, type ReactNode } from 'react'
import { Icon } from '../../components/Icon.tsx'
import { KEY_PLANS, POPULAR, providerById, selfHostOpen, SELF_HOSTED, type ProviderDef } from '../../lib/providers.ts'
import { AGENTS, AGENT_IDS } from '../../shell/agentModels.ts'
import { agentStage, type MachineAgentRow } from './MachineAgent.tsx'
import type { PlanId } from './PlanConnect.tsx'
import { ProviderRow } from './ProviderList.tsx'

/** `provider` là id logo trong danh mục; `short` là dòng gợi ý ở bước chọn gọn. */
export const LOGIN_HINT: Record<PlanId, { provider: string; hint: string; short: string }> = {
  chatgpt: { provider: 'chatgpt', hint: 'Dùng gói Plus hoặc Pro, không cần khoá API', short: 'Plus hoặc Pro' },
  supergrok: { provider: 'supergrok', hint: 'Dùng gói SuperGrok hoặc X Premium, không cần khoá API', short: 'SuperGrok hoặc X Premium' },
  copilot: { provider: 'copilot', hint: 'Dùng gói Copilot, không cần khoá API', short: 'Copilot Pro hoặc Business' },
}
/** CLI hiện ở bước chọn gọn; các CLI còn lại nằm ở danh sách đầy đủ trong Cài đặt. */
const COMPACT_AGENTS: Array<MachineAgentRow['agent']> = ['codex', 'claude']
const COMPACT_KEYS = ['deepseek', 'openrouter']

export interface ProviderCatalogProps {
  /** compact: bước chọn của onboarding. full: danh sách có ô tìm, dùng ở Cài đặt và màn "Hãng khác". */
  mode: 'compact' | 'full'
  /** full: settings giữ tên nhóm của Cài đặt; tim là màn "Hãng khác" của onboarding (ba nhóm trong một khung cuộn). */
  variant?: 'settings' | 'search'
  plans: PlanId[]; agents: MachineAgentRow[]; allowPersonal: boolean; isAdmin: boolean; internalHosts: string[]; connected?: string[]
  onPlan: (plan: PlanId) => void; onAgent: (agent: MachineAgentRow['agent']) => void; onPick: (p: ProviderDef | null) => void
  /** Mở màn tìm: dòng "Gói dùng khoá riêng" và "Hãng khác". */
  onMore?: () => void
}

const ends = (left: string, right: string): ReactNode => <p className="list-head ends"><span>{left}</span><span>{right}</span></p>
const agentState = (rows: MachineAgentRow[], id: MachineAgentRow['agent']) => { const s = agentStage(rows, id); return s === 'found' ? 'Trên máy này' : s === 'nomachine' ? 'Chưa ghép máy' : 'Chưa thấy trên máy' }

export function ProviderCatalog(p: ProviderCatalogProps) {
  return p.mode === 'compact' ? <Compact {...p} /> : <Full {...p} />
}

// localhost là máy chủ aris, không phải máy của người dùng: chỉ admin thêm cho công ty, và khi người vận hành đã mở.
const selfOf = (p: ProviderCatalogProps, match: (x: ProviderDef) => boolean) =>
  (p.isAdmin ? SELF_HOSTED.map(providerById).filter((x): x is ProviderDef => !!x && match(x) && selfHostOpen(x, p.internalHosts)) : [])

function Compact(p: ProviderCatalogProps) {
  const logins = p.plans.flatMap((id) => { const x = providerById(LOGIN_HINT[id].provider); return x ? [{ id, x }] : [] })
  const keys = COMPACT_KEYS.map(providerById).filter((x): x is ProviderDef => !!x)
  return (
    <div className="prov-list">
      {ends('Gói dịch vụ', 'Trả theo tháng')}
      {logins.map(({ id, x }) => <ProviderRow key={id} provider={x} hint={LOGIN_HINT[id].short} onPick={() => p.onPlan(id)} />)}
      <ProviderRow provider={null} icon="key" name="Gói dùng khoá riêng" hint="GLM, Kimi, MiniMax…" onPick={() => p.onMore?.()} />
      {p.allowPersonal && <>
        {ends('Trên máy này', 'CLI đã đăng nhập')}
        {COMPACT_AGENTS.map((id) => <ProviderRow key={id} provider={providerById(AGENTS[id].provider)} name={AGENTS[id].name} hint={`Gói ${AGENTS[id].plan}`} state={agentState(p.agents, id)} onPick={() => p.onAgent(id)} />)}
      </>}
      {ends('Khoá API', 'Trả theo token')}
      {[...keys, ...selfOf(p, () => true)].map((x) => <ProviderRow key={x.id} provider={x} onPick={() => p.onPick(x)} />)}
      <ProviderRow provider={null} icon="server" name="Hãng khác" hint="OpenAI, Anthropic, Gemini…" onPick={() => p.onMore?.()} />
    </div>
  )
}

function Full(p: ProviderCatalogProps) {
  const connected = p.connected ?? []
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const match = (x: ProviderDef) => `${x.label} ${x.hosts.join(' ')}`.toLowerCase().includes(needle)
  const logins = p.plans.flatMap((id) => { const x = providerById(LOGIN_HINT[id].provider); return x && match(x) ? [{ id, x }] : [] })
  const keyPlans = KEY_PLANS.map(providerById).filter((x): x is ProviderDef => !!x && match(x))
  const svc = POPULAR.map(providerById).filter((x): x is ProviderDef => !!x && match(x))
  const self = selfOf(p, match)
  // Ở màn "Hãng khác" tiêu đề nhóm đã nói đây là gói khoá riêng, nên dòng hiện địa chỉ thay vì lặp lại.
  const keyRows = keyPlans.map((x) => <ProviderRow key={x.id} provider={x} hint={p.variant === 'search' ? undefined : 'Dùng khoá riêng của gói'} connected={connected.includes(x.id)} onPick={() => p.onPick(x)} />)
  const svcRows = svc.map((x) => <ProviderRow key={x.id} provider={x} connected={connected.includes(x.id)} onPick={() => p.onPick(x)} />)
  const otherRows = <>{self.map((x) => <ProviderRow key={x.id} provider={x} onPick={() => p.onPick(x)} />)}<ProviderRow provider={null} onPick={() => p.onPick(null)} /></>
  const search = <label className="search-field"><Icon name="search" /><input placeholder="Tìm nhà cung cấp" aria-label="Tìm nhà cung cấp" value={q} onChange={(e) => setQ(e.target.value)} /></label>

  if (p.variant === 'search') {
    return (<>
      {search}
      <div className="prov-list scroll">
        {keyRows.length > 0 && <><p className="list-head">Gói dùng khoá riêng</p>{keyRows}</>}
        {svcRows.length > 0 && <><p className="list-head">Khoá API</p>{svcRows}</>}
        <p className="list-head">Khác</p>{otherRows}
      </div>
    </>)
  }
  // CLI chỉ lọc theo tên, như trước khi tách khối.
  const clis = AGENT_IDS.filter((id) => `${AGENTS[id].name} cli`.toLowerCase().includes(needle))
  return (<>
    {search}
    {logins.length + keyPlans.length > 0 && <div className="prov-list"><p className="list-head">Gói dịch vụ</p>
      {logins.map(({ id, x }) => <ProviderRow key={id} provider={x} hint={LOGIN_HINT[id].hint} onPick={() => p.onPlan(id)} />)}
      {keyRows}
    </div>}
    {p.allowPersonal && clis.length > 0 && <div className="prov-list"><p className="list-head">Trên máy này</p>
      {clis.map((id) => <ProviderRow key={id} provider={providerById(AGENTS[id].provider)} name={AGENTS[id].name} hint={`Dùng gói ${AGENTS[id].plan}`} state={agentState(p.agents, id)} onPick={() => p.onAgent(id)} />)}
    </div>}
    {svc.length > 0 && <div className="prov-list"><p className="list-head">Nhà cung cấp qua API</p>{svcRows}</div>}
    <div className="prov-list"><p className="list-head">{self.length ? 'Tự host trên máy chủ của công ty' : 'Khác'}</p>{otherRows}</div>
  </>)
}
