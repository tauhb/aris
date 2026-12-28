import { type ReactNode, useEffect, useId, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { locLabel } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { kbPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay, fmtHm } from '../lib/time.ts'
import { PageTop } from '../pages/PageFrame.tsx'
import { KbCrumbs } from './CollectionView.tsx'
import { StatusPill, useKbSources, useReplaceFile } from './SourceTable.tsx'
import { useKbRefresh } from './useKbRefresh.ts'
import { errText, kindLabel, type KbCollection, type KbSource } from './types.ts'

/** Id đoạn trong `#chunk-<id>` (link mở từ trích dẫn); `#doan-` là dạng cũ. */
const PAGE = 100
const hashChunk = () => (/^#(?:chunk|doan)-(.+)$/.exec(location.hash)?.[1] ?? null)

/** Khung sửa mục soạn tay ngay trên trang nguồn: tiêu đề + Markdown, "Huỷ" về bản đã lưu, "Lưu" gọi kb.updateNote. */
function NoteEditor({ src, initial }: { src: KbSource; initial: { title: string; body: string } }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const refresh = useKbRefresh(src.collectionId)
  const id = useId()
  const [saved, setSaved] = useState(initial)
  const [title, setTitle] = useState(initial.title)
  const [body, setBody] = useState(initial.body)
  const save = useMutation({
    mutationFn: (v: { title: string; body: string }) => rpc.kb.updateNote({ id: src.id, ...v }).then(() => v),
    onSuccess: (v) => {
      setSaved(v)
      void refresh()
      void qc.invalidateQueries({ queryKey: ['kb-note', src.id] })
      void qc.invalidateQueries({ queryKey: ['kb-chunks', src.id] })
    },
  })
  const dirty = title !== saved.title || body !== saved.body
  const ready = dirty && !!title.trim() && !save.isPending
  return (
    <form className="kb-note-ed" aria-label="Sửa mục soạn tay" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate({ title: title.trim(), body }) }}>
      <p className="kb-note">Sửa ngay tại đây; lưu xong bot dùng bản mới sau vài giây.</p>
      <div className="field"><label htmlFor={`${id}t`}>Tiêu đề</label><input id={`${id}t`} value={title} maxLength={200} onChange={(e) => { setTitle(e.target.value); save.reset() }} /></div>
      <div className="field"><label htmlFor={`${id}b`}>Nội dung (Markdown)</label><textarea id={`${id}b`} className="kb-md" value={body} maxLength={200_000} onChange={(e) => { setBody(e.target.value); save.reset() }} /></div>
      {save.error && <p className="form-error" role="alert">{errText(save.error)}</p>}
      {save.isSuccess && <p className="kb-msg" role="status">Đã lưu, đang xử lý lại.</p>}
      <div className="kb-add-acts">
        <button type="button" className="cmp-btn" disabled={!dirty || save.isPending} onClick={() => { setTitle(saved.title); setBody(saved.body) }}>Huỷ</button>
        <button type="submit" className="btn-primary" disabled={!ready}>Lưu</button>
      </div>
    </form>
  )
}

/** Mục soạn tay: đọc tiêu đề và nội dung rồi mới dựng khung sửa (để chữ đang gõ không bị bản tải về ghi đè). */
function NoteBox({ src }: { src: KbSource }) {
  const rpc = useRpc()
  const note = useQuery({ queryKey: ['kb-note', src.id], queryFn: () => rpc.kb.note({ id: src.id }), staleTime: Infinity })
  if (note.isError) return <p className="form-error" role="alert">{errText(note.error)}</p>
  return note.data ? <NoteEditor src={src} initial={note.data} /> : null
}

/** Dòng "Thêm từ lỗ hổng: <tên chủ đề>" của nguồn tạo từ "Thêm vào bộ". Chủ đề đã mất hay không đọc được thì chỉ nói chung. Trang Quản trị không có tab nên không có link. */
function GapFrom({ title, href }: { title?: string; href: string | null }) {
  if (!title) return <span className="kb-faint">Thêm từ lỗ hổng tri thức</span>
  const name = href ? <a href={href} onClick={(e) => { e.preventDefault(); navigate(href) }}>{title}</a> : title
  return <span className="kb-faint">Thêm từ lỗ hổng: {name}</span>
}

/**
 * Xem một nguồn (bản vẽ "3. Xem nguồn"): tên, Tải tệp gốc / Thay tệp (tệp), dòng meta, danh sách đoạn bot đọc được (100 đoạn một trang).
 * Link có `#chunk-<id>` (mở từ trích dẫn) thì cuộn tới và viền màu nhấn đoạn đó. Mục soạn tay sửa được tại chỗ.
 */
export function SourceView({ collection, sourceId, adminBack }: {
  collection: KbCollection; sourceId: string
  /** Trang Quản trị: đường dẫn quay về bộ (/admin/knowledge/<bộ>); đầu trang kiểu quản trị, không có đường dẫn Kho. */
  adminBack?: string
}) {
  const rpc = useRpc()
  const sources = useKbSources(collection.id)
  const replace = useReplaceFile(collection.id)
  const src = sources.data?.find((s) => s.id === sourceId)
  // Trang đầu đang xem bắt đầu từ đoạn thứ `start` (bội của 100): đoạn mở từ trích dẫn nằm sau 100 đoạn đầu thì nhảy tới trang chứa nó.
  const [start, setStart] = useState(0)
  const chunks = useInfiniteQuery({
    queryKey: ['kb-chunks', sourceId, src?.processedAt ? new Date(src.processedAt).getTime() : null, start],
    queryFn: ({ pageParam }) => rpc.kb.chunks({ sourceId, ...(pageParam ? { offset: pageParam } : {}) }),
    initialPageParam: start,
    getNextPageParam: (last, _all, at) => (at + last.items.length < last.total && last.items.length ? at + last.items.length : undefined),
    getPreviousPageParam: (_first, _all, at) => (at > 0 ? Math.max(0, at - PAGE) : undefined),
    enabled: !!src,
  })
  const [current, setCurrent] = useState(hashChunk)
  useEffect(() => { const on = () => setCurrent(hashChunk()); addEventListener('hashchange', on); return () => removeEventListener('hashchange', on) }, [])
  const items = chunks.data?.pages.flatMap((p) => p.items) ?? []
  const total = chunks.data?.pages[0]?.total ?? 0
  const first = chunks.data?.pageParams[0] as number | undefined ?? start
  const found = !!current && items.some((c) => c.id === current)
  // Đoạn trong link chưa có trong các trang đã tải: hỏi kb.chunk lấy thứ tự của nó rồi tải trang chứa nó.
  const target = useQuery({
    queryKey: ['kb-chunk', current], queryFn: () => rpc.kb.chunk({ chunkId: current! }), retry: false,
    enabled: !!current && !!chunks.data && !chunks.isFetching && !found,
  })
  useEffect(() => {
    const t = target.data
    if (!t || t.sourceId !== sourceId || found) return
    const at = Math.floor(t.ord / PAGE) * PAGE
    if (at !== start) setStart(at)
  }, [target.data, sourceId, found, start])
  useEffect(() => { if (found) document.getElementById(`chunk-${current}`)?.scrollIntoView?.({ block: 'center' }) }, [found, current])
  const back = adminBack ?? kbPath({ collectionId: collection.id })
  const top = (title: string, acts?: ReactNode) => (adminBack ? (
    <div className="adm-head">
      <div>
        <button type="button" className="adm-ghost" onClick={() => navigate(adminBack)}><Icon name="back" />{collection.name}</button>
        <h1 className="adm-h">{title}</h1>
      </div>
      {acts && <div className="kb-adm-acts">{acts}</div>}
    </div>
  ) : <PageTop title={title} back={back}>{acts}</PageTop>)
  const body = adminBack ? 'kb-page kb-adm' : 'pg-body kb-page'
  if (sources.isError) return <>{top('Nguồn')}<div className={body}><div className="kb-load-err" role="alert"><span>{errText(sources.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void sources.refetch()}>Thử lại</button></div></div></>
  if (!sources.data) return null
  if (!src) return <>{top('Nguồn')}<div className={body}>{!adminBack && <KbCrumbs collection={collection} source />}<p className="kb-none" role="status">Nguồn đã xoá hoặc anh không có quyền xem.</p></div></>
  const file = src.kind === 'file'
  const meta = [kindLabel(src), `${src.chunkCount} đoạn`, `${src.charCount.toLocaleString('vi-VN')} ký tự`]
  const meta2 = [src.processedAt ? `Xử lý lúc ${fmtHm(src.processedAt)}, ${fmtDay(new Date(src.processedAt))}` : null, `${src.addedByName} thêm`].filter(Boolean)
  return (<>
    {top(src.title, file ? <>
      <a className="cmp-btn sm" href={`/api/kb/sources/${src.id}/file`} download>Tải tệp gốc</a>
      {collection.canEdit && <button type="button" className="cmp-btn sm" disabled={replace.busy} onClick={() => replace.pick(src.id)}>Thay tệp</button>}
    </> : undefined)}
    <div className={`${body} kb-srcv`}>
      {replace.el}
      {!adminBack && <KbCrumbs collection={collection} source />}
      <div className="kb-meta">
        <StatusPill status={src.status} />
        <span className="num">{meta.join(' · ')}</span>
        <span className="kb-faint">{meta2.join(' · ')}</span>
        {src.gapTopicId && <GapFrom title={src.gapTopicTitle} href={adminBack ? null : kbPath({ collectionId: collection.id, tab: 'gaps' })} />}
      </div>
      {src.status === 'error' && src.error && <p className="form-error">{src.error}</p>}
      {replace.msg && <p className={replace.error ? 'form-error' : 'kb-msg'} role={replace.error ? 'alert' : 'status'}>{replace.msg}</p>}
      {src.kind === 'note' && collection.canEdit && <NoteBox src={src} />}
      <p className="kb-note">Đây là chữ bot đọc được sau khi trích. Đoạn nào sai hoặc thiếu thì sửa tệp gốc rồi Thay tệp.</p>
      {chunks.isError && <div className="kb-load-err" role="alert"><span>{errText(chunks.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void chunks.refetch()}>Thử lại</button></div>}
      {chunks.hasPreviousPage && <div className="kb-more-row"><button type="button" className="cmp-btn sm" disabled={chunks.isFetchingPreviousPage} onClick={() => void chunks.fetchPreviousPage()}>Xem đoạn trước</button></div>}
      {items.length > 0 && (
        <ol className="kb-chunks" aria-label="Các đoạn">
          {items.map((c) => {
            const where = locLabel(c.loc)
            const cur = c.id === current
            return (
              <li key={c.id} id={`chunk-${c.id}`} className="kb-chunk" data-current={cur ? 'true' : undefined}>
                <div className="kb-chunk-h"><span className="num">{where ? `Đoạn ${c.ord + 1} · ${where}` : `Đoạn ${c.ord + 1}`}</span>{cur && <span className="kb-from">Mở từ trích dẫn</span>}</div>
                <p>{c.text}</p>
              </li>
            )
          })}
        </ol>
      )}
      {chunks.data && items.length === 0 && <p className="kb-none">Nguồn chưa có đoạn nào.</p>}
      {total > 0 && (
        <div className="kb-more-row">
          <span className="kb-faint num">{`Đoạn ${first + 1}–${first + items.length} của ${total}`}</span>
          {chunks.hasNextPage && <button type="button" className="cmp-btn sm" disabled={chunks.isFetchingNextPage} onClick={() => void chunks.fetchNextPage()}>Xem tiếp</button>}
        </div>
      )}
    </div>
  </>)
}
