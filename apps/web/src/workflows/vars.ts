// Gợi ý biến cho ô chữ có `{{`: chỉ các bước luôn đứng trước bước đang sửa (alwaysBefore), cộng biến của lần chạy.
// Đồ ở dạng TÊN nên nhãn và chuỗi chèn dùng tên bước; trường lấy từ khai báo của bước và từ khoá đầu ra lần thử gần nhất.
import { alwaysBefore, foldName, ITEM_ALIAS, RUN_VARS, varsIn, type Graph, type Step } from '@aris/contracts/workflows'

/** `col`: gợi ý là một cột của bảng mà bước Tìm dòng trả về (nhãn hiện tên cột, chuỗi chèn giữ mã cột). */
export interface VarOption { label: string; insert: string; col?: { step: string; id: string; name: string }; /** Có trong bảng nhưng bước không trả về: không gợi ý, chỉ để nhận ra tên cột. */ skip?: true }
/** Cột của bảng theo mã bảng (cho bước Tìm dòng). */
export type ReadCols = ReadonlyMap<string, Array<{ id: string; name: string }>>

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/
/** Tên trường dùng được trong biến: không rỗng, không có `.` `{` `}` hay khoảng trắng đầu cuối. */
const usable = (k: string) => k.length > 0 && k.length <= 80 && !/[.{}]/.test(k) && k === k.trim()
const keysOf = (v: unknown): string[] =>
  (Array.isArray(v) ? v : []).flatMap((x) => (x && typeof x === 'object' && typeof (x as { key?: unknown }).key === 'string' && KEY_RE.test((x as { key: string }).key) ? [(x as { key: string }).key] : []))

/** Trường mỗi loại bước tạo ra (spec mục 5), không gồm khoá của đầu ra lần thử. */
function declared(step: Step, tableCols: ReadonlyMap<string, string[]>): string[] {
  const c = (step.config && typeof step.config === 'object' ? step.config : {}) as Record<string, unknown>
  switch (step.kind) {
    case 'trigger.manual': case 'trigger.form': case 'trigger.call': return keysOf(c.fields)
    case 'flow.each': return ['count', 'ok', 'failed', 'results']
    case 'trigger.webhook': return ['body']
    case 'trigger.channel': return ['text', 'from.name', 'at', 'channel.name', 'conversation.threadId']
    case 'trigger.email': return ['from', 'subject', 'text', 'at', 'attachments']
    case 'trigger.table_row': return ['rowId', ...(c.on === 'updated' || c.on === 'both' ? ['event', 'changed'] : []), ...(tableCols.get(String(c.tableId ?? '')) ?? []).filter(usable).map((n) => `values.${n}`)]
    case 'bot.task': return ['text', ...keysOf(c.fields)]
    case 'ai.classify': return ['label', 'confidence', 'reason']
    // Duyệt cả lô: thêm các dòng được chọn và số dòng bỏ.
    case 'wait.approval': return ['choice', 'proposal', 'by', ...(typeof c.list === 'string' && c.list.trim() ? ['items', 'skipped'] : [])]
    case 'wait.link': return ['data']
    case 'wait.email': return ['from', 'text', 'at']
    case 'table.write': return ['rowId']
    case 'send.message': return ['sent']
    case 'table.read': return ['count', 'hasMore', 'first', 'rows']
    case 'data.transform': return keysOf(c.fields)
    case 'connector.call': return ['result']
    case 'logic.if': return ['result']
    case 'logic.switch': return ['value']
    case 'wait.delay': return ['waitedUntil']
    default: return []
  }
}

/** Khoá của một đầu ra: khoá cấp một, và khoá cấp hai của các đối tượng con; `skip` lọc TRƯỚC khi cắt còn tối đa 40 khoá. */
function outputKeys(out: unknown, skip: (k: string) => boolean = () => false): string[] {
  if (!out || typeof out !== 'object' || Array.isArray(out)) return []
  const acc: string[] = []
  for (const [k, v] of Object.entries(out as Record<string, unknown>)) {
    if (!usable(k)) continue
    if (!skip(k)) acc.push(k)
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const s of Object.keys(v)) if (usable(s) && !skip(`${k}.${s}`)) acc.push(`${k}.${s}`)
    if (acc.length >= 40) break
  }
  return acc.slice(0, 40)
}

/**
 * Gợi ý `{{Phần tử.…}}` cho ô nhập của bước Lặp. `cols`: cột của bảng nguồn (danh sách là dòng của Tìm dòng) — nhãn hiện tên cột,
 * chuỗi chèn giữ mã (`values.<mã>`). `sample`: một phần tử từ dữ liệu thử (ghim, lần thử gần nhất) — khoá của nó thành gợi ý.
 */
export function itemOptions(cols: ReadonlyArray<{ id: string; name: string }> | null, sample: unknown): VarOption[] {
  const out: VarOption[] = []
  const seen = new Set<string>()
  const push = (o: VarOption) => { if (!seen.has(o.insert)) { seen.add(o.insert); out.push(o) } }
  if (cols) {
    push({ label: `${ITEM_ALIAS}.id`, insert: `{{${ITEM_ALIAS}.id}}` })
    for (const c of cols.filter((x) => /^[^.{}\s]+$/.test(x.id))) push({ label: `${ITEM_ALIAS}.${c.name}`, insert: `{{${ITEM_ALIAS}.values.${c.id}}}`, col: { step: ITEM_ALIAS, id: c.id, name: c.name } })
  }
  // Dòng của bảng: `values` và `values.<mã>` đã có gợi ý theo tên cột ở trên, không lặp lại ở dạng mã.
  for (const k of outputKeys(sample, (k) => !!cols && (k === 'values' || k.startsWith('values.')))) push({ label: `${ITEM_ALIAS}.${k}`, insert: `{{${ITEM_ALIAS}.${k}}}` })
  return out
}

/** Đầu ra của Tìm dòng: tên dễ hiểu cho count và cột; chuỗi chèn dùng khoá thật (count, first.values.<mã cột>). */
function readOptions(s: Step, readCols: ReadCols): VarOption[] {
  const n = s.name
  const cfg = (s.config ?? {}) as { tableId?: unknown; columns?: unknown }
  const tableId = String(cfg.tableId ?? '')
  const want = Array.isArray(cfg.columns) ? cfg.columns.map(String) : []
  const out: VarOption[] = [
    { label: `${n}.Số dòng trả về`, insert: `{{${n}.count}}` },
    { label: `${n}.Còn dòng khác`, insert: `{{${n}.hasMore}}` },
    { label: `${n}.rows`, insert: `{{${n}.rows}}` },
    { label: `${n}.first.id`, insert: `{{${n}.first.id}}` },
  ]
  for (const c of (readCols.get(tableId) ?? []).filter((x) => /^[^.{}\s]+$/.test(x.id))) {
    const returned = want.length === 0 || want.includes(c.id)
    out.push({ label: `${n}.first.${c.name}`, insert: `{{${n}.first.values.${c.id}}}`, col: { step: n, id: c.id, name: c.name }, ...(returned ? {} : { skip: true as const }) })
  }
  return out
}

/**
 * Danh sách gợi ý cho bước `stepId`. `lastOutputs`: mã bước → đầu ra lần thử gần nhất. `tableCols`: mã bảng → tên cột (cho `values.<cột>` của kích hoạt dòng bảng).
 * `rowCols`: mã bảng → cột (mã và tên) cho `cols.<mã>` của kích hoạt dòng bảng: nhãn hiện tên cột, chuỗi chèn giữ mã nên không hỏng khi đổi tên cột.
 */
export function varOptions(graph: Graph, stepId: string, lastOutputs: ReadonlyMap<string, unknown> = new Map(), tableCols: ReadonlyMap<string, string[]> = new Map(), readCols: ReadCols = new Map(), rowCols: ReadCols = new Map()): VarOption[] {
  const before = alwaysBefore(graph, stepId)
  const out: VarOption[] = []
  for (const s of graph.steps) {
    if (!before.has(s.id)) continue
    if (s.kind === 'table.read') { out.push(...readOptions(s, readCols)); continue }
    // Kích hoạt dòng bảng: `cols` và `cols.<mã>` của đầu ra lần thử đã có gợi ý riêng (nhãn tên cột), không lặp lại ở dạng mã.
    const fromRun = s.kind === 'trigger.table_row' ? outputKeys(lastOutputs.get(s.id), (k) => k === 'cols' || k.startsWith('cols.') || k === 'before.cols' || k.startsWith('before.cols.')) : outputKeys(lastOutputs.get(s.id))
    for (const k of new Set([...declared(s, tableCols), ...fromRun])) out.push({ label: `${s.name}.${k}`, insert: `{{${s.name}.${k}}}` })
    if (s.kind === 'trigger.table_row') {
      const tid = String((s.config as { tableId?: unknown } | null)?.tableId ?? '')
      for (const c of (rowCols.get(tid) ?? []).filter((x) => /^[^.{}\s]+$/.test(x.id))) out.push({ label: `${s.name}.cols.${c.name}`, insert: `{{${s.name}.cols.${c.id}}}`, col: { step: s.name, id: c.id, name: c.name } })
      // Dòng sửa: giá trị cũ của cột đổi, theo mã cột (không hỏng khi đổi tên cột).
      const on = (s.config as { on?: unknown } | null)?.on
      if (on === 'updated' || on === 'both') for (const c of (rowCols.get(tid) ?? []).filter((x) => /^[^.{}\s]+$/.test(x.id))) out.push({ label: `${s.name}.before.cols.${c.name}`, insert: `{{${s.name}.before.cols.${c.id}}}` })
    }
  }
  for (const k of RUN_VARS) out.push({ label: `Lần chạy.${k}`, insert: `{{Lần chạy.${k}}}` })
  return out
}

/** Bỏ dấu và hạ chữ để so khớp gợi ý. */
export const foldText = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase()

/** Biến cột `{{Bước.first.values.<cột>}}` hay `{{Bước.rows.<n>.values.<cột>}}`: quét tuyến tính (không regex lùi). */
function colRefsIn(value: string): Array<{ raw: string; step: string; col: string }> {
  return varsIn(value).flatMap((v) => {
    const p = v.path
    // Kích hoạt dòng bảng: `{{Bước.cols.<mã cột>}}`.
    if (p[0] === 'cols' && p.length === 2) return [{ raw: v.raw, step: v.stepId, col: p[1]! }]
    // Dòng sửa: giá trị cũ `{{Bước.before.cols.<mã cột>}}` cũng là biến cột (báo tên cột, cột đã xoá).
    if (p[0] === 'before' && p[1] === 'cols' && p.length === 3) return [{ raw: v.raw, step: v.stepId, col: p[2]! }]
    // Phần tử của bước Lặp lấy từ dòng bảng: `{{Phần tử.values.<mã cột>}}`.
    if (foldName(v.stepId) === foldName(ITEM_ALIAS) && p[0] === 'values' && p.length === 2) return [{ raw: v.raw, step: v.stepId, col: p[1]! }]
    const colAt = p[0] === 'first' ? 2 : p[0] === 'rows' && /^\d+$/.test(p[1] ?? '') ? 3 : -1
    return colAt > 0 && p.length === colAt + 1 && p[colAt - 1] === 'values' ? [{ raw: v.raw, step: v.stepId, col: p[colAt]! }] : []
  })
}

/** Biến cột trong một ô chữ: tên cột nếu còn, `null` (cột đã xoá) nếu bước đã biết cột mà mã này không còn. Bước chưa biết cột thì bỏ qua. */
export function columnRefs(value: string, options: VarOption[]): Array<{ raw: string; name: string | null; note?: string }> {
  const steps = new Set(options.flatMap((o) => (o.col ? [o.col.step.trim().toLowerCase()] : [])))
  const out: Array<{ raw: string; name: string | null; note?: string }> = []
  for (const m of colRefsIn(value)) {
    const step = m.step.trim().toLowerCase()
    if (!steps.has(step)) continue
    const hit = options.find((o) => o.col && o.col.step.trim().toLowerCase() === step && o.col.id === m.col.trim())
    if (!out.some((x) => x.raw === m.raw)) out.push({ raw: m.raw, name: hit?.col?.name ?? null, ...(hit?.skip ? { note: 'không được trả về' } : {}) })
  }
  return out
}
