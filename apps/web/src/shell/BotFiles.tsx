import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { fmtSize, isImage } from '../lib/files.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay, fmtListTime } from '../lib/time.ts'
import { Overlay } from '../routines/Overlay.tsx'
import { sinceDays } from './BotActivity.tsx'
import { useFileTrash } from './FileItem.tsx'
import { PanelSec } from './PanelSec.tsx'

interface BotRef { id: string; name: string; mascot: string }
const DAYS = [[30, '30 ngày qua'], [7, '7 ngày qua'], [0, 'Mọi lúc']] as const
/** Xem trước chữ tới cỡ này; lớn hơn thì tải về. */
const TEXT_PREVIEW_MAX = 256 * 1024
const isText = (mime: string, name: string) => mime.startsWith('text/') || mime === 'application/json' || /\.(md|csv|txt|json|log)$/i.test(name)
const extOf = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toUpperCase() ?? 'TỆP'
const url = (id: string) => `/api/files/${id}`

function fmtWhen(at: Date) {
  const hm = at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return new Date().toDateString() === at.toDateString() ? `Hôm nay ${hm}` : fmtDay(at)
}

/** Khối Tệp trong ngăn bot: vài tệp gần nhất, "Xem tất cả" mở hộp lớn. */
export function BotFiles({ bot, tick }: { bot: BotRef; tick?: string }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['bot-files', bot.id, 'recent', tick], queryFn: () => rpc.files.list({ botId: bot.id, limit: 2 }), refetchInterval: 30_000, placeholderData: keepPreviousData })
  const [all, setAll] = useState(false)
  const items = q.data?.items ?? []
  return (
    <PanelSec title="Tệp của bot" meta={q.data ? q.data.total : undefined}>
      {q.data && items.length === 0 && <p className="psec-empty">Chưa có tệp nào.</p>}
      {items.map((f) => (
        <a key={f.id} className="p-row plain" href={url(f.id)} download={f.name}><span className="t">{f.name}</span><time>{fmtListTime(new Date(f.createdAt))}</time></a>
      ))}
      {/* Hết tệp vẫn mở được: còn thùng rác bên trong. */}
      {q.data && <button type="button" className="p-all" onClick={() => setAll(true)}>Xem tất cả</button>}
      {all && <FilesDialog bot={bot} onClose={() => setAll(false)} />}
    </PanelSec>
  )
}

function TextPreview({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['file-text', id], queryFn: async () => { const r = await fetch(url(id), { credentials: 'include' }); if (!r.ok) throw new Error('Không đọc được tệp'); return r.text() } })
  if (q.error) return <p className="form-error" role="alert">{(q.error as Error).message}</p>
  return <pre className="bx-text">{q.data ?? 'Đang tải…'}</pre>
}

/** Tệp trong thùng rác mà người xem khôi phục được. */
function TrashList({ botId }: { botId: string }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['bot-files', botId, 'trash'], queryFn: () => rpc.files.trash({ botId }) })
  const act = useFileTrash()
  // Dòng vừa khôi phục biến mất: tiêu điểm sang dòng kế, hết dòng thì về nút "Thùng rác".
  const box = useRef<HTMLDivElement>(null), from = useRef<{ id: string; i: number } | null>(null)
  useEffect(() => {
    const was = from.current
    if (!was || act.isPending || (!act.error && q.data?.items.some((f) => f.id === was.id))) return
    from.current = null
    const next = box.current?.querySelectorAll<HTMLElement>('.bx-file button') ?? []
    const to = next[Math.min(was.i, next.length - 1)] ?? box.current?.parentElement?.querySelector<HTMLElement>('.bx-seg [aria-pressed="true"]')
    to?.focus()
  }, [act.isPending, act.error, q.data])
  return (
    <div ref={box}>
      <p className="bx-note">Giữ 30 ngày. Bản bot đã chép vào máy của nó không bị xoá.</p>
      {q.isSuccess && q.data.items.length === 0 && <p className="bx-empty">Thùng rác trống.</p>}
      {(q.error || act.error) && <p className="form-error bx-empty" role="alert">{(q.error ?? act.error)!.message}</p>}
      {q.data?.items.map((f, i) => (
        <div key={f.id} className="bx-fwrap">
          <div className="bx-file trashed">
            <span className="bx-thumb" aria-hidden="true">{extOf(f.name)}</span>
            <span className="n" title={f.name}>{f.name}</span>
            <span className="m">{fmtSize(f.size)}</span>
            <span className="m">Xoá {fmtWhen(new Date(f.deletedAt))}</span>
            <button type="button" className="cmp-btn sm" aria-label={`Khôi phục ${f.name}`} disabled={act.isPending} onClick={() => { from.current = { id: f.id, i }; act.mutate({ id: f.id, restore: true }) }}>Khôi phục</button>
          </div>
        </div>
      ))}
    </div>
  )
}

function FilesDialog({ bot, onClose }: { bot: BotRef; onClose(): void }) {
  const rpc = useRpc()
  const [days, setDays] = useState(30), [typed, setTyped] = useState(''), [text, setText] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [trash, setTrash] = useState(false)
  useEffect(() => { const t = setTimeout(() => setText(typed.trim()), 300); return () => clearTimeout(t) }, [typed])
  const q = useInfiniteQuery({
    queryKey: ['bot-files', bot.id, 'all', days, text],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => rpc.files.list({ botId: bot.id, limit: 30, cursor: pageParam, ...(days ? { from: sinceDays(days) } : {}), ...(text ? { text } : {}) }),
    getNextPageParam: (p) => p.next,
    placeholderData: keepPreviousData,
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <Overlay onClose={onClose}>
      <section className="bx" role="dialog" aria-modal="true" aria-labelledby="bx-f">
        <header className="bx-head" id="bx-f"><Mascot id={bot.mascot} size={24} />Tệp của {bot.name}<button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></header>
        <fieldset className="seg bx-seg" aria-label="Loại">
          <button type="button" aria-pressed={!trash} onClick={() => setTrash(false)}>Tệp đã gửi</button>
          <button type="button" aria-pressed={trash} onClick={() => setTrash(true)}>Thùng rác</button>
        </fieldset>
        {trash ? <TrashList botId={bot.id} /> : <>
        <fieldset className="bx-tools two" aria-label="Lọc tệp">
          <select aria-label="Ngày" value={days} onChange={(e) => setDays(Number(e.target.value))}>{DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <input aria-label="Tìm tệp" placeholder="Tìm theo tên tệp" value={typed} onChange={(e) => setTyped(e.target.value)} />
        </fieldset>
        {q.isSuccess && items.length === 0 && <p className="bx-empty">Không có tệp nào khớp.</p>}
        {q.error && <p className="form-error bx-empty" role="alert">{(q.error as Error).message}</p>}
        {items.map((f) => {
          const at = new Date(f.createdAt)
          const previewable = isImage(f.mime) || (isText(f.mime, f.name) && f.size <= TEXT_PREVIEW_MAX)
          return (
            <div key={f.id} className="bx-fwrap">
              <div className="bx-file">
                <span className="bx-thumb" aria-hidden="true">{isImage(f.mime) ? <img src={url(f.id)} alt="" loading="lazy" /> : extOf(f.name)}</span>
                {previewable
                  ? <button type="button" className="n" aria-expanded={open === f.id} onClick={() => setOpen(open === f.id ? null : f.id)}>{f.name}</button>
                  : <span className="n">{f.name}</span>}
                <span className="m">{fmtSize(f.size)}</span>
                <span className="m">{fmtWhen(at)}</span>
                <a className="icon-btn" href={url(f.id)} download={f.name} aria-label={`Tải ${f.name}`}><Icon name="download" /></a>
              </div>
              {open === f.id && (isImage(f.mime) ? <img className="bx-img" src={url(f.id)} alt={f.name} /> : <TextPreview id={f.id} />)}
            </div>
          )
        })}
        {q.hasNextPage && <div className="bx-more"><button type="button" className="cmp-btn sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Tải thêm</button></div>}
        </>}
      </section>
    </Overlay>
  )
}
