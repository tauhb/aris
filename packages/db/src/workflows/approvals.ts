// NC19: thẻ duyệt của workflow. aris_app chỉ đọc (RLS); ghi qua systemDb trong engine/API.
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, gt, isNotNull, isNull, lte, notInArray, sql } from 'drizzle-orm'
import { allowPorts, WORKFLOW_LIMITS, type Graph, type WorkflowApprovalView } from '@aris/contracts/workflows'
import type { Db } from '../client.ts'
import { user } from '../schema/auth.ts'
import { workflow, workflowApproval, workflowRun, workflowStepRun, workflowVersion } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import type { StepRunRow } from './runs.ts'
import { openData, sealData, WorkflowError, wfAad, wfKey } from './seal.ts'

const DECIDED_WINDOW_HOURS = 24
const DECIDED_LIMIT = 20
/** Trần duyệt lô (spec mục 8): 100 dòng, 6 cột; mỗi dòng (kèm tham số tính sẵn) tối đa 64 KB khi niêm, cả thẻ tối đa 1 MB. */
const APPROVAL_BATCH = { items: 100, columns: 6, totalBytes: 1024 * 1024 } as const

/** Một dòng của thẻ duyệt lô: giá trị dòng và lời gọi ghi tính sẵn cho dòng đó (giấy phép), niêm riêng từng dòng. */
export interface ApprovalItem<B = unknown> { value: unknown; bindings: B[] | null }

/** Số dòng của thẻ duyệt lô (không giải mã). */
const itemCount = (items: string | null): number => { try { const a = JSON.parse(items ?? 'null'); return Array.isArray(a) ? a.length : 0 } catch { return 0 } }

export async function createApproval(tx: Tx, master: Buffer, p: {
  stepRun: StepRunRow; workflowId: string; approvers: string[]; proposal: string; choices: Array<{ key: string; name: string; allow?: boolean }>; expiresAt: Date
  /** NC24: các lời gọi ghi đã khoá lúc mở thẻ (niêm phong, không rút gọn). */
  bindings?: unknown[]
  /** NC25: duyệt cả lô. Danh sách dòng (tối đa 100, mỗi dòng niêm riêng) và cột hiện (tối đa 6). */
  items?: unknown[]; columns?: Array<{ key: string; name: string }>
  /** NC25: lời gọi ghi tính sẵn cho từng dòng (cùng chỉ số với `items`), niêm cùng dòng. */
  itemBindings?: Array<unknown[] | null>
}): Promise<{ id: string }> {
  if (p.items && p.items.length > APPROVAL_BATCH.items) throw new WorkflowError('LIMIT', `Duyệt lô tối đa ${APPROVAL_BATCH.items} dòng`)
  if (p.columns && p.columns.length > APPROVAL_BATCH.columns) throw new WorkflowError('LIMIT', `Duyệt lô tối đa ${APPROVAL_BATCH.columns} cột`)
  const id = randomUUID()
  const s = p.stepRun
  const key = await wfKey(tx, master, s.spaceId)
  let items: string | null = null
  if (p.items) {
    const rows = p.items.map((value, i) => {
      try { return sealData(key, { value, bindings: p.itemBindings?.[i] ?? null }, wfAad.items(id, s.spaceId, i)) } catch (e) {
        if (e instanceof WorkflowError && e.code === 'LIMIT') throw new WorkflowError('LIMIT', `Dòng thứ ${i + 1} của danh sách duyệt (kèm tham số của thao tác ghi) quá ${WORKFLOW_LIMITS.stepDataBytes / 1024} KB`, { part: 'items', row: i })
        throw e
      }
    })
    items = JSON.stringify(rows)
    if (Buffer.byteLength(items) > APPROVAL_BATCH.totalBytes) throw new WorkflowError('LIMIT', `Danh sách duyệt (kèm tham số của thao tác ghi) quá ${APPROVAL_BATCH.totalBytes / 1024 / 1024} MB`, { part: 'items' })
  }
  await tx.insert(workflowApproval).values({
    id, orgId: s.orgId, spaceId: s.spaceId, workflowId: p.workflowId, stepRunId: s.id, approvers: p.approvers,
    proposal: sealData(key, p.proposal, wfAad.proposal(id, s.spaceId)), choices: p.choices, expiresAt: p.expiresAt,
    bindings: p.bindings ? sealData(key, p.bindings, wfAad.bindings(id, s.spaceId)) : null,
    items, columns: p.columns ?? null,
  })
  return { id }
}

/** Các dòng của thẻ duyệt lô (giải mã từng dòng, AAD theo số dòng); null khi thẻ không phải duyệt lô. Dòng hỏng thì ném. */
export async function approvalItems<B = unknown>(q: Tx | Db, master: Buffer, a: { id: string; spaceId: string; items: string | null }): Promise<Array<ApprovalItem<B>> | null> {
  if (a.items == null) return null
  const rows = JSON.parse(a.items) as string[]
  const key = await wfKey(q, master, a.spaceId)
  return rows.map((r, i) => openData<ApprovalItem<B>>(key, r, wfAad.items(a.id, a.spaceId, i))!)
}

/**
 * Ai trước thắng: UPDATE ... WHERE decision IS NULL AND closed_reason IS NULL AND $user = ANY(approvers).
 * Thẻ quá `expires_at` (so với `now`) cũng không quyết được: bộ quét có thể chưa kịp đóng thẻ.
 * Trả null khi đã có người quyết, thẻ đã đóng hoặc hết hạn, người gọi không có quyền, hoặc lựa chọn không thuộc thẻ (API phân biệt bằng đọc lại).
 * Thẻ duyệt lô: lựa chọn cho phép (`allowPorts`) cần `picked` là tập con khác rỗng, không trùng, trong khoảng các dòng của thẻ; lựa chọn không cho phép
 * thì bỏ qua `picked`. Không sửa được nội dung đề xuất. Sai: INVALID.
 */
export async function decideApproval(tx: Tx, master: Buffer, p: {
  id: string; userId: string; choice: string; proposal: string | null; now: Date
  /** NC25: chỉ số các dòng được chọn (duyệt lô). */
  picked?: number[]
}): Promise<{ stepRunId: string } | null> {
  const [cur] = await tx.select().from(workflowApproval).where(eq(workflowApproval.id, p.id))
  if (!cur) return null
  // Quyền, đã đóng, hết hạn, lựa chọn lạ: null trước mọi kiểm `picked` (không lộ gì cho người không có quyền).
  const choice = cur.choices.find((c) => c.key === p.choice)
  if (cur.decision != null || cur.closedReason != null || cur.expiresAt <= p.now || !cur.approvers.includes(p.userId) || !choice) return null
  let picked: number[] | null = null
  if (cur.items != null) {
    if (p.proposal != null) throw new WorkflowError('INVALID', 'Thẻ duyệt lô không sửa được nội dung đề xuất')
    if (allowPorts(cur.choices).includes(p.choice)) {
      if (!p.picked?.length) throw new WorkflowError('INVALID', 'Chọn ít nhất một dòng để duyệt; không chọn dòng nào thì chỉ từ chối được')
      const total = itemCount(cur.items)
      if (p.picked.some((i) => !Number.isInteger(i) || i < 0 || i >= total) || new Set(p.picked).size !== p.picked.length) {
        throw new WorkflowError('INVALID', 'Dòng được chọn không thuộc danh sách của thẻ')
      }
      picked = [...p.picked].sort((a, b) => a - b)
    }
  } else if (p.picked?.length) throw new WorkflowError('INVALID', 'Thẻ này không phải duyệt cả lô')
  const edited = p.proposal == null ? null : sealData(await wfKey(tx, master, cur.spaceId), p.proposal, wfAad.proposal(p.id, cur.spaceId, true))
  const [row] = await tx.update(workflowApproval).set({ decision: p.choice, editedProposal: edited, decidedBy: p.userId, decidedAt: p.now, ...(picked ? { picked } : {}) })
    .where(and(
      eq(workflowApproval.id, p.id), isNull(workflowApproval.decision), isNull(workflowApproval.closedReason), gt(workflowApproval.expiresAt, p.now),
      sql`${p.userId} = any(${workflowApproval.approvers})`,
      sql`${workflowApproval.choices} @> ${JSON.stringify([{ key: p.choice }])}::jsonb`,
    )).returning({ stepRunId: workflowApproval.stepRunId })
  return row ?? null
}

/** Đóng thẻ chưa ai quyết (hết hạn hoặc huỷ). Đã quyết hoặc đã đóng thì không đổi. Trả true khi lần gọi này thật sự đóng thẻ. */
export async function closeApproval(tx: Tx, p: { stepRunId: string; reason: 'expired' | 'cancelled' }): Promise<boolean> {
  const rows = await tx.update(workflowApproval).set({ closedReason: p.reason })
    .where(and(eq(workflowApproval.stepRunId, p.stepRunId), isNull(workflowApproval.decision), isNull(workflowApproval.closedReason))).returning({ id: workflowApproval.id })
  return rows.length > 0
}

export async function approvalOfStep(tx: Tx, master: Buffer, stepRunId: string): Promise<(typeof workflowApproval.$inferSelect & { proposalText: string; editedText: string | null }) | null> {
  const [a] = await tx.select().from(workflowApproval).where(eq(workflowApproval.stepRunId, stepRunId))
  if (!a) return null
  const key = await wfKey(tx, master, a.spaceId)
  return {
    ...a,
    proposalText: openData<string>(key, a.proposal, wfAad.proposal(a.id, a.spaceId)) ?? '',
    editedText: openData<string>(key, a.editedProposal, wfAad.proposal(a.id, a.spaceId, true)),
  }
}

/** Các lời gọi ghi đã khoá của thẻ (giải mã); null khi không có thẻ hoặc thẻ cũ (trước NC24). */
export async function approvalBindings<T = unknown>(tx: Tx | Db, master: Buffer, stepRunId: string): Promise<T[] | null> {
  const q = tx as Db
  const [a] = await q.select({ id: workflowApproval.id, spaceId: workflowApproval.spaceId, bindings: workflowApproval.bindings }).from(workflowApproval).where(eq(workflowApproval.stepRunId, stepRunId))
  if (!a?.bindings) return null
  return openData<T[]>(await wfKey(q, master, a.spaceId), a.bindings, wfAad.bindings(a.id, a.spaceId))
}

/** Thẻ còn mở (bước còn chờ duyệt) có userId trong approvers, cộng tối đa 20 thẻ vừa quyết trong 24 giờ qua mà userId là một trong những người duyệt (người quyết có thể là người khác). */
export async function openApprovalsFor(tx: Tx | Db, master: Buffer, p: { orgId: string; userId: string }): Promise<WorkflowApprovalView[]> {
  const q = tx as Db
  const base = () => q.select({ a: workflowApproval, wfName: workflow.name, runId: workflowRun.id, stepId: workflowStepRun.stepId, snapshot: workflowRun.graphSnapshot, versionGraph: workflowVersion.graph, decidedName: user.name })
    .from(workflowApproval)
    .innerJoin(workflowStepRun, eq(workflowStepRun.id, workflowApproval.stepRunId))
    .innerJoin(workflowRun, eq(workflowRun.id, workflowStepRun.runId))
    .innerJoin(workflow, eq(workflow.id, workflowApproval.workflowId))
    .leftJoin(workflowVersion, eq(workflowVersion.id, workflowRun.versionId))
    .leftJoin(user, eq(user.id, workflowApproval.decidedBy))
  const mine = and(eq(workflowApproval.orgId, p.orgId), sql`${p.userId} = any(${workflowApproval.approvers})`)
  const open = await base().where(and(mine, isNull(workflowApproval.decision), isNull(workflowApproval.closedReason), eq(workflowStepRun.status, 'waiting'))).orderBy(workflowApproval.expiresAt)
  const decided = await base().where(and(mine, isNotNull(workflowApproval.decision), sql`${workflowApproval.decidedAt} >= now() - make_interval(hours => ${DECIDED_WINDOW_HOURS})`))
    .orderBy(desc(workflowApproval.decidedAt)).limit(DECIDED_LIMIT)
  const keys = new Map<string, Buffer>()
  const out: WorkflowApprovalView[] = []
  for (const r of [...open, ...decided]) {
    const a = r.a
    // Một thẻ không giải mã được (khoá, AAD hỏng) chỉ mất thẻ đó, không làm hỏng cả danh sách.
    try {
      let key = keys.get(a.spaceId)
      if (!key) { key = await wfKey(q, master, a.spaceId); keys.set(a.spaceId, key) }
      const text = openData<string>(key, a.editedProposal, wfAad.proposal(a.id, a.spaceId, true)) ?? openData<string>(key, a.proposal, wfAad.proposal(a.id, a.spaceId)) ?? ''
      const graph = (r.snapshot ?? r.versionGraph) as Graph | null
      out.push({
        id: a.id, workflowId: a.workflowId, workflowName: r.wfName, stepName: graph?.steps.find((s) => s.id === r.stepId)?.name ?? '', runId: r.runId, proposal: text,
        choices: a.choices.map((c) => ({ key: c.key, name: c.name })), expiresAt: a.expiresAt.toISOString(), decision: a.decision,
        writes: (openData<Array<{ view: WorkflowApprovalView['writes'][number] }>>(key, a.bindings, wfAad.bindings(a.id, a.spaceId)) ?? []).map((b) => b.view),
        ...(a.items != null ? { batch: await batchView(q, master, a) } : {}),
        decidedBy: a.decidedBy ? { id: a.decidedBy, name: r.decidedName ?? '' } : null, decidedAt: a.decidedAt?.toISOString() ?? null,
      })
    } catch (e) { console.error(`workflow: bỏ thẻ duyệt ${a.id}, không giải mã được:`, (e as Error).message) }
  }
  return out
}

const cellOf = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v))

/** Bảng của thẻ duyệt lô cho người duyệt: ô theo `columns[].key` (đường dẫn trong dòng, ví dụ `values.<mã cột>`), lời gọi ghi tính sẵn của từng dòng. */
async function batchView(q: Tx | Db, master: Buffer, a: typeof workflowApproval.$inferSelect): Promise<NonNullable<WorkflowApprovalView['batch']>> {
  const cols = a.columns ?? []
  const rows = (await approvalItems<{ view: WorkflowApprovalView['writes'][number] }>(q, master, a)) ?? []
  return {
    columns: cols.map((c) => c.name),
    rows: rows.map((r) => ({
      cells: cols.map((c) => cellOf(c.key.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' && Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : undefined), r.value))),
      writes: (r.bindings ?? []).map((b) => b.view),
    })),
    picked: a.picked ?? null,
    allow: allowPorts(a.choices),
  }
}

/** Số thẻ duyệt còn mở và còn hạn mà userId được duyệt (cho huy hiệu Hôm nay): không giải mã, cùng điều kiện "mở" với openApprovalsFor. */
export async function countOpenApprovalsFor(tx: Tx | Db, p: { orgId: string; userId: string; now?: Date }): Promise<number> {
  const q = tx as Db
  const [r] = await q.select({ n: count() }).from(workflowApproval)
    .innerJoin(workflowStepRun, eq(workflowStepRun.id, workflowApproval.stepRunId))
    .where(and(eq(workflowApproval.orgId, p.orgId), sql`${p.userId} = any(${workflowApproval.approvers})`, isNull(workflowApproval.decision), isNull(workflowApproval.closedReason),
      eq(workflowStepRun.status, 'waiting'), gt(workflowApproval.expiresAt, p.now ?? new Date())))
  return r?.n ?? 0
}

/** Bỏ người khỏi approvers của thẻ còn mở (chưa quyết, chưa đóng) trong space. Chỉ sửa danh sách người duyệt, không đóng thẻ và không đánh thức bước:
 * trả stepRunId của thẻ vừa hết người duyệt để bên gọi (sau commit) báo bộ chạy cho bước đi tiếp với lỗi NO_APPROVER_LEFT. */
export async function dropApprover(tx: Tx, p: { spaceId: string; userId: string }): Promise<string[]> {
  const rows = await tx.update(workflowApproval).set({ approvers: sql`array_remove(${workflowApproval.approvers}, ${p.userId})` })
    .where(and(eq(workflowApproval.spaceId, p.spaceId), isNull(workflowApproval.decision), isNull(workflowApproval.closedReason), sql`${p.userId} = any(${workflowApproval.approvers})`))
    .returning({ stepRunId: workflowApproval.stepRunId, approvers: workflowApproval.approvers })
  return rows.filter((r) => r.approvers.length === 0).map((r) => r.stepRunId)
}

/**
 * Bước còn chờ duyệt (waiting/approval) có thẻ còn mở mà không còn người duyệt (người rời space): bộ quét đánh thức để bước báo lỗi, phòng lúc API gọi runtime hỏng.
 * `exclude` (bước đang xử lý hoặc vừa lỗi) lọc ngay trong truy vấn để không ăn chỗ của `limit`; sắp theo thời điểm tạo thẻ cho thứ tự ổn định.
 */
export async function emptyApprovalSteps(tx: Tx | Db, limit: number, exclude: string[] = []): Promise<string[]> {
  const rows = await (tx as Db).select({ id: workflowApproval.stepRunId }).from(workflowApproval)
    .innerJoin(workflowStepRun, eq(workflowStepRun.id, workflowApproval.stepRunId))
    .where(and(isNull(workflowApproval.decision), isNull(workflowApproval.closedReason), sql`cardinality(${workflowApproval.approvers}) = 0`,
      eq(workflowStepRun.status, 'waiting'), eq(workflowStepRun.waitReason, 'approval'), ...(exclude.length ? [notInArray(workflowApproval.stepRunId, exclude)] : [])))
    .orderBy(workflowApproval.expiresAt, workflowApproval.id).limit(limit)
  return rows.map((r) => r.id)
}

/**
 * Bước còn chờ duyệt mà thẻ đã có quyết định từ trước `before` (API ghi quyết định xong mà runtime chết trước khi đánh thức):
 * bộ quét đánh thức lại để bước đi tiếp. `before` là độ trễ cho đường chính (API gọi runtime ngay sau khi ghi); `exclude` lọc trong truy vấn, trước limit.
 */
export async function decidedApprovalSteps(tx: Tx | Db, p: { before: Date; limit: number; exclude?: string[] }): Promise<Array<{ stepRunId: string; choice: string; by: string }>> {
  const rows = await (tx as Db).select({ id: workflowApproval.stepRunId, choice: workflowApproval.decision, by: workflowApproval.decidedBy }).from(workflowApproval)
    .innerJoin(workflowStepRun, eq(workflowStepRun.id, workflowApproval.stepRunId))
    .where(and(isNotNull(workflowApproval.decision), lte(workflowApproval.decidedAt, p.before), eq(workflowStepRun.status, 'waiting'), eq(workflowStepRun.waitReason, 'approval'),
      ...(p.exclude?.length ? [notInArray(workflowApproval.stepRunId, p.exclude)] : [])))
    .orderBy(workflowApproval.decidedAt, workflowApproval.id).limit(p.limit)
  return rows.map((r) => ({ stepRunId: r.id, choice: r.choice ?? '', by: r.by ?? '' }))
}
