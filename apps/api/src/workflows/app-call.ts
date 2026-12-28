// NC25b: trang App gọi workflow (spec mục 13). Trang không có mạng: khung Aris nhận postMessage, hỏi người, rồi gọi apps.runWorkflow ở đây.
// Kiểm ở đây (không tin khung): người bấm thấy trang (RLS: thành viên space), trang chưa lưu trữ, bản đang xem là bản mới nhất hay bản ghim,
// mã đã gắn, workflow cùng space, đang bật, bản hiện hành là Được gọi, người bật còn trong space; trần 10/phút/người, 60/giờ/trang.
// Chạy dưới người bật (run_as của workflow, không do nơi gọi chọn), ghi người bấm, luôn nhiễm (T4). Lỗi trả mã cho trang, không lời chi tiết.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { APP_CALL, type AppCallCode, type AppWorkflowLink } from '@aris/contracts/apps'
import { triggerOf, type Graph, type RunStatus } from '@aris/contracts/workflows'
import { appLinkByKey, appLinks, childOutput, linkApp, pageDetail, recordAudit, schema, unlinkApp, withTenant, WorkflowError, type AppPagePublic, type AuditAction, type RunRow, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { slidingWindow } from '../public/rate-limit.ts'
import { RuntimeError } from '../runtime-client.ts'
import { guard } from './rpc.ts'

type TCtx = { deps: AppDeps; user: { id: string }; orgId: string; tenant: Parameters<typeof withTenant>[1]; headers: Headers }
type Access = (botId: string) => Promise<{ canControl: boolean }>
type Field = AppWorkflowLink['fields'][number]

/** Thời gian chờ kết quả (đổi được trong test). */
export const appCallTiming = { waitMs: APP_CALL.outputWaitMs, pollMs: 500 }

const ENDED = ['succeeded', 'failed', 'cancelled']
const STATUS: Record<AppCallCode, 'NOT_FOUND' | 'CONFLICT' | 'BAD_REQUEST' | 'FORBIDDEN' | 'TOO_MANY_REQUESTS' | 'INTERNAL_SERVER_ERROR'> = {
  KHONG_THAY: 'NOT_FOUND', KHONG_GAN: 'NOT_FOUND', BAN_CU: 'CONFLICT', DANG_TAT: 'CONFLICT', NGUOI_BAT_ROI: 'FORBIDDEN', QUA_TRAN: 'TOO_MANY_REQUESTS',
  DAU_VAO_SAI: 'BAD_REQUEST', LOI: 'INTERNAL_SERVER_ERROR', HET_GIO: 'BAD_REQUEST', TU_CHOI: 'BAD_REQUEST', DA_TAT: 'BAD_REQUEST', DANG_BAN: 'BAD_REQUEST', CAN_DANG_NHAP: 'BAD_REQUEST',
}
/** Lời cho người bấm (khung hiện); trang chỉ nhận mã. */
const TEXT: Partial<Record<AppCallCode, string>> = {
  KHONG_THAY: 'Không tìm thấy trang.', KHONG_GAN: 'Trang chưa gắn quy trình này.', BAN_CU: 'Bản đang xem không phải bản đang dùng của trang.',
  DANG_TAT: 'Quy trình đang tắt hoặc không còn nhận lời gọi.', NGUOI_BAT_ROI: 'Người bật quy trình không còn trong space, quy trình không chạy được.',
  QUA_TRAN: 'Gọi quy trình từ trang quá nhiều lần, thử lại sau.', DAU_VAO_SAI: 'Dữ liệu trang gửi không khớp các trường của quy trình.', LOI: 'Chưa chạy được, thử lại sau.',
}
const fail = (code: AppCallCode): never => { throw new ORPCError(STATUS[code], { message: TEXT[code] ?? TEXT.LOI!, data: { code } }) }

/**
 * CSRF (spec mục 13): các RPC ghi của trang App chỉ nhận yêu cầu từ chính Aris. Theo tiền lệ kb-upload.ts: header sec-fetch-site có mặt mà khác
 * 'same-origin' (trang cùng site khác origin, site lạ, gõ thẳng) thì từ chối; thiếu header thì cho qua (Aris chạy http trên IP LAN, Safari cũ không gửi),
 * còn cookie SameSite=Lax chặn POST khác site. /rpc chưa có lớp chặn chung nên mỗi thủ tục ở đây tự gọi.
 */
export function fromAris(headers: Headers) {
  const site = headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') throw new ORPCError('FORBIDDEN', { message: 'Yêu cầu không đến từ Aris.', data: { code: 'LOI' } })
}

/** Bộ đếm sẵn có (cửa sổ trượt trong bộ nhớ của tiến trình), một bộ cho mỗi API. */
const limiters = new WeakMap<AppDeps, { user: ReturnType<typeof slidingWindow>; page: ReturnType<typeof slidingWindow> }>()
export function appCallLimiters(deps: AppDeps) {
  let l = limiters.get(deps)
  if (!l) { l = { user: slidingWindow({ windowMs: 60_000, max: APP_CALL.perUserMinute }), page: slidingWindow({ windowMs: 3600_000, max: APP_CALL.perPageHour }) }; limiters.set(deps, l) }
  return l
}

const fieldsOf = (g: Graph | null | undefined): Field[] => {
  const t = g ? triggerOf(g) : null
  if (t?.kind !== 'trigger.call') return []
  return (((t.config as { fields?: Field[] } | null)?.fields) ?? []).map((f) => ({ key: f.key, name: f.name, type: f.type, required: f.required !== false }))
}
const isCall = (g: Graph | null | undefined) => !!g && triggerOf(g)?.kind === 'trigger.call'

/** Trang người gọi thấy (RLS), hoặc NOT_FOUND. */
async function pageOf(ctx: TCtx, pageId: string): Promise<AppPagePublic> {
  const d = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => pageDetail(tx, pageId))
  if (!d) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy trang.' })
  return d.page
}

const memberOf = async (db: AppDeps['systemDb'], spaceId: string, userId: string | null) =>
  !!userId && (await db.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, userId)))).length > 0

const audit = (ctx: TCtx, action: AuditAction, workflowId: string, detail: Record<string, unknown>) =>
  ctx.deps.systemDb.transaction((tx) => recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action, targetKind: 'workflow', targetId: workflowId, detail }))

/** Workflow gắn vào trang: tên, gọi được không, các trường, người bật; người điều khiển bot thì kèm workflow Được gọi chưa gắn để chọn. */
export async function listAppWorkflows(ctx: TCtx, input: { pageId: string }, access: Access) {
  const page = await pageOf(ctx, input.pageId)
  const W = schema.workflow, V = schema.workflowVersion
  // Workflow chưa gắn (để chọn) chỉ tải cho người gắn được.
  const canLink = !page.archivedAt && (await access(page.botId)).canControl
  const { links, rows, all } = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const links = await appLinks(tx, page.id)
    const ids = links.map((l) => l.workflowId)
    const rows = ids.length ? await tx.select({ w: W, graph: V.graph }).from(W).leftJoin(V, eq(V.id, W.currentVersionId)).where(inArray(W.id, ids)) : []
    const all = canLink ? await tx.select({ id: W.id, name: W.name, draft: W.draft, graph: V.graph }).from(W).leftJoin(V, eq(V.id, W.currentVersionId))
      .where(and(eq(W.spaceId, page.spaceId), isNull(W.archivedAt))) : []
    return { links, rows, all }
  })
  const runAs = [...new Set(rows.flatMap((r) => (r.w.runAs ? [r.w.runAs] : [])))]
  const members = runAs.length ? await ctx.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.spaceMember).innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId))
    .where(and(eq(schema.spaceMember.spaceId, page.spaceId), inArray(schema.spaceMember.userId, runAs))) : []
  const names = new Map(members.map((m) => [m.id, m.name]))
  const items: AppWorkflowLink[] = links.flatMap((l) => {
    const r = rows.find((x) => x.w.id === l.workflowId)
    if (!r) return []
    const w = r.w
    const runAsName = w.runAs ? names.get(w.runAs) ?? null : null
    return [{ workflowId: w.id, key: l.key, name: w.name, callable: w.status === 'on' && !w.archivedAt && isCall(r.graph) && runAsName !== null, fields: fieldsOf(r.graph), runAsName, output: w.appOutput }]
  })
  const candidates = canLink ? all.filter((w) => isCall(w.graph ?? w.draft) && !links.some((l) => l.workflowId === w.id)).map((w) => ({ id: w.id, name: w.name })) : []
  return { items, canLink, candidates }
}

/** Trang người gọi sửa được: chưa lưu trữ, điều khiển được bot của trang (chủ bot, quản trị space). Bot không tự gắn: chỉ RPC này ghi. */
async function writablePage(ctx: TCtx, pageId: string, access: Access): Promise<AppPagePublic> {
  const page = await pageOf(ctx, pageId)
  if (page.archivedAt) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy trang.' })
  if (!(await access(page.botId)).canControl) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot hoặc quản trị space gắn được quy trình vào trang của bot này.' })
  return page
}

export async function linkAppWorkflow(ctx: TCtx, input: { pageId: string; workflowId: string; key: string }, access: Access) {
  fromAris(ctx.headers)
  const page = await writablePage(ctx, input.pageId, access)
  await guard((async () => {
    // Workflow người gắn thấy được (RLS), cùng space với trang, chưa lưu trữ, có kích hoạt Được gọi.
    const [r] = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select({ w: schema.workflow, graph: schema.workflowVersion.graph }).from(schema.workflow)
      .leftJoin(schema.workflowVersion, eq(schema.workflowVersion.id, schema.workflow.currentVersionId)).where(eq(schema.workflow.id, input.workflowId)))
    if (!r || r.w.spaceId !== page.spaceId) throw new WorkflowError('NOT_FOUND', 'Không tìm thấy quy trình trong space của trang')
    if (r.w.archivedAt) throw new WorkflowError('CONFLICT', 'Quy trình đã lưu trữ')
    if (!isCall(r.graph ?? r.w.draft)) throw new WorkflowError('INVALID', 'Chỉ gắn được quy trình có kích hoạt Được gọi')
    await ctx.deps.systemDb.transaction((tx: Tx) => linkApp(tx, { pageId: page.id, workflowId: r.w.id, key: input.key, addedBy: ctx.user.id }))
  })())
  await audit(ctx, 'workflows.app_link', input.workflowId, { pageId: page.id, key: input.key })
  return { ok: true as const }
}

export async function unlinkAppWorkflow(ctx: TCtx, input: { pageId: string; workflowId: string }, access: Access) {
  fromAris(ctx.headers)
  const page = await writablePage(ctx, input.pageId, access)
  const gone = await ctx.deps.systemDb.transaction((tx: Tx) => unlinkApp(tx, { pageId: page.id, workflowId: input.workflowId }))
  if (gone) await audit(ctx, 'workflows.app_unlink', input.workflowId, { pageId: page.id })
  return { ok: true as const }
}

/** Mã của lỗi runtime: engine/route đã kiểm lại trong giao dịch tạo lần chạy (workflow vừa tắt, đầu vào sai, quá trần giờ của workflow). */
function runtimeCode(e: unknown): AppCallCode {
  if (!(e instanceof RuntimeError)) return 'LOI'
  if (e.code === 'LIMIT') return 'QUA_TRAN'
  if (e.code === 'NOT_FOUND') return 'KHONG_THAY'
  // INVALID kèm reason 'input': route của runtime báo đầu vào trang sai (routes.ts appInput); còn lại là engine báo tắt, lưu trữ, không phải Được gọi.
  if (e.code === 'INVALID') return e.reason === 'input' ? 'DAU_VAO_SAI' : 'DANG_TAT'
  return 'LOI'
}

export async function runAppWorkflow(ctx: TCtx, input: { pageId: string; versionId: string; key: string; inputs: Record<string, string | number | boolean>; requestId: string }) {
  fromAris(ctx.headers)
  if (Buffer.byteLength(JSON.stringify(input.inputs)) > APP_CALL.msgMaxBytes) fail('DAU_VAO_SAI')
  const found = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const d = await pageDetail(tx, input.pageId)
    if (!d || d.page.archivedAt) return null
    const link = await appLinkByKey(tx, { pageId: d.page.id, key: input.key })
    const [r] = link ? await tx.select({ w: schema.workflow, graph: schema.workflowVersion.graph }).from(schema.workflow)
      .leftJoin(schema.workflowVersion, eq(schema.workflowVersion.id, schema.workflow.currentVersionId)).where(eq(schema.workflow.id, link.workflowId)) : []
    return { page: d.page, link, w: r?.w ?? null, graph: r?.graph ?? null }
  })
  if (!found) return fail('KHONG_THAY')
  const { page, link, w, graph } = found
  // Bản cũ không gọi được (T6): chỉ bản mới nhất hoặc bản đang ghim lên link.
  if (input.versionId !== page.latestVersionId && input.versionId !== page.pinnedVersionId) fail('BAN_CU')
  if (!link || !w) return fail('KHONG_GAN')
  if (w.spaceId !== page.spaceId || w.archivedAt || w.status !== 'on' || !isCall(graph)) fail('DANG_TAT')
  // Người bật: run_as của workflow, phải còn trong space (gỡ khỏi space thì workflow bị tắt, kiểm lại đây cho lúc đua).
  if (!(await memberOf(ctx.deps.systemDb, page.spaceId, w.runAs))) fail('NGUOI_BAT_ROI')
  const lim = appCallLimiters(ctx.deps)
  if (!lim.user.peek(ctx.user.id).ok || !lim.page.peek(page.id).ok) fail('QUA_TRAN')
  lim.user(ctx.user.id); lim.page(page.id)
  let started: { runId: string; status: RunStatus; dup?: boolean }
  try {
    started = await ctx.deps.runtime.workflows('start', {
      workflowId: w.id, mode: 'real', trigger: 'app', input: input.inputs, runAs: w.runAs, triggeredBy: ctx.user.id, tainted: true,
      dedupeKey: `app:${ctx.user.id}:${input.requestId}`,
    }) as { runId: string; status: RunStatus; dup?: boolean }
  } catch (e) {
    const code = runtimeCode(e)
    if (code === 'LOI') console.error('[app-pages] gọi quy trình lỗi', (e as Error)?.name, (e as Error)?.message)
    return fail(code)
  }
  if (!started.dup) await audit(ctx, 'workflows.run', w.id, { runId: started.runId, via: 'app', pageId: page.id })
  if (!w.appOutput) return { runId: started.runId, status: started.status as RunStatus }
  const run = await settle(ctx, started.runId, w.id)
  if (!run) return { runId: started.runId, status: started.status as RunStatus }
  let output: unknown
  if (run.status === 'succeeded') {
    try { output = await ctx.deps.systemDb.transaction((tx) => childOutput(tx, ctx.deps.env.masterKey, run)) } catch { output = undefined }
  }
  return { runId: run.id, status: run.status as RunStatus, ...(output !== undefined ? { output } : {}) }
}

/** Đọc lại lần chạy tới khi kết thúc hay hết thời gian chờ (30 giây); không giữ giao dịch trong lúc chờ. */
async function settle(ctx: TCtx, runId: string, workflowId: string): Promise<RunRow | null> {
  const deadline = Date.now() + appCallTiming.waitMs
  for (;;) {
    const [r] = await ctx.deps.systemDb.select().from(schema.workflowRun).where(and(eq(schema.workflowRun.id, runId), eq(schema.workflowRun.workflowId, workflowId)))
    if (!r || ENDED.includes(r.status)) return r ?? null
    const left = deadline - Date.now()
    if (left <= 0) return r
    await new Promise((resolve) => setTimeout(resolve, Math.min(appCallTiming.pollMs, left)))
  }
}
