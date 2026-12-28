// NC7: các khối của trang Memory theo bản vẽ (dòng "Đêm qua đã dọn", "Cần xem", "Đã quên").
import { fmtDay } from '../lib/time.ts'
import type { MemBatch, MemView } from './MemoryPanel.tsx'
import type { useRpc } from '../lib/rpc.ts'

type Rpc = ReturnType<typeof useRpc>
export type Suggestion = Awaited<ReturnType<Rpc['memory']['suggestions']>>[number]
type Forgot = NonNullable<MemView['forgotten']>[number]
type Who = Suggestion['keep']['by']

const whoName = (by: Who) => (by ? (by.me ? 'Bạn' : by.name) : 'Ai đó')

/** Các lô dọn đêm (sweep, expire) chưa hoàn tác trong 24 giờ: tổng mục đã bỏ, phần theo loại, id lô (mới trước). */
export function recentSweep(batches: MemBatch[], now = Date.now()) {
  const night = batches.filter((b) => (b.source === 'sweep' || b.source === 'expire') && !b.undone && now - new Date(b.at).getTime() < 24 * 3_600_000)
  if (!night.length) return null
  const gone = night.flatMap((b) => b.ops.filter((o) => o.kind === 'remove').map((o) => ({ source: b.source, issue: o.issue })))
  const count = (f: (x: (typeof gone)[number]) => boolean) => gone.filter(f).length
  const parts = ([[count((x) => x.source === 'expire'), 'hết hạn'], [count((x) => x.issue === 'duplicate'), 'trùng'], [count((x) => x.issue === 'conflict'), 'mâu thuẫn']] as const)
    .filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`)
  return { total: gone.length, parts, batchIds: night.map((b) => b.batchId) }
}

/** `canUndo` false (thành viên thường ở sổ chung): không có nút Hoàn tác. */
export function SweepLine({ batches, busy, canUndo, onOpen, onUndo }: { batches: MemBatch[]; busy: boolean; canUndo: boolean; onOpen(): void; onUndo(ids: string[]): void }) {
  const s = recentSweep(batches)
  if (!s) return null
  return (
    <div className="mem-swept" role="status">
      <span>{`Đêm qua đã dọn ${s.total} mục${s.parts.length ? ` · ${s.parts.join(', ')}` : ''}`}</span>
      <span aria-hidden="true"> · </span><button type="button" className="mem-link" onClick={onOpen}>Xem</button>
      {canUndo && <><span aria-hidden="true"> · </span><button type="button" className="mem-link" disabled={busy} onClick={() => onUndo(s.batchIds)}>Hoàn tác</button></>}
    </div>
  )
}

/** `canResolve` false thì đề xuất chỉ để xem (người xem không xoá được mục cũ). */
export function NeedsReview({ list, botName, busy, canResolve, onResolve }: { list: Suggestion[]; botName: string; busy: boolean; canResolve(s: Suggestion): boolean; onResolve(id: string, action: 'drop' | 'keep_both'): void }) {
  if (!list.length) return null
  const card = (c: Suggestion['keep'], old: boolean) => (
    <div className={`mem-card${old ? ' is-old' : ''}`} key={c.id}>
      <span className="mem-card-k">{old ? 'Mục cũ' : 'Mục mới'}</span>
      <p>{old ? <s>{c.text}</s> : c.text}</p>
      <span className="mem-card-by">{`${whoName(c.by)}${c.at ? ` · ${fmtDay(new Date(c.at))}` : ''}`}</span>
    </div>
  )
  return (
    <section className="mem-need" aria-labelledby="mem-need-h">
      <div className="mem-need-head"><h2 id="mem-need-h">Cần xem</h2><span className="mem-need-n num">{list.length}</span></div>
      <p className="mem-need-sub">{`${botName} không tự xoá ghi chú bạn dặn`}</p>
      {list.map((s) => (
        <div className="mem-need-item" key={s.id}>
          <h3>{s.issue === 'duplicate' ? 'Hai ghi chú có vẻ trùng nhau' : 'Hai ghi chú có vẻ mâu thuẫn'}</h3>
          <div className="mem-pair">{s.drop.map((d) => card(d, true))}{card(s.keep, false)}</div>
          {s.reason && <p className="mem-need-why">{`Lý do: ${s.reason}`}</p>}
          {canResolve(s) && <div className="mem-need-acts">
            <button type="button" className="cmp-btn" disabled={busy} onClick={() => onResolve(s.id, 'keep_both')}>Giữ cả hai</button>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => onResolve(s.id, 'drop')}>Xoá mục cũ</button>
          </div>}
        </div>
      ))}
    </section>
  )
}

export function Forgotten({ list, botName, busy, onRemove }: { list: Forgot[]; botName: string; busy: boolean; onRemove(id: string): void }) {
  if (!list.length) return null
  return (
    <section className="mem-forgot" aria-labelledby="mem-forgot-h">
      <h2 id="mem-forgot-h">Đã quên</h2>
      <p className="mem-forgot-sub">{`${botName} không tự học lại các chủ đề này. Bạn dặn nhớ lại thì dòng tự gỡ.`}</p>
      {list.map((f) => (
        <div className="mem-forgot-row" key={f.id}>
          <span className="mem-forgot-t">{f.topic}</span>
          <span className="mem-by">{`${whoName(f.by)} bảo quên${f.at ? ` · ${fmtDay(new Date(f.at))}` : ''}`}</span>
          {f.canEdit && <button type="button" className="cmp-btn sm" aria-label={`Gỡ ${f.topic}`} disabled={busy} onClick={() => onRemove(f.id)}>Gỡ</button>}
        </div>
      ))}
    </section>
  )
}
