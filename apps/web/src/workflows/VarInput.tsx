// Ô chữ một dòng hoặc nhiều dòng có gợi ý biến: gõ `{{` hiện danh sách (↑↓ Enter chọn, Esc đóng, rời ô thì đóng).
// Danh sách nằm ngay dưới ô trong luồng trang nên không che ô khác; chèn đúng vị trí con trỏ, thay phần `{{…` đang gõ.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { columnRefs, foldText, type VarOption } from './vars.ts'

export interface VarInputProps {
  label: string
  value: string
  onChange(v: string): void
  options: VarOption[]
  multiline?: boolean
  rows?: number
  placeholder?: string
  maxLength?: number
  disabled?: boolean
  hint?: ReactNode
  /** Ẩn nhãn (vẫn đọc được bằng trình đọc màn hình) khi ô nằm trong một hàng có nhãn riêng. */
  hideLabel?: boolean
  /** Rời ô (sau khi danh sách gợi ý đã đóng). */
  onBlur?(): void
}

export function VarInput({ label, value, onChange, options, multiline, rows = 4, placeholder, maxLength, disabled, hint, hideLabel, onBlur }: VarInputProps) {
  const uid = useId()
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(0)
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState(0)
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [composing, setComposing] = useState(false)
  const [tooLong, setTooLong] = useState(false)
  const [typed, setTyped] = useState(false)
  const typedAt = useRef(-1)
  const pending = useRef<number | null>(null)

  const at = Math.min(caret, value.length)
  const m = /\{\{([^{}]*)$/.exec(value.slice(0, at))
  const start = m ? m.index : -1
  const query = m ? foldText(m[1]!.trim()) : ''
  const matches = m ? options.filter((o) => !o.skip && foldText(o.label).includes(query)) : []
  const closedAfter = /^[^{}]*\}\}/.test(value.slice(at))
  // Con trỏ chỉ đi vào giữa một biến đã đóng (bấm chuột, phím mũi tên) thì không tự mở danh sách; gõ trong đó thì mở.
  const show = focused && !disabled && !composing && (!closedAfter || typed) && start >= 0 && matches.length > 0 && dismissed !== start
  const refs = columnRefs(value, options)
  const cur = Math.min(active, Math.max(0, matches.length - 1))
  const optId = (i: number) => `${uid}-o${i}`

  useEffect(() => { setActive(0) }, [query, start])
  useEffect(() => { if (show) document.getElementById(optId(cur))?.scrollIntoView?.({ block: 'nearest' }) })
  // Sau khi chèn: đặt con trỏ ngay sau biến (giá trị mới đã vẽ xong).
  useLayoutEffect(() => {
    if (pending.current == null || !ref.current) return
    const p = pending.current
    pending.current = null
    try { ref.current.setSelectionRange(p, p) } catch { /* ô không hỗ trợ chọn vùng */ }
    setCaret(p)
  })

  const pick = (o: VarOption) => {
    const before = value.slice(0, start)
    // Con trỏ nằm trong biến đã đóng ({{ab|cd}}): thay cả biến, không để lại phần đuôi.
    const after = value.slice(at).replace(/^[^{}]*\}\}/, '')
    const next = before + o.insert + after
    if (maxLength != null && next.length > maxLength) { setTooLong(true); return }
    setTooLong(false)
    pending.current = before.length + o.insert.length
    setDismissed(null)
    onChange(next)
  }
  const common = {
    id: `${uid}-in`, ref, value, disabled, placeholder, maxLength, role: 'combobox' as const, autoComplete: 'off',
    'aria-expanded': show, 'aria-haspopup': 'listbox' as const, 'aria-autocomplete': 'list' as const, 'aria-controls': `${uid}-list`, ...(show ? { 'aria-activedescendant': optId(cur) } : {}),
    ...(hint ? { 'aria-describedby': `${uid}-hint` } : {}),
    onChange: (e: { target: { value: string; selectionStart: number | null } }) => {
      const sel = e.target.selectionStart ?? e.target.value.length
      setCaret(sel); setTooLong(false); typedAt.current = sel; setTyped(true)
      // Sau Esc, gõ tiếp không mở lại cho tới khi gõ `{{` mới.
      if (e.target.value.slice(sel - 2, sel) === '{{') setDismissed(null)
      onChange(e.target.value)
    },
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
    onSelect: (e: { currentTarget: { selectionStart: number | null } }) => { const p = e.currentTarget.selectionStart ?? 0; setCaret(p); if (p !== typedAt.current) setTyped(false) },
    onFocus: () => setFocused(true),
    onBlur: () => { setFocused(false); onBlur?.() },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (!show || e.nativeEvent.isComposing) return
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((cur + 1) % matches.length) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((cur - 1 + matches.length) % matches.length) }
      else if (e.key === 'Enter') { e.preventDefault(); pick(matches[cur]!) }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDismissed(start) }
    },
  }
  return (
    <div className="wf-f wf-var">
      <label htmlFor={`${uid}-in`} className={hideLabel ? 'visually-hidden' : undefined}>{label}</label>
      {multiline ? <textarea {...common} rows={rows} /> : <input {...common} type="text" />}
      <ul id={`${uid}-list`} className="wf-var-list" role="listbox" aria-label={`Biến dùng được cho ${label}`} hidden={!show}>
          {show && matches.map((o, i) => (
            // Giữ focus ở ô khi bấm chuột: mousedown không được làm ô mất focus (blur sẽ đóng danh sách trước khi nhận click).
            <li key={o.insert} id={optId(i)} role="option" aria-selected={i === cur} className={i === cur ? 'on' : undefined}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)}>{o.label}</li>
          ))}
        </ul>
      {refs.length > 0 && (
        <ul className="wf-var-refs" aria-label={`Cột dùng trong ${label}`}>
          {refs.map((r) => <li key={r.raw} className={r.name === null || r.note ? 'gone' : undefined}>{r.name === null ? '(cột đã xoá)' : r.note ? `${r.name} (${r.note})` : r.name}</li>)}
        </ul>
      )}
      {tooLong && <small className="form-error" role="status">Chèn biến này sẽ vượt giới hạn {maxLength} ký tự.</small>}
      {hint && <small id={`${uid}-hint`} className="wf-hint">{hint}</small>}
    </div>
  )
}
