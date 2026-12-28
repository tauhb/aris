import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { GoneMark, Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtHm } from '../lib/time.ts'
import { ApprovalDone, ApprovalFrame, cancelNote, type DoneState, hhmm, type ToolApproval } from './ToolApprovalCard.tsx'

interface Peer { botId: string; name: string; mascot: string }
/** Thẻ runtime đăng khi bot chuyển việc cho bot khác trong nhóm (messages.ts). */
export interface HandoffCard { kind: 'handoff'; chainId: string; fromBotId: string; toBotId: string; peers: Peer[]; summary: string }
/** Thẻ runtime đăng ở chat riêng của bot sau khi tạo nhóm (fleet.ts). */
export interface GroupCreatedCard { kind: 'group-created'; id: string; groupId: string; name: string }

const peerOf = (card: HandoffCard, botId: string): Peer => card.peers.find((p) => p.botId === botId) ?? { botId, name: 'Bot đã rời nhóm', mascot: '' }

/** Dải "Lan → Binh · tóm tắt · giờ" như bản vẽ; trình đọc màn hình đọc câu "Lan chuyển việc cho Binh". */
export function HandoffLine({ card, at }: { card: HandoffCard; at?: Date }) {
  const from = peerOf(card, card.fromBotId), to = peerOf(card, card.toBotId)
  return (
    <div className="handoff">
      <span className="visually-hidden">{`${from.name} chuyển việc cho ${to.name}`}</span>
      <span className="handoff-who" aria-hidden="true">
        {from.mascot ? <Mascot id={from.mascot} size={18} /> : <GoneMark size={18} />}<b>{from.name}</b>
        <Icon name="arrow" />
        {to.mascot ? <Mascot id={to.mascot} size={18} /> : <GoneMark size={18} />}<b>{to.name}</b>
      </span>
      {card.summary && <span className="handoff-sum">{card.summary}</span>}
      {at && <time>{fmtHm(at)}</time>}
    </div>
  )
}

/** "Đã tạo nhóm X" kèm linh vật và tên thành viên (đọc từ nhóm, không có thì chỉ hiện tên nhóm), nút Mở nhóm. */
export function GroupCreatedLine({ card, onOpen }: { card: GroupCreatedCard; onOpen: (groupId: string) => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const g = useQuery({ queryKey: ['group', card.groupId], queryFn: () => rpc.groups.get({ id: card.groupId }), retry: false })
  // Nhóm do bot tạo không qua hộp Nhóm mới: làm mới danh sách nhóm để sidebar có nhóm ngay, không chờ lượt làm mới 15 giây.
  // biome-ignore lint/correctness/useExhaustiveDependencies: một lần cho mỗi nhóm; qc không đổi
  useEffect(() => { void qc.invalidateQueries({ queryKey: ['groups'] }) }, [card.groupId])
  const members = g.data?.members ?? []
  return (
    <div className="group-made">
      {members.length > 0 && (
        <span className="mascot-stack" aria-hidden="true">
          {members.slice(0, 3).map((b) => <Mascot key={b.botId} id={b.mascot} size={20} />)}
        </span>
      )}
      <span className="group-made-text">
        <b>Đã tạo nhóm {card.name}</b>
        {members.length > 0 && <small>{members.map((b) => b.name).join(', ')}</small>}
      </span>
      <button type="button" className="btn-soft" onClick={() => onOpen(card.groupId)}>Mở nhóm</button>
    </div>
  )
}

/** Hai tool nhóm luôn qua thẻ, không có "Luôn cho phép". */
export const GROUP_CARD_TOOLS = new Set(['create_group', 'update_group'])

export type GroupPlan =
  | { action: 'create'; name: string; main: string; members: Array<{ id: string; name: string }> }
  | { action: 'update'; group: string; name?: string; added: string[]; addIds: string[]; removed: string[]; removeIds: string[]; main?: string; mainId?: string; mainBefore?: string }

const str = (v: unknown): v is string => typeof v === 'string'
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every(str)
/** Đọc JSON thẻ của runtime (fleet.ts). Sai dạng thì trả null để rơi về thẻ thường. */
export function parseGroupPlan(tool: string, summary: string): GroupPlan | null {
  let s: Record<string, unknown>
  try { const j = JSON.parse(summary); if (!j || typeof j !== 'object') return null; s = j as Record<string, unknown> } catch { return null }
  if (tool === 'create_group' && s.action === 'group-create' && str(s.name) && str(s.main) && Array.isArray(s.members) && s.members.every((m) => m && str((m as { id?: unknown }).id) && str((m as { name?: unknown }).name)))
    return { action: 'create', name: s.name, main: s.main, members: s.members as Array<{ id: string; name: string }> }
  // Thẻ sửa không đổi gì hay đổi tên thành rỗng: runtime đã chặn, ở đây rơi về thẻ thường cho chắc.
  if (tool === 'update_group' && s.action === 'group-update' && str(s.group) && strs(s.added) && strs(s.addIds) && strs(s.removed) && strs(s.removeIds)
    && (s.name === undefined || (str(s.name) && s.name.trim() !== '')) && (s.main === undefined || str(s.main)) && (s.mainId === undefined || str(s.mainId)) && (s.mainBefore === undefined || str(s.mainBefore))
    && (s.name !== undefined || s.main !== undefined || s.added.length > 0 || s.removed.length > 0))
    return { action: 'update', group: s.group, name: s.name as string | undefined, added: s.added, addIds: s.addIds, removed: s.removed, removeIds: s.removeIds, main: s.main as string | undefined, mainId: s.mainId as string | undefined, mainBefore: s.mainBefore as string | undefined }
  return null
}

function Who({ id, name, size = 20 }: { id?: string; name: string; size?: number }) {
  return <><Mascot id={id ?? 'aris'} size={size} /><span className="gap-name">{name}</span></>
}

/** Thẻ duyệt tạo nhóm và sửa nhóm (bản vẽ 4C màn 7 và 8). Không có "Luôn cho phép". */
export function GroupApproval({ card, botName }: { card: ToolApproval; botName: string }) {
  const rpc = useRpc()
  const plan = parseGroupPlan(card.tool, card.summary)
  const apv = useQuery({ queryKey: ['approvals', card.botId], queryFn: () => rpc.approvals.get({ botId: card.botId }), enabled: card.state === 'waiting', staleTime: 30_000 })
  // Linh vật chỉ cần cho thẻ đang chờ; thẻ đã xong là một dòng chữ.
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}), enabled: card.state === 'waiting' })
  const can = !!apv.data?.canEdit
  const [sent, setSent] = useState<null | DoneState>(null)
  const go = useMutation({
    mutationFn: (v: { decision: 'once' | 'deny' }) => rpc.approvals.answer({ botId: card.botId, cardId: card.id, ...v }),
    onSuccess: (_r, v) => setSent(v.decision === 'deny' ? 'denied' : 'allowed'),
  })
  if (!plan) return null
  const mascotById = (id?: string) => bots.data?.find((b) => b.id === id)?.mascot
  const mascotByName = (name?: string) => bots.data?.find((b) => b.name === name)?.mascot
  const state = sent ?? card.state
  const what = plan.action === 'create' ? `tạo nhóm ${plan.name}` : `sửa nhóm ${plan.group}`
  if (state !== 'waiting') return <ApprovalDone state={state} subject={what} note={(state === 'cancelled' && cancelNote(card.cancelReason)) || hhmm(card.doneAt) || undefined} />
  return (
    <ApprovalFrame id={card.id} title={`${botName} muốn ${what}`} can={can} since={card.since} subject="" noAlways
      waitNote="Chờ chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối."
      pending={go.isPending} error={go.error}
      onOnce={() => go.mutate({ decision: 'once' })} onAlways={() => {}} onDeny={() => go.mutate({ decision: 'deny' })}>
      {plan.action === 'create' ? (<>
        <ul className="gap-list">
          {plan.members.map((m) => (
            <li key={m.id}><Who id={mascotById(m.id)} name={m.name} size={22} />{m.name === plan.main && <span className="gap-tag">Bot chính</span>}</li>
          ))}
        </ul>
        <p className="gap-meta">{plan.main} trả lời khi chưa chọn được bot phù hợp</p>
      </>) : (
        <ul className="gap-list">
          {plan.name !== undefined && <li><span className="gap-label">Đổi tên</span><span className="gap-name">{plan.name}</span></li>}
          {plan.main !== undefined && <li><span className="gap-label">Bot chính</span>{plan.mainBefore !== undefined && <><Who id={mascotByName(plan.mainBefore)} name={plan.mainBefore} /><span className="visually-hidden">đổi thành</span><Icon name="arrow" /></>}<Who id={mascotById(plan.mainId)} name={plan.main} /></li>}
          {plan.added.length > 0 && <li><span className="gap-label">Thêm</span>{plan.added.map((n, i) => <span className="gap-one" key={plan.addIds[i] ?? n}><Who id={mascotById(plan.addIds[i])} name={n} /></span>)}</li>}
          {plan.removed.length > 0 && <li><span className="gap-label">Gỡ</span>{plan.removed.map((n, i) => <span className="gap-one" key={plan.removeIds[i] ?? n}><Who id={mascotById(plan.removeIds[i])} name={n} /></span>)}</li>}
        </ul>
      )}
    </ApprovalFrame>
  )
}
