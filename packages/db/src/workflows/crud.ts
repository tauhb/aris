// NC19: workflow, nháp, ghim, phiên bản, bật/tắt và routine ẩn. Mọi hàm chạy trong transaction của người gọi.
// Thứ tự khoá (B6), luôn đi từ ngoài vào trong để hai giao dịch không chờ vòng nhau:
//   1. advisory `wf-run:<spaceId>` (engine: start, retry, promoteQueued; đếm chỗ chạy của space)
//   2. dòng workflow_run (`lockRun`, FOR UPDATE), nhiều dòng thì theo id tăng dần
//   3. dòng workflow (`lockWorkflow`, FOR UPDATE): sửa nháp, xuất bản, bật/tắt, xoá
// Không trộn khoá: bước chạy dài (`call` ra ngoài) không giữ khoá nào; quay lại khoá lại từ đầu theo thứ tự trên.
import { randomBytes } from 'node:crypto'
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, max, notInArray, sql } from 'drizzle-orm'
import { GraphZ, isTriggerKind, newStepId, STEP_CONFIG, triggerOf, validateGraph, WORKFLOW_LIMITS, type Graph } from '@aris/contracts/workflows'
import type { Db } from '../client.ts'
import { seal, sealJson } from '../crypto.ts'
import { checkTableTrigger, checkTrigger, RoutineError, rotateRoutineKey, routineAad, routineTimezone } from '../routines.ts'
import { nextRun, validTimezone, type Trigger } from '../schedule.ts'
import { bot, routine, space, workflow, workflowRun, workflowVersion } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { openData, sealData, WorkflowError, wfAad, wfKey } from './seal.ts'

export type WorkflowRow = typeof workflow.$inferSelect
type VersionRow = typeof workflowVersion.$inferSelect
type TriggerInfo = { routineId: string | null; webhookKey: string | null; formCode: string | null }

const DAY = 24 * 3600_000
const hiddenName = (id: string) => `workflow:${id}`
const newFormCode = () => randomBytes(16).toString('base64url')

function checkName(name: string): string {
  const n = name.trim()
  if (!n || n.length > WORKFLOW_LIMITS.name) throw new WorkflowError('INVALID', `Tên quy trình phải có từ 1 đến ${WORKFLOW_LIMITS.name} ký tự`)
  return n
}

/** Chuyển lỗi của lớp routine sang lỗi workflow (giữ câu tiếng Việt). */
const fromRoutine = (e: unknown): never => {
  if (e instanceof RoutineError) throw new WorkflowError(e.code === 'NOT_FOUND' ? 'NOT_FOUND' : e.code === 'LIMIT' ? 'LIMIT' : 'INVALID', e.message)
  throw e
}

function parseGraph(g: unknown): Graph {
  if (Array.isArray((g as Graph | undefined)?.steps) && (g as Graph).steps.length > WORKFLOW_LIMITS.steps) {
    throw new WorkflowError('LIMIT', `Quy trình tối đa ${WORKFLOW_LIMITS.steps} bước`)
  }
  const r = GraphZ.safeParse(g)
  if (!r.success) throw new WorkflowError('INVALID', 'Đồ quy trình không hợp lệ')
  return r.data
}

export async function lockWorkflow(tx: Tx, id: string): Promise<WorkflowRow> {
  const [w] = await tx.select().from(workflow).where(eq(workflow.id, id)).for('update')
  if (!w) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy quy trình')
  return w
}

/** Workflow đã lưu trữ chỉ đọc: sửa nháp, ghim, tên, xuất bản đều CONFLICT. */
const assertLive = (w: WorkflowRow) => {
  if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không sửa được')
}

/** Kiểm trước khi xuất bản (trước cả kiểm đồ): chưa lưu trữ, ghi chú không quá dài. Trả ghi chú đã cắt khoảng trắng (rỗng thành null). */
export function assertPublishable(w: WorkflowRow, note: string | null | undefined): string | null {
  assertLive(w)
  const n = note?.trim() || null
  if (n && n.length > WORKFLOW_LIMITS.note) throw new WorkflowError('INVALID', `Ghi chú tối đa ${WORKFLOW_LIMITS.note} ký tự`)
  return n
}

/** Kiểu kích hoạt của phiên bản hiện hành (null: chưa xuất bản). */
async function currentTriggerKind(tx: Tx, w: WorkflowRow): Promise<string | null> {
  if (!w.currentVersionId) return null
  const [v] = await tx.select({ graph: workflowVersion.graph }).from(workflowVersion).where(eq(workflowVersion.id, w.currentVersionId))
  return v ? (triggerOf(v.graph)?.kind ?? null) : null
}

export async function createWorkflow(tx: Tx, p: { orgId: string; spaceId: string; userId: string; name: string; graph?: Graph }): Promise<WorkflowRow> {
  const name = checkName(p.name)
  const graph = p.graph ? parseGraph(p.graph) : { steps: [{ id: newStepId(), kind: 'trigger.manual' as const, name: 'Kích hoạt', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] }
  // Khoá dòng space để hai lần tạo cùng lúc không vượt trần.
  await tx.select({ id: space.id }).from(space).where(eq(space.id, p.spaceId)).for('update')
  const [n] = await tx.select({ n: count() }).from(workflow).where(and(eq(workflow.spaceId, p.spaceId), isNull(workflow.archivedAt)))
  if ((n?.n ?? 0) >= WORKFLOW_LIMITS.perSpace) throw new WorkflowError('LIMIT', `Mỗi space tối đa ${WORKFLOW_LIMITS.perSpace} quy trình`)
  const [row] = await tx.insert(workflow).values({ orgId: p.orgId, spaceId: p.spaceId, createdBy: p.userId, name, draft: graph }).returning()
  return row!
}

export async function getWorkflow(tx: Tx, id: string): Promise<WorkflowRow> {
  const [w] = await tx.select().from(workflow).where(eq(workflow.id, id))
  if (!w) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy quy trình')
  return w
}

/** Danh sách kèm lần chạy thật gần nhất và số lần chạy thật 7 ngày qua. Lần chạy thử không tính. */
export async function listWorkflows(tx: Tx, p: { spaceId: string; archived?: boolean }): Promise<Array<WorkflowRow & { lastRun: { id: string; status: string; at: Date } | null; runs7d: number }>> {
  const rows = await tx.select().from(workflow)
    .where(and(eq(workflow.spaceId, p.spaceId), p.archived ? isNotNull(workflow.archivedAt) : isNull(workflow.archivedAt)))
    .orderBy(desc(workflow.updatedAt), asc(workflow.id))
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const last = await tx.selectDistinctOn([workflowRun.workflowId], { workflowId: workflowRun.workflowId, id: workflowRun.id, status: workflowRun.status, at: workflowRun.createdAt })
    .from(workflowRun).where(and(inArray(workflowRun.workflowId, ids), eq(workflowRun.mode, 'real'), isNull(workflowRun.parentRunId)))
    .orderBy(workflowRun.workflowId, desc(workflowRun.createdAt))
  const week = await tx.select({ workflowId: workflowRun.workflowId, n: count() }).from(workflowRun)
    .where(and(inArray(workflowRun.workflowId, ids), eq(workflowRun.mode, 'real'), isNull(workflowRun.parentRunId), gte(workflowRun.createdAt, new Date(Date.now() - 7 * DAY))))
    .groupBy(workflowRun.workflowId)
  const lastOf = new Map(last.map((l) => [l.workflowId, { id: l.id, status: l.status, at: l.at }]))
  const nOf = new Map(week.map((w) => [w.workflowId, w.n]))
  return rows.map((r) => ({ ...r, lastRun: lastOf.get(r.id) ?? null, runs7d: nOf.get(r.id) ?? 0 }))
}

/** Lưu nháp theo revision; không kiểm đồ (nháp được phép dở dang). */
export async function saveWorkflowDraft(tx: Tx, p: { id: string; graph: Graph; revision: number }): Promise<{ revision: number }> {
  const graph = parseGraph(p.graph)
  const [row] = await tx.update(workflow).set({ draft: graph, draftRevision: sql`${workflow.draftRevision} + 1`, updatedAt: new Date() })
    .where(and(eq(workflow.id, p.id), eq(workflow.draftRevision, p.revision), isNull(workflow.archivedAt))).returning({ revision: workflow.draftRevision })
  if (row) return { revision: row.revision }
  assertLive(await getWorkflow(tx, p.id))
  throw new WorkflowError('STALE', 'Quy trình đã được người khác sửa, hãy tải lại')
}

/** Ghim: kết quả mẫu của từng bước (mã hoá), mỗi bước tối đa 64 KB. */
export async function savePins(tx: Tx, master: Buffer, p: { id: string; pins: Record<string, unknown> }): Promise<void> {
  const w = await getWorkflow(tx, p.id)
  assertLive(w)
  const key = await wfKey(tx, master, w.spaceId)
  const aad = wfAad.pins(w.id, w.spaceId)
  // Chỉ giữ ghim của bước còn trong nháp (khoá lạ bị bỏ).
  const ids = new Set(w.draft.steps.map((s) => s.id))
  const pins = Object.fromEntries(Object.entries(p.pins).filter(([k]) => ids.has(k)))
  for (const v of Object.values(pins)) sealData(key, v, aad)
  await tx.update(workflow).set({ draftPins: sealJson(key, pins, aad), updatedAt: new Date() }).where(eq(workflow.id, w.id))
}

export async function readPins(tx: Tx, master: Buffer, row: WorkflowRow): Promise<Record<string, unknown>> {
  if (row.draftPins == null) return {}
  return openData<Record<string, unknown>>(await wfKey(tx, master, row.spaceId), row.draftPins, wfAad.pins(row.id, row.spaceId)) ?? {}
}

export async function renameWorkflow(tx: Tx, p: { id: string; name?: string; description?: string | null }): Promise<void> {
  const set: Partial<typeof workflow.$inferInsert> = { updatedAt: new Date() }
  if (p.name !== undefined) set.name = checkName(p.name)
  if (p.description !== undefined) {
    const d = p.description?.trim() || null
    if (d && d.length > WORKFLOW_LIMITS.description) throw new WorkflowError('INVALID', `Mô tả tối đa ${WORKFLOW_LIMITS.description} ký tự`)
    set.description = d
  }
  const done = await tx.update(workflow).set(set).where(and(eq(workflow.id, p.id), isNull(workflow.archivedAt))).returning({ id: workflow.id })
  if (!done.length) assertLive(await getWorkflow(tx, p.id))
}

/** Xuất bản nháp thành phiên bản mới (đồ phải hợp lệ), giữ 50 bản mới nhất; đang bật thì đồng bộ kích hoạt. */
export async function publishWorkflowVersion(tx: Tx, master: Buffer, p: { id: string; userId: string; note: string | null; /** Workflow đang bật: người xuất bản trở thành người chạy (đã kiểm quyền ở nơi gọi). */ runAs?: string
  /** NC25: bản con đã ghim `{stepId: versionId}` (API đã kiểm bằng `pinnedChildren`). */ children?: Record<string, string>
  /** NC25: nơi gọi đã kiểm đồ (validateGraph) trong cùng giao dịch đã khoá: không kiểm lại. */ validated?: boolean
  /** Mốc của lần xuất bản (mặc định giờ hiện tại; test đặt đồng hồ). */ now?: Date }): Promise<{ versionId: string; version: number; webhookKey: string | null }> {
  const w = await lockWorkflow(tx, p.id)
  const note = assertPublishable(w, p.note)
  const graph = w.draft
  const issues = p.validated ? [] : validateGraph(graph)
  if (issues.length) throw new WorkflowError('INVALID', issues[0]!.message, { issues })
  const [m] = await tx.select({ v: max(workflowVersion.version) }).from(workflowVersion).where(eq(workflowVersion.workflowId, w.id))
  const version = (m?.v ?? 0) + 1
  const [v] = await tx.insert(workflowVersion).values({ orgId: w.orgId, spaceId: w.spaceId, workflowId: w.id, version, graph, note, publishedBy: p.userId, children: p.children ?? null }).returning({ id: workflowVersion.id })
  const [row] = await tx.update(workflow).set({ currentVersionId: v!.id, updatedAt: new Date(), ...(w.status === 'on' && p.runAs ? { runAs: p.runAs } : {}) }).where(eq(workflow.id, w.id)).returning()
  const old = await tx.select({ id: workflowVersion.id }).from(workflowVersion).where(eq(workflowVersion.workflowId, w.id))
    .orderBy(desc(workflowVersion.version)).offset(WORKFLOW_LIMITS.versionsKept)
  if (old.length) {
    const used = await tx.selectDistinct({ id: workflowRun.versionId }).from(workflowRun).where(inArray(workflowRun.versionId, old.map((o) => o.id)))
    const keep = used.map((u) => u.id).filter((x): x is string => x != null)
    keep.push(...await pinnedVersionIds(tx, w.spaceId, old.map((o) => o.id)))
    await tx.delete(workflowVersion).where(and(inArray(workflowVersion.id, old.map((o) => o.id)), keep.length ? notInArray(workflowVersion.id, keep) : undefined))
  }
  // Đang bật mà đổi sang webhook thì khoá mới chỉ trả ở đây một lần.
  // NC25b: người bật đổi (người xuất bản thành người chạy) thì Email tới tính thư từ lúc này, không đọc thư cũ của người mới.
  const sync = row!.status === 'on' ? await syncTrigger(tx, master, row!, graph, p.now ?? new Date(), { freshMail: w.runAs !== row!.runAs }) : null
  return { versionId: v!.id, version, webhookKey: sync?.webhookKey ?? null }
}

/** R9: trong `ids`, các phiên bản đang bị ghim trong `children` của một phiên bản hiện hành, hoặc của phiên bản mà lần chạy chưa kết thúc đang dùng. Không được dọn. */
async function pinnedVersionIds(tx: Tx, spaceId: string, ids: string[]): Promise<string[]> {
  // Gốc: bản hiện hành và bản của lần chạy chưa kết thúc; đi theo `children` tới hết (con của con cũng được giữ).
  const r = await tx.execute(sql`
    with recursive reach(id) as (
      select current_version_id from workflow where space_id = ${spaceId} and current_version_id is not null
      union select version_id from workflow_run where space_id = ${spaceId} and version_id is not null and status in ('queued','running','waiting')
      union select pinned.v from reach join workflow_version wv on wv.id = reach.id, jsonb_each_text(wv.children) as pinned(k, v) where wv.children is not null
    )
    select id from reach where id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)
  return (r.rows as Array<{ id: string }>).map((x) => x.id)
}

export async function listVersions(tx: Tx, id: string): Promise<Array<{ id: string; version: number; note: string | null; publishedBy: string | null; createdAt: Date }>> {
  return tx.select({ id: workflowVersion.id, version: workflowVersion.version, note: workflowVersion.note, publishedBy: workflowVersion.publishedBy, createdAt: workflowVersion.createdAt })
    .from(workflowVersion).where(eq(workflowVersion.workflowId, id)).orderBy(desc(workflowVersion.version))
}

export async function getVersion(tx: Tx, versionId: string): Promise<VersionRow> {
  const [v] = await tx.select().from(workflowVersion).where(eq(workflowVersion.id, versionId))
  if (!v) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy phiên bản')
  return v
}

/** Chép đồ của phiên bản vào nháp (revision phải khớp). */
export async function restoreToDraft(tx: Tx, p: { id: string; versionId: string; revision: number }): Promise<{ revision: number }> {
  const v = await getVersion(tx, p.versionId)
  if (v.workflowId !== p.id) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy phiên bản')
  return saveWorkflowDraft(tx, { id: p.id, graph: v.graph, revision: p.revision })
}

async function hiddenRoutine(tx: Tx, workflowId: string) {
  const [r] = await tx.select().from(routine).where(and(eq(routine.workflowId, workflowId), isNull(routine.archivedAt))).for('update')
  return r ?? null
}

/** Bot giữ chỗ cho routine ẩn: bot đầu tiên đồ dùng ở bot.task, không thì bot đầu tiên của space. */
async function placeholderBot(tx: Tx, spaceId: string, graph: Graph): Promise<string> {
  const live = and(eq(bot.spaceId, spaceId), isNull(bot.archivedAt), isNull(bot.deletedAt))
  for (const s of graph.steps) {
    if (s.kind !== 'bot.task') continue
    const id = (s.config as { botId?: unknown } | null)?.botId
    if (typeof id !== 'string') continue
    const [b] = await tx.select({ id: bot.id }).from(bot).where(and(live, eq(bot.id, id)))
    if (b) return b.id
  }
  const [b] = await tx.select({ id: bot.id }).from(bot).where(live).orderBy(asc(bot.createdAt), asc(bot.id)).limit(1)
  if (!b) throw new WorkflowError('INVALID', 'Space cần ít nhất một bot để chạy theo lịch')
  return b.id
}

/**
 * Đồng bộ kích hoạt theo đồ đang hiện hành: routine ẩn (lịch, webhook, dòng mới), mã biểu mẫu, hoặc mốc Email tới. Cần runAs của workflow.
 * NC25b Email tới: `mail_since` = `now` khi bật (`freshMail`), khi người bật đổi, hay khi bản đang bật mới chuyển sang Email tới; kích hoạt khác thì bỏ mốc.
 * Con trỏ quét (workflow_mail_cursor) chỉ runtime ghi: thấy mốc đổi thì đặt lại con trỏ từ mốc đó.
 */
export async function syncTrigger(tx: Tx, master: Buffer, wf: WorkflowRow, graph: Graph, now: Date, o: { freshMail?: boolean } = {}): Promise<TriggerInfo> {
  const step = triggerOf(graph)
  const cur = await hiddenRoutine(tx, wf.id)
  const kind = step && isTriggerKind(step.kind) ? step.kind : null
  if (kind === 'trigger.email' ? o.freshMail || !wf.mailSince : wf.mailSince) {
    await tx.update(workflow).set({ mailSince: kind === 'trigger.email' ? now : null }).where(eq(workflow.id, wf.id))
  }
  let trigger: Trigger | null = null
  let timezone: string | null = null
  const badConfig = () => new WorkflowError('INVALID', 'Cấu hình kích hoạt không hợp lệ')
  try {
    if (kind === 'trigger.schedule') {
      const c = STEP_CONFIG['trigger.schedule'].safeParse(step!.config)
      if (!c.success) throw badConfig()
      if (!validTimezone(c.data.timezone)) throw new WorkflowError('INVALID', 'Múi giờ không hợp lệ')
      trigger = checkTrigger(c.data.schedule, now); timezone = c.data.timezone
    } else if (kind === 'trigger.webhook') {
      trigger = { kind: 'webhook' }
    } else if (kind === 'trigger.table_row') {
      const c = STEP_CONFIG['trigger.table_row'].safeParse(step!.config)
      if (!c.success) throw badConfig()
      // on/watch chỉ ghi khi khác mặc định: bộ giao và hasRowUpdateListener coi thiếu `on` là dòng mới.
      trigger = { kind: 'table_row', tableId: c.data.tableId, filters: c.data.filters, ...(c.data.on !== 'created' ? { on: c.data.on } : {}), ...(c.data.watch.length ? { watch: c.data.watch } : {}) }
      await checkTableTrigger(tx, wf.spaceId, trigger)
    }
  } catch (e) {
    // Chỉ đổi lỗi kiểm cấu hình; lỗi hạ tầng (DB, mạng) ném tiếp.
    if (e instanceof RoutineError) return fromRoutine(e)
    throw e
  }

  let formCode = wf.formCode
  if (kind === 'trigger.form') {
    if (!formCode) {
      formCode = newFormCode()
      await tx.update(workflow).set({ formCode, updatedAt: now }).where(eq(workflow.id, wf.id))
    }
  } else formCode = null

  if (!trigger) {
    if (cur) await tx.update(routine).set({ archivedAt: now, enabled: false, nextRunAt: null, updatedAt: now }).where(eq(routine.id, cur.id))
    return { routineId: null, webhookKey: null, formCode }
  }

  const runAs = wf.runAs
  if (!runAs) throw new WorkflowError('INVALID', 'Quy trình chưa có người chạy')
  const botId = await placeholderBot(tx, wf.spaceId, graph)
  const tz = timezone ?? await routineTimezone(tx, `user:${runAs}`)
  const common = { botId, trigger, timezone: tz, createdBy: `user:${runAs}`, userId: runAs, enabled: true, nextRunAt: nextRun(trigger, tz, now), backoffUntil: null, failCount: 0, watchState: null, updatedAt: now }
  let routineId: string
  if (cur) {
    // Đổi kiểu kích hoạt thì khoá webhook cũ hết giá trị.
    await tx.update(routine).set({ ...common, ...(trigger.kind !== 'webhook' ? { webhookKeyHash: null } : {}) }).where(eq(routine.id, cur.id))
    routineId = cur.id
  } else {
    routineId = crypto.randomUUID()
    const key = await wfKey(tx, master, wf.spaceId)
    await tx.insert(routine).values({
      id: routineId, orgId: wf.orgId, spaceId: wf.spaceId, name: hiddenName(wf.id), instruction: seal(key, '', routineAad(routineId, wf.spaceId)),
      kind: 'workflow', workflowId: wf.id, ...common,
    })
  }
  let webhookKey: string | null = null
  if (trigger.kind === 'webhook' && !(cur?.webhookKeyHash)) {
    webhookKey = (await rotateRoutineKey(tx, master, routineId).catch(fromRoutine)).key
  }
  return { routineId, webhookKey, formCode }
}

/** Bật: cần phiên bản hiện hành; runAs là người bật. Tắt: status 'off' và tắt routine ẩn. */
export async function setEnabled(tx: Tx, master: Buffer, p: { id: string; on: boolean; userId: string; now: Date }): Promise<TriggerInfo> {
  const w = await lockWorkflow(tx, p.id)
  if (!p.on) {
    await tx.update(workflow).set({ status: 'off', updatedAt: p.now }).where(eq(workflow.id, w.id))
    const cur = await hiddenRoutine(tx, w.id)
    if (cur) await tx.update(routine).set({ enabled: false, nextRunAt: null, updatedAt: p.now }).where(eq(routine.id, cur.id))
    return { routineId: cur?.id ?? null, webhookKey: null, formCode: (await currentTriggerKind(tx, w)) === 'trigger.form' ? w.formCode : null }
  }
  if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không bật được')
  if (!w.currentVersionId) throw new WorkflowError('INVALID', 'Cần xuất bản quy trình trước khi bật')
  const v = await getVersion(tx, w.currentVersionId)
  const [row] = await tx.update(workflow).set({ status: 'on', runAs: p.userId, failStreak: 0, updatedAt: p.now }).where(eq(workflow.id, w.id)).returning()
  return syncTrigger(tx, master, row!, v.graph, p.now, { freshMail: true })
}

export async function rotateWebhookKey(tx: Tx, master: Buffer, id: string): Promise<{ key: string }> {
  assertLive(await lockWorkflow(tx, id))
  const cur = await hiddenRoutine(tx, id)
  if (!cur) throw new WorkflowError('INVALID', 'Quy trình này không nhận webhook')
  return rotateRoutineKey(tx, master, cur.id).catch(fromRoutine)
}

export async function rotateFormCode(tx: Tx, id: string): Promise<{ formCode: string }> {
  const w = await lockWorkflow(tx, id)
  assertLive(w)
  if (!w.formCode || (await currentTriggerKind(tx, w)) !== 'trigger.form') throw new WorkflowError('INVALID', 'Quy trình này không kích hoạt bằng biểu mẫu')
  const formCode = newFormCode()
  await tx.update(workflow).set({ formCode, updatedAt: new Date() }).where(eq(workflow.id, id))
  return { formCode }
}

/** Biểu mẫu công khai: chỉ quy trình đang bật, chưa lưu trữ, và phiên bản hiện hành còn kích hoạt bằng biểu mẫu. */
export async function workflowByForm(tx: Tx | Db, code: string): Promise<(WorkflowRow & { graph: Graph }) | null> {
  const [r] = await (tx as Db).select({ w: workflow, graph: workflowVersion.graph }).from(workflow)
    .innerJoin(workflowVersion, eq(workflowVersion.id, workflow.currentVersionId))
    .where(and(eq(workflow.formCode, code), eq(workflow.status, 'on'), isNull(workflow.archivedAt)))
  if (!r || triggerOf(r.graph)?.kind !== 'trigger.form') return null
  return { ...r.w, graph: r.graph }
}

export async function archiveWorkflow(tx: Tx, p: { id: string; now: Date }): Promise<boolean> {
  const done = await tx.update(workflow).set({ status: 'off', archivedAt: p.now, updatedAt: p.now }).where(and(eq(workflow.id, p.id), isNull(workflow.archivedAt))).returning({ id: workflow.id })
  // Lưu trữ lần hai: không làm gì (không đổi mốc lưu trữ), trả false để nơi gọi không ghi nhật ký thêm.
  if (!done.length) { await getWorkflow(tx, p.id); return false }
  await tx.update(routine).set({ enabled: false, nextRunAt: null, updatedAt: p.now }).where(and(eq(routine.workflowId, p.id), isNull(routine.archivedAt)))
  return true
}

/** Xoá hẳn; version, run, routine ẩn... xoá theo. Khoá các lần chạy và mọi hậu duệ của chúng (con ở workflow khác cũng bị xoá cascade) theo id tăng dần trước, rồi mới khoá workflow. */
export async function deleteWorkflow(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`
    select id from workflow_run where id in (
      with recursive d(id) as (
        select id from workflow_run where workflow_id = ${id}
        union select r.id from workflow_run r join d on r.parent_run_id = d.id
      ) select id from d
    ) order by id for update`)
  await lockWorkflow(tx, id)
  await tx.delete(workflow).where(eq(workflow.id, id))
}

/** Người rời space: tắt workflow họ đang chạy thay (và routine ẩn), rồi bỏ run_as của mọi workflow của họ trong space (cả workflow đang tắt). Trả `off`: id workflow vừa chuyển từ bật sang tắt; `dropped`: id workflow vừa bỏ run_as (RETURNING của chính câu cập nhật, nên không đua với người gán run_as ngay trước đó). */
export async function disableWorkflowsOfPerson(tx: Tx, p: { spaceId: string; userId: string }): Promise<{ off: string[]; dropped: string[] }> {
  const now = new Date()
  const done = await tx.update(workflow).set({ status: 'off', updatedAt: now })
    .where(and(eq(workflow.spaceId, p.spaceId), eq(workflow.runAs, p.userId), eq(workflow.status, 'on'))).returning({ id: workflow.id })
  const ids = done.map((d) => d.id)
  if (ids.length) await tx.update(routine).set({ enabled: false, nextRunAt: null, updatedAt: now }).where(and(inArray(routine.workflowId, ids), isNull(routine.archivedAt)))
  const dropped = await tx.update(workflow).set({ runAs: null, updatedAt: now }).where(and(eq(workflow.spaceId, p.spaceId), eq(workflow.runAs, p.userId))).returning({ id: workflow.id })
  return { off: ids, dropped: dropped.map((d) => d.id) }
}
