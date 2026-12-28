// NC19: bước "Chờ duyệt" (spec 6.5): tạo thẻ duyệt bền, báo người duyệt, chờ tới khi có người quyết hoặc hết hạn (tối đa 30 ngày).
import { and, eq, inArray } from 'drizzle-orm'
import { approvalItems, approvalOfStep, closeApproval, createApproval, resolveNotificationExact, schema, WorkflowError, type Tx } from '@aris/db'
import type { StepCtx, StepHandler, StepResult } from '../types.ts'
import { allowPorts, expiryPort, FLOW_ERROR_TEXT, varsIn, type StepErrorCode } from '@aris/contracts/workflows'
import { bindingsFor } from '../approval-binding.ts'
import { childBindingsFor } from '../grants.ts'
import { getPath, valueOf, VarMissing } from '../vars.ts'

type Choice = { key: string; name: string; allow?: boolean }
type Cfg = { approvers: string[]; proposal: string; choices: Choice[]; hours: number; list?: string; columns?: Array<{ label: string; path: string }> }

/** Duyệt cả lô tối đa 100 dòng (spec 8). */
const BATCH_MAX = 100

/** Danh sách của thẻ duyệt lô: ô phải đúng một biến (giữ giá trị gốc, như bước Lặp). Biến thiếu: VarMissing (VAR_MISSING). Lời lỗi không có giá trị. */
function listOf(ctx: StepCtx, raw: string): { ok: true; list: unknown[] } | { error: { code: StepErrorCode; message: string } } {
  const refs = varsIn(raw)
  const ref = refs[0]
  if (refs.length !== 1 || raw.trim() !== ref!.raw) return { error: { code: 'NOT_A_LIST', message: `Ô danh sách của bước '${ctx.step.name}' phải là đúng một biến trỏ tới danh sách` } }
  const v = valueOf(ref!, { outputs: ctx.outputs, runVars: ctx.runVars })
  if (v === null || v === undefined) throw new VarMissing(ref!.raw)
  if (!Array.isArray(v)) return { error: { code: 'NOT_A_LIST', message: FLOW_ERROR_TEXT.NOT_A_LIST } }
  const src = ctx.graph.steps.find((s) => s.id === ref!.stepId)
  if (src?.kind === 'table.read' && getPath(ctx.outputs.get(src.id), ['hasMore']) === true) {
    return { error: { code: 'TOO_MANY_ITEMS', message: `Bước '${src.name}' còn dòng chưa lấy hết nên không duyệt cả lô được; hãy lọc bớt` } }
  }
  if (v.length > BATCH_MAX) return { error: { code: 'TOO_MANY_ITEMS', message: `Danh sách duyệt có ${v.length} dòng, tối đa ${BATCH_MAX}` } }
  return { ok: true, list: v }
}

type Approval = NonNullable<Awaited<ReturnType<typeof approvalOfStep>>>
/** Phần thêm vào đầu ra của thẻ duyệt lô: `items` các dòng được chọn (máy chủ lọc theo `picked`), `skipped` số dòng bỏ. `all`: chạy thử bỏ qua chờ. */
async function batchOut(ctx: StepCtx, a: Approval | null, how: 'decided' | 'none' | 'all'): Promise<{ items?: unknown[]; skipped?: number }> {
  if (a?.items == null) return {}
  const rows = (await approvalItems(ctx.tx, ctx.master, a)) ?? []
  const keep = how === 'all' ? rows.map((_, i) => i) : how === 'decided' && a.decision && allowPorts(a.choices).includes(a.decision) ? (a.picked ?? []) : []
  const items = keep.filter((i) => i >= 0 && i < rows.length).map((i) => rows[i]!.value)
  return { items, skipped: rows.length - items.length }
}

const keyOf = (stepRunId: string) => `workflow-approval:${stepRunId}`

/** Dọn thông báo "chờ duyệt" của đúng bước này (khớp chính xác khoá, không theo tiền tố). */
async function clearNotices(ctx: StepCtx): Promise<void> {
  try {
    await ctx.tx.transaction((x) => resolveNotificationExact(x as unknown as Tx, { orgId: ctx.stepRun.orgId, dedupeKey: keyOf(ctx.stepRun.id), now: ctx.now }))
  } catch (e) { console.error('workflow: không đóng được thông báo chờ duyệt', e) }
}

const stillWaiting = (ctx: StepCtx): StepResult => ({ wait: { reason: 'approval', dueAt: ctx.stepRun.dueAt } })

export const approval: StepHandler = {
  kind: 'wait.approval',

  async run(ctx) {
    const c = ctx.config as Cfg
    const spaceId = ctx.workflow.spaceId
    const members = await ctx.tx.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember)
      .where(and(eq(schema.spaceMember.spaceId, spaceId), inArray(schema.spaceMember.userId, c.approvers)))
    const still = new Set(members.map((m) => m.userId))
    const approvers = [...new Set(c.approvers)].filter((u) => still.has(u))
    if (!approvers.length) return { error: { code: 'NO_APPROVER_LEFT', message: 'Không còn người duyệt nào trong space' } }
    const expiresAt = new Date(ctx.now.getTime() + c.hours * 3_600_000)
    // NC25 duyệt cả lô: danh sách chụp lúc mở thẻ (giá trị gốc, không qua giải chữ).
    let rows: unknown[] | null = null
    if (typeof c.list === 'string' && c.list.trim()) {
      const got = listOf(ctx, c.list)
      if ('error' in got) return got
      rows = got.list
    }
    // NC24: khoá tham số của các thao tác ghi sau thẻ (R1). NC25: kèm thao tác ghi trong con của bước Gọi/Lặp sau thẻ (giấy phép).
    // Quá trần thì không lưu được, báo lỗi thay vì rút gọn.
    const kids = await childBindingsFor(ctx, rows)
    const bindings: unknown[] = [...bindingsFor({ graph: ctx.graph, approvalStepId: ctx.step.id, outputs: ctx.outputs, runVars: ctx.runVars }), ...kids.calls]
    try {
      await createApproval(ctx.tx, ctx.master, {
        stepRun: ctx.stepRun, workflowId: ctx.workflow.id, approvers, proposal: c.proposal, choices: c.choices, expiresAt, bindings,
        ...(rows ? { items: rows, columns: (c.columns ?? []).map((x) => ({ key: x.path, name: x.label })), itemBindings: kids.rows ?? undefined } : {}),
      })
    } catch (e) {
      if (e instanceof WorkflowError && e.code === 'LIMIT') {
        if (e.data?.part === 'items') return { error: { code: 'OTHER_ERROR', message: e.message } }
        return { error: { code: 'OTHER_ERROR', message: 'Tham số của các thao tác ghi sau thẻ duyệt quá lớn để lưu cho người duyệt xem' } }
      }
      throw e
    }
    await ctx.svc.notify(ctx.tx, {
      orgId: ctx.stepRun.orgId, userIds: approvers, type: 'workflow.approval',
      title: `Workflow "${ctx.workflow.name}" chờ anh/chị duyệt`, body: `Bước "${ctx.step.name}" đang chờ quyết định`,
      link: '/app/waiting', dedupeKey: keyOf(ctx.stepRun.id), now: ctx.now,
    })
    return { wait: { reason: 'approval', dueAt: expiresAt } }
  },

  async resume(ctx, ev) {
    const c = ctx.config as Cfg
    const stepRunId = ctx.stepRun.id
    const pick = async () => {
      const a = await approvalOfStep(ctx.tx, ctx.master, stepRunId)
      const choices: Choice[] = (a?.choices as Choice[] | undefined) ?? c.choices
      return { a, choices, has: (k: string) => choices.some((x) => x.key === k), original: a?.proposalText ?? c.proposal }
    }
    // Thẻ đã có người quyết (lựa chọn thuộc thẻ): kết quả theo đúng quyết định đó (lựa chọn, bản sửa, người quyết đều lấy từ thẻ).
    const decided = async (p: Awaited<ReturnType<typeof pick>>): Promise<StepResult | null> => {
      if (!p.a?.decision || !p.has(p.a.decision)) return null
      await clearNotices(ctx)
      return { port: p.a.decision, output: { choice: p.a.decision, proposal: p.a.editedText ?? p.original, by: p.a.decidedBy, expired: false, ...await batchOut(ctx, p.a, 'decided') } }
    }
    if (ev.kind === 'approval') {
      // API ghi quyết định vào thẻ rồi mới wake: thẻ chưa có quyết định (hoặc đã đóng) thì không có gì để đi, giữ chờ.
      return (await decided(await pick())) ?? stillWaiting(ctx)
    }
    if (ev.kind === 'approvers_gone') {
      // Đã có quyết định thì đi theo quyết định; thẻ còn mở mà không còn ai duyệt thì đóng thẻ và báo lỗi bước (ngoài ra giữ chờ).
      const p = await pick()
      const d = await decided(p)
      if (d) return d
      if (!p.a || p.a.closedReason || p.a.approvers.length) return stillWaiting(ctx)
      await closeApproval(ctx.tx, { stepRunId, reason: 'cancelled' })
      await clearNotices(ctx)
      return { error: { code: 'NO_APPROVER_LEFT', message: 'Không còn người duyệt nào trong space' } }
    }
    if (ev.kind !== 'due' && ev.kind !== 'skip') return stillWaiting(ctx)
    // Đóng TRƯỚC (UPDATE ... WHERE decision IS NULL AND closed_reason IS NULL chờ khoá dòng nếu decideApproval đang giữ), rồi mới đọc lại: chỉ coi là đóng khi lần này thật sự đóng.
    await closeApproval(ctx.tx, { stepRunId, reason: ev.kind === 'due' ? 'expired' : 'cancelled' })
    const p = await pick()
    const d = await decided(p)
    if (d) return d
    await clearNotices(ctx)
    if (ev.kind === 'skip') {
      const first = p.choices[0]!.key
      return { port: first, output: { choice: first, proposal: p.original, by: 'thử', expired: false, ...await batchOut(ctx, p.a, 'all') } }
    }
    const port = expiryPort(p.choices)
    return { port, output: { choice: port, proposal: p.original, by: null, expired: true, ...await batchOut(ctx, p.a, 'none') } }
  },

  async cancel(ctx) {
    await closeApproval(ctx.tx, { stepRunId: ctx.stepRun.id, reason: 'cancelled' })
    await clearNotices(ctx)
  },
}
