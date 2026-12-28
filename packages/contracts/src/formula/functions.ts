// Hàm công thức và các phép ép kiểu (spec NC24 mục 5). Mọi lời lỗi ở đây KHÔNG chứa giá trị của khách:
// chỉ nêu loại giá trị (số, chữ, danh sách...), tên hàm, giới hạn.
import { dayOfIso, isDayText, pad, parseVnDate, parseVnNumber, validDay, zoneParts } from '../vn-values.ts'
import type { EvalScope, Val } from './eval.ts'
import { FORMULA_LIMITS as L, FormulaError, type Node } from './parse.ts'
import { foldFn } from './names.ts'

/** Phần bộ tính mà hàm cần: tính nút con, đếm phép tính, đọc múi giờ/giờ. */
export interface Env {
  scope: EvalScope
  ev(n: Node): Val
  /** Như ev nhưng biến thiếu trả undefined (cho RỖNG, NẾU_RỖNG). */
  peek(n: Node): Val | undefined
  tick(units: number, at: number): void
}

export const fail = (msg: string, at: number): never => { throw new FormulaError(msg, at) }

const isList = (v: Val): v is Val[] => Array.isArray(v)
const isObj = (v: Val): v is { [k: string]: Val } => typeof v === 'object' && v !== null && !Array.isArray(v)
export const kindOf = (v: Val): string =>
  v === null ? 'rỗng' : typeof v === 'number' ? 'số' : typeof v === 'string' ? 'chữ' : typeof v === 'boolean' ? 'đúng/sai' : Array.isArray(v) ? 'danh sách' : 'đối tượng'
/** Chi phí quét một chuỗi: 1 phép cho mỗi 16 ký tự. */
export const strCost = (len: number): number => 1 + (len >> 4)
/** Phí quét thêm khi so hai chuỗi: chuỗi ngắn (tổng ≤ 64 ký tự) miễn phí, sau đó 1 phép mỗi 16 ký tự. */
export const cmpCost = (a: number, b: number): number => Math.max(0, (a + b - 64) >> 4)
const MS_DAY = 86_400_000

// ---- ép kiểu ----
const CLEAN_NUM = /^-?\d+(\.\d+)?$/
const cleanNum = (s: string): number | null => {
  const t = s.trim()
  if (t.length > 40 || !CLEAN_NUM.test(t)) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}
export function toNum(v: Val, at: number): number {
  if (typeof v === 'number') return v
  if (typeof v === 'string') {
    const n = cleanNum(v)
    if (n !== null) return n
    return fail('Chữ này không phải số sạch (như 12 hoặc 12.5). Dùng SỐ() để đọc số kiểu Việt, hoặc & để nối chữ.', at)
  }
  return fail(`Cần số, nhận ${kindOf(v)}.`, at)
}
/** Số chuẩn 15 chữ số có nghĩa (số nguyên an toàn giữ nguyên) để so sánh và đổi chữ. */
const norm15 = (n: number): number => (Number.isSafeInteger(n) ? n : Number(n.toPrecision(15)))
function numText(n: number): string {
  const r = norm15(n)
  const s = String(r)
  if (!s.includes('e')) return s
  if (Math.abs(r) >= 1) return BigInt(r).toString()
  // số nhỏ: mở dạng a.bbbe-N từ chính 15 chữ số, không để nhiễu nhị phân lọt ra
  const [mant, exp] = Math.abs(r).toPrecision(15).split('e') as [string, string]
  const digits = mant.replace('.', '').replace(/0+$/, '')
  const out = digits === '' ? '0' : `0.${'0'.repeat(-Number(exp) - 1)}${digits}`
  return r < 0 && out !== '0' ? `-${out}` : out
}
export function toText(v: Val, at: number): string {
  if (v === null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number') return numText(v)
  if (typeof v === 'boolean') return v ? 'ĐÚNG' : 'SAI'
  return fail(`Không đổi ${kindOf(v)} thành chữ được. Dùng NỐI để ghép danh sách.`, at)
}
export const checkLen = (n: number, at: number): void => { if (n > L.text) fail('Chữ dài quá 64 KB.', at) }
export const finite = (n: number, at: number): number => (Number.isFinite(n) ? (n === 0 ? 0 : n) : fail('Kết quả không hữu hạn hoặc quá lớn.', at))
function toInt(v: Val, at: number, lo: number, hi: number, what: string): number {
  const n = toNum(v, at)
  if (!Number.isInteger(n)) return fail(`${what} phải là số nguyên.`, at)
  if (n < lo || n > hi) return fail(`${what} phải từ ${lo} đến ${hi}.`, at)
  return n
}
const toBool = (v: Val, at: number): boolean => (typeof v === 'boolean' ? v : fail('Điều kiện phải là ĐÚNG hoặc SAI.', at))
const needList = (v: Val, at: number): Val[] => (isList(v) ? v : fail(`Cần danh sách, nhận ${kindOf(v)}.`, at))
const fold = (s: string): string => s.normalize('NFC').toLowerCase()
const isEmptyVal = (v: Val | undefined): boolean =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (isList(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0)

// ---- so sánh (dùng chung cho toán tử và LỌC) ----
const emp = (v: Val) => v === null || (typeof v === 'string' && v.trim() === '')
const ZONED_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/
/** Hai chữ ISO, ít nhất một bên có giờ kèm múi: ngày thuần so theo ngày lịch ở `tz`, hai bên có giờ thì so mốc. */
function isoOrder(a: Val, b: Val, tz: string | undefined): number | undefined {
  if (tz === undefined || typeof a !== 'string' || typeof b !== 'string' || a.length > 40 || b.length > 40) return undefined
  const za = ZONED_RE.test(a), zb = ZONED_RE.test(b)
  if (!za && !zb) return undefined
  const da = isDayText(a), db = isDayText(b)
  let x: string | number, y: string | number
  if (za && zb) { x = Date.parse(a.replace(' ', 'T')); y = Date.parse(b.replace(' ', 'T')); if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined }
  else if (za && db) { const t = Date.parse(a.replace(' ', 'T')); if (!Number.isFinite(t)) return undefined; x = dayOfIso(a.replace(' ', 'T'), tz); y = b }
  else if (zb && da) { const t = Date.parse(b.replace(' ', 'T')); if (!Number.isFinite(t)) return undefined; x = a; y = dayOfIso(b.replace(' ', 'T'), tz) }
  else return undefined
  return x < y ? -1 : x > y ? 1 : 0
}
/** Bằng nhau. Rỗng = rỗng; số với chữ số theo số; chữ không phân biệt hoa thường; ISO có múi giờ theo isoOrder. Danh sách/đối tượng: lỗi.
 *  `fb`: `b` đã fold sẵn (LỌC fold một lần). */
export function looseEq(a: Val, b: Val, at: number, tz?: string, fb?: string): boolean {
  if (isList(a) || isObj(a) || isList(b) || isObj(b)) return fail('Không so sánh được danh sách hay đối tượng.', at)
  if (emp(a) || emp(b)) return emp(a) && emp(b)
  if (typeof a === 'number' && typeof b === 'number') return norm15(a) === norm15(b)
  if (typeof a === 'number' && typeof b === 'string') { const n = cleanNum(b); return n !== null && norm15(n) === norm15(a) }
  if (typeof a === 'string' && typeof b === 'number') { const n = cleanNum(a); return n !== null && norm15(n) === norm15(b) }
  if (typeof a === 'string' && typeof b === 'string') {
    const c = isoOrder(a, b, tz)
    return c !== undefined ? c === 0 : fold(a) === (fb ?? fold(b))
  }
  return a === b
}
/** Thứ tự: -1/0/1, hoặc undefined khi không so được (rỗng, đúng/sai, khác kiểu). */
export function order(a: Val, b: Val, tz?: string, fb?: string): number | undefined {
  const na = typeof a === 'number' ? a : typeof a === 'string' && typeof b === 'number' ? cleanNum(a) : null
  const nb = typeof b === 'number' ? b : typeof b === 'string' && typeof a === 'number' ? cleanNum(b) : null
  if (na !== null && nb !== null) { const p = norm15(na), q = norm15(nb); return p < q ? -1 : p > q ? 1 : 0 }
  if (typeof a === 'string' && typeof b === 'string') {
    const c = isoOrder(a, b, tz)
    if (c !== undefined) return c
    const x = fold(a), y = fb ?? fold(b)
    return x < y ? -1 : x > y ? 1 : 0
  }
  return undefined
}
const applyOrd = (op: string, c: number): boolean => (op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0)
export function compare(op: string, a: Val, b: Val, at: number, tz?: string, fb?: string): boolean {
  if (op === '=') return looseEq(a, b, at, tz, fb)
  if (op === '<>') return !looseEq(a, b, at, tz, fb)
  const c = order(a, b, tz, fb)
  if (c === undefined) return fail(`Không so sánh được ${kindOf(a)} với ${kindOf(b)} bằng ${op}.`, at)
  return applyOrd(op, c)
}

// ---- ngày ----
type DP = { y: number; m: number; d: number; hh: number; mm: number; ss?: number }
const DT_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/
const NOT_DATE = 'Không đọc được ngày. Cần dạng 2026-12-03 hoặc 03/12/2026.'
function dateParts(v: Val, at: number, tz: string): DP {
  if (typeof v !== 'string' || v.length > 64) return fail(NOT_DATE, at)
  const s = v.trim()
  if (isDayText(s)) {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number]
    return validDay(y, m, d) && y >= 1000 ? { y, m, d, hh: 0, mm: 0 } : fail(NOT_DATE, at)
  }
  const m = DT_RE.exec(s)
  if (m) {
    const [y, mo, d, hh, mm] = [m[1], m[2], m[3], m[4], m[5]].map(Number) as [number, number, number, number, number]
    if (!validDay(y, mo, d) || y < 1000 || hh > 23 || mm > 59 || Number(m[6] ?? 0) > 59) return fail(NOT_DATE, at)
    if (m[7] === undefined) return { y, m: mo, d, hh, mm, ss: Number(m[6] ?? 0) }
    const ms = Date.parse(s.replace(' ', 'T'))
    return Number.isFinite(ms) ? { ...zoneParts(ms, tz), ss: ((Math.floor(ms / 1000) % 60) + 60) % 60 } : fail(NOT_DATE, at)
  }
  const p = parseVnDate(s)
  if (!p) return fail(NOT_DATE, at)
  const [y, mo, d] = p.day.split('-').map(Number) as [number, number, number]
  return y >= 1000 ? { y, m: mo, d, hh: p.time?.hh ?? 0, mm: p.time?.mm ?? 0 } : fail(NOT_DATE, at)
}
const dayText = (y: number, m: number, d: number, at: number): string =>
  y >= 1000 && y <= 9999 ? `${y}-${pad(m)}-${pad(d)}` : fail('Ngày ra ngoài khoảng năm 1000 đến 9999.', at)
const utcDay = (p: DP) => Date.UTC(p.y, p.m - 1, p.d)

// ---- danh sách ----
/** Cột của một dòng: thuộc tính riêng `col`; không có thì thuộc tính riêng `col` trong `values` (dòng {id, values}). */
const cell = (row: Val, col: string): Val => {
  if (!isObj(row)) return null
  if (Object.hasOwn(row, col)) return row[col]!
  const v = Object.hasOwn(row, 'values') ? row.values : undefined
  return v !== undefined && isObj(v) && Object.hasOwn(v, col) ? v[col]! : null
}
const cps = (s: string): string[] => Array.from(s.normalize('NFC'))
const MAX_NEEDLE = 1000
/** Kim (đoạn cần tìm): chữ không rỗng, tối đa 1000 ký tự. */
function needle(v: Val, at: number): string {
  const s = toText(v, at).normalize('NFC')
  if (!s) return fail('Đoạn cần tìm không được rỗng.', at)
  return s.length > MAX_NEEDLE ? fail('Đoạn cần tìm dài quá 1000 ký tự.', at) : s
}
function numsOf(a: Val[], at: number, env: Env): number[] {
  const out: number[] = []
  for (const x of a) {
    if (isList(x)) {
      env.tick(x.length, at)
      for (const y of x) { if (!emp(y)) out.push(toNum(y, at)) }
    } else if (!emp(x)) out.push(toNum(x, at))
  }
  return out
}
function containsText(h: string, n: string, env: Env, at: number): boolean {
  env.tick(strCost(h.length), at)
  return fold(h).includes(fold(n))
}
/** Danh sách có phần tử bằng `val` (fold val một lần); tick 1 mỗi phần tử cộng phí quét chuỗi dài. */
function listHas(list: Val[], val: Val, fv: string | undefined, env: Env, at: number): boolean {
  env.tick(list.length, at)
  const vl = typeof val === 'string' ? val.length : 0
  return list.some((x) => {
    if (isList(x) || isObj(x)) return false
    if (typeof x === 'string') env.tick(cmpCost(x.length, vl), at)
    return looseEq(x, val, at, env.scope.timezone, fv)
  })
}
/** Vị trí các lần xuất hiện của `sep` trong `s`, dừng khi vượt `cap` lần (không cấp phát theo kích thước dữ liệu). */
function occurrences(s: string, sep: string, cap: number, env: Env, at: number): number[] {
  const pos: number[] = []
  let i = s.indexOf(sep)
  while (i >= 0) {
    if (pos.length >= cap) break
    env.tick(1, at)
    pos.push(i)
    i = s.indexOf(sep, i + sep.length)
  }
  return pos
}
type Strict = (env: Env, v: Val[], at: number) => Val
type Lazy = (env: Env, a: Node[], at: number) => Val
interface Def { name: string; args: string; desc: string; min: number; max: number; strict?: Strict; lazy?: Lazy }
const MANY = 99 // số tham số không giới hạn (JSON không có Infinity)

const DEFS: Def[] = [
  // Logic
  { name: 'NẾU', args: 'điều kiện; nếu đúng; nếu sai', desc: 'Chọn một trong hai giá trị. Chỉ tính nhánh được chọn. Bỏ "nếu sai" thì ra rỗng.', min: 2, max: 3,
    lazy: (e, a, at) => (toBool(e.ev(a[0]!), at) ? e.ev(a[1]!) : a[2] ? e.ev(a[2]) : null) },
  { name: 'VÀ', args: 'điều kiện 1; điều kiện 2; ...', desc: 'ĐÚNG khi mọi điều kiện đúng (dừng ở điều kiện sai đầu tiên).', min: 1, max: MANY,
    lazy: (e, a, at) => { for (const n of a) if (!toBool(e.ev(n), at)) return false; return true } },
  { name: 'HOẶC', args: 'điều kiện 1; điều kiện 2; ...', desc: 'ĐÚNG khi có một điều kiện đúng (dừng ở điều kiện đúng đầu tiên).', min: 1, max: MANY,
    lazy: (e, a, at) => { for (const n of a) if (toBool(e.ev(n), at)) return true; return false } },
  { name: 'KHÔNG', args: 'điều kiện', desc: 'Đảo ĐÚNG thành SAI và ngược lại.', min: 1, max: 1, strict: (_e, v, at) => !toBool(v[0]!, at) },
  { name: 'RỖNG', args: 'giá trị', desc: 'ĐÚNG khi giá trị rỗng, chữ trắng, danh sách rỗng, hoặc biến chưa có.', min: 1, max: 1, lazy: (e, a) => isEmptyVal(e.peek(a[0]!)) },
  { name: 'NẾU_RỖNG', args: 'giá trị; thay thế', desc: 'Lấy giá trị, nếu rỗng hay biến chưa có thì lấy "thay thế".', min: 2, max: 2,
    lazy: (e, a) => { const v = e.peek(a[0]!); return isEmptyVal(v) ? e.ev(a[1]!) : v! } },
  { name: 'CHỌN', args: 'số thứ tự; giá trị 1; giá trị 2; ...', desc: 'Lấy giá trị thứ n (từ 1). Chỉ tính giá trị được chọn.', min: 2, max: MANY,
    lazy: (e, a, at) => {
      const i = toInt(e.ev(a[0]!), at, 1, MANY, 'Số thứ tự của CHỌN')
      return a[i] ? e.ev(a[i]) : fail('CHỌN: số thứ tự lớn hơn số giá trị đang có.', at)
    } },
  // Số
  { name: 'LÀM_TRÒN', args: 'số; số chữ số thập phân (mặc định 0)', desc: 'Làm tròn, nửa thì ra xa 0. Số chữ số âm thì tròn hàng chục, trăm...', min: 1, max: 2,
    strict: (_e, v, at) => {
      const x = toNum(v[0]!, at)
      const n = v[1] === undefined ? 0 : toInt(v[1], at, -10, 10, 'Số chữ số thập phân')
      if (n >= 0 && Number.isInteger(x)) return x
      const k = 10 ** Math.abs(n)
      const r = Math.round(Number((n >= 0 ? Math.abs(x) * k : Math.abs(x) / k).toPrecision(15)))
      return finite(Math.sign(x) * (n >= 0 ? r / k : r * k), at)
    } },
  { name: 'TUYỆT_ĐỐI', args: 'số', desc: 'Giá trị tuyệt đối.', min: 1, max: 1, strict: (_e, v, at) => Math.abs(toNum(v[0]!, at)) },
  { name: 'NHỎ_NHẤT', args: 'số 1; số 2; ... (hoặc một danh sách)', desc: 'Số nhỏ nhất, bỏ qua ô rỗng.', min: 1, max: MANY,
    strict: (e, v, at) => { const n = numsOf(v, at, e); return n.length ? n.reduce((x, y) => (y < x ? y : x)) : fail('Không có số nào để so.', at) } },
  { name: 'LỚN_NHẤT', args: 'số 1; số 2; ... (hoặc một danh sách)', desc: 'Số lớn nhất, bỏ qua ô rỗng.', min: 1, max: MANY,
    strict: (e, v, at) => { const n = numsOf(v, at, e); return n.length ? n.reduce((x, y) => (y > x ? y : x)) : fail('Không có số nào để so.', at) } },
  { name: 'SỐ', args: 'chữ', desc: 'Đọc số kiểu Việt: "1.250.000" ra 1250000, "1,5" ra 1.5, "12%" ra 12, "2.500đ" ra 2500. Hai chữ đều dạng số vẫn so theo chữ ("9" lớn hơn "10"); muốn so theo số thì bọc SỐ().', min: 1, max: 1,
    strict: (_e, v, at) => {
      const x = v[0]!
      if (typeof x === 'number') return x
      const n = typeof x === 'string' && x.length <= 64 ? parseVnNumber(x) : null
      return n === null ? fail('Không đọc được số.', at) : n
    } },
  // Chữ
  { name: 'GHÉP', args: 'giá trị 1; giá trị 2; ...', desc: 'Nối các giá trị thành một chuỗi (rỗng là chuỗi rỗng). Tối đa 64 KB.', min: 1, max: MANY,
    strict: (e, v, at) => {
      const parts: string[] = []
      let len = 0
      for (const x of v) { const s = toText(x, at); len += s.length; checkLen(len, at); parts.push(s) }
      e.tick(strCost(len), at)
      return parts.join('')
    } },
  { name: 'CẮT', args: 'chữ; vị trí đầu (từ 1); số ký tự (tuỳ chọn)', desc: 'Lấy một đoạn chữ (đếm theo ký tự, không theo mã máy). Bỏ số ký tự thì lấy đến hết.', min: 2, max: 3,
    strict: (e, v, at) => {
      const s = toText(v[0]!, at)
      const from = toInt(v[1]!, at, 1, L.text, 'Vị trí đầu')
      e.tick(strCost(s.length), at)
      const c = cps(s)
      return (v[2] === undefined ? c.slice(from - 1) : c.slice(from - 1, from - 1 + toInt(v[2], at, 0, L.text, 'Số ký tự'))).join('')
    } },
  { name: 'TRÁI', args: 'chữ; số ký tự (mặc định 1)', desc: 'Lấy n ký tự đầu.', min: 1, max: 2,
    strict: (e, v, at) => {
      const s = toText(v[0]!, at)
      const n = v[1] === undefined ? 1 : toInt(v[1], at, 0, L.text, 'Số ký tự')
      e.tick(strCost(s.length), at)
      return cps(s).slice(0, n).join('')
    } },
  { name: 'PHẢI', args: 'chữ; số ký tự (mặc định 1)', desc: 'Lấy n ký tự cuối.', min: 1, max: 2,
    strict: (e, v, at) => {
      const s = toText(v[0]!, at)
      const n = v[1] === undefined ? 1 : toInt(v[1], at, 0, L.text, 'Số ký tự')
      e.tick(strCost(s.length), at)
      return n === 0 ? '' : cps(s).slice(-n).join('')
    } },
  { name: 'DÀI', args: 'chữ', desc: 'Số ký tự của chữ.', min: 1, max: 1,
    strict: (e, v, at) => { const s = toText(v[0]!, at); e.tick(strCost(s.length), at); return cps(s).length } },
  { name: 'HOA', args: 'chữ', desc: 'Đổi sang chữ in hoa.', min: 1, max: 1,
    strict: (e, v, at) => { const t = toText(v[0]!, at); e.tick(strCost(t.length), at); const s = t.toUpperCase(); checkLen(s.length, at); return s } },
  { name: 'THƯỜNG', args: 'chữ', desc: 'Đổi sang chữ thường.', min: 1, max: 1,
    strict: (e, v, at) => { const t = toText(v[0]!, at); e.tick(strCost(t.length), at); const s = t.toLowerCase(); checkLen(s.length, at); return s } },
  { name: 'THAY', args: 'chữ; tìm; thay bằng', desc: 'Thay mọi chỗ "tìm" (tối đa 1000 ký tự) bằng "thay bằng" (phân biệt hoa thường, không dùng biểu thức).', min: 3, max: 3,
    strict: (e, v, at) => {
      const s0 = toText(v[0]!, at)
      e.tick(strCost(s0.length), at)
      const s = s0.normalize('NFC'), find = needle(v[1]!, at), rep = toText(v[2]!, at).normalize('NFC')
      const pos = occurrences(s, find, L.text, e, at)
      checkLen(s.length + pos.length * (rep.length - find.length), at)
      let out = '', last = 0
      for (const p of pos) { out += s.slice(last, p) + rep; last = p + find.length }
      return out + s.slice(last)
    } },
  { name: 'CHỨA', args: 'chữ hoặc danh sách; giá trị', desc: 'ĐÚNG khi chữ có chứa đoạn đó (không phân biệt hoa thường, đoạn tìm tối đa 1000 ký tự), hoặc danh sách có phần tử đó.', min: 2, max: 2,
    strict: (e, v, at) => {
      const h = v[0]!
      if (isList(h)) return listHas(h, v[1]!, typeof v[1] === 'string' ? fold(v[1]) : undefined, e, at)
      const t = toText(h, at)
      return containsText(t, needle(v[1]!, at), e, at)
    } },
  { name: 'TÁCH', args: 'chữ; dấu ngăn', desc: 'Tách chữ thành danh sách theo dấu ngăn (tối đa 1000 ký tự, tối đa 1000 phần tử).', min: 2, max: 2,
    strict: (e, v, at) => {
      const s0 = toText(v[0]!, at)
      e.tick(strCost(s0.length), at)
      const s = s0.normalize('NFC'), sep = needle(v[1]!, at)
      const pos = occurrences(s, sep, L.list, e, at)
      if (pos.length >= L.list) return fail('Danh sách quá 1000 phần tử.', at)
      const out: Val[] = []
      let last = 0
      for (const p of pos) { out.push(s.slice(last, p)); last = p + sep.length }
      out.push(s.slice(last))
      return out
    } },
  { name: 'CHỮ', args: 'giá trị', desc: 'Đổi số, đúng/sai thành chữ.', min: 1, max: 1, strict: (_e, v, at) => toText(v[0]!, at) },
  // Ngày
  { name: 'HÔM_NAY', args: '', desc: 'Ngày hôm nay theo múi giờ của Aris, dạng 2026-12-03.', min: 0, max: 0,
    strict: (e, _v, at) => {
      const t = e.scope.now.getTime()
      if (!Number.isFinite(t)) return fail('Không có giờ của bước.', at)
      const p = zoneParts(t, e.scope.timezone)
      return dayText(p.y, p.m, p.d, at)
    } },
  { name: 'BÂY_GIỜ', args: '', desc: 'Giờ của bước, dạng chuẩn 2026-12-03T10:30:00.000Z.', min: 0, max: 0,
    strict: (e, _v, at) => (Number.isFinite(e.scope.now.getTime()) ? e.scope.now.toISOString() : fail('Không có giờ của bước.', at)) },
  { name: 'NGÀY', args: 'năm; tháng; ngày — hoặc một chữ ngày', desc: 'Dựng ngày từ ba số, hoặc đọc "03/12/2026" thành 2026-12-03.', min: 1, max: 3,
    strict: (e, v, at) => {
      if (v.length === 1) { const p = dateParts(v[0]!, at, e.scope.timezone); return dayText(p.y, p.m, p.d, at) }
      if (v.length !== 3) return fail('NGÀY cần 1 hoặc 3 tham số.', at)
      const y = toInt(v[0]!, at, 1000, 9999, 'Năm'), m = toInt(v[1]!, at, 1, 12, 'Tháng'), d = toInt(v[2]!, at, 1, 31, 'Ngày')
      return validDay(y, m, d) ? dayText(y, m, d, at) : fail('NGÀY: ngày này không có trong lịch.', at)
    } },
  { name: 'NGÀY_THÊM', args: 'ngày; số ngày', desc: 'Cộng (hoặc trừ, nếu âm) số ngày vào một ngày.', min: 2, max: 2,
    strict: (e, v, at) => {
      const p = dateParts(v[0]!, at, e.scope.timezone)
      const t = new Date(utcDay(p) + toInt(v[1]!, at, -3_650_000, 3_650_000, 'Số ngày') * MS_DAY)
      return dayText(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), at)
    } },
  { name: 'THÁNG_THÊM', args: 'ngày; số tháng', desc: 'Cộng số tháng. Ngày không có trong tháng mới thì lùi về ngày cuối tháng (31/01 thêm 1 tháng ra 28/02).', min: 2, max: 2,
    strict: (e, v, at) => {
      const p = dateParts(v[0]!, at, e.scope.timezone)
      const total = p.y * 12 + (p.m - 1) + toInt(v[1]!, at, -120_000, 120_000, 'Số tháng')
      const y = Math.floor(total / 12), m = (total % 12) + 1
      if (y < 1000 || y > 9999) return fail('Ngày ra ngoài khoảng năm 1000 đến 9999.', at)
      return dayText(y, m, Math.min(p.d, new Date(Date.UTC(y, m, 0)).getUTCDate()), at)
    } },
  { name: 'SỐ_NGÀY', args: 'ngày đầu; ngày sau', desc: 'Số ngày lịch từ ngày đầu đến ngày sau (ngày sau trừ ngày đầu; âm nếu ngược).', min: 2, max: 2,
    strict: (e, v, at) => Math.round((utcDay(dateParts(v[1]!, at, e.scope.timezone)) - utcDay(dateParts(v[0]!, at, e.scope.timezone))) / MS_DAY) },
  { name: 'ĐỊNH_DẠNG_NGÀY', args: 'ngày; kiểu (mặc định dd/mm/yyyy)', desc: 'Viết ngày theo kiểu, không phân biệt hoa thường: yyyy năm, yy năm 2 số, mm tháng, dd ngày, HH giờ, ss giây, mm ngay sau giờ là phút (HH:mm:ss). Chữ thường đặt trong nháy đơn: \'ngày\' dd.', min: 1, max: 2,
    strict: (e, v, at) => {
      const p = dateParts(v[0]!, at, e.scope.timezone)
      const fmt = v[1] === undefined ? 'dd/mm/yyyy' : toText(v[1], at)
      if (fmt.length > 100) return fail('Kiểu ngày dài quá 100 ký tự.', at)
      const bad = () => fail("Kiểu ngày không hợp lệ: dùng yyyy, yy, mm, dd, HH, ss (mm ngay sau giờ là phút). Chữ thường đặt trong nháy đơn, ví dụ 'ngày' dd 'tháng' mm.", at)
      let out = ''
      let last = ''
      for (let i = 0; i < fmt.length;) {
        const c = fmt[i]!
        if (c === "'") {
          const j = fmt.indexOf("'", i + 1)
          if (j < 0) return bad()
          out += j === i + 1 ? "'" : fmt.slice(i + 1, j)
          i = j + 1
        } else if ('dmyhsDMYHS'.includes(c)) {
          // đọc cả cụm cùng chữ: chỉ yyyy yy mm dd hh ss hợp lệ
          let j = i
          while (j < fmt.length && fmt[j]!.toLowerCase() === c.toLowerCase()) j++
          const tok = c.toLowerCase().repeat(j - i)
          if (!['yyyy', 'yy', 'mm', 'dd', 'hh', 'ss'].includes(tok)) return bad()
          out += tok === 'yyyy' ? String(p.y).padStart(4, '0') : tok === 'yy' ? pad(p.y % 100) : tok === 'dd' ? pad(p.d) : tok === 'hh' ? pad(p.hh) : tok === 'ss' ? pad(p.ss ?? 0) : last === 'hh' ? pad(p.mm) : pad(p.m)
          last = tok
          i = j
        } else { out += c; i++ }
      }
      return out
    } },
  { name: 'TIỀN', args: 'số', desc: 'Viết số tiền kiểu Việt: 1250000 thành "1.250.000 đ" (làm tròn đến đồng).', min: 1, max: 1,
    strict: (_e, v, at) => {
      const x = toNum(v[0]!, at)
      const r = Math.round(Math.abs(x))
      if (r >= 1e15) return fail('Số tiền quá lớn.', at)
      const digits = String(r)
      let g = ''
      for (let i = 0; i < digits.length; i++) g += (i && (digits.length - i) % 3 === 0 ? '.' : '') + digits[i]
      return `${x < 0 && r > 0 ? '-' : ''}${g} đ`
    } },
  // Danh sách
  { name: 'ĐẾM', args: 'danh sách', desc: 'Số phần tử của danh sách (rỗng là 0).', min: 1, max: 1,
    strict: (_e, v, at) => (v[0] === null ? 0 : needList(v[0]!, at).length) },
  { name: 'TỔNG', args: 'số 1; số 2; ... (hoặc một danh sách)', desc: 'Cộng các số, bỏ qua ô rỗng. Phần tử chữ không phải số là lỗi.', min: 1, max: MANY,
    strict: (e, v, at) => finite(numsOf(v, at, e).reduce((x, y) => x + y, 0), at) },
  { name: 'TRUNG_BÌNH', args: 'số 1; số 2; ... (hoặc một danh sách)', desc: 'Trung bình cộng, bỏ qua ô rỗng.', min: 1, max: MANY,
    strict: (e, v, at) => { const n = numsOf(v, at, e); return n.length ? finite(n.reduce((x, y) => x + y, 0) / n.length, at) : fail('Không có số nào để lấy trung bình (chia cho 0).', at) } },
  { name: 'LẤY', args: 'danh sách; "cột" — hoặc danh sách; số thứ tự — hoặc đối tượng; "khoá"', desc: 'Lấy cột của các dòng (ra danh sách), hoặc phần tử thứ n (từ 1) của danh sách, hoặc một khoá của đối tượng. Không có thì rỗng.', min: 2, max: 2,
    strict: (e, v, at) => {
      const [x, k] = [v[0]!, v[1]!]
      if (typeof k === 'number') {
        const i = toInt(k, at, 1, L.list, 'Số thứ tự')
        return needList(x, at)[i - 1] ?? null
      }
      if (typeof k !== 'string') return fail('LẤY cần tên cột (chữ) hoặc số thứ tự.', at)
      if (isObj(x)) return cell(x, k)
      const list = needList(x, at)
      e.tick(list.length, at)
      return list.map((r) => cell(r, k))
    } },
  { name: 'LỌC', args: 'danh sách dòng; "cột"; phép so (= <> < <= > >= chứa); giá trị', desc: 'Giữ các dòng thoả điều kiện. Dòng {id, values} đọc cột trong values. Ô rỗng hoặc khác kiểu thì dòng bị bỏ khi so < > <= >=. "chứa": ô chữ có đoạn đó, hoặc ô danh sách có phần tử đó.', min: 4, max: 4,
    strict: (e, v, at) => {
      const list = needList(v[0]!, at)
      const col = v[1]!, op = v[2]!, val = v[3]!
      if (typeof col !== 'string') return fail('LỌC cần tên cột là chữ.', at)
      const o = typeof op === 'string' ? op.trim() : ''
      const contains = foldFn(o) === 'CHUA'
      if (!contains && !['=', '<>', '<', '<=', '>', '>='].includes(o)) return fail('LỌC: phép so phải là một trong = <> < <= > >= chứa.', at)
      const tz = e.scope.timezone
      const key = contains ? fold(needle(val, at)) : null
      const fv = typeof val === 'string' ? fold(val) : undefined // fold một lần, không fold lại mỗi dòng
      const vl = typeof val === 'string' ? val.length : 0
      e.tick(list.length, at) // 1 phép mỗi dòng
      return list.filter((row) => {
        const c = cell(row, col)
        if (isList(c)) return contains && listHas(c, val, fv, e, at)
        if (isObj(c)) return false
        if (typeof c === 'string') e.tick(cmpCost(c.length, vl), at)
        if (contains) return !emp(c) && fold(toText(c, at)).includes(key!)
        if (o === '=' || o === '<>') return compare(o, c, val, at, tz, fv)
        const ord = order(c, val, tz, fv) // một lần mỗi dòng
        return ord !== undefined && applyOrd(o, ord)
      })
    } },
  { name: 'NỐI', args: 'danh sách; dấu nối (mặc định ", ")', desc: 'Ghép các phần tử của danh sách thành một chuỗi. Tối đa 64 KB.', min: 1, max: 2,
    strict: (e, v, at) => {
      const list = needList(v[0]!, at)
      const sep = v[1] === undefined ? ', ' : toText(v[1], at)
      e.tick(list.length, at)
      const parts: string[] = []
      let len = 0
      for (const x of list) { const s = toText(x, at); len += s.length + (parts.length ? sep.length : 0); checkLen(len, at); parts.push(s) }
      return parts.join(sep)
    } },
]

/** Danh sách hàm cho gợi ý ở web và workflow_guide. `max` = 99 nghĩa là không giới hạn. */
export const FUNCTIONS: Array<{ name: string; args: string; desc: string; min: number; max: number }> =
  DEFS.map(({ name, args, desc, min, max }) => ({ name, args, desc, min, max }))

const BY_FOLD = new Map<string, Def>(DEFS.map((d) => [foldFn(d.name), d]))

/** `fn` là tên đã qua foldFn (như Node.call.fn). */
export function callFn(fn: string, args: Node[], env: Env, at: number): Val {
  const d = BY_FOLD.get(fn)
  if (!d) return fail('Hàm lạ.', at)
  if (args.length < d.min || args.length > d.max) {
    const need = d.max >= MANY ? `từ ${d.min} tham số trở lên` : d.min === d.max ? `${d.min} tham số` : `${d.min} đến ${d.max} tham số`
    return fail(`Hàm ${d.name} cần ${need}, đang có ${args.length}.`, at)
  }
  if (d.lazy) return d.lazy(env, args, at)
  const vals = args.map((n) => env.ev(n))
  try {
    return d.strict!(env, vals, at)
  } catch (e) {
    if (e instanceof FormulaError) throw new FormulaError(`${d.name}: ${e.message}`, e.at)
    throw e
  }
}
