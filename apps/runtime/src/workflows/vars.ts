// NC19: giải biến {{s_xxxxxxxx.a.b}} / {{run.id}} trong config của bước.
import { eq } from 'drizzle-orm'
import { schema, type Tx } from '@aris/db'
import { ITEM_VAR, mapTemplates, STEP_CONFIG, varsIn, type Step, type StepKind } from '@aris/contracts/workflows'

export class VarMissing extends Error {
  constructor(public ref: string) { super(`Biến ${ref} chưa có giá trị`) }
}

/** Đi theo đường dẫn; phần tử mảng theo chỉ số chữ số. Không có thì undefined. */
export function getPath(v: unknown, path: string[]): unknown {
  let cur = v
  for (const k of path) {
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(k)) return undefined
      cur = cur[Number(k)]
    } else if (cur !== null && typeof cur === 'object') {
      if (!Object.hasOwn(cur, k)) return undefined
      cur = (cur as Record<string, unknown>)[k]
    } else return undefined
  }
  return cur
}

function textOf(v: unknown, ref: string): string {
  if (v === null || v === undefined) throw new VarMissing(ref)
  if (typeof v === 'string') return v
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

type Scope = { outputs: Map<string, unknown>; runVars: Record<string, string> }
type Ref = ReturnType<typeof varsIn>[number]

export function valueOf(ref: Ref, scope: Scope): unknown {
  if (ref.stepId === 'run') return ref.path.length === 1 ? scope.runVars[ref.path[0]!] : undefined
  return scope.outputs.has(ref.stepId) ? getPath(scope.outputs.get(ref.stepId), ref.path) : undefined
}

/** Giá trị lọc mà một biến giải ra rỗng (chuỗi rỗng, khoảng trắng): bước Tìm dòng báo INVALID_VALUE thay vì bỏ điều kiện. */
export const BLANK_VAR = Symbol('blank-var')

/**
 * Giá trị của ô lọc (R5): lá chuỗi chỉ gồm đúng một biến giữ kiểu gốc (danh sách trong mảng được trải phẳng), còn lại thành chữ.
 * Biến nào giải ra rỗng thì cả lá thành BLANK_VAR. Biến null/thiếu: VarMissing.
 */
function filterValue(v: unknown, scope: Scope): unknown {
  if (Array.isArray(v)) return v.flatMap((x) => { const r = filterValue(x, scope); return Array.isArray(r) ? r : [r] })
  if (typeof v !== 'string') return v
  const refs = varsIn(v)
  if (!refs.length) return v
  if (refs.length === 1 && v.trim() === refs[0]!.raw) {
    const value = valueOf(refs[0]!, scope)
    if (value === null || value === undefined) throw new VarMissing(refs[0]!.raw)
    return typeof value === 'string' && !value.trim() ? BLANK_VAR : value
  }
  // Ghép với chữ: biến rỗng, mảng hay đối tượng không thành chữ có nghĩa ("KH-[]"), nên cả lá lỗi.
  let blank = false
  for (const ref of refs) {
    const x = valueOf(ref, scope)
    if (x !== null && x !== undefined && typeof x === 'object') blank = true
  }
  const text = resolveText(v, scope, (x) => { if (!x.trim()) blank = true; return x })
  return blank ? BLANK_VAR : text
}

/**
 * Giải biến trong một chuỗi mẫu. Thay một lượt trên văn bản gốc: giá trị được thay vào không bị quét lại (giá trị chứa {{...}} giữ nguyên chữ).
 * `wrap` (tuỳ chọn) biến đổi chuỗi giá trị trước khi thay vào (vd bọc <external_data> cho dữ liệu ngoài).
 */
export function resolveText(t: string, scope: Scope, wrap?: (value: string, ref: Ref) => string): string {
  let out = ''
  let pos = 0
  for (const ref of varsIn(t)) {
    const value = valueOf(ref, scope)
    const at = t.indexOf(ref.raw, pos)
    const text = textOf(value, ref.raw)
    out += t.slice(pos, at) + (wrap ? wrap(text, ref) : text)
    pos = at + ref.raw.length
  }
  return out + t.slice(pos)
}

/** Giải mọi ô có biến trong config rồi parse theo STEP_CONFIG[kind]. Thiếu biến: VarMissing; config sai: ZodError. */
export function resolveConfig(step: Step, scope: Scope): unknown {
  // Công thức của Tính toán tự đọc biến lúc chạy, không thay chữ trước.
  if (step.kind === 'data.transform') return STEP_CONFIG['data.transform'].parse(step.config)
  // Gọi workflow: handler tự giải ô nhập theo trường của con (giữ kiểu, trường không bắt buộc mà biến trống thì bỏ). Ở đây ô có biến thiếu thành rỗng, không lỗi.
  if (step.kind === 'flow.call') {
    const c = (step.config ?? {}) as { inputs?: unknown }
    const inputs = c.inputs && typeof c.inputs === 'object' && !Array.isArray(c.inputs)
      ? Object.fromEntries(Object.entries(c.inputs).map(([k, v]) => {
        if (typeof v !== 'string') return [k, v]
        try { return [k, resolveText(v, scope)] } catch (e) { if (e instanceof VarMissing) return [k, '']; throw e }
      }))
      : c.inputs
    return STEP_CONFIG['flow.call'].parse({ ...c, inputs })
  }
  // Lặp: ô danh sách giải thành giá trị gốc ở handler (không thành chữ); ô nhập có {{item.…}} giải riêng cho từng phần tử. Ở đây chỉ kiểm cấu hình
  // và biến của cha trong ô danh sách có giá trị (thiếu: VarMissing, như mọi ô). Biến của cha trong ô nhập do handler giải theo trường của con.
  if (step.kind === 'flow.each') {
    const c = STEP_CONFIG['flow.each'].parse(step.config)
    for (const r of varsIn(c.list)) {
      if (r.stepId === ITEM_VAR) continue
      const v = valueOf(r, scope)
      if (v === null || v === undefined) throw new VarMissing(r.raw)
    }
    return c
  }
  // Duyệt cả lô: ô danh sách giải thành giá trị gốc ở handler (như Lặp), không thành chữ; ở đây chỉ kiểm biến có giá trị. Các ô khác giải như thường.
  if (step.kind === 'wait.approval' && typeof (step.config as { list?: unknown } | null)?.list === 'string') {
    const c = step.config as { list: string }
    for (const r of varsIn(c.list)) {
      const v = valueOf(r, scope)
      if (v === null || v === undefined) throw new VarMissing(r.raw)
    }
    const rest = mapTemplates({ ...step, config: { ...c, list: '' } }, (t) => resolveText(t, scope)).config as object
    return STEP_CONFIG['wait.approval'].parse({ ...rest, list: c.list })
  }
  if (step.kind === 'table.read') {
    // Giá trị lọc giữ kiểu của biến (số vào cột số) và biến rỗng được đánh dấu; phần còn lại giải như ô chữ.
    const c = (step.config ?? {}) as { filters?: unknown }
    const rest = mapTemplates({ ...step, config: { ...c, filters: [] } }, (t) => resolveText(t, scope)).config as object
    const filters = Array.isArray(c.filters) ? c.filters.map((f: Record<string, unknown>) => (f && typeof f === 'object' && 'value' in f ? { ...f, value: filterValue(f.value, scope) } : f)) : c.filters
    return STEP_CONFIG['table.read'].parse({ ...rest, filters })
  }
  return STEP_CONFIG[step.kind as StepKind].parse(mapTemplates(step, (t) => resolveText(t, scope)).config)
}

/**
 * Dữ liệu người ngoài (thư trả lời, dữ liệu nhập ở link, dòng bảng, kết quả kết nối) vào lần chạy: từ đây lần chạy nhiễm, bước sau bọc giá trị của biến trong <external_data>.
 * Lần nhiễm cuối ghi ở `taint_seq` (seq của bước): cập nhật cả khi đã nhiễm, vì thẻ duyệt chỉ hợp lệ khi nằm sau lần nhận dữ liệu ngoài cuối.
 */
export async function taintRun(ctx: { tx: Tx; run: { id: string; tainted: boolean; taintSeq?: number | null }; stepRun: { seq: number } }): Promise<void> {
  const seq = ctx.stepRun.seq
  if (ctx.run.tainted && ctx.run.taintSeq === seq) return
  await ctx.tx.update(schema.workflowRun).set({ tainted: true, taintSeq: seq }).where(eq(schema.workflowRun.id, ctx.run.id))
  ctx.run.tainted = true
  ctx.run.taintSeq = seq
}
