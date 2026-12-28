// NC25: bước "Gọi workflow" (flow.call, spec mục 6). Tạo một lần chạy con `call` chạy bản con đã ghim lúc xuất bản cha (T1), chờ con kết thúc.
// `childTarget` và `childInput` dùng lại ở bước Lặp (Task 8). Lời lỗi chỉ có tên bước/trường do người dựng đặt, không có giá trị của lần chạy.
import { isDeepStrictEqual } from 'node:util'
import { and, desc, eq } from 'drizzle-orm'
import type { z } from 'zod'
import { graphOfRun, parseCallers, runInput, schema, type RunRow, type WorkflowRow } from '@aris/db'
import { FieldZ, FLOW_ERROR_TEXT, triggerOf, varsIn, type Graph, type StepErrorCode } from '@aris/contracts/workflows'
import { ENDED_RUN } from '../children.ts'
import { isSqlError } from '../sql-errors.ts'
import type { StepCtx, StepHandler, StepResult } from '../types.ts'
import { resolveText, taintRun, valueOf, VarMissing } from '../vars.ts'
import { grantsForChild, grantsToStore } from '../grants.ts'

type Field = z.infer<typeof FieldZ>
type Fail = { code: StepErrorCode; message: string }
type Scope = Parameters<typeof valueOf>[1]
const WAIT: StepResult = { wait: { reason: 'children', dueAt: null, state: {} } }

/**
 * Workflow con mà bước `stepId` gọi được: cùng space, chưa lưu trữ, đang bật (`CHILD_DISABLED` là nút dừng khẩn cho mọi nơi gọi nó).
 * Bản chạy: bản đã ghim trong `workflow_version.children` của bản cha (T1). Lần chạy thử (R8) không có bản ghim thì dùng bản hiện hành của con lúc này.
 */
export async function childTarget(ctx: Pick<StepCtx, 'tx' | 'run'>, stepId: string, workflowId: string): Promise<{ ok: true; workflow: WorkflowRow; versionId: string; graph: Graph } | { ok: false; error: Fail }> {
  const off = { ok: false as const, error: { code: 'CHILD_DISABLED' as const, message: FLOW_ERROR_TEXT.CHILD_DISABLED } }
  const [w] = await ctx.tx.select().from(schema.workflow).where(eq(schema.workflow.id, workflowId))
  if (!w || w.spaceId !== ctx.run.spaceId || w.orgId !== ctx.run.orgId || w.archivedAt || w.status !== 'on') return off
  // Chủ con có thể tắt "cho workflow khác gọi" sau khi cha đã ghim: kiểm lại lúc chạy, không chỉ lúc xuất bản.
  if (!parseCallers(w.callers).workflows) return { ok: false, error: { code: 'CHILD_DISABLED', message: `Workflow '${w.name}' không còn cho workflow khác gọi` } }
  let versionId: string | null = null
  if (ctx.run.versionId) {
    const [pv] = await ctx.tx.select({ children: schema.workflowVersion.children }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, ctx.run.versionId))
    versionId = (pv?.children as Record<string, string> | null | undefined)?.[stepId] ?? null
  }
  if (!versionId && ctx.run.mode === 'test') versionId = w.currentVersionId
  if (!versionId) return { ok: false, error: { code: 'OTHER_ERROR', message: 'Workflow con chưa được ghim bản, cần xuất bản lại workflow này' } }
  const [v] = await ctx.tx.select({ workflowId: schema.workflowVersion.workflowId, graph: schema.workflowVersion.graph }).from(schema.workflowVersion).where(eq(schema.workflowVersion.id, versionId))
  if (!v || v.workflowId !== w.id) return { ok: false, error: { code: 'OTHER_ERROR', message: 'Bản workflow con đã ghim không còn, cần xuất bản lại workflow này' } }
  if (triggerOf(v.graph)?.kind !== 'trigger.call') return off
  return { ok: true, workflow: w, versionId, graph: v.graph }
}

const BOOL: Record<string, boolean> = { true: true, false: false, 'có': true, 'không': false, '1': true, '0': false }

/** Ép một giá trị theo kiểu trường. Trả `undefined` khi không ép được. Dùng lại ở bot gọi workflow (NC25b). */
export function coerce(f: Field, v: unknown): unknown {
  switch (f.type) {
    case 'number': {
      if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
      if (typeof v !== 'string' || !v.trim()) return undefined
      const n = Number(v.trim())
      return Number.isFinite(n) ? n : undefined
    }
    case 'bool':
      if (typeof v === 'boolean') return v
      if (v === 1 || v === 0) return v === 1
      return typeof v === 'string' ? BOOL[v.trim().toLocaleLowerCase('vi')] : undefined
    case 'choice': {
      const s = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : undefined
      return s !== undefined && (f.choices ?? []).includes(s) ? s : undefined
    }
    default:
      // Chữ: số, đúng sai thành chữ; đối tượng, danh sách giữ nguyên (biến đơn trỏ cả dòng/kết quả).
      return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : v
  }
}

export const KIND: Record<Field['type'], string> = { number: 'một số', bool: 'đúng hoặc sai', choice: 'một trong các lựa chọn', text: 'chữ' }

/**
 * Đầu vào của con từ ô nhập của bước (mẫu, chưa thay biến) theo các trường của kích hoạt Được gọi: ô chỉ gồm đúng một biến giữ kiểu gốc rồi ép theo kiểu trường;
 * ô ghép chữ thành chữ rồi ép. Ô trống hoặc biến nguồn trống/thiếu: trường không bắt buộc thì bỏ qua trường; trường bắt buộc thì VAR_MISSING (biến thiếu)
 * hay INVALID_VALUE (ô trống). Sai kiểu: INVALID_VALUE. Lời lỗi chỉ có tên trường.
 */
export function childInput(fields: Field[], inputs: Record<string, unknown>, scope: Scope): { ok: true; value: Record<string, unknown> } | { ok: false; error: Fail } {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const raw = inputs[f.key]
    let v: unknown
    try {
      if (typeof raw !== 'string') v = raw
      else {
        const refs = varsIn(raw)
        v = refs.length === 1 && raw.trim() === refs[0]!.raw ? valueOf(refs[0]!, scope) : resolveText(raw, scope)
        if (refs.length === 1 && raw.trim() === refs[0]!.raw && (v === null || v === undefined)) throw new VarMissing(refs[0]!.raw)
      }
    } catch (e) {
      if (!(e instanceof VarMissing)) throw e
      if (f.required === false) continue
      return { ok: false, error: { code: 'VAR_MISSING', message: `Trường '${f.name}' của workflow con dùng biến chưa có giá trị` } }
    }
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
      if (f.required !== false) return { ok: false, error: { code: 'INVALID_VALUE', message: `Thiếu trường bắt buộc '${f.name}' của workflow con` } }
      continue
    }
    const c = coerce(f, v)
    if (c === undefined) return { ok: false, error: { code: 'INVALID_VALUE', message: `Trường '${f.name}' của workflow con cần ${KIND[f.type]}` } }
    out[f.key] = c
  }
  return { ok: true, value: out }
}

/** Con kết thúc: xong thì đi cổng Xong với đầu ra của Trả kết quả (con tự nhận dữ liệu ngoài thì cha nhiễm từ bước này); lỗi hay bị dừng thì CHILD_FAILED. */
async function conclude(ctx: StepCtx, k: RunRow): Promise<StepResult> {
  if (k.status === 'succeeded') {
    // Con nhiễm mà cha chưa nhiễm, hoặc con tự nhận dữ liệu ngoài (taint_seq > 0; 0 là nhiễm thừa hưởng từ cha): cha nhiễm kể từ lúc nhận kết quả.
    if (k.tainted && (!ctx.run.tainted || (k.taintSeq ?? 0) > 0)) await taintRun(ctx)
    return { port: 'done', output: await ctx.children.output(k) }
  }
  if (k.status === 'failed') {
    const [bad] = await ctx.tx.select({ stepId: schema.workflowStepRun.stepId, code: schema.workflowStepRun.errorCode }).from(schema.workflowStepRun)
      .where(and(eq(schema.workflowStepRun.runId, k.id), eq(schema.workflowStepRun.status, 'failed'))).orderBy(desc(schema.workflowStepRun.seq)).limit(1)
    let name: string | undefined
    if (bad) { try { name = (await graphOfRun(ctx.tx, k)).steps.find((s) => s.id === bad.stepId)?.name } catch { /* đồ con hỏng: không có tên bước */ } }
    return { error: { code: 'CHILD_FAILED', message: name ? `Workflow con lỗi ở bước '${name}'${bad?.code ? ` (mã ${bad.code})` : ''}` : FLOW_ERROR_TEXT.CHILD_FAILED } }
  }
  return { error: { code: 'CHILD_FAILED', message: 'Workflow con bị dừng giữa chừng' } }
}

/** Chạy lại bước (Gọi, Lặp) mà ô nhập hay workflow con đã đổi so với con đã tạo: không trộn con cũ với cấu hình mới. */
export const changedError = (stepName: string): Fail => ({ code: 'INVALID_VALUE', message: `Ô nhập hoặc workflow con của bước '${stepName}' đã đổi so với lần chạy trước; hãy chạy lần mới` })
export const UNREADABLE = 'Không đọc được lần chạy con trước của bước này nên không chạy lại được; hãy chạy lần mới'

/** Các trường của kích hoạt Được gọi (đầu vào của con). */
export const fieldsOf = (g: Graph): Field[] => (triggerOf(g)?.config as { fields?: Field[] } | null)?.fields ?? []

/** Đầu vào tính lại theo trường của bản con cũ có giống đầu vào con cũ đã nhận không. Không đọc được đồ hay đầu vào của con cũ: null (không đoán). */
async function sameInput(ctx: StepCtx, old: RunRow, raw: Record<string, unknown>, scope: Scope): Promise<boolean | null> {
  let graph: Graph, was: unknown
  try { graph = await graphOfRun(ctx.tx, old); was = await runInput(ctx.tx, ctx.master, old) } catch (e) { if (isSqlError(e)) throw e; return null } // lỗi SQL: tạm thời, ném để thử lại
  const now = childInput(fieldsOf(graph), raw, scope)
  return now.ok && isDeepStrictEqual(JSON.parse(JSON.stringify(now.value)), was)
}

export const flowCall: StepHandler = {
  kind: 'flow.call',

  async run(ctx) {
    const c = ctx.config as { workflowId: string }
    const raw = ((ctx.step.config as { inputs?: Record<string, unknown> } | null)?.inputs ?? {})
    const scope = { outputs: ctx.outputs, runVars: ctx.runVars }
    // Chạy lại bước: con gần nhất cùng đầu vào thì dùng lại (đã xong: lấy kết quả, không kiểm CHILD_DISABLED; lỗi hay bị dừng: hồi sinh sau khi kiểm CHILD_DISABLED).
    // Đầu vào đổi ("Dùng cấu hình mới" đổi ô nhập): con cũ không dùng lại, tạo con mới ở chỉ số kế tiếp.
    const old = (await ctx.children.list()).at(-1)
    const same = old ? await sameInput(ctx, old, raw, scope) : false
    if (same === null) return { error: { code: 'OTHER_ERROR', message: UNREADABLE } }
    // Con gần nhất còn sống (việc huỷ con sau khi cha lỗi bị mất): cùng đầu vào thì chờ chính nó; đầu vào đã đổi thì báo rõ, không tạo thêm con.
    if (old && !ENDED_RUN.includes(old.status)) return same ? WAIT : { error: changedError(ctx.step.name) }
    if (old && same) {
      if (old.status === 'succeeded') return conclude(ctx, old)
      const t = await childTarget(ctx, ctx.step.id, c.workflowId)
      if (!t.ok) return { error: t.error }
      ctx.children.revive([old.id])
      return WAIT
    }
    // Kiểm con trước khi tạo: con tắt là dừng khẩn.
    const t = await childTarget(ctx, ctx.step.id, c.workflowId)
    if (!t.ok) return { error: t.error }
    const input = childInput(fieldsOf(t.graph), raw, scope)
    if (!input.ok) return { error: input.error }
    const index = old ? (old.childIndex ?? 0) + 1 : 0
    // Giấy phép (spec 8) của thẻ phía trước cho thao tác ghi trong con. Cha sạch: không cần.
    const g = grantsToStore(await grantsForChild(ctx, { kind: 'call', index: 0, versionId: t.versionId }))
    await ctx.children.spawn([{ index, kind: 'call', input: input.value, workflow: t.workflow, versionId: t.versionId, taintSeq: ctx.run.tainted ? 0 : null, ...(g ? { grants: g } : {}) }])
    return WAIT
  },

  async resume(ctx, ev) {
    if (ev.kind !== 'child_done') return { wait: { reason: 'children', dueAt: null } }
    const kids = await ctx.children.list()
    // Con biến mất (workflow con bị xoá kéo theo lần chạy): coi là con lỗi.
    if (!kids.length || kids.length < await ctx.children.created()) return { error: { code: 'CHILD_FAILED', message: 'Lần chạy của workflow con không còn (workflow con có thể đã bị xoá)' } }
    const k = kids.at(-1)! // con mới nhất (chạy lại với ô nhập mới tạo con ở chỉ số kế tiếp)
    if (!ENDED_RUN.includes(k.status)) return { wait: { reason: 'children', dueAt: null } }
    return conclude(ctx, k)
  },
}
