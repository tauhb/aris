import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { BrandMark } from '../components/BrandMark.tsx'
import { ProviderLogo } from '../components/ProviderLogo.tsx'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { providerById, providerOfCred, type ProviderDef } from '../lib/providers.ts'
import { AGENTS } from '../shell/agentModels.ts'
import { ConnectForm, type ConnectInput } from '../settings/models/ConnectForm.tsx'
import { agentStage, type MachineAgentRow } from '../settings/models/MachineAgent.tsx'
import { PlanConnect, type PlanId } from '../settings/models/PlanConnect.tsx'
import { ProviderCatalog } from '../settings/models/ProviderCatalog.tsx'
import { PairDialog } from '../settings/PairDialog.tsx'

const USE = [['personal', 'Cá nhân'], ['work', 'Công việc'], ['both', 'Cả hai']] as const
const SIZE = [['1', 'Một mình'], ['2-10', '2–10'], ['11-50', '11–50'], ['50+', 'Trên 50']] as const
/** Thời gian chờ bài thử công cụ trước khi bỏ chờ: máy chủ thử tối đa 30 giây mỗi lần, có một lần thử lại. */
const TEST_WAIT_MS = 60_000
const POLL_TEST_MS = 2000
const POLL_AGENT_MS = 5000

type Overview = Awaited<ReturnType<Rpc['models']['overview']>>
type Agent = MachineAgentRow['agent']
type View = 'choose' | 'search' | { plan: PlanId } | { provider: ProviderDef | null } | { agent: Agent } | { credentialId: string }

interface Row { key: string; id: string; tools: boolean | null; hint?: string; pick: { credentialId: string; model: string } | { agent: Agent; computerId: string; model: string } }

/** Trạng thái bài thử công cụ của một model. null chỉ nói "Đang thử" khi nơi gọi biết bài thử còn chạy. */
function ToolState({ tools, pending }: { tools: boolean | null; pending?: boolean }) {
  if (tools === true) return <span className="tool-state ok"><Icon name="check" />Dùng được công cụ</span>
  if (tools === false) return <span className="tool-state warn"><Icon name="warn" />Chỉ trò chuyện</span>
  return pending ? <span className="tool-state quiet">Đang thử</span> : null
}

function ModelRows({ rows, selected, pending, onSelect }: { rows: Row[]; selected: string | undefined; pending?: boolean; onSelect: (key: string) => void }) {
  return (
    <div className="prov-list model-list" role="radiogroup" aria-label="Model">
      {rows.map((r) => (
        <label key={r.key} className="prov-row model-row">
          <input type="radio" name="ob-model" checked={selected === r.key} onChange={() => onSelect(r.key)} />
          <span className="name mono">{r.id}</span>
          {r.hint && <span className="host">{r.hint}</span>}
          <ToolState tools={r.tools} pending={pending} />
        </label>
      ))}
    </div>
  )
}

/** Chọn sẵn model đầu tiên dùng được công cụ; chưa có thì model đầu tiên. Người dùng chọn tay thì giữ lựa chọn đó. */
const defaultKey = (rows: Row[], choice: string | null) => (rows.some((r) => r.key === choice) ? choice ?? undefined : (rows.find((r) => r.tools === true) ?? rows[0])?.key)

const Back = ({ label, onClick }: { label: string; onClick: () => void }) => <button type="button" className="back" onClick={onClick}><Icon name="back" />{label}</button>

/** CLI trên máy của người dùng: chưa ghép máy thì chỉ đường, đã thấy thì chọn model. */
function AgentView({ agent, rows, busy, spaceId, onStart, onPaired }: { agent: Agent; rows: MachineAgentRow[]; busy: boolean; spaceId: string | undefined; onStart: (r: Row) => void; onPaired: () => void }) {
  const rpc = useRpc()
  const { name, install, login } = AGENTS[agent]
  const [choice, setChoice] = useState<string | null>(null)
  const [pairing, setPairing] = useState(false)
  const options: Row[] = rows.filter((m) => m.agent === agent && m.found && m.measured && m.active && m.accountType && !m.policyBlocks)
    .flatMap((m) => m.models.map((x) => ({ key: `${m.computerId}/${x.id}`, id: x.id, tools: null, hint: m.machineName, pick: { agent, computerId: m.computerId, model: x.id } })))
  const recheck = useMutation({ mutationFn: () => Promise.all([...new Set(rows.map((m) => m.computerId))].map((computerId) => rpc.models.machineAgentRefresh({ computerId }))) })
  const sel = defaultKey(options, choice)
  if (options.length) {
    return (<>
      <p className="sub">Chọn model Aris sẽ chạy trên máy của bạn.</p>
      <ModelRows rows={options} selected={sel} onSelect={setChoice} />
      <button type="button" className="btn-primary full" disabled={busy} onClick={() => { const r = options.find((o) => o.key === sel); if (r) onStart(r) }}>Bắt đầu</button>
    </>)
  }
  if (agentStage(rows, agent) === 'nomachine') {
    return (<>
      <div className="cli-empty">
        <Icon name="monitor" />
        <b>Chưa ghép máy nào</b>
        <span>Cài app aris trên máy tính có {name}, rồi ghép với tài khoản này.</span>
      </div>
      <button type="button" className="btn-primary full" disabled={!spaceId} onClick={() => setPairing(true)}>Ghép máy</button>
      <a className="text-act cli-link" href="/api/hand/download/darwin/arm64">Tải app aris</a>
      {pairing && spaceId && <PairDialog spaceId={spaceId} canDevice canRemote={false} knownIds={[]} onClose={() => { setPairing(false); onPaired() }} />}
    </>)
  }
  return (<>
    <div className="cli-empty">
      <Icon name="monitor" />
      <b>Chưa dùng được {name} trên máy này</b>
      <span>Cài {name}, rồi đăng nhập gói của bạn.</span>
      <code className="plan-cmd">{install}</code>
      <code className="plan-cmd">{login}</code>
    </div>
    <button type="button" className="btn-primary full" disabled={recheck.isPending} onClick={() => recheck.mutate()}>Kiểm tra lại</button>
  </>)
}

export function Onboarding({ onDone }: { onDone: (botId: string) => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [step, setStep] = useState<1 | 2>(1)
  const [use, setUse] = useState<'personal' | 'work' | 'both' | null>(null)
  const [size, setSize] = useState<'1' | '2-10' | '11-50' | '50+' | null>(null)
  const [focus, setFocus] = useState('')
  const [view, setView] = useState<View>('choose')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [testUntil, setTestUntil] = useState(0)
  const [choice, setChoice] = useState<string | null>(null)
  const [useOwnKey, setUseOwnKey] = useState(false)

  const resultId = typeof view === 'object' && 'credentialId' in view ? view.credentialId : null
  const inAgent = typeof view === 'object' && 'agent' in view
  const ov = useQuery({
    queryKey: ['models', 'overview'], queryFn: () => rpc.models.overview(), enabled: step === 2,
    // Màn kết quả hỏi lại tới khi bài thử xong (tối đa một phút); màn CLI hỏi lại để thấy máy vừa ghép.
    refetchInterval: (q) => {
      if (inAgent) return POLL_AGENT_MS
      if (!resultId) return false
      const c = q.state.data?.credentials.find((x) => x.id === resultId)
      return (!c || c.models.some((m) => m.tools === null)) && Date.now() < testUntil ? POLL_TEST_MS : false
    },
  })
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list(), enabled: step === 2 })
  const personalSpace = spaces.data?.find((s) => s.isPersonal)?.id
  const data: Overview | undefined = ov.data
  const canAddOrg = !!data?.canManageOrg, allowPersonal = !!data?.allowPersonal
  const companyRows: Row[] = (data?.credentials ?? []).filter((c) => c.scope === 'org')
    .flatMap((c) => c.models.map((m) => ({ key: `${c.id}/${m.id}`, id: m.id, tools: m.tools, hint: c.label, pick: { credentialId: c.id, model: m.id } })))

  const go = (v: View) => { setView(v); setError(null); setChoice(null) }
  const toResult = (credentialId: string) => {
    void qc.invalidateQueries({ queryKey: ['models', 'overview'] })
    setTestUntil(Date.now() + TEST_WAIT_MS)
    go({ credentialId })
  }

  async function start(r: Row) {
    setBusy(true); setError(null)
    try { onDone((await rpc.onboarding.finish(r.pick)).botId) }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  async function connect(v: ConnectInput) {
    setBusy(true); setError(null)
    try {
      // Phạm vi gửi tường minh, không để server đoán theo vai trò: "Dùng gói hay khoá của tôi" luôn là riêng;
      // chỉ khi công ty chưa có model nào và người này là admin thì khoá mới thành của công ty.
      const scope = useOwnKey || companyRows.length > 0 || !canAddOrg ? 'personal' as const : 'org' as const
      toResult((await rpc.models.connect({ ...v, scope })).id)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  const catalog = (mode: 'compact' | 'full') => (
    <ProviderCatalog mode={mode} variant="search" plans={mode === 'compact' ? data?.plans ?? [] : []} agents={data?.machineAgents ?? []} allowPersonal={mode === 'compact' && allowPersonal}
      isAdmin={canAddOrg} internalHosts={data?.internalHosts ?? []} onPlan={(plan) => go({ plan })} onAgent={(agent) => go({ agent })} onPick={(provider) => go({ provider })} onMore={() => go('search')} />
  )

  const company = companyRows.length > 0 && !useOwnKey
  const resultCred = resultId ? data?.credentials.find((c) => c.id === resultId) : undefined
  const resultRows: Row[] = resultCred ? resultCred.models.map((m) => ({ key: m.id, id: m.id, tools: m.tools, pick: { credentialId: resultCred.id, model: m.id } })) : []
  const resultSel = defaultKey(resultRows, choice)
  // Các màn con có nút quay lại ở đầu thay cho dòng thương hiệu.
  const showBrand = step === 1 || view === 'choose' || resultId !== null

  return (
    <main className="auth"><div className={step === 2 ? 'auth-card wide' : 'auth-card'}>
      {showBrand && <div className="brand-row"><BrandMark size={28} /><span className="word">Aris</span></div>}
      {step === 1 ? (
        <>
          <div><h1>Chào mừng đến với aris</h1><p className="sub">Ba câu ngắn để Aris hiểu bạn cần gì.</p></div>
          <div className="field"><span>Dùng cho</span><fieldset className="seg" aria-label="Dùng cho">
            {USE.map(([v, l]) => <button key={v} type="button" aria-pressed={use === v} onClick={() => setUse(v)}>{l}</button>)}</fieldset></div>
          <div className="field"><span>Đội ngũ (số người)</span><fieldset className="seg" aria-label="Đội ngũ">
            {SIZE.map(([v, l]) => <button key={v} type="button" aria-pressed={size === v} onClick={() => setSize(v)}>{l}</button>)}</fieldset></div>
          <div className="field"><label htmlFor="ob-focus">Muốn giao việc gì trước?</label>
            <input id="ob-focus" maxLength={200} value={focus} onChange={(e) => setFocus(e.target.value)} /></div>
          <button type="button" className="btn-primary full" disabled={!use || !size}
            onClick={async () => { await rpc.onboarding.survey({ use: use!, teamSize: size!, focus: focus.trim() }); setStep(2) }}>Tiếp tục</button>
        </>
      ) : ov.isPending ? <p className="sub">Đang tải…</p> : ov.isError && !ov.data ? (
        <div><h1>Kết nối model</h1><p className="form-error" role="alert">Không tải được danh sách model. Kiểm tra mạng rồi thử lại.</p>
          <button type="button" className="btn-primary full" onClick={() => void ov.refetch()}>Thử lại</button></div>
      ) : company && view === 'choose' ? (
        <>
          <div><h1>Chọn model cho Aris</h1><p className="sub">Công ty đã có sẵn các model này, bạn không cần nhập khoá.</p></div>
          <ModelRows rows={companyRows} selected={defaultKey(companyRows, choice)} onSelect={setChoice} />
          {error && <p className="form-error" role="alert">{error}</p>}
          <button type="button" className="btn-primary full" disabled={busy} onClick={() => { const r = companyRows.find((x) => x.key === defaultKey(companyRows, choice)); if (r) void start(r) }}>Bắt đầu</button>
          {allowPersonal && <button type="button" className="text-act" onClick={() => { setUseOwnKey(true); go('choose') }}>Dùng gói hay khoá của tôi</button>}
        </>
      ) : !canAddOrg && !allowPersonal ? (
        <div><h1>Chưa có model</h1><p className="sub">Công ty chưa thêm model nào và đang tắt nhà cung cấp riêng. Hãy nhờ admin thêm model, aris sẽ dùng được ngay sau đó.</p></div>
      ) : view === 'choose' ? (
        <>
          <div><h1>Kết nối model</h1><p className="sub">Chọn nơi bot của bạn chạy.</p></div>
          {catalog('compact')}
        </>
      ) : view === 'search' ? (
        <>
          <Back label="Kết nối model" onClick={() => go('choose')} />
          <h1>Hãng khác</h1>
          {catalog('full')}
        </>
      ) : 'plan' in view ? (
        <PlanConnect key={view.plan} plan={view.plan} isAdmin={canAddOrg} allowPersonal={allowPersonal} backLabel="Kết nối model" onBack={() => go('choose')} onDone={toResult} />
      ) : 'provider' in view ? (
        <>
          <Back label="Kết nối model" onClick={() => go('choose')} />
          <h1 className="title-logo"><ProviderLogo provider={view.provider} />{view.provider?.label ?? 'Server tương thích OpenAI'}</h1>
          <ConnectForm key={view.provider?.id ?? 'custom'} provider={view.provider} busy={busy} error={error} fullSubmit
            submitLabel={() => 'Kết nối và bắt đầu'} onSubmit={(v) => void connect(v)} />
        </>
      ) : 'agent' in view ? (
        <>
          <Back label="Kết nối model" onClick={() => go('choose')} />
          <h1 className="title-logo"><ProviderLogo provider={providerById(AGENTS[view.agent].provider)} />{AGENTS[view.agent].name}</h1>
          <AgentView key={view.agent} agent={view.agent} rows={data?.machineAgents ?? []} busy={busy} spaceId={personalSpace} onStart={(r) => void start(r)}
            onPaired={() => void qc.invalidateQueries({ queryKey: ['models', 'overview'] })} />
          {error && <p className="form-error" role="alert">{error}</p>}
        </>
      ) : (
        <>
          <div>
            <h1>Chọn model cho Aris</h1>
            {resultCred && <p className="src-line"><ProviderLogo provider={providerOfCred(resultCred)} />{resultCred.label}</p>}
          </div>
          <ModelRows rows={resultRows} selected={resultSel} pending={Date.now() < testUntil} onSelect={setChoice} />
          {resultRows.length > 0 && resultRows.every((r) => r.tools === false) && (
            <p className="finding warn"><span className="dot" /><span>Không model nào ở đây gọi được công cụ. Aris vẫn trò chuyện được, nhưng chưa làm được việc cần công cụ.</span></p>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <button type="button" className="btn-primary full" disabled={busy || !resultRows.length} onClick={() => { const r = resultRows.find((x) => x.key === resultSel); if (r) void start(r) }}>Bắt đầu</button>
        </>
      )}
    </div></main>
  )
}
