// Thẻ bước trên canvas (rộng 220): biểu tượng và chấm nối mang màu nhóm, tên, dòng tóm tắt, chấm cảnh báo, cổng ra có nhãn kèm nút "+".
import { createContext, memo, useContext, useEffect, useRef } from 'react'
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react'
import { isTriggerKind, type Step } from '@aris/contracts/workflows'
import { Icon } from '../components/Icon.tsx'
import { CATALOG, GROUP_COLOR } from './catalog.ts'
import type { PillTone } from './format.ts'

export interface StepNodeData extends Record<string, unknown> {
  step: Step
  summary: string
  warn: boolean
  selected: boolean
  ports: Array<{ key: string; label: string; connected: boolean }>
  /** Chỉ có ở canvas của lần chạy: viên trạng thái, bước không đi (idle) làm mờ, bước lỗi (err) viền lỗi. */
  run?: { label: string; tone: PillTone; state: 'ok' | 'idle' | 'err' } | null
  /** Đang xem thay đổi của bot: bước mới thêm hoặc bị đổi. */
  diff?: 'added' | 'changed' | null
}
export type StepFlowNode = Node<StepNodeData, 'step'>

export interface StepCtxValue {
  select(id: string): void
  /** Canvas chỉ đọc (điện thoại): không có nút "+". */
  readOnly: boolean
  /** Canvas chỉ để xem (phiên bản): thẻ không nhận focus bằng Tab. */
  static?: boolean
  /** Mở bảng chọn dạng popover sau một cổng; el là nút "+" để đặt chỗ. */
  openAdd(a: { stepId: string; port: string; label: string; el: HTMLElement }): void
}
export const StepCtx = createContext<StepCtxValue>({ select() {}, readOnly: false, openAdd() {} })

function StepNodeView({ data }: NodeProps<StepFlowNode>) {
  const ctx = useContext(StepCtx)
  const { step, summary, warn, selected, ports, run } = data
  const entry = CATALOG[step.kind]
  const trigger = isTriggerKind(step.kind)
  // Bộ cổng đổi (thêm hay bớt nhãn, case, lựa chọn): báo cho canvas đo lại vị trí các chấm nối.
  const updateInternals = useUpdateNodeInternals()
  const portSig = ports.map((p) => `${p.key}:${p.label}`).join('|')
  // Bỏ lần đầu (lúc dựng): gọi ngay khi mount làm fitView của canvas đo sai và khung hình lệch.
  const prevSig = useRef(portSig)
  useEffect(() => {
    if (prevSig.current === portSig) return
    prevSig.current = portSig
    updateInternals(step.id)
  }, [portSig, step.id, updateInternals])
  return (
    <div className={`wf-node${selected ? ' sel' : ''}${data.diff ? ` diff-${data.diff}` : ''}${run?.state === 'idle' ? ' dim' : run?.state === 'err' ? ' err' : ''}`} style={{ ['--wf-stripe' as string]: GROUP_COLOR[entry.group] }}>
      {!trigger && <Handle type="target" position={Position.Top} aria-label={`Đầu vào của ${step.name}`} />}
      {/* Phần chọn là một nút thật (Tab, Enter, Space); các nút "+" nằm ngoài nó nên không có nút lồng nhau. */}
      <button type="button" className="wf-node-main" data-step={step.id} aria-pressed={selected} tabIndex={ctx.static ? -1 : undefined} aria-label={`${step.name}. ${summary}${warn ? '. Chưa cấu hình xong' : ''}${data.diff ? `. ${data.diff === 'added' ? 'Bot mới thêm' : 'Bot đã đổi'}` : ''}${run ? `. ${run.state === 'idle' ? 'Không chạy' : run.label}` : ''}`}
        onClick={() => ctx.select(step.id)}>
        <span className="wf-node-head">
          <span className="wf-node-ic" aria-hidden="true"><Icon name={entry.icon} /></span>
          <span className="wf-node-name">{step.name}</span>
          {warn && <span className="wf-warn" aria-hidden="true" />}
        </span>
        <span className="wf-node-sum">{summary}</span>
        {data.diff && <span className={`wf-node-diff ${data.diff}`}>{data.diff === 'added' ? 'Bot mới thêm' : 'Bot đã đổi'}</span>}
        {run?.label && <span className={`wf-pill wf-node-run${run.tone ? ` ${run.tone}` : ''}`}>{run.label}</span>}
      </button>
      <div className="wf-ports">
        {ports.map((p) => (
          <div key={p.key} className={`wf-port${p.connected ? ' linked' : ''}`} role="group" aria-label={`Cổng ${p.label}`}>
            <span className="wf-port-label">{p.label}</span>
            {!p.connected && !ctx.readOnly && (
              <button type="button" className="wf-plus nodrag nopan" aria-label={`Thêm bước sau cổng ${p.label}`}
                onClick={(e) => { e.stopPropagation(); ctx.openAdd({ stepId: step.id, port: p.key, label: p.label, el: e.currentTarget }) }}>
                <Icon name="plus" />
              </button>
            )}
            <Handle type="source" id={p.key} position={Position.Bottom} aria-label={`Nối từ cổng ${p.label}`} />
          </div>
        ))}
      </div>
    </div>
  )
}
export const StepNode = memo(StepNodeView)
