import { type ReactNode, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { useThreadAccess } from './ThreadAccess.tsx'
import { ApprovalDone, ApprovalFrame, CHAIN, type DoneState, hhmm, Why } from './ToolApprovalCard.tsx'

type Ask = { kind: 'command'; command: string; cwd: string } | { kind: 'write' | 'read'; path: string } | { kind: 'site'; origin: string }
export interface Approval {
  kind: 'approval'; id: string; botId: string; computerId: string; spaceId: string | null; computerName: string; root?: string
  ask: Ask; state: 'waiting' | DoneState; since: string; doneAt?: string
  /** Lệnh của CLI: chạy ngay trên máy của người duyệt, tính vào gói của họ, không có luật "luôn cho phép". */
  noAlways?: boolean
  agentName?: string
  agentPlan?: string
  /** Lưới chặn shell: lệnh nguy hiểm hay không đọc hết, và nhãn của nó. Thẻ đi kèm noAlways. */
  guard?: 'danger' | 'unreadable'; reason?: string
}
type Scope = 'command' | 'dir' | 'site'
interface Option { scope: Scope; pattern: string; label: ReactNode; note?: string }

const dirOf = (p: string) => p.replace(/\/[^/]*$/, '') || '/'

const what = (a: Ask) => (a.kind === 'command' ? 'chạy lệnh' : a.kind === 'write' ? 'ghi tệp' : a.kind === 'read' ? 'đọc' : 'mở site')
const subject = (a: Ask) => (a.kind === 'command' ? a.command : a.kind === 'site' ? a.origin : a.path)

/** Lựa chọn "Luôn cho phép" hợp với việc đang hỏi (runtime chỉ nhận đúng loại). */
function optionsOf(a: Ask): Option[] {
  if (a.kind === 'site') return [{ scope: 'site', pattern: a.origin, label: <>Mọi trang trên <span className="mono">{a.origin}</span></> }]
  if (a.kind !== 'command') {
    const dir = a.kind === 'write' ? dirOf(a.path) : a.path
    return [{ scope: 'dir', pattern: dir, label: <>Mọi tệp trong <span className="mono">{dir}</span></>, note: a.kind === 'write' ? 'Bot ghi được mọi tệp trong thư mục này mà không hỏi.' : undefined }]
  }
  const cmd = a.command.trim().replace(/\s+/g, ' ')
  const exact: Option = { scope: 'command', pattern: CHAIN.test(a.command) ? a.command.trim() : cmd, label: <>Đúng lệnh này</> }
  const words = cmd.split(' ')
  if (CHAIN.test(a.command) || words.length < 3) return [exact]
  const head = words.slice(0, 2).join(' ')
  return [{ scope: 'command', pattern: `${head}*`, label: <>Lệnh bắt đầu bằng <span className="mono">{head}</span></>, note: 'Không áp cho lệnh nối bằng ; && | hay $( ).' }, exact]
}

/** Thẻ duyệt lệnh trên máy ngoài (2E), cùng giao diện với thẻ duyệt thao tác (3B). */
export function ApprovalCard({ card, botName }: { card: Approval; botName: string }) {
  const rpc = useRpc()
  const dv = useQuery({ queryKey: ['devices', card.spaceId], queryFn: () => rpc.computer.devices({ spaceId: card.spaceId! }), enabled: !!card.spaceId && card.state === 'waiting', staleTime: 30_000 })
  const { readOnly } = useThreadAccess()
  // Đang xem thread người khác: chỉ đọc, kể cả khi người xem là chủ máy.
  const can = !readOnly && !!dv.data?.devices.find((d) => d.id === card.computerId)?.canManage
  const opts = optionsOf(card.ask)
  const [pick, setPick] = useState(0)
  const [sent, setSent] = useState<null | DoneState>(null)
  const go = useMutation({
    mutationFn: (v: { decision: 'once' | 'always' | 'deny'; scope?: Scope; pattern?: string }) => rpc.computer.approve({ botId: card.botId, computerId: card.computerId, cardId: card.id, ...v }),
    onSuccess: (_r, v) => setSent(v.decision === 'deny' ? 'denied' : 'allowed'),
  })
  const state = sent ?? card.state
  const subj = subject(card.ask)
  // Thẻ của CLI chạy trên máy người duyệt; thẻ máy ngoài bị lưới chặn cũng không có "Luôn cho phép" nhưng vẫn là máy kia.
  const place = card.agentName || (card.noAlways && !card.guard) ? 'máy này' : card.computerName
  if (state !== 'waiting') return <ApprovalDone state={state} subject={subj} note={`${place}${card.doneAt ? ` · ${hhmm(card.doneAt)}` : ''}`} />
  return (
    <ApprovalFrame id={card.id} title={`${botName} muốn ${what(card.ask)} trên ${place}`} can={can} since={card.since} subject={subj} noAlways={card.noAlways}
      waitNote="Chờ chủ máy duyệt. Không ai bấm trong 24 giờ thì lệnh bị từ chối."
      pending={go.isPending} error={go.error}
      onOnce={() => go.mutate({ decision: 'once' })} onAlways={() => go.mutate({ decision: 'always', scope: opts[pick].scope, pattern: opts[pick].pattern })} onDeny={() => go.mutate({ decision: 'deny' })}
      always={(
        <div className="apv-always" role="radiogroup" aria-labelledby={`apv-cap-${card.id}`}>
          <span className="apv-cap" id={`apv-cap-${card.id}`}>Luôn cho phép {botName}</span>
          {opts.map((o, i) => (
            <label key={o.pattern} className="apv-opt">
              <input type="radio" name={`apv-sc-${card.id}`} checked={pick === i} onChange={() => setPick(i)} />
              <span>{o.label}{o.note && <><br /><span className="faint">{o.note}</span></>}</span>
            </label>
          ))}
        </div>
      )}>
      {card.guard && <Why source="shell_guard" reason={card.reason ?? null} guard={card.guard} />}
      {card.ask.kind === 'command' && <div className="apv-where"><span>Thư mục: <span className="mono">{card.ask.cwd}</span></span>{card.agentName && <span>Chạy bằng {card.agentName}</span>}{card.agentPlan && <span>Sẽ tính vào hạn mức gói {card.agentPlan} của bạn</span>}</div>}
    </ApprovalFrame>
  )
}
