// Bộ tính công thức (spec NC24 mục 5). Chạy cả ở trình duyệt nên không dùng node:*.
// Biến và giá trị là dữ liệu không tin cậy: chỉ đọc thuộc tính riêng, không eval, không regex dựng từ dữ liệu.
import type { VarRef } from '../varrefs.ts'
import { callFn, checkLen, cmpCost, compare, fail, finite, strCost, toNum, toText, type Env } from './functions.ts'
import { FORMULA_LIMITS as L, FormulaError, parseFormula, type Node } from './parse.ts'

export { FUNCTIONS } from './functions.ts'

export type Val = number | string | boolean | null | Val[] | { [k: string]: Val }
export interface EvalScope {
  vars(ref: VarRef): unknown
  fields: ReadonlyMap<string, Val>
  now: Date
  timezone: string
}

/** Độ sâu đệ quy tối đa của bộ tính (không phải trần 32 của bộ phân tích: cây lệch trái 250 nút sâu ~250). Bộ phân tích đã giới hạn 500 nút. */
const MAX_DEPTH = 1000
const MAX_DATA_DEPTH = 32

const short = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s)

const setOwn = (o: Record<string, Val>, k: string, v: Val) =>
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })

/** Đọc theo đường dẫn chỉ qua thuộc tính riêng (mảng: chỉ chỉ số). Thiếu thì undefined. Cho bộ giải biến dùng. */
export function getPath(root: unknown, path: readonly string[]): unknown {
  let cur = root
  for (const k of path) {
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d{0,5})$/.test(k) || Number(k) >= cur.length) return undefined
      cur = cur[Number(k)]
    } else if (typeof cur === 'object' && cur !== null && Object.hasOwn(cur, k)) cur = (cur as Record<string, unknown>)[k]
    else return undefined
  }
  return cur
}

interface State { ops: number; depth: number }
/** Ngân sách dữ liệu vào, tách khỏi trần phép tính; dùng chung cho mọi trường của một evalFields. */
const DATA_MAX = { values: 100_000, chars: 1_000_000 }
interface Shared { values: number; chars: number; memo: Map<string, Val | undefined> }
const newShared = (): Shared => ({ values: 0, chars: 0, memo: new Map() })

export function evalFormula(n: Node, s: EvalScope): Val {
  return evalWith(n, s, newShared())
}

function evalWith(n: Node, s: EvalScope, sh: Shared): Val {
  const st: State = { ops: 0, depth: 0 }
  const tick = (units: number, at: number) => {
    st.ops += units
    if (st.ops > L.ops) fail('Công thức quá 10.000 phép tính.', at)
  }

  /** Đổi giá trị thô thành Val: chỉ JSON hữu hạn, chuỗi ≤ 64 KB, danh sách ≤ 1000, thuộc tính riêng. */
  function toVal(x: unknown, at: number, depth: number): Val {
    if (++sh.values > DATA_MAX.values) fail('Dữ liệu đưa vào công thức quá lớn (quá 100.000 giá trị).', at)
    switch (typeof x) {
      case 'string':
        checkLen(x.length, at)
        sh.chars += x.length
        if (sh.chars > DATA_MAX.chars) fail('Dữ liệu đưa vào công thức quá lớn (quá 1.000.000 ký tự).', at)
        return x
      case 'boolean': return x
      case 'number': return Number.isFinite(x) ? x : fail('Giá trị số không hữu hạn.', at)
      case 'undefined': return null
      case 'object': break
      default: return fail('Giá trị không dùng được trong công thức.', at)
    }
    if (x === null) return null
    if (depth >= MAX_DATA_DEPTH) return fail('Giá trị lồng quá sâu.', at)
    if (x instanceof Date) return Number.isFinite(x.getTime()) ? x.toISOString() : fail('Ngày không hợp lệ.', at)
    if (Array.isArray(x)) {
      if (x.length > L.list) return fail('Danh sách quá 1000 phần tử.', at)
      return x.map((y) => toVal(y, at, depth + 1))
    }
    const keys = Object.keys(x)
    if (keys.length > L.list) return fail('Đối tượng quá 1000 khoá.', at)
    const o: Record<string, Val> = {}
    for (const k of keys) setOwn(o, k, toVal((x as Record<string, unknown>)[k], at, depth + 1))
    return o
  }

  const readVar = (ref: VarRef, at: number): Val | undefined => {
    // Mỗi biến chỉ đọc và sao một lần cho cả lần tính (cả thiếu); lần sau lấy lại, vẫn tính 1 phép.
    if (sh.memo.has(ref.raw)) return sh.memo.get(ref.raw)
    let raw: unknown
    // Lời lỗi của bộ giải biến có thể chứa dữ liệu khách: luôn thay bằng lời cố định.
    try { raw = s.vars(ref) } catch { return fail('Không đọc được biến.', at) }
    const v = raw === undefined ? undefined : toVal(raw, at, 0)
    sh.memo.set(ref.raw, v)
    return v
  }

  const env: Env = {
    scope: s,
    tick,
    ev: (x) => ev(x),
    peek: (x) => {
      if (x.t !== 'var') return ev(x)
      tick(1, x.at)
      return readVar(x.ref, x.at)
    },
  }

  function ev(x: Node): Val {
    if (++st.depth > MAX_DEPTH) fail('Công thức lồng quá sâu.', x.at)
    try {
      tick(1, x.at)
      switch (x.t) {
        case 'num': return Number.isFinite(x.v) ? x.v : fail('Số không hữu hạn.', x.at)
        case 'str': checkLen(x.v.length, x.at); return x.v
        case 'bool': return x.v
        case 'var': {
          const v = readVar(x.ref, x.at)
          return v === undefined ? fail(`Biến ${short(x.ref.raw)} chưa có giá trị.`, x.at) : v
        }
        case 'field': {
          const v = s.fields.get(x.key)
          return v === undefined ? fail(`Trường [${short(x.key)}] chưa có giá trị: phải đặt ở trên trường đang tính.`, x.at) : v
        }
        case 'un': return finite(-toNum(ev(x.a), x.at), x.at)
        case 'bin': return bin(x)
        case 'call': return callFn(x.fn, x.args, env, x.at)
        default: return fail('Nút công thức không hợp lệ.', 0)
      }
    } finally { st.depth-- }
  }

  function bin(x: Extract<Node, { t: 'bin' }>): Val {
    const a = ev(x.a)
    const b = ev(x.b)
    const at = x.at
    switch (x.op) {
      case '&': {
        const ta = toText(a, at), tb = toText(b, at)
        checkLen(ta.length + tb.length, at)
        tick(strCost(ta.length + tb.length), at)
        return ta + tb
      }
      case '=': case '<>': case '<': case '<=': case '>': case '>=':
        tick(cmpCost(typeof a === 'string' ? a.length : 0, typeof b === 'string' ? b.length : 0), at)
        return compare(x.op, a, b, at, s.timezone)
      default: {
        const p = toNum(a, at), q = toNum(b, at)
        switch (x.op) {
          case '+': return finite(p + q, at)
          case '-': return finite(p - q, at)
          case '*': return finite(p * q, at)
          case '/': return q === 0 ? fail('Chia cho 0.', at) : finite(p / q, at)
          case '%': return q === 0 ? fail('Chia cho 0 (phép %).', at) : finite(p % q, at)
          case '^': return finite(p ** q, at)
        }
        return fail('Phép tính không hợp lệ.', at)
      }
    }
  }

  try {
    return ev(n)
  } catch (e) {
    if (e instanceof FormulaError) throw e
    // Bộ giải biến của người gọi hỏng, hoặc lỗi ngoài dự kiến: vẫn chỉ ném FormulaError, không lộ chi tiết.
    throw new FormulaError('Lỗi nội bộ khi tính công thức.', 0)
  }
}

/** Tính lần lượt các trường; trường sau dùng `[key]` của trường trước. Lỗi mang tên trường, không mang giá trị. */
export function evalFields(fields: Array<{ key: string; name: string; formula: string }>, s: Omit<EvalScope, 'fields'>): Record<string, Val> {
  if (fields.length > 30) throw new FormulaError('Tính toán tối đa 30 trường.', 0)
  const done = new Map<string, Val>()
  const out: Record<string, Val> = {}
  const sh = newShared()
  for (const f of fields) {
    const label = `Trường "${short(f.name)}"`
    if (done.has(f.key)) throw new FormulaError(`${label}: khoá bị trùng với trường khác.`, 0)
    let v: Val
    try {
      v = evalWith(parseFormula(f.formula), { ...s, fields: done }, sh)
    } catch (e) {
      if (e instanceof FormulaError) throw new FormulaError(`${label}: ${e.message} (vị trí ${e.at})`, e.at)
      throw e
    }
    done.set(f.key, v)
    setOwn(out, f.key, v)
  }
  return out
}
