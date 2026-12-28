// Form "Gọi kết nối": nguồn, kết nối dùng (của tôi hay dùng chung), thao tác (Đọc/Ghi) và tham số theo schema của thao tác.
// Tham số giữ đúng kiểu theo schema (số là số, đúng/sai là boolean); ô chữ vẫn chèn được biến, và biến/công thức thay được giá trị đã gõ kiểu.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { skillsPath } from '../../lib/route.ts'
import { useTyping } from '../typing.ts'
import { VarInput } from '../VarInput.tsx'
import { Field, type FormProps } from './shared.tsx'

type Via = { kind: 'mine' } | { kind: 'shared'; connectionId: string }
type Kind = 'read' | 'write'
type PType = 'string' | 'number' | 'integer' | 'boolean' | 'json'
interface Prop { name: string; type: PType; /** Kiểu JSON gốc khi `json` là object hay array (để kiểm kiểu ô JSON). */ shape?: 'object' | 'array'; enum?: unknown[]; description?: string; required: boolean }

const viaValue = (v: Via | undefined) => (v?.kind === 'shared' ? `shared:${v.connectionId}` : 'mine')
const viaOf = (s: string): Via => (s.startsWith('shared:') ? { kind: 'shared', connectionId: s.slice(7) } : { kind: 'mine' })
const isTemplate = (v: unknown) => typeof v === 'string' && v.includes('{{')
const ONE_VAR = /^\{\{[^{}]+\}\}$/
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** Các tham số từ JSON schema của thao tác (chỉ mức đầu). Schema phức tạp (anyOf, oneOf, allOf, $ref, không có type) thì `json`: ô JSON, không đoán kiểu. */
export function propsOf(schema: unknown): Prop[] {
  const s = schema && typeof schema === 'object' ? (schema as { properties?: unknown; required?: unknown }) : {}
  const req = new Set(Array.isArray(s.required) ? s.required.filter((x): x is string => typeof x === 'string') : [])
  const props = s.properties && typeof s.properties === 'object' ? (s.properties as Record<string, unknown>) : {}
  return Object.entries(props).map(([name, raw]) => {
    const d = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const complex = ['anyOf', 'oneOf', 'allOf', '$ref', 'not'].some((k) => k in d)
    const ts = (Array.isArray(d.type) ? d.type : [d.type]).filter((x) => typeof x === 'string' && x !== 'null') as string[]
    const t = ts.length === 1 ? ts[0] : undefined
    const base = { name, ...(typeof d.description === 'string' ? { description: d.description } : {}), required: req.has(name) }
    if (complex || !t) return { ...base, type: 'json' as const }
    if (t === 'object' || t === 'array') return { ...base, type: 'json' as const, shape: t }
    if (t === 'number' || t === 'integer' || t === 'boolean') return { ...base, type: t }
    if (t === 'string') return { ...base, type: 'string' as const, ...(Array.isArray(d.enum) ? { enum: d.enum } : {}) }
    return { ...base, type: 'json' as const }
  })
}

/** Schema cho phép tham số tự do (không khai `properties`, hoặc `additionalProperties`): cả args là một ô JSON. */
function freeArgs(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false
  const d = schema as { properties?: unknown; additionalProperties?: unknown }
  return !(d.properties && typeof d.properties === 'object') || (!!d.additionalProperties && d.additionalProperties !== false)
}

const DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/
/** Cùng luật `parseNumber` của runtime (approval-binding): số thập phân sạch, nguyên an toàn, thập phân tối đa 15 chữ số có nghĩa. */
export function parseNum(v: string, integer: boolean): number | null {
  const t = v.trim()
  if (!DECIMAL.test(t)) return null
  const n = Number(t)
  if (!Number.isFinite(n)) return null
  if (!t.includes('.')) return Number.isSafeInteger(n) ? n : null
  if (t.replace(/^-/, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length > 15) return null
  return integer && !Number.isInteger(n) ? null : n
}

/** Số đầu tiên trong JSON (ngoài chuỗi) mà luật `parseNum` của runtime không nhận (vượt an toàn, có mũ, quá 15 chữ số có nghĩa...), hoặc null. */
function badNumber(text: string): string | null {
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    const tok = m[0]
    if (tok.startsWith('"')) continue
    if (parseNum(tok, false) === null) return tok
  }
  return null
}

/** Giá trị đang lưu có hợp với kiểu khai trong schema không (không hợp thì hiện ô JSON để thấy đúng thứ đã lưu). */
function fits(p: Prop, v: unknown): boolean {
  if (v === undefined) return true
  if (p.type === 'string') return typeof v === 'string'
  if (p.type === 'number' || p.type === 'integer') return typeof v === 'number' || typeof v === 'string'
  if (p.type === 'boolean') return typeof v === 'boolean' || typeof v === 'string'
  return true
}

const shown = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' ? v : '')

function NumberArg({ p, value, options, onChange }: { p: Prop; value: unknown; options: FormProps['options']; onChange(v: unknown): void }) {
  const integer = p.type === 'integer'
  const [text, setText] = useState(shown(value))
  const cur = (t: string) => (t.trim() === '' ? undefined : parseNum(t, integer) ?? t)
  // Giữ chữ đang gõ ("1." chưa là số); chỉ lấy lại từ config khi nó đổi từ nơi khác.
  useEffect(() => { setText((t) => (cur(t) === value ? t : shown(value))) }, [value, integer])
  const bad = text.trim() !== '' && !isTemplate(text) && parseNum(text, integer) === null
  return (
    <>
      <VarInput label={p.name} value={text} options={options} hint={hintOf(p, integer ? 'số nguyên' : 'số')}
        onChange={(v) => { setText(v); onChange(cur(v)) }} />
      {bad && <p className="form-error" role="alert">{`"${p.name}" không phải số${integer ? ' nguyên' : ''} hợp lệ (số sạch, không +, không 1e3, tối đa 15 chữ số), chưa gửi được như số.`}</p>}
    </>
  )
}

const hintOf = (p: Prop, kind: string) => [p.required ? 'Bắt buộc' : null, kind, p.description].filter(Boolean).join(' · ')

/** Ô chọn từ danh sách cố định, kèm nút chuyển sang nhập biến/công thức (và quay lại). Giá trị ngoài danh sách hiện đúng giá trị đó. */
function ChoiceArg({ p, value, options, choices, onChange }: { p: Prop; value: unknown; options: FormProps['options']; choices: Array<{ value: string; label: string }>; onChange(v: unknown): void }) {
  const [asVar, setAsVar] = useState(isTemplate(value))
  if (asVar) {
    return (
      <div className="wf-arg">
        <VarInput label={p.name} value={typeof value === 'string' ? value : ''} options={options} hint={hintOf(p, 'biến hoặc công thức')} onChange={(v) => onChange(v === '' ? undefined : v)} />
        <button type="button" className="btn-text wf-add" onClick={() => { setAsVar(false); onChange(undefined) }}>Chọn từ danh sách</button>
      </div>
    )
  }
  const cur = value === undefined ? '' : String(value)
  const outside = cur !== '' && !choices.some((c) => c.value === cur)
  return (
    <div className="wf-arg">
      <Field label={p.name} hint={hintOf(p, 'chọn một giá trị')}>
        {(id) => (
          <select id={id} value={cur} onChange={(e) => { const v = e.target.value; onChange(v === '' ? undefined : p.type === 'boolean' ? v === 'true' : v) }}>
            <option value="">(để trống)</option>
            {outside && <option value={cur}>{`${cur} (ngoài danh sách)`}</option>}
            {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        )}
      </Field>
      <button type="button" className="btn-text wf-add" onClick={() => setAsVar(true)}>Dùng biến hoặc công thức</button>
    </div>
  )
}

/**
 * Ô JSON (đối tượng, danh sách, schema phức tạp, hay cả args). Nhận: JSON hợp lệ không có số nguyên vượt an toàn, hoặc đúng một biến trọn giá trị (lưu chuỗi).
 * `whole`: ô của cả args (chỉ nhận đối tượng). Gõ `{{` có gợi ý biến.
 */
function JsonArg({ label, p, value, options, whole, onChange }: { label: string; p?: Prop; value: unknown; options: FormProps['options']; whole?: boolean; onChange(v: unknown): void }) {
  // Chuỗi hiện đúng như phải gõ để ra chính chuỗi đó (có nháy), trừ một biến trọn giá trị hiện trần.
  const oneVar = (v: unknown) => typeof v === 'string' && ONE_VAR.test(v.trim())
  const pretty = (v: unknown) => (v === undefined ? '' : oneVar(v) ? (v as string) : JSON.stringify(v, null, 2))
  const same = (t: string, v: unknown) => {
    if (v === undefined) return t.trim() === ''
    // Chữ đã gõ khớp giá trị theo cách nào cũng giữ (JSON có nháy hay một biến trần): người dùng chọn cách viết, không đổi ngầm.
    try { if (JSON.stringify(JSON.parse(t)) === JSON.stringify(v)) return true } catch { /* thử dạng biến trần */ }
    return oneVar(v) && t.trim() === (v as string).trim()
  }
  const [text, setText] = useState(pretty(value))
  const [bad, setBad] = useState<string | null>(null)
  useTyping(useId(), bad !== null)
  // Ô đang có chữ chưa hợp lệ (đang gõ dở) thì không bị thay giữa chừng; chỉ lấy lại từ config khi nó đổi từ nơi khác.
  useEffect(() => { setText((t) => (bad || same(t, value) ? t : pretty(value))) }, [value, bad])
  const what = whole || p?.shape === 'object' ? 'đối tượng' : p?.shape === 'array' ? 'danh sách' : 'JSON'
  return (
    <>
      <VarInput label={label} multiline rows={4} value={text} options={options} hint={p ? `${hintOf(p, `${what} dạng JSON`)}. Gõ {{ để chèn biến.` : 'Đối tượng JSON, gõ {{ để chèn biến vào chuỗi.'}
        onChange={(v) => {
          setText(v)
          if (v.trim() === '') { setBad(null); onChange(undefined); return }
          if (!whole && ONE_VAR.test(v.trim())) { setBad(null); onChange(v.trim()); return }
          let j: unknown
          try { j = JSON.parse(v) } catch { setBad(`JSON của "${p?.name ?? 'tham số'}" chưa hợp lệ, chưa lưu thay đổi này.`); return }
          const bn = badNumber(v)
          if (bn !== null) { setBad(`JSON của "${p?.name ?? 'tham số'}" có số ${bn.length > 20 ? `${bn.slice(0, 20)}…` : bn} mà runtime không nhận làm số (số sạch, nguyên trong khoảng an toàn, không 1e3, tối đa 15 chữ số có nghĩa). Hãy gõ số đó thành chữ trong dấu nháy. Chưa lưu.`); return }
          const isObj = !!j && typeof j === 'object' && !Array.isArray(j)
          if ((whole || p?.shape === 'object') && !isObj) { setBad(`"${p?.name ?? 'Tham số'}" cần một đối tượng JSON. Chưa lưu.`); return }
          if (p?.shape === 'array' && !Array.isArray(j)) { setBad(`"${p.name}" cần một danh sách JSON. Chưa lưu.`); return }
          setBad(null); onChange(j)
        }} />
      {bad && <p className="form-error" role="alert">{bad}</p>}
    </>
  )
}

interface PendingOp { kind: 'op' | 'source'; op: string; opKind: Kind; connectorId?: string; via?: Via; keep: Record<string, unknown>; drop: string[] }

export function ConnectorForm({ cfg, set, replace, spaceId, options }: FormProps) {
  const rpc = useRpc()
  const connectorId: string = typeof cfg.connectorId === 'string' ? cfg.connectorId : ''
  const via: Via = cfg.via?.kind === 'shared' ? { kind: 'shared', connectionId: String(cfg.via.connectionId ?? '') } : { kind: 'mine' }
  const op: string = typeof cfg.op === 'string' ? cfg.op : ''
  // Thiếu opKind coi là ghi (như `sideEffectOf` của máy chủ): không bao giờ hạ một bước ghi thành đọc vì thiếu khoá.
  const opKind: Kind = cfg.opKind === 'read' ? 'read' : 'write'
  const args: Record<string, unknown> = cfg.args && typeof cfg.args === 'object' && !Array.isArray(cfg.args) ? cfg.args : {}
  const [pending, setPending] = useState<PendingOp | null>(null)
  // Ô đã hiện dạng JSON (giá trị không hợp kiểu lúc mở) giữ dạng đó theo (bước, thao tác, tham số) tới khi đổi thao tác: gõ ra giá trị hợp kiểu không được đổi component giữa chừng.
  const jsonModes = useRef(new Set<string>())

  const srcs = useQuery({ queryKey: ['wf-connector-options', spaceId], queryFn: () => rpc.workflows.connectorOptions({ spaceId }), staleTime: 30_000 })
  const list = srcs.data ?? []
  const src = list.find((s) => s.connectorId === connectorId)
  const conns = useMemo(() => {
    const out: Array<{ value: string; label: string }> = []
    if (src?.mine) out.push({ value: 'mine', label: 'Kết nối của tôi' })
    for (const c of src?.shared ?? []) out.push({ value: `shared:${c.connectionId}`, label: `${c.account} (dùng chung)` })
    return out
  }, [src])
  const usable = conns.some((c) => c.value === viaValue(via))
  const ops = useQuery({
    queryKey: ['wf-connector-ops', spaceId, connectorId, viaValue(via)],
    queryFn: () => rpc.workflows.connectorOps({ spaceId, connectorId, via }),
    enabled: !!connectorId && usable, staleTime: 30_000,
  })
  const opList = ops.data ?? []
  const cur = opList.find((o) => o.op === op)
  const props = useMemo(() => propsOf(cur?.schema), [cur])
  const free = !!cur && freeArgs(cur.schema)
  const known = new Set(props.map((p) => p.name))
  const extra = free ? [] : Object.keys(args).filter((k) => !known.has(k))
  const setArg = (name: string, v: unknown) => {
    const { [name]: _drop, ...rest } = args
    set({ args: v === undefined ? rest : { ...rest, [name]: v } })
  }
  /** Tham số cùng tên và hợp kiểu của thao tác `name` được giữ; phần còn lại bị bỏ. Tính trên args hiện hành. `name` rỗng: bỏ hết. */
  const splitFor = (name: string) => {
    const o = opList.find((x) => x.op === name)
    const next = !o ? [] : freeArgs(o.schema) ? null : propsOf(o.schema)
    const keep: Record<string, unknown> = {}
    const drop: string[] = []
    for (const [k, v] of Object.entries(args)) {
      if (next === null) { keep[k] = v; continue }
      const np = next.find((x) => x.name === k)
      if (np && fits(np, v)) keep[k] = v; else drop.push(k)
    }
    return { o, keep, drop }
  }
  const switchOp = (name: string) => {
    const { o, keep, drop } = splitFor(name)
    // Về "Chọn thao tác" khi đã có tham số cũng phải hỏi trước, như đổi sang thao tác khác làm mất tham số.
    if (drop.length === 0) { set(o ? { op: o.op, opKind: o.kind, args: keep } : { op: '', opKind: 'read', args: {} }); return }
    setPending({ kind: 'op', op: o?.op ?? '', opKind: o?.kind ?? 'read', keep, drop })
  }
  const pickSource = (id: string) => {
    if (id === connectorId) return
    const s = list.find((x) => x.connectorId === id)
    const v: Via = s && !s.mine && s.shared[0] ? { kind: 'shared', connectionId: s.shared[0].connectionId } : { kind: 'mine' }
    if (Object.keys(args).length > 0 || op) { setPending({ kind: 'source', op: '', opKind: 'read', connectorId: id, via: v, keep: {}, drop: Object.keys(args) }); return }
    replace({ ...cfg, connectorId: id, via: v, op: '', opKind: 'read', args: {} })
  }
  const applyPending = () => {
    if (!pending) return
    if (pending.kind === 'source') replace({ ...cfg, connectorId: pending.connectorId, via: pending.via, op: '', opKind: 'read', args: {} })
    else {
      // Tính lại theo tham số lúc bấm (người dùng có thể đã sửa trong lúc câu hỏi còn mở), không dùng ảnh chụp lúc hỏi.
      const { keep } = splitFor(pending.op)
      set({ op: pending.op, opKind: pending.opKind, args: keep })
    }
    setPending(null)
  }
  const noConn = srcs.isSuccess && (list.length === 0 || (!!connectorId && !!src && conns.length === 0) || (!!connectorId && !src))

  return (
    <>
      {srcs.error != null && (
        <p className="form-error" role="alert">{`Không tải được danh sách kết nối: ${errText(srcs.error, 'lỗi không rõ')}. Kiểm tra mạng rồi `}<button type="button" className="btn-text" onClick={() => void srcs.refetch()}>Thử lại</button></p>
      )}
      <Field label="Nguồn">
        {(id) => (
          <select id={id} value={connectorId} onChange={(e) => pickSource(e.target.value)}>
            <option value="">Chọn nguồn</option>
            {list.map((s) => <option key={s.connectorId} value={s.connectorId}>{s.label}</option>)}
            {connectorId && !src && srcs.isSuccess && <option value={connectorId}>Nguồn không còn dùng được</option>}
          </select>
        )}
      </Field>
      {noConn && (
        <p className="wf-note warn">
          <Icon name="warn" />
          <span>Chưa có kết nối dùng được. <a className="text-act" href={skillsPath('connections')}>Mở trang Kết nối</a> để nối dịch vụ rồi quay lại.</span>
        </p>
      )}
      {connectorId && conns.length > 0 && (
        <Field label="Kết nối" hint="Dùng kết nối của bạn hoặc một kết nối dùng chung đã mở cho space này.">
          {(id) => (
            <select id={id} value={usable ? viaValue(via) : '__gone'} onChange={(e) => set({ via: viaOf(e.target.value) })}>
              {!usable && <option value="__gone" disabled>Kết nối đã lưu không còn dùng được</option>}
              {conns.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          )}
        </Field>
      )}
      {ops.error != null && (
        <p className="form-error" role="alert">{`Không tải được thao tác của nguồn này: ${errText(ops.error, 'lỗi không rõ')}. `}<button type="button" className="btn-text" onClick={() => void ops.refetch()}>Thử lại</button></p>
      )}
      {connectorId && usable && (
        <Field label="Thao tác">
          {(id) => (
            <select id={id} value={op} onChange={(e) => switchOp(e.target.value)}>
              <option value="">Chọn thao tác</option>
              {opList.map((o) => <option key={o.op} value={o.op} title={o.description}>{`${o.kind === 'read' ? 'Đọc' : 'Ghi'} · ${o.op}`}</option>)}
              {op && ops.isSuccess && !cur && <option value={op}>{`${opKind === 'read' ? 'Đọc' : 'Ghi'} · ${op} (không còn)`}</option>}
            </select>
          )}
        </Field>
      )}
      {ops.isSuccess && opList.length === 0 && <p className="wf-hint">Kết nối này chưa có thao tác nào dùng được. Kiểm tra quyền của kết nối ở trang Kết nối.</p>}
      {pending && (
        <div className="wf-confirm" role="group" aria-label={pending.kind === 'source' ? 'Đổi nguồn' : 'Đổi thao tác'}>
          <p className="wf-note warn" role="alert">{pending.kind === 'source' ? 'Đổi nguồn sẽ bỏ thao tác và các tham số đã nhập' : `Đổi thao tác sẽ bỏ các tham số không còn hợp: ${pending.drop.join(', ')}`}.</p>
          <div className="wf-acts">
            <button type="button" className="btn-text" onClick={applyPending}>{pending.kind === 'source' ? 'Đổi nguồn và bỏ tham số' : 'Đổi và bỏ tham số'}</button>
            <button type="button" className="btn-text" onClick={() => setPending(null)}>{pending.kind === 'source' ? 'Giữ nguồn cũ' : 'Giữ thao tác cũ'}</button>
          </div>
        </div>
      )}
      {cur?.description && <p className="wf-hint">{cur.description}</p>}
      {op && ops.isSuccess && !cur && <p className="form-error" role="alert">{`Thao tác "${op}" không còn ở nguồn này. Hãy chọn thao tác khác.`}</p>}
      {cur && cur.kind !== opKind && (
        <div className="form-error" role="alert">
          <span>{`Thao tác "${op}" đã đổi từ ${opKind === 'read' ? 'Đọc sang Ghi' : 'Ghi sang Đọc'}. Xem lại tham số và cổng duyệt rồi cập nhật.`}</span>
          <button type="button" className="btn-text" onClick={() => set({ opKind: cur.kind })}>Cập nhật loại thao tác</button>
        </div>
      )}
      {cur && cur.kind === 'write' && cur.kind === opKind && <p className="wf-note warn"><Icon name="warn" /><span>Thao tác ghi: workflow sẽ làm thật khi chạy.</span></p>}
      {cur && free && <JsonArg key={`${op}:args`} label="Tham số (JSON)" whole value={Object.keys(args).length ? args : undefined} options={options} onChange={(v) => set({ args: (v ?? {}) as Record<string, unknown> })} />}
      {cur && !free && props.length > 0 && (
        <fieldset className="wf-f wf-set">
          <legend>Tham số</legend>
          <div className="wf-args">
            {props.map((p) => {
              const v = args[p.name]
              const k = `${op}:${p.name}`
              if (p.type === 'json' || !fits(p, v)) jsonModes.current.add(k)
              const json = jsonModes.current.has(k)
              if (json) return <JsonArg key={k} label={`${p.name} (JSON)`} p={{ ...p, type: 'json' }} value={v} options={options} onChange={(x) => setArg(p.name, x)} />
              if (p.type === 'number' || p.type === 'integer') return <NumberArg key={k} p={p} value={v} options={options} onChange={(x) => setArg(p.name, x)} />
              if (p.type === 'boolean') return <ChoiceArg key={k} p={p} value={v} options={options} choices={[{ value: 'true', label: 'Đúng' }, { value: 'false', label: 'Sai' }]} onChange={(x) => setArg(p.name, x)} />
              if (p.enum) return <ChoiceArg key={k} p={p} value={v} options={options} choices={p.enum.map((e) => ({ value: String(e), label: String(e) }))} onChange={(x) => setArg(p.name, x)} />
              return <VarInput key={k} label={p.name} value={typeof v === 'string' ? v : ''} options={options} hint={hintOf(p, 'chữ')} onChange={(x) => setArg(p.name, x === '' ? undefined : x)} />
            })}
          </div>
        </fieldset>
      )}
      {cur && extra.length > 0 && (
        <fieldset className="wf-f wf-set">
          <legend>Tham số không còn trong thao tác</legend>
          {extra.map((k) => (
            <div key={k} className="wf-arg">
              <p className="wf-hint">{`${k}: ${typeof args[k] === 'string' ? args[k] : JSON.stringify(args[k])}`}</p>
              <button type="button" className="btn-text wf-add" aria-label={`Bỏ tham số ${k}`} onClick={() => setArg(k, undefined)}>Bỏ</button>
            </div>
          ))}
        </fieldset>
      )}
    </>
  )
}
