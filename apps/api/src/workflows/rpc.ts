// NC19: RPC workflows.* (workflow, nháp, ghim, phiên bản, bật tắt). Mọi thủ tục chạy dưới withTenant: RLS giới hạn trong space của người gọi,
// workflow ngoài space trả NOT_FOUND y hệt không tồn tại. Nhật ký quản trị ghi bằng db hệ thống sau khi thao tác xong.
import { ORPCError } from '@orpc/server'
import { and, count, desc, eq, gte, inArray, isNull, notInArray, or, sql } from 'drizzle-orm'
import { kindOf, toolPerm } from '@aris/contracts'
import { approvalIssues, triggerOf, validateGraph, WORKFLOW_LIMITS, type Alert, type Callers, type Graph, type Step } from '@aris/contracts/workflows'
import {
  archiveWorkflow, assertPublishable, callersOf, parseCallers, childApprovalIssues, childCounts, listChildRuns, childTaintSources, createWorkflow, pickSpaceConnection, pinnedChildren, writesOfTree, resolveSpaceConnections, writesOf, decideApproval, deleteWorkflow, disableWorkflowsOfPerson, dropApprover, getVersion, getWorkflow, graphOfRun, graphsOfRuns, linkToken, listRuns, blockedRunIds, listVersions, listWorkflows, lockWorkflow, notify, notifyIn, publishWorkflowVersion,
  readPins, recordAudit, renameWorkflow, restoreToDraft, rotateFormCode, rotateWebhookKey, runInput, saveWorkflowDraft, savePins, schema, setEnabled, stepRunsOf, waitingStepOf, WorkflowError, workflowLinkSecret, withTenant,
  type AuditAction, type RunRow, type Tx, type WorkflowRow, type WriteOf,
} from '@aris/db'
import type { AppDeps } from '../app.ts'
import { spaceOf } from '../approvals.ts'
import { rpcFail } from '../bot-version-common.ts'
import { memberThreadIds } from '../channels/inbox.ts'
import { needFeature, staffChannel, type ChCtx } from '../channels/service.ts'
import { RuntimeError } from '../runtime-client.ts'
import { givenIn, labelled, requireConsent, type ConsentGiven } from './consent.ts'

type Tenant = Parameters<typeof withTenant>[1]
export type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string }
type Db = AppDeps['systemDb']

const ACTIVE_RUN = ['queued', 'running', 'waiting']
const GMAIL_MISSING = 'Cần nối Google trước khi bật'
const isDeadlock = (e: unknown): boolean => (e as { code?: string })?.code === '40P01' || (e as { cause?: { code?: string } })?.cause?.code === '40P01'
/** Chạy lại đúng một lần khi Postgres báo deadlock (40P01): giao dịch cũ đã rollback nên làm lại từ đầu là an toàn. */
export async function retryDeadlock<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch (e) { if (!isDeadlock(e)) throw e; return fn() }
}
export const tx_ = <T>(c: Ctx, fn: (tx: Tx) => Promise<T>) => retryDeadlock(() => withTenant(c.deps.appDb, c.tenant, fn))
/** Khoá theo người: bật/xuất bản (chạy dưới tên người này) và gỡ người khỏi space xếp hàng với nhau, nên không còn workflow bật dưới tên người vừa bị gỡ. */
export const personLock = (tx: Tx, userId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`wf-person:${userId}`}, 0))`)
const origin = (u: string) => u.replace(/\/+$/, '')
const iso = (d: Date) => d.toISOString()

/** Lỗi nghiệp vụ thành lỗi RPC; lỗi lạ chỉ ghi log, người dùng nhận câu chung (không lộ tên nội bộ). */
export const guard = <T>(p: Promise<T>): Promise<T> => p.catch((e: unknown) => {
  try { rpcFail(e) } catch (out) {
    if (out instanceof ORPCError) throw out
    console.error('[workflow] lỗi chưa biết:', (e as Error)?.name, (e as Error)?.message)
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Có lỗi xảy ra, anh/chị thử lại sau.' })
  }
  throw e
})

/** Nhật ký quản trị: aris_app không ghi được audit_event nên ghi bằng db hệ thống. */
const audit = (c: Ctx, action: AuditAction, targetId: string, detail?: Record<string, unknown>) =>
  c.deps.systemDb.transaction((tx) => recordAudit(tx, { orgId: c.orgId, actorUserId: c.user.id, action, targetKind: 'workflow', targetId, detail }))

/** Workflow thấy được (RLS) hoặc NOT_FOUND. */
export const visible = (tx: Tx, id: string): Promise<WorkflowRow> => getWorkflow(tx, id)

async function namesOf(db: Db, ids: Array<string | null>): Promise<Map<string, string>> {
  const u = [...new Set(ids.filter((x): x is string => !!x))]
  const rows = u.length ? await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, u)) : []
  return new Map(rows.map((r) => [r.id, r.name]))
}

/** Kiểu kích hoạt của phiên bản hiện hành; chưa xuất bản thì theo bản nháp. */
async function triggerKinds(tx: Tx, rows: WorkflowRow[]): Promise<Map<string, string | null>> {
  const ids = rows.flatMap((r) => (r.currentVersionId ? [r.currentVersionId] : []))
  const vs = ids.length ? await tx.select({ id: schema.workflowVersion.id, graph: schema.workflowVersion.graph }).from(schema.workflowVersion).where(inArray(schema.workflowVersion.id, ids)) : []
  const byId = new Map(vs.map((v) => [v.id, v.graph]))
  return new Map(rows.map((r) => [r.id, triggerOf((r.currentVersionId ? byId.get(r.currentVersionId) : null) ?? r.draft)?.kind ?? null]))
}

const summaryOf = (r: WorkflowRow & { lastRun: { id: string; status: string; at: Date } | null; runs7d: number }, kind: string | null) => ({
  id: r.id, name: r.name, description: r.description, status: r.status, triggerKind: kind as never,
  lastRun: r.lastRun ? { id: r.lastRun.id, status: r.lastRun.status as never, at: iso(r.lastRun.at) } : null,
  runs7d: r.runs7d, updatedAt: iso(r.updatedAt), archivedAt: r.archivedAt ? iso(r.archivedAt) : null, currentVersionId: r.currentVersionId ?? null,
})

export async function listW(c: Ctx, input: { spaceId: string; archived?: boolean }) {
  await spaceOf(c, input.spaceId)
  return guard(tx_(c, async (tx) => {
    const rows = await listWorkflows(tx, { spaceId: input.spaceId, archived: input.archived ?? false })
    const kinds = await triggerKinds(tx, rows)
    return rows.map((r) => summaryOf(r, kinds.get(r.id) ?? null))
  }))
}

export async function getW(c: Ctx, input: { id: string }) {
  const { w, pins, version, routine, kind, last, runs7d, alertIds, appPages } = await guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    const [lastRow] = await tx.select({ id: schema.workflowRun.id, status: schema.workflowRun.status, at: schema.workflowRun.createdAt }).from(schema.workflowRun)
      .where(and(eq(schema.workflowRun.workflowId, w.id), eq(schema.workflowRun.mode, 'real'), isNull(schema.workflowRun.parentRunId))).orderBy(desc(schema.workflowRun.createdAt)).limit(1)
    const [week] = await tx.select({ n: count() }).from(schema.workflowRun)
      .where(and(eq(schema.workflowRun.workflowId, w.id), eq(schema.workflowRun.mode, 'real'), isNull(schema.workflowRun.parentRunId), gte(schema.workflowRun.createdAt, new Date(Date.now() - 7 * 24 * 3600_000))))
    const version = w.currentVersionId ? await getVersion(tx, w.currentVersionId) : null
    const [routine] = await tx.select({ id: schema.routine.id, trigger: schema.routine.trigger }).from(schema.routine)
      .where(and(eq(schema.routine.workflowId, w.id), eq(schema.routine.kind, 'workflow'), isNull(schema.routine.archivedAt)))
    const kind = triggerOf(version?.graph ?? w.draft)?.kind ?? null
    // Người nhận đã rời space không hiện (engine cũng lọc lúc báo).
    const want = w.alert?.userIds ?? []
    const stay = want.length ? await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, w.spaceId), inArray(schema.spaceMember.userId, want))) : []
    const alertIds = want.filter((u) => stay.some((m) => m.u === u))
    // NC25b: trang App đang gắn workflow này (trang đã lưu trữ không hiện).
    const appPages = await tx.select({ pageId: schema.appPageWorkflow.pageId, title: schema.appPage.title, key: schema.appPageWorkflow.key }).from(schema.appPageWorkflow)
      .innerJoin(schema.appPage, eq(schema.appPage.id, schema.appPageWorkflow.pageId))
      .where(and(eq(schema.appPageWorkflow.workflowId, w.id), isNull(schema.appPage.archivedAt))).orderBy(schema.appPage.title)
    return { w, pins: await readPins(tx, c.deps.env.masterKey, w), version, routine, kind, last: lastRow ?? null, runs7d: week?.n ?? 0, alertIds, appPages }
  }))
  const { admin } = await spaceOf(c, w.spaceId)
  const names = await namesOf(c.deps.systemDb, [w.runAs])
  const env = c.deps.env
  const live = routine && !w.archivedAt
  const triggerKind = version ? triggerOf(version.graph)?.kind : null
  return {
    ...summaryOf({ ...w, lastRun: last, runs7d }, kind),
    spaceId: w.spaceId, draft: w.draft, draftRevision: w.draftRevision, pins,
    currentVersion: version ? { id: version.id, version: version.version, createdAt: iso(version.createdAt) } : null,
    runAs: w.runAs ? { id: w.runAs, name: names.get(w.runAs) ?? 'Người đã rời' } : null,
    createdBy: w.createdBy ?? '', canDelete: w.createdBy === c.user.id || admin,
    alert: { mode: w.alert?.mode ?? 'first' as const, userIds: alertIds },
    callers: await callersView(c, w.callers),
    appOutput: w.appOutput, appPages,
    trigger: {
      routineId: routine?.id ?? null,
      webhookUrl: live && (routine.trigger as { kind?: string }).kind === 'webhook' ? `${origin(env.baseUrl)}/hooks/routines/${routine.id}` : null,
      formUrl: w.formCode && triggerKind === 'trigger.form' ? `${origin(env.appOrigin ?? env.baseUrl)}/f/${w.formCode}` : null,
    },
  }
}

export async function createW(c: Ctx, input: { spaceId: string; name: string; graph?: Graph }) {
  await spaceOf(c, input.spaceId)
  const w = await guard(tx_(c, (tx) => createWorkflow(tx, { orgId: c.orgId, spaceId: input.spaceId, userId: c.user.id, name: input.name, graph: input.graph })))
  await audit(c, 'workflows.create', w.id, { spaceId: w.spaceId, name: w.name })
  return { id: w.id }
}

export async function renameW(c: Ctx, input: { id: string; name?: string; description?: string | null }) {
  await guard(tx_(c, async (tx) => { await visible(tx, input.id); await renameWorkflow(tx, input) }))
  return { ok: true as const }
}

export async function saveDraftW(c: Ctx, input: { id: string; graph: Graph; revision: number }) {
  return guard(tx_(c, (tx) => saveWorkflowDraft(tx, input)))
}

export async function savePinsW(c: Ctx, input: { id: string; pins: Record<string, unknown> }) {
  if (Object.keys(input.pins).length > WORKFLOW_LIMITS.steps) throw new ORPCError('BAD_REQUEST', { message: `Ghim tối đa ${WORKFLOW_LIMITS.steps} bước`, data: { code: 'LIMIT' } })
  await guard(tx_(c, (tx) => savePins(tx, c.deps.env.masterKey, input)))
  return { ok: true as const }
}

const cfg = (s: Step): Record<string, unknown> => (s.config && typeof s.config === 'object' ? s.config as Record<string, unknown> : {})
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const bad = (m: string) => new WorkflowError('INVALID', m)

/** Người gọi có kết nối Gmail dùng được không (cùng điều kiện với runtime `connectionOf`). Chỉ đọc bảng kết nối, không gọi Gmail. */
async function hasGmail(c: Ctx, tx: Tx): Promise<boolean> {
  const cn = schema.connection, cr = schema.connector
  const [r] = await tx.select({ id: cn.id }).from(cn).innerJoin(cr, eq(cr.id, cn.connectorId))
    .where(and(eq(cn.orgId, c.orgId), eq(cn.userId, c.user.id), eq(cn.status, 'ok'), eq(cn.shared, false), isNull(cn.disabledAt),
      eq(cr.orgId, c.orgId), eq(cr.kind, 'google_gmail'), isNull(cr.archivedAt))).limit(1)
  return !!r
}

/**
 * Điều kiện để bật: bot dùng được, người duyệt và kênh thuộc space, người bấm nối/trực các kênh đó, có Gmail nếu có bước gửi thư.
 * NC25: workflow con đã ghim (`children`) còn, cùng space, chưa lưu trữ và đang bật (con tắt thì lúc chạy bước Gọi lỗi CHILD_DISABLED ngay).
 */
async function checkEnable(c: Ctx, tx: Tx, w: WorkflowRow, graph: Graph, children?: Record<string, string> | null): Promise<void> {
  const botSteps = graph.steps.filter((s) => s.kind === 'bot.task')
  const botIds = [...new Set(botSteps.map((s) => String(cfg(s).botId ?? '')))]
  if (botIds.length) {
    const ok = new Set((await tx.select({ id: schema.bot.id }).from(schema.bot)
      .where(and(inArray(schema.bot.id, botIds), eq(schema.bot.spaceId, w.spaceId), isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt)))).map((b) => b.id))
    const s = botSteps.find((x) => !ok.has(String(cfg(x).botId ?? '')))
    if (s) throw bad(`Bot ở bước "${s.name}" đã xoá, đã lưu trữ hoặc không thuộc space này`)
  }
  const members = new Set((await tx.select({ id: schema.spaceMember.userId }).from(schema.spaceMember).where(eq(schema.spaceMember.spaceId, w.spaceId))).map((m) => m.id))
  for (const s of graph.steps) {
    if (s.kind === 'wait.approval' && strs(cfg(s).approvers).some((u) => !members.has(u))) throw bad(`Người duyệt ở bước "${s.name}" không còn là thành viên của space`)
  }
  const chanSteps = graph.steps.filter((s) => s.kind === 'trigger.channel' || (s.kind === 'send.message' && cfg(s).to === 'channel'))
  const chanIds = [...new Set(chanSteps.map((s) => String(cfg(s).channelId ?? '')))]
  if (chanIds.length) {
    const ok = new Set((await tx.select({ id: schema.channel.id }).from(schema.channel).where(and(inArray(schema.channel.id, chanIds), eq(schema.channel.spaceId, w.spaceId)))).map((r) => r.id))
    const s = chanSteps.find((x) => !ok.has(String(cfg(x).channelId ?? '')))
    if (s) throw bad(`Kênh ở bước "${s.name}" không thuộc space này`)
    // C1: kích hoạt tin kênh và gửi tin vào kênh chạy dưới tên người bật/xuất bản, nên họ phải thấy kênh theo quy tắc hộp thư (người nối hoặc người trực).
    const mine = new Set((await tx.select({ id: schema.channel.id }).from(schema.channel).where(and(inArray(schema.channel.id, chanIds), sql`${schema.channel.id} in (select aris_channel_ids())`))).map((r) => r.id))
    const t = chanSteps.find((x) => !mine.has(String(cfg(x).channelId ?? '')))
    if (t) throw bad(`Anh/chị không phải người nối hoặc trực kênh ở bước "${t.name}"`)
  }
  // R46: chỉ wait.email (và NC25b Email tới: đọc thư từ Gmail của người bật) cần Gmail của người bật; send.message email không có Gmail thì gửi qua SMTP hệ thống.
  if (graph.steps.some((s) => s.kind === 'wait.email' || s.kind === 'trigger.email') && !(await hasGmail(c, tx))) throw bad(GMAIL_MISSING)
  for (const s of graph.steps) {
    const vid = children?.[s.id]
    if (!vid) continue
    const [k] = await tx.select({ status: schema.workflow.status, archivedAt: schema.workflow.archivedAt, spaceId: schema.workflow.spaceId })
      .from(schema.workflowVersion).innerJoin(schema.workflow, eq(schema.workflow.id, schema.workflowVersion.workflowId)).where(eq(schema.workflowVersion.id, vid))
    if (!k || k.spaceId !== w.spaceId || k.archivedAt || k.status !== 'on') throw bad(`Workflow được gọi ở bước "${s.name}" đang tắt, đã lưu trữ hoặc không còn: bật lại hoặc sửa rồi xuất bản lại`)
  }
}

/** Bản con ghim của phiên bản (null: không có hoặc không đọc được). */
const pinsOf = async (tx: Tx, versionId: string | null | undefined): Promise<Record<string, string> | null> => (versionId ? (await getVersion(tx, versionId)).children ?? null : null)

const STALE_DRAFT = 'Bản nháp vừa được lưu bản mới, tải bản mới rồi làm lại'

/** Lệch phiên bản (STALE) kèm thao tác ghi của bản mới (cả của workflow con đã ghim): web mở lại hộp đồng ý với danh sách đó, ô đồng ý bỏ trống. */
async function staleWith(tx: Tx, graph: Graph, message: string, versionId?: string, children?: Record<string, string>): Promise<never> {
  throw new WorkflowError('STALE', message, { writes: await labelled(tx, await writesOfTree(tx, graph, children ?? await pinsOf(tx, versionId)), graph), ...(versionId ? { versionId } : {}) })
}

/**
 * NC25: kiểm và ghim workflow con của bản nháp sắp xuất bản (bản hiện hành của từng con), kèm MISSING_APPROVAL qua con theo hai chiều:
 * dữ liệu ngoài của cha vào con có thao tác ghi, và con mang dữ liệu ngoài về (bước Gọi là nguồn ngoài của cha).
 * Đồ lỗi báo trước (như xuất bản thường) để data.issues đúng thứ tự: kiểm đồ, rồi con. Đồ chỉ kiểm ở đây (publishWorkflowVersion không kiểm lại).
 */
async function pinDraft(tx: Tx, w: WorkflowRow): Promise<Record<string, string>> {
  const graphIssues = validateGraph(w.draft)
  if (graphIssues.length) throw new WorkflowError('INVALID', graphIssues[0]!.message, { issues: graphIssues })
  const pins = await pinnedChildren(tx, { spaceId: w.spaceId, graph: w.draft, workflowId: w.id })
  const taints = await childTaintSources(tx, w.draft, pins.children)
  const back = approvalIssues(w.draft, taints).filter((i) => i.code === 'MISSING_APPROVAL')
  // Bước Gọi/Lặp mà con mang dữ liệu ngoài về cũng là nguồn ngoài khi xét thẻ ở cha có phủ bước Gọi/Lặp sau đó không.
  const issues = [...pins.issues, ...await childApprovalIssues(tx, w.draft, pins.children, taints), ...back]
  if (issues.length) throw new WorkflowError('INVALID', issues[0]!.message, { issues })
  return pins.children
}

export async function publishW(c: Ctx, input: { id: string; note?: string | null; revision?: number; consent?: ConsentGiven | undefined }) {
  const { res, prev, name } = await guard(tx_(c, async (tx) => {
    let consent: Awaited<ReturnType<typeof requireConsent>> = []
    await personLock(tx, c.user.id)
    const w = await lockWorkflow(tx, input.id)
    // W1: xuất bản đúng bản nháp người bấm đã thấy (so trong cùng giao dịch đã khoá); thiếu revision (web cũ) thì như trước.
    // Thao tác ghi kèm theo gồm cả của workflow con mà bản nháp sẽ ghim.
    if (input.revision !== undefined && w.draftRevision !== input.revision) {
      await staleWith(tx, w.draft, STALE_DRAFT, undefined, (await pinnedChildren(tx, { spaceId: w.spaceId, graph: w.draft, workflowId: w.id })).children)
    }
    assertPublishable(w, input.note)
    // R45: đang bật thì đồ mới chạy dưới tên người xuất bản (Gmail, bot của họ): kiểm như enable rồi chuyển run_as.
    const live = w.status === 'on' && !w.archivedAt
    // Đồ lỗi phải báo data.issues như xuất bản thường: kiểm đồ và workflow con trước, rồi mới kiểm điều kiện bật (bot, người duyệt, kênh, Google).
    const children = await pinDraft(tx, w)
    if (live) {
      await checkEnable(c, tx, w, w.draft, children)
      consent = await requireConsent(tx, { userId: c.user.id, stored: w.consent, graph: w.draft, children, given: input.consent })
    }
    const res = await publishWorkflowVersion(tx, c.deps.env.masterKey, { id: input.id, userId: c.user.id, note: input.note ?? null, runAs: live ? c.user.id : undefined, children, validated: true })
    // Đang bật: người xuất bản thành run_as nên đồng ý của họ thay đồng ý cũ. Chưa bật thì người bật sau mới là run_as, không lưu.
    if (live) await tx.update(schema.workflow).set({ consent: { userId: c.user.id, items: consent } }).where(eq(schema.workflow.id, input.id))
    else {
      // Đang tắt: đồng ý cũ gắn với bản cũ nên bỏ. Chỉ giữ khi người xuất bản gửi đồng ý đúng khoá và chữ ký của bản này (họ bật sau thì đã đồng ý rồi); người khác bật hay chạy tay thì đồng ý lại.
      const items = givenIn(await writesOfTree(tx, w.draft, children), input.consent)
      await tx.update(schema.workflow).set({ consent: items.length ? { userId: c.user.id, items } : null }).where(eq(schema.workflow.id, input.id))
    }
    // NC25b: người bật đổi thì tắt "Cho trang đọc kết quả": người bật mới chưa chọn cho trang App đọc kết quả chạy bằng kết nối của họ.
    if (live && w.runAs !== c.user.id && w.appOutput) await tx.update(schema.workflow).set({ appOutput: false }).where(eq(schema.workflow.id, input.id))
    return { res, prev: live && w.runAs && w.runAs !== c.user.id ? w.runAs : null, name: w.name }
  }))
  await audit(c, 'workflows.publish', input.id, { version: res.version })
  if (prev) {
    const [who] = await c.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, c.user.id))
    await notify(c.deps.systemDb, {
      orgId: c.orgId, userIds: [prev], type: 'workflow.person_left', title: `Quy trình "${name}" nay chạy dưới tên ${who?.name ?? 'người khác'}`,
      body: `${who?.name ?? 'Một người'} vừa xuất bản phiên bản ${res.version} của quy trình "${name}" đang bật nên quy trình giờ chạy dưới tên họ.`,
      link: `/app/workflow/${input.id}`, dedupeKey: `workflow-runas:${input.id}:${res.version}`,
    }).catch((e: unknown) => console.error('xuất bản workflow, báo người chạy cũ:', (e as Error).message))
  }
  return res
}

export async function enableW(c: Ctx, input: { id: string; versionId?: string; consent?: ConsentGiven | undefined }) {
  const r = await guard(tx_(c, async (tx) => {
    await personLock(tx, c.user.id)
    const w = await lockWorkflow(tx, input.id)
    if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không bật được')
    if (!w.currentVersionId) throw bad('Cần xuất bản quy trình trước khi bật')
    // W1: bật đúng phiên bản người bấm đang thấy; có bản mới hơn (người khác vừa xuất bản) thì báo để xem lại.
    const { graph, children } = await getVersion(tx, w.currentVersionId)
    if (input.versionId !== undefined && w.currentVersionId !== input.versionId) await staleWith(tx, graph, 'Quy trình vừa có phiên bản mới, tải lại để xem rồi bật', w.currentVersionId)
    await checkEnable(c, tx, w, graph, children)
    const items = await requireConsent(tx, { userId: c.user.id, stored: w.consent, graph, children, given: input.consent, versionId: w.currentVersionId })
    // Người bật thành run_as: đồng ý của họ thay đồng ý cũ. NC25b: người bật đổi thì tắt "Cho trang đọc kết quả" (người mới chưa chọn).
    await tx.update(schema.workflow).set({ consent: { userId: c.user.id, items }, ...(w.runAs !== c.user.id && w.appOutput ? { appOutput: false } : {}) }).where(eq(schema.workflow.id, w.id))
    return setEnabled(tx, c.deps.env.masterKey, { id: w.id, on: true, userId: c.user.id, now: new Date() })
  }))
  await audit(c, 'workflows.enable', input.id)
  return { ok: true as const, webhookKey: r.webhookKey }
}

export async function disableW(c: Ctx, input: { id: string }) {
  // Chưa từng bật (draft) hoặc đã tắt thì không đổi gì và không ghi nhật ký.
  const changed = await guard(tx_(c, async (tx) => {
    const w = await lockWorkflow(tx, input.id)
    if (w.status !== 'on') return false
    await setEnabled(tx, c.deps.env.masterKey, { id: input.id, on: false, userId: c.user.id, now: new Date() })
    return true
  }))
  if (changed) await audit(c, 'workflows.disable', input.id)
  return { ok: true as const }
}

export async function archiveW(c: Ctx, input: { id: string }) {
  const changed = await guard(tx_(c, async (tx) => { await visible(tx, input.id); return archiveWorkflow(tx, { id: input.id, now: new Date() }) }))
  // Luôn huỷ lần chạy dở (lần đầu huỷ hỏng thì lần lưu trữ lặp dọn tiếp); lỗi huỷ chỉ ghi log. Nhật ký chỉ khi lần này thật sự lưu trữ.
  await cancelRuns(c.deps, { workflowIds: [input.id] }, 'lưu trữ quy trình').catch((e: unknown) => console.error('lưu trữ quy trình, huỷ lần chạy:', (e as Error).message))
  if (changed) await audit(c, 'workflows.archive', input.id)
  return { ok: true as const }
}

/**
 * Huỷ các lần chạy dở qua runtime, lần queued trước (chưa chạy nên huỷ rẻ và không bị đua với lượt xếp hàng); runtime chết thì ghi log và đi tiếp.
 * Chọn theo workflow, và/hoặc theo người chạy trong một space (người rời space).
 */
export async function cancelRuns(deps: AppDeps, f: { workflowIds?: string[]; spaceId?: string; runAs?: string }, what: string): Promise<void> {
  const by = [
    f.workflowIds?.length ? inArray(schema.workflowRun.workflowId, f.workflowIds) : undefined,
    f.spaceId && f.runAs ? and(eq(schema.workflowRun.spaceId, f.spaceId), eq(schema.workflowRun.runAs, f.runAs)) : undefined,
  ].filter((x) => x !== undefined)
  if (!by.length) return
  const runs = await deps.systemDb.select({ id: schema.workflowRun.id, status: schema.workflowRun.status }).from(schema.workflowRun)
    // NC25: chỉ lần chạy gốc; con bị huỷ theo cha (huỷ thẳng con thì runtime từ chối). Con của workflow khác gọi tới workflow này: bộ quét huỷ bù.
    .where(and(inArray(schema.workflowRun.status, ACTIVE_RUN), isNull(schema.workflowRun.parentRunId), or(...by))).orderBy(schema.workflowRun.createdAt)
  runs.sort((a, b) => Number(b.status === 'queued') - Number(a.status === 'queued'))
  for (const r of runs) await deps.runtime.workflows('cancel', { runId: r.id, by: null }).catch((e: unknown) => console.error(`${what}, huỷ lần chạy ${r.id}:`, (e as Error).message))
}

const same = (a: string, b: string) => a.trim().toLocaleLowerCase('vi') === b.trim().toLocaleLowerCase('vi')

/** Xoá hẳn: chỉ người tạo hoặc admin space. Tắt trước (hết kích hoạt mới), huỷ lần chạy dở, rồi xoá kèm phiên bản, lần chạy, routine ẩn. */
export async function deleteW(c: Ctx, input: { id: string; confirmName: string; force?: boolean | undefined }) {
  const w = await guard(tx_(c, (tx) => visible(tx, input.id)))
  const { admin } = await spaceOf(c, w.spaceId)
  if (w.createdBy !== c.user.id && !admin) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người tạo hoặc quản trị space mới xoá được quy trình' })
  if (!same(w.name, input.confirmName)) throw new ORPCError('BAD_REQUEST', { message: 'Tên xác nhận không khớp với tên quy trình', data: { code: 'INVALID', field: 'confirmName' } })
  // NC25: workflow khác đang gọi workflow này: báo nơi gọi, người dùng xác nhận (force) thì vẫn xoá; nơi gọi lỗi CHILD_DISABLED khi chạy tới bước Gọi.
  if (!input.force) {
    const callers = await guard(tx_(c, (tx) => callersOf(tx, w.id)))
    if (callers.length) throw new ORPCError('CONFLICT', { message: `Quy trình đang được ${callers.length} quy trình khác gọi`, data: { code: 'CALLERS', callers } })
  }
  await guard(tx_(c, (tx) => setEnabled(tx, c.deps.env.masterKey, { id: w.id, on: false, userId: c.user.id, now: new Date() })))
  await cancelRuns(c.deps, { workflowIds: [w.id] }, 'xoá quy trình')
  await guard(tx_(c, (tx) => deleteWorkflow(tx, w.id)))
  await audit(c, 'workflows.delete', w.id, { spaceId: w.spaceId, name: w.name })
  return { ok: true as const }
}

/** Cài đặt "ai được gọi" để hiện: kèm tên bot (bot đã xoá đã bị gỡ khỏi danh sách bởi trigger). */
async function callersView(c: Ctx, raw: unknown) {
  const cs = parseCallers(raw)
  const ids = cs.bots.map((b) => b.botId)
  const rows = ids.length ? await c.deps.systemDb.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(inArray(schema.bot.id, ids)) : []
  const names = new Map(rows.map((r) => [r.id, r.name]))
  return { workflows: cs.workflows, bots: cs.bots.map((b) => ({ botId: b.botId, name: names.get(b.botId) ?? 'Bot đã xoá', auto: b.auto })) }
}

/**
 * NC25b: ai được gọi workflow. Chỉ thành viên space (RLS: ngoài space là NOT_FOUND). Bot phải cùng space và còn dùng được.
 * Thêm bot hay bật "Cho tự gọi" là cho bot đó chạy quy trình dưới tên người chat: chỉ người điều khiển bot (chủ bot, quản trị space) làm được,
 * nên chủ workflow không đẩy bot mình không điều khiển vào danh sách. Gỡ bot, tắt tự gọi: ai trong space cũng được. Có hiệu lực ngay (runtime đọc lại mỗi lần gọi).
 */
export async function setCallersW(c: Ctx, input: { id: string; callers: Callers }) {
  const seen = new Set<string>()
  const want = input.callers.bots.filter((b) => (seen.has(b.botId) ? false : (seen.add(b.botId), true)))
  const changed = await guard(tx_(c, async (tx) => {
    const w = await lockWorkflow(tx, input.id)
    if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không sửa được')
    const { admin } = await spaceOf(c, w.spaceId)
    const old = parseCallers(w.callers)
    // Mục mới hoặc mới bật tự gọi phải kiểm; mục giữ nguyên (đã kiểm từ trước) thì thôi.
    const check = want.filter((b) => { const o = old.bots.find((x) => x.botId === b.botId); return !o || (b.auto && !o.auto) })
    if (check.length) {
      const rows = await tx.select({ id: schema.bot.id, ownerId: schema.bot.ownerId }).from(schema.bot)
        .where(and(inArray(schema.bot.id, check.map((b) => b.botId)), eq(schema.bot.spaceId, w.spaceId), isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt)))
      const byId = new Map(rows.map((r) => [r.id, r]))
      for (const b of check) {
        const bot = byId.get(b.botId)
        if (!bot) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy bot trong space của quy trình')
        if (!admin && bot.ownerId !== c.user.id) throw new WorkflowError('FORBIDDEN', 'Chỉ chủ bot hoặc quản trị space mới thêm bot này hay bật "Cho tự gọi" cho nó')
      }
    }
    const next: Callers = { workflows: input.callers.workflows, bots: want }
    if (JSON.stringify(next) === JSON.stringify(old)) return null
    await tx.update(schema.workflow).set({ callers: next }).where(eq(schema.workflow.id, w.id))
    const ids = (f: (b: Callers['bots'][number]) => boolean, from: Callers['bots']) => from.filter(f).map((b) => b.botId).sort()
    const was = (id: string) => old.bots.find((o) => o.botId === id)
    return {
      added: ids((b) => !was(b.botId), next.bots), removed: ids((o) => !next.bots.some((b) => b.botId === o.botId), old.bots),
      autoOn: ids((b) => b.auto && !was(b.botId)?.auto, next.bots),
      autoOff: ids((b) => !b.auto && !!was(b.botId)?.auto, next.bots), workflows: next.workflows,
    }
  }))
  if (changed) await audit(c, 'workflows.callers', input.id, changed)
  return { ok: true as const }
}

/**
 * NC25b: "Cho trang đọc kết quả". Bật: kết quả chạy bằng kết nối của người bật đi vào trang (nội dung không tin cậy), nên chỉ người bật (run_as)
 * hoặc chủ, quản trị space; tắt: thành viên nào cũng được (RLS). Workflow đã lưu trữ: CONFLICT. Có đổi thì ghi nhật ký.
 */
export async function setAppOutputW(c: Ctx, input: { id: string; on: boolean }) {
  const changed = await guard(tx_(c, async (tx) => {
    const w = await lockWorkflow(tx, input.id)
    if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không sửa được')
    if (w.appOutput === input.on) return false
    if (input.on && w.runAs !== c.user.id) {
      const [m] = await c.deps.systemDb.select({ role: schema.spaceMember.role }).from(schema.spaceMember)
        .where(and(eq(schema.spaceMember.spaceId, w.spaceId), eq(schema.spaceMember.userId, c.user.id)))
      if (m?.role !== 'owner' && m?.role !== 'admin') throw new WorkflowError('FORBIDDEN', 'Chỉ người bật quy trình hoặc quản trị space cho trang đọc kết quả được.')
    }
    await tx.update(schema.workflow).set({ appOutput: input.on }).where(eq(schema.workflow.id, w.id))
    return true
  }))
  if (changed) await audit(c, 'workflows.app_output', input.id, { on: input.on })
  return { ok: true as const }
}

/** Báo lỗi: người nhận phải là thành viên space (ngoài space: NOT_FOUND như không có). Lúc báo engine còn kiểm lại. */
export async function setAlertW(c: Ctx, input: { id: string; alert: Alert }) {
  const userIds = [...new Set(input.alert.userIds)]
  await guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    if (userIds.length) {
      const rows = await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, w.spaceId), inArray(schema.spaceMember.userId, userIds)))
      if (rows.length !== userIds.length) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy người nhận trong space')
    }
    const done = await tx.update(schema.workflow).set({ alert: { mode: input.alert.mode, userIds } }).where(and(eq(schema.workflow.id, w.id), isNull(schema.workflow.archivedAt))).returning({ id: schema.workflow.id })
    if (!done.length) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không sửa được')
  }))
  await audit(c, 'workflows.set_alert', input.id, { mode: input.alert.mode, recipients: userIds.length })
  return { ok: true as const }
}

export async function rotateKeyW(c: Ctx, input: { id: string }) {
  const r = await guard(tx_(c, async (tx) => { await visible(tx, input.id); return rotateWebhookKey(tx, c.deps.env.masterKey, input.id) }))
  await audit(c, 'workflows.rotate_key', input.id)
  return { key: r.key }
}

export async function rotateFormW(c: Ctx, input: { id: string }) {
  const r = await guard(tx_(c, async (tx) => { await visible(tx, input.id); return rotateFormCode(tx, input.id) }))
  await audit(c, 'workflows.rotate_form', input.id)
  return { formUrl: `${origin(c.deps.env.appOrigin ?? c.deps.env.baseUrl)}/f/${r.formCode}` }
}

const TARGETS_MAX = 200
/**
 * Phòng và cuộc trò chuyện của một kênh để chọn ở workflow. Quyền thấy kênh theo quy tắc hộp thư (người nối hoặc người trực, `aris_channel_ids`),
 * kênh phải cùng space với workflow; ngoài ra NOT_FOUND như không có. Hội thoại đọc dưới RLS; tên khách lấy từ liên hệ khi hội thoại chưa có tiêu đề.
 */
export async function channelTargetsW(c: Ctx, input: { id: string; channelId: string; q?: string | undefined }) {
  const T = schema.channelThread
  return guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    const cc = { ...c, role: 'member' } as ChCtx
    await needFeature(cc)
    const ch = await staffChannel(tx, cc, input.channelId)
    if (ch.spaceId !== w.spaceId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy kênh' })
    // Như hộp thư: kênh Thành viên chỉ có nhóm; kênh khách bỏ hội thoại nguồn Thành viên (channel_member_run).
    const ids = ch.audience === 'member' ? [] : await memberThreadIds(cc)
    const scope = and(eq(T.channelId, ch.id), ch.audience === 'member' ? eq(T.kind, 'group') : undefined, ids.length ? notInArray(T.id, ids) : undefined)
    const term = (input.q ?? '').trim().replace(/[\\%_]/g, (m) => `\\${m}`)
    const byName = term ? sql`aris_fold(coalesce(${schema.channelContact.displayName}, '') || ' ' || coalesce(${T.title}, '')) like '%' || aris_fold(${term}) || '%' escape '\\'` : undefined
    const rows = await tx.select({ id: T.id, kind: T.kind, title: T.title, roomId: T.roomId, who: schema.channelContact.displayName }).from(T)
      .leftJoin(schema.channelContact, eq(schema.channelContact.id, T.contactId))
      .where(and(scope, byName)).orderBy(sql`coalesce(${T.lastMessageAt}, ${T.createdAt}) desc`, desc(T.id)).limit(TARGETS_MAX)
    // Phòng lấy riêng (không qua giới hạn của danh sách cuộc trò chuyện): mọi phòng có hội thoại của kênh, phòng hoạt động gần nhất trước.
    const roomRows = await tx.select({ id: T.roomId }).from(T).where(and(scope, sql`${T.roomId} is not null`)).groupBy(T.roomId)
      .orderBy(sql`max(coalesce(${T.lastMessageAt}, ${T.createdAt})) desc`).limit(TARGETS_MAX)
    const roomIds = roomRows.flatMap((r) => (r.id ? [r.id] : []))
    const rooms = roomIds.length ? await tx.select({ id: schema.channelRoom.id, title: schema.channelRoom.title }).from(schema.channelRoom).where(inArray(schema.channelRoom.id, roomIds)) : []
    const order = new Map(roomIds.map((id, i) => [id, i]))
    return {
      rooms: rooms.sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((r) => ({ id: r.id, name: r.title })),
      threads: rows.map((r) => ({ id: r.id, name: r.title || r.who || 'Khách', kind: r.kind === 'group' ? ('group' as const) : ('direct' as const) })),
    }
  }))
}

const versionView = (v: { id: string; version: number; note: string | null; publishedBy: string | null; createdAt: Date }, names: Map<string, string>) => ({
  id: v.id, version: v.version, note: v.note, publishedBy: { id: v.publishedBy ?? '', name: (v.publishedBy && names.get(v.publishedBy)) || 'Người đã rời' }, createdAt: iso(v.createdAt),
})

export async function versionsListW(c: Ctx, input: { id: string }) {
  const rows = await guard(tx_(c, async (tx) => { await visible(tx, input.id); return listVersions(tx, input.id) }))
  const names = await namesOf(c.deps.systemDb, rows.map((r) => r.publishedBy))
  return rows.map((v) => versionView(v, names))
}

export async function versionsGetW(c: Ctx, input: { versionId: string }) {
  const v = await guard(tx_(c, (tx) => getVersion(tx, input.versionId)))
  const names = await namesOf(c.deps.systemDb, [v.publishedBy])
  return { ...versionView(v, names), graph: v.graph }
}

export async function restoreW(c: Ctx, input: { id: string; versionId: string; revision: number }) {
  return guard(tx_(c, async (tx) => { await visible(tx, input.id); return restoreToDraft(tx, input) }))
}

/**
 * Người rời space (chạy trong giao dịch gỡ người, db hệ thống): khoá người, tắt workflow họ chạy thay, bỏ run_as (cả workflow đã tắt),
 * bỏ tên họ khỏi thẻ duyệt còn mở, báo người nhận tin. Người nhận: người tạo; nếu người tạo chính là người rời thì người chạy thay (nếu còn là người khác),
 * không có thì owner/admin của space; hết cách thì không báo ai. Trả `dropped` (workflow vừa bỏ run_as) để nơi gọi huỷ lần chạy dở,
 * và `stuck` (bước chờ duyệt vừa hết người duyệt) để đánh thức cho bước báo lỗi, đều sau khi giao dịch commit.
 */
export async function workflowsOfPersonLeft(tx: Tx, p: { orgId: string; spaceId: string; userId: string }): Promise<{ dropped: string[]; stuck: string[] }> {
  const W = schema.workflow
  const { off, dropped } = await disableWorkflowsOfPerson(tx, { spaceId: p.spaceId, userId: p.userId })
  const stuck = await dropApprover(tx, { spaceId: p.spaceId, userId: p.userId })
  const cards = stuck.length ? await tx.select({ id: schema.workflowApproval.workflowId }).from(schema.workflowApproval).where(inArray(schema.workflowApproval.stepRunId, stuck)) : []
  const affected = [...new Set([...dropped, ...cards.map((x) => x.id)])]
  if (!affected.length) return { dropped, stuck }
  const rows = await tx.select({ id: W.id, name: W.name, createdBy: W.createdBy, runAs: W.runAs }).from(W).where(inArray(W.id, affected))
  const [who] = await tx.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, p.userId))
  const admins = (await tx.select({ id: schema.spaceMember.userId }).from(schema.spaceMember)
    .where(and(eq(schema.spaceMember.spaceId, p.spaceId), inArray(schema.spaceMember.role, ['owner', 'admin'])))).map((m) => m.id).filter((u) => u !== p.userId)
  const now = new Date()
  const name = who?.name ?? 'Một người'
  for (const r of rows) {
    // runAs đã null nếu vừa bị bỏ: người chạy thay còn lại chỉ có ở workflow của người khác (thẻ duyệt), nên với người tạo đã rời thì rơi xuống admin.
    const to = r.createdBy && r.createdBy !== p.userId ? [r.createdBy] : r.runAs && r.runAs !== p.userId ? [r.runAs] : admins
    if (!to.length) continue
    const wasDropped = dropped.includes(r.id)
    const wasOn = off.includes(r.id)
    await notifyIn(tx, {
      orgId: p.orgId, userIds: to, type: 'workflow.person_left',
      title: wasDropped ? `Quy trình "${r.name}" mất người chạy vì ${name} rời space` : `Quy trình "${r.name}" mất người duyệt`,
      body: wasDropped
        ? `${name} đã rời space nên quy trình "${r.name}" ${wasOn ? 'được tắt, ' : 'không còn người chạy, '}các lần chạy dở bị huỷ. Anh/chị bật lại để quy trình chạy dưới tên mình.`
        : `Quy trình "${r.name}" có thẻ duyệt không còn người duyệt nào vì ${name} đã rời space; bước chờ duyệt sẽ báo lỗi.`,
      link: `/app/workflow/${r.id}`, dedupeKey: `workflow-person-left:${r.id}:${p.userId}:${now.getTime()}`, now,
    })
  }
  return { dropped, stuck }
}

// ---------- Lần chạy (Task 19) ----------

const RUNTIME_CODE = { NOT_FOUND: 'NOT_FOUND', INVALID: 'BAD_REQUEST', LIMIT: 'BAD_REQUEST', CONFLICT: 'CONFLICT', STALE: 'CONFLICT', FORBIDDEN: 'FORBIDDEN' } as const
const INTERNAL = 'Có lỗi xảy ra, anh/chị thử lại sau.'

/** Gọi runtime: lỗi nghiệp vụ của runtime (đã là tiếng Việt) ra lỗi RPC cùng loại; lỗi mạng và lỗi lạ chỉ ghi log, người dùng nhận câu chung. */
async function runtime<T>(c: Ctx, op: Parameters<AppDeps['runtime']['workflows']>[0], body: unknown): Promise<T> {
  try {
    return await c.deps.runtime.workflows(op, body) as T
  } catch (e) {
    if (e instanceof RuntimeError && e.code in RUNTIME_CODE) throw new ORPCError(RUNTIME_CODE[e.code as keyof typeof RUNTIME_CODE], { message: e.message, data: { code: e.code } })
    console.error(`[workflow] runtime ${op}:`, (e as Error)?.name, (e as Error)?.message)
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: INTERNAL })
  }
}

/** Lần chạy thấy được (RLS) hoặc NOT_FOUND. */
async function runOf(tx: Tx, runId: string): Promise<RunRow> {
  const [r] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
  if (!r) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy lần chạy')
  return r
}

const tooBig = (input: unknown) => {
  if (Buffer.byteLength(JSON.stringify(input) ?? 'null') > WORKFLOW_LIMITS.stepDataBytes) {
    throw new ORPCError('BAD_REQUEST', { message: `Dữ liệu đầu vào quá ${WORKFLOW_LIMITS.stepDataBytes / 1024} KB`, data: { code: 'LIMIT' } })
  }
}

/** Bắt đầu lần chạy tay ở runtime. Lệch phiên bản (STALE) kèm thao tác ghi của bản hiện hành: web mở lại hộp đồng ý với danh sách đó, ô đồng ý bỏ trống. */
async function runtimeStart(c: Ctx, workflowId: string, body: unknown): Promise<{ runId: string; dup?: boolean }> {
  try {
    return await runtime<{ runId: string; dup?: boolean }>(c, 'start', body)
  } catch (e) {
    if (!(e instanceof ORPCError) || (e.data as { code?: string } | undefined)?.code !== 'STALE') throw e
    const writes = await guard(tx_(c, async (tx) => {
      const w = await visible(tx, workflowId)
      if (!w.currentVersionId) return { writes: [] }
      const { graph, children } = await getVersion(tx, w.currentVersionId)
      return { writes: await labelled(tx, await writesOfTree(tx, graph, children), graph), versionId: w.currentVersionId }
    }))
    throw new ORPCError('CONFLICT', { message: e.message, data: { code: 'STALE', ...writes } })
  }
}

/** Chạy tay (mode 'real', cần đã xuất bản) hoặc chạy thử cả workflow (mode 'test', theo bản nháp); runAs luôn là người gọi. */
export async function startRunW(c: Ctx, input: { id: string; input: Record<string, unknown>; versionId?: string; requestId?: string; revision?: number; consent?: ConsentGiven | undefined }, mode: 'real' | 'test') {
  tooBig(input.input)
  let consent: Awaited<ReturnType<typeof requireConsent>> = []
  await guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không chạy được')
    if (mode === 'real' && !w.currentVersionId) throw bad('Cần xuất bản quy trình trước khi chạy')
    // Chạy tay: người bấm là run_as và đồng ý ngay trong lời gọi (hay đã đồng ý cùng đồ ở bước bật); runtime ghi vào lần chạy.
    if (mode === 'real' && w.currentVersionId) {
      // Bản người bấm thấy không còn là bản hiện hành: runtime báo STALE (không tạo lần chạy) nên khỏi hỏi đồng ý của bản mới ở đây; lỗi STALE được gắn thao tác ghi của bản mới bên dưới.
      if (input.versionId === undefined || input.versionId === w.currentVersionId) {
        const v = await getVersion(tx, w.currentVersionId)
        consent = await requireConsent(tx, { userId: c.user.id, stored: w.consent, graph: v.graph, children: v.children, given: input.consent, versionId: w.currentVersionId })
      }
    }
    if (mode === 'test' && input.revision !== undefined && w.draftRevision !== input.revision) throw new WorkflowError('STALE', STALE_DRAFT)
  }))
  const r = mode === 'real'
    ? await runtimeStart(c, input.id, {
      workflowId: input.id, mode: 'real', trigger: 'manual', input: input.input, runAs: c.user.id,
      ...(consent.length ? { consent } : {}),
      ...(input.versionId ? { expectVersionId: input.versionId } : {}),
      // Khoá theo người và có tiền tố riêng để không đụng khoá của biểu mẫu (sha256 thuần).
      ...(input.requestId ? { dedupeKey: `manual:${c.user.id}:${input.requestId}` } : {}),
    })
    : await runtime<{ runId: string }>(c, 'test', { workflowId: input.id, input: input.input, runAs: c.user.id, ...(input.revision !== undefined ? { revision: input.revision } : {}) })
  // Gửi lại cùng mã (runtime báo dup) trả lần chạy cũ: không ghi nhật ký lần hai.
  if (mode === 'real' && !(r as { dup?: boolean }).dup) await audit(c, 'workflows.run', input.id, { runId: r.runId })
  return { runId: r.runId }
}

export async function testStepW(c: Ctx, input: { id: string; stepId: string; revision?: number }) {
  await guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    if (w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ, không chạy được')
    if (input.revision !== undefined && w.draftRevision !== input.revision) throw new WorkflowError('STALE', STALE_DRAFT)
    if (!w.draft.steps.some((s) => s.id === input.stepId)) throw bad('Bước này không có trong bản nháp')
  }))
  const r = await runtime<{ runId: string }>(c, 'test-step', { workflowId: input.id, stepId: input.stepId, runAs: c.user.id, ...(input.revision !== undefined ? { revision: input.revision } : {}) })
  return { runId: r.runId }
}

/** Nguồn kết nối người gọi dùng được trong space (NC24): riêng của họ, và dùng chung mở cho space (đúng quy tắc của bot, không gắn bot). */
export async function connectorOptionsW(c: Ctx, input: { spaceId: string }) {
  await spaceOf(c, input.spaceId)
  const db = c.deps.systemDb
  const sharedConns = await db.select({ id: schema.connection.id, connectorId: schema.connection.connectorId }).from(schema.connection).where(and(eq(schema.connection.orgId, c.orgId), eq(schema.connection.shared, true)))
  const out = new Map<string, { connectorId: string; label: string; kind: string; mine: boolean; shared: Array<{ connectionId: string; account: string; permissions: string[] }> }>()
  const base = { orgId: c.orgId, spaceId: input.spaceId, userId: c.user.id }
  // Nguồn thấy được trong space (đã bỏ nguồn bị chặn); chưa nối thì mine false và shared rỗng để trang biết đường nối.
  for (const cap of await resolveSpaceConnections(db, base) ?? []) {
    if (cap.reason === 'blocked') continue
    out.set(cap.connectorId, { connectorId: cap.connectorId, label: cap.label, kind: cap.kind, mine: cap.reason === 'person' && cap.status === 'ok' || cap.reason === 'open', shared: [] })
  }
  for (const sc of sharedConns) {
    const r = await pickSpaceConnection(db, { ...base, connectorId: sc.connectorId, via: { kind: 'shared', connectionId: sc.id } })
    const o = out.get(sc.connectorId)
    if (!r.ok || r.cap.reason !== 'assigned' || !o) continue
    o.shared.push({ connectionId: sc.id, account: r.cap.account, permissions: r.cap.permissions ?? [] })
  }
  return [...out.values()].sort((a, b) => a.label.localeCompare(b.label, 'vi'))
}

/** Thao tác của nguồn theo kết nối đã chọn: bản lưu thao tác (nguồn API: spec), lọc theo quyền của kết nối dùng chung. Không gọi mạng. */
export async function connectorOpsW(c: Ctx, input: { spaceId: string; connectorId: string; via: { kind: 'mine' } | { kind: 'shared'; connectionId: string } }) {
  await spaceOf(c, input.spaceId)
  const db = c.deps.systemDb
  const r = await pickSpaceConnection(db, { orgId: c.orgId, spaceId: input.spaceId, userId: c.user.id, connectorId: input.connectorId, via: input.via })
  if (!r.ok) throw new ORPCError('BAD_REQUEST', { message: r.message, data: { code: r.code } })
  type Op = { op: string; description: string; kind: 'read' | 'write'; schema: unknown }
  let ops: Op[] = []
  if (r.cap.kind === 'openapi' || r.cap.kind === 'graphql') {
    const [row] = await db.select({ spec: schema.connector.spec }).from(schema.connector).where(eq(schema.connector.id, input.connectorId))
    ops = (row?.spec?.operations ?? []).filter((o) => o.enabled).map((o) => ({ op: o.id, description: o.description, kind: kindOf(r.cap.kind, o), schema: o.params }))
  } else if (r.cap.connectionId) {
    const [row] = await db.select({ cache: schema.connection.toolsCache }).from(schema.connection).where(eq(schema.connection.id, r.cap.connectionId))
    ops = (row?.cache?.tools ?? []).filter((t) => /^[^@\s]+$/.test(t.name)).map((t) => ({ op: t.name, description: t.description ?? '', kind: t.kind, schema: t.inputSchema ?? { type: 'object' } }))
  }
  const perms = r.cap.permissions
  return ops.filter((o) => !perms || perms.includes(toolPerm(r.cap.kind, { name: o.op, kind: o.kind })))
}

/** Thao tác ghi qua kết nối trong đồ: bản `versionId`, mặc định bản nháp (đồ sẽ xuất bản). */
export async function writesOfW(c: Ctx, input: { id: string; versionId?: string }) {
  return guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    let graph: Graph = w.draft
    let children: Record<string, string> | null
    if (input.versionId) {
      const v = await getVersion(tx, input.versionId)
      if (v.workflowId !== w.id) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy phiên bản')
      graph = v.graph
      children = v.children
    } else children = (await pinnedChildren(tx, { spaceId: w.spaceId, graph, workflowId: w.id })).children // bản nháp: con sẽ được ghim lúc xuất bản
    return labelled(tx, await writesOfTree(tx, graph, children), graph)
  }))
}

const PAGE = 30

/**
 * R59: lần chạy từ tin kênh mang nội dung khách/người nhắn, nên chỉ người nối/trực kênh đó (aris_channel_ids của người gọi, tx đã ở trong RLS) xem được nội dung.
 * Kênh lấy từ đồ của lần chạy (kích hoạt kênh). Trả tập mã lần chạy phải giấu; kênh không còn hoặc không xác định được thì giấu (an toàn trước).
 * NC25: lần chạy con (mọi tầng) theo lần chạy gốc của cây: dữ liệu của gốc đi xuống con qua ô nhập, nên ai bị giấu ở gốc cũng bị giấu ở con.
 */
async function restrictedRuns(tx: Tx, runs: RunRow[], graphs: Map<string, Graph>): Promise<Set<string>> {
  const rootOf = (r: RunRow) => (r.parentRunId ? r.rootRunId ?? r.parentRunId : r.id)
  const rootIds = [...new Set(runs.filter((r) => r.parentRunId).map(rootOf))]
  const roots = rootIds.length ? await tx.select().from(schema.workflowRun).where(inArray(schema.workflowRun.id, rootIds)) : []
  const rootGraphs = await graphsOfRuns(tx, roots.filter((r) => r.trigger === 'channel'))
  const tops = [...runs.filter((r) => !r.parentRunId), ...roots]
  const chanOf = new Map<string, string | null>()
  for (const r of tops) {
    if (r.trigger !== 'channel') continue
    const g = graphs.get(r.id) ?? rootGraphs.get(r.id)
    const t = g ? triggerOf(g) : null
    const id = t?.kind === 'trigger.channel' ? (cfg(t).channelId as unknown) : null
    chanOf.set(r.id, typeof id === 'string' && id ? id : null)
  }
  const ids = [...new Set([...chanOf.values()].filter((x): x is string => !!x))]
  const mine = new Set(ids.length ? (await tx.select({ id: schema.channel.id }).from(schema.channel).where(and(inArray(schema.channel.id, ids), sql`${schema.channel.id} in (select aris_channel_ids())`))).map((x) => x.id) : [])
  const hiddenTop = new Set([...chanOf].filter(([, ch]) => !ch || !mine.has(ch)).map(([run]) => run))
  // Gốc không đọc được (không thể xảy ra khi con còn: con xoá theo gốc) thì giấu.
  const seen = new Set(tops.map((r) => r.id))
  return new Set(runs.filter((r) => hiddenTop.has(rootOf(r)) || !seen.has(rootOf(r))).map((r) => r.id))
}

export async function listRunsW(c: Ctx, input: { id: string; status?: RunRow['status'][]; mode?: 'real' | 'test'; before?: string; beforeId?: string }) {
  const { rows, graphs, hidden, blocked } = await guard(tx_(c, async (tx) => {
    await visible(tx, input.id)
    const rows = await listRuns(tx, { workflowId: input.id, status: input.status as never, mode: input.mode, before: input.before ? new Date(input.before) : undefined, beforeId: input.beforeId, limit: PAGE + 1 })
    const graphs = await graphsOfRuns(tx, rows.slice(0, PAGE))
    const failed = rows.slice(0, PAGE).filter((r) => r.status === 'failed').map((r) => r.id)
    return { rows, graphs, hidden: await restrictedRuns(tx, rows.slice(0, PAGE), graphs), blocked: await blockedRunIds(tx, failed) }
  }))
  const page = rows.slice(0, PAGE)
  const last = page[page.length - 1]
  const more = rows.length > PAGE && !!last
  return {
    items: page.map((r) => ({
      id: r.id, mode: r.mode, trigger: r.trigger as never, status: r.status as never, error: hidden.has(r.id) ? null : r.error, restricted: hidden.has(r.id), blocked: blocked.has(r.id), createdAt: iso(r.createdAt), endedAt: r.endedAt ? iso(r.endedAt) : null,
      at: r.at ? { stepId: r.at.stepId, name: graphs.get(r.id)?.steps.find((s) => s.id === r.at!.stepId)?.name ?? '', status: r.at.status as never } : null,
    })),
    nextBefore: more ? iso(last.createdAt) : null,
    nextBeforeId: more ? last.id : null,
  }
}

/** Mã luồng bot mà người gọi xem được: luồng riêng của chính họ (hoặc luồng chủ bot nếu họ là chủ bot). Luồng riêng của người chạy mà người khác xem thì không. */
async function viewableThreads(c: Ctx, tx: Tx, botRunIds: string[]): Promise<Map<string, { threadId: string; botId: string }>> {
  const out = new Map<string, { threadId: string; botId: string }>()
  if (!botRunIds.length) return out
  const runs = await tx.select({ id: schema.run.id, threadId: schema.run.threadId, botId: schema.run.botId }).from(schema.run).where(inArray(schema.run.id, botRunIds))
  if (!runs.length) return out
  const threads = await tx.select({ id: schema.thread.id, userId: schema.thread.userId }).from(schema.thread).where(inArray(schema.thread.id, runs.map((r) => r.threadId)))
  const bots = await tx.select({ id: schema.bot.id, ownerId: schema.bot.ownerId }).from(schema.bot).where(inArray(schema.bot.id, runs.map((r) => r.botId)))
  const owner = new Map(bots.map((b) => [b.id, b.ownerId]))
  const mine = new Map(threads.map((t) => [t.id, t.userId]))
  for (const r of runs) {
    if (!mine.has(r.threadId)) continue
    const person = mine.get(r.threadId) ?? owner.get(r.botId)
    if (person === c.user.id) out.set(r.id, { threadId: r.threadId, botId: r.botId })
  }
  return out
}

export async function getRunW(c: Ctx, input: { runId: string }) {
  const d = await guard(tx_(c, async (tx) => {
    const run = await runOf(tx, input.runId)
    const graph = await graphOfRun(tx, run)
    const hidden = (await restrictedRuns(tx, [run], new Map([[run.id, graph]]))).has(run.id)
    const steps = await stepRunsOf(tx, c.deps.env.masterKey, run)
    const threads = hidden ? new Map<string, { threadId: string; botId: string }>() : await viewableThreads(c, tx, [...new Set(steps.flatMap((s) => (s.botRunId ? [s.botRunId] : [])))])
    return { run, graph, steps, threads, hidden, input: hidden ? null : await runInput(tx, c.deps.env.masterKey, run), counts: await childCounts(tx, run.id) }
  }))
  const { run, graph, steps, threads, hidden } = d
  // NC25: tóm tắt con theo bước, chỉ con số (nội dung của con mở riêng, theo quyền xem của con). Thứ tự theo bước trong đồ.
  const order = new Map(graph.steps.map((s, i) => [s.id, i]))
  const summary = new Map<string, { stepId: string; total: number; ok: number; failed: number; running: number }>()
  for (const r of d.counts) {
    const x = summary.get(r.stepId) ?? { stepId: r.stepId, total: 0, ok: 0, failed: 0, running: 0 }
    x.total += r.n
    if (r.status === 'succeeded') x.ok += r.n
    else if (r.status === 'failed') x.failed += r.n
    else if (ACTIVE_RUN.includes(r.status)) x.running += r.n
    summary.set(r.stepId, x)
  }
  const childrenSummary = [...summary.values()].sort((a, b) => (order.get(a.stepId) ?? 1e9) - (order.get(b.stepId) ?? 1e9) || a.stepId.localeCompare(b.stepId))
  const waiting = steps.filter((s) => s.status === 'waiting')
  const at = (() => {
    const s = [...steps].reverse().find((x) => (run.status === 'waiting' && x.status === 'waiting') || (run.status === 'failed' && x.status === 'failed'))
    return s ? { stepId: s.stepId, name: graph.steps.find((x) => x.id === s.stepId)?.name ?? '', status: s.status as never } : null
  })()
  const lastFailed = run.status === 'failed' ? [...steps].reverse().find((x) => x.status === 'failed') : undefined
  const blocked = lastFailed?.errorCode === 'LOOP_BLOCKED'
  // Chỉ lần chạy đang chờ link mới có link; ký bằng khoá link dùng chung với runtime, host như trang công khai.
  const linkUrl = !hidden && run.status === 'waiting' && waiting.some((s) => s.waitReason === 'link')
    ? `${origin(c.deps.env.appOrigin ?? c.deps.env.baseUrl)}/w/resume/${linkToken(run.id, workflowLinkSecret(c.deps.env.masterKey))}`
    : null
  let retryNeedsConfig = false
  if (run.status === 'failed') {
    try { retryNeedsConfig = (await c.deps.runtime.workflows('retry-needs-config', { runId: run.id }) as { needs?: boolean })?.needs === true } catch (e) { console.error('[workflow] hỏi runtime retry-needs-config:', (e as Error)?.message) }
  }
  return {
    id: run.id, mode: run.mode, trigger: run.trigger as never, status: run.status as never, error: hidden ? null : run.error, restricted: hidden, blocked, createdAt: iso(run.createdAt), endedAt: run.endedAt ? iso(run.endedAt) : null, at,
    graph, input: d.input, versionId: run.versionId, linkUrl, retryNeedsConfig, canUseCurrentConfig: run.runAs === c.user.id,
    childrenSummary, parent: run.parentRunId && run.parentStepId !== null && run.childIndex !== null ? { runId: run.parentRunId, stepId: run.parentStepId, index: run.childIndex } : null,
    steps: steps.map((s) => ({
      id: s.id, stepId: s.stepId, seq: s.seq, attempt: s.attempt, status: s.status as never, waitReason: s.waitReason as never, dueAt: s.dueAt ? iso(s.dueAt) : null, port: s.port,
      retryLeft: s.status === 'waiting' && s.waitReason === 'retry' ? s.retryLeft : null,
      input: hidden ? null : s.inputData, output: hidden ? null : s.outputData, errorCode: s.errorCode, error: hidden ? null : s.error, botRunId: s.botRunId, botThreadId: s.botRunId ? threads.get(s.botRunId)?.threadId ?? null : null, botId: s.botRunId ? threads.get(s.botRunId)?.botId ?? null : null,
      startedAt: iso(s.startedAt), endedAt: s.endedAt ? iso(s.endedAt) : null,
    })),
  }
}

const CHILD_PAGE = 30

/** NC25: một trang lần chạy con của một bước. Quyền xem theo lần chạy cha (RLS; gốc từ tin kênh mà người xem không trực thì giấu lỗi của con). */
export async function childrenW(c: Ctx, input: { runId: string; stepId: string; status?: RunRow['status'][]; cursor?: number; limit?: number }) {
  const limit = input.limit ?? CHILD_PAGE
  const { rows, hidden, graphs } = await guard(tx_(c, async (tx) => {
    const run = await runOf(tx, input.runId)
    const hidden = (await restrictedRuns(tx, [run], new Map([[run.id, await graphOfRun(tx, run)]]))).has(run.id)
    const rows = await listChildRuns(tx, { parentRunId: run.id, stepId: input.stepId, status: input.status as never, after: input.cursor, limit: limit + 1 })
    return { rows, hidden, graphs: await graphsOfRuns(tx, rows.slice(0, limit)) }
  }))
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  return {
    items: page.map((r) => ({
      id: r.id, index: r.childIndex ?? 0, kind: (r.childKind ?? 'call') as 'call' | 'item' | 'branch', status: r.status as never, error: hidden ? null : r.error, restricted: hidden,
      createdAt: iso(r.createdAt), endedAt: r.endedAt ? iso(r.endedAt) : null,
      at: r.at ? { stepId: r.at.stepId, name: graphs.get(r.id)?.steps.find((s) => s.id === r.at!.stepId)?.name ?? '', status: r.at.status as never } : null,
    })),
    nextCursor: rows.length > limit && last ? last.childIndex : null,
  }
}

/** NC25: bước Gọi/Lặp của bản hiện hành: bản con đang ghim và bản hiện hành mới nhất của con (web báo "Đang dùng v3, đã có v4"). */
export async function childUpdatesW(c: Ctx, input: { id: string }) {
  return guard(tx_(c, async (tx) => {
    const w = await visible(tx, input.id)
    if (!w.currentVersionId) return []
    const v = await getVersion(tx, w.currentVersionId)
    const pins = v.children ?? {}
    const steps = v.graph.steps.filter((s) => (s.kind === 'flow.call' || s.kind === 'flow.each') && pins[s.id])
    if (!steps.length) return []
    const V = schema.workflowVersion, Wf = schema.workflow
    const pinned = await tx.select({ id: V.id, version: V.version, workflowId: V.workflowId }).from(V).where(inArray(V.id, steps.map((s) => pins[s.id]!)))
    const kids = pinned.length ? await tx.select({ id: Wf.id, name: Wf.name, current: Wf.currentVersionId }).from(Wf).where(inArray(Wf.id, [...new Set(pinned.map((p) => p.workflowId))])) : []
    const cur = kids.flatMap((k) => (k.current ? [k.current] : []))
    const latest = cur.length ? await tx.select({ id: V.id, version: V.version }).from(V).where(inArray(V.id, cur)) : []
    return steps.flatMap((s) => {
      const p = pinned.find((x) => x.id === pins[s.id])
      const k = p ? kids.find((x) => x.id === p.workflowId) : undefined
      if (!p || !k) return []
      return [{ stepId: s.id, workflowId: k.id, name: k.name, pinned: p.version, latest: latest.find((x) => x.id === k.current)?.version ?? p.version }]
    })
  }))
}

export async function retryRunW(c: Ctx, input: { runId: string; useCurrentConfig: boolean; consent?: ConsentGiven | undefined }) {
  const run = await guard(tx_(c, (tx) => runOf(tx, input.runId)))
  // Runtime cũng kiểm, nhưng báo INVALID (400); ở đây là xung đột trạng thái nên CONFLICT.
  if (run.status !== 'failed') throw conflict('Chỉ chạy lại được lần chạy đã lỗi')
  // R48: cấu hình mới của người khác chạy dưới tên người chạy cũ là leo quyền.
  if (input.useCurrentConfig && run.runAs !== c.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người chạy mới chạy lại với cấu hình mới được' })
  // NC25: "Dùng cấu hình mới" mà thao tác ghi của cấu hình mới có chữ ký chưa được đồng ý thì từ chối kèm danh sách (INVALID, NEED_CONSENT); đồng ý trong lời gọi thì thêm vào lần chạy.
  let consent: Array<{ key: string; sig: string }> = []
  if (input.useCurrentConfig) {
    const need = await runtime<{ writes?: WriteOf[]; graph?: Graph | null }>(c, 'retry-consent', { runId: input.runId })
    if (need.writes?.length && need.graph) {
      const graph = need.graph
      consent = givenIn(writesOf(graph), input.consent) as typeof consent
      const bad = (input.consent ?? []).some((x) => typeof x !== 'string' && x.sig !== null && !consent.some((i) => i.key === x.key && i.sig === x.sig))
      const missing = bad ? need.writes : need.writes.filter((w) => !consent.some((i) => i.key === w.key && i.sig === w.sig))
      if (missing.length) throw new ORPCError('BAD_REQUEST', { message: 'Cấu hình mới có thao tác ghi chưa được đồng ý', data: { code: 'NEED_CONSENT', writes: await guard(tx_(c, (tx) => labelled(tx, missing, graph))) } })
    }
  }
  await runtime(c, 'retry', { runId: input.runId, useCurrentConfig: input.useCurrentConfig, ...(consent.length ? { consent } : {}) })
  await audit(c, 'workflows.retry', run.workflowId, { runId: input.runId, useCurrentConfig: input.useCurrentConfig })
  return { ok: true as const }
}

const ENDED = ['succeeded', 'failed', 'cancelled']

export async function cancelRunW(c: Ctx, input: { runId: string }) {
  const run = await guard(tx_(c, (tx) => runOf(tx, input.runId)))
  // Đã kết thúc: không còn gì để huỷ, không gọi runtime và không ghi nhật ký.
  if (ENDED.includes(run.status)) return { ok: true as const }
  await runtime(c, 'cancel', { runId: run.id, by: c.user.id })
  await audit(c, 'workflows.cancel', run.workflowId, { runId: run.id })
  return { ok: true as const }
}

/** Chỉ lần chạy thử. Bước chờ duyệt: chỉ người chạy hoặc người có tên trong thẻ (không thì người ngoài thẻ quyết thay người duyệt); bước chờ khác: mọi thành viên space. */
export async function skipWaitW(c: Ctx, input: { runId: string; stepRunId?: string }) {
  const run = await guard(tx_(c, async (tx) => {
    const r = await runOf(tx, input.runId)
    if (r.mode !== 'test') throw new ORPCError('BAD_REQUEST', { message: 'Chỉ bỏ qua chờ được ở lần chạy thử' })
    const step = await waitingStepOf(tx, r.id)
    // W4: chỉ bỏ qua đúng bước chờ người dùng đang thấy; lần chạy đã sang bước chờ khác thì báo xung đột (kiểm lại ở runtime).
    if (input.stepRunId !== undefined && step?.id !== input.stepRunId) throw new WorkflowError('CONFLICT', 'Lần chạy đã đi tiếp khỏi bước chờ này, xem lại rồi bỏ qua chờ')
    if (step?.waitReason === 'approval' && r.runAs !== c.user.id) {
      const [card] = await tx.select({ approvers: schema.workflowApproval.approvers }).from(schema.workflowApproval).where(eq(schema.workflowApproval.stepRunId, step.id))
      if (!card?.approvers.includes(c.user.id)) throw new WorkflowError('FORBIDDEN', 'Chỉ người chạy hoặc người duyệt mới bỏ qua chờ duyệt được')
    }
    return r
  }))
  await runtime(c, 'skip', { runId: run.id, ...(input.stepRunId !== undefined ? { stepRunId: input.stepRunId } : {}) })
  return { ok: true as const }
}

// ---------- Duyệt ----------

const conflict = (m: string) => new ORPCError('CONFLICT', { message: m })

/**
 * Quyết định thẻ duyệt. Ghi bằng kết nối hệ thống (aris_app chỉ đọc thẻ) trong một giao dịch: kiểm người gọi còn là thành viên space và có tên trong thẻ, rồi
 * `decideApproval` (ai trước thắng, đã kèm kiểm đóng và hết hạn). Sau commit mới gọi runtime; runtime chết thì quyết định vẫn giữ (bộ quét đánh thức bước sau).
 */
export async function decideW(c: Ctx, input: { approvalId: string; choice: string; proposal?: string | null; /** NC25 duyệt cả lô: chỉ số dòng được chọn (máy chủ kiểm và lọc). */ picked?: number[] }) {
  const A = schema.workflowApproval
  const now = new Date()
  const done = await guard(c.deps.systemDb.transaction(async (tx) => {
    const [a] = await tx.select().from(A).where(eq(A.id, input.approvalId))
    const [m] = a && a.orgId === c.orgId ? await tx.select({ id: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, a.spaceId), eq(schema.spaceMember.userId, c.user.id))) : []
    if (!a || !m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy thẻ duyệt' })
    if (!a.approvers.includes(c.user.id)) throw new ORPCError('FORBIDDEN', { message: 'Anh/chị không có tên trong danh sách người duyệt' })
    // Thẻ còn mở mà bước đã không còn chờ duyệt (run bị huỷ, bước đã đi tiếp): không quyết được.
    const [st] = await tx.select({ status: schema.workflowStepRun.status, reason: schema.workflowStepRun.waitReason }).from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, a.stepRunId))
    if (!a.decision && !a.closedReason && (st?.status !== 'waiting' || st.reason !== 'approval')) throw conflict('Thẻ duyệt đã đóng')
    if (!a.choices.some((x) => x.key === input.choice)) throw new ORPCError('BAD_REQUEST', { message: 'Lựa chọn không thuộc thẻ duyệt này', data: { code: 'INVALID' } })
    const r = await decideApproval(tx, c.deps.env.masterKey, { id: a.id, userId: c.user.id, choice: input.choice, proposal: input.proposal ?? null, now, ...(input.picked ? { picked: input.picked } : {}) })
    if (r) {
      // Nhật ký cùng giao dịch với quyết định: không có quyết định nào thiếu dấu vết.
      await recordAudit(tx, { orgId: c.orgId, actorUserId: c.user.id, action: 'workflows.decide', targetKind: 'workflow', targetId: a.workflowId, detail: { approvalId: a.id, choice: input.choice, ...(input.picked ? { picked: input.picked.length } : {}) } })
      return { stepRunId: r.stepRunId }
    }
    // Không ghi được: đọc lại để nói đúng lý do.
    const [cur] = await tx.select().from(A).where(eq(A.id, a.id))
    if (cur?.decision) throw conflict('Đã có người quyết định')
    if (cur?.closedReason) throw conflict(cur.closedReason === 'expired' ? 'Đã hết hạn duyệt' : 'Thẻ duyệt đã đóng')
    if (cur && cur.expiresAt <= now) throw conflict('Đã hết hạn duyệt')
    throw conflict('Không quyết định được thẻ này')
  }))
  await runtime(c, 'approval', { stepRunId: done.stepRunId, choice: input.choice, proposal: input.proposal ?? '', by: c.user.id })
    .catch((e: unknown) => console.error('[workflow] quyết định đã ghi nhưng chưa đánh thức được bước (bộ quét sẽ làm):', (e as Error)?.message))
  return { ok: true as const }
}
