// NC25: bước "Lặp từng phần tử" (flow.each, spec mục 7). Mỗi phần tử là một lần chạy con `item` chạy bản con đã ghim (T1).
// Danh sách chụp một lần lúc bắt đầu: mọi con được chèn ngay ở `queued` (phần tử nằm trong đầu vào của từng con), con vượt `parallel` bị giữ (`held`)
// và được nhả dần khi con trước kết thúc. Lời lỗi chỉ có tên bước/trường và số đếm, không có giá trị của lần chạy.
import { upgradeLegacyItem } from '@aris/contracts'
import { isDeepStrictEqual } from 'node:util'
import { and, desc, eq, inArray, lt } from 'drizzle-orm'
import { childOutputs, readStepState, runInput, schema, treeHasApproval, type ChildSpec, type RunRow } from '@aris/db'
import { FLOW_ERROR_TEXT, ITEM_VAR, varsIn, WORKFLOW_LIMITS, type StepErrorCode } from '@aris/contracts/workflows'
import { ENDED_RUN } from '../children.ts'
import type { StepCtx, StepHandler, StepResult } from '../types.ts'
import { getPath, taintRun, valueOf, VarMissing } from '../vars.ts'
import { isSqlError } from '../sql-errors.ts'
import { changedError, childInput, childTarget, fieldsOf, UNREADABLE } from './flow-call.ts'
import { grantsForChildren, grantsToStore } from '../grants.ts'

type Cfg = { list: string; workflowId: string; inputs: Record<string, string>; parallel: number; onError: 'continue' | 'stop'; maxItems: number }
type Fail = { error: { code: StepErrorCode; message: string; output?: unknown } }
type Result = { index: number; ok: boolean; output?: unknown; error_code?: string; skipped?: true }
type EachOut = { count: number; ok: number; failed: number; results: Result[]; truncated?: true; tested?: { n: number; of: number } }

/**
 * State của bước (niêm phong): `total` số phần tử; `next` chỉ số (child_index) đầu tiên chưa được chọn nhả, mọi con giữ có chỉ số nhỏ hơn đã được
 * chọn nhả (nhả lại nếu còn giữ: sập trước khi nhả); `list`/`workflowId` cấu hình lúc tạo con; `of` tổng ban đầu khi chạy thử cắt bớt; `revive` con lỗi/bị dừng chờ hồi sinh (chạy lại bước), theo lượt `parallel`.
 */
interface EachState { total: number; next: number; of?: number; revive: string[]; /** Nguồn lúc tạo con (ô danh sách, workflow con): chạy lại bước so với đây, mang qua mọi dòng. */ list?: string; workflowId?: string }

/** Thân có Chờ duyệt (cả con của con) thì tối đa 20 phần tử: duyệt từng cái quá nhiều thẻ, nên gợi ý duyệt cả lô. */
const APPROVAL_MAX = 20
/** Chạy thử chỉ chạy vài phần tử đầu. */
const TEST_ITEMS = 3
/** Đầu ra tối đa (chừa chỗ cho lời lỗi khi đi cổng Lỗi, trong trần 64 KB của dữ liệu bước). */
const OUT_MAX = 60 * 1024

const alive = (k: RunRow) => !ENDED_RUN.includes(k.status)
const skipped = (k: RunRow) => k.status === 'cancelled' && k.held // con giữ bị huỷ (dừng ngay, huỷ cha): chưa chạy
const failed = (k: RunRow) => k.status === 'failed' || (k.status === 'cancelled' && !k.held)
const waitWith = (state: EachState): StepResult => ({ wait: { reason: 'children', dueAt: null, state } })

/** Danh sách cần lặp: ô phải đúng một biến (giữ giá trị gốc). Biến thiếu: VarMissing (VAR_MISSING). Tìm dòng còn dòng chưa lấy (`hasMore`): TOO_MANY_ITEMS. */
function listOf(ctx: StepCtx, raw: string): { ok: true; list: unknown[] } | Fail {
  const refs = varsIn(raw)
  const ref = refs[0]
  if (refs.length !== 1 || raw.trim() !== ref!.raw || ref!.stepId === ITEM_VAR) {
    return { error: { code: 'NOT_A_LIST', message: `Ô danh sách của bước '${ctx.step.name}' phải là đúng một biến trỏ tới danh sách` } }
  }
  const v = valueOf(ref!, { outputs: ctx.outputs, runVars: ctx.runVars })
  if (v === null || v === undefined) throw new VarMissing(ref!.raw)
  if (!Array.isArray(v)) return { error: { code: 'NOT_A_LIST', message: FLOW_ERROR_TEXT.NOT_A_LIST } }
  const src = ctx.graph.steps.find((s) => s.id === ref!.stepId)
  if (src?.kind === 'table.read' && getPath(ctx.outputs.get(src.id), ['hasMore']) === true) {
    return { error: { code: 'TOO_MANY_ITEMS', message: `Bước '${src.name}' còn dòng chưa lấy hết nên không lặp được; hãy lọc bớt hoặc tăng số dòng tối đa của bước đó` } }
  }
  return { ok: true, list: v }
}

/** Mã lỗi của bước lỗi cuối của từng con (một truy vấn). */
async function failCodes(ctx: StepCtx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const S = schema.workflowStepRun
  const rows = await ctx.tx.select({ runId: S.runId, code: S.errorCode }).from(S).where(and(inArray(S.runId, ids), eq(S.status, 'failed'))).orderBy(S.runId, desc(S.seq))
  const out = new Map<string, string>()
  for (const r of rows) if (!out.has(r.runId) && r.code) out.set(r.runId, r.code)
  return out
}

/** Bỏ `output` từ cuối danh sách kết quả tới khi đầu ra vừa OUT_MAX; có bỏ thì `truncated`. */
function fit(out: EachOut): EachOut {
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v))
  if (bytes(out) <= OUT_MAX) return out
  out.truncated = true
  let size = bytes(out)
  for (let i = out.results.length - 1; i >= 0 && size > OUT_MAX; i--) {
    const r = out.results[i]!
    if (!('output' in r)) continue
    const was = bytes(r)
    delete r.output
    size -= was - bytes(r)
  }
  return out
}

/** Mọi con đã kết thúc: ghép kết quả; con tự nhận dữ liệu ngoài thì cha nhiễm từ bước này. */
async function conclude(ctx: StepCtx, kids: RunRow[], st: EachState, stopped: boolean): Promise<StepResult> {
  const codes = await failCodes(ctx, kids.filter(failed).map((k) => k.id))
  const outputs = await childOutputs(ctx.tx, ctx.master, kids.filter((k) => k.status === 'succeeded'))
  const out: EachOut = { count: kids.length, ok: 0, failed: 0, results: [] }
  let taint = false
  for (const k of kids) {
    const index = (k.childIndex ?? 0) + 1
    if (k.status === 'succeeded') {
      out.ok++
      out.results.push({ index, ok: true, output: outputs.get(k.id) ?? {} })
      if (k.tainted && (!ctx.run.tainted || (k.taintSeq ?? 0) > 0)) taint = true
    } else if (skipped(k)) out.results.push({ index, ok: false, skipped: true })
    else { out.failed++; out.results.push({ index, ok: false, error_code: codes.get(k.id) ?? 'CHILD_FAILED' }) }
  }
  if (st.of !== undefined) out.tested = { n: kids.length, of: st.of }
  if (taint) await taintRun(ctx)
  fit(out)
  if (stopped) return { error: { code: 'CHILD_FAILED', message: `${out.failed} trên ${out.count} phần tử lỗi, đã dừng các phần tử còn lại`, output: out } }
  if (out.failed) {
    if (ctx.graph.edges.some((e) => e.from === ctx.step.id && e.port === 'has_errors')) return { port: 'has_errors', output: out }
    return { error: { code: 'CHILD_FAILED', message: `${out.failed} trên ${out.count} phần tử lỗi`, output: out } }
  }
  return { port: 'done', output: out }
}

/**
 * Một lượt điều phối (mọi lần đánh thức và lúc chạy lại bước): đủ `parallel` con chạy cùng lúc. Dừng ngay khi có lỗi (chế độ stop): huỷ con giữ, chờ con đang chạy.
 * Mọi quyết định nằm trong state (ghi cùng giao dịch, dưới khoá cha); việc nhả/huỷ/hồi sinh làm sau commit và lặp lại an toàn nếu bị mất.
 */
async function schedule(ctx: StepCtx, c: Cfg, kids: RunRow[], st0: EachState): Promise<StepResult> {
  const byId = new Map(kids.map((k) => [k.id, k]))
  // Còn chờ hồi sinh: chỉ con còn lỗi/bị dừng (con không còn thì bỏ).
  let rest = st0.revive.filter((id) => { const k = byId.get(id); return !!k && (k.status === 'failed' || k.status === 'cancelled') })
  const waiting = new Set(rest)
  const stopping = c.onError === 'stop' && kids.some((k) => !waiting.has(k.id) && failed(k))
  if (stopping) {
    // Con có chỉ số < next đã được chọn nhả trước khi có lỗi (việc nhả có thể chưa tới): coi là đang chạy, nhả lại, không huỷ.
    // Chỉ huỷ con giữ chưa được chọn. Không thì nhả và huỷ đua nhau, con đã chọn có thể bị huỷ hoặc chạy tuỳ bên nào tới trước.
    const held = kids.filter((k) => k.held && alive(k) && (k.childIndex ?? 0) >= st0.next).map((k) => k.id)
    const again = kids.filter((k) => k.held && k.status === 'queued' && (k.childIndex ?? 0) < st0.next).map((k) => k.id)
    if (held.length) ctx.children.stop(held)
    if (again.length) ctx.children.release(again)
    const st: EachState = { ...st0, revive: [] }
    return kids.some(alive) ? waitWith(st) : conclude(ctx, kids, st, true)
  }
  let next = st0.next
  // Con đã chọn nhả mà còn giữ (sập trước khi nhả): nhả lại; vẫn tính là đang chạy.
  const release = kids.filter((k) => (k.childIndex ?? 0) < next && k.held && k.status === 'queued').map((k) => k.id)
  let room = c.parallel - kids.filter((k) => alive(k) && (!k.held || (k.childIndex ?? 0) < next)).length
  const revive: string[] = []
  while (room > 0 && rest.length) { revive.push(rest[0]!); rest = rest.slice(1); room-- }
  for (const k of kids) {
    if (room <= 0) break
    if ((k.childIndex ?? 0) >= next && k.held && k.status === 'queued') { release.push(k.id); next = (k.childIndex ?? 0) + 1; room-- }
  }
  if (revive.length) ctx.children.revive(revive)
  if (release.length) ctx.children.release(release)
  const st: EachState = { ...st0, next, revive: rest }
  if (kids.some(alive) || revive.length || rest.length) return waitWith(st)
  return conclude(ctx, kids, st, false)
}

/** State của bước; không đọc được (hỏng) thì dựng lại: mọi con giữ còn sống là chưa chọn nhả. */
async function stateOf(ctx: StepCtx, kids: RunRow[]): Promise<EachState> {
  let s: unknown = null
  try { s = await readStepState(ctx.tx, ctx.master, ctx.stepRun) } catch { /* dựng lại bên dưới */ }
  return parseState(s) ?? fresh(kids, [])
}

/** State Lặp hợp lệ (có total, next) hoặc null. */
function parseState(v: unknown): EachState | null {
  const s = v as Partial<EachState> | null
  if (!s || typeof s !== 'object' || typeof s.total !== 'number' || typeof s.next !== 'number') return null
  return {
    total: s.total, next: s.next, revive: Array.isArray(s.revive) ? s.revive.filter((x): x is string => typeof x === 'string') : [],
    ...(typeof s.of === 'number' ? { of: s.of } : {}), ...(typeof s.list === 'string' ? { list: s.list } : {}), ...(typeof s.workflowId === 'string' ? { workflowId: s.workflowId } : {}),
  }
}

/**
 * Chạy lại bước: state Lặp của dòng gần nhất TRƯỚC dòng này có state hợp lệ kèm nguồn (dòng lỗi lúc giải biến, lỗi "đã đổi" không có state, state dựng lại không có nguồn: bỏ qua).
 * Mang nguồn (ô danh sách, workflow con lúc tạo con) và `of`. Lỗi SQL ném; state không giải mã được thì bỏ qua dòng đó.
 */
async function sourceState(ctx: StepCtx): Promise<EachState | null> {
  const S = schema.workflowStepRun
  const rows = await ctx.tx.select().from(S).where(and(eq(S.runId, ctx.run.id), eq(S.stepId, ctx.step.id), lt(S.seq, ctx.stepRun.seq))).orderBy(desc(S.seq))
  for (const r of rows) {
    if (r.state === null) continue
    let v: unknown = null
    try { v = await readStepState(ctx.tx, ctx.master, r) } catch (e) { if (isSqlError(e)) throw e; continue }
    const st = parseState(v)
    if (st?.list) return st // state dựng lại (state hỏng lúc đánh thức) không có nguồn: bỏ qua, tìm dòng trước nữa
  }
  return null
}

/** State khi đã có con (chạy lại bước, state hỏng): chọn nhả tiếp từ con giữ còn sống đầu tiên. */
function fresh(kids: RunRow[], revive: string[]): EachState {
  const held = kids.filter((k) => k.held && alive(k)).map((k) => k.childIndex ?? 0)
  return { total: kids.length, next: held.length ? Math.min(...held) : kids.length, revive }
}

/**
 * Đầu vào tính lại theo ô nhập hiện tại (và bản ghim hiện tại) cho từng con sắp hồi sinh có giống đầu vào con đã nhận không.
 * Không đọc được đầu vào con cũ: null (không đoán). Lỗi SQL ném.
 */
async function sameInputs(ctx: StepCtx, c: Cfg, t: { versionId: string; graph: Parameters<typeof fieldsOf>[0] }, kids: RunRow[]): Promise<boolean | null> {
  const fields = fieldsOf(t.graph)
  const outputs = new Map(ctx.outputs)
  const scope = { outputs, runVars: ctx.runVars }
  for (const k of kids) {
    if (k.workflowId !== c.workflowId || k.versionId !== t.versionId) return false
    let was: unknown
    try { was = await runInput(ctx.tx, ctx.master, k) } catch (e) { if (isSqlError(e)) throw e; return null }
    const old = upgradeLegacyItem(was)
    if (!old || typeof old !== 'object' || !('item' in old)) return null
    const { item, index } = old as { item: unknown; index: unknown }
    outputs.set(ITEM_VAR, item)
    const now = childInput(fields, c.inputs ?? {}, scope)
    if (!now.ok || !isDeepStrictEqual(JSON.parse(JSON.stringify({ ...now.value, item, index })), old)) return false
  }
  return true
}

export const flowEach: StepHandler = {
  kind: 'flow.each',

  async run(ctx) {
    const c = ctx.config as Cfg
    const kids = await ctx.children.list()
    if (kids.length) {
      // Chạy lại bước: danh sách đã chụp nằm trong các con, không đọc lại. Con đã xong giữ nguyên; con lỗi/bị dừng (kể cả con giữ bị huỷ) hồi sinh theo lượt.
      const dead = kids.filter((k) => k.status === 'failed' || k.status === 'cancelled')
      const src = await sourceState(ctx)
      if (dead.length) {
        // "Dùng cấu hình mới": ô danh sách, workflow con (so với nguồn lúc tạo con), bản ghim hay ô nhập đổi thì không trộn con cũ với cấu hình mới.
        // Chỉ khi thật sự có con cần hồi sinh mới đòi đọc được nguồn.
        if (!src?.list || !src.workflowId) return { error: { code: 'OTHER_ERROR', message: UNREADABLE } }
        if (src.list !== c.list || src.workflowId !== c.workflowId) return { error: changedError(ctx.step.name) }
        const t = await childTarget(ctx, ctx.step.id, c.workflowId)
        if (!t.ok) return { error: t.error }
        const same = await sameInputs(ctx, c, t, dead)
        if (same === null) return { error: { code: 'OTHER_ERROR', message: UNREADABLE } }
        if (!same) return { error: changedError(ctx.step.name) }
      }
      const keep = { ...(src?.of !== undefined ? { of: src.of } : {}), ...(src?.list ? { list: src.list } : {}), ...(src?.workflowId ? { workflowId: src.workflowId } : {}) }
      return schedule(ctx, c, kids, { ...fresh(kids, dead.map((k) => k.id)), ...keep })
    }
    const t = await childTarget(ctx, ctx.step.id, c.workflowId)
    if (!t.ok) return { error: t.error }
    const got = listOf(ctx, c.list)
    if (!('ok' in got)) return got
    const n0 = got.list.length
    const approval = await treeHasApproval(ctx.tx, t.versionId)
    const max = approval ? Math.min(c.maxItems, APPROVAL_MAX) : c.maxItems
    if (n0 > max) {
      return { error: { code: 'TOO_MANY_ITEMS', message: approval
        ? `Danh sách có ${n0} phần tử; thân lặp có bước Chờ duyệt nên tối đa ${max}. Hãy duyệt cả lô bằng một bước Chờ duyệt trước bước Lặp`
        : `Danh sách có ${n0} phần tử, nhiều hơn mức tối đa ${max} của bước '${ctx.step.name}'` } }
    }
    const list = ctx.run.mode === 'test' && n0 > TEST_ITEMS ? got.list.slice(0, TEST_ITEMS) : got.list
    const of = list.length < n0 ? n0 : undefined
    if (!list.length) return { port: 'done', output: { count: 0, ok: 0, failed: 0, results: [] } }

    const fields = fieldsOf(t.graph)
    const outputs = new Map(ctx.outputs)
    const scope = { outputs, runVars: ctx.runVars }
    // Giấy phép (spec 8): dòng thứ i của thẻ duyệt lô đã chọn cho con thứ i. Cha sạch: không cần.
    const grants = await grantsForChildren(ctx, { kind: 'item', versionId: t.versionId, count: list.length })
    const specs: ChildSpec[] = []
    for (let i = 0; i < list.length; i++) {
      outputs.set(ITEM_VAR, list[i])
      const r = childInput(fields, c.inputs ?? {}, scope)
      if (!r.ok) return { error: { code: r.error.code, message: `Phần tử thứ ${i + 1}: ${r.error.message}` } }
      const input = { ...r.value, item: list[i], index: i + 1 }
      if (Buffer.byteLength(JSON.stringify(input)) > WORKFLOW_LIMITS.stepDataBytes) {
        return { error: { code: 'INVALID_VALUE', message: `Phần tử thứ ${i + 1} quá lớn (tối đa ${WORKFLOW_LIMITS.stepDataBytes / 1024} KB)` } }
      }
      const g = grantsToStore(grants[i]!)
      specs.push({ index: i, kind: 'item', input, workflow: t.workflow, versionId: t.versionId, taintSeq: ctx.run.tainted ? 0 : null, held: i >= c.parallel, ...(g ? { grants: g } : {}) })
    }
    // Chặn chuỗi hay quá 500 con mỗi gốc: spawn ném, engine đổi thành LOOP_BLOCKED và không con nào được tạo.
    await ctx.children.spawn(specs)
    return waitWith({ total: list.length, next: Math.min(c.parallel, list.length), revive: [], list: c.list, workflowId: c.workflowId, ...(of !== undefined ? { of } : {}) })
  },

  async resume(ctx, ev) {
    if (ev.kind !== 'child_done') return { wait: { reason: 'children', dueAt: null } }
    const kids = await ctx.children.list()
    // Con biến mất (workflow con bị xoá kéo theo lần chạy): không ghép được kết quả. Bước chờ con luôn có con (danh sách trống đã xong ở `run`).
    if (!kids.length || kids.length < await ctx.children.created()) return { error: { code: 'CHILD_FAILED', message: 'Lần chạy của workflow con không còn (workflow con có thể đã bị xoá)' } }
    return schedule(ctx, ctx.config as Cfg, kids, await stateOf(ctx, kids))
  },
}
