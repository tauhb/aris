// NC24: khoá tham số của thao tác ghi qua kết nối theo thẻ duyệt (R1-R5). Task 11 (bước connector.call) gọi `approvedFor` trước mỗi lời gọi ghi.
import { createHash } from 'node:crypto'
import { and, desc, eq } from 'drizzle-orm'
import { approvalBindings, approvalOfStep, canonOf, readStepState, schema, stepRunsOf, writeStepState, type Tx } from '@aris/db'
import { gatePorts, idsToNames, regionsOf, sideEffectOf, STEP_CONFIG, varsIn, virtualEdgesOf, type Graph } from '@aris/contracts/workflows'
import type { StepCtx } from './types.ts'
import { valueOf as refValue, resolveText, VarMissing } from './vars.ts'
import { readGrants, type Grants } from './grants.ts'

export type Via = { kind: 'mine' } | { kind: 'shared'; connectionId: string }
type Scope = { outputs: Map<string, unknown>; runVars: Record<string, string> }
type Call = { connectorId: string; via: Via; op: string; args: unknown }

export interface Binding {
  stepId: string
  /** Băm cả lời gọi; null khi có tham số chưa giải được lúc mở thẻ (bị chặn) hoặc có tham số của chính thẻ (`usesSelf`). */
  hash: string | null
  usesSelf: boolean
  view: {
    step: string; source: string; op: string; via: 'mine' | 'shared'
    args: Array<{ name: string; value: string | null; type?: 'string' | 'number' | 'boolean' | 'null' | 'array' | 'object' }>
    /** Có bước đọc dữ liệu ngoài sau thẻ trên đường tới bước ghi này (I4). */
    blocked?: string
  }
  /** Băm connectorId + via + op. */
  fixed?: string
  /** Băm từng tham số đã giải được lúc mở thẻ (không gồm tham số của chính thẻ). */
  argHashes?: Record<string, string>
  /** Tham số chỉ dùng biến của chính thẻ: băm mẫu gốc; giá trị giải lại lúc gọi từ đầu ra của thẻ. */
  selfArgs?: Record<string, string>
}

/** Lỗi ép kiểu tham số theo schema. Lời không chứa giá trị. */
export class ArgError extends Error {
  readonly code = 'INVALID_VALUE'
}

export const canon = canonOf
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(canon(v)) ?? 'null').digest('hex')

/** R4: SHA-256 của JSON chuẩn hoá (khoá sắp xếp) gồm connectorId, via, op, args. */
export function argsHash(c: Call): string { return sha({ connectorId: c.connectorId, via: c.via, op: c.op, args: c.args }) }
const fixedHash = (c: Call) => sha({ connectorId: c.connectorId, via: c.via, op: c.op })

function leaf(v: unknown, scope: Scope): unknown {
  if (typeof v === 'string') {
    const refs = varsIn(v)
    if (!refs.length) return v
    if (refs.length === 1 && v.trim() === refs[0]!.raw) {
      const value = refValue(refs[0]!, scope)
      if (value === null || value === undefined) throw new VarMissing(refs[0]!.raw)
      return value
    }
    return resolveText(v, scope)
  }
  if (Array.isArray(v)) return v.map((x) => leaf(x, scope))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, leaf(x, scope)])) // khoá không bao giờ thay biến
  return v
}

/** R5: giải biến ở lá chuỗi của cây tham số. Lá chỉ gồm đúng một biến giữ kiểu gốc, còn lại thành chữ. Biến thiếu: VarMissing. Task 11 băm và gửi đúng giá trị này. */
export function resolveCallArgs(args: Record<string, unknown>, scope: Scope): Record<string, unknown> {
  return leaf(args, scope) as Record<string, unknown>
}

const DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/
/** Số thập phân sạch (không dấu +, không .5, không 1e3, không số 0 đầu); nguyên phải an toàn; thập phân tối đa 15 chữ số có nghĩa để giá trị không bị làm tròn. */
function parseNumber(v: string, integer: boolean): number | null {
  const t = v.trim()
  if (!DECIMAL.test(t)) return null
  const n = Number(t)
  if (!Number.isFinite(n)) return null
  if (!t.includes('.')) return Number.isSafeInteger(n) ? n : null
  if (t.replace(/^-/, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length > 15) return null
  return integer && !Number.isInteger(n) ? null : n
}
/** N1: chuỗi vào object/array chỉ nhận khi parse rồi stringify lại ra đúng chuỗi (loại khoá trùng, số lớn mất độ chính xác, dạng không gọn). */
const jsonOf = (v: string): unknown => { try { const j = JSON.parse(v); return JSON.stringify(j) === v ? j : undefined } catch { return undefined } }

/** R5: ép tham số cấp trên theo `properties[tên].type` của schema (chuỗi → đúng/sai, số, object, array, null). Ép không được: ArgError INVALID_VALUE (lời không chứa giá trị). Áp sau `resolveCallArgs`, lúc gửi. */
export function coerceArgs(args: Record<string, unknown>, schema: { properties?: Record<string, { type?: string | string[] }> } | null | undefined): Record<string, unknown> {
  const props = schema?.properties
  if (!props) return args
  const out: Record<string, unknown> = { ...args }
  for (const [k, v] of Object.entries(args)) {
    if (typeof v !== 'string') continue
    const ts = ([] as string[]).concat(props[k]?.type ?? [])
    if (!ts.length || ts.includes('string')) continue
    const t = v.trim()
    if (ts.includes('boolean') && (t.toLowerCase() === 'true' || t.toLowerCase() === 'false')) { out[k] = t.toLowerCase() === 'true'; continue }
    if (ts.includes('number') || ts.includes('integer')) {
      const n = parseNumber(v, !ts.includes('number'))
      if (n !== null) { out[k] = n; continue }
    }
    if (ts.includes('null') && t === 'null') { out[k] = null; continue }
    const j = ts.includes('object') || ts.includes('array') ? jsonOf(t) : undefined
    if (ts.includes('object') && j && typeof j === 'object' && !Array.isArray(j)) { out[k] = j; continue }
    if (ts.includes('array') && Array.isArray(j)) { out[k] = j; continue }
    const what = ts.length === 1 && ts[0] === 'boolean' ? 'đúng/sai' : ts.every((x) => x === 'number' || x === 'integer') ? 'số' : 'đúng kiểu'
    throw new ArgError(`Tham số "${k}" không phải ${what} như thao tác yêu cầu`)
  }
  return out
}

const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))
const typeOf = (v: unknown): NonNullable<Binding['view']['args'][number]['type']> => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : (typeof v as 'string' | 'number' | 'boolean'))
/** Đổi mã bước thành tên chỉ ở lá chuỗi (không qua JSON thô nên tên có dấu nháy, gạch chéo không phá cấu trúc). */
const namesIn = (graph: Graph, v: unknown): unknown => typeof v === 'string' ? idsToNames(graph, v) : Array.isArray(v) ? v.map((x) => namesIn(graph, x))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, namesIn(graph, x)])) : v
const EXTERNAL = new Set(['table.read', 'connector.call', 'wait.email', 'wait.link'])
function stringLeaves(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) v.forEach((x) => stringLeaves(x, out))
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => stringLeaves(x, out))
  return out
}

/**
 * Bước ghi (connector.call không phải đọc) tới được sau thẻ qua cổng cho phép mà không qua thẻ duyệt khác, kèm tham số thật lúc mở thẻ (R1).
 * Tham số cần bước sau thẻ, hoặc trộn biến của thẻ với biến khác, chưa có lúc duyệt: `value` null và bước bị chặn lúc chạy.
 */
/** Vùng sau thẻ: bước tới được từ thẻ qua cổng cho phép mà không qua thẻ duyệt khác (thẻ khác có trong vùng nhưng không đi tiếp), kèm cổng cho phép. Thẻ không có: null. */
export function afterCard(graph: Graph, approvalStepId: string): { seen: Set<string>; allow: string[] } | null {
  const byId = new Map(graph.steps.map((s) => [s.id, s]))
  const apr = byId.get(approvalStepId)
  if (!apr) return null
  const cfg = STEP_CONFIG['wait.approval'].safeParse(apr.config)
  const allow = cfg.success ? gatePorts(cfg.data.choices) : ['approve']
  const seen = new Set<string>([approvalStepId])
  const stack = [approvalStepId]
  // NC25: đi trên đồ ảo (cổng hở trong nhánh Song song đi thẳng Gộp), như kiểm đồ.
  const edges = virtualEdgesOf(graph)
  // NC25: thẻ nằm trong một nhánh Song song chỉ phủ bước cùng nhánh; vùng dừng ở Gộp, không lan sang sau Gộp (cùng luật isGate/home của kiểm đồ).
  const branchOf = new Map<string, string>()
  for (const r of regionsOf(graph).regions) for (const b of r.branches) for (const x of b.steps) branchOf.set(x, `${r.parallelId}\u0000${b.key}`)
  const home = branchOf.get(approvalStepId)
  while (stack.length) {
    const n = stack.pop()!
    for (const e of edges) {
      if (e.from !== n || seen.has(e.to) || (n === approvalStepId && !allow.includes(e.port))) continue
      const to = byId.get(e.to)
      if (!to || (home !== undefined && branchOf.get(e.to) !== home)) continue
      seen.add(e.to)
      if (to.kind !== 'wait.approval') stack.push(e.to)
    }
  }
  return { seen, allow }
}

export function bindingsFor(p: { graph: Graph; approvalStepId: string; outputs: Map<string, unknown>; runVars: Record<string, string> }): Binding[] {
  const { graph, approvalStepId } = p
  const area = afterCard(graph, approvalStepId)
  if (!area) return []
  const { seen, allow } = area
  // Đường từ thẻ trong vùng `seen` (không qua thẻ khác): để biết bước đọc ngoài nằm trên đường tới bước ghi.
  const edges = virtualEdgesOf(graph)
  const next = (id: string, skip?: string) => edges.filter((e) => e.from === id && seen.has(e.to) && e.to !== skip && (id !== approvalStepId || allow.includes(e.port))).map((e) => e.to)
  const reach = (from: string[], banned: Set<string>): Set<string> => {
    const r = new Set<string>(); const st = from.filter((x) => !banned.has(x))
    while (st.length) { const n = st.pop()!; if (r.has(n)) continue; r.add(n); for (const t of next(n)) if (!banned.has(t)) st.push(t) }
    return r
  }
  const exts = graph.steps.filter((x) => seen.has(x.id) && x.id !== approvalStepId && EXTERNAL.has(x.kind)).map((x) => x.id)
  const blockedOf = (w: string): string | undefined => {
    const hit = exts.filter((e) => e !== w && reach(next(approvalStepId), new Set()).has(e) && reach([e], new Set()).has(w))
    if (!hit.length) return undefined
    const without = reach(next(approvalStepId), new Set(exts.filter((e) => e !== w)))
    return without.has(w) ? 'Có thể bị chặn: một số đường tới thao tác này có bước đọc dữ liệu ngoài sau thẻ duyệt' : 'Sẽ bị chặn vì có bước đọc dữ liệu ngoài sau thẻ duyệt'
  }
  const scope: Scope = { outputs: p.outputs, runVars: p.runVars }
  const out: Binding[] = []
  for (const s of graph.steps) {
    if (!seen.has(s.id) || s.id === approvalStepId || s.kind !== 'connector.call' || !sideEffectOf(s)) continue
    const c = STEP_CONFIG['connector.call'].safeParse(s.config)
    if (!c.success) continue
    const { connectorId, via, op, args } = c.data
    const view: Binding['view'] = { step: s.name, source: connectorId, op, via: via.kind === 'shared' ? 'shared' : 'mine', args: [] }
    const blocked = blockedOf(s.id)
    if (blocked) view.blocked = blocked
    const argHashes: Record<string, string> = {}
    const selfArgs: Record<string, string> = {}
    const resolved: Record<string, unknown> = {}
    let unresolved = false
    for (const [name, raw] of Object.entries(args)) {
      const refs = stringLeaves(raw).flatMap((t) => varsIn(t))
      if (refs.some((r) => r.stepId === approvalStepId)) {
        if (refs.every((r) => r.stepId === approvalStepId || r.stepId === 'run')) {
          selfArgs[name] = sha(raw)
          view.args.push({ name, value: show(namesIn(graph, raw)), type: typeOf(raw) })
        } else { unresolved = true; view.args.push({ name, value: null }) }
        continue
      }
      try {
        const v = resolveCallArgs({ [name]: raw }, scope)[name]
        resolved[name] = v; argHashes[name] = sha(v); view.args.push({ name, value: show(v), type: typeOf(v) })
      } catch (e) {
        if (!(e instanceof VarMissing)) throw e
        unresolved = true; view.args.push({ name, value: null })
      }
    }
    const usesSelf = !unresolved && Object.keys(selfArgs).length > 0
    const call = { connectorId, via, op, args: resolved }
    out.push({ stepId: s.id, usesSelf, view, fixed: fixedHash(call), argHashes, selfArgs, hash: unresolved || usesSelf ? null : argsHash(call) })
  }
  return out
}

export type Approved = { ok: true } | { ok: false; why: string }
const no = (why: string): Approved => ({ ok: false, why })
type StepRow = Awaited<ReturnType<typeof stepRunsOf>>[number]
type Card = NonNullable<Awaited<ReturnType<typeof approvalOfStep>>>

/** Thẻ duyệt đã xong mới nhất (theo seq) của lần chạy mà từ đó tới được bước `stepId` trên đồ. */
export function latestCard(graph: Graph, rows: StepRow[], stepId: string): StepRow | undefined {
  const edges = virtualEdgesOf(graph)
  const reaches = (from: string): boolean => {
    const seen = new Set([from]); const st = [from]
    while (st.length) { const n = st.pop()!; if (n === stepId) return true; for (const e of edges) if (e.from === n && !seen.has(e.to)) { seen.add(e.to); st.push(e.to) } }
    return false
  }
  return rows.filter((r) => r.status === 'succeeded' && graph.steps.find((x) => x.id === r.stepId)?.kind === 'wait.approval' && reaches(r.stepId)).sort((a, b) => b.seq - a.seq)[0]
}

/** Thẻ đã quyết cho đi tiếp và người quyết còn là người được duyệt trong space: null; không thì lý do (không chứa giá trị khách). */
export async function cardProblem(tx: Tx, card: Card | null): Promise<string | null> {
  if (!card?.decision) return 'Thẻ duyệt gần nhất chưa có người quyết hoặc đã hết hạn'
  if (!gatePorts(card.choices).includes(card.decision)) return 'Người duyệt đã chọn một lựa chọn không cho phép đi tiếp (từ chối)'
  const by = card.decidedBy
  const [member] = by && card.approvers.includes(by)
    ? await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, card.spaceId), eq(schema.spaceMember.userId, by)))
    : []
  return member ? null : 'Người duyệt không còn là người được duyệt trong space'
}

/** Lời gọi `call` của bước đang chạy có đúng bản thẻ `sr` đã khoá không (thẻ đã được kiểm còn hiệu lực và nằm sau lần nhiễm cuối). */
async function checkCard(ctx: StepCtx, sr: StepRow, call: Call): Promise<Approved> {
  const card = await approvalOfStep(ctx.tx, ctx.master, sr.id)
  const out = sr.outputData as { expired?: boolean } | null
  if (!card?.decision || out?.expired !== false) return no('Thẻ duyệt gần nhất chưa có người quyết hoặc đã hết hạn')
  const why = await cardProblem(ctx.tx, card)
  if (why) return no(why)
  const bs = await approvalBindings<Binding>(ctx.tx, ctx.master, sr.id)
  if (!bs) return no('Thẻ duyệt này không ghi lại tham số của thao tác (thẻ cũ), cần duyệt lại')
  const b = bs.find((x) => x.stepId === ctx.step.id)
  if (!b) return no('Thẻ duyệt gần nhất không bao gồm thao tác ghi này')
  const changed = no('Tham số của thao tác khác với bản đã duyệt, cần duyệt lại')
  if (b.hash !== null) return argsHash(call) === b.hash ? { ok: true } : changed
  if (!b.usesSelf) return no('Có tham số chỉ biết sau lúc duyệt (chưa có lúc duyệt) nên thao tác ghi bị chặn')
  // Có tham số của chính thẻ: phần còn lại so theo băm từng tham số, phần của thẻ giải lại từ đầu ra của thẻ.
  const cur = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>
  const argHashes = b.argHashes ?? {}
  const selfArgs = b.selfArgs ?? {}
  if (b.fixed !== fixedHash(call)) return changed
  const keys = Object.keys(cur).filter((k) => cur[k] !== undefined)
  if (keys.length !== Object.keys(argHashes).length + Object.keys(selfArgs).length) return changed
  const rawArgs = ((ctx.step.config as { args?: Record<string, unknown> } | null)?.args ?? {}) as Record<string, unknown>
  const scope: Scope = { outputs: new Map([[sr.stepId, sr.outputData]]), runVars: ctx.runVars }
  for (const k of keys) {
    if (k in argHashes) { if (sha(cur[k]) !== argHashes[k]) return changed; continue }
    if (!(k in selfArgs) || sha(rawArgs[k]) !== selfArgs[k]) return changed
    try {
      if (sha(resolveCallArgs({ [k]: rawArgs[k] }, scope)[k]) !== sha(cur[k])) return changed
    } catch { return changed }
  }
  return { ok: true }
}

/** Thẻ của lần chạy cha (nhánh): dòng bước thẻ kèm đầu ra. */
async function parentCardRow(ctx: StepCtx, stepRunId: string): Promise<StepRow | undefined> {
  if (!ctx.run.parentRunId) return undefined
  const [up] = await ctx.tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, ctx.run.parentRunId))
  return up ? (await stepRunsOf(ctx.tx, ctx.master, up)).find((r) => r.id === stepRunId) : undefined
}

/** Giấy phép chỉ hiệu lực khi thẻ cấp nó vẫn là lần thành công mới nhất của bước thẻ trong lần chạy của thẻ (như NC24 chỉ thẻ mới nhất). */
async function isLatestCard(ctx: StepCtx, stepRunId: string): Promise<boolean> {
  const t = schema.workflowStepRun
  const [card] = await ctx.tx.select({ runId: t.runId, stepId: t.stepId }).from(t).where(eq(t.id, stepRunId))
  if (!card) return false
  const [last] = await ctx.tx.select({ id: t.id }).from(t)
    .where(and(eq(t.runId, card.runId), eq(t.stepId, card.stepId), eq(t.status, 'succeeded'))).orderBy(desc(t.seq)).limit(1)
  return last?.id === stepRunId
}

/**
 * NC25 giấy phép (spec 8): lần chạy con chưa tự nhận dữ liệu ngoài dùng giấy phép của thẻ ở trên: lời gọi khớp băm của đúng bước và thẻ đó còn hiệu lực
 * (người duyệt còn trong space), hoặc (nhánh) một thẻ của cha còn hiệu lực khoá đúng lời gọi. Giấy phép không đọc được (bị sửa, AAD sai): chặn, không gọi.
 * Trả null khi không có giấy phép nào dùng được (đi tiếp luật thẻ trong chính lần chạy).
 */
async function grantFor(ctx: StepCtx, call: Call): Promise<{ gate: string } | Approved | null> {
  let g: Grants | null
  try { g = await readGrants(ctx.tx, ctx.master, ctx.run) } catch { return no('Giấy phép duyệt của lần chạy này không đọc được (có thể đã bị sửa), không gọi') }
  if (!g) return null
  let why: string | null = null
  const h = argsHash(call)
  for (const x of g.items) {
    if (x.stepPath !== ctx.step.id || x.hash !== h) continue
    why = await cardProblem(ctx.tx, await approvalOfStep(ctx.tx, ctx.master, x.approvalStepRunId))
    if (!why && !(await isLatestCard(ctx, x.approvalStepRunId))) why = 'Thẻ duyệt của giấy phép này đã có lần duyệt mới hơn, cần duyệt lại'
    if (!why) return { gate: 'grant' }
  }
  // Thẻ của cha (nhánh): thẻ không còn hiệu lực thì chặn; thẻ còn hiệu lực nhưng không khoá lời gọi này thì đi tiếp luật thẻ trong chính lần chạy.
  for (const id of g.cards) {
    const sr = await parentCardRow(ctx, id)
    if (!sr) continue
    const bad = await cardProblem(ctx.tx, await approvalOfStep(ctx.tx, ctx.master, id))
    if (bad) { why = bad; continue }
    if ((await checkCard(ctx, sr, call)).ok) return { gate: id }
  }
  return why ? no(why) : null
}

/**
 * Cửa duyệt của lời gọi ghi (spec 6). `call.args` là giá trị `resolveCallArgs` trả (trước `coerceArgs`), đúng cái sẽ gửi.
 * Lần chạy không nhiễm, hoặc chạy thử: ok. Nhiễm: cần thẻ duyệt mới nhất đã có người cho phép sau lần nhiễm cuối, tham số khớp bản đã duyệt.
 * NC25: lần chạy con mà nhiễm chỉ do thừa hưởng (`taint_seq` 0) dùng giấy phép của thẻ ở trên (`grantFor`) trước.
 * Lời `why` không chứa giá trị của khách.
 */
export async function approvedFor(ctx: StepCtx, call: Call): Promise<Approved> {
  if (ctx.run.mode === 'test') return { ok: true }
  /** Ghi lại cửa mà dòng này đã qua: lần thử lại dựa vào đó để biết lần nhiễm cuối là của chính lời gọi này (R6). */
  const pass = async (gate: string): Promise<Approved> => {
    if (!sideEffectOf(ctx.step)) return { ok: true } // bước đọc không có state.gate (không bao giờ hỏi cửa duyệt)
    const old = await readStepState<Record<string, unknown>>(ctx.tx, ctx.master, ctx.stepRun)
    await writeStepState(ctx.tx, ctx.master, ctx.stepRun, { ...(old && typeof old === 'object' ? old : {}), gate })
    return { ok: true }
  }
  if (!ctx.run.tainted) return pass('clean')
  const all = await stepRunsOf(ctx.tx, ctx.master, ctx.run)
  // R6: lần nhiễm cuối là dòng trước (seq nhỏ hơn, chưa thành công) của chính bước này đã qua đúng cửa này: không phải nhiễm mới. 'clean': lần đó chạy khi chưa nhiễm.
  const tr = all.find((r) => r.seq === ctx.run.taintSeq)
  const prior = tr && tr.stepId === ctx.step.id && tr.seq < ctx.stepRun.seq && tr.status !== 'succeeded'
    ? (await readStepState<{ gate?: string }>(ctx.tx, ctx.master, tr))?.gate : undefined
  if (prior === 'clean') return pass('clean')
  // Con chưa tự nhận dữ liệu ngoài, hoặc lần nhiễm cuối là chính lời gọi này đã qua giấy phép (thử lại an toàn).
  if (ctx.run.parentRunId && (ctx.run.taintSeq === 0 || prior === 'grant' || (ctx.run.childKind === 'branch' && prior !== undefined))) {
    const g = await grantFor(ctx, call)
    if (g && 'gate' in g) return pass(g.gate)
    if (g) return g
  }
  const sr = latestCard(ctx.graph, all, ctx.step.id)
  if (!sr) return no('Lần chạy này đã nhận dữ liệu từ bên ngoài nên thao tác ghi cần một bước Chờ duyệt đã được duyệt trước đó')
  const exempt = prior !== undefined && prior === sr.id
  if (sr.seq <= (ctx.run.taintSeq ?? 0) && !exempt) return no('Lần chạy nhận thêm dữ liệu từ bên ngoài sau lần duyệt gần nhất, cần duyệt lại')
  const r = await checkCard(ctx, sr, call)
  return r.ok ? pass(sr.id) : r
}
