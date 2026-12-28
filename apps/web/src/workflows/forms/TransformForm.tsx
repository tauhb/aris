// Form "Tính toán": danh sách trường (tên, mã, công thức). Ô công thức gợi ý hàm, biến, [mã trường trước] và mã cột trong LẤY/LỌC;
// kết quả xem trước tính ngay ở trình duyệt bằng evalFields từ dữ liệu thử (ghim hoặc lần thử gần nhất), lỗi chỉ đúng vị trí (đếm từ 1).
import { useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { evalFields, evalFormula, foldFn, FormulaError, FUNCTIONS, parseFormula, type Node, type Val } from '@aris/contracts/formula'
import { RUN_NAMES, foldName, varsIn, varsOfStep, type Step } from '@aris/contracts/workflows'
import { Icon } from '../../components/Icon.tsx'
import { columnRefs, foldText, type VarOption } from '../vars.ts'
import { ConfirmAction, nextKey, uniqueKey, type FormProps } from './shared.tsx'

interface Row { key: string; name: string; formula: string }
const MAX_FIELDS = 30
const MAX_SRC = 2000
const TZ = 'Asia/Ho_Chi_Minh'

/**
 * Con trỏ có đang ở tham số thứ hai (tên cột) của LẤY/LỌC không? Quét xuôi qua chuỗi nháy, {{biến}}, [mã] và ngoặc lồng nhau;
 * trả về chữ của tham số đầu (để biết cột của bước nào), hoặc null.
 */
export function columnArg(prefix: string): string | null {
  type F = { name: string; commas: number; first: number; firstEnd: number }
  const st: F[] = []
  let i = 0
  while (i < prefix.length) {
    const c = prefix[i]!
    if (c === '"') { i++; for (; i < prefix.length; i++) { if (prefix[i] === '"') { if (prefix[i + 1] === '"') { i++; continue } break } } i++; continue }
    if (c === '{' && prefix[i + 1] === '{') { const e = prefix.indexOf('}}', i); i = e < 0 ? prefix.length : e + 2; continue }
    if (c === '[') { const e = prefix.indexOf(']', i); i = e < 0 ? prefix.length : e + 1; continue }
    if (c === '(') { const m = /[\p{L}\p{M}\p{N}_]+\s*$/u.exec(prefix.slice(0, i)); st.push({ name: m ? foldFn(m[0].trim()) : '', commas: 0, first: i + 1, firstEnd: -1 }) }
    else if (c === ')') st.pop()
    else if (c === ';' && st.length) { const f = st[st.length - 1]!; if (f.commas++ === 0) f.firstEnd = i }
    i++
  }
  const f = st[st.length - 1]
  return f && (f.name === 'LAY' || f.name === 'LOC') && f.commas === 1 ? prefix.slice(f.first, f.firstEnd) : null
}

interface Sugg { id: string; label: string; desc?: string; from: number; to: number; text: string }

/** Gợi ý tại con trỏ: biến `{{`, `[` mã trường trước, mã cột trong tham số cột của LẤY/LỌC (trong nháy), hoặc tên hàm. Trong chuỗi nháy khác thì không gợi ý. */
export function suggest(value: string, caret: number, vars: VarOption[], keys: string[]): Sugg[] {
  const head = value.slice(0, caret)
  const quotes = [...head].reduce((n, c) => n + (c === '"' ? 1 : 0), 0)
  if (quotes % 2 === 1) {
    const q = head.lastIndexOf('"')
    const first = columnArg(head.slice(0, q))
    if (first === null) return []
    // Cột của bước nằm trong tham số đầu (nếu xác định được đúng một bước Tìm dòng); không thì mọi cột đang trả về.
    const steps = new Set(varsIn(first).map((r) => foldName(r.stepId)))
    const known = vars.filter((o) => o.col && !o.skip)
    const scoped = steps.size === 1 ? known.filter((o) => foldName(o.col!.step) === [...steps][0]) : []
    const pool = scoped.length ? scoped : known
    const typed = foldText(head.slice(q + 1))
    // Chỉ thay phần định danh sau con trỏ; thiếu nháy đóng thì thêm.
    const to = caret + /^[\p{L}\p{M}\p{N}_]*/u.exec(value.slice(caret))![0].length
    const close = value[to] === '"' ? '' : '"'
    const seen = new Set<string>()
    return pool.flatMap((o) => (!seen.has(o.col!.id) && !!seen.add(o.col!.id) && foldText(o.col!.name).includes(typed) ? [{ id: o.col!.id, label: o.col!.name, from: q + 1, to, text: o.col!.id + close }] : []))
  }
  const v = /\{\{([^{}]*)$/.exec(head)
  if (v) {
    const q = foldText(v[1]!.trim())
    const tail = /^[^{}]*\}\}/.exec(value.slice(caret))?.[0].length ?? 0
    return vars.filter((o) => !o.skip && foldText(o.label).includes(q)).map((o) => ({ id: o.insert, label: o.label, from: v.index, to: caret + tail, text: o.insert }))
  }
  const b = /\[([^\]]*)$/.exec(head)
  if (b) {
    const q = foldText(b[1]!.trim())
    const tail = /^[^\]]*\]/.exec(value.slice(caret))?.[0].length ?? 0
    return keys.filter((k) => foldText(k).includes(q)).map((k) => ({ id: k, label: k, from: b.index, to: caret + tail, text: `[${k}]` }))
  }
  const w = /[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u.exec(head)
  if (!w) return []
  const q = foldFn(w[0])
  // Thay cả định danh đang gõ (kể cả phần sau con trỏ); đã có "(" ngay sau thì không chèn thêm.
  const rest = /^[\p{L}\p{M}\p{N}_]*/u.exec(value.slice(caret))![0]
  const to = caret + rest.length
  const paren = value[to] === '('
  return FUNCTIONS.filter((f) => foldFn(f.name).startsWith(q)).map((f) => ({ id: f.name, label: `${f.name}(${f.args})`, desc: f.desc, from: w.index, to, text: paren ? f.name : `${f.name}(` }))
}

function FormulaBox({ label, value, onChange, vars, keys, hint }: { label: string; value: string; onChange(v: string): void; vars: VarOption[]; keys: string[]; hint?: string }) {
  const uid = useId()
  const ref = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState(0)
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState(0)
  const [typed, setTyped] = useState(false)
  const [closed, setClosed] = useState(false)
  const [tooLong, setTooLong] = useState(false)
  const typedAt = useRef(-1)
  const pending = useRef<number | null>(null)
  const at = Math.min(caret, value.length)
  const list = useMemo(() => suggest(value, at, vars, keys).slice(0, 30), [value, at, vars, keys])
  // Chỉ mở khi vừa gõ (không mở khi bấm chuột hay mũi tên đưa con trỏ vào chữ); Esc giữ đóng tới lần gõ kế.
  const show = focused && typed && !closed && list.length > 0
  const cur = Math.min(active, Math.max(0, list.length - 1))
  const optId = (i: number) => `${uid}-o${i}`
  useLayoutEffect(() => {
    if (pending.current == null || !ref.current) return
    const p = pending.current
    pending.current = null
    try { ref.current.setSelectionRange(p, p) } catch { /* không chọn vùng được */ }
    setCaret(p)
  })
  const pick = (s: Sugg) => {
    const next = value.slice(0, s.from) + s.text + value.slice(s.to)
    if (next.length > MAX_SRC) { setTooLong(true); return }
    setTooLong(false)
    pending.current = s.from + s.text.length
    typedAt.current = -1
    setTyped(false)
    onChange(next)
  }
  return (
    <div className="wf-f wf-fx">
      <label htmlFor={`${uid}-in`}>{label}</label>
      <textarea id={`${uid}-in`} ref={ref} className="wf-mono" rows={3} maxLength={MAX_SRC} value={value} spellCheck={false} autoComplete="off"
        role="combobox" aria-expanded={show} aria-haspopup="listbox" aria-autocomplete="list" aria-controls={`${uid}-list`} {...(show ? { 'aria-activedescendant': optId(cur) } : {})} {...(hint ? { 'aria-describedby': `${uid}-hint` } : {})}
        onChange={(e) => { const p = e.target.selectionStart ?? e.target.value.length; setCaret(p); typedAt.current = p; setTyped(true); setClosed(false); setActive(0); setTooLong(false); onChange(e.target.value) }}
        onSelect={(e) => { const p = e.currentTarget.selectionStart ?? 0; setCaret(p); if (p !== typedAt.current) setTyped(false) }}
        onFocus={() => setFocused(true)} onBlur={() => { setFocused(false); setTyped(false) }}
        onKeyDown={(e) => {
          if (!show || e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((cur + 1) % list.length) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((cur - 1 + list.length) % list.length) }
          else if (e.key === 'Enter') { e.preventDefault(); pick(list[cur]!) }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setClosed(true) }
        }} />
      <ul id={`${uid}-list`} className="wf-var-list wf-fx-list" role="listbox" aria-label={`Gợi ý cho ${label}`} hidden={!show}>
        {show && list.map((s, i) => (
          <li key={s.id} id={optId(i)} role="option" aria-selected={i === cur} className={i === cur ? 'on' : undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}>
            <span className="wf-mono">{s.label}</span>{s.desc && <small>{s.desc}</small>}
          </li>
        ))}
      </ul>
      {tooLong && <small className="form-error" role="status">Chèn gợi ý này sẽ vượt {MAX_SRC} ký tự.</small>}
      {hint && <small id={`${uid}-hint`} className="wf-hint">{hint}</small>}
    </div>
  )
}

type Preview = { kind: 'ok'; text: string } | { kind: 'err'; msg: string; at: number; src: string } | { kind: 'nodata'; names: string[]; run: boolean } | { kind: 'dep'; name: string }

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s)
const fmt = (v: Val): string => {
  const s = typeof v === 'string' ? JSON.stringify(v) : v === null ? 'rỗng' : typeof v === 'boolean' ? (v ? 'ĐÚNG' : 'SAI') : typeof v === 'object' ? JSON.stringify(v) : String(v)
  return s.length > 300 ? `${s.slice(0, 300)}…` : s
}
/** Bỏ phần "Trường "tên": " đầu và " (vị trí N)" cuối của evalFields (tên trường có thể chứa dấu nháy, nên cắt đúng chuỗi đã biết). */
const clean = (m: string, name: string) => {
  const head = `Trường "${short(name)}": `
  return (m.startsWith(head) ? m.slice(head.length) : m).replace(/ \(vị trí \d+\)$/, '')
}

/** Mã trường mà công thức dùng qua [mã] (đi cây công thức, nên [mã] trong chuỗi nháy không tính). Sai cú pháp thì rỗng. */
export function fieldRefs(formula: string): Set<string> {
  const out = new Set<string>()
  const walk = (n: Node): void => {
    if (n.t === 'field') out.add(n.key)
    else if (n.t === 'un') walk(n.a)
    else if (n.t === 'bin') { walk(n.a); walk(n.b) }
    else if (n.t === 'call') n.args.forEach(walk)
  }
  try { walk(parseFormula(formula)) } catch {
    // Sai cú pháp: quét token [mã] ngoài chuỗi nháy và {{biến}}, để mã vẫn bị khoá khi công thức đang gõ dở.
    for (let i = 0; i < formula.length; i++) {
      const c = formula[i]!
      if (c === '"') { i++; while (i < formula.length && !(formula[i] === '"' && formula[i + 1] !== '"')) i += formula[i] === '"' ? 2 : 1 }
      else if (c === '{' && formula[i + 1] === '{') { const e = formula.indexOf('}}', i); if (e < 0) break; i = e + 1 }
      else if (c === '[') { const e = formula.indexOf(']', i); if (e < 0) break; const k = formula.slice(i + 1, e).trim(); if (k) out.add(k); i = e }
    }
  }
  return out
}

/** Xem trước từng trường theo thứ tự. Thường tính một lượt bằng evalFields; có trường lỗi thì tính từng trường trên các trường tốt ở trên. */
export function previewFields(fields: Row[], sample: FormProps['sample']): Preview[] {
  const bad = new Map<string, string>()
  const pre: Array<Preview | null> = fields.map((f) => {
    const nm = f.name || f.key
    const fail = (e: unknown): Preview => { bad.set(f.key, nm); return e instanceof FormulaError ? { kind: 'err', msg: clean(e.message, f.name), at: e.at, src: f.formula } : { kind: 'err', msg: 'Không tính được công thức.', at: 0, src: f.formula } }
    try { parseFormula(f.formula) } catch (e) { return fail(e) }
    for (const k of fieldRefs(f.formula)) { const b = bad.get(k); if (b) { bad.set(f.key, nm); return { kind: 'dep', name: b } } }
    const need = [...new Set(varsOfStep({ kind: 'data.transform', config: { fields: [{ formula: f.formula }] } } as Pick<Step, 'kind' | 'config'>).filter((r) => !sample?.has(r.stepId)).map((r) => r.stepId))]
    if (need.length) { bad.set(f.key, nm); return { kind: 'nodata', names: need, run: need.some((n) => RUN_NAMES.some((r) => foldName(r) === foldName(n))) } }
    return null
  })
  const scope = { vars: (r: { stepId: string; path: string[] }) => sample?.vars(r), now: new Date(), timezone: TZ }
  const good = fields.filter((_, i) => pre[i] === null)
  if (good.length === fields.length) {
    try { const out = evalFields(fields, scope as never); return fields.map((f) => ({ kind: 'ok', text: fmt(out[f.key] as Val) })) } catch { /* tính từng trường để biết trường nào lỗi */ }
  }
  // Một lượt: giữ giá trị của các trường tốt, trường lỗi thì trường dùng [mã] của nó báo phụ thuộc.
  const done = new Map<string, Val>()
  const base = { vars: scope.vars, now: scope.now, timezone: TZ }
  return fields.map((f, i): Preview => {
    if (pre[i]) return pre[i]!
    for (const k of fieldRefs(f.formula)) { const b = bad.get(k); if (b) { bad.set(f.key, f.name || f.key); return { kind: 'dep', name: b } } }
    try {
      const v = evalFormula(parseFormula(f.formula), { ...base, fields: done } as never)
      done.set(f.key, v)
      return { kind: 'ok', text: fmt(v) }
    } catch (e) {
      bad.set(f.key, f.name || f.key)
      return e instanceof FormulaError ? { kind: 'err', msg: clean(e.message, f.name), at: e.at, src: f.formula } : { kind: 'err', msg: 'Không tính được công thức.', at: 0, src: f.formula }
    }
  })
}

function Result({ p, label }: { p: Preview; label: string }) {
  if (p.kind === 'err') {
    const i = Math.min(p.at, p.src.length)
    const cp = p.src.codePointAt(i)
    const ch = cp === undefined ? '' : String.fromCodePoint(cp)
    return (
      <div className="wf-fx-out err" role="status" aria-label={`Lỗi của ${label}`}>
        <span>{p.msg} (vị trí {p.at + 1})</span>
        <code className="wf-fx-src">{p.src.slice(0, i)}<mark>{ch || ' '}</mark>{p.src.slice(i + ch.length)}</code>
      </div>
    )
  }
  const text = p.kind === 'ok' ? `Kết quả: ${p.text}`
    : p.kind === 'dep' ? `Chưa tính được vì trường "${p.name}" ở trên còn lỗi hoặc thiếu dữ liệu.`
      : p.run ? 'Biến của lần chạy ({{Lần chạy.…}}) chỉ có khi workflow chạy thật nên chưa xem trước được.'
        : `Chưa có dữ liệu thử cho ${p.names.map((n) => `"${n}"`).join(', ')}: chạy thử các bước trước hoặc ghim đầu ra của bước đó ở tab Dữ liệu thử để xem kết quả.`
  return <div className={`wf-fx-out${p.kind === 'ok' ? ' ok' : ''}`} role="status" aria-label={`Kết quả của ${label}`}>{text}</div>
}

/** Cột dùng trong công thức: biến cột và mã cột nằm trong chuỗi nháy (tham số của LẤY/LỌC). */
function quotedRefs(formula: string, options: VarOption[]): Array<{ raw: string; name: string | null; note?: string }> {
  const out = columnRefs(formula, options)
  const byId = new Map(options.flatMap((o) => (o.col ? [[o.col.id, o.col] as const] : [])))
  for (const m of formula.matchAll(/"((?:[^"]|"")*)"/g)) {
    const c = byId.get(m[1]!)
    if (c && !out.some((x) => x.raw === m[0])) out.push({ raw: m[0], name: c.name })
  }
  return out
}

let seq = 0
const newId = () => `f${++seq}`

export function TransformForm({ cfg, set, options, usedKeys, sample }: FormProps) {
  const uid = useId()
  const fields: Row[] = cfg.fields ?? []
  // Mã ổn định của từng dòng (không đổi khi đổi tên, đổi chỗ, xoá) để ô và tiêu điểm không nhảy sang dòng khác.
  const [ids, setIds] = useState<string[]>(() => fields.map(newId))
  let rowIds = ids
  if (ids.length !== fields.length) { rowIds = fields.map((_, i) => ids[i] ?? newId()); setIds(rowIds) }
  const deferred = useDeferredValue(fields)
  const preview = useMemo(() => previewFields(deferred, sample), [JSON.stringify(deferred), sample]) // eslint-disable-line react-hooks/exhaustive-deps
  const refsBy = useMemo(() => fields.map((f, i) => [...fieldRefs(f.formula)].map((k) => [k, i] as const)), [JSON.stringify(fields)]) // eslint-disable-line react-hooks/exhaustive-deps
  const patch = (i: number, p: Partial<Row>) => set({ fields: fields.map((f, j) => (j === i ? { ...f, ...p } : f)) })
  const others = (i: number) => fields.filter((_, j) => j !== i).map((f) => f.key)
  const used = (key: string, i: number) => refsBy.some((r, j) => j !== i && r.some(([k]) => k === key))
  const focus = (sel: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(sel)?.focus())
  const commit = (next: Row[], nextIds: string[]) => { setIds(nextIds); set({ fields: next }) }
  const move = (i: number, d: -1 | 1) => {
    const n = [...fields]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x!)
    const m = [...rowIds]; const [y] = m.splice(i, 1); m.splice(i + d, 0, y!)
    commit(n, m)
    const edge = i + d === 0 || i + d === fields.length - 1
    focus(`[data-fx="${uid}-${y}-${d === -1 ? (edge ? 'down' : 'up') : (edge ? 'up' : 'down')}"]`)
  }
  const remove = (i: number) => { commit(fields.filter((_, j) => j !== i), rowIds.filter((_, j) => j !== i)); focus(`[data-fx="${uid}-add"]`) }
  const add = () => { const id = newId(); commit([...fields, { key: uniqueKey(`field_${fields.length + 1}`, fields.map((f) => f.key)), name: '', formula: '' }], [...rowIds, id]); focus(`[data-fx="${uid}-${id}-name"]`) }
  return (
    <fieldset className="wf-f wf-set">
      <legend>Trường tính toán</legend>
      <ol className="wf-rows">
        {fields.map((f, i) => {
          const label = f.name || `${i + 1}`
          const rid = rowIds[i]!
          const other = used(f.key, i)
          const stepUsed = usedKeys?.has(f.key) ?? false
          const keyLocked = other || stepUsed
          const refs = quotedRefs(f.formula, options)
          return (
            <li key={rid} className="wf-row">
              <div className="wf-row-top">
                <input data-fx={`${uid}-${rid}-name`} aria-label={`Tên trường ${i + 1}`} value={f.name} maxLength={40} placeholder="Tên trường"
                  onChange={(e) => patch(i, { name: e.target.value, key: nextKey(f, e.target.value, others(i), { locked: keyLocked, placeholder: /^(field|truong)_\d+$/, fallback: 'field' }) })} />
                <button type="button" data-fx={`${uid}-${rid}-up`} className="icon-btn" aria-label={`Chuyển trường ${label} lên`} disabled={i === 0} onClick={() => move(i, -1)}><Icon name="up" /></button>
                <button type="button" data-fx={`${uid}-${rid}-down`} className="icon-btn" aria-label={`Chuyển trường ${label} xuống`} disabled={i === fields.length - 1} onClick={() => move(i, 1)}><Icon name="arrow-down" /></button>
                {!other || stepUsed ? (
                  <button type="button" className="icon-btn" aria-label={`Xoá trường ${label}`} disabled={fields.length <= 1 || stepUsed} onClick={() => remove(i)}><Icon name="trash" /></button>
                ) : (
                  <ConfirmAction label={`Xoá trường ${label}`} icon="trash" iconOnly className="icon-btn" question={`Trường khác đang dùng [${f.key}]. Xoá trường này thì công thức đó báo lỗi.`} confirmLabel="Vẫn xoá" disabled={fields.length <= 1} onConfirm={() => remove(i)} />
                )}
              </div>
              <small className="wf-code">Mã: {f.key}{keyLocked ? ' (đang được dùng nên không đổi mã khi đổi tên)' : ''}. Dùng ở trường sau: [{f.key}]</small>
              <FormulaBox label={`Công thức của ${label}`} value={f.formula} vars={options} keys={fields.slice(0, i).map((x) => x.key)} onChange={(v) => patch(i, { formula: v })}
                hint={i === 0 ? 'Gõ tên hàm, {{ để chèn biến, [ để dùng trường ở trên. Ngăn tham số bằng ; và số thập phân viết 1.5.' : undefined} />
              {refs.length > 0 && (
                <ul className="wf-var-refs" aria-label={`Cột dùng trong Công thức của ${label}`}>
                  {refs.map((r) => <li key={r.raw} className={r.name === null || r.note ? 'gone' : undefined}>{r.name === null ? '(cột đã xoá)' : r.note ? `${r.name} (${r.note})` : r.name}</li>)}
                </ul>
              )}
              {preview[i] && <Result p={preview[i]!} label={label} />}
            </li>
          )
        })}
      </ol>
      <button type="button" data-fx={`${uid}-add`} className="btn-text wf-add" disabled={fields.length >= MAX_FIELDS} onClick={add}><Icon name="plus" />Thêm trường</button>
      {fields.length >= MAX_FIELDS && <small className="wf-hint">Tối đa {MAX_FIELDS} trường.</small>}
      <small className="wf-hint">Xem trước tính ngay ở trình duyệt bằng dữ liệu thử, không gọi máy chủ. Nội dung của khách trong biến không bao giờ thành công thức.</small>
    </fieldset>
  )
}
