// NC19: lần chạy, bước chạy. Mọi hàm chạy trong transaction của người gọi (engine dùng systemDb).
import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, max, ne, notInArray, sql } from 'drizzle-orm'
import { nextChain, type Chain } from '@aris/contracts/workflow-chain'
import type { Graph, RunStatus, RunTrigger, WaitReason } from '@aris/contracts/workflows'
import { workflow, workflowRun, workflowStepRun, workflowVersion } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import type { ConsentItem } from './consent.ts'
import { openData, sealData, wfAad, wfKey } from './seal.ts'
import type { WorkflowRow } from './crud.ts'

export type RunRow = typeof workflowRun.$inferSelect
export type StepRunRow = typeof workflowStepRun.$inferSelect

const ENDED: RunStatus[] = ['succeeded', 'failed', 'cancelled']

/** spaceId/orgId luôn lấy từ workflow, không nhận từ ngoài. */
export async function insertRun(tx: Tx, master: Buffer, p: {
  workflow: WorkflowRow; versionId: string | null; graphSnapshot: Graph | null; mode: 'real' | 'test'; trigger: RunTrigger; input: unknown; tainted: boolean
  runAs: string; testedStepId?: string | null; status?: 'queued' | 'running'; dedupeKey?: string | null
  /** NC24/NC25: mục đồng ý (khoá, chữ ký) người bấm đưa vào lời gọi chạy tay (ghi theo `runAs`). Kích hoạt tự động chụp đồng ý đã lưu của workflow. */
  consent?: ConsentItem[]
  /** NC25: chuỗi của chính lần chạy này (nơi gọi đã `nextChain`). Bỏ trống: sự kiện mới, mở chuỗi mới. */
  chain?: Chain
  /** NC25: người bấm (khác `runAs` khi chạy lại hay duyệt hộ). */
  triggeredBy?: string | null
}): Promise<RunRow> {
  const w = p.workflow
  const id = randomUUID()
  const key = await wfKey(tx, master, w.spaceId)
  const status = p.status ?? 'queued'
  const chain = p.chain ?? nextChain(null, w.id, randomUUID)
  const [row] = await tx.insert(workflowRun).values({
    id, orgId: w.orgId, spaceId: w.spaceId, workflowId: w.id, versionId: p.versionId, graphSnapshot: p.graphSnapshot, mode: p.mode, trigger: p.trigger, status,
    input: sealData(key, p.input ?? null, wfAad.runInput(id, w.spaceId)), tainted: p.tainted,
    taintSeq: p.tainted ? 0 : null, // nhiễm từ kích hoạt: seq 0, bước nhiễm sau đẩy lên
    // Chạy thử không gọi kết nối ghi thật (hỏi trước ở bước thử). Chạy tay: người bấm đã đồng ý trong lời gọi. NC25b bot gọi: đồng ý của người chat (thẻ vừa duyệt
    // hoặc đồng ý đã lưu của chính người đó), không phải của người bật. Còn lại: đồng ý đã lưu của workflow, so lại `run_as` lúc dùng.
    consent: p.mode === 'test' ? null : p.trigger === 'manual' || p.trigger === 'bot' ? { userId: p.runAs, items: p.consent ?? [] } : w.consent ?? null,
    runAs: p.runAs, testedStepId: p.testedStepId ?? null, dedupeKey: p.dedupeKey ?? null,
    chain, chainId: chain.id, triggeredBy: p.triggeredBy ?? null,
    startedAt: status === 'running' ? new Date() : null,
  }).returning()
  return row!
}

/** Khoá dòng lần chạy; đang bị giao dịch khác giữ thì null. */
export async function lockRun(tx: Tx, runId: string): Promise<RunRow | null> {
  const [r] = await tx.select().from(workflowRun).where(eq(workflowRun.id, runId)).for('update', { skipLocked: true })
  return r ?? null
}

/** Đồ của lần chạy: bản chụp (chạy thử bước) hoặc đồ của phiên bản. */
export async function graphOfRun(tx: Tx, run: RunRow): Promise<Graph> {
  if (run.graphSnapshot) return run.graphSnapshot
  if (!run.versionId) throw new Error(`lần chạy ${run.id} không có đồ`)
  const [v] = await tx.select({ graph: workflowVersion.graph }).from(workflowVersion).where(eq(workflowVersion.id, run.versionId))
  if (!v) throw new Error(`phiên bản ${run.versionId} của lần chạy ${run.id} không còn`)
  return v.graph
}

/** Đồ của nhiều lần chạy bằng một truy vấn phiên bản (thay vì graphOfRun từng dòng). Lần chạy không còn đồ thì vắng mặt trong kết quả. */
export async function graphsOfRuns(tx: Tx, runs: RunRow[]): Promise<Map<string, Graph>> {
  const out = new Map<string, Graph>()
  const need = new Set<string>()
  for (const r of runs) { if (r.graphSnapshot) out.set(r.id, r.graphSnapshot); else if (r.versionId) need.add(r.versionId) }
  const vs = need.size ? await tx.select({ id: workflowVersion.id, graph: workflowVersion.graph }).from(workflowVersion).where(inArray(workflowVersion.id, [...need])) : []
  const byId = new Map(vs.map((v) => [v.id, v.graph]))
  for (const r of runs) { if (!out.has(r.id) && r.versionId && byId.has(r.versionId)) out.set(r.id, byId.get(r.versionId)!) }
  return out
}

export async function runInput(tx: Tx, master: Buffer, run: RunRow): Promise<unknown> {
  return openData(await wfKey(tx, master, run.spaceId), run.input, wfAad.runInput(run.id, run.spaceId))
}

/** seq = max + 1; người gọi đã khoá lần chạy (lockRun) nên không đua. */
export async function insertStepRun(tx: Tx, master: Buffer, p: { run: RunRow; stepId: string; attempt?: number; input: unknown; status?: 'running'; /** Số lần thử lại còn lại của dòng này (thử lại tự động); bỏ trống là null. */ retryLeft?: number }): Promise<StepRunRow> {
  const id = randomUUID()
  const key = await wfKey(tx, master, p.run.spaceId)
  const [m] = await tx.select({ m: max(workflowStepRun.seq) }).from(workflowStepRun).where(eq(workflowStepRun.runId, p.run.id))
  const [row] = await tx.insert(workflowStepRun).values({
    id, orgId: p.run.orgId, spaceId: p.run.spaceId, runId: p.run.id, stepId: p.stepId, seq: (m?.m ?? 0) + 1, attempt: p.attempt ?? 1, status: p.status ?? 'running', retryLeft: p.retryLeft ?? null,
    input: sealData(key, p.input ?? null, wfAad.step(id, p.run.spaceId, 'input')),
  }).returning()
  return row!
}

/** Gọi khi bước đang `running` hoặc `waiting`; xoá waitReason/dueAt (botRunId giữ lại để tra ngược). */
export async function finishStepRun(tx: Tx, master: Buffer, p: {
  stepRun: StepRunRow; status: 'succeeded' | 'failed' | 'skipped' | 'cancelled'; port?: string | null; output?: unknown; errorCode?: string | null; error?: string | null; now: Date
}): Promise<void> {
  const s = p.stepRun
  const key = await wfKey(tx, master, s.spaceId)
  await tx.update(workflowStepRun).set({
    status: p.status, port: p.port ?? null, errorCode: p.errorCode ?? null, error: p.error ?? null, endedAt: p.now, waitReason: null, dueAt: null,
    output: p.output === undefined ? null : sealData(key, p.output, wfAad.step(s.id, s.spaceId, 'output')),
  }).where(eq(workflowStepRun.id, s.id))
}

/** Gọi khi bước đang `running`: chuyển sang `waiting`. `state` và `botRunId` không truyền thì giữ nguyên. */
/** `retryLeft`, `errorCode`, `error` (chỉ thử lại tự động): lượt còn lại và lỗi của lần vừa hỏng, giữ trên dòng đang chờ. */
export async function parkStepRun(tx: Tx, master: Buffer, p: { stepRun: StepRunRow; reason: WaitReason; dueAt: Date | null; state?: unknown; botRunId?: string | null; retryLeft?: number; errorCode?: string; error?: string }): Promise<void> {
  const s = p.stepRun
  const key = await wfKey(tx, master, s.spaceId)
  await tx.update(workflowStepRun).set({
    status: 'waiting', waitReason: p.reason, dueAt: p.dueAt,
    ...(p.state === undefined ? {} : { state: sealData(key, p.state, wfAad.step(s.id, s.spaceId, 'state')) }),
    ...(p.botRunId === undefined ? {} : { botRunId: p.botRunId }),
    ...(p.retryLeft === undefined ? {} : { retryLeft: p.retryLeft, errorCode: p.errorCode ?? null, error: p.error ?? null }),
  }).where(eq(workflowStepRun.id, s.id))
}

export async function readStepState<T>(tx: Tx, master: Buffer, s: StepRunRow): Promise<T | null> {
  return openData<T>(await wfKey(tx, master, s.spaceId), s.state, wfAad.step(s.id, s.spaceId, 'state'))
}

export async function writeStepState(tx: Tx, master: Buffer, s: StepRunRow, state: unknown): Promise<void> {
  const key = await wfKey(tx, master, s.spaceId)
  await tx.update(workflowStepRun).set({ state: sealData(key, state, wfAad.step(s.id, s.spaceId, 'state')) }).where(eq(workflowStepRun.id, s.id))
}

/** Kết thúc (succeeded/failed/cancelled) thì đặt endedAt, trạng thái chưa kết thúc thì xoá endedAt và lỗi cũ (nếu không truyền error); chuyển sang running lần đầu thì đặt startedAt. */
export async function setRunStatus(tx: Tx, p: { runId: string; status: RunStatus; error?: string | null; now: Date }): Promise<void> {
  await tx.update(workflowRun).set({
    status: p.status, error: p.error ?? null,
    endedAt: ENDED.includes(p.status) ? p.now : null,
    ...(p.status === 'running' ? { startedAt: sql`coalesce(${workflowRun.startedAt}, ${p.now.toISOString()}::timestamptz)` } : {}),
  }).where(eq(workflowRun.id, p.runId))
}

async function openStepRows(tx: Tx, master: Buffer, rows: StepRunRow[]) {
  const keys = new Map<string, Buffer>()
  const out = []
  for (const s of rows) {
    let key = keys.get(s.spaceId)
    if (!key) { key = await wfKey(tx, master, s.spaceId); keys.set(s.spaceId, key) }
    out.push({
      ...s,
      inputData: openData(key, s.input, wfAad.step(s.id, s.spaceId, 'input')),
      outputData: openData(key, s.output, wfAad.step(s.id, s.spaceId, 'output')),
    })
  }
  return out
}

export async function stepRunsOf(tx: Tx, master: Buffer, run: RunRow): Promise<Array<StepRunRow & { inputData: unknown; outputData: unknown }>> {
  const rows = await tx.select().from(workflowStepRun).where(eq(workflowStepRun.runId, run.id)).orderBy(asc(workflowStepRun.seq))
  return openStepRows(tx, master, rows)
}

/** Bước succeeded (và skipped: dữ liệu ghim của lần thử bước), lần thử mới nhất theo stepId. */
export async function outputsOf(tx: Tx, master: Buffer, run: RunRow): Promise<Map<string, unknown>> {
  const rows = await tx.select().from(workflowStepRun).where(and(eq(workflowStepRun.runId, run.id), inArray(workflowStepRun.status, ['succeeded', 'skipped'])))
    .orderBy(asc(workflowStepRun.attempt), asc(workflowStepRun.seq))
  const key = await wfKey(tx, master, run.spaceId)
  const m = new Map<string, unknown>()
  for (const s of rows) m.set(s.stepId, openData(key, s.output, wfAad.step(s.id, s.spaceId, 'output')))
  return m
}

/** `before` + `beforeId` là con trỏ trang (createdAt cắt ms, id) của dòng cuối trang trước; thiếu beforeId thì chỉ so thời gian. */
export async function listRuns(tx: Tx, p: { workflowId: string; status?: RunStatus[]; mode?: 'real' | 'test'; before?: Date; beforeId?: string; limit: number }): Promise<Array<RunRow & { at: { stepId: string; status: string } | null }>> {
  const where = [eq(workflowRun.workflowId, p.workflowId), isNull(workflowRun.parentRunId)] // con mở từ bước của cha
  if (p.status?.length) where.push(inArray(workflowRun.status, p.status))
  if (p.mode) where.push(eq(workflowRun.mode, p.mode))
  const created = sql`date_trunc('milliseconds', ${workflowRun.createdAt})`
  const before = p.before?.toISOString()
  if (before) where.push(p.beforeId ? sql`(${created}, ${workflowRun.id}) < (${before}::timestamptz, ${p.beforeId})` : sql`${created} < ${before}::timestamptz`)
  const runs = await tx.select().from(workflowRun).where(and(...where)).orderBy(desc(created), desc(workflowRun.id)).limit(p.limit)
  return withAt(tx, runs)
}

/** Gắn bước đang chờ hoặc bước lỗi (`at`) cho từng lần chạy. */
export async function withAt(tx: Tx, runs: RunRow[]): Promise<Array<RunRow & { at: { stepId: string; status: string } | null }>> {
  if (!runs.length) return []
  const steps = await tx.select({ runId: workflowStepRun.runId, stepId: workflowStepRun.stepId, status: workflowStepRun.status }).from(workflowStepRun)
    .where(and(inArray(workflowStepRun.runId, runs.map((r) => r.id)), inArray(workflowStepRun.status, ['waiting', 'failed']))).orderBy(asc(workflowStepRun.seq))
  // Chỉ gán khi trạng thái bước khớp trạng thái lần chạy (waiting→bước waiting, failed→bước failed); bước lỗi cũ sau khi chạy lại không tính.
  const at = new Map<string, { stepId: string; status: string }>()
  const status = new Map(runs.map((r) => [r.id, r.status]))
  for (const s of steps) if (status.get(s.runId) === s.status) at.set(s.runId, { stepId: s.stepId, status: s.status })
  return runs.map((r) => ({ ...r, at: at.get(r.id) ?? null }))
}

/**
 * NC25: lần chạy lỗi bị chặn: bước lỗi cuối (theo seq) có mã LOOP_BLOCKED (chặn vòng gọi, chặn tạo lần chạy con). Runtime từ chối chạy lại các lần này.
 * Theo mã lỗi của bước, không theo chữ lỗi.
 */
export async function blockedRunIds(tx: Tx, runIds: string[]): Promise<Set<string>> {
  if (!runIds.length) return new Set()
  const steps = await tx.select({ runId: workflowStepRun.runId, errorCode: workflowStepRun.errorCode }).from(workflowStepRun)
    .where(and(inArray(workflowStepRun.runId, runIds), eq(workflowStepRun.status, 'failed'))).orderBy(asc(workflowStepRun.seq))
  const last = new Map<string, string | null>()
  for (const s of steps) last.set(s.runId, s.errorCode ?? null)
  return new Set([...last].filter(([, c]) => c === 'LOOP_BLOCKED').map(([id]) => id))
}

/** Bước đang chờ đã tới hạn. Giao dịch khác đang giữ thì bỏ qua (SKIP LOCKED). `exclude`: bước đang được xử lý hoặc vừa lỗi, bỏ khỏi lượt lấy. */
export async function dueStepRuns(tx: Tx, p: { now: Date; limit: number; exclude?: string[] }): Promise<StepRunRow[]> {
  return tx.select().from(workflowStepRun)
    .where(and(eq(workflowStepRun.status, 'waiting'), lte(workflowStepRun.dueAt, p.now), ...(p.exclude?.length ? [notInArray(workflowStepRun.id, p.exclude)] : [])))
    .orderBy(asc(workflowStepRun.dueAt)).limit(p.limit).for('update', { skipLocked: true })
}

export async function stepRunByBotRun(tx: Tx, botRunId: string): Promise<StepRunRow | null> {
  const [s] = await tx.select().from(workflowStepRun).where(eq(workflowStepRun.botRunId, botRunId))
  return s ?? null
}

export async function waitingStepOf(tx: Tx, runId: string, reason?: WaitReason): Promise<StepRunRow | null> {
  const where = [eq(workflowStepRun.runId, runId), eq(workflowStepRun.status, 'waiting')]
  if (reason) where.push(eq(workflowStepRun.waitReason, reason))
  const [s] = await tx.select().from(workflowStepRun).where(and(...where)).orderBy(desc(workflowStepRun.seq)).limit(1)
  return s ?? null
}

/** Chỉ lần chạy 'running' (hạn mức 20/space); queued và waiting không tính. */
export async function countRunning(tx: Tx, spaceId: string): Promise<number> {
  const [r] = await tx.select({ n: count() }).from(workflowRun).where(and(eq(workflowRun.spaceId, spaceId), eq(workflowRun.status, 'running')))
  return r?.n ?? 0
}

/** Chỉ lần chạy thật; chạy thử không tính. `form`: chỉ lần kích hoạt bằng biểu mẫu; `other`: mọi kích hoạt còn lại; bỏ trống: tất cả. */
export async function countRealRunsLastHour(tx: Tx, workflowId: string, now: Date, kind?: 'form' | 'other'): Promise<number> {
  const [r] = await tx.select({ n: count() }).from(workflowRun)
    .where(and(eq(workflowRun.workflowId, workflowId), eq(workflowRun.mode, 'real'), isNull(workflowRun.parentRunId), gte(workflowRun.createdAt, new Date(now.getTime() - 3600_000)),
      kind === 'form' ? eq(workflowRun.trigger, 'form') : kind === 'other' ? ne(workflowRun.trigger, 'form') : undefined))
  return r?.n ?? 0
}

/** Đầu ra mới nhất theo stepId từ các lần chạy thử của workflow (dữ liệu mẫu cho trình soạn). */
export async function lastTestOutputs(tx: Tx, master: Buffer, workflowId: string): Promise<Map<string, unknown>> {
  const [w] = await tx.select({ spaceId: workflow.spaceId }).from(workflow).where(eq(workflow.id, workflowId))
  const m = new Map<string, unknown>()
  if (!w) return m
  const rows = await tx.selectDistinctOn([workflowStepRun.stepId], { s: workflowStepRun }).from(workflowStepRun)
    .innerJoin(workflowRun, eq(workflowRun.id, workflowStepRun.runId))
    .where(and(eq(workflowRun.workflowId, workflowId), eq(workflowRun.mode, 'test'), isNull(workflowRun.parentRunId), eq(workflowStepRun.status, 'succeeded')))
    .orderBy(asc(workflowStepRun.stepId), desc(workflowRun.createdAt), desc(workflowRun.id), desc(workflowStepRun.seq))
  const key = await wfKey(tx, master, w.spaceId)
  for (const { s } of rows) m.set(s.stepId, openData(key, s.output, wfAad.step(s.id, s.spaceId, 'output')))
  return m
}
