import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { TABLE_LIMITS, type Column, type Member } from '@aris/contracts/tables'
import { colorVars, isBot, peopleFor } from './format.ts'

export type Move = 'down' | 'next' | 'prev' | 'none'
export interface CellEditorProps {
  col: Column
  value: unknown
  /** Ký tự gõ mở ô: thay giá trị cũ (chỉ ô chữ và số). */
  seed?: string
  members: Member[]
  /** Lỗi từ máy chủ (INVALID, mất mạng…) hiện ngay dưới ô. */
  error: string | null
  busy: boolean
  /** Đang hiện thông báo xung đột: rời ô không tự lưu, phải bấm Enter hoặc nút Lưu. */
  conflict: boolean
  onCommit(value: unknown, move: Move): void
  onCancel(): void
  /** Ô chọn: thêm lựa chọn mới vào cột rồi trả mã lựa chọn, hoặc null nếu không thêm được. */
  onCreateOption(label: string): Promise<string | null>
}

/** "2,5" và "1.234,5" (kiểu Việt) hay "2.5" thành số. Rỗng thành null, không phải số thì 'bad'. */
export function parseNumber(s: string): number | null | 'bad' {
  const t = s.trim().replace(/\s/g, '')
  if (!t) return null
  const norm = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(norm)) return 'bad'
  const n = Number(norm)
  return Number.isFinite(n) ? n : 'bad'
}

const pad = (n: number) => String(n).padStart(2, '0')
/** Giá trị ngày đã lưu → giá trị cho input; ngược lại khi lưu (ngày giờ lưu dạng ISO UTC). */
function toInput(v: unknown, withTime: boolean): string {
  if (typeof v !== 'string' || !v) return ''
  if (!withTime) return v.slice(0, 10)
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function fromInput(s: string, withTime: boolean): string | null {
  if (!s) return null
  if (!withTime) return s
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Phím chung của ô gõ: Enter lưu, Tab lưu rồi sang ô kế, Esc huỷ. */
function typingKeys(e: KeyboardEvent, commit: (m: Move) => void, cancel: () => void, multiline = false) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
  else if (e.key === 'Enter' && !(multiline && e.shiftKey)) { e.preventDefault(); e.stopPropagation(); commit('none') }
  else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); commit(e.shiftKey ? 'prev' : 'next') }
  else e.stopPropagation()
}

function Typing({ p }: { p: CellEditorProps }) {
  const { col, value, seed } = p
  const isNum = col.type === 'number', isDate = col.type === 'date'
  const withTime = !!col.date?.withTime
  const initial = seed ?? (isNum ? (typeof value === 'number' ? String(value).replace('.', ',') : String(value ?? '')) : isDate ? toInput(value, withTime) : String(value ?? ''))
  const [text, setText] = useState(initial)
  const [local, setLocal] = useState<string | null>(null)
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null)
  useEffect(() => {
    const el = ref.current; if (!el) return
    el.focus()
    if (seed == null && el.select && !isDate) el.select()
    else if (!isDate) el.setSelectionRange(el.value.length, el.value.length)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (m: Move) => {
    if (p.busy) return
    if (isNum) { const n = parseNumber(text); if (n === 'bad') return setLocal('Chưa phải số hợp lệ.'); return p.onCommit(n, m) }
    if (isDate) return p.onCommit(fromInput(text, withTime), m)
    p.onCommit(text === '' ? null : text, m)
  }
  const err = p.error ?? local
  const label = `Sửa ô ${col.name}`
  const common = {
    ref, 'aria-label': label, value: text, 'aria-invalid': err ? true : undefined,
    onKeyDown: (e: KeyboardEvent) => typingKeys(e, commit, p.onCancel, col.type === 'text'),
    onBlur: () => { if (!err && !p.conflict) commit('none') },
  }
  return (
    <div className="tb-cedit">
      {col.type === 'text' ? <textarea {...common} rows={1} maxLength={TABLE_LIMITS.textChars} onChange={(e) => { setText(e.target.value); setLocal(null) }} />
        : isNum ? <input {...common} inputMode="decimal" onChange={(e) => { setText(e.target.value); setLocal(null) }} />
        : <input {...common} type={withTime ? 'datetime-local' : 'date'} onChange={(e) => { setText(e.target.value); setLocal(null) }} />}
      {err && <p className="tb-cerr" role="alert">{err}</p>}
    </div>
  )
}

type Item = { id: string; label: string; style?: CSSProperties; create?: boolean; bot?: boolean }

/** Ô chọn và ô người: ô tìm, danh sách, (chọn) "Tạo nhãn". Một giá trị lưu ngay khi chọn; nhiều giá trị lưu bằng Enter/Tab/nút Lưu hoặc bấm ra ngoài. */
function Choice({ p, kind }: { p: CellEditorProps; kind: 'select' | 'person' }) {
  const { col, value } = p
  const multi = kind === 'select' ? !!col.select?.multi : !!col.person?.multi
  const all: Item[] = kind === 'select'
    ? (col.select?.options ?? []).map((o) => ({ id: o.id, label: o.label, style: colorVars(o.color) }))
    : peopleFor(col, p.members).map((m) => ({ id: m.id, label: m.name, bot: isBot(m.id) }))
  const current = Array.isArray(value) ? value.map(String) : typeof value === 'string' && value ? [value] : []
  const [picked, setPicked] = useState<string[]>(current)
  const [q, setQ] = useState('')
  const norm = (s: string) => s.toLocaleLowerCase('vi')
  const shown = all.filter((i) => norm(i.label).includes(norm(q.trim())))
  const canCreate = kind === 'select' && q.trim() !== '' && !all.some((i) => norm(i.label) === norm(q.trim()))
  const items: Item[] = canCreate ? [...shown, { id: '', label: q.trim(), create: true }] : shown
  const [active, setActive] = useState(() => Math.max(0, all.findIndex((i) => i.id === current[0])))
  const at = Math.min(active, Math.max(0, items.length - 1))
  const wrap = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const latest = useRef({ picked, p, multi }); latest.current = { picked, p, multi }
  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (wrap.current?.contains(e.target as Node)) return
      const l = latest.current
      if (l.p.conflict) return
      if (l.multi) l.p.onCommit(l.picked.length ? l.picked : null, 'none'); else l.p.onCancel()
    }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [])

  const finish = (ids: string[], move: Move = 'none') => p.onCommit(multi ? (ids.length ? ids : null) : (ids[0] ?? null), move)
  const choose = async (it: Item) => {
    if (p.busy) return
    const id = it.create ? await p.onCreateOption(it.label) : it.id
    if (!id) return
    if (it.create) setQ('')
    if (!multi) { setPicked([id]); return finish([id]) }
    setPicked((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]))
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); p.onCancel() }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setActive(items.length ? (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length : 0) }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); const it = items[at]; if (it) void choose(it); else if (multi) finish(picked) }
    else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); finish(multi ? picked : current, e.shiftKey ? 'prev' : 'next') }
    else e.stopPropagation()
  }
  const noun = kind === 'select' ? 'lựa chọn' : 'người'
  return (
    <div className="tb-cedit tb-choice" ref={wrap}>
      <input ref={inputRef} type="search" className="tb-csearch" aria-label={kind === 'select' ? 'Tìm lựa chọn' : 'Tìm người'} placeholder="Tìm…" value={q} onChange={(e) => { setQ(e.target.value); setActive(0) }} onKeyDown={keys} />
      <div role="listbox" aria-label={noun} aria-multiselectable={multi || undefined} className="tb-clist">
        {items.map((it, i) => (
          <div key={it.id || '+new'} role="option" aria-selected={picked.includes(it.id)} className={i === at ? 'tb-copt on' : 'tb-copt'} onMouseEnter={() => setActive(i)} onClick={() => void choose(it)}>
            {it.create ? <span>{`Tạo nhãn "${it.label}"`}</span> : kind === 'select' ? <span className="tb-pill-chip" style={it.style}>{it.label}</span> : <span>{it.label}{it.bot && <small className="tb-bot">Bot</small>}</span>}
            {picked.includes(it.id) && <span aria-hidden="true">✓</span>}
          </div>
        ))}
        {items.length === 0 && <p className="tb-pop-empty">Không có {noun} nào khớp.</p>}
      </div>
      <div className="tb-chint">
        <span>{multi ? '↑↓ đi · Enter chọn hoặc bỏ · Tab lưu · Esc huỷ' : '↑↓ chọn · Enter lưu · Esc huỷ'}</span>
        {multi ? <button type="button" className="tb-add" onClick={() => finish(picked)}>Lưu</button> : picked.length > 0 && <button type="button" className="tb-add" onClick={() => finish([])}>Bỏ chọn</button>}
      </div>
      {p.error && <p className="tb-cerr" role="alert">{p.error}</p>}
    </div>
  )
}

/** Ô đang sửa theo kiểu cột. Ô tệp không sửa tại chỗ (Grid mở bảng bên). */
export function CellEditor(p: CellEditorProps) {
  if (p.col.type === 'select') return <Choice p={p} kind="select" />
  if (p.col.type === 'person') return <Choice p={p} kind="person" />
  return <Typing p={p} />
}
