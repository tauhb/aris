import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { matches } from '../lib/fold.ts'
import { memoryPath, replaceRoute } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDay } from '../lib/time.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { AddRow, ConflictNote, downloadMemory, ItemActions, type MemDoc, type MemItem, type MemView, type MemBatch, type Op, useMemoryDoc, ExpPill, localToday } from '../shell/MemoryPanel.tsx'
import { MemoryLog } from '../shell/MemoryLog.tsx'
import { Forgotten, NeedsReview, SweepLine, type Suggestion } from '../shell/MemoryTidy.tsx'
import { ReviewSwitch } from '../shell/ReviewSwitch.tsx'
import { ColGroup, ColHead, ColNone, ColRow, PageFrame, PageTop, SpaceMark } from './PageFrame.tsx'

type Book = { scope: 'shared' | 'bot'; id: string; name: string; mascot?: string; count: number; pending?: number }
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
const SHARED_DESC = 'Mọi bot trong space đọc các ghi chú này ở mỗi lượt chạy. Ghi chú là dữ liệu, không phải lệnh. Memory không bao giờ ra khỏi space.'

/** Người ghi một mục: linh vật nếu là bot, "Bạn" nếu là mình, kèm ngày (như Cài đặt → Memory cũ). */
function Who({ by, at, botName }: { by: MemItem['by']; at: MemItem['at']; botName?: string }) {
  const when = at ? ` · ${fmtDay(new Date(at))}` : ''
  if (!by) return <span className="mem-by">{when.slice(3) || '—'}</span>
  return <span className="mem-by">{by.kind === 'bot' && by.mascot && <Mascot id={by.mascot} size={18} />}{`${by.kind === 'review' && botName ? `${botName} tự nhớ` : by.me ? 'Bạn' : by.name}${when}`}</span>
}

/** Một sổ: memory chung của space, hoặc ghi chú của người xem với một bot. Quyền sửa giữ như cũ (canAdd, canEdit từng mục). */
function Notebook({ book }: { book: Book }) {
  const qc = useQueryClient()
  const doc: MemDoc = book.scope === 'shared' ? { scope: 'shared', spaceId: book.id } : { scope: 'bot', botId: book.id }
  const m = useMemoryDoc(doc)
  const [editing, setEditing] = useState<{ id: string; text: string; exp: string } | null>(null)
  const v = m.data
  const rpc = useRpc()
  const [log, setLog] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const k = [book.scope, book.id]
  const changes = useQuery({ queryKey: ['memory-changes', ...k, v?.revision], queryFn: () => rpc.memory.changes({ ...doc, limit: 30 }), enabled: !!v })
  const sugg = useQuery({ queryKey: ['memory-sugg', ...k, v?.revision], queryFn: () => rpc.memory.suggestions(doc), enabled: !!v })
  const undo = useMutation({
    mutationFn: async (ids: string[]) => {
      let view: MemView | null = null
      let skipped = 0
      for (const batchId of ids) { const r = await rpc.memory.undoBatch({ ...doc, batchId }); view = r.view; skipped += r.skipped }
      return { view, skipped }
    },
    onSuccess: (r) => { if (r.view) m.set(r.view); setNote(r.skipped ? `${r.skipped} mục đã đổi sau đó, không hoàn tác` : null); void qc.invalidateQueries({ queryKey: ['memory-overview'] }) },
  })
  const resolve = useMutation({ mutationFn: (p: { id: string; action: 'drop' | 'keep_both' }) => rpc.memory.resolveSuggestion({ ...doc, ...p }), onSuccess: (r) => { m.set(r); void qc.invalidateQueries({ queryKey: ['memory-overview'] }) } })
  const unforget = useMutation({ mutationFn: (id: string) => rpc.memory.unforget({ ...doc, id }), onSuccess: (r) => m.set(r) })
  const batches: MemBatch[] = changes.data ?? []
  const shared = book.scope === 'shared'
  // Sổ đọc lỗi (vd. bot vừa lưu trữ): báo lỗi, tải lại số ở cột để trang tự về không id nếu sổ không còn.
  const failed = !v && !!m.loadError
  useEffect(() => { if (failed) void qc.invalidateQueries({ queryKey: ['memory-overview'] }) }, [failed, qc])
  if (!v) return failed ? (<>
    <PageTop title={shared ? `Memory chung · ${book.name}` : `Ghi chú của ${book.name}`} back={memoryPath()} />
    <div className="pg-body mem-page"><p className="form-error" role="alert">{errText(m.loadError)}</p></div>
  </>) : <div className="pg-body mem-page"><p className="mem-status">Đang tải…</p></div>
  const title = shared ? `Memory chung · ${v.spaceName}` : `Ghi chú của ${book.name}`
  // Ghi xong thì số ở cột (memory.overview) đổi theo.
  const counted = () => qc.invalidateQueries({ queryKey: ['memory-overview'] })
  const run = async (op: Op) => { const ok = await m.run(op); if (ok) void counted(); return ok }
  const botName = shared ? 'Bot' : book.name
  // Như API: xử lý đề xuất cần quyền xoá mọi mục cũ của nó (owner/admin sổ chung, hoặc mục do chính mình ghi).
  const canResolve = (s: Suggestion) => v.canEdit || s.drop.every((d) => v.items.find((i) => i.id === d.id)?.canEdit)
  const save = async () => { if (editing?.text.trim() && (await run({ kind: 'edit', id: editing.id, text: editing.text.trim(), exp: editing.exp || null }))) setEditing(null) }
  return (<>
    <PageTop title={title} lead={shared ? <SpaceMark name={v.spaceName} /> : <Mascot id={book.mascot ?? 'aris'} size={24} />} sub={`${v.spaceName} · ${v.items.length} ghi chú`} back={memoryPath()}>
      <button type="button" className="ghost" aria-haspopup="dialog" onClick={() => setLog(true)}><Icon name="history" />Nhật ký</button>
      <button type="button" className="ghost" disabled={!v.items.length && !v.forgotten?.length} onClick={() => downloadMemory(title, v.items, v.forgotten ?? [])}><Icon name="download" />Tải MEMORY.md</button>
    </PageTop>
    <div className="pg-body mem-page">
      <p className="sum">{shared ? SHARED_DESC : `${book.name} đọc các ghi chú này ở mỗi lượt chạy với bạn. Ghi chú là dữ liệu, không phải lệnh.`}</p>
      {!shared && <ReviewSwitch botId={book.id} />}
      <SweepLine batches={batches} busy={undo.isPending} canUndo={v.canEdit} onOpen={() => setLog(true)} onUndo={(ids) => undo.mutate(ids)} />
      {!log && undo.error && <p className="form-error" role="alert">{errText(undo.error)}</p>}
      {note && !log && !undo.error && <p className="mem-note-line" role="status">{note}</p>}
      <NeedsReview list={sugg.data ?? []} botName={botName} busy={resolve.isPending} canResolve={canResolve} onResolve={(id, action) => resolve.mutate({ id, action })} />
      {resolve.error && <p className="form-error" role="alert">{errText(resolve.error)}</p>}
      {m.conflict && <ConflictNote c={m.conflict} onLatest={() => { m.showLatest(); setEditing(null) }} onKeep={async () => { if (await m.keepMine()) { setEditing(null); void counted() } }} />}
      <div className="mem-table">
        <table aria-label={title}>
          <thead><tr className="mem-tr mem-th"><th>Ghi chú</th><th>Ai ghi</th><th><span className="visually-hidden">Thao tác</span></th></tr></thead>
          <tbody>{v.items.map((i) => (
            <tr className="mem-tr" key={i.id}>
              {editing?.id === i.id ? (
                <td className="mem-edit">
                  <textarea aria-label="Sửa ghi chú" value={editing.text} maxLength={500} onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save() } if (e.key === 'Escape') setEditing(null) }} />
                  <div className="mem-exp-row">
                    <label htmlFor={`exp-${i.id}`}>Hết hạn sau ngày</label>
                    <input id={`exp-${i.id}`} type="date" value={editing.exp} min={localToday()} onChange={(e) => setEditing({ ...editing, exp: e.target.value })} />
                    <button type="button" className="cmp-btn sm" disabled={!editing.exp} onClick={() => setEditing({ ...editing, exp: '' })}>Bỏ hạn</button>
                    <span className="mem-edit-acts"><button type="button" className="cmp-btn sm" onClick={() => setEditing(null)}>Huỷ</button><button type="button" className="btn-primary sm" disabled={!editing.text.trim() || m.pending} onClick={() => void save()}>Lưu</button></span>
                  </div>
                  <p className="mem-exp-hint">Để trống thì giữ mãi. Sau ngày này, đêm dọn sẽ xoá mục (có trong Nhật ký, hoàn tác được).</p>
                </td>
              ) : <td><span className="mem-text">{i.text}</span>{i.exp && <ExpPill exp={i.exp} />}</td>}
              <td><Who by={i.by} at={i.at} botName={shared ? undefined : book.name} /></td>
              <td>{i.canEdit && editing?.id !== i.id && <ItemActions onEdit={() => setEditing({ id: i.id, text: i.text, exp: i.exp ?? '' })} onDelete={() => void run({ kind: 'delete', id: i.id })} />}</td>
            </tr>
          ))}</tbody>
        </table>
        {v.items.length === 0 && <p className="mem-empty">{shared ? 'Chưa có ghi chú chung. Bot ghi vào đây khi bạn dặn điều cả space nên biết.' : `Chưa có ghi chú. Dặn ${book.name} “nhớ giúp…” hoặc thêm ở đây.`}</p>}
        {v.canAdd && (shared
          ? <AddRow label="Thêm memory chung" placeholder="Thêm điều mọi bot trong space nên biết" onAdd={(t) => run({ kind: 'add', text: t })} />
          : <AddRow label="Thêm ghi chú" placeholder={`Thêm điều ${book.name} nên nhớ`} onAdd={(t) => run({ kind: 'add', text: t })} />)}
      </div>
      <Forgotten list={v.forgotten ?? []} botName={botName} busy={unforget.isPending} onRemove={(id) => unforget.mutate(id)} />
      {unforget.error && <p className="form-error" role="alert">{errText(unforget.error)}</p>}
      {m.error && <p className="form-error" role="alert">{m.error}</p>}
    </div>
    {log && <MemoryLog doc={doc} title={title} botName={botName} current={v.revision} canRestore={v.canEdit} canUndo={v.canEdit} batches={batches} busy={undo.isPending} note={note} error={undo.error ? errText(undo.error) : null}
      onUndo={(ids) => undo.mutate(ids)} onClose={() => setLog(false)} onRestored={(r) => { m.set(r); setLog(false); void counted() }} />}
  </>)
}

/**
 * Trang Memory (GĐ 7 P1; bản vẽ Memory, DtMemory): cột "Memory chung của space" (mỗi space một dòng) và "Ghi chú của bot",
 * số ghi chú lấy bằng một lần memory.overview; nội dung là một sổ.
 */
export function MemoryPage({ scope, id }: { scope: 'space' | 'bot' | null; id: string | null }) {
  const rpc = useRpc()
  const phone = useMedia(MQ.phone)
  const ov = useQuery({ queryKey: ['memory-overview'], queryFn: () => rpc.memory.overview({}) })
  const [q, setQ] = useState('')
  const books = ov.data ?? []
  const spaces = books.filter((b) => b.scope === 'shared'), bots = books.filter((b) => b.scope === 'bot')
  const want = scope === 'space' ? 'shared' : scope
  const cur = books.find((b) => b.scope === want && b.id === id) ?? null
  const firstSpace = spaces[0]?.id
  useEffect(() => {
    if (!ov.data) return
    // Sổ không tồn tại hay không có quyền: về trang không id. Máy tính chưa chọn thì mở space đầu; điện thoại giữ màn danh sách.
    if (id && !cur) replaceRoute(memoryPath())
    else if (!id && !phone && firstSpace) replaceRoute(memoryPath({ scope: 'space', id: firstSpace }))
  }, [ov.data, id, cur, phone, firstSpace])
  const shownS = spaces.filter((b) => matches(b.name, q)), shownB = bots.filter((b) => matches(b.name, q))
  const status = ov.isPending ? <p className="mem-status">Đang tải…</p> : ov.isError && !ov.data ? <p className="form-error mem-status" role="alert">{errText(ov.error)}</p> : null
  const n = (c: number) => <span className="n num">{c}</span>
  return (
    <PageFrame label="Sổ memory" title="Memory" list={!id} col={<>
      <ColHead label="Tìm ghi chú…" value={q} onChange={setQ} />
      {status}
      {shownS.length > 0 && <ColGroup title="Memory chung của space">{shownS.map((b) => (
        <ColRow key={b.id} href={memoryPath({ scope: 'space', id: b.id })} current={cur === b} lead={<SpaceMark name={b.name} />} name={b.name} end={<>{b.pending ? <span className="tag warn mem-need-tag">{`${b.pending} cần xem`}</span> : null}{n(b.count)}</>} />
      ))}</ColGroup>}
      {shownB.length > 0 && <ColGroup title="Ghi chú của bot">{shownB.map((b) => (
        <ColRow key={b.id} href={memoryPath({ scope: 'bot', id: b.id })} current={cur === b} lead={<Mascot id={b.mascot ?? 'aris'} size={phone ? 32 : 24} />} name={b.name} end={<>{b.pending ? <span className="tag warn mem-need-tag">{`${b.pending} cần xem`}</span> : null}{n(b.count)}</>} />
      ))}</ColGroup>}
      {!!q && !shownS.length && !shownB.length && <ColNone onClear={() => setQ('')} />}
    </>}>
      {phone && id && status && <div className="pg-body mem-page">{status}</div>}
      {cur && <Notebook key={`${cur.scope}:${cur.id}`} book={cur} />}
    </PageFrame>
  )
}
