import { type ReactNode, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MODE_LABEL } from '../settings/Approvals.tsx'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { personWaitNote, useThreadAccess } from './ThreadAccess.tsx'
import { cancelNote, DONE, type DoneState, hhmm, mins, Why, type ToolApproval } from './ToolApprovalCard.tsx'

/** Bốn tool quản lý bot con luôn qua thẻ (runtime: FLEET_HARD_TOOLS). */
export const FLEET_CARD_TOOLS = new Set(['spawn_bot', 'set_child_instructions', 'set_child_bot_model', 'create_child_routine'])

interface Child { childName: string; childMascot: string }
export type FleetPlan =
  | { action: 'spawn'; name: string; description: string; mascot: string; model: string; instructions: string }
  | ({ action: 'instructions'; before: string; instructions: string } & Child)
  | ({ action: 'model'; before: string; model: string } & Child)
  | ({ action: 'routine'; name: string; instruction: string; describe: string; used: number } & Child)

const str = (v: unknown): v is string => typeof v === 'string'
/** Đọc JSON thẻ của runtime (fleet.ts preview). Sai dạng thì trả null để rơi về thẻ thường. */
export function parseFleet(tool: string, summary: string): FleetPlan | null {
  let s: Record<string, unknown>
  try { const j = JSON.parse(summary); if (!j || typeof j !== 'object') return null; s = j as Record<string, unknown> } catch { return null }
  const kid = str(s.childName) && str(s.childMascot)
  if (tool === 'spawn_bot' && s.action === 'spawn' && [s.name, s.description, s.mascot, s.model, s.instructions].every(str)) return s as unknown as FleetPlan
  if (tool === 'set_child_instructions' && s.action === 'instructions' && kid && str(s.before) && str(s.instructions)) return s as unknown as FleetPlan
  if (tool === 'set_child_bot_model' && s.action === 'model' && kid && str(s.before) && str(s.model)) return s as unknown as FleetPlan
  if (tool === 'create_child_routine' && s.action === 'routine' && kid && [s.name, s.instruction, s.describe].every(str) && typeof s.used === 'number') return s as unknown as FleetPlan
  return null
}

const shortModel = (v: string) => v.slice(v.indexOf('/') + 1)
const headOf = (p: FleetPlan, botName: string) => {
  switch (p.action) {
    case 'spawn': return `${botName} muốn tạo bot con`
    case 'instructions': return `${botName} muốn đổi chỉ dẫn của ${p.childName}`
    case 'model': return `${botName} muốn đổi model của ${p.childName}`
    case 'routine': return `${botName} muốn đặt lịch cho ${p.childName}`
  }
}

/** Dòng bỏ và dòng thêm so với chỉ dẫn hiện tại, theo thứ tự xuất hiện; dòng giữ nguyên không hiện. */
export function diffLines(before: string, after: string): Array<{ kind: 'a' | 'd'; text: string }> {
  const lines = (s: string) => (s ? s.split('\n') : [])
  const left = new Map<string, number>()
  for (const l of lines(before)) left.set(l, (left.get(l) ?? 0) + 1)
  const out: Array<{ kind: 'a' | 'd'; text: string }> = []
  const kept = new Map<string, number>()
  for (const l of lines(after)) {
    const n = left.get(l) ?? 0
    if (n) { left.set(l, n - 1); kept.set(l, (kept.get(l) ?? 0) + 1) } else out.push({ kind: 'a', text: l })
  }
  const seen = new Map<string, number>()
  const removed: string[] = []
  for (const l of lines(before)) {
    const k = seen.get(l) ?? 0
    seen.set(l, k + 1)
    if (k >= (kept.get(l) ?? 0)) removed.push(l)
  }
  return [...removed.map((text) => ({ kind: 'd' as const, text })), ...out].filter((x) => x.text.trim())
}

/** Thẻ duyệt tạo bot con, đổi chỉ dẫn, đổi model, đặt lịch (bản vẽ 4B). Không bao giờ có "Luôn cho phép". */
export function FleetApproval({ card, botName, botMascot, shared = false }: { card: ToolApproval; botName: string; botMascot?: string; /** Thẻ ở thread nhóm: cần chủ bot hoặc quản trị. */ shared?: boolean }) {
  const rpc = useRpc()
  const plan = parseFleet(card.tool, card.summary)
  const initial = plan && (plan.action === 'spawn' || plan.action === 'instructions') ? plan.instructions : ''
  const { readOnly, personName, canControl } = useThreadAccess()
  const apv = useQuery({ queryKey: ['approvals', card.botId], queryFn: () => rpc.approvals.get({ botId: card.botId }), enabled: card.state === 'waiting', staleTime: 30_000 })
  // Người của thread cho phép hay từ chối được; sửa nội dung trước khi áp dụng cần chủ bot hoặc quản trị.
  const can = (!readOnly || !!canControl) && (!shared || !!apv.data?.canEdit)
  const canEdit = can && !!apv.data?.canEdit
  // Bot con chạy ở mức chặt hơn giữa "Chỉ việc rủi ro" và mức của bot cha (applySpawn).
  const childMode = !apv.data ? `Không lỏng hơn ${botName}` : MODE_LABEL[apv.data.mode === 'ask' ? 'ask' : 'risky']
  const [text, setText] = useState(initial)
  const [sent, setSent] = useState<null | DoneState>(null)
  const go = useMutation({
    mutationFn: (v: { decision: 'once' | 'deny' | 'here'; edited?: string }) => rpc.approvals.answer({ botId: card.botId, cardId: card.id, ...v }),
    onSuccess: (_r, v) => setSent(v.decision === 'deny' ? 'denied' : v.decision === 'here' ? 'here' : 'allowed'),
  })
  if (!plan) return null
  const state = sent ?? card.state
  const who = plan.action === 'spawn' ? plan.name : plan.childName
  // Thẻ tạo bot đã cho phép: BotSpawnedLine ngay sau đó đã nói việc đã xong, không thêm dòng riêng.
  if (state === 'allowed' && plan.action === 'spawn') return null
  if (state !== 'waiting') {
    if (state === 'here' && plan.action === 'spawn') return <p className="apv-done"><Icon name="check" /><span><b>{botName}</b> tự làm, không tạo <b>{plan.name}</b></span>{hhmm(card.doneAt) && <span className="faint">· {hhmm(card.doneAt)}</span>}</p>
    const ok = state === 'allowed'
    const b = <b>{who}</b>
    const what: ReactNode = {
      spawn: <>tạo {b}</>,
      instructions: <>đổi chỉ dẫn của {b}</>,
      model: <>đổi model của {b}{ok && plan.action === 'model' && ` sang ${shortModel(plan.model)}`}</>,
      routine: <>đặt lịch cho {b}{ok && plan.action === 'routine' && `: ${plan.describe}`}</>,
    }[plan.action]
    const d = DONE[state]
    const note = (state === 'cancelled' && cancelNote(card.cancelReason)) || hhmm(card.doneAt)
    return <p className={`apv-done${d.cls}`}><Icon name={d.icon} />{d.text} {what}{note && <span className="faint">· {note}</span>}</p>
  }
  const mascot = plan.action === 'spawn' ? (botMascot ?? plan.mascot) : plan.childMascot
  const editable = plan.action === 'spawn' || plan.action === 'instructions'
  const rows = Math.min(14, Math.max(3, text.split('\n').length + 1))
  const diff = plan.action === 'instructions' ? diffLines(plan.before, text) : []
  return (
    <article className="flt-card" aria-labelledby={`flt-${card.id}`}>
      <h2 id={`flt-${card.id}`}><Mascot id={mascot} size={22} />{headOf(plan, botName)}<small>{can ? 'đang chờ bạn' : personName ? `đang chờ ${personName}` : 'đang chờ'} · {mins(card.since)} phút</small></h2>
      {plan.action === 'spawn' && (<>
        <div className="flt-new"><Mascot id={plan.mascot} size={44} /><b>{plan.name}</b><span className="d">{plan.description}</span></div>
        <dl className="flt-kv"><dt>Model</dt><dd>{shortModel(plan.model)}</dd><dt>Máy</dt><dd>Máy chung của space</dd><dt>Chế độ duyệt</dt><dd>{childMode}</dd></dl>
      </>)}
      {plan.action === 'instructions' && (
        <section className="flt-diff" aria-label="Thay đổi so với chỉ dẫn hiện tại">
          {diff.length
            // biome-ignore lint/suspicious/noArrayIndexKey: danh sách dòng cố định theo văn bản, không đổi thứ tự
            ? diff.map((d, i) => <div key={`${i}-${d.kind}`} className={d.kind}>{d.text}</div>)
            : <div className="same">Chưa khác chỉ dẫn hiện tại</div>}
        </section>
      )}
      {plan.action === 'model' && (
        <dl className="flt-kv"><dt>Model</dt><dd><del>{plan.before ? shortModel(plan.before) : '(chưa có)'}</del> → <ins>{shortModel(plan.model)}</ins></dd><dt>Có hiệu lực</dt><dd>Từ lượt sau của {plan.childName}</dd></dl>
      )}
      {plan.action === 'routine' && (<>
        <dl className="flt-kv"><dt>Tên</dt><dd>{plan.name}</dd><dt>Lịch</dt><dd>{plan.describe}</dd><dt>Giới hạn</dt><dd>{plan.childName} có {plan.used}/3 lịch do {botName} đặt</dd></dl>
        <div className="flt-task">{plan.instruction}</div>
      </>)}
      {editable && (
        <div className="flt-ed">
          <label htmlFor={`flt-ed-${card.id}`}>{plan.action === 'spawn' ? (canEdit ? 'Chỉ dẫn, bạn sửa được trước khi tạo' : 'Chỉ dẫn') : (canEdit ? 'Chỉ dẫn mới, bạn sửa được trước khi áp dụng' : 'Chỉ dẫn mới')}</label>
          <textarea id={`flt-ed-${card.id}`} value={text} readOnly={!canEdit} maxLength={20000} rows={rows} onChange={(e) => setText(e.target.value)} />
        </div>
      )}
      {card.source === 'taint' && <Why source={card.source} reason={card.reason} />}
      <div className="flt-hard"><Icon name="lock" /><span>{plan.action === 'routine'
        ? `Lịch vẫn chạy khi bạn không có mặt, nên việc này luôn hỏi bạn. Bạn huỷ lịch ở mục Lịch việc tự động của ${plan.childName}.`
        : 'Việc này luôn hỏi bạn, kể cả ở chế độ Không hỏi.'}</span></div>
      {can
        ? <div className="flt-acts">
          <button type="button" className="btn-primary" disabled={go.isPending || (editable && !text.trim())} onClick={() => go.mutate({ decision: 'once', ...(canEdit && editable && text !== initial ? { edited: text } : {}) })}>Cho phép</button>
          {plan.action === 'spawn' && <button type="button" className="cmp-btn" disabled={go.isPending} onClick={() => go.mutate({ decision: 'here' })}>Làm ở đây</button>}
          <button type="button" className="cmp-btn danger" disabled={go.isPending} onClick={() => go.mutate({ decision: 'deny' })}>Từ chối</button>
        </div>
        : <p className="muted small">{personName ? personWaitNote(personName) : 'Chờ chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.'}</p>}
      {!!go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </article>
  )
}

/** byName: bot cha; thẻ cũ không có. */
export interface BotSpawned { kind: 'bot-spawned'; id: string; botId: string; name: string; mascot: string; byName?: string }
export interface BotCreated { kind: 'bot-created'; id: string; byName: string }

/** Dòng "Đã tạo Tín": bấm mở bot con; lúc hiện ra thì làm mới danh sách bot để sidebar có bot mới. */
export function BotSpawnedLine({ card }: { card: BotSpawned }) {
  const qc = useQueryClient()
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ làm mới một lần khi dòng hiện ra
  useEffect(() => { void qc.invalidateQueries({ queryKey: ['bots'] }); void qc.invalidateQueries({ queryKey: ['sections'] }) }, [card.botId])
  return (
    <button type="button" className="flt-made" onClick={() => navigate(`/app/${card.botId}`)}>
      <Mascot id={card.mascot} size={24} /><span>Đã tạo <b>{card.name}</b>{card.byName && `, bot con của ${card.byName}`}</span><Icon name="chevron" />
    </button>
  )
}

/** Dòng đầu luồng của bot con: ai tạo ra nó. */
export function BotCreatedLine({ card, botName, at }: { card: BotCreated; botName: string; at?: Date }) {
  return <p className="flt-line"><Icon name="check" /><span><b>{card.byName}</b> tạo {botName}</span>{at && <time>{hhmm(at.toISOString())}</time>}</p>
}
