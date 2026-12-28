import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtAgo, fmtDayTime } from '../lib/time.ts'
import { PanelSec } from './PanelSec.tsx'
import { ReviewSwitch } from './ReviewSwitch.tsx'

type Rpc = ReturnType<typeof useRpc>
export type MemView = Awaited<ReturnType<Rpc['memory']['get']>>
export type MemItem = MemView['items'][number]
export type MemDoc = { scope: 'bot'; botId: string } | { scope: 'shared'; spaceId: string }
export type MemBatch = Awaited<ReturnType<Rpc['memory']['changes']>>[number]
export type Op = { kind: 'add'; text: string } | { kind: 'edit'; id: string; text: string; exp?: string | null } | { kind: 'delete'; id: string }

const apply = (items: MemItem[], op: Op) => {
  const kept = items.filter((i) => !(op.kind === 'delete' && i.id === op.id)).map((i) => {
    const mine = op.kind === 'edit' && i.id === op.id
    return { id: i.id, text: mine ? op.text : i.text, ...(mine && op.exp !== undefined ? { exp: op.exp } : {}) }
  })
  return op.kind === 'add' ? [...kept, { text: op.text }] : kept
}

/** Ngày hôm nay YYYY-MM-DD theo giờ máy người xem. */
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
export const dmOf = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)

/** Nhãn hạn "hết DD/MM" (NC7): sắp hết trong 3 ngày thì nền cảnh báo. */
export function ExpPill({ exp, today = localToday() }: { exp: string; today?: string }) {
  return <span className={`mem-exp${daysBetween(today, exp) <= 3 ? ' is-soon' : ''}`}>{`hết ${dmOf(exp)}`}</span>
}
const isConflict = (e: unknown) => (e as { code?: string } | null)?.code === 'CONFLICT'
const keyOf = (doc: MemDoc) => ['memory', doc.scope, doc.scope === 'bot' ? doc.botId : doc.spaceId]

/** Đọc ghi một tài liệu memory; sửa luôn gửi baseRevision, lệch thì giữ thao tác chờ người dùng chọn. */
export function useMemoryDoc(doc: MemDoc) {
  const rpc = useRpc(); const qc = useQueryClient()
  const key = keyOf(doc)
  const q = useQuery({ queryKey: key, queryFn: () => rpc.memory.get(doc) })
  const [conflict, setConflict] = useState<{ op: Op; base: MemView; latest: MemView } | null>(null)
  const save = useMutation({
    mutationFn: (v: { op: Op; base: MemView }) => rpc.memory.update({ ...doc, baseRevision: v.base.revision, items: apply(v.base.items, v.op) }),
    onSuccess: (v) => { qc.setQueryData(key, v); setConflict(null) },
  })
  const run = async (op: Op, base = q.data) => {
    if (!base) return false
    try { await save.mutateAsync({ op, base }); return true } catch (e) {
      if (isConflict(e)) setConflict({ op, base, latest: await rpc.memory.get(doc) })
      return false
    }
  }
  return {
    data: q.data, loadError: q.error, run, pending: save.isPending, conflict,
    error: save.error && !isConflict(save.error) ? (save.error as Error).message : null,
    showLatest: () => { if (conflict) qc.setQueryData(key, conflict.latest); setConflict(null) },
    keepMine: () => (conflict ? run(conflict.op, conflict.latest) : Promise.resolve(false)),
    set: (v: MemView) => qc.setQueryData(key, v),
    refresh: () => qc.invalidateQueries({ queryKey: key }),
  }
}

export function downloadMemory(title: string, items: MemItem[], forgotten: Array<{ id: string; topic: string }> = []) {
  const md = `# ${title}\n\n${items.map((i) => `- [${i.id}] ${i.text}\n`).join('')}${forgotten.length ? `\n## Đã quên\n${forgotten.map((f) => `- [${f.id}] ${f.topic}\n`).join('')}` : ''}`
  if (typeof URL.createObjectURL !== 'function') return
  const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
  const a = document.createElement('a'); a.href = url; a.download = 'MEMORY.md'; a.click()
  URL.revokeObjectURL(url)
}

export function ConflictNote({ c, onLatest, onKeep }: { c: { base: MemView; latest: MemView }; onLatest(): void; onKeep(): void }) {
  const added = c.latest.items.length - c.base.items.length
  const newest = [...c.latest.items].sort((x, y) => (y.at ? new Date(y.at).getTime() : 0) - (x.at ? new Date(x.at).getTime() : 0))[0]
  const who = c.latest.last?.by?.name ?? newest?.by?.name ?? 'Có người'
  return (
    <div className="mem-conflict" role="alert">
      <span><b>Ghi chú vừa đổi ở nơi khác.</b> {added > 0 ? `${who} thêm ${added} mục` : `${who} vừa sửa`} trong lúc bạn đang sửa. Bản của bạn chưa lưu.</span>
      <span className="mem-conflict-acts">
        <button type="button" className="cmp-btn sm" onClick={onLatest}>Xem bản mới</button>
        <button type="button" className="cmp-btn sm" onClick={onKeep}>Giữ bản của tôi</button>
      </span>
    </div>
  )
}

/** Các bản đã lưu; khôi phục một bản cũ thành bản mới. */
export function Revisions({ doc, current, canRestore, onRestored }: { doc: MemDoc; current: number; canRestore: boolean; onRestored(v: MemView): void }) {
  const rpc = useRpc()
  const list = useQuery({ queryKey: ['memory-revs', ...keyOf(doc).slice(1), current], queryFn: () => rpc.memory.revisions(doc) })
  const restore = useMutation({ mutationFn: (revision: number) => rpc.memory.restore({ ...doc, revision, baseRevision: current }), onSuccess: onRestored })
  return (
    <div className="mem-revs">
      {list.data?.length === 0 && <p className="mem-empty">Chưa có bản nào.</p>}
      {list.data?.map((r) => (
        <div className="mem-rev" key={r.revision}>
          <span><b className="num">Bản {r.revision}</b> · {r.by?.me ? 'Bạn' : r.by?.name ?? '—'} · {fmtDayTime(new Date(r.at))} · <span className="num">{r.count}</span> mục</span>
          {r.revision === current ? <span className="faint small">Đang dùng</span>
            : canRestore && <button type="button" className="cmp-btn sm" disabled={restore.isPending} onClick={() => restore.mutate(r.revision)}>Khôi phục</button>}
        </div>
      ))}
      {restore.error && <p className="form-error small" role="alert">{isConflict(restore.error) ? 'Ghi chú vừa đổi, hãy mở lại lịch sử rồi thử lại.' : (restore.error as Error).message}</p>}
    </div>
  )
}

function Editor({ text, onCancel, onSave, busy }: { text: string; onCancel(): void; onSave(t: string): void; busy: boolean }) {
  const [v, setV] = useState(text)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { ref.current?.focus() }, [])
  return (
    <div className="mem-edit">
      <textarea ref={ref} aria-label="Sửa ghi chú" value={v} maxLength={500} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (v.trim()) onSave(v.trim()) } if (e.key === 'Escape') onCancel() }} />
      <span className="mem-edit-acts">
        <button type="button" className="cmp-btn sm" onClick={onCancel}>Huỷ</button>
        <button type="button" className="btn-primary sm" disabled={!v.trim() || busy} onClick={() => onSave(v.trim())}>Lưu</button>
      </span>
    </div>
  )
}

export function ItemActions({ onEdit, onDelete }: { onEdit(): void; onDelete(): void }) {
  return (
    <span className="mem-acts">
      <button type="button" className="icon-btn" aria-label="Sửa" onClick={onEdit}><Icon name="edit" /></button>
      <button type="button" className="icon-btn" aria-label="Xoá" onClick={onDelete}><Icon name="x" /></button>
    </span>
  )
}

export function AddRow({ label, placeholder, onAdd }: { label: string; placeholder: string; onAdd(t: string): Promise<boolean> }) {
  const [v, setV] = useState('')
  return (
    <form className="mem-add" onSubmit={async (e) => { e.preventDefault(); if (v.trim() && (await onAdd(v.trim()))) setV('') }}>
      <input aria-label={label} placeholder={placeholder} value={v} maxLength={500} onChange={(e) => setV(e.target.value)} />
      <button type="submit" className="cmp-btn sm" disabled={!v.trim()}>Thêm</button>
    </form>
  )
}

const fresh = (i: MemItem) => (i.by?.kind === 'bot' || i.by?.kind === 'review') && !!i.at && Date.now() - new Date(i.at).getTime() < 10 * 60_000

function BotMemory({ bot, tick, defaultOpen }: { bot: { id: string; name: string }; tick: number; defaultOpen: boolean }) {
  const m = useMemoryDoc({ scope: 'bot', botId: bot.id })
  const [hist, setHist] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: tải lại khi có event memory.revised
  useEffect(() => { if (tick) void m.refresh() }, [tick])
  const v = m.data
  return (
    <PanelSec title="Ghi chú của bạn" defaultOpen={defaultOpen} meta={v ? <span className="num">{v.items.length}</span> : undefined} flush
      tools={(
        <span className="mem-tools">
          <button type="button" className="icon-btn" aria-label="Lịch sử sửa" aria-pressed={hist} onClick={() => setHist(!hist)}><Icon name="history" /></button>
          <button type="button" className="icon-btn" aria-label="Tải MEMORY.md" disabled={!v?.items.length && !v?.forgotten?.length} onClick={() => v && downloadMemory(`Ghi chú của ${bot.name}`, v.items, v.forgotten ?? [])}><Icon name="download" /></button>
        </span>
      )}>
      {v && (<>
        <ReviewSwitch botId={bot.id} />
        {hist && <Revisions doc={{ scope: 'bot', botId: bot.id }} current={v.revision} canRestore={v.canEdit} onRestored={(r) => { m.set(r); setHist(false) }} />}
        {m.conflict && <ConflictNote c={m.conflict} onLatest={() => { m.showLatest(); setEditing(null) }} onKeep={async () => { if (await m.keepMine()) setEditing(null) }} />}
        {v.items.map((i) => (editing === i.id
          ? <div className="mem-item is-edit" key={i.id}><Editor text={i.text} busy={m.pending} onCancel={() => setEditing(null)} onSave={async (t) => { if (await m.run({ kind: 'edit', id: i.id, text: t })) setEditing(null) }} /></div>
          : (
            <div className={`mem-item${fresh(i) ? ' is-new' : ''}`} key={i.id}>
              <p>{i.text}{i.exp && <> <ExpPill exp={i.exp} /></>}<span className="mem-who">{i.by?.kind === 'review' ? <span className="mem-tag">Tự nhớ</span> : i.by?.me ? 'Bạn sửa' : i.by ? `${i.by.name} ghi` : `[${i.id}]`}{i.at ? ` · ${fmtAgo(new Date(i.at))}` : ''}</span></p>
              {v.canEdit && <ItemActions onEdit={() => setEditing(i.id)} onDelete={() => void m.run({ kind: 'delete', id: i.id })} />}
            </div>
          )))}
        {v.items.length === 0 && <p className="mem-empty">Chưa có ghi chú. Dặn {bot.name} “nhớ giúp…” hoặc thêm ở đây.</p>}
        {v.canAdd && <AddRow label="Thêm ghi chú" placeholder={`Thêm điều ${bot.name} nên nhớ`} onAdd={(t) => m.run({ kind: 'add', text: t })} />}
        {m.error && <p className="form-error small mem-pad" role="alert">{m.error}</p>}
      </>)}
    </PanelSec>
  )
}

const two = (n: number) => String(n).padStart(2, '0')
const fmtDue = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())} ${two(d.getDate())}/${two(d.getMonth() + 1)}`

function OpenWork({ botId, tick, defaultOpen, hideEmpty }: { botId: string; tick: number; defaultOpen: boolean; hideEmpty: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const key = ['open-work', botId]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.openWork.list({ botId }) })
  const [showDone, setShowDone] = useState(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: tải lại khi bot ghi việc hoặc xong lượt
  useEffect(() => { if (tick) void qc.invalidateQueries({ queryKey: key }) }, [tick])
  const set = useMutation({ mutationFn: (v: { id: string; state: 'open' | 'done' }) => rpc.openWork.update({ botId, ...v }), onSettled: () => qc.invalidateQueries({ queryKey: key }) })
  const del = useMutation({ mutationFn: (id: string) => rpc.openWork.delete({ botId, id }), onSettled: () => qc.invalidateQueries({ queryKey: key }) })
  const items = q.data?.items ?? []
  const todo = items.filter((w) => w.state === 'open'), done = items.filter((w) => w.state === 'done')
  const row = (w: (typeof items)[number]) => {
    const on = set.isPending && set.variables?.id === w.id ? set.variables.state === 'done' : w.state === 'done'
    return (
      <div className={`mem-task${on ? ' is-done' : ''}`} key={w.id}>
        <label className="mem-check">
          <input type="checkbox" className="visually-hidden" aria-label={w.title} checked={on} disabled={!(q.data?.canEdit || w.mine)} onChange={() => set.mutate({ id: w.id, state: on ? 'open' : 'done' })} />
          <span className="mem-box" aria-hidden="true">{on && <Icon name="check" />}</span>
        </label>
        <p>{w.title}{w.note && <span className="mem-note">{w.note}</span>}{w.state === 'open' && w.dueAt && <span className="mem-note num">hạn {fmtDue(w.dueAt)}</span>}</p>
        {q.data?.canEdit && <span className="mem-acts"><button type="button" className="icon-btn" aria-label={`Xoá việc ${w.title}`} onClick={() => del.mutate(w.id)}><Icon name="x" /></button></span>}
      </div>
    )
  }
  // Trong ngăn bot, chưa có việc thì không chiếm chỗ.
  if (hideEmpty && items.length === 0) return null
  return (
    <PanelSec title="Việc đang làm" defaultOpen={defaultOpen} meta={q.data ? <span className="num">{todo.length}</span> : undefined} flush>
      {q.data && (<>
        {todo.map(row)}
        {items.length === 0 && <p className="mem-empty">Chưa có việc nào. Bot tự ghi khi nhận việc nhiều bước.</p>}
        {done.length > 0 && <button type="button" className="mem-fold" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}><Icon name="chevron" />{`Đã xong · ${done.length}`}</button>}
        {showDone && done.map(row)}
        {(set.error ?? del.error) && <p className="form-error small mem-pad" role="alert">{((set.error ?? del.error) as Error).message}</p>}
      </>)}
    </PanelSec>
  )
}

/** Ghi chú và việc đang làm của bot trong ngăn phải (bản vẽ 3A màn 1). */
export function MemoryPanel({ bot, tick, compact = false }: { bot: { id: string; name: string; mascot: string }; tick: number; /** Trong ngăn bot: thu gọn sẵn. */ compact?: boolean }) {
  return (<>
    <BotMemory bot={bot} tick={tick} defaultOpen={!compact} />
    <OpenWork botId={bot.id} tick={tick} defaultOpen hideEmpty={compact} />
  </>)
}
