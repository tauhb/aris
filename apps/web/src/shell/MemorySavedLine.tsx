import '../styles/memory-review.css'
import { useContext, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { RpcContext } from '../lib/rpc.ts'

/** Thẻ runtime đăng sau lượt rà memory (GĐ 5F). id trùng id tin chứa thẻ; undone sau khi hoàn tác. */
export interface MemorySavedCard {
  kind: 'memory_saved'; id: string; botId: string; revisionBefore: number; revisionAfter: number
  ops: Array<{ op: 'add' | 'update' | 'delete'; id: string; text: string; before?: string }>
  ownerUserId: string; undone?: boolean
}

/** Dấu theo bản vẽ: thêm "+", sửa mũi tên vòng, xoá thùng rác; chữ chỉ cho trình đọc màn hình. */
const MARK = { add: { icon: 'plus', label: 'Thêm' }, update: { icon: 'restart', label: 'Sửa' }, delete: { icon: 'trash', label: 'Xoá' } } as const
const narrow = () => !!window.matchMedia?.('(max-width: 640px)').matches

/**
 * Dòng "Đã nhớ N điều · Xem · Hoàn tác" dưới câu trả lời (bản vẽ tu-nho). Xem: màn rộng mở ô ngay dưới dòng, bấm lại gập;
 * điện thoại mở tấm dưới có nút Hoàn tác. Hoàn tác chỉ chủ bot (`owner`); xong thì dòng thành "Đã hoàn tác".
 */
export function MemorySavedLine({ card, owner }: { card: MemorySavedCard; owner: boolean }) {
  const rpc = useContext(RpcContext)
  const [open, setOpen] = useState<'inline' | 'sheet' | null>(null)
  const [state, setState] = useState<'idle' | 'busy' | 'done' | string>(card.undone ? 'done' : 'idle')
  const done = state === 'done' || !!card.undone
  const title = `Đã nhớ ${card.ops.length} điều`
  async function undo() {
    if (!rpc) return
    setState('busy')
    try {
      await rpc.memory.undoReview({ cardId: card.id })
      setState('done'); setOpen(null)
    } catch (e) {
      setState((e as { code?: string }).code === 'NOT_FOUND' ? 'Không còn lần nhớ này để hoàn tác.' : (e as Error).message || 'Không hoàn tác được, thử lại sau.')
    }
  }
  const err = !done && state !== 'idle' && state !== 'busy' ? state : null
  const list = (
    <ul className="mem-saved-list" aria-label={title}>
      {card.ops.map((o) => (
        <li key={`${o.op}-${o.id}`}>
          <span className="mem-saved-ic"><Icon name={MARK[o.op].icon} /><span className="visually-hidden">{MARK[o.op].label}</span></span>
          <span>{o.text}</span>
        </li>
      ))}
    </ul>
  )
  return (
    <div className="mem-saved">
      <p className="mem-saved-line">
        <Icon name="book" />
        <span>{done ? 'Đã hoàn tác' : title}</span>
        {!done && <>
          <span className="faint">·</span>
          <button type="button" className="ss-act" aria-expanded={open !== null} onClick={() => setOpen(open ? null : narrow() ? 'sheet' : 'inline')}>Xem</button>
          {owner && <>
            <span className="faint">·</span>
            <button type="button" className="ss-act" disabled={state === 'busy'} onClick={() => void undo()}>Hoàn tác</button>
          </>}
        </>}
      </p>
      {open === 'inline' && !done && <div className="mem-saved-box">{list}</div>}
      {open === 'sheet' && !done && <>
        <button type="button" className="mem-sheet-back" aria-label="Đóng" tabIndex={-1} onClick={() => setOpen(null)} />
        <div className="mem-sheet" role="dialog" aria-modal="true" aria-label={title}>
          <header><b>{title}</b><button type="button" className="icon-btn" aria-label="Đóng" onClick={() => setOpen(null)}><Icon name="x" /></button></header>
          {list}
          {owner && <button type="button" className="mem-sheet-undo" disabled={state === 'busy'} onClick={() => void undo()}><Icon name="undo" />Hoàn tác</button>}
        </div>
      </>}
      {err && <p className="form-error small" role="alert">{err}</p>}
    </div>
  )
}
