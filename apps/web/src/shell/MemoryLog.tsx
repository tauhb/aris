// NC7: ngăn Nhật ký của một sổ (bản vẽ đã duyệt): mỗi lô một dòng, Hoàn tác từng lô, cuối ngăn là 20 bản cũ (khôi phục cả sổ).
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../components/Icon.tsx'
import { fmtDayTime } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { dmOf, type MemBatch, type MemDoc, type MemView, Revisions } from './MemoryPanel.tsx'

type Op = MemBatch['ops'][number]
const n = (b: MemBatch, k: Op['kind']) => b.ops.filter((o) => o.kind === k).length

export function sourceLabel(b: MemBatch, botName: string): { text: string; tone: 'pos' | 'quiet' | 'info' | 'warn' | 'neutral' } {
  if (b.source === 'sweep') return { text: 'Dọn đêm', tone: 'pos' }
  if (b.source === 'expire') return { text: 'Hết hạn', tone: 'quiet' }
  if (b.source === 'review') return { text: `${botName} tự nhớ`, tone: 'info' }
  if (b.source === 'forget') return { text: 'Lệnh quên', tone: 'warn' }
  if (b.source === 'undo') return { text: 'Hoàn tác', tone: 'neutral' }
  if (b.source === 'bot') return { text: `${b.by?.name ?? botName} ghi`, tone: 'neutral' }
  return { text: b.by?.me ? 'Bạn sửa' : `${b.by?.name ?? 'Người'} sửa`, tone: 'neutral' }
}

export function batchTitle(b: MemBatch): string {
  const rm = n(b, 'remove')
  if (b.source === 'forget') {
    const topic = b.ops.find((o) => o.kind === 'forget_add')?.after?.text
    if (topic) return `Quên “${topic}”`
  }
  if (b.source === 'sweep') {
    const kinds = new Set(b.ops.map((o) => o.issue))
    return `Bỏ ${rm} mục ${kinds.size > 1 ? 'trùng hoặc mâu thuẫn' : kinds.has('conflict') ? 'mâu thuẫn' : 'trùng'}`
  }
  if (b.source === 'expire') return `Xoá ${rm} mục hết hạn`
  const parts = ([[n(b, 'add'), 'Thêm'], [n(b, 'edit'), 'Sửa'], [rm, 'Xoá']] as const).filter(([k]) => k > 0).map(([k, w]) => `${w} ${k} mục`)
  if (parts.length) return parts.join(', ')
  const back = b.ops.find((o) => o.kind === 'forget_remove')?.before?.text
  if (back) return `Gỡ “${back}” khỏi Đã quên`
  const forgot = b.ops.find((o) => o.kind === 'forget_add')?.after?.text
  return forgot ? `Quên “${forgot}”` : 'Ghi sổ'
}

const expOf = (s: { exp?: string } | null) => (s?.exp ? ` (hết ${dmOf(s.exp)})` : '')

function Line({ sign, tone, children }: { sign: '+' | '−' | '⊘'; tone: string; children: ReactNode }) {
  return <li className={`mem-op is-${tone}`}><span className="mem-op-sign" aria-hidden="true">{sign}</span>{children}</li>
}

function OpLines({ o }: { o: Op }) {
  const out = <Line sign="−" tone="neg"><s>{o.before?.text}{expOf(o.before)}</s></Line>
  const inn = <Line sign="+" tone="pos"><span>{o.after?.text}{expOf(o.after)}</span></Line>
  if (o.kind === 'add') return inn
  if (o.kind === 'remove') return out
  if (o.kind === 'edit') return <>{out}{inn}</>
  if (o.kind === 'forget_add') return <Line sign="⊘" tone="warn"><span>{o.after?.text}</span></Line>
  return <Line sign="⊘" tone="warn"><span>{`Gỡ khỏi Đã quên: ${o.before?.text ?? ''}`}</span></Line>
}

export function MemoryLog({ doc, title, botName, current, canRestore, canUndo = canRestore, batches, busy, note, error, onUndo, onRestored, onClose }: {
  doc: MemDoc; title: string; botName: string; current: number; canRestore: boolean; /** Không đủ quyền hoàn tác thì không có nút Hoàn tác từng lô. */ canUndo?: boolean
  batches: MemBatch[]; busy: boolean; note: string | null; error?: string | null
  onUndo(ids: string[]): void; onRestored(v: MemView): void; onClose(): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose })
  const [old, setOld] = useState(false)
  useEffect(() => { box.current?.querySelector<HTMLElement>('button')?.focus() }, [])
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="ng mem-log" role="dialog" aria-modal="true" aria-labelledby="mem-log-h">
        <div className="ng-head"><h2 id="mem-log-h">{`Nhật ký · ${title}`}</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={requestClose}><Icon name="x" /></button></div>
        <p className="mem-log-sum">Mỗi lần ghi là một dòng. Hoàn tác chỉ đảo đúng lần đó, không làm mất các sửa sau. Giữ 90 ngày.</p>
        {error && <p className="form-error mem-log-err" role="alert">{error}</p>}
        {note && !error && <p className="mem-note-line" role="status">{note}</p>}
        <div className="mem-log-list">
          {batches.length === 0 && <p className="mem-empty">Chưa có lần ghi nào.</p>}
          {batches.map((b) => {
            const s = sourceLabel(b, botName)
            const t = batchTitle(b)
            return (
              <div className="mem-batch" key={b.batchId}>
                <div className="mem-batch-head">
                  <span className={`mem-src is-${s.tone}`}>{s.text}</span>
                  <b>{t}</b>
                  <span className="faint small">{fmtDayTime(new Date(b.at))}</span>
                  {b.undone ? <span className="faint small mem-batch-end">Đã hoàn tác</span>
                    : canUndo && <button type="button" className="cmp-btn sm mem-batch-end" aria-label={`Hoàn tác: ${t}`} disabled={busy} onClick={() => onUndo([b.batchId])}>Hoàn tác</button>}
                </div>
                {/* biome-ignore lint/suspicious/noArrayIndexKey: dòng trong một lô không đổi thứ tự và một mục có thể có nhiều dòng */}
                <ul className="mem-ops">{b.ops.map((o, i) => <OpLines o={o} key={`${o.itemId}-${i}`} />)}</ul>
              </div>
            )
          })}
        </div>
        <button type="button" className="mem-fold" aria-expanded={old} onClick={() => setOld(!old)}><Icon name="chevron" />20 bản cũ của sổ (khôi phục cả sổ)</button>
        {old && <Revisions doc={doc} current={current} canRestore={canRestore} onRestored={onRestored} />}
      </div>
    </div>
  )
}
