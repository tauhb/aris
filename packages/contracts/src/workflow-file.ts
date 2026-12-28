// NC24: tệp workflow `.aris-workflow.json` (spec mục 9). Xuất bỏ mã bot, bảng, cột, kênh, kết nối, người; nhập tạo lại mã bước và chỉ nhận chỗ trống có nhãn.
// Tệp lá của contracts: không import @aris/db, chạy được cả trên trình duyệt.
import { z } from 'zod'
import { parseFormula, type Node } from './formula/parse.ts'
import { foldFn } from './formula/names.ts'
import { replaceVars, varsIn } from './varrefs.ts'
import { upgradeLegacyGraph } from './workflow-legacy.ts'
import { GraphZ, ITEM_ALIAS, STEP_CONFIG, StepIdZ, foldName, WORKFLOW_LIMITS, mapTemplates, newStepId, type Graph, type Step, type StepKind } from './workflows.ts'

/** 60 bước x tối đa 50 ô mỗi bước còn dư. */
export const NEED_CAP = 5000
export const WORKFLOW_FILE_FORMAT = 'aris-workflow'
export const WORKFLOW_FILE_VERSION = 1
export const WORKFLOW_FILE_MAX_BYTES = 1024 * 1024
/** Trần chuỗi ở RPC: rộng hơn 1 MB để tệp quá cỡ nhận câu tiếng Việt của fromFile. */
export const WORKFLOW_FILE_TRANSPORT_MAX = 4 * 1024 * 1024

export const NEED_KINDS = ['bot', 'table', 'column', 'channel', 'connector', 'person', 'workflow', 'note'] as const
export type NeedKind = (typeof NEED_KINDS)[number]
/** Chỗ trống của tệp: bước nào, ô nào của `config` (JSON pointer), loại gì, tên cũ để người nhập đoán (`hint`: lời dặn, không dùng để so tên). `note`: chỉ ghi chú, không chọn được. */
export const WorkflowNeedZ = z.object({ stepId: StepIdZ, path: z.string().max(300), kind: z.enum(NEED_KINDS), name: z.string().max(200), hint: z.string().max(200).optional(), /** Tên bước chứa chỗ trống (để hộp nhập nói rõ bước nào). Do máy chủ ghi từ đồ, không tin giá trị trong tệp. */ stepName: z.string().max(200).optional() })
export type WorkflowNeed = z.infer<typeof WorkflowNeedZ>
export const WorkflowFileZ = z.object({
  format: z.literal(WORKFLOW_FILE_FORMAT), version: z.literal(WORKFLOW_FILE_VERSION),
  name: z.string().trim().min(1).max(WORKFLOW_LIMITS.name), description: z.string().max(WORKFLOW_LIMITS.description).default(''),
  graph: GraphZ, needs: z.array(WorkflowNeedZ).max(NEED_CAP),
})
export type WorkflowFile = z.output<typeof WorkflowFileZ>

/** Tên theo mã để xuất; thiếu thì chỗ trống không có nhãn. `option`: mã lựa chọn của cột chọn → nhãn. */
export type PickKind = Exclude<NeedKind, 'column' | 'note'>
export type FileNames = Partial<Record<NeedKind | 'option' | 'columnType', Record<string, string>>>

export class WorkflowFileError extends Error {}

// ---------- đường dẫn trong config ----------

type Seg = string | number
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const has = (m: Record<string, string> | undefined, k: string): m is Record<string, string> => !!m && Object.hasOwn(m, k)
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const esc = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1')
const ptr = (at: Seg[]) => `/${at.map((s) => esc(String(s))).join('/')}`
function parsePtr(p: string): Seg[] | null {
  if (!p.startsWith('/')) return null
  const segs = p.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
  return segs.some((s) => FORBIDDEN_KEYS.has(s)) ? null : segs
}
function getAt(o: unknown, at: Seg[]): unknown {
  let cur = o
  for (const s of at) cur = Array.isArray(cur) ? cur[Number(s)] : isObj(cur) ? cur[String(s)] : undefined
  return cur
}
function setAt(o: unknown, at: Seg[], v: unknown): void {
  const parent = getAt(o, at.slice(0, -1))
  const k = at[at.length - 1]!
  if (Array.isArray(parent)) parent[Number(k)] = v
  else if (isObj(parent)) parent[String(k)] = v
}
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

// ---------- vị trí của mã trong config từng loại bước ----------

interface IdPos { kind: NeedKind; at: Seg[]; blank: '' | null; /** Có hiện ở danh sách chỗ trống không (mã phòng, luồng, dòng chỉ bị bỏ). */ need: boolean; /** Tên gọi khi chỉ bị bỏ (để báo). */ what?: string }

function idPositions(step: Pick<Step, 'kind' | 'config'>): IdPos[] {
  const c = step.config
  if (!isObj(c)) return []
  const out: IdPos[] = []
  const one = (kind: NeedKind, key: string) => { if (typeof c[key] === 'string') out.push({ kind, at: [key], blank: '', need: true }) }
  const quiet = (key: string, blank: '' | null, what: string) => { if (typeof c[key] === 'string') out.push({ kind: 'channel', at: [key], blank, need: false, what }) }
  const list = (kind: NeedKind, key: string) => arr(c[key]).forEach((v, i) => { if (typeof v === 'string') out.push({ kind, at: [key, i], blank: '', need: true }) })
  switch (step.kind) {
    case 'trigger.table_row': one('table', 'tableId'); break
    case 'trigger.channel': one('channel', 'channelId'); quiet('roomId', null, 'phòng'); break
    case 'bot.task': one('bot', 'botId'); break
    case 'wait.approval': list('person', 'approvers'); break
    case 'table.read': one('table', 'tableId'); break
    case 'table.write':
      one('table', 'tableId')
      if (typeof c.rowId === 'string' && !c.rowId.includes('{{')) quiet('rowId', '', 'dòng')
      break
    case 'connector.call': one('connector', 'connectorId'); break
    case 'flow.call': case 'flow.each': one('workflow', 'workflowId'); break
    case 'send.message':
      if (c.to === 'member') list('person', 'userIds')
      if (c.to === 'channel') { one('channel', 'channelId'); if (typeof c.threadId === 'string' && !c.threadId.includes('{{')) quiet('threadId', '', 'luồng') }
      break
    default: break
  }
  return out
}

/** Vị trí chứa mã cột (hoặc tên cột) ở config, không tính khoá của `values`. */
function colPositions(step: Pick<Step, 'kind' | 'config'>): Seg[][] {
  const c = step.config
  if (!isObj(c)) return []
  const out: Seg[][] = []
  const filters = () => arr(c.filters).forEach((f, i) => { if (isObj(f) && typeof f.column === 'string') out.push(['filters', i, 'column']) })
  if (step.kind === 'trigger.table_row') { filters(); arr(c.watch).forEach((x, i) => { if (typeof x === 'string') out.push(['watch', i]) }) }
  if (step.kind === 'table.read') {
    filters()
    arr(c.sort).forEach((s, i) => { if (isObj(s) && typeof s.column === 'string') out.push(['sort', i, 'column']) })
    arr(c.columns).forEach((x, i) => { if (typeof x === 'string') out.push(['columns', i]) })
  }
  if (step.kind === 'table.write' && isObj(c.match) && typeof c.match.columnId === 'string') out.push(['match', 'columnId'])
  return out
}

/** Mã người, bot, bảng, kênh, kết nối trong đồ (cho API tra tên). */
export function refIds(graph: Graph): Record<PickKind, string[]> {
  const out: Record<PickKind, Set<string>> = { bot: new Set(), table: new Set(), channel: new Set(), connector: new Set(), person: new Set(), workflow: new Set() }
  for (const s of graph.steps) for (const p of idPositions(s)) {
    const v = getAt(s.config, p.at)
    if (p.need && p.kind !== 'column' && p.kind !== 'note' && typeof v === 'string' && v) out[p.kind].add(v)
  }
  return { bot: [...out.bot], table: [...out.table], channel: [...out.channel], connector: [...out.connector], person: [...out.person], workflow: [...out.workflow] }
}

const PERSON_VALUE = /^\/filters\/\d+\/value(\/\d+)?$/
const WRITE_VALUE = /^\/values\/.+$/
const TABLE_KINDS: ReadonlySet<string> = new Set(['table.read', 'table.write', 'trigger.table_row'])

/**
 * Loại của chỗ trống ở `path` của bước (null: không phải chỗ trống nhận mã). Giá trị cột Người (bộ lọc, ghi bảng) chỉ nhận khi `declared` là person
 * và ô đang trống: loại cột không có trong đồ nên phải lấy từ `needs`.
 */
export function needKindAt(step: Pick<Step, 'kind' | 'config'>, path: string, declared?: NeedKind): PickKind | null {
  const p = idPositions(step).find((x) => x.need && ptr(x.at) === path)
  if (p) return p.kind !== 'column' && p.kind !== 'note' ? p.kind : null
  const at = parsePtr(path)
  if (declared === 'person' && at && (step.kind === 'table.read' || step.kind === 'trigger.table_row') && PERSON_VALUE.test(path) && getAt(step.config, at) === '') return 'person'
  return null
}

// ---------- biến và công thức ----------

/** Đoạn của biến dùng được trong đường dẫn: bỏ `.` `{` `}`, gộp khoảng trắng. */
const segName = (n: string) => n.replace(/[.{}]/g, ' ').replace(/\s+/g, ' ').trim() || 'cột'
export const foldKey = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()

/** Đoạn ngay sau `values` (hoặc `key`, vd. `cols`) của mọi biến trong chuỗi. */
function mapValueSegs(t: string, f: (seg: string, head: string) => string | undefined, key = 'values'): string {
  return replaceVars(t, (all, head, rest) => {
    if (!rest) return all
    const segs = rest.slice(1).split('.').map((x) => x.trim())
    const i = segs.indexOf(key)
    if (i < 0 || i + 1 >= segs.length) return all
    const r = f(segs[i + 1]!, head.trim())
    if (r === undefined) return all
    segs[i + 1] = r
    return `{{${head.trim()}.${segs.join('.')}}}`
  })
}

/** Đầu biến của phần tử: `item` (dạng lưu) luôn là biến phần tử; tên `Phần tử` chỉ khi không có bước thật tên đó (dạng tên). */
const isItemHead = (h: string, realStep: unknown) => h === 'item' || (foldName(h) === foldName(ITEM_ALIAS) && !realStep)
/**
 * Bước nguồn của `{{item.…}}` (flow.each) và của cột thẻ duyệt lô: bước mà ô `list` trỏ tới bằng đúng một biến `{{X.rows}}`.
 * Chỉ Tìm dòng (table.read) có hình dòng {id, values: {<mã cột>: …}}; nguồn khác thì người gọi bỏ qua.
 */
export function listSource(list: unknown, headStep: (h: string) => Step | undefined, seen: Set<string> = new Set()): Step | undefined {
  if (typeof list !== 'string') return undefined
  const v = varsIn(list)
  if (!(v.length === 1 && list.trim() === v[0]!.raw && v[0]!.path.length === 1)) return undefined
  const st = headStep(v[0]!.stepId)
  if (!st) return undefined
  if (v[0]!.path[0] === 'rows') return st
  // `items` của thẻ duyệt lô là các dòng còn lại của chính danh sách thẻ đó: đi tiếp theo `list` của thẻ (chặn vòng).
  if (v[0]!.path[0] === 'items' && st.kind === 'wait.approval' && !seen.has(st.id)) return listSource(isObj(st.config) ? st.config.list : undefined, headStep, new Set([...seen, st.id]))
  return undefined
}
/** Đổi đoạn cột trong `columns[].path` = `values.<cột>` của thẻ duyệt lô; đoạn không đổi được (undefined) thì giữ. */
function mapColumnPaths(cfg: unknown, f: (seg: string) => string | undefined): unknown {
  if (!isObj(cfg) || !Array.isArray(cfg.columns)) return cfg
  return { ...cfg, columns: cfg.columns.map((col) => {
    if (!isObj(col) || typeof col.path !== 'string') return col
    const segs = col.path.split('.')
    if (segs[0] !== 'values' || segs.length < 2) return col
    const r = f(segs[1]!)
    return r === undefined ? col : { ...col, path: ['values', r, ...segs.slice(2)].join('.') }
  }) }
}

/** Vị trí [từ, đến) của các chuỗi trong nháy kép của công thức (bỏ qua nội dung `{{…}}`). */
function literalSpans(src: string): Array<[number, number, string]> {
  const out: Array<[number, number, string]> = []
  let i = 0
  while (i < src.length) {
    if (src[i] === '{' && src[i + 1] === '{') { const e = src.indexOf('}}', i); i = e < 0 ? src.length : e + 2; continue }
    if (src[i] !== '"') { i++; continue }
    const from = i
    let s = ''
    i++
    for (;;) {
      if (i >= src.length) break
      if (src[i] === '"') { if (src[i + 1] === '"') { s += '"'; i += 2; continue } i++; break }
      s += src[i++]
    }
    out.push([from, i, s])
  }
  return out
}
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`

function mapLiterals(src: string, f: (s: string) => string | undefined): string {
  let out = src
  for (const [from, to, s] of literalSpans(src).reverse()) { const r = f(s); if (r !== undefined) out = out.slice(0, from) + quote(r) + out.slice(to) }
  return out
}

// ---------- xuất ----------

const COL_RE = /^c_[a-z0-9_]{1,40}$/
const NEUTRAL_COL = 'Cột không còn'
const FORMULA_MAX = 2000

/* eslint-disable @typescript-eslint/no-explicit-any */
const unwrapZ = (sc: any): any => { let x = sc; while (x?.def && ['optional', 'default', 'nullable'].includes(x.def.type) && x.def.innerType) x = x.def.innerType; return x }
/** Bỏ khoá không thuộc schema (cả trong filters[], fields[]...). Nhánh `to`/`mode` lạ: chỉ giữ khoá phân nhánh. */
function pruneBy(v: unknown, schema: unknown): void {
  const sc = unwrapZ(schema)
  if (!sc?.def) return
  if (sc.def.type === 'object' && isObj(v)) {
    const shape = sc.shape as Record<string, unknown>
    for (const k of Object.keys(v)) { if (Object.hasOwn(shape, k)) pruneBy(v[k], shape[k]); else delete v[k] }
  } else if (sc.def.type === 'array' && Array.isArray(v)) v.forEach((x) => pruneBy(x, sc.def.element))
  else if (sc.def.type === 'union' && sc.def.discriminator && isObj(v)) {
    const d: string = sc.def.discriminator
    const o = (sc.def.options as any[]).find((x) => x.shape?.[d]?.safeParse(v[d]).success)
    if (o) pruneBy(v, o); else for (const k of Object.keys(v)) if (k !== d) delete v[k]
  }
}
function pruneConfig(step: Step): void {
  const sc = (STEP_CONFIG as Record<string, unknown>)[step.kind]
  if (isObj(step.config) && sc) pruneBy(step.config, sc)
}

const isLiteral = (v: string) => v !== '' && !v.includes('{{')

/** Email cố định ở thư gửi và thư chờ: bỏ trống, giữ biến. Trả true nếu đã bỏ. */
function blankEmail(step: Step): boolean {
  const c = step.config
  if (!isObj(c)) return false
  const key = step.kind === 'wait.email' ? 'to' : step.kind === 'send.message' && c.to === 'email' ? 'address' : null
  if (!key || typeof c[key] !== 'string' || !isLiteral(c[key])) return false
  c[key] = ''
  return true
}

/**
 * Chuỗi công thức đổi bằng AST: đối số 2 của LẤY/LỌC (cột) và đối số 4 của LỌC (lựa chọn) đổi theo `col`/`opt`; chuỗi khác chỉ đổi khi trùng mã cột hoặc lựa chọn đã biết (`strict`).
 * Công thức sai cú pháp thì đổi mọi chuỗi trong nháy.
 */
function mapFormulaLiterals(src: string, col: (s: string) => string | undefined, opt: (s: string) => string | undefined, strict: (s: string) => string | undefined): string {
  let ast: Node
  try { ast = parseFormula(src) } catch { return mapLiterals(src, (s) => col(s) ?? opt(s)) }
  const hits = new Map<number, string | undefined>()
  const walk = (n: Node, special?: 'col' | 'opt'): void => {
    if (n.t === 'str') { hits.set(n.at, special === 'col' ? col(n.v) : special === 'opt' ? opt(n.v) : strict(n.v)); return }
    if (n.t === 'un') walk(n.a)
    else if (n.t === 'bin') { walk(n.a); walk(n.b) }
    else if (n.t === 'call') {
      const f = foldFn(n.fn)
      n.args.forEach((a, i) => walk(a, (f === 'LAY' || f === 'LOC') && i === 1 ? 'col' : f === 'LOC' && i === 3 ? 'opt' : undefined))
    }
  }
  walk(ast)
  let out = src
  for (const [at, r] of [...hits].sort((x, y) => y[0] - x[0])) {
    const span = literalSpans(out).find((x) => x[0] === at)
    if (span && r !== undefined) out = out.slice(0, span[0]) + quote(r) + out.slice(span[1])
  }
  return out
}

export function toFile(graph: Graph, names: FileNames, head: { name: string; description: string }, warnings: string[] = []): WorkflowFile {
  const plain: WorkflowNeed[] = []
  const cols: WorkflowNeed[] = []
  const nameOf = (kind: NeedKind | 'option', id: string): string | undefined => (has(names[kind], id) ? names[kind]![id] : undefined)
  const colName = (id: string): string | undefined => nameOf('column', id) ?? (COL_RE.test(id) ? NEUTRAL_COL : undefined)
  const typeOf = (id: string): string | undefined => (has(names.columnType, id) ? names.columnType![id] : undefined)

  // Mọi mã đã biết: lần quét cuối bỏ chúng ở lá chuỗi và khoá của config.
  const known = new Map<string, { column: boolean; name: string }>()
  for (const k of ['bot', 'table', 'channel', 'connector', 'person', 'workflow'] as const) for (const id of Object.keys(names[k] ?? {})) known.set(id, { column: false, name: '' })
  for (const [id, n] of Object.entries(names.column ?? {})) known.set(id, { column: true, name: n })
  for (const [id, n] of Object.entries(names.option ?? {})) known.set(id, { column: true, name: n })
  for (const list of Object.values(refIds(graph))) for (const id of list) if (!known.has(id)) known.set(id, { column: false, name: '' })
  const sweep = (v: unknown): unknown => {
    if (typeof v === 'string') { const k = known.get(v); return k ? k.name : v }
    if (Array.isArray(v)) return v.map(sweep)
    if (!isObj(v)) return v
    const out: Obj = {}
    for (const [key, x] of Object.entries(v)) {
      const k = known.get(key)
      if (k && !k.column) continue
      let nk = k ? k.name : key
      while (k && Object.hasOwn(out, nk)) nk += ' (2)'
      out[nk] = sweep(x)
    }
    return out
  }

  const headStep = (h: string) => graph.steps.find((x) => x.id === h) ?? graph.steps.find((x) => foldName(x.name) === foldName(h))
  const steps = clone(graph).steps.map((step): Step => {
    pruneConfig(step)
    const c: Obj | null = isObj(step.config) ? step.config : null
    if (!c) return step
    const warn = (m: string) => { const t = `Bước "${step.name}": ${m}`; if (!warnings.includes(t)) warnings.push(t) }
    const add = (kind: NeedKind, at: Seg[], name: string) => (kind === 'column' ? cols : plain).push({ stepId: step.id, path: ptr(at), kind, name, stepName: step.name })
    for (const p of idPositions(step)) {
      const v = getAt(c, p.at)
      if (typeof v !== 'string' || !v) continue
      if (p.need) add(p.kind, p.at, nameOf(p.kind, v) ?? '')
      else {
        warn(p.at[0] === 'roomId'
          ? 'đang giới hạn một phòng của kênh; tệp bỏ phòng đó, chọn lại phòng nếu cần (để trống là nhận tin mọi phòng)'
          : `đã bỏ mã ${p.what} cố định, hãy chọn lại`)
        if (p.at[0] === 'roomId') add('note', p.at, 'Đã bỏ phòng riêng trong kênh: chọn lại phòng nếu cần')
      }
      setAt(c, p.at, p.blank)
    }
    if (step.kind === 'connector.call' && isObj(c.via)) {
      if (c.via.kind === 'shared') warn('kết nối dùng chung đã đổi thành kết nối của người nhập, chọn lại nếu cần')
      c.via = { kind: 'mine' }
    }
    if (blankEmail(step)) warn('đã bỏ địa chỉ email cố định, hãy điền lại')

    const option = (v: unknown): unknown => (typeof v === 'string' ? nameOf('option', v) ?? v : Array.isArray(v) ? v.map(option) : v)
    /** Giá trị của cột Người: bỏ mã người cố định (giữ `me` và biến), mỗi chỗ thành một chỗ trống. */
    const person = (v: unknown, at: Seg[]): unknown => {
      if (Array.isArray(v)) return v.map((x, i) => person(x, [...at, i]))
      if (typeof v !== 'string' || !isLiteral(v) || v === 'me') return v
      add('person', at, nameOf('person', v) ?? '')
      return ''
    }
    const blankLiteral = (v: unknown): unknown => (Array.isArray(v) ? v.map(blankLiteral) : typeof v === 'string' && isLiteral(v) && v !== 'me' ? '' : v)
    if (step.kind === 'table.read' || step.kind === 'trigger.table_row') {
      arr(c.filters).forEach((f, i) => {
        if (!isObj(f) || !('value' in f)) return
        const col = typeof f.column === 'string' ? f.column : ''
        // Cột không còn trong bảng: không biết kiểu nên không giữ giá trị cố định (có thể là mã người).
        f.value = typeOf(col) === 'person' ? person(f.value, ['filters', i, 'value']) : COL_RE.test(col) && !has(names.column, col) ? blankLiteral(f.value) : option(f.value)
      })
    }
    for (const at of colPositions(step)) {
      const v = getAt(c, at)
      const n = typeof v === 'string' ? colName(v) : undefined
      if (n !== undefined) { setAt(c, at, n); add('column', at, n) }
    }
    if (step.kind === 'table.write' && isObj(c.values)) {
      const out: Obj = {}
      for (const [k, v] of Object.entries(c.values)) {
        let key = colName(k) ?? k
        if (key !== k) { while (Object.hasOwn(out, key)) key += ' (2)'; add('column', ['values', key], key) }
        if (typeOf(k) === 'person' && typeof v === 'string' && isLiteral(v) && v !== 'me') {
          // '' ở ô Người là xoá người, nên không để chỗ trống: bỏ khoá và ghi chú.
          const who = nameOf('person', v)
          add('note', ['values', key], `Cột Người "${key}": đã bỏ giá trị cũ${who ? ` (${who})` : ''}, thêm lại nếu cần`)
          warn(`ô Người "${key}" của Ghi bảng đã bỏ giá trị cố định, thêm lại nếu cần`)
          continue
        }
        out[key] = option(v)
      }
      c.values = out
    }
    const itemSrc = step.kind === 'flow.each' ? listSource(c.list, headStep) : undefined
    const text = (t: string) => mapValueSegs(mapValueSegs(t, (seg, h) => {
      const k = (h === 'item' ? itemSrc : headStep(h))?.kind
      if (k !== 'table.read' && k !== 'trigger.table_row') return undefined
      const n = colName(seg)
      return n === undefined ? undefined : segName(n)
    }), (seg, h) => {
      // `cols.<mã cột>` chỉ có ở kích hoạt dòng bảng.
      if (headStep(h)?.kind !== 'trigger.table_row') return undefined
      const n = colName(seg)
      return n === undefined ? undefined : segName(n)
    }, 'cols')
    const formula = (t: string) => text(mapFormulaLiterals(t, colName, (s) => nameOf('option', s), (s) => nameOf('column', s) ?? nameOf('option', s)))
    let mapped: Step
    try { mapped = mapTemplates({ ...step, config: c }, step.kind === 'data.transform' ? formula : text) } catch { throw new WorkflowFileError(`Bước "${step.name}" có cấu hình không đọc được`) }
    if (step.kind === 'wait.approval' && listSource(c.list, headStep)?.kind === 'table.read') {
      mapped = { ...mapped, config: mapColumnPaths(mapped.config, (seg) => { const n = colName(seg); return n === undefined ? undefined : segName(n) }) }
    }
    if (step.kind === 'data.transform' && isObj(mapped.config)) {
      for (const f of arr(mapped.config.fields)) if (isObj(f) && typeof f.formula === 'string' && f.formula.length > FORMULA_MAX) warn(`công thức của trường "${String(f.name)}" dài hơn ${FORMULA_MAX} ký tự sau khi đổi mã cột thành tên, hãy rút gọn`)
    }
    return { ...mapped, config: sweep(mapped.config) }
  })
  if (plain.length > NEED_CAP) warnings.push('Có quá nhiều chỗ trống, danh sách chỗ trống bị cắt bớt')
  else if (plain.length + cols.length > NEED_CAP) warnings.push('Có quá nhiều cột, danh sách cột cần có bị cắt bớt (chỗ trống khác vẫn đủ)')
  const needs = [...plain.slice(0, NEED_CAP), ...cols].slice(0, NEED_CAP)
  return { format: WORKFLOW_FILE_FORMAT, version: WORKFLOW_FILE_VERSION, name: head.name, description: head.description, graph: { steps, edges: clone(graph.edges) }, needs }
}

// ---------- nhập ----------

const GENERIC: Record<string, string> = {
  invalid_type: 'sai kiểu dữ liệu', invalid_value: 'giá trị không hợp lệ', too_small: 'quá ngắn hoặc thiếu', too_big: 'quá dài hoặc quá nhiều',
  invalid_format: 'sai định dạng', invalid_union: 'không khớp mẫu nào', custom: 'không hợp lệ', unrecognized_keys: 'có khoá lạ',
}
const where = (path: ReadonlyArray<PropertyKey>) => path.map((p, i) => (typeof p === 'number' ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`)).join('')

const NUL_MSG = 'Tệp có ký tự không hợp lệ (ký tự NUL), hãy xuất lại tệp'
function scanKeys(v: unknown, depth = 0): void {
  if (depth > 40) throw new WorkflowFileError('Tệp lồng quá sâu')
  if (typeof v === 'string') { if (v.includes('\u0000')) throw new WorkflowFileError(NUL_MSG); return }
  if (Array.isArray(v)) { for (const x of v) scanKeys(x, depth + 1); return }
  if (!isObj(v)) return
  for (const k of Object.keys(v)) {
    if (k === '__proto__') throw new WorkflowFileError('Tệp có khoá không được phép (__proto__)')
    if (k.includes('\u0000')) throw new WorkflowFileError(NUL_MSG)
    scanKeys(v[k], depth + 1)
  }
}

function remapHeads(t: string, map: Map<string, string>): string {
  return replaceVars(t, (all, h, rest) => {
    const to = map.get(h.trim())
    return to === undefined ? all : `{{${to}${rest}}}`
  })
}

/**
 * Đọc tệp (chuỗi JSON hoặc đối tượng đã parse): kiểm cỡ, định dạng, phiên bản, schema; tạo lại mã bước; bỏ mọi mã thật ở chỗ trống (không tin tệp).
 * Lỗi ném WorkflowFileError với lời tiếng Việt.
 */
export function fromFile(raw: unknown): { graph: Graph; needs: WorkflowNeed[]; name: string; description: string } {
  let data: unknown = raw
  if (typeof raw === 'string') {
    if (raw.length > WORKFLOW_FILE_MAX_BYTES || new TextEncoder().encode(raw).length > WORKFLOW_FILE_MAX_BYTES) throw new WorkflowFileError('Tệp quá lớn, tối đa 1 MB')
    try { data = JSON.parse(raw) } catch { throw new WorkflowFileError('Tệp không phải JSON hợp lệ') }
  }
  scanKeys(data)
  if (!isObj(data) || data.format !== WORKFLOW_FILE_FORMAT) throw new WorkflowFileError('Đây không phải tệp quy trình của Aris')
  if (typeof data.version === 'number' && data.version > WORKFLOW_FILE_VERSION) throw new WorkflowFileError(`Tệp này tạo bằng phiên bản mới hơn của Aris (v${data.version}), hãy cập nhật Aris rồi nhập lại`)
  if (data.version !== WORKFLOW_FILE_VERSION) throw new WorkflowFileError('Không đọc được phiên bản của tệp')
  const nSteps = isObj(data.graph) && Array.isArray(data.graph.steps) ? data.graph.steps.length : 0
  if (nSteps > WORKFLOW_LIMITS.steps) throw new WorkflowFileError(`Quy trình trong tệp có ${nSteps} bước, tối đa ${WORKFLOW_LIMITS.steps} bước`)
  // Tệp xuất trước khi đổi tên cổng và mã lỗi vẫn nhập được.
  const parsed = WorkflowFileZ.safeParse({ ...data, graph: upgradeLegacyGraph(data.graph) })
  if (!parsed.success) {
    const i = parsed.error.issues[0]!
    throw new WorkflowFileError(`Tệp không đúng cấu trúc${i.path.length ? ` (${where(i.path)})` : ''}: ${i.message.startsWith('Tên') ? i.message : (GENERIC[i.code] ?? 'không hợp lệ')}`)
  }
  const file = parsed.data

  const map = new Map<string, string>()
  const used = new Set(file.graph.steps.map((s) => s.id))
  for (const s of file.graph.steps) {
    let id = newStepId()
    while (used.has(id)) id = newStepId()
    used.add(id)
    map.set(s.id, id)
  }
  for (const e of file.graph.edges) if (!map.has(e.from) || !map.has(e.to)) throw new WorkflowFileError('Có đường nối tới bước không có trong tệp')

  const fileNeeds = new Map<string, WorkflowNeed>()
  for (const n of file.needs) {
    const id = map.get(n.stepId)
    if (id) fileNeeds.set(`${id}\u0000${n.path}`, { ...n, stepId: id })
  }
  const needs: WorkflowNeed[] = []
  let steps: Step[]
  try {
    steps = file.graph.steps.map((s): Step => {
      const id = map.get(s.id)!
      const step: Step = clone({ ...s, id })
      if (JSON.stringify(step.config ?? null).length > WORKFLOW_LIMITS.stepDataBytes) throw new WorkflowFileError(`Bước "${step.name}" có dữ liệu quá lớn`)
      pruneConfig(step)
      const c = step.config
      if (isObj(c)) {
        for (const p of idPositions(step)) {
          const v = getAt(c, p.at)
          if (typeof v !== 'string') continue
          if (v) setAt(c, p.at, p.blank)
          // Ô bắt buộc đang trống (hay vừa bị bỏ mã) mà tệp không khai thì bù một chỗ trống không nhãn.
          if (p.need && !fileNeeds.has(`${id}\u0000${ptr(p.at)}`)) fileNeeds.set(`${id}\u0000${ptr(p.at)}`, { stepId: id, path: ptr(p.at), kind: p.kind, name: '' })
        }
        // Chỗ trống khai ở needs (vd giá trị cột Người): mã cố định trong tệp không được tin.
        for (const n of fileNeeds.values()) {
          if (n.stepId !== id || n.kind !== 'person' || !TABLE_KINDS.has(step.kind)) continue
          const at = parsePtr(n.path)
          const v = at && getAt(c, at)
          if (!at || typeof v !== 'string' || !isLiteral(v)) continue
          if (step.kind === 'table.write' && WRITE_VALUE.test(n.path) && isObj(c.values)) delete c.values[String(at[1])] // '' ở ô Người là xoá người
          else if (PERSON_VALUE.test(n.path)) setAt(c, at, '')
        }
        if (step.kind === 'connector.call' && isObj(c.via)) c.via = { kind: 'mine' }
        // Gộp trỏ tới bước Song song bằng mã bước: theo mã mới (mã không có trong tệp thì bỏ, configIssue báo chưa chọn).
        if (step.kind === 'flow.join' && typeof c.parallelId === 'string') c.parallelId = map.get(c.parallelId) ?? ''
        blankEmail(step)
      }
      return mapTemplates(step, (t) => remapHeads(t, map))
    })
  } catch (e) {
    if (e instanceof WorkflowFileError) throw e
    throw new WorkflowFileError('Tệp có bước với cấu hình không đọc được')
  }
  const stepNameOf = new Map(steps.map((x) => [x.id, x.name]))
  for (const n of fileNeeds.values()) needs.push({ ...n, stepName: stepNameOf.get(n.stepId) ?? '' })
  const edges = file.graph.edges.map((e) => ({ from: map.get(e.from)!, port: e.port, to: map.get(e.to)! }))
  return { graph: { steps, edges }, needs, name: file.name, description: file.description }
}

// ---------- gợi ý và nối lại ----------

/** Gợi ý điền: chỉ khi trong space có đúng một mục cùng tên (không phân biệt hoa thường, dấu cách thừa). Cột không gợi ý ở đây. */
export function suggestPicks(needs: WorkflowNeed[], options: Partial<Record<NeedKind, Array<{ id: string; name: string }>>>): Array<{ need: number; id: string; name: string }> {
  const out: Array<{ need: number; id: string; name: string }> = []
  needs.forEach((n, i) => {
    if (n.kind === 'column' || n.kind === 'note' || !foldKey(n.name)) return
    const m = (options[n.kind] ?? []).filter((o) => foldKey(o.name) === foldKey(n.name))
    if (m.length === 1) out.push({ need: i, id: m[0]!.id, name: m[0]!.name })
  })
  return out
}

/** Cột của bảng; `options` có ở cột chọn (để đổi nhãn lựa chọn về mã). */
export type FileCols = Array<{ id: string; name: string; options?: Array<{ id: string; label: string }> }>
type Cols = FileCols

/**
 * Điền mã đã chọn vào chỗ trống (chỉ ô đang trống của đúng loại), rồi nối lại cột theo tên trong bảng của bước: cột ở config, khoá `values`,
 * biến `{{Bước.first.values.<tên>}}` và chuỗi cột của LẤY/LỌC. Cột không nối được (không thấy hoặc trùng tên) giữ nguyên và có cảnh báo.
 */
export function applyPicks(graph: Graph, picks: Array<{ stepId: string; path: string; id: string; kind?: NeedKind }>, columnsOf: (tableId: string) => Cols, only?: string): { graph: Graph; warnings: string[] } {
  const g = clone(graph)
  const warnings = new Set<string>()
  for (const p of picks) {
    const step = g.steps.find((s) => s.id === p.stepId)
    const at = parsePtr(p.path)
    if (!step || !at || !needKindAt(step, p.path, p.kind) || !p.id) continue
    const v = getAt(step.config, at)
    if (v === '' ) setAt(step.config, at, p.id)
  }

  const colsOfStep = new Map<string, Cols>()
  for (const s of g.steps) {
    const tid = isObj(s.config) ? s.config.tableId : undefined
    if (TABLE_KINDS.has(s.kind) && typeof tid === 'string' && tid && (only === undefined || s.id === only)) colsOfStep.set(s.id, columnsOf(tid))
  }
  const find = (cols: Cols, name: string, match: (c: { name: string }) => string): { id: string } | 'many' | null => {
    if (cols.some((c) => c.id === name)) return { id: name }
    const m = cols.filter((c) => foldKey(match(c)) === foldKey(name))
    return m.length === 1 ? { id: m[0]!.id } : m.length > 1 ? 'many' : null
  }
  const warn = (step: Step, name: string, why: 'many' | null) => warnings.add(`Bước "${step.name}": ${why === 'many' ? `có nhiều cột tên "${name}"` : `không tìm thấy cột "${name}"`}, hãy chọn lại`)

  for (const step of g.steps) {
    const cols = colsOfStep.get(step.id)
    if (cols && isObj(step.config)) {
      for (const at of colPositions(step)) {
        const v = getAt(step.config, at)
        if (typeof v !== 'string' || !v || v.startsWith('_')) continue
        const r = find(cols, v, (c) => c.name)
        if (r && r !== 'many') setAt(step.config, at, r.id); else warn(step, v, r)
      }
      if (step.kind === 'table.write' && isObj(step.config.values)) {
        const out: Obj = {}
        for (const [k, v] of Object.entries(step.config.values)) {
          const r = find(cols, k, (c) => c.name)
          if (r && r !== 'many') out[r.id] = v; else { warn(step, k, r); out[k] = v }
        }
        step.config.values = out
      }
      if (step.kind === 'table.read' || step.kind === 'trigger.table_row') {
        for (const f of arr(step.config.filters)) {
          if (!isObj(f) || typeof f.column !== 'string' || !('value' in f)) continue
          const col = cols.find((x) => x.id === f.column)
          if (!col?.options) continue
          const one = (v: unknown): unknown => {
            if (Array.isArray(v)) return v.map(one)
            if (typeof v !== 'string' || !isLiteral(v) || col.options!.some((o) => o.id === v)) return v
            const m = col.options!.filter((o) => foldKey(o.label) === foldKey(v))
            if (m.length === 1) return m[0]!.id
            warnings.add(`Bước "${step.name}": cột "${col.name}" ${m.length ? `có nhiều lựa chọn tên "${v}"` : `không có lựa chọn "${v}"`}, hãy chọn lại`)
            return v
          }
          f.value = one(f.value)
        }
      }
    }
  }

  rebindVars(g, colsOfStep, find, warn)
  return { graph: g, warnings: [...warnings] }
}

type FindCol = (cols: Cols, name: string, match: (c: { name: string }) => string) => { id: string } | 'many' | null

/** Nối cột trong biến `{{Bước.first.values.<cột>}}` và chuỗi cột LẤY/LỌC của mọi bước, theo `find` (tên → mã hay mã → tên). */
function rebindVars(g: Graph, colsOfStep: Map<string, Cols>, find: FindCol, warn: (s: Step, n: string, why: 'many' | null) => void): void {
  // Cột của bước loại `kind` mà biến trỏ tới. Đầu biến là mã bước (đồ lưu) hoặc tên bước (đồ ở canvas).
  const stepOfHead = (head: string) => g.steps.find((x) => x.id === head) ?? g.steps.find((x) => foldName(x.name) === foldName(head))
  const colsOf = (head: string, kind: StepKind): Cols | undefined => {
    const st = stepOfHead(head)
    return st?.kind === kind ? colsOfStep.get(st.id) : undefined
  }
  // `values.<cột>` của Tìm dòng; `cols.<cột>` của kích hoạt dòng bảng (`values` của kích hoạt đã là tên nên không nối).
  const readCols = (head: string) => colsOf(head, 'table.read')
  const trigCols = (head: string) => colsOf(head, 'trigger.table_row')
  for (let i = 0; i < g.steps.length; i++) {
    const step = g.steps[i]!
    const bind = (cols: Cols | undefined, seg: string) => {
      if (!cols) return undefined
      const r = find(cols, seg, (c) => segName(c.name))
      if (r && r !== 'many') return r.id
      warn(step, seg, r)
      return undefined
    }
    // `{{item.values.<cột>}}` của Lặp và `columns[].path` của thẻ duyệt lô: cột của bước Tìm dòng mà `list` trỏ tới.
    const cfg = isObj(step.config) ? step.config : {}
    const listSrc = step.kind === 'flow.each' || step.kind === 'wait.approval' ? listSource(cfg.list, stepOfHead) : undefined
    const listCols = listSrc?.kind === 'table.read' ? colsOfStep.get(listSrc.id) : undefined
    const readColsH = (head: string) => (step.kind === 'flow.each' && isItemHead(head, stepOfHead(head)) ? listCols : readCols(head))
    const text = (t: string) => mapValueSegs(mapValueSegs(t, (seg, head) => bind(readColsH(head), seg)), (seg, head) => bind(trigCols(head), seg), 'cols')
    const formula = (t: string) => bindFormula(text(t), step, readCols, find, warn)
    const mapped = mapTemplates(step, step.kind === 'data.transform' ? formula : text)
    g.steps[i] = step.kind === 'wait.approval' && listCols ? { ...mapped, config: mapColumnPaths(mapped.config, (seg) => bind(listCols, seg)) } : mapped
  }
}

/**
 * Đổi ngược mã cột → tên ở biến `{{Bước.first.values.<mã>}}` và chuỗi cột của LẤY/LỌC (dạng bot đọc được). Chỉ đổi khi tên duy nhất trong bảng;
 * `columnsOf` trả [] (bảng không thấy) thì giữ mã. Đảo của applyPicks nên vòng đọc → lưu không tạo khác biệt.
 */
export function columnNamesFor(graph: Graph, columnsOf: (tableId: string) => Cols): Graph {
  const g = clone(graph)
  const colsOfStep = new Map<string, Cols>()
  for (const s of g.steps) {
    const tid = isObj(s.config) ? s.config.tableId : undefined
    if ((s.kind === 'table.read' || s.kind === 'trigger.table_row') && typeof tid === 'string' && tid) colsOfStep.set(s.id, columnsOf(tid))
  }
  const find: FindCol = (cols, id, match) => {
    const c = cols.find((x) => x.id === id)
    if (!c) return null
    const k = foldKey(match(c))
    return cols.filter((x) => foldKey(match(x)) === k).length === 1 ? { id: match(c) } : 'many'
  }
  rebindVars(g, colsOfStep, find, () => {})
  return g
}

/** Chuỗi cột (đối số 2) của từng lệnh LẤY/LỌC: nối theo bảng của các biến ở đối số 1 của chính lệnh đó; chỉ nối khi mọi biến ở đó thuộc bước đã có cột. */
function bindFormula(src: string, step: Step, readCols: (head: string) => Cols | undefined, find: FindCol, warn: (s: Step, n: string, why: 'many' | null) => void): string {
  let ast: Node
  try { ast = parseFormula(src) } catch { return src }
  const heads = (n: Node): string[] => (n.t === 'var' ? [n.ref.stepId] : n.t === 'un' ? heads(n.a) : n.t === 'bin' ? [...heads(n.a), ...heads(n.b)] : n.t === 'call' ? n.args.flatMap(heads) : [])
  const found: Array<{ at: number; value: string; cols: Cols }> = []
  const walk = (n: Node): void => {
    if (n.t === 'un') walk(n.a)
    else if (n.t === 'bin') { walk(n.a); walk(n.b) }
    else if (n.t === 'call') {
      const f = foldFn(n.fn)
      const a = n.args[1]
      if ((f === 'LAY' || f === 'LOC') && a && a.t === 'str') {
        const hs = heads(n.args[0]!).filter((h) => h !== 'run')
        const per = hs.map(readCols)
        if (hs.length && per.every((x) => x)) found.push({ at: a.at, value: a.v, cols: per.flatMap((x) => x!) })
      }
      n.args.forEach(walk)
    }
  }
  walk(ast)
  let out = src
  for (const { at, value, cols } of found.sort((x, y) => y.at - x.at)) {
    const span = literalSpans(out).find((x) => x[0] === at)
    if (!span) continue
    const r = find(cols, value, (c) => c.name)
    if (r && r !== 'many') out = out.slice(0, span[0]) + quote(r.id) + out.slice(span[1])
    else warn(step, value, r)
  }
  return out
}

/**
 * Điền bảng cho một bước đang trống (Tìm dòng, Ghi bảng, Kích hoạt dòng bảng) và nối lại cột theo tên chỉ cho bước đó (cùng biến của bước khác trỏ tới nó).
 * Không xoá bộ lọc, sắp xếp, cột, giá trị. Bước đã có bảng khác thì không đổi và có cảnh báo.
 */
export function applyTablePick(graph: Graph, stepId: string, table: { id: string; columns: FileCols }): { graph: Graph; warnings: string[] } {
  const step = graph.steps.find((x) => x.id === stepId)
  const cur = step && isObj(step.config) ? step.config.tableId : undefined
  if (!step || !TABLE_KINDS.has(step.kind) || typeof cur !== 'string') return { graph: clone(graph), warnings: ['Bước này không có ô chọn bảng'] }
  if (cur !== '' && cur !== table.id) return { graph: clone(graph), warnings: [`Bước "${step.name}" đã có bảng khác, không đổi`] }
  return applyPicks(graph, cur === '' ? [{ stepId, path: '/tableId', id: table.id }] : [], () => table.columns, stepId)
}


/**
 * Đổi biến `{{Kích hoạt.values.<tên cột>}}` của bước kích hoạt dòng bảng `triggerStepId` thành `{{Kích hoạt.cols.<mã cột>}}` (không hỏng khi đổi tên cột).
 * Chỉ đổi biến có đầu là mã hay tên của đúng bước đó. Tên trùng ở nhiều cột hoặc không còn cột nào mang tên đó thì giữ nguyên và ghi vào `unresolved`.
 * `changed`: số biến đã đổi (mỗi lần xuất hiện một chỗ). Không sửa đồ gốc.
 */
export function convertColumnVars(graph: Graph, triggerStepId: string, columns: Array<{ id: string; name: string }>): { graph: Graph; changed: number; unresolved: string[] } {
  const g = clone(graph)
  const trig = g.steps.find((x) => x.id === triggerStepId)
  if (!trig || trig.kind !== 'trigger.table_row') return { graph: g, changed: 0, unresolved: [] }
  let changed = 0
  const unresolved = new Set<string>()
  const isTrig = (head: string) => head === trig.id || foldName(head) === foldName(trig.name)
  const find = (name: string): string | null | 'many' => {
    const m = columns.filter((c) => foldKey(c.name) === foldKey(name))
    return m.length === 1 ? m[0]!.id : m.length > 1 ? 'many' : null
  }
  const text = (t: string) => replaceVars(t, (all, head, rest) => {
    if (!rest || !isTrig(head)) return all
    const segs = rest.slice(1).split('.').map((x) => x.trim())
    if (segs[0] !== 'values' || segs.length < 2) return all
    const id = find(segs[1]!)
    if (id === null || id === 'many') { unresolved.add(segs[1]!); return all }
    changed++
    return `{{${head.trim()}.cols.${[id, ...segs.slice(2)].join('.')}}}`
  })
  g.steps = g.steps.map((s) => mapTemplates(s, text))
  return { graph: g, changed, unresolved: [...unresolved] }
}
