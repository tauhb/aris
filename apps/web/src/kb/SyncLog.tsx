import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { errText, fmtWhen, type KbSync, SYNC_KIND } from './types.ts'

type Run = Awaited<ReturnType<Rpc['kb']['syncs']['runs']>>[number]
const STATUS: Record<Run['status'], { text: string; cls: string }> = {
  ok: { text: 'Xong', cls: 'pos' }, partial: { text: 'Một phần', cls: 'warn' }, error: { text: 'Lỗi', cls: 'neg' }, needs_reauth: { text: 'Cần nối lại', cls: 'warn' },
}
const CHANGE: Record<Run['items'][number]['change'], { text: string; cls: string }> = {
  added: { text: 'Thêm', cls: 'pos' }, updated: { text: 'Sửa', cls: 'acc' }, removed: { text: 'Bỏ', cls: 'warn' }, failed: { text: 'Lỗi', cls: 'neg' },
}

/** "1 phút 12 giây", "5 giây". */
function duration(r: Run): string {
  const s = Math.max(0, Math.round((new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 1000))
  if (s < 60) return `${s} giây`
  return s % 60 ? `${Math.floor(s / 60)} phút ${s % 60} giây` : `${s / 60} phút`
}

/** "+3 thêm · 2 sửa · 1 bỏ · 35 giữ nguyên · 1 lỗi"; không đổi gì thì "không đổi gì". */
function statsText(st: Run['stats']): string {
  if (!st.added && !st.updated && !st.removed && !st.failed) return 'không đổi gì'
  return [st.added > 0 && `+${st.added} thêm`, st.updated > 0 && `${st.updated} sửa`, st.removed > 0 && `${st.removed} bỏ`, st.unchanged > 0 && `${st.unchanged} giữ nguyên`, st.failed > 0 && `${st.failed} lỗi`].filter(Boolean).join(' · ')
}

/** Panel phải "Nhật ký đồng bộ" (bản vẽ "Nhật ký"): mỗi lần chạy một thẻ, lần mới nhất mở sẵn các mục thay đổi. Điện thoại: toàn màn hình. */
export function SyncLog({ sync, onClose }: { sync: KbSync; onClose(): void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['kb-sync-runs', sync.id], queryFn: () => rpc.kb.syncs.runs({ id: sync.id }), refetchInterval: sync.running ? 5000 : false })
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const closeBtn = useRef<HTMLButtonElement>(null)
  // Mở panel thì đưa focus vào nút đóng; đóng thì trả focus về chỗ đã mở (nút ⋯ hoặc link "n lỗi").
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    closeBtn.current?.focus()
    return () => { if (back?.isConnected) back.focus() }
  }, [])
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [onClose])
  const runs = q.data ?? []
  return createPortal(
    <aside className="kb-log" aria-labelledby="kb-log-h">
      <header className="kb-log-head">
        <div><h2 id="kb-log-h">Nhật ký đồng bộ</h2><div className="kb-note">{`${sync.title} · ${SYNC_KIND[sync.kind].name} · 30 lần gần nhất`}</div></div>
        <button ref={closeBtn} type="button" className="icon-btn" aria-label="Đóng nhật ký" onClick={onClose}><Icon name="x" /></button>
      </header>
      <div className="kb-log-body">
        {q.isPending && <p className="kb-msg" role="status">Đang mở nhật ký…</p>}
        {q.isError && <div className="kb-load-err" role="alert"><span>{errText(q.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void q.refetch()}>Thử lại</button></div>}
        {q.data && !runs.length && <p className="kb-none">Chưa có lần chạy nào.</p>}
        <ol className="kb-log-list">
          {runs.map((r, i) => {
            const isOpen = open[r.id] ?? i === 0
            const st = STATUS[r.status]
            return (
              <li key={r.id} className="kb-log-run">
                <div className="kb-log-top">
                  <b>{fmtWhen(r.startedAt)}</b>
                  <span className="kb-note">{`${r.trigger === 'manual' ? 'Đồng bộ ngay' : 'theo lịch'} · ${duration(r)}`}</span>
                  <span className={`tag kb-st ${st.cls}`}>{st.text}</span>
                </div>
                {r.status !== 'error' || r.items.length || r.stats.unchanged ? <div className="kb-log-stats">{statsText(r.stats)}</div> : null}
                {r.error && <div className="kb-log-err">{r.error}</div>}
                {r.items.length > 0 && (
                  <button type="button" className="kb-sy-link" aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [r.id]: !isOpen }))}>{isOpen ? 'Ẩn các mục' : `Xem ${r.items.length} mục`}</button>
                )}
                {isOpen && r.items.length > 0 && (
                  <ul className="kb-log-items">
                    {r.items.map((it, k) => (
                      <li key={k}>
                        <span className={`tag kb-st ${CHANGE[it.change].cls}`}>{CHANGE[it.change].text}</span>
                        <span className="kb-log-t">{it.title}{it.reason && <small>{it.reason}</small>}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ol>
        <p className="kb-note">Mỗi lần chạy ghi tối đa 50 mục thay đổi hoặc lỗi. "Bỏ" là tệp đã mất ở nguồn và đã xoá khỏi Kho; bot không trích được tệp đó nữa.</p>
      </div>
    </aside>,
    document.body,
  )
}
