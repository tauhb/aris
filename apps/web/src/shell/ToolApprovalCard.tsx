import { ChannelLogo } from '../components/ChannelLogo.tsx'
import { SENT_TO_LABEL, type VIA_LABEL } from '../settings/channels/labels.ts'
import { type ReactNode, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toolLabel } from '@aris/contracts'
import { type IconName, Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { FLEET_CARD_TOOLS, FleetApproval, parseFleet } from './FleetCards.tsx'
import { GROUP_CARD_TOOLS, GroupApproval, parseGroupPlan } from './GroupCards.tsx'
import { personWaitNote, useThreadAccess } from './ThreadAccess.tsx'
import { type Listed, RequestApprovalCard } from './RequestApprovalCard.tsx'

export type DoneState = 'allowed' | 'denied' | 'timeout' | 'cancelled' | 'here'
export interface ToolApproval {
  kind: 'tool-approval'; id: string; botId: string; tool: string; summary: string
  source: string; reason: string | null; state: 'waiting' | DoneState; since: string; doneAt?: string
  /** Shell có bí mật: luôn qua thẻ, luật Cho phép không bỏ qua được nên không có "Luôn cho phép". */
  noAlways?: boolean
  /** Lưới chặn shell: lệnh nguy hiểm hay không đọc hết. Thẻ đi kèm noAlways. */
  guard?: 'danger' | 'unreadable'
  /** Vì sao thẻ bị bỏ, khi state là cancelled. Thẻ cũ không có. */
  cancelReason?: string
  /** use_tool: khoá luật "Luôn cho phép" runtime lưu (`<nguồn>:<thao tác>`) và nhãn của nó ("Gmail · Gửi thư"). */
  ruleKey?: string; ruleLabel?: string
  /** Người bấm, khi thẻ đã xong. */
  decidedBy?: string
  /** use_tool trên kết nối riêng của một người: chỉ người đó bấm được, kể cả ở thread nhóm; chủ bot, quản trị không duyệt thay. */
  onlyUserId?: string; onlyUserName?: string
  /** `request_approval`: việc bot xin quyết. */
  request?: { title: string; detail: string; approvers: string[]; forwarded: boolean }
  /** Thẻ trong lượt routine duyệt trước được. */
  routinePermit?: { routineId: string; routineName: string; label: string; recipients?: string[] }
}

const CANCEL_NOTE: Record<string, string> = { 'new-message': 'vì bạn nhắn tin khác', stopped: 'vì lượt đã dừng', 'fleet-off': 'vì đã tắt quản lý bot con', restart: 'vì hệ thống vừa khởi động lại', 'module-off': 'vì module đã tắt' }
/** Lý do bỏ thẻ. Không rõ lý do (thẻ cũ) thì không nói, tránh đổ cho người dùng. */
export const cancelNote = (reason?: string) => (reason ? CANCEL_NOTE[reason] : undefined)

export const mins = (iso: string) => Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
export const hhmm = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '')
const dirOf = (p: string) => p.replace(/\/[^/]*$/, '') || '/'
/** Giống CHAIN trong runtime: lệnh nối thì chỉ luôn cho phép đúng nguyên văn. */
export const CHAIN = /[;&|`<>\n\r]|\$\(/
const PATH_WRITE = new Set(['write_file', 'edit_file', 'attach_file', 'open_path'])

/** Mẫu gợi ý cho "Luôn cho phép": thư mục cho tệp, đầu lệnh cho shell, còn lại đúng bản tóm tắt. */
export function suggestPattern(tool: string, summary: string): string {
  if (tool === 'shell') {
    const cmd = summary.trim().replace(/\s+/g, ' ')
    const words = cmd.split(' ')
    // Lệnh dùng bí mật: chỉ gợi ý nguyên văn, để luật không tự áp cho lệnh khác hay bí mật khác.
    const withSecret = summary.includes(' · bí mật ')
    return withSecret || CHAIN.test(summary) || words.length < 3 ? summary.trim() : `${words.slice(0, 2).join(' ')}*`
  }
  if (PATH_WRITE.has(tool) && summary.startsWith('/')) return dirOf(summary)
  return summary
}

const verbOf = (tool: string) => {
  const l = toolLabel(tool)
  return l === tool ? `dùng ${tool}` : l.charAt(0).toLowerCase() + l.slice(1)
}

/** Lý do do bot hay model viết có thể đã có dấu câu. */
const sentence = (s: string) => (/[.!?…]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)

/** Lý do hỏi, theo nguồn quyết định của runtime. */
export function Why({ source, reason, guard }: { source: string; reason: string | null; /** Lưới chặn: đỏ khi nguy hiểm, vàng khi không đọc hết. */ guard?: 'danger' | 'unreadable' }) {
  if (source === 'shell_guard' || guard) {
    const [head = '', ...rest] = (reason ?? 'Không đọc hết lệnh · cần bạn xem').split(' · ')
    // Thẻ cũ không có guard thì mới đoán theo nhãn.
    const warn = guard ? guard === 'unreadable' : head.startsWith('Không đọc hết')
    // Icon.tsx chưa có icon tròn chấm than: cả hai ca dùng warn.
    return <p className={`apv-why ${warn ? 'warn' : 'no'}`}><Icon name="warn" /><span><b>{head}</b>{rest.length ? ` · ${rest.join(' · ')}` : ''}</span></p>
  }
  if (source === 'taint') {
    const [head, ...rest] = (reason || 'Lượt này đã đọc nội dung từ bên ngoài').split('; ')
    const tail = rest.length ? sentence(rest.join('; ').replace(/^./, (c) => c.toUpperCase())) : 'Mọi thao tác ghi sau đó đều cần bạn duyệt, kể cả khi bot đang ở chế độ Không hỏi.'
    return <p className="apv-why"><Icon name="globe" /><span><b>{sentence(head!)}</b> {tail}</span></p>
  }
  if (source === 'auto') return <p className="apv-why"><Icon name="shield" /><span><b>Approval model nghĩ cần hỏi.</b> {reason}</span></p>
  if (reason) return <p className="apv-why"><Icon name="warn" /><span><b>{sentence(reason)}</b></span></p>
  return <p className="apv-why"><Icon name="shield" /><span><b>Chế độ Hỏi:</b> mọi thao tác ghi đều chờ bạn duyệt.</span></p>
}

/** Khung chung của thẻ duyệt (thao tác của aris và lệnh trên máy ngoài 2E). */
export function ApprovalFrame({ id, className, icon, title, can, since, subject, children, always, noAlways, alwaysHint, sentTo, waitNote, pending, error, onOnce, onAlways, onDeny, routine, onRoutine }: {
  id: string; /** Lớp thêm cho thẻ. */ className?: string; /** Linh vật bot trước tiêu đề. */ icon?: ReactNode; title: ReactNode; can: boolean; since: string; subject: string; children?: ReactNode; always?: ReactNode; /** Ẩn ô mẫu và nút "Luôn cho phép". */ noAlways?: boolean
  /** Dòng nhỏ cạnh nút khi người duyệt không đặt được "Luôn cho phép". */
  alwaysHint?: string; /** Lượt nhắn từ Slack/Lark: nút duyệt cũng đã gửi sang đó. */ sentTo?: keyof typeof VIA_LABEL; waitNote: string
  pending: boolean; error: unknown; onOnce(): void; onAlways(): void; onDeny(): void
  /** Có thì thêm nút "Luôn trong routine này". */ routine?: ToolApproval['routinePermit']; onRoutine?(): void
}) {
  const { readOnly, personName } = useThreadAccess()
  return (
    <article className={className ? `apv ${className}` : 'apv'} aria-labelledby={`apv-${id}`}>
      <h2 id={`apv-${id}`}>{icon}<span className="apv-title">{title}</span><span className="apv-meta">{can ? 'đang chờ bạn' : readOnly && personName ? `đang chờ ${personName}` : 'đang chờ'} · {mins(since)} phút</span></h2>
      {subject && <pre>{subject}</pre>}
      {children}
      {!can ? <p className="muted small">{waitNote}</p> : (<>
        {!noAlways && always}
        {routine && (
          <p className="apv-always-op">
            Luôn trong routine <b>{routine.routineName}</b>: {routine.label}.{' '}
            {routine.recipients?.length ? <>Lần sau tự gửi tới <b>{routine.recipients.join(', ')}</b>, không hỏi lại.</> : 'Lần sau làm đúng việc này không hỏi lại.'}
          </p>
        )}
        <div className="apv-acts">
          <button type="button" className="btn-primary" disabled={pending} onClick={onOnce}>Cho phép một lần</button>
          {!noAlways && <button type="button" className="cmp-btn" disabled={pending} onClick={onAlways}>Luôn cho phép</button>}
          {routine && <button type="button" className="cmp-btn apv-routine" disabled={pending} onClick={onRoutine}>Luôn trong routine này</button>}
          <button type="button" className="cmp-btn danger" disabled={pending} onClick={onDeny}>Từ chối</button>
          {alwaysHint && <span className="apv-hint">{alwaysHint}</span>}
          {sentTo && <span className="apv-sent"><ChannelLogo kind={sentTo} size={14} />{SENT_TO_LABEL[sentTo]}</span>}
        </div>
      </>)}
      {!!error && <p className="form-error" role="alert">{(error as Error).message}</p>}
    </article>
  )
}

export const DONE: Record<DoneState, { icon: IconName; text: string; cls: string }> = {
  allowed: { icon: 'check', text: 'Đã cho phép', cls: '' },
  denied: { icon: 'x', text: 'Đã từ chối', cls: ' no' },
  timeout: { icon: 'x', text: 'Hết giờ chờ, đã từ chối', cls: ' no' },
  cancelled: { icon: 'skip', text: 'Đã bỏ thẻ duyệt', cls: ' skip' },
  here: { icon: 'check', text: 'Bot tự làm', cls: '' },
}

/** Dòng gọn sau khi thẻ duyệt đã xong. */
export function ApprovalDone({ state, subject, note }: { state: DoneState; subject: string; note?: string }) {
  const d = DONE[state]
  return <p className={`apv-done${d.cls}`}><Icon name={d.icon} />{d.text} <code>{subject}</code>{note && <span className="faint">· {note}</span>}</p>
}

/**
 * Thẻ duyệt thao tác của bot (bản vẽ 3B màn 1). Ở thread riêng, người của thread duyệt được một lần hay từ chối;
 * `shared` (thread nhóm) thì vẫn cần chủ bot hoặc quản trị.
 */
export function ToolApprovalCard({ card, botName, botMascot, shared = false, nameOf, sentTo, listed }: { /** Thẻ đang hiện ở "Chờ bạn" hay Hôm nay. */ listed?: Listed; card: ToolApproval; botName: string; botMascot?: string; shared?: boolean; /** Lượt nhắn từ Slack/Lark. */ sentTo?: keyof typeof VIA_LABEL; /** Tên người theo id (nhóm chat): dòng đã duyệt ghi ai duyệt. */ nameOf?: (userId: string) => string }) {
  if (card.tool === 'request_approval' && card.request) return <RequestApprovalCard card={card} botName={botName} shared={shared} listed={listed} />
  if (listed && listed.role !== 'assignee') return <SharedApproval card={card} botName={botName} listed={listed} />
  if (card.tool === 'update_bot_settings') return <SettingsApproval card={card} botName={botName} botMascot={botMascot} />
  // Thẻ fleet hỏng dạng thì rơi về thẻ thường, vẫn không có "Luôn cho phép".
  if (FLEET_CARD_TOOLS.has(card.tool)) return parseFleet(card.tool, card.summary) ? <FleetApproval card={card} botName={botName} botMascot={botMascot} shared={shared} /> : <GeneralApproval card={{ ...card, noAlways: true }} botName={botName} doneSubject={toolLabel(card.tool)} shared={shared} />
  if (GROUP_CARD_TOOLS.has(card.tool)) return parseGroupPlan(card.tool, card.summary) ? <GroupApproval card={card} botName={botName} /> : <GeneralApproval card={{ ...card, noAlways: true }} botName={botName} doneSubject={toolLabel(card.tool)} shared={shared} />
  if (card.tool === 'use_tool') return <UseToolApproval card={card} botName={botName} botMascot={botMascot} shared={shared} nameOf={nameOf} sentTo={sentTo} />
  return <GeneralApproval card={card} botName={botName} shared={shared} sentTo={sentTo} />
}

/**
 * Tách bản tóm tắt use_tool của runtime: "Gmail · Gửi thư · từ lan@x.vn · tới a@b.vn · tiêu đề: … · nội dung: …".
 * Đầu thẻ là nhãn thao tác (và tài khoản); phần sau là tham số rút gọn.
 */
export function parseUseTool(summary: string, ruleLabel?: string): { head: string; to: string | null; subject: string | null; body: string | null; rest: string[] } {
  const segs = summary.split(' · ')
  const n = ruleLabel ? ruleLabel.split(' · ').length + (segs[ruleLabel.split(' · ').length]?.startsWith('từ ') ? 1 : 0) : 1
  const params = segs.slice(n)
  const pick = (p: string) => { const i = params.findIndex((x) => x.startsWith(p)); return i < 0 ? null : params.splice(i, 1)[0]!.slice(p.length) }
  const to = pick('tới '), subject = pick('tiêu đề: '), body = pick('nội dung: ')
  return { head: segs.slice(0, n).join(' · '), to, subject, body, rest: params }
}

/** Thẻ duyệt thao tác trên kết nối (bản vẽ K5 `duyet-*`): "Gmail · Gửi thư · từ …", người nhận, tiêu đề, nội dung. "Luôn cho phép" lưu theo thao tác, không theo nội dung; kết nối riêng thì khoá runtime gửi đã gắn tên người sở hữu (R14). */
function UseToolApproval({ card, botName, botMascot, shared, nameOf, sentTo }: { card: ToolApproval; botName: string; botMascot?: string; shared: boolean; nameOf?: (userId: string) => string; sentTo?: keyof typeof VIA_LABEL }) {
  const rpc = useRpc()
  const { readOnly, personName, canControl } = useThreadAccess()
  const apv = useQuery({ queryKey: ['approvals', card.botId], queryFn: () => rpc.approvals.get({ botId: card.botId }), enabled: card.state === 'waiting', staleTime: 30_000 })
  const only = card.onlyUserId
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), staleTime: 60_000, enabled: !!only && card.state === 'waiting' })
  // Kết nối riêng: chỉ người sở hữu kết nối bấm (runtime cũng chỉ nhận người đó); còn lại theo luật thẻ thường.
  const can = only ? !!me.data && me.data.user.id === only : (!readOnly || !!canControl) && (!shared || !!apv.data?.canEdit)
  const ownerName = card.onlyUserName || 'người sở hữu kết nối'
  const ruleKey = card.ruleKey
  // Người sở hữu kết nối riêng đặt được "Luôn cho phép" cho chính kết nối của mình (khoá gắn tên họ), dù không điều khiển bot.
  // Space đặt tối thiểu Hỏi: luật đó không có tác dụng với người không điều khiển bot, runtime không cho tạo.
  const ownAlways = !!only && can && !!ruleKey && ruleKey.endsWith(`@${only}`) && !!apv.data && apv.data.spaceMin !== 'ask'
  const noAlways = card.noAlways || !ruleKey || (!apv.data?.canEdit && !ownAlways)
  const [sent, setSent] = useState<null | DoneState>(null)
  const go = useMutation({
    mutationFn: (v: { decision: 'once' | 'always' | 'deny' | 'routine'; pattern?: string }) => rpc.approvals.answer({ botId: card.botId, cardId: card.id, ...v }),
    onSuccess: (_r, v) => setSent(v.decision === 'deny' ? 'denied' : 'allowed'),
  })
  const p = parseUseTool(card.summary, card.ruleLabel)
  const state = sent ?? card.state
  if (state !== 'waiting') {
    const who = card.decidedBy && nameOf && (state === 'allowed' || state === 'denied') ? `${nameOf(card.decidedBy)} duyệt` : null
    const note = state === 'cancelled' ? cancelNote(card.cancelReason) ?? (hhmm(card.doneAt) || undefined) : [who, hhmm(card.doneAt)].filter(Boolean).join(' · ') || undefined
    const d = DONE[state]
    return <p className={`apv-done${d.cls}`}><Icon name={d.icon} />{d.text} <b className="apv-what">{p.head}</b>{note && <span className="faint">· {note}</span>}</p>
  }
  return (
    <ApprovalFrame id={card.id} className="apv-use" icon={botMascot ? <Mascot id={botMascot} size={22} /> : undefined} title={p.head} can={can} since={card.since} subject="" noAlways={noAlways} sentTo={sentTo}
      alwaysHint={apv.data && !apv.data.canEdit && !card.noAlways && !ownAlways ? 'Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được' : undefined}
      waitNote={only ? `Thao tác chạy trên kết nối riêng của ${ownerName}: chỉ ${ownerName} duyệt được. Không ai bấm trong 24 giờ thì thao tác bị từ chối.`
        : personName ? personWaitNote(personName) : 'Chờ chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.'}
      pending={go.isPending} error={go.error}
      routine={apv.data?.canEdit || (!!only && apv.data?.spaceMin !== 'ask') ? card.routinePermit : undefined} onRoutine={() => go.mutate({ decision: 'routine' })}
      onOnce={() => go.mutate({ decision: 'once' })} onAlways={() => go.mutate({ decision: 'always', pattern: ruleKey })} onDeny={() => go.mutate({ decision: 'deny' })}
      always={<p className="apv-always-op">Luôn cho phép {botName} với thao tác <b>{card.ruleLabel ?? p.head}</b>{only ? ' trên kết nối riêng của bạn' : ''}, nội dung nào cũng vậy. Lượt đã đọc nội dung từ bên ngoài vẫn hỏi lại.</p>}>
      {(p.to || p.subject || p.rest.length > 0) && (
        <p className="apv-where">
          {p.to && <span>Tới <b>{p.to}</b></span>}
          {p.subject && <span>Tiêu đề <b>{p.subject}</b></span>}
          {p.rest.map((r) => <span key={r}>{r}</span>)}
        </p>
      )}
      {p.body && <pre>{p.body}</pre>}
      <Why source={card.source} reason={card.reason} guard={card.guard} />
    </ApprovalFrame>
  )
}

function GeneralApproval({ card, botName, doneSubject, shared, sentTo }: { card: ToolApproval; botName: string; doneSubject?: string; shared: boolean; sentTo?: keyof typeof VIA_LABEL }) {
  const rpc = useRpc()
  const { readOnly, personName, canControl } = useThreadAccess()
  const apv = useQuery({ queryKey: ['approvals', card.botId], queryFn: () => rpc.approvals.get({ botId: card.botId }), enabled: card.state === 'waiting', staleTime: 30_000 })
  // Người của thread duyệt được một lần hay từ chối; luật "Luôn cho phép" là của bot nên cần chủ bot hoặc quản trị (canEdit).
  // Người điều khiển được bot (chủ bot, quản trị) vẫn duyệt được khi xem thread của người khác.
  const can = (!readOnly || !!canControl) && (!shared || !!apv.data?.canEdit)
  const noAlways = card.noAlways || !apv.data?.canEdit
  const [pattern, setPattern] = useState(() => suggestPattern(card.tool, card.summary))
  const [sent, setSent] = useState<null | DoneState>(null)
  const go = useMutation({
    mutationFn: (v: { decision: 'once' | 'always' | 'deny' | 'routine'; pattern?: string }) => rpc.approvals.answer({ botId: card.botId, cardId: card.id, ...v }),
    onSuccess: (_r, v) => setSent(v.decision === 'deny' ? 'denied' : 'allowed'),
  })
  const state = sent ?? card.state
  if (state !== 'waiting') {
    const note = state === 'cancelled' ? cancelNote(card.cancelReason) ?? (hhmm(card.doneAt) || undefined) : state === 'denied' && card.source === 'auto' && card.reason ? `approval model: ${card.reason}` : hhmm(card.doneAt) || undefined
    return <ApprovalDone state={state} subject={doneSubject ?? `${card.tool}: ${card.summary}`} note={note} />
  }
  const label = toolLabel(card.tool)
  // secret_request: runtime tóm tắt "METHOD origin/path · bí mật tên"; tách tên ra dòng riêng, không có giá trị.
  const [subject, secretName] = card.tool === 'secret_request' ? card.summary.split(' · bí mật ') : [card.summary]
  return (
    <ApprovalFrame id={card.id} title={`${botName} muốn ${verbOf(card.tool)}`} can={can} since={card.since} subject={subject} noAlways={noAlways} sentTo={sentTo}
      alwaysHint={apv.data && !apv.data.canEdit && !card.noAlways ? 'Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được' : undefined}
      waitNote={personName ? personWaitNote(personName) : 'Chờ chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.'}
      pending={go.isPending} error={go.error}
      routine={apv.data?.canEdit ? card.routinePermit : undefined} onRoutine={() => go.mutate({ decision: 'routine' })}
      onOnce={() => go.mutate({ decision: 'once' })} onAlways={() => go.mutate({ decision: 'always', pattern: card.ruleKey ?? pattern.trim() })} onDeny={() => go.mutate({ decision: 'deny' })}
      always={card.ruleKey ? (
        // Tool có khoá luật riêng (thêm, sửa dòng bảng): luật theo khoá, không theo mẫu gõ tay.
        <p className="apv-always-op">Luôn cho phép {botName} với thao tác <b>{card.ruleLabel ?? label}</b>, nội dung nào cũng vậy. Lượt đã đọc nội dung từ bên ngoài vẫn hỏi lại.</p>
      ) : (
        <div className="apv-always">
          <label className="apv-cap" htmlFor={`apv-pat-${card.id}`}>Luôn cho phép {botName} với mẫu</label>
          {/* Lệnh nhiều dòng chỉ luôn cho phép đúng nguyên văn: ô một dòng sẽ nuốt mất xuống dòng nên mẫu không còn khớp. */}
          {pattern.includes('\n')
            ? <textarea id={`apv-pat-${card.id}`} value={pattern} spellCheck={false} rows={Math.min(6, pattern.split('\n').length)} onChange={(e) => setPattern(e.target.value)} />
            : <input id={`apv-pat-${card.id}`} value={pattern} spellCheck={false} onChange={(e) => setPattern(e.target.value)} />}
          <span className="faint">Áp cho tool {label === card.tool ? card.tool : `${label.toLowerCase()} (${card.tool})`}. Lượt đã đọc nội dung từ web vẫn hỏi lại.</span>
        </div>
      )}>
      {secretName && <p className="apv-where"><span>Bí mật <b className="mono">{secretName}</b></span></p>}
      <Why source={card.source} reason={card.reason} guard={card.guard} />
    </ApprovalFrame>
  )
}

/** Thẻ của cuộc chat người xem không đọc được (được nêu, duyệt thay): chỉ cho phép lần này hoặc từ chối. */
function SharedApproval({ card, botName, listed }: { card: ToolApproval; botName: string; listed: Listed }) {
  const rpc = useRpc()
  const [sent, setSent] = useState<null | DoneState>(null)
  const go = useMutation({
    mutationFn: (decision: 'once' | 'deny') => rpc.approvals.answer({ botId: card.botId, cardId: card.id, decision }),
    onSuccess: (_r, v) => setSent(v === 'deny' ? 'denied' : 'allowed'),
  })
  const state = sent ?? card.state
  if (state !== 'waiting') return <ApprovalDone state={state} subject={toolLabel(card.tool)} />
  return (
    <article className="apv" aria-labelledby={`apv-${card.id}`}>
      <h2 id={`apv-${card.id}`}><span className="apv-title">{botName} muốn {verbOf(card.tool)}</span><span className="apv-meta">đang chờ · {mins(card.since)} phút</span></h2>
      {listed.forName && <p className="apv-where"><span>Duyệt thay <b>{listed.forName}</b></span></p>}
      <pre>{card.summary}</pre>
      <Why source={card.source} reason={card.reason} guard={card.guard} />
      <div className="apv-acts">
        <button type="button" className="btn-primary" disabled={go.isPending} onClick={() => go.mutate('once')}>Cho phép lần này</button>
        <button type="button" className="cmp-btn danger" disabled={go.isPending} onClick={() => go.mutate('deny')}>Từ chối</button>
      </div>
      {!!go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </article>
  )
}

interface SettingChange { field: 'name' | 'mascot' | 'model' | 'instructions' | 'description'; before: string; after: string }
const FIELD_LABELS: Record<SettingChange['field'], string> = { name: 'Tên', mascot: 'Linh vật', model: 'Model', instructions: 'Chỉ dẫn cho Agent', description: 'Mô tả' }

function parseSettings(summary: string): SettingChange[] {
  try { return (JSON.parse(summary) as { changes?: SettingChange[] }).changes ?? [] } catch { return [] }
}

/** Số dòng thêm và bớt so với bản hiện tại. */
export function lineDiff(before: string, after: string): { added: number; removed: number } {
  const left = new Map<string, number>()
  const lines = (s: string) => (s ? s.split('\n') : [])
  for (const l of lines(before)) left.set(l, (left.get(l) ?? 0) + 1)
  let added = 0
  for (const l of lines(after)) {
    const n = left.get(l) ?? 0
    if (n) left.set(l, n - 1); else added++
  }
  return { added, removed: [...left.values()].reduce((a, b) => a + b, 0) }
}

const shortModel = (v: string) => v.slice(v.indexOf('/') + 1)
function Value({ field, value }: { field: SettingChange['field']; value: string }) {
  if (!value) return <>(trống)</>
  if (field === 'mascot') return <Mascot id={value} size={20} label={value} />
  return <>{field === 'model' ? shortModel(value) : value}</>
}

/** Thẻ bot đổi cài đặt: so sánh từng trường; instructions sửa được trước khi áp dụng. Không có "Luôn cho phép". */
function SettingsApproval({ card, botName, botMascot }: { card: ToolApproval; botName: string; botMascot?: string }) {
  const rpc = useRpc()
  const changes = parseSettings(card.summary)
  const ins = changes.find((c) => c.field === 'instructions')
  const { readOnly, canControl } = useThreadAccess()
  const apv = useQuery({ queryKey: ['approvals', card.botId], queryFn: () => rpc.approvals.get({ botId: card.botId }), enabled: card.state === 'waiting', staleTime: 30_000 })
  // Cài đặt là của bot, dùng chung cho mọi người: chỉ chủ bot hoặc quản trị duyệt; xem thread người khác thì chỉ người điều khiển được bot duyệt.
  const can = (!readOnly || !!canControl) && !!apv.data?.canEdit
  const [text, setText] = useState(ins?.after ?? '')
  const [sent, setSent] = useState<null | DoneState>(null)
  const go = useMutation({
    mutationFn: (v: { decision: 'once' | 'deny'; edited?: string }) => rpc.approvals.answer({ botId: card.botId, cardId: card.id, ...v }),
    onSuccess: (_r, v) => setSent(v.decision === 'deny' ? 'denied' : 'allowed'),
  })
  const state = sent ?? card.state
  const fields = changes.map((c) => FIELD_LABELS[c.field].toLowerCase()).join(', ')
  if (state !== 'waiting') return <ApprovalDone state={state} subject={`Đổi cài đặt: ${fields}`} note={(state === 'cancelled' && cancelNote(card.cancelReason)) || hhmm(card.doneAt) || undefined} />
  const diff = ins ? lineDiff(ins.before, text) : null
  return (
    <article className="apv chg-apv" aria-labelledby={`apv-${card.id}`}>
      <h2 id={`apv-${card.id}`}>{botMascot && <Mascot id={botMascot} size={22} />}<span className="apv-title">{botName} muốn đổi cài đặt</span><span className="chg-wait">{can ? 'đang chờ bạn' : 'đang chờ'}</span></h2>
      {changes.some((c) => c.field !== 'instructions') && (
        <dl className="chg-diff">
          {changes.filter((c) => c.field !== 'instructions').map((c) => (
            <div key={c.field}><dt>{FIELD_LABELS[c.field]}</dt><dd><del><Value field={c.field} value={c.before} /></del> → <ins><Value field={c.field} value={c.after} /></ins></dd></div>
          ))}
        </dl>
      )}
      {ins && (
        <div className="chg-ed">
          <label htmlFor={`chg-${card.id}`}>{can ? 'Chỉ dẫn mới, bạn sửa được trước khi áp dụng' : 'Chỉ dẫn mới'}</label>
          <textarea id={`chg-${card.id}`} value={text} readOnly={!can} maxLength={20000} rows={Math.min(14, Math.max(3, text.split('\n').length + 1))} onChange={(e) => setText(e.target.value)} />
          {diff && (diff.added > 0 || diff.removed > 0) && <span>{diff.added > 0 && <b className="add">+{diff.added} dòng</b>}{diff.added > 0 && diff.removed > 0 && ' '}{diff.removed > 0 && <b className="del">−{diff.removed} dòng</b>} so với bản hiện tại</span>}
        </div>
      )}
      {card.source === 'taint' && <Why source={card.source} reason={card.reason} />}
      {can
        ? <div className="apv-acts">
          <button type="button" className="btn-primary" disabled={go.isPending || (!!ins && !text.trim())} onClick={() => go.mutate({ decision: 'once', ...(ins && text !== ins.after ? { edited: text } : {}) })}>Áp dụng</button>
          <button type="button" className="cmp-btn danger" disabled={go.isPending} onClick={() => go.mutate({ decision: 'deny' })}>Từ chối</button>
        </div>
        : <p className="muted small">{ins && apv.data && !apv.data.canEdit
          ? 'Chỉ dẫn dùng chung cho mọi người. Chờ chủ bot hoặc quản trị space duyệt.'
          : 'Chờ chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thay đổi bị từ chối.'}</p>}
      {!!go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </article>
  )
}
