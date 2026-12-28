// NC25 (spec 8): giấy phép của thẻ duyệt ở lần chạy cha cho thao tác ghi qua kết nối trong lần chạy con.
// Lúc mở thẻ: tính sẵn lời gọi ghi của con (Gọi: một lần; Lặp sau thẻ duyệt lô: từng dòng), người duyệt thấy đúng tham số đó.
// Lúc tạo con: con nhận giấy phép (niêm, AAD riêng của con) của đúng dòng/bước; con chỉ ghi được khi lời gọi khớp băm và chưa nhận thêm dữ liệu ngoài.
// Lời lỗi và lý do chặn không chứa giá trị của khách.
import { eq } from 'drizzle-orm'
import { approvalBindings, approvalItems, approvalOfStep, openData, schema, stepRunsOf, wfAad, wfKey, type RunRow, type Tx } from '@aris/db'
import { batchCardOf, GRANT_BLOCKED, grantPlan, ITEM_VAR, STEP_CONFIG, triggerOf, type Graph, type Step } from '@aris/contracts/workflows'
import { afterCard, argsHash, cardProblem, latestCard, resolveCallArgs, type Binding } from './approval-binding.ts'
import { childInput, childTarget, fieldsOf } from './steps/flow-call.ts'
import type { StepCtx } from './types.ts'
import { VarMissing } from './vars.ts'

/** `stepPath`: mã bước trong con; con của con: `<bước Gọi trong con>/<bước ghi trong cháu>`. */
export interface Grant { stepPath: string; hash: string; approvalStepRunId: string }
/** `clean`: cha sạch lúc tạo con (không cần giấy phép); `items`: giấy phép theo băm; `cards`: thẻ của cha còn hiệu lực cho nhánh (cùng đồ). */
export interface Grants { clean: boolean; items: Grant[]; cards: string[] }

/** Một lời gọi ghi của cây con tính sẵn lúc mở thẻ, gắn với bước Gọi/Lặp `stepId` ở đồ có thẻ và đúng bản con. Thiếu `grant`: bị chặn (xem `view.blocked`). */
export interface ChildEntry { stepId: string; hash: null; usesSelf: false; view: Binding['view']; child: { versionId: string; grant?: Grant } }

type Scope = { outputs: Map<string, unknown>; runVars: Record<string, string> }
type Version = { graph: Graph; name: string; children: Record<string, string> | null }

async function readVersion(tx: Tx, id: string): Promise<Version | null> {
  const [v] = await tx.select({ graph: schema.workflowVersion.graph, children: schema.workflowVersion.children, name: schema.workflow.name })
    .from(schema.workflowVersion).innerJoin(schema.workflow, eq(schema.workflow.id, schema.workflowVersion.workflowId)).where(eq(schema.workflowVersion.id, id))
  return v ? { graph: v.graph, name: v.name, children: (v.children as Record<string, string> | null) ?? null } : null
}

const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))
const typeOf = (v: unknown): NonNullable<Binding['view']['args'][number]['type']> => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : (typeof v as 'string' | 'number' | 'boolean'))
const MAX_DEPTH = 5

/**
 * Lời gọi ghi lộ ra của cây con từ bản `v` khi con nhận đầu vào `input` (`undefined`: đầu vào chưa tính được, mọi lời gọi bị chặn với lý do `blocked`).
 * Chỉ biến của kích hoạt Được gọi được giải (biến run, bước khác trong con: chưa có lúc duyệt). Giấy phép đi tiếp qua bước Gọi trong con (`prefix`).
 */
async function planChild(tx: Tx, v: Version, input: unknown, o: { item: boolean; prefix: string; card: string; blocked?: string; depth: number }): Promise<Array<{ view: Binding['view']; grant?: Grant }>> {
  const trig = triggerOf(v.graph)
  if (!trig || o.depth > MAX_DEPTH) return []
  const scope: Scope = { outputs: new Map(input === undefined ? [] : [[trig.id, input]]), runVars: {} }
  const out: Array<{ view: Binding['view']; grant?: Grant }> = []
  for (const p of grantPlan(v.graph, { item: o.item })) {
    const blocked = o.blocked ?? p.blocked
    if (p.kind === 'write') { out.push(writeOf(p.step, scope, v.name, `${o.prefix}${p.step.id}`, o.card, blocked)); continue }
    const next = v.children?.[p.step.id]
    const nv = next ? await readVersion(tx, next) : null
    if (!nv) continue // không có bản ghim: bước Gọi/Lặp lỗi lúc chạy, không có gì để ghi
    let sub: unknown
    let why = blocked
    if (!why && p.kind === 'call') {
      const r = childInput(fieldsOf(nv.graph), ((p.step.config as { inputs?: Record<string, unknown> } | null)?.inputs ?? {}), scope)
      if (r.ok) sub = r.value; else why = GRANT_BLOCKED.vars
    }
    out.push(...await planChild(tx, nv, sub, { item: false, prefix: `${o.prefix}${p.step.id}/`, card: o.card, depth: o.depth + 1, ...(why ? { blocked: why } : {}) }))
  }
  return out
}

/** Một lời gọi ghi tính sẵn: hiện tham số (giải được) cho người duyệt; giải được hết và không bị chặn thì có giấy phép theo băm. */
function writeOf(step: Step, scope: Scope, childName: string, stepPath: string, card: string, blocked: string | undefined): { view: Binding['view']; grant?: Grant } {
  const c = STEP_CONFIG['connector.call'].safeParse(step.config)
  const view: Binding['view'] = { step: `${childName} › ${step.name}`, source: c.success ? c.data.connectorId : '', op: c.success ? c.data.op : '', via: c.success && c.data.via.kind === 'shared' ? 'shared' : 'mine', args: [] }
  if (!c.success) return { view: { ...view, blocked: GRANT_BLOCKED.vars } }
  const resolved: Record<string, unknown> = {}
  let missing = false
  for (const [name, raw] of Object.entries(c.data.args)) {
    try {
      const val = resolveCallArgs({ [name]: raw }, scope)[name]
      resolved[name] = val; view.args.push({ name, value: show(val), type: typeOf(val) })
    } catch (e) {
      if (!(e instanceof VarMissing)) throw e
      missing = true; view.args.push({ name, value: null })
    }
  }
  const why = blocked ?? (missing ? GRANT_BLOCKED.vars : undefined)
  if (why) return { view: { ...view, blocked: why } }
  return { view, grant: { stepPath, hash: argsHash({ connectorId: c.data.connectorId, via: c.data.via, op: c.data.op, args: resolved }), approvalStepRunId: card } }
}

const entries = (stepId: string, versionId: string, xs: Array<{ view: Binding['view']; grant?: Grant }>): ChildEntry[] =>
  xs.map((x) => ({ stepId, hash: null, usesSelf: false, view: x.view, child: { versionId, ...(x.grant ? { grant: x.grant } : {}) } }))

/**
 * Lời gọi ghi của con cho từng dòng của thẻ duyệt lô đi vào bước Lặp `eachStep` (ô danh sách là `{{Thẻ.items}}`): đầu vào của con tính như bước Lặp
 * (ô nhập với `{{Phần tử…}}` là dòng, biến của cha lấy đầu ra lúc mở thẻ); `index` chưa biết lúc duyệt (chỉ biết sau khi bỏ dòng) nên không giải.
 */
export async function batchBindings(p: { parent: StepCtx; eachStep: Step; child: { graph: Graph; versionId: string }; items: unknown[] }): Promise<Array<{ index: number; view: Binding['view'][]; grants: Grant[]; blocked?: string }>> {
  return (await batchEntries(p)).map((xs, index) => {
    const blocked = xs.find((x) => x.view.blocked)?.view.blocked
    return { index, view: xs.map((x) => x.view), grants: xs.flatMap((x) => (x.child.grant ? [x.child.grant] : [])), ...(blocked ? { blocked } : {}) }
  })
}

async function batchEntries(p: { parent: StepCtx; eachStep: Step; child: { graph: Graph; versionId: string }; items: unknown[] }): Promise<ChildEntry[][]> {
  const { parent: ctx, eachStep } = p
  const v = await readVersion(ctx.tx, p.child.versionId)
  if (!v) return p.items.map(() => [])
  const fields = fieldsOf(p.child.graph)
  const inputs = ((eachStep.config as { inputs?: Record<string, unknown> } | null)?.inputs ?? {})
  const outputs = new Map(ctx.outputs)
  const scope: Scope = { outputs, runVars: ctx.runVars }
  const rows: ChildEntry[][] = []
  for (const row of p.items) {
    outputs.set(ITEM_VAR, row)
    const r = childInput(fields, inputs, scope)
    const input = r.ok ? { ...r.value, item: row } : undefined
    rows.push(entries(eachStep.id, p.child.versionId, await planChild(ctx.tx, { ...v, graph: p.child.graph }, input, { item: true, prefix: '', card: ctx.stepRun.id, depth: 1, ...(r.ok ? {} : { blocked: GRANT_BLOCKED.vars }) })))
  }
  return rows
}

/**
 * Lúc mở thẻ (bước Chờ duyệt `ctx`): lời gọi ghi trong con của các bước Gọi/Lặp sau thẻ (qua cổng cho phép, không qua thẻ khác).
 * `calls`: của bước Gọi, đầu vào tính bằng đầu ra lúc mở thẻ (lưu cùng `bindings` của thẻ). `rows`: thẻ duyệt lô, từng dòng cho bước Lặp dùng `{{Thẻ.items}}`.
 * Bước Gọi/Lặp mà con tắt hoặc chưa ghim: bỏ qua (bước đó lỗi lúc chạy).
 */
export async function childBindingsFor(ctx: StepCtx, rows: unknown[] | null): Promise<{ calls: ChildEntry[]; rows: ChildEntry[][] | null }> {
  const area = afterCard(ctx.graph, ctx.step.id)
  const calls: ChildEntry[] = []
  const perRow: ChildEntry[][] | null = rows ? rows.map(() => []) : null
  if (!area) return { calls, rows: perRow }
  for (const s of ctx.graph.steps) {
    if (!area.seen.has(s.id) || s.id === ctx.step.id || (s.kind !== 'flow.call' && s.kind !== 'flow.each')) continue
    const wid = (s.config as { workflowId?: unknown } | null)?.workflowId
    if (typeof wid !== 'string') continue
    if (s.kind === 'flow.each') {
      if (!perRow || batchCardOf(ctx.graph, s)?.id !== ctx.step.id) continue
      const t = await childTarget(ctx, s.id, wid)
      if (!t.ok) continue
      const es = await batchEntries({ parent: ctx, eachStep: s, child: t, items: rows! })
      es.forEach((xs, i) => perRow[i]!.push(...xs))
      continue
    }
    const t = await childTarget(ctx, s.id, wid)
    if (!t.ok) continue
    const v = await readVersion(ctx.tx, t.versionId)
    if (!v) continue
    const r = childInput(fieldsOf(t.graph), ((s.config as { inputs?: Record<string, unknown> } | null)?.inputs ?? {}), { outputs: ctx.outputs, runVars: ctx.runVars })
    calls.push(...entries(s.id, t.versionId, await planChild(ctx.tx, { ...v, graph: t.graph }, r.ok ? r.value : undefined, { item: false, prefix: '', card: ctx.stepRun.id, depth: 1, ...(r.ok ? {} : { blocked: GRANT_BLOCKED.vars }) })))
  }
  return { calls, rows: perRow }
}

/** Giấy phép của lần chạy (giải mã bằng AAD của chính lần chạy); không có: null. Bị sửa hoặc hỏng: ném. */
export async function readGrants(tx: Tx, master: Buffer, run: RunRow): Promise<Grants | null> {
  if (run.grants == null) return null
  const g = openData<Grants>(await wfKey(tx, master, run.spaceId), run.grants, wfAad.grants(run.id, run.spaceId))
  if (!g || typeof g !== 'object' || typeof g.clean !== 'boolean' || !Array.isArray(g.items) || !Array.isArray(g.cards)) throw new Error('Giấy phép của lần chạy hỏng')
  return g
}

const isEntry = (b: unknown): b is ChildEntry => !!b && typeof b === 'object' && 'child' in b && !!(b as ChildEntry).child

/**
 * Giấy phép cho các con sắp tạo của bước `ctx` (Gọi: `call`; Lặp: `item`, theo chỉ số trong danh sách; Song song: `branch`), một phần tử mỗi chỉ số.
 * Cha sạch: `clean`, không giấy phép. Cha nhiễm: từ thẻ còn hiệu lực sau lần nhiễm cuối của cha (Lặp: thẻ duyệt lô của ô danh sách, dòng thứ
 * `picked[index]`; Gọi: thẻ gần nhất phía trước; nhánh: chính thẻ đó), và (con chưa tự nhận dữ liệu ngoài) giấy phép của chính lần chạy đi tiếp xuống.
 * Bản con khác bản đã tính lúc mở thẻ thì không cấp.
 */
export async function grantsForChildren(ctx: StepCtx, p: { kind: 'call' | 'item' | 'branch'; versionId?: string; count: number }): Promise<Grants[]> {
  const fresh = (clean: boolean): Grants[] => Array.from({ length: p.count }, () => ({ clean, items: [], cards: [] }))
  if (!ctx.run.tainted) return fresh(true)
  const out = fresh(false)
  const taintSeq = ctx.run.taintSeq ?? 0
  if (ctx.run.parentRunId && taintSeq === 0 && p.kind !== 'item') {
    let mine: Grants | null = null
    try { mine = await readGrants(ctx.tx, ctx.master, ctx.run) } catch { /* hỏng: không đi tiếp; bước ghi của chính lần chạy cũng bị chặn */ }
    if (mine) {
      const pre = `${ctx.step.id}/`
      for (const o of out) {
        if (p.kind === 'branch') o.items.push(...mine.items)
        else o.items.push(...mine.items.filter((g) => g.stepPath.startsWith(pre)).map((g) => ({ ...g, stepPath: g.stepPath.slice(pre.length) })))
      }
    }
  }
  const rows = await stepRunsOf(ctx.tx, ctx.master, ctx.run)
  const sr = p.kind === 'item'
    ? (() => { const card = batchCardOf(ctx.graph, ctx.step); return card ? rows.filter((r) => r.stepId === card.id && r.status === 'succeeded').sort((a, b) => b.seq - a.seq)[0] : undefined })()
    : latestCard(ctx.graph, rows, ctx.step.id)
  if (!sr || sr.seq <= taintSeq) return out
  const a = await approvalOfStep(ctx.tx, ctx.master, sr.id)
  if (!a || await cardProblem(ctx.tx, a)) return out
  if (p.kind === 'branch') { for (const o of out) o.cards.push(sr.id); return out }
  const pick = (bs: unknown[] | null | undefined): Grant[] => (bs ?? []).filter(isEntry)
    .filter((b) => b.stepId === ctx.step.id && b.child.versionId === p.versionId && b.child.grant).map((b) => b.child.grant!)
  if (p.kind === 'call') {
    const gs = pick(await approvalBindings(ctx.tx, ctx.master, sr.id))
    for (const o of out) o.items.push(...gs)
    return out
  }
  if (!a.picked) return out
  const items = await approvalItems(ctx.tx, ctx.master, a)
  out.forEach((o, i) => { const row = a.picked![i]; if (row !== undefined) o.items.push(...pick(items?.[row]?.bindings)) })
  return out
}

export async function grantsForChild(ctx: StepCtx, p: { kind: 'call' | 'item' | 'branch'; index: number; versionId?: string }): Promise<Grants> {
  return (await grantsForChildren(ctx, { kind: p.kind, count: p.index + 1, ...(p.versionId ? { versionId: p.versionId } : {}) }))[p.index]!
}

/** Giấy phép đáng lưu cho con: cha sạch hoặc không có gì thì không lưu (cột null). */
export const grantsToStore = (g: Grants): Grants | undefined => (g.clean || (!g.items.length && !g.cards.length) ? undefined : g)
