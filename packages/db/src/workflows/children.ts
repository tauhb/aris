// NC25: lần chạy con (call, item, branch). Mọi hàm chạy trong transaction của người gọi; người gọi đã khoá lần chạy cha (lockRun).
// Thứ tự khoá: advisory `wf-run:<space>` -> dòng run (cha) -> advisory `wf-root:<gốc>` (đếm trần 500) -> workflow. Con không bao giờ khoá cha.
import { randomUUID } from 'node:crypto'
import { and, asc, eq, gt, inArray, ne, notInArray, sql } from 'drizzle-orm'
import { CHAIN_LIMITS, nextChain, type Chain } from '@aris/contracts/workflow-chain'
import type { Graph, RunStatus } from '@aris/contracts/workflows'
import { workflowRun, workflowStepRun } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import type { WorkflowRow } from './crud.ts'
import { graphOfRun, graphsOfRuns, outputsOf, withAt, type RunRow } from './runs.ts'
import { openData, sealData, WorkflowError, wfAad, wfKey } from './seal.ts'

export interface ChildSpec {
  index: number
  kind: 'call' | 'item' | 'branch'
  input: unknown
  entryStepId?: string
  stopStepId?: string | null
  /** Giấy phép duyệt lô (niêm phong). */
  grants?: unknown
  held?: boolean
  /** Workflow mà con chạy: con call/item là workflow con; nhánh là workflow của cha. */
  workflow: WorkflowRow
  /** Bản đã ghim (call/item). Nhánh luôn dùng bản của cha. */
  versionId: string | null
  /** Đồ chụp sẵn (chỉ call/item không có bản ghim, ví dụ chạy thử). Nhánh luôn dùng đồ của cha. */
  graphSnapshot?: Graph | null
  taintSeq: 0 | null
}

const ENDED = ['succeeded', 'failed', 'cancelled']

/**
 * Chèn các con `queued` của một bước ở `parent`. Chèn lại cùng (cha, bước, thứ tự) thì không thêm (on conflict do nothing) và trả lại id cũ.
 * Vượt 500 con mỗi gốc thì ném LIMIT **trước khi** chèn dòng nào. Khoá tư vấn theo gốc để hai giao dịch song song không cùng vượt trần.
 * Trả id theo thứ tự của `children`.
 */
export async function insertChildren(tx: Tx, master: Buffer, p: { parent: RunRow; stepId: string; children: ChildSpec[]; now: Date }): Promise<string[]> {
  const { parent, stepId, children } = p
  if (!children.length) return []
  if (children.length > CHAIN_LIMITS.children) throw new WorkflowError('LIMIT', `Mỗi lần chạy gốc tối đa ${CHAIN_LIMITS.children} lần chạy con`)
  for (const c of children) {
    if (c.workflow.spaceId !== parent.spaceId || c.workflow.orgId !== parent.orgId) throw new WorkflowError('INVALID', 'Lần chạy con phải cùng space với lần chạy cha')
    if (c.kind === 'branch' && c.workflow.id !== parent.workflowId) throw new WorkflowError('INVALID', 'Nhánh phải chạy workflow của lần chạy cha')
    if (c.kind !== 'branch' && !c.versionId && !c.graphSnapshot) throw new WorkflowError('INVALID', 'Workflow con chưa có bản đã ghim, cần xuất bản lại workflow cha')
  }
  const rootId = parent.rootRunId ?? parent.id
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wf-root:${rootId}`}, 0))`)
  const have = await tx.select({ index: workflowRun.childIndex }).from(workflowRun)
    .where(and(eq(workflowRun.parentRunId, parent.id), eq(workflowRun.parentStepId, stepId)))
  const haveIdx = new Set(have.map((h) => h.index))
  const fresh = children.filter((c) => !haveIdx.has(c.index))
  if (fresh.length) {
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(workflowRun).where(eq(workflowRun.rootRunId, rootId))
    if ((n?.n ?? 0) + fresh.length > CHAIN_LIMITS.children) throw new WorkflowError('LIMIT', `Mỗi lần chạy gốc tối đa ${CHAIN_LIMITS.children} lần chạy con`)
    const key = await wfKey(tx, master, parent.spaceId)
    // Cha chưa có chuỗi (lần chạy cũ): dựng một lần cho cả lô, path có workflow của cha.
    const base: Chain = parent.chain ?? { id: parent.chainId ?? randomUUID(), depth: 0, path: [parent.workflowId] }
    const rows = fresh.map((c) => {
      const id = randomUUID()
      const branch = c.kind === 'branch'
      const chain = branch ? base : nextChain(base, c.workflow.id, randomUUID)
      return {
        id, orgId: c.workflow.orgId, spaceId: c.workflow.spaceId, workflowId: c.workflow.id,
        versionId: branch ? parent.versionId : c.versionId, graphSnapshot: branch ? parent.graphSnapshot : (c.graphSnapshot ?? null),
        mode: parent.mode, trigger: 'call', status: 'queued', input: sealData(key, c.input ?? null, wfAad.runInput(id, c.workflow.spaceId)),
        tainted: parent.tainted, taintSeq: parent.tainted ? c.taintSeq ?? 0 : null, consent: parent.consent, runAs: parent.runAs,
        parentRunId: parent.id, parentStepId: stepId, childKind: c.kind, childIndex: c.index, rootRunId: rootId,
        chain, chainId: chain.id, createdAt: p.now, entryStepId: c.entryStepId ?? null, stopStepId: c.stopStepId ?? null,
        triggeredBy: parent.triggeredBy, grants: c.grants === undefined ? null : sealData(key, c.grants, wfAad.grants(id, c.workflow.spaceId)), held: c.held ?? false,
      }
    })
    await tx.insert(workflowRun).values(rows).onConflictDoNothing()
  }
  const all = await tx.select({ id: workflowRun.id, index: workflowRun.childIndex }).from(workflowRun)
    .where(and(eq(workflowRun.parentRunId, parent.id), eq(workflowRun.parentStepId, stepId), inArray(workflowRun.childIndex, children.map((c) => c.index))))
  const byIndex = new Map(all.map((r) => [r.index, r.id]))
  return children.map((c) => byIndex.get(c.index)!)
}

/** Con của một lần chạy (cả các bước nếu không chỉ `stepId`), theo bước rồi theo child_index. */
export async function childrenOf(tx: Tx, p: { parentRunId: string; stepId?: string }): Promise<RunRow[]> {
  return tx.select().from(workflowRun)
    .where(and(eq(workflowRun.parentRunId, p.parentRunId), p.stepId ? eq(workflowRun.parentStepId, p.stepId) : undefined))
    .orderBy(asc(workflowRun.parentStepId), asc(workflowRun.childIndex))
}

/** Một trang con của một bước (lịch sử): theo child_index tăng dần, sau `after` (thứ tự của con cuối trang trước), kèm bước đang chờ/lỗi. */
export async function listChildRuns(tx: Tx, p: { parentRunId: string; stepId: string; status?: RunStatus[]; after?: number; limit: number }) {
  const runs = await tx.select().from(workflowRun)
    .where(and(eq(workflowRun.parentRunId, p.parentRunId), eq(workflowRun.parentStepId, p.stepId), p.status?.length ? inArray(workflowRun.status, p.status) : undefined,
      p.after !== undefined ? gt(workflowRun.childIndex, p.after) : undefined))
    .orderBy(asc(workflowRun.childIndex)).limit(p.limit)
  return withAt(tx, runs)
}

/** Đếm con theo bước và trạng thái (tóm tắt ở lần chạy cha: chỉ con số). */
export async function childCounts(tx: Tx, parentRunId: string): Promise<Array<{ stepId: string; status: string; n: number }>> {
  const rows = await tx.select({ stepId: workflowRun.parentStepId, status: workflowRun.status, n: sql<number>`count(*)::int` }).from(workflowRun)
    .where(eq(workflowRun.parentRunId, parentRunId)).groupBy(workflowRun.parentStepId, workflowRun.status)
  return rows.flatMap((r) => (r.stepId ? [{ stepId: r.stepId, status: r.status, n: r.n }] : []))
}

/** Đầu ra của nhiều con (như `childOutput`) bằng một truy vấn đồ và một truy vấn bước. Con không đọc được đồ thì {}. */
export async function childOutputs(tx: Tx, master: Buffer, runs: RunRow[]): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>(runs.map((r) => [r.id, {}]))
  if (!runs.length) return out
  const graphs = await graphsOfRuns(tx, runs)
  const returns = new Map<string, Set<string>>()
  const stepIds = new Set<string>()
  for (const r of runs) {
    const ids = new Set((graphs.get(r.id)?.steps ?? []).filter((s) => s.kind === 'flow.return').map((s) => s.id))
    returns.set(r.id, ids)
    for (const id of ids) stepIds.add(id)
  }
  if (!stepIds.size) return out
  const rows = await tx.select().from(workflowStepRun)
    .where(and(inArray(workflowStepRun.runId, runs.map((r) => r.id)), inArray(workflowStepRun.stepId, [...stepIds]), eq(workflowStepRun.status, 'succeeded')))
    .orderBy(workflowStepRun.runId, sql`${workflowStepRun.seq} desc`)
  const keys = new Map<string, Buffer>()
  const done = new Set<string>()
  for (const s of rows) {
    if (done.has(s.runId) || !returns.get(s.runId)?.has(s.stepId)) continue
    done.add(s.runId)
    let key = keys.get(s.spaceId)
    if (!key) { key = await wfKey(tx, master, s.spaceId); keys.set(s.spaceId, key) }
    out.set(s.runId, openData(key, s.output, wfAad.step(s.id, s.spaceId, 'output')) ?? {})
  }
  return out
}

/** Đầu ra của con: bước Trả kết quả thành công cuối cùng (theo seq); không có thì {}. */
export async function childOutput(tx: Tx, master: Buffer, run: RunRow): Promise<unknown> {
  const graph = await graphOfRun(tx, run)
  const returns = graph.steps.filter((s) => s.kind === 'flow.return').map((s) => s.id)
  if (!returns.length) return {}
  const [s] = await tx.select().from(workflowStepRun)
    .where(and(eq(workflowStepRun.runId, run.id), inArray(workflowStepRun.stepId, returns), eq(workflowStepRun.status, 'succeeded')))
    .orderBy(sql`${workflowStepRun.seq} desc`).limit(1)
  if (!s) return {}
  return openData(await wfKey(tx, master, run.spaceId), s.output, wfAad.step(s.id, s.spaceId, 'output')) ?? {}
}

/**
 * Đầu ra mà `run` được thấy khi chạy (để dựng biến). Nhánh: ở mỗi tầng cha (đến lần chạy không phải nhánh) thấy đầu ra của cha và các nhánh `succeeded`
 * của những bước Song song KHÁC bước đã sinh ra nhánh này (P1 -> Gộp -> P2: nhánh của P2 đọc được bước trong nhánh của P1), rồi tới chính nó; không thấy anh em cùng bước.
 * Lần chạy khác: của chính nó cùng các nhánh đã xong của nó (kể cả lồng nhau). Con call/item là đồ khác, không nằm trong cây này.
 */
export async function outputsOfTree(tx: Tx, master: Buffer, run: RunRow): Promise<Map<string, unknown>> {
  const levels: Array<{ run: RunRow; except?: string | null }> = []
  for (let cur = run; cur.childKind === 'branch' && cur.parentRunId;) {
    const [up] = await tx.select().from(workflowRun).where(eq(workflowRun.id, cur.parentRunId))
    if (!up) break
    levels.unshift({ run: up, except: cur.parentStepId })
    cur = up
  }
  const out = new Map<string, unknown>()
  const merge = async (r: RunRow) => { for (const [k, v] of await outputsOf(tx, master, r)) out.set(k, v) }
  const addBranches = async (r: RunRow, except?: string | null): Promise<void> => {
    const bs = await tx.select().from(workflowRun)
      .where(and(eq(workflowRun.parentRunId, r.id), eq(workflowRun.childKind, 'branch'), eq(workflowRun.status, 'succeeded'), except ? ne(workflowRun.parentStepId, except) : undefined))
      .orderBy(asc(workflowRun.parentStepId), asc(workflowRun.childIndex))
    for (const b of bs) { await merge(b); await addBranches(b) }
  }
  for (const l of levels) { await merge(l.run); await addBranches(l.run, l.except) }
  await merge(run)
  await addBranches(run)
  return out
}

/**
 * Lưới an toàn: bước của cha đang đợi `children` mà không còn con nào đang chạy hay chờ chạy (cha có thể chưa được đánh thức vì sập giữa hai bước,
 * hoặc con đã bị xoá hết). Con còn giữ (`held`, Lặp chưa nhả) không tính là đang chạy: chỉ còn con giữ nghĩa là việc nhả/huỷ chúng bị mất, cha phải làm lại.
 */
export async function waitingParents(tx: Tx, p: { limit: number; exclude: string[] }): Promise<Array<{ stepRunId: string }>> {
  const kid = (extra: ReturnType<typeof sql>) => sql`exists (select 1 from workflow_run kid where kid.parent_run_id = ${workflowStepRun.runId} and kid.parent_step_id = ${workflowStepRun.stepId} ${extra})`
  const rows = await tx.select({ id: workflowStepRun.id }).from(workflowStepRun)
    .where(and(eq(workflowStepRun.status, 'waiting'), eq(workflowStepRun.waitReason, 'children'),
      sql`not ${kid(sql`and kid.status not in (${sql.join(ENDED.map((s) => sql`${s}`), sql`, `)}) and not (kid.held and kid.status = 'queued')`)}`,
      p.exclude.length ? notInArray(workflowStepRun.id, p.exclude) : undefined))
    .orderBy(asc(workflowStepRun.startedAt), asc(workflowStepRun.id)).limit(p.limit)
  return rows.map((r) => ({ stepRunId: r.id }))
}
