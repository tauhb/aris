import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { adminKbPath, kbLibPath, kbPath, kbTabOf, navigate, useSearch } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay, fmtHm } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { Confirm } from './Confirm.tsx'
import { KbRowMenu, type KbMenuItem } from './KbRowMenu.tsx'
import { useKbRefresh } from './useKbRefresh.ts'
import { FactsTab, useKbFacts } from './FactsTab.tsx'
import { GapsTab } from './GapsTab.tsx'
import { SyncRows } from './SyncRows.tsx'
import { LibrarianTab } from './librarian/LibrarianTab.tsx'
import { PageList } from './librarian/PageList.tsx'
import { errText, isBusy, kindLabel, type KbCollection, type KbSource, type KbSync, STATUS } from './types.ts'
import { replaceKbFile } from './upload.ts'

/** Pill trạng thái nguồn, dùng chung cho bảng nguồn và trang xem nguồn. */
export function StatusPill({ status }: { status: KbSource['status'] }) {
  const s = STATUS[status]
  return <span className={`tag kb-st ${s.cls}`}>{s.text}</span>
}

/**
 * Danh sách nguồn của một bộ; còn nguồn đang chờ / đang xử lý thì hỏi lại mỗi 5 giây.
 * Hết nguồn đang xử lý thì tải lại danh sách bộ để số đoạn, số lỗi ở cột trái khớp bảng.
 */
export function useKbSources(collectionId: string) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['kb-sources', collectionId], queryFn: () => rpc.kb.sources({ collectionId }),
    refetchInterval: (q: { state: { data?: KbSource[] } }) => (q.state.data?.some(isBusy) ? 5000 : false),
  })
  const busy = q.data ? q.data.some(isBusy) : null
  const was = useRef(busy)
  useEffect(() => {
    if (was.current === true && busy === false) void qc.invalidateQueries({ queryKey: ['kb-list'] })
    was.current = busy
  }, [busy, qc])
  return q
}

/** Đồng bộ định kỳ của bộ; có đồng bộ đang chạy hoặc đang chờ chạy thì hỏi lại mỗi 5 giây. */
/** `watch`: chỉ một chỗ (bảng nguồn) bật, để việc tải lại khi chạy xong chỉ xảy ra một lần. */
export function useKbSyncs(collectionId: string, watch = false) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['kb-syncs', collectionId], queryFn: () => rpc.kb.syncs.list({ collectionId }),
    refetchInterval: (q: { state: { data?: KbSync[] } }) => (q.state.data?.some((s) => s.running || s.queued) ? 5000 : false),
  })
  // Một đồng bộ vừa chạy xong: nguồn con và số đoạn đã đổi, tải lại bảng nguồn và danh sách bộ.
  const running = q.data ? q.data.filter((s) => s.running).map((s) => s.id) : null
  const was = useRef<string[] | null>(running)
  useEffect(() => {
    if (watch && was.current?.some((id) => !running?.includes(id))) void Promise.all([qc.invalidateQueries({ queryKey: ['kb-sources', collectionId] }), qc.invalidateQueries({ queryKey: ['kb-list'] })])
    was.current = running
  }, [running?.join(','), collectionId, qc, watch]) // eslint-disable-line react-hooks/exhaustive-deps
  return q
}

/** SyncForm, SyncRows (NC6c) lấy hàm tải lại từ đây; định nghĩa ở useKbRefresh.ts (NC6d). */
export { useKbRefresh }

/** Ô chọn tệp ẩn để "Thay tệp": gọi `pick(sourceId)` rồi trình duyệt mở hộp chọn tệp. */
export function useReplaceFile(collectionId: string) {
  const input = useRef<HTMLInputElement>(null)
  const target = useRef<string | null>(null)
  const refresh = useKbRefresh(collectionId)
  const [msg, setMsg] = useState<string | null>(null)
  const go = useMutation({
    mutationFn: (v: { id: string; file: File }) => replaceKbFile(v.id, v.file),
    onMutate: () => setMsg(null),
    onSuccess: () => { setMsg('Đã thay tệp, đang xử lý lại.'); void refresh() },
    onError: (e) => setMsg(errText(e)),
  })
  const pick = (id: string) => { target.current = id; input.current?.click() }
  const el = (
    <input ref={input} type="file" className="visually-hidden" tabIndex={-1} aria-hidden="true"
      onChange={(e) => { const f = e.target.files?.[0]; const id = target.current; e.target.value = ''; if (f && id) go.mutate({ id, file: f }) }} />
  )
  return { pick, el, msg, error: go.isError, busy: go.isPending }
}

/** Hộp đổi tên nguồn. */
function RenameDialog({ src, onClose }: { src: KbSource; onClose(): void }) {
  const rpc = useRpc()
  const refresh = useKbRefresh(src.collectionId)
  const [title, setTitle] = useState(src.title)
  const save = useMutation({ mutationFn: () => rpc.kb.renameSource({ id: src.id, title: title.trim() }), onSuccess: async () => { await refresh(); onClose() } })
  const box = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose, busy: save.isPending })
  useEffect(() => { input.current?.focus(); input.current?.select() }, [])
  const ready = !!title.trim() && title.trim() !== src.title && !save.isPending
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={box} className="cmp-dialog" role="dialog" aria-modal="true" aria-labelledby="kb-rn-h" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }}>
        <h2 id="kb-rn-h">Đổi tên nguồn</h2>
        <div className="field"><label htmlFor="kb-rn-t">Tên nguồn</label><input id="kb-rn-t" ref={input} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></div>
        {save.error && <p className="form-error" role="alert">{errText(save.error)}</p>}
        <div className="cmp-dacts">
          <button type="button" className="cmp-btn" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ready}>Lưu</button>
        </div>
      </form>
    </div>
  )
}

/** Menu ⋯ của một dòng nguồn: Đổi tên, Thay tệp (tệp), Lấy lại (URL), Tải tệp gốc (tệp), Thử lại (khi lỗi), Xoá nguồn. Bộ chỉ đọc thì chỉ còn Tải tệp gốc. */
function RowMenu({ s, canEdit, onRename, onReplace, onRetry, onDelete }: { s: KbSource; canEdit: boolean; onRename(): void; onReplace(): void; onRetry(): void; onDelete(): void }) {
  const file = s.kind === 'file'
  const items: KbMenuItem[] = [
    ...(canEdit ? [{ label: 'Đổi tên', onSelect: onRename }] : []),
    ...(canEdit && file ? [{ label: 'Thay tệp', onSelect: onReplace }] : []),
    ...(canEdit && s.kind === 'url' ? [{ label: 'Lấy lại', onSelect: onRetry }] : []),
    ...(file ? [{ label: 'Tải tệp gốc', href: `/api/kb/sources/${s.id}/file`, download: true }] : []),
    ...(canEdit && s.status === 'error' && s.kind !== 'url' ? [{ label: 'Thử lại', onSelect: onRetry }] : []),
    ...(canEdit ? [{ label: 'Xoá nguồn', onSelect: onDelete, danger: true }] : []),
  ]
  return <KbRowMenu label={`Thao tác với ${s.title}`} items={items} />
}

/** Bảng nguồn (bản vẽ "2. Chi tiết bộ"): Tên, Loại, Trạng thái, Đoạn, Người thêm, Ngày, menu ⋯. Cuộn ngang trong khung khi hẹp. */
function Sources({ collection, sourcePath }: { collection: KbCollection; sourcePath?: (sourceId: string) => string }) {
  const rpc = useRpc()
  const q = useKbSources(collection.id)
  const syncs = useKbSyncs(collection.id, true)
  const refresh = useKbRefresh(collection.id)
  const replace = useReplaceFile(collection.id)
  const [renaming, setRenaming] = useState<KbSource | null>(null)
  const [deleting, setDeleting] = useState<KbSource | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const retry = useMutation({ mutationFn: (id: string) => rpc.kb.retrySource({ id }), onMutate: () => setNote(null), onSuccess: () => void refresh(), onError: (e) => setNote(errText(e)) })
  const del = useMutation({ mutationFn: (id: string) => rpc.kb.deleteSource({ id }), onSuccess: async () => { setDeleting(null); await refresh() } })
  if (q.isError) return <div className="kb-load-err" role="alert"><span>{errText(q.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void q.refetch()}>Thử lại</button></div>
  if (!q.data) return null
  const manual = q.data.filter((s) => !s.syncId)
  const synced = q.data.filter((s) => s.syncId)
  if (!q.data.length && !syncs.data?.length) return <p className="kb-none">{collection.canEdit ? 'Bộ chưa có nguồn nào. Bấm "Thêm nguồn" để tải tệp, lấy trang web hoặc soạn tay.' : 'Bộ chưa có nguồn nào.'}</p>
  return (<>
    {replace.el}
    {(note || replace.msg) && <p className={note || replace.error ? 'form-error' : 'kb-msg'} role={note || replace.error ? 'alert' : 'status'}>{note ?? replace.msg}</p>}
    <div className="kb-table-wrap">
      <table className="kb-table">
        <thead><tr><th scope="col">Tên</th><th scope="col">Loại</th><th scope="col">Trạng thái</th><th scope="col" className="num">Đoạn</th><th scope="col">Người thêm</th><th scope="col">Ngày</th><th scope="col"><span className="visually-hidden">Thao tác</span></th></tr></thead>
        <tbody>
          <SyncRows collection={collection} sources={synced} sourcePath={sourcePath} />
          {manual.map((s) => {
            const href = sourcePath ? sourcePath(s.id) : kbPath({ collectionId: collection.id, sourceId: s.id })
            const fetched = s.kind === 'url' && s.processedAt ? `Lấy lúc ${fmtHm(s.processedAt)}, ${fmtDay(new Date(s.processedAt))}` : null
            return (
              <tr key={s.id}>
                <td className="kb-name">
                  <a href={href} onClick={(e) => { e.preventDefault(); navigate(href) }}>{s.title}</a>
                  {fetched && <small>{fetched}</small>}
                </td>
                <td>{kindLabel(s)}</td>
                <td className="kb-stc">
                  <StatusPill status={s.status} />
                  {s.status === 'ready_lexical' && <small>Chưa có vector, tự bù sau</small>}
                  {s.status === 'error' && s.error && <small className="kb-err">{s.error}</small>}
                </td>
                <td className="num">{isBusy(s) ? '–' : s.chunkCount}</td>
                <td>{s.addedByName}</td>
                <td className="num">{fmtDay(new Date(s.createdAt))}</td>
                <td className="kb-acts">
                  <RowMenu s={s} canEdit={collection.canEdit} onRename={() => setRenaming(s)} onReplace={() => replace.pick(s.id)}
                    onRetry={() => retry.mutate(s.id)} onDelete={() => { del.reset(); setDeleting(s) }} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
    {renaming && <RenameDialog src={renaming} onClose={() => setRenaming(null)} />}
    {deleting && <Confirm title={`Xoá nguồn "${deleting.title}"?`} body="Các đoạn của nguồn này bị xoá theo, bot sẽ không tìm thấy nữa." busy={del.isPending}
      error={del.error ? errText(del.error) : null} onOk={() => del.mutate(deleting.id)} onClose={() => setDeleting(null)} />}
  </>)
}

/**
 * Tab "Bot dùng bộ này": bot trong space mà người xem quản lý được (canManage), mỗi bot một công tắc gán / bỏ bộ.
 * Gán / bỏ đọc bots.kb.get trước rồi bots.kb.set danh sách mới; bot hết bộ thì báo đã tắt "Chỉ trả lời theo tài liệu".
 */
function Bots({ collection, spaceId }: { collection: KbCollection; spaceId: string | undefined }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const bots = useQuery({ queryKey: ['bots', spaceId], queryFn: () => rpc.bots.list({ spaceId }), enabled: !!spaceId })
  const [on, setOn] = useState<Record<string, boolean>>({})
  const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null)
  const using = new Set(collection.bots.map((b) => b.id))
  const toggle = useMutation({
    mutationFn: async (v: { botId: string; name: string; on: boolean }) => {
      const cur = await rpc.bots.kb.get({ botId: v.botId })
      const ids = v.on ? [...new Set([...cur.collectionIds, collection.id])] : cur.collectionIds.filter((x) => x !== collection.id)
      return { r: await rpc.bots.kb.set({ botId: v.botId, collectionIds: ids }), v }
    },
    onMutate: (v) => { setMsg(null); setOn((s) => ({ ...s, [v.botId]: v.on })) },
    onSuccess: ({ r, v }) => {
      if (r.docsOnlyOff) setMsg({ text: `Bot "${v.name}" không còn bộ tài liệu nào nên đã tắt "Chỉ trả lời theo tài liệu".`, err: false })
      void qc.invalidateQueries({ queryKey: ['kb-list'] })
    },
    onError: (e, v) => {
      setOn((s) => { const n = { ...s }; delete n[v.botId]; return n })
      // Ưu tiên câu của máy chủ (vd. bộ công ty ngoài phạm vi của bot); chỉ khi trống mới dùng câu chung.
      const said = e instanceof Error ? e.message.trim() : ''
      const forbidden = (e as { code?: string }).code === 'FORBIDDEN'
      setMsg({ text: said || (forbidden ? `Anh không có quyền đổi bộ tài liệu của bot "${v.name}".` : errText(e)), err: true })
    },
  })
  const mine = (bots.data ?? []).filter((b) => b.spaceId === spaceId && b.canManage)
  const others = collection.bots.filter((b) => !mine.some((m) => m.id === b.id))
  if (bots.isError) return <div className="kb-load-err" role="alert"><span>{errText(bots.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void bots.refetch()}>Thử lại</button></div>
  // Không có space (bộ công ty mở từ trang Quản trị): chỉ liệt kê bot đang dùng, gán bộ cho bot làm ở ngăn của bot.
  if (!spaceId) return <div className="kb-bots"><p className="kb-none">{collection.bots.length ? `Bot đang dùng: ${collection.bots.map((b) => b.name).join(', ')}.` : 'Chưa bot nào dùng bộ này.'}</p></div>
  if (!bots.data) return null
  return (
    <div className="kb-bots">
      {msg && <p className={msg.err ? 'form-error' : 'kb-msg'} role={msg.err ? 'alert' : 'status'}>{msg.text}</p>}
      {mine.length === 0 ? <p className="kb-none">Anh chưa quản lý bot nào trong space này.</p> : (
        <ul className="kb-bot-list">
          {mine.map((b) => {
            const checked = on[b.id] ?? using.has(b.id)
            return (
              <li key={b.id} className="switch-row">
                <span className="t">{b.name}</span>
                <span className="d">{checked ? 'Đang tìm trong bộ này khi trả lời' : 'Chưa dùng bộ này'}</span>
                <input type="checkbox" className="switch" role="switch" aria-label={`${b.name} dùng bộ này`} checked={checked} aria-checked={checked}
                  disabled={toggle.isPending} onChange={(e) => toggle.mutate({ botId: b.id, name: b.name, on: e.target.checked })} />
              </li>
            )
          })}
        </ul>
      )}
      {others.length > 0 && <p className="kb-note">{`Bot khác đang dùng: ${others.map((b) => b.name).join(', ')}.`}</p>}
    </div>
  )
}

/** Tab của trang chi tiết bộ: Nguồn, Trang wiki (NC6b), Bot dùng bộ này, Thủ thư (NC6b), "Lỗ hổng <n mở>" (NC6d), "Độ phủ <x/y>" (NC6d). */
export function SourceTable({ collection, spaceId, sourcePath, initialTab, admin = false }: {
  collection: KbCollection; spaceId: string | undefined
  /** NC6b: tab mở sẵn (đường dẫn /pages, /librarian). */
  initialTab?: 'src' | 'pages' | 'bots' | 'librarian'
  /** NC6b: đang ở trang Quản trị, link trong tab Trang wiki / Thủ thư đi /admin/knowledge/…. */
  admin?: boolean
  /** Đường dẫn tới trang một nguồn; thiếu thì theo trang Kho (/app/knowledge). Trang Quản trị đưa đường dẫn /admin/knowledge/… */
  sourcePath?: (sourceId: string) => string
}) {
  type Tab = 'src' | 'pages' | 'bots' | 'librarian' | 'gaps' | 'facts'
  // ?tab=gaps|facts (thẻ Lỗ hổng 7 ngày qua) mở sẵn tab đó; /pages, /librarian (NC6b) theo initialTab.
  const wanted = kbTabOf(useSearch())
  const [tab, setTab] = useState<Tab>(initialTab ?? wanted ?? 'src')
  // Đường dẫn đổi (Back, link) thì tab theo đường dẫn.
  useEffect(() => { setTab(initialTab ?? wanted ?? 'src') }, [initialTab, wanted])
  // Tab Nguồn / Trang wiki / Thủ thư có đường dẫn riêng để mở lại link và Back về đúng tab; tab Bot, Lỗ hổng, Độ phủ chỉ là trạng thái.
  const go = (k: Tab) => {
    setTab(k)
    if (k === 'bots' || k === 'gaps' || k === 'facts') return
    navigate(k === 'src' ? (admin ? adminKbPath({ collectionId: collection.id }) : kbPath({ collectionId: collection.id })) : kbLibPath(collection.id, { tab: k }, admin))
  }
  const rpc = useRpc()
  // Số chủ đề đang mở cho nhãn tab; dùng chung khoá với GapsTab nên mở tab không hỏi lại.
  const gapsQ = useQuery({
    queryKey: ['kb-gaps', spaceId ?? 'admin', collection.id],
    queryFn: async () => (spaceId ? rpc.kb.gaps.list({ spaceId, collectionId: collection.id }) : { ...(await rpc.admin.kb.gaps({ collectionId: collection.id })), ungrouped: 0 }),
  })
  const openGaps = gapsQ.data?.topics.filter((t) => t.status === 'open').length
  // Nhãn "Độ phủ x/y" khi bộ có dữ kiện; dùng chung khoá với FactsTab.
  const factsQ = useKbFacts(collection.id, !spaceId)
  const facts = factsQ.data
  const factsN = facts?.length ? `${facts.filter((f) => f.status === 'covered').length}/${facts.length}` : null
  const item = (k: Tab, text: string, n?: number | string | null) => (
    <button type="button" role="tab" id={`kb-tab-${k}`} aria-controls={`kb-panel-${k}`} aria-selected={tab === k} onClick={() => go(k)}>
      {text}{n != null && <> <span className="sc-n">{n}</span></>}
    </button>
  )
  return (
    <section className="kb-src">
      <div className="sc-tabs" role="tablist" aria-label="Phần của bộ">
        {item('src', 'Nguồn', collection.sources)}{item('pages', 'Trang wiki', collection.pages ?? 0)}{item('bots', 'Bot dùng bộ này', collection.bots.length)}{item('librarian', 'Thủ thư')}{item('gaps', 'Lỗ hổng', openGaps === undefined ? null : `${openGaps} mở`)}{item('facts', 'Độ phủ', factsN)}
      </div>
      <div role="tabpanel" id={`kb-panel-${tab}`} aria-labelledby={`kb-tab-${tab}`} className="kb-tabp">
        {tab === 'src' ? <Sources collection={collection} sourcePath={sourcePath} />
          : tab === 'pages' ? <PageList collection={collection} admin={admin} onOpenLibrarian={() => go('librarian')} />
          : tab === 'librarian' ? <LibrarianTab collection={collection} admin={admin} />
          : tab === 'gaps' ? <GapsTab collectionId={collection.id} spaceId={spaceId} admin={!spaceId} collection={collection} />
          : tab === 'facts' ? <FactsTab collectionId={collection.id} spaceId={spaceId} admin={!spaceId} collection={collection} />
          : <Bots collection={collection} spaceId={spaceId} />}
      </div>
    </section>
  )
}
