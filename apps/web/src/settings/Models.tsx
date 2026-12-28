import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { isDeepseekBaseUrl } from '@aris/contracts'
import { KB_EMBEDDING_KEY, KbEmbeddingCard } from '../admin/KbEmbeddingCard.tsx'
import { errText } from '../kb/types.ts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { ProviderLogo } from '../components/ProviderLogo.tsx'
import { fmtUntil } from '../lib/time.ts'
import { usePopover } from '../lib/usePopover.ts'
import { useRpc } from '../lib/rpc.ts'
import { planLabel, providerOfCred, SELF_HOSTED, type ProviderDef } from '../lib/providers.ts'
import { PlanConnect, type PlanId } from './models/PlanConnect.tsx'
import { ConnectForm, type ConnectInput } from './models/ConnectForm.tsx'
import { EditForm, type EditInput } from './models/EditForm.tsx'
import { byAgent } from '../shell/agentModels.ts'
import { AgentGuide, CodexLogin, Collapsible, MachineAgentCard, type MachineAgentRow } from './models/MachineAgent.tsx'
import { Head, ScopePicker, type Scope } from './models/Parts.tsx'
import { ProviderCatalog } from './models/ProviderCatalog.tsx'

type View = { kind: 'list' } | { kind: 'catalog' } | { kind: 'plan'; plan: PlanId } | { kind: 'agent-guide'; agent: MachineAgentRow['agent'] } | { kind: 'codex-login'; computerId: string } | { kind: 'form'; provider: ProviderDef | null } | { kind: 'edit'; cred: OverviewCred }
const fmt = (n: number) => n.toLocaleString('vi-VN')
const monthName = () => `tháng ${new Date().getMonth() + 1}`
/** Giờ reset tính bằng giây; đã qua thì không nói. */
const weekReset = (at: number) => (at * 1000 > Date.now() ? `, đặt lại ${new Date(at * 1000).toLocaleDateString('vi-VN', { weekday: 'long' }).replace(/^T/, 't')}` : '')
const timeOf = (d: Date | null) => (d ? new Date(d).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '')

function CredMenu({ label, onEdit, onCheck, onRemove }: { label: string; onEdit?: () => void; onCheck: () => void; onRemove: () => void }) {
  const pop = usePopover()
  return (
    <div className="fallback-wrap" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label={`Thao tác với ${label}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="menu" role="menu">
          {onEdit && <button type="button" role="menuitem" onClick={() => { onEdit(); pop.setOpen(false) }}><span>Sửa khoá và model</span></button>}
          <button type="button" role="menuitem" onClick={() => { onCheck(); pop.setOpen(false) }}><span>Kiểm tra kết nối</span></button>
          <button type="button" role="menuitem" className="menu-none" onClick={() => { onRemove(); pop.setOpen(false) }}><span>Xoá nhà cung cấp</span></button>
        </div>
      )}
    </div>
  )
}

type Overview = Awaited<ReturnType<ReturnType<typeof useRpc>['models']['overview']>>
type OverviewCred = Overview['credentials'][number]

/** Hỏi trước khi đổi hay bỏ model embedding của khoá đang dùng cho Kho đã có đoạn: Kho sẽ bỏ model, quản trị chọn lại ở thẻ Kho. */
function KbKeyConfirm({ chunks, busy, error, onOk, onClose }: { chunks: number; busy: boolean; error: string | null; onOk(): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const id = useId()
  const { requestClose } = useDialogTrap(box, { onClose, busy })
  useEffect(() => { keep.current?.focus() }, [])
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="cmp-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-h`} aria-describedby={`${id}-b`}>
        <h2 id={`${id}-h`}>Đổi model embedding của khoá?</h2>
        <p id={`${id}-b`} className="muted">Khoá này đang là model embedding của Kho kiến thức ({chunks.toLocaleString('vi-VN')} đoạn). Đổi thì Kho bỏ model và chỉ tìm theo từ khoá cho tới khi anh chọn lại ở thẻ "Kho kiến thức dùng" (chọn lại sẽ kiểm 1.024 chiều và nạp lại các đoạn).</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="cmp-dacts">
          <button ref={keep} type="button" className="cmp-btn" onClick={onClose}>Giữ model cũ</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={onOk}>Đổi model</button>
        </div>
      </div>
    </div>
  )
}

/** Dòng "Model embedding" của khoá API (NC6): DeepSeek không có embedding; khoá khác nhập tên model rồi Lưu (models.setEmbedding). */
function EmbeddingLine({ c }: { c: OverviewCred }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const id = useId()
  const [text, setText] = useState(c.embeddingModel ?? '')
  const [saved, setSaved] = useState(false)
  const [asking, setAsking] = useState(false)
  // Khoá công ty (quản trị): biết khoá có đang là model của Kho và Kho đã có bao nhiêu đoạn.
  const kb = useQuery({ queryKey: KB_EMBEDDING_KEY, queryFn: () => rpc.admin.kbEmbedding.get({}), enabled: c.scope === 'org' && c.canManage && c.authKind === 'api_key' })
  const save = useMutation({
    mutationFn: (embeddingModel: string | null) => rpc.models.setEmbedding({ credentialId: c.id, embeddingModel }),
    onMutate: () => setSaved(false),
    onSuccess: () => { setSaved(true); setAsking(false); void qc.invalidateQueries({ queryKey: ['models'] }); void qc.invalidateQueries({ queryKey: KB_EMBEDDING_KEY }) },
  })
  const usedByKb = !!kb.data?.ref?.startsWith(`${c.id}/`) && kb.data.chunks > 0
  if (c.baseUrl && isDeepseekBaseUrl(c.baseUrl)) return <p className="emb-line"><span>Model embedding</span><span className="none">Nhà cung cấp này không có embedding</span></p>
  if (!c.canManage) return c.embeddingModel ? <p className="emb-line"><span>Model embedding</span><span className="mono">{c.embeddingModel}</span></p> : null
  const next = text.trim()
  return (
    <div className="emb-line">
      <label htmlFor={`${id}-e`}>Model embedding</label>
      <input id={`${id}-e`} value={text} maxLength={200} placeholder="Ví dụ: text-embedding-3-small" spellCheck={false} autoComplete="off" onChange={(e) => { setText(e.target.value); setSaved(false) }} />
      <button type="button" className="ghost" disabled={save.isPending || next === (c.embeddingModel ?? '')} onClick={() => { save.reset(); if (usedByKb) setAsking(true); else save.mutate(next || null) }}>Lưu</button>
      {saved && <span className="saved" role="status">Đã lưu</span>}
      {save.isError && !asking && <span className="form-error small" role="alert">{errText(save.error)}</span>}
      {asking && kb.data && <KbKeyConfirm chunks={kb.data.chunks} busy={save.isPending} error={save.error ? errText(save.error) : null}
        onOk={() => save.mutate(next || null)} onClose={() => { save.reset(); setAsking(false) }} />}
    </div>
  )
}

function ProvCard({ c, checking, onEdit, onCheck, onRemove, onRelogin }: { c: OverviewCred; /** Đang kiểm lại nhà cung cấp này. */ checking?: boolean; onEdit: () => void; onCheck: () => void; onRemove: () => void; onRelogin: () => void }) {
  const off = !c.active
  const plan = c.authKind !== 'api_key'
  const expired = plan && !off && c.status === 'down'
  const scope = c.scope === 'org' ? 'Công ty' : 'Cá nhân'
  const sub = plan ? `${planLabel(c.planOwnerName, c.label)} · ${scope}` : c.baseUrl ? `${c.baseUrl}${c.keyHint ? ` · khoá …${c.keyHint}` : ''} · ${scope}` : 'Do công ty cung cấp'
  return (
    <Collapsible title={c.label} logo={<ProviderLogo provider={providerOfCred(c)} />} sub={sub} off={off} actions={<>
      {expired && c.canManage && <button type="button" className="ghost" onClick={onRelogin}>Đăng nhập lại</button>}
      {/* Bản vẽ ket-noi models-*: nút Kiểm lại hiện ngay ở đầu thẻ, thử lại kết nối và khả năng gọi công cụ của từng model. */}
      {c.canManage && !off && !expired && <button type="button" className="ghost" disabled={checking} onClick={onCheck}>{checking ? 'Đang kiểm…' : 'Kiểm lại'}</button>}
      {off ? <span className="tag warn">Công ty đã tắt</span> : expired ? <span className="tag neg">Hết phiên đăng nhập</span> : c.restUntil && c.restKind === 'limit' ? <span className="tag warn">Hết lượt tới {fmtUntil(c.restUntil)}</span> : c.status === 'ok' ? <span className="tag pos">Hoạt động</span> : c.status === 'down' ? <span className="tag neg">Không phản hồi</span> : <span className="tag">Chưa kiểm tra</span>}
      {c.canManage && <CredMenu label={c.label} onEdit={plan || off ? undefined : onEdit} onCheck={onCheck} onRemove={onRemove} />}
    </>}>
      {plan && !expired && c.planUsage && (
        <p className="plan-usage"><span>5 giờ: đã dùng {c.planUsage.shortPercent}%</span><span>Tuần: đã dùng {c.planUsage.weekPercent}%{weekReset(c.planUsage.weekResetAt)}</span>{c.nearLimit && <span className="near">Gần hết</span>}</p>
      )}
      <table className={c.canManage ? 'models-table' : 'models-table ro'}>
        <thead><tr><th>Model</th><th>{c.canManage ? 'Bot đang dùng' : 'Bot của bạn'}</th>{c.canManage && <th className="num">Token {monthName()}</th>}</tr></thead>
        <tbody>{c.models.map((m) => (
          <tr key={m.id}>
            <td className="id">{m.id}{m.tools !== null && (m.tools
              ? <span className="tools-ok"><Icon name="check" />Dùng được công cụ</span>
              : <span className="tools-bad"><Icon name="warn" />Chỉ trò chuyện</span>)}</td>
            <td>{m.bots.length
              ? <span className="bots">{m.bots.map((b) => <Mascot key={b.id} id={b.mascot} size={18} />)}<span>{m.bots.map((b) => b.name).join(', ')}</span>{m.fallbackBotCount > 0 && <span className="spare">· dự phòng cho {m.fallbackBotCount} bot</span>}</span>
              : m.fallbackBotCount > 0 ? <span className="spare">Dự phòng cho {m.fallbackBotCount} bot</span> : <span className="none" style={{ color: 'var(--faint)' }}>—</span>}</td>
            {c.canManage && <td className="num">{fmt(m.tokensThisMonth)}</td>}
          </tr>
        ))}</tbody>
      </table>
      {!plan && <EmbeddingLine c={c} />}
    </Collapsible>
  )
}

function Confirm({ title, children, action, busy, error, onCancel, onConfirm }: { title: string; children: ReactNode; action: string; busy: boolean; error: string | null; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="cmp-overlay">
      <div className="cmp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="mdl-h">
        <h2 id="mdl-h">{title}</h2>
        {children}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="cmp-dacts">
          <button type="button" className="cmp-btn" disabled={busy} onClick={onCancel}>Huỷ</button>
          <button type="button" className="btn-danger" disabled={busy} onClick={onConfirm}>{action}</button>
        </div>
      </div>
    </div>
  )
}

function ModelsList({ onAdd, onEdit, onRelogin, onCodexLogin, onMachines, onClose, onUsage }: { onAdd: () => void; onEdit: (c: OverviewCred) => void; onRelogin: (plan: PlanId) => void; onCodexLogin: (computerId: string) => void; onMachines?: () => void; onClose?: () => void; onUsage?: () => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const ov = useQuery({ queryKey: ['models', 'overview'], queryFn: () => rpc.models.overview() })
  const [note, setNote] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'policy' } | { kind: 'remove'; id: string; label: string; ownerName: string | null; botCount: number; botsLosingAll: number } | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['models'] })
  const check = useMutation({ mutationFn: (id: string) => rpc.models.check({ credentialId: id }), onSuccess: (r) => { setNote(r.ok ? null : r.message); void refresh() } })
  // Lỗi khi xoá từ hộp thoại hiện ngay trong hộp thoại; xoá thẳng từ menu thì hiện ở dòng báo của màn.
  const remove = useMutation({ mutationFn: (v: { id: string; detach?: boolean }) => rpc.models.remove(v.detach ? { credentialId: v.id, detach: true } : { credentialId: v.id }), onSuccess: () => { setNote(null); setDialog(null); void refresh() }, onError: (e, v) => { if (!v.detach) setNote((e as Error).message) } })
  const policy = useMutation({ mutationFn: (allow: boolean) => rpc.models.setPersonalPolicy({ allow }), onSuccess: () => { setDialog(null); void refresh() } })

  if (ov.isPending || !ov.data) return <section className="models-view"><Head title="Models" />{ov.isPending && <p className="kn-empty">Đang tải…</p>}</section>
  const { credentials: creds, others, allowPersonal, canManageOrg, personalOffBots: personalBots, plans: openPlans, machineAgents } = ov.data
  const org = creds.filter((c) => c.scope === 'org')
  const mine = creds.filter((c) => c.scope === 'personal')
  const orgModels = org.flatMap((c) => c.models).length, mineModels = mine.flatMap((c) => c.models).length
  const down = org.concat(mine).filter((c) => c.active && c.canManage && c.status === 'down' && c.authKind === 'api_key')
  const stopped = allowPersonal ? [] : mine.flatMap((c) => c.models.flatMap((m) => m.bots.map((b) => b.name)))
  const personalCount = others.length + mine.length
  const personalOwners = new Set(others.map((o) => o.ownerName)).size + (mine.length ? 1 : 0)
  const add = (canManageOrg || allowPersonal) && <button type="button" className="btn-primary" onClick={onAdd}><Icon name="plus" />Thêm nhà cung cấp</button>
  const card = (c: OverviewCred) => <ProvCard key={c.id} c={c} checking={check.isPending && check.variables === c.id} onEdit={() => onEdit(c)} onRelogin={() => { if (c.authKind !== 'api_key') onRelogin(c.authKind) }} onCheck={() => check.mutate(c.id)} onRemove={() => (c.scope === 'org' && c.botCount > 0 ? setDialog({ kind: 'remove', id: c.id, label: c.label, ownerName: null, botCount: c.botCount, botsLosingAll: c.botsLosingAll }) : remove.mutate({ id: c.id }))} />
  const isPlan = (c: OverviewCred) => c.authKind !== 'api_key' || !!providerOfCred(c)?.planPath
  const plans = creds.filter(isPlan)
  const apis = creds.filter((c) => !isPlan(c))
  const agents = machineAgents.filter((m) => m.found).sort(byAgent)
  const machineCount = new Set(agents.map((m) => m.computerId)).size
  const group = (title: string, hint: string, body: ReactNode) => (
    <div className="models-group">
      <div className="group-head"><h3>{title}</h3><span>{hint}</span></div>
      {body}
    </div>
  )
  const groupPlans = group('Gói dịch vụ', 'Trả theo tháng, không tính theo token',
    plans.length ? plans.map(card) : <p className="group-empty">Chưa kết nối gói nào.</p>)
  const groupMachine = group('Trên máy này', `Chỉ bot của bạn trong space Cá nhân${machineCount > 1 ? ` · ${machineCount} máy` : ''}`,
    agents.length ? agents.map((m) => <MachineAgentCard key={`${m.agent}/${m.computerId}`} m={m} many={machineCount > 1} onLogin={() => onCodexLogin(m.computerId)} />)
      : !allowPersonal ? <p className="group-empty">Công ty đang tắt nhà cung cấp riêng.</p>
      : !machineAgents.length ? <p className="group-empty act"><span>Chưa ghép máy nào. Ghép xong, Aris tự tìm CLI trên máy đó.</span><button type="button" className="text-act" onClick={onMachines}>Ghép máy</button></p>
      : <p className="group-empty act"><span>Chưa thấy CLI nào trên máy đã ghép. Cài xong thì thẻ tự hiện ở đây.</span><button type="button" className="text-act" onClick={onAdd}>Xem cách cài</button></p>)
  const groupApi = group('Nhà cung cấp qua API', 'Dùng khoá API, trả tiền theo token',
    apis.length ? apis.map(card) : <p className="group-empty">{canManageOrg || allowPersonal ? 'Chưa có nhà cung cấp nào.' : 'Công ty chưa có nhà cung cấp nào. Admin sẽ thêm cho cả công ty.'}</p>)
  return (
    <section className="models-view">
      <Head title="Models" sum={<>{canManageOrg ? `${orgModels} model của công ty · ${others.length} nhà cung cấp riêng của thành viên` : `${orgModels} model của công ty · ${mineModels} model của bạn`}{onUsage && <> · <button type="button" className="text-act" onClick={onUsage}>Xem Usage</button></>}</>} action={add} />
      {canManageOrg && <KbEmbeddingCard compact />}
      {!allowPersonal && !canManageOrg && (
        <p className="finding warn"><span className="dot" />
          <span><b>Công ty đã tắt nhà cung cấp riêng.</b> {mine.length ? `${stopped.length ? `${stopped.join(', ')} chạy tiếp bằng model còn lại trong chuỗi, không còn model nào thì báo lỗi. ` : ''}Khoá vẫn được giữ, công ty bật lại là chạy tiếp.` : 'Bạn dùng các model của công ty bên dưới.'}</span>
          {stopped.length > 0 && onClose && <button type="button" className="text-act" onClick={onClose}>Đổi model</button>}
        </p>
      )}
      {down.map((c) => (
        <p key={c.id} className="finding"><span className="dot" />
          <span><b>{c.label} không phản hồi từ {timeOf(c.checkedAt)}.</b> Bot không có model dự phòng sẽ báo lỗi cho tới khi kết nối lại.</span>
          <button type="button" className="text-act" onClick={() => check.mutate(c.id)}>Kiểm tra lại</button>
        </p>
      ))}
      {note && <p className="form-error" role="alert">{note}</p>}
      {canManageOrg && (
        <div className="switch-row policy-row">
          <span className="t" id="pol-t">Cho phép thành viên thêm nhà cung cấp riêng</span>
          <span className="d">{allowPersonal ? 'Mỗi người dùng khoá của mình cho bot trong space Cá nhân. Admin không xem được khoá.' : 'Đang tắt. Nhà cung cấp riêng đã có ngừng dùng, khoá vẫn được giữ.'}</span>
          <input type="checkbox" className="switch" role="switch" aria-checked={allowPersonal} aria-labelledby="pol-t" checked={allowPersonal} disabled={policy.isPending}
            onChange={(e) => { if (e.target.checked) policy.mutate(true); else setDialog({ kind: 'policy' }) }} />
        </div>
      )}
      {groupPlans}
      {groupMachine}
      {groupApi}
      {canManageOrg && (
        <div className="models-group">
          <div className="group-head"><h3>Của thành viên</h3><span>Không xem được URL và khoá</span></div>
          {others.length ? (
            <div className="member-list">{others.map((o) => (
              <div key={o.id} className="member-row">
                <ProviderLogo provider={providerOfCred({ baseUrl: null, label: o.label })} />
                <div className="who"><b>{o.ownerName} · {o.label}</b><small>{o.modelCount} model · {o.botCount} bot{allowPersonal ? '' : ' · đang ngừng dùng'}</small></div>
                <button type="button" className="text-act" aria-label={`Xoá ${o.label} của ${o.ownerName}`} onClick={() => { remove.reset(); setDialog({ kind: 'remove', ...o }) }}>Xoá</button>
              </div>
            ))}</div>
          ) : <p className="group-empty">Chưa thành viên nào thêm nhà cung cấp riêng.</p>}
        </div>
      )}
      {dialog?.kind === 'policy' && (
        <Confirm title="Tắt nhà cung cấp riêng?" action="Tắt" busy={policy.isPending} error={policy.error ? (policy.error as Error).message : null} onCancel={() => setDialog(null)} onConfirm={() => policy.mutate(false)}>
          <p className="muted">{personalCount} nhà cung cấp của {personalOwners} người ngừng dùng ngay. {personalBots} bot sẽ báo lỗi cho tới khi chủ bot đổi sang model của công ty.</p>
          <p className="muted">Không có gì bị xoá. Bật lại thì các bot này chạy tiếp, không phải nhập lại khoá.</p>
        </Confirm>
      )}
      {dialog?.kind === 'remove' && (
        <Confirm title={dialog.ownerName ? `Xoá ${dialog.label} của ${dialog.ownerName}?` : `Xoá ${dialog.label}?`} action="Xoá" busy={remove.isPending} error={remove.error ? (remove.error as Error).message : null}
          onCancel={() => { remove.reset(); setDialog(null) }} onConfirm={() => remove.mutate(dialog.ownerName ? { id: dialog.id } : { id: dialog.id, detach: true })}>
          <p className="muted">{!dialog.botCount ? 'Chưa có bot nào dùng nhà cung cấp này.' : dialog.botsLosingAll ? `${dialog.botCount} bot có model này trong chuỗi. ${dialog.botsLosingAll} bot trong số đó sẽ không còn model nào và báo lỗi cho tới khi chọn model khác.` : `${dialog.botCount} bot có model này trong chuỗi và chạy tiếp bằng model còn lại.`}</p>
          <p className="muted">{dialog.ownerName ? `${dialog.ownerName} sẽ nhận thông báo và có thể thêm lại nếu công ty còn cho phép.` : 'Chủ các bot này sẽ nhận thông báo trong cuộc trò chuyện của bot.'}</p>
        </Confirm>
      )}
    </section>
  )
}

function Catalog({ connected, isAdmin, internalHosts, plans, allowPersonal, agents, onBack, onPick, onPlan, onAgent }: {
  connected: string[]; isAdmin: boolean; internalHosts: string[]; plans: PlanId[]; allowPersonal: boolean; agents: MachineAgentRow[]; onBack: () => void; onPick: (p: ProviderDef | null) => void; onPlan: (plan: PlanId) => void; onAgent: (agent: MachineAgentRow['agent']) => void
}) {
  return (
    <section className="models-view">
      <Head title={isAdmin ? 'Thêm nhà cung cấp' : 'Thêm nhà cung cấp của bạn'} sum="Khoá được mã hoá trên máy chủ của công ty, bot không bao giờ thấy khoá." back={{ label: 'Models', onClick: onBack }} />
      <ProviderCatalog mode="full" plans={plans} agents={agents} allowPersonal={allowPersonal} isAdmin={isAdmin} internalHosts={internalHosts} connected={connected} onPlan={onPlan} onAgent={onAgent} onPick={onPick} />
    </section>
  )
}

export function Models({ onClose, onUsage, onMachines }: { onClose?: () => void; onUsage?: () => void; onMachines?: () => void } = {}) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [view, setView] = useState<View>({ kind: 'list' })
  const [chosenScope, setScope] = useState<Scope | null>(null)
  const list = useQuery({ queryKey: ['models'], queryFn: () => rpc.models.list() })
  const ov = useQuery({ queryKey: ['models', 'overview'], queryFn: () => rpc.models.overview() })
  const connect = useMutation({
    mutationFn: (v: ConnectInput) => rpc.models.connect(v),
    onSuccess: () => { setView({ kind: 'list' }); void qc.invalidateQueries({ queryKey: ['models'] }) },
  })
  const [removal, setRemoval] = useState<{ input: EditInput; warning: string } | null>(null)
  const update = useMutation({
    mutationFn: (v: EditInput & { detach?: boolean }) => rpc.models.update(v),
    onSuccess: () => { setRemoval(null); setView({ kind: 'list' }); void qc.invalidateQueries({ queryKey: ['models'] }) },
    // Máy chủ đếm cả bot người sửa không thấy, nên câu hỏi trước khi bỏ model lấy từ máy chủ.
    onError: (e, v) => { if (!v.detach && (e as { code?: string }).code === 'PRECONDITION_FAILED') setRemoval({ input: v, warning: errText(e) }); if ((e as { code?: string }).code === 'CONFLICT') void qc.invalidateQueries({ queryKey: ['models'] }) },
  })
  const isAdmin = !!ov.data?.canManageOrg, allowPersonal = !!ov.data?.allowPersonal
  if (view.kind === 'catalog') {
    const connected = (list.data ?? []).map((c) => providerOfCred(c)?.id).filter((x): x is string => !!x)
    return <Catalog connected={connected} isAdmin={isAdmin} internalHosts={ov.data?.internalHosts ?? []} plans={ov.data?.plans ?? []} allowPersonal={allowPersonal} agents={ov.data?.machineAgents ?? []} onPlan={(plan) => setView({ kind: 'plan', plan })} onAgent={(agent) => setView({ kind: 'agent-guide', agent })}
      onBack={() => setView({ kind: 'list' })} onPick={(p) => { connect.reset(); setScope(null); setView({ kind: 'form', provider: p }) }} />
  }
  if (view.kind === 'plan') {
    return <PlanConnect key={view.plan} plan={view.plan} isAdmin={isAdmin} allowPersonal={allowPersonal} onBack={() => setView({ kind: 'catalog' })} onDone={() => setView({ kind: 'list' })} />
  }
  if (view.kind === 'agent-guide') {
    return <AgentGuide agent={view.agent} rows={ov.data?.machineAgents ?? []} onBack={() => setView({ kind: 'catalog' })} onList={() => setView({ kind: 'list' })} onMachines={onMachines} />
  }
  if (view.kind === 'codex-login') {
    return <CodexLogin computerId={view.computerId} onBack={() => { void qc.invalidateQueries({ queryKey: ['models'] }); setView({ kind: 'list' }) }} />
  }
  if (view.kind === 'form') {
    // localhost là máy chủ aris, không phải máy của người dùng: server tự host chỉ thêm cho công ty.
    const selfHosted = !!view.provider && SELF_HOSTED.includes(view.provider.id)
    const scope: Scope | null = !isAdmin ? 'personal' : selfHosted || !allowPersonal ? 'org' : chosenScope
    return (
      <section className="models-view">
        <Head title={<span className="title-logo"><ProviderLogo provider={view.provider} />{view.provider?.label ?? 'Server tương thích OpenAI'}</span>}
          back={{ label: 'Nhà cung cấp', onClick: () => setView({ kind: 'catalog' }) }} />
        <ConnectForm provider={view.provider} busy={connect.isPending} error={connect.error ? (connect.error as Error).message : null}
          afterModels={!isAdmin ? <p className="scope-note">Chỉ bot trong space Cá nhân của bạn dùng được. Admin không xem được khoá.</p>
            : selfHosted ? <p className="scope-note">Cho cả công ty: server này chạy trên máy chủ của công ty, mọi bot chọn được.</p>
            : <ScopePicker scope={scope} allowPersonal={allowPersonal} orgNote="Công ty trả tiền." onScope={setScope} />}
          blocked={!scope}
          submitLabel={(n) => (n ? `Thêm ${n} model` : "Thêm model")} onCancel={() => setView({ kind: 'list' })} onSubmit={(v) => { if (scope) connect.mutate({ ...v, scope }) }} />
      </section>
    )
  }
  if (view.kind === 'edit') {
    const { cred } = view
    const message = update.error ? errText(update.error) : null
    return (
      <section className="models-view">
        <Head title={<span className="title-logo"><ProviderLogo provider={providerOfCred(cred)} />{cred.label}</span>} sum="Bot không phải cài lại, câu trả lời đang dở vẫn chạy tiếp." back={{ label: 'Models', onClick: () => { if (!update.isPending) setView({ kind: 'list' }) } }} />
        <EditForm credentialId={cred.id} baseUrl={cred.baseUrl} keyHint={cred.keyHint} current={cred.models.map((m) => m.id)} busy={update.isPending} error={removal ? null : message}
          onCancel={() => setView({ kind: 'list' })} onSubmit={(v) => update.mutate(v)} />
        {removal && (
          <Confirm title="Bỏ model đang có bot dùng?" action="Bỏ model" busy={update.isPending} error={update.variables?.detach ? message : null} onCancel={() => { update.reset(); setRemoval(null) }} onConfirm={() => update.mutate({ ...removal.input, detach: true })}>
            <p className="muted">{removal.warning}</p>
            {cred.scope === 'org' && <p className="muted">Chủ các bot này sẽ nhận thông báo trong cuộc trò chuyện của bot.</p>}
          </Confirm>
        )}
      </section>
    )
  }
  return <ModelsList onAdd={() => setView({ kind: 'catalog' })} onEdit={(cred) => { update.reset(); setRemoval(null); setView({ kind: 'edit', cred }) }} onRelogin={(plan) => setView({ kind: 'plan', plan })} onCodexLogin={(computerId) => setView({ kind: 'codex-login', computerId })} onMachines={onMachines} onClose={onClose} onUsage={onUsage} />
}
