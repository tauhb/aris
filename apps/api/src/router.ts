import { guessVision } from './vision.ts'
import { cancelParkedRun, retryParkedRun } from './budget/parked.ts'
import { implement, ORPCError } from '@orpc/server'
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, max, ne, or, sql } from 'drizzle-orm'
import { BOT_FILE_MAX_BYTES, BotFile, botFileName, contract, ownerBlockText, parseBotFile, parseTeamFile, serializeTeamFile, teamFileName, validateTeamFile, TEAM_FILE_MAX_BYTES, SpaceRole, describeEvent, isDeepseekBaseUrl, plainOf, decideGroupWake, fallbackBot, withCardWaitNote, type AgentId, type BotNotify, type GroupDecision, type GroupRouteT, type GroupWakeInput, type GroupWakeMember, type ApprovalMode } from '@aris/contracts'
import type { ApiKeyLevel } from '@aris/contracts/public-api'
import type { ApiPrincipal } from './public/principal.ts'
import { MODEL_EGRESS_DENIED, ModelEgressDenied, modelFetch, readJsonLimited, type ModelEgressPolicy } from '@aris/contracts/model-egress'
import { freshTools, needsReviewFor, orgModules, orgPolicyOf, PLAN_KINDS, PLUGIN_READ_ONLY, readRests, type Db, hashSignupToken, newSignupToken, requestIssueWorkStop } from '@aris/db'
import { canManageCredential, canRemoveCredential, isAdminRole, usableBySpace, type CredentialActor, createSection, deleteSection, renameSection, SectionError, DEFAULT_TIMEZONE, validTimezone, type SecretKind, applyBotChange, botNameTaken, isReservedBotName, credentialsForSpace, personalProvidersAllowed, botsUsingModels, chainOf, detachCredential, moveChainHead, readChain, usableChain, usableChains, writeRest, lockBotNames, appendEvent, appendMessage, countUnread, countUnreadMany, lastMessages, botsWaiting, draftOfRun, listEvents, listMessages, listMessagesById, newWrappedSpaceKey, toggleReaction, open, schema, seal, withTenant, type Tenant, type Tx, listComputerEvents, listChain, asksOfRun, byToRun, waitingCardsOfRuns, listSecrets, putSecret, deleteSecret, revealSecretById, putFile, MAX_FILE_BYTES, botThreadOf, disableRoutinesOfPerson, ensureBotThread, ownerThreadOf, privateSessionKey, threadPeople, waitingCardsOfThread, openSealedThread, sealedExpiresAt, sealedThreadOf, addGroupRoute, cancelGroupRoutes, groupRoutesOf, groupFloor, askingBots, hasOpenCardOfRun, helperUsable, openWake, type GroupWake } from '@aris/db'
import type { AppDeps } from './app.ts'
import * as keys from './api-keys.ts'
import { REAUTH_WINDOW_MS } from './auth.ts'
import { signCap } from './computer.ts'
import { newPairCode, PAIR_TTL_MS, pairCodeHash } from './hand.ts'
import { RuntimeError } from './runtime-client.ts'
import { assertUsableModel, PERSONAL_OFF } from './model-check.ts'
import { openPlans, planAccess, planOf, PlanReloginNeeded, planRelogin } from './plans/index.ts'
import { planBegin, planCancel, planFinish, planPoll } from './plans/login.ts'
import { probeAndSave, probeCredential, saveProbe } from './tool-probe.ts'
import { BACK_TO_RUNNER, forgetMachine, machineAgents, ownMachine, ownMachines, setAgentModel } from './machine-agents.ts'
import { getMemory, memoryChanged, memoryOverview, memoryRevisions, openWorkChange, openWorkList, openWorkSave, restoreMemory, rpcMemoryError, updateMemory, type MemTarget } from './memory.ts'
import { markRunStopped, archiveBot, archiveGroup, BotLifecycleError, copyNameOf, createGroup, duplicateBot, exportBot, exportTeam, importTeam, previewTeam, teamBotReason, freeBotName, importBot, previewImport, providerOf, type ModelChoice, GroupError, GROUP_MIN_BOTS, groupMembers, listRoutines, markGroupRead, moveBotMemoryToShared, purgeBot, readMemory, restoreBot, routineCopyable, updateGroup } from '@aris/db'
import * as routine from './routines.ts'
import * as kb from './kb.ts'
import * as kbGaps from './kb-gaps.ts'
import * as kbFacts from './kb-facts.ts'
import * as kbSyncs from './kb-syncs.ts'
import * as lib from './kb-librarian.ts'
import * as admKb from './admin/kb.ts'
import * as conn from './connections.ts'
import * as src from './sources/service.ts'
import * as plg from './plugins/service.ts'
import * as prm from './promotions.ts'
import * as caps from './bot-caps.ts'
import * as webSearch from './web-search-settings.ts'
import { adminWrite, needAdmin } from './admin/guard.ts'
import { watchesCreate, watchesList, watchesRemove, watchesUpdate, watchItemDone } from './today/watches.ts'
import { chatLinksIssue, chatLinksList, chatLinksUnlink } from './me/chat-links.ts'
import { todayAccept, todayAnswerExpired, todayBadge, todayDismiss, todayOverview, todayPrefsGet, todayPrefsSet } from './today/routes.ts'
import { adminProactiveGet, adminProactiveSet } from './admin/proactive.ts'
import { adminNotificationsPrefs, adminNotificationsSetDigestHour, adminNotificationsSetPref, notificationsList, notificationsMarkRead, notificationsPrefs, notificationsResetPrefs, notificationsSetPref, notificationsUnread, notificationsWatch } from './notifications/routes.ts'
import { waitingCount, waitingList } from './waiting.ts'
import { pushConfig, pushSubscribe, pushUnsubscribe } from './notifications/push.ts'
import * as adm from './admin/skills.ts'
import * as admMembers from './admin/members.ts'
import * as admOffboard from './admin/offboard.ts'
import { afterLeaveSpace, leaveSpaceIn, stillMember } from './leave-space.ts'
import { adminOverview } from './admin/overview.ts'
import { adminBackupStatus } from './admin/backup.ts'
import * as admConn from './admin/connections.ts'
import * as admPeople from './admin/people.ts'
import * as admBots from './admin/bots.ts'
import * as admPa from './admin/plugins-api.ts'
import { reviewSetting, setReview, undoReview } from './memory-review.ts'
import { memoryChanges, memorySuggestions, resolveMemorySuggestion, undoMemoryBatch, unforgetMemory } from './memory-log.ts'
import { adminMemoryReviewGet, adminMemoryReviewSet } from './admin/memory-review.ts'
import { adminVoiceGet, adminVoiceSet } from './admin/voice.ts'
import { adminFeaturesGet, adminFeaturesSet } from './admin/features.ts'
import * as voice from './voice/service.ts'
import * as ch from './channels/service.ts'
import * as inbox from './channels/inbox.ts'
import * as rooms from './channels/rooms.ts'
import { adminUsage } from './admin/usage.ts'
import { adminRatingsList, adminRatingsSummary } from './admin/ratings.ts'
import * as rat from './ratings.ts'
import * as imp from './bot-improve.ts'
import * as bud from './budget/routes.ts'
import { adminAudit } from './admin/audit.ts'
import * as vrpc from './bot-versions-rpc.ts'
import * as drafts from './bot-drafts.ts'
import * as btests from './bot-tests.ts'
import { activityList, botRestore, botRevisions, botUndo, filesList, filesTrash, fileStates } from './activity.ts'
import { ownSealedThread, ownThread, ownWorkThread, sendableBot, sendMessage, type UserCtx } from './send.ts'
import * as issueWork from './issue-work.ts'
import { stopThread } from './stop.ts'
import { forkThread } from './fork.ts'
import * as side from './side-chat.ts'
import { createChatShare, listChatShares, previewChatShare, revokeChatShare } from './chat-share.ts'
import { searchChat } from './chat-search.ts'
import { editDraft } from './drafts.ts'
import { draftSkillFromMessage } from './skill-draft.ts'
import { newSession, prewarm, threadContext } from './new-session.ts'
import { answerPublic, archiveApp, getApp, listApps, pinApp, restoreApp, rotateKeyApp, setShareApp } from './apps/rpc.ts'
import { fromAris, linkAppWorkflow, listAppWorkflows, runAppWorkflow, unlinkAppWorkflow } from './workflows/app-call.ts'
import * as T from './tables/rpc.ts'
import * as WF from './workflows/rpc.ts'
import * as WFF from './workflows/file.ts'
const retryDeadlock = WF.retryDeadlock
import { addRule, delegateGet, delegateRemove, delegateSet, forwardApproval, answerApproval, answerHuman, declineSecret, fromRuntime, provideSecret, approvalsGet, listDecisionLog, listRulesOf, removeRule, setMode, spaceGet, spaceSet } from './approvals.ts'
import { versioned } from './bot-versions.ts'

/** Hộp luồng giao việc chỉ cần phần đầu: một tin có thể dài tới 500.000 ký tự. Không cắt giữa cặp surrogate. */
const CHAIN_TEXT_MAX = 2000
function chainText(t: string): string {
  if (t.length <= CHAIN_TEXT_MAX) return t
  const c = t.charCodeAt(CHAIN_TEXT_MAX)
  return t.slice(0, c >= 0xdc00 && c <= 0xdfff ? CHAIN_TEXT_MAX - 1 : CHAIN_TEXT_MAX)
}

/** Thẻ giữa các bot không có câu hỏi hay nhãn: dựng dòng xem trước từ loại thẻ. */
function cardPreview(card: Record<string, unknown> | undefined): string | undefined {
  if (card?.kind === 'bot-team') return 'Đã giao việc'
  if (card?.kind === 'subagent') return `Subagent: ${String(card.task ?? '')}`
  if (card?.kind === 'session_divider') return 'Phiên mới'
  if (card?.kind === 'model_switch') return 'Đã chuyển model'
  if (card?.kind === 'model_return') return 'Đã quay lại model'
  if (card?.kind === 'model_failed') return 'Chưa trả lời được'
  if (card?.kind === 'unverified') return 'Bot báo xong nhưng chưa có kết quả'
  if (card?.kind === 'unverified-note') return 'Chưa có kết quả'
  if (card?.kind === 'plot') return `Biểu đồ: ${String(card.title ?? '')}`
  if (card?.kind === 'search') return `Đã tìm ${Array.isArray(card.queries) ? card.queries.length : 0} câu`
  if (card?.kind !== 'bot-message') return undefined
  if (card.direction === 'stopped') return card.reason === 'wakes' ? 'Đã tạm dừng các lượt tự chạy' : card.reason === 'wakes_other' ? 'Đang tạm dừng nhận việc' : 'Đã dừng giao việc'
  const ns = ((card.peers ?? []) as Array<{ name: string }>).map((p) => p.name)
  const who = ns.length < 2 ? (ns[0] ?? '') : `${ns.slice(0, -1).join(', ')} và ${ns.at(-1)}`
  return card.direction === 'in' ? `${who} giao việc` : `${who} đã trả lời`
}

function previewOf(blocks: Array<{ type: string; text?: string; name?: string; card?: Record<string, unknown> }>): string {
  const b = blocks.find((x) => x.type === 'text' && x.text?.trim()) ?? blocks[0]
  const s = !b ? '' : b.type === 'text' ? plainOf(b.text!) : b.type === 'file' ? `Tệp ${b.name}` : String(cardPreview(b.card) ?? b.card?.question ?? b.card?.label ?? (b.card?.kind === 'bot-change' ? b.card.summary : '') ?? '')
  return s.slice(0, 80)
}

type CredentialRow = typeof schema.modelCredential.$inferSelect
const scopeOf = (c: { spaceId: string | null }) => (c.spaceId === null ? 'org' as const : 'personal' as const)
const actorOf = (context: { user: { id: string }; role: 'owner' | 'admin' | 'member' }): CredentialActor => ({ userId: context.user.id, role: context.role })

/** Tên chủ gói: người dùng thấy nhãn này ở mọi chỗ chọn model. Đọc bằng systemDb vì thành viên không đọc được tên qua RLS. */
async function planOwners(context: { deps: AppDeps }, creds: Array<Pick<CredentialRow, 'ownerId' | 'authKind'>>): Promise<Map<string, string>> {
  const ids = [...new Set(creds.filter((c) => c.authKind !== 'api_key').map((c) => c.ownerId))]
  if (!ids.length) return new Map()
  const rows = await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, ids))
  return new Map(rows.map((u) => [u.id, u.name]))
}
const authKindOf = (c: Pick<CredentialRow, 'authKind'>) => planOf(c.authKind)?.id ?? 'api_key' as const

function toCredential(c: CredentialRow, actor: CredentialActor, allowPersonal: boolean, owners: Map<string, string> = new Map()) {
  return {
    id: c.id, label: c.label, models: c.models, baseUrl: canManageCredential(c, actor) ? c.baseUrl : null, scope: scopeOf(c), spaceId: c.spaceId,
    active: usableBySpace(c, c.spaceId ?? '', allowPersonal), deepseek: isDeepseekBaseUrl(c.baseUrl),
    authKind: authKindOf(c), planOwnerName: owners.get(c.ownerId) ?? null,
    noTools: c.models.filter((m) => freshTools(c.toolsOk)[m] === false),
  }
}

async function personalAllowed(context: { deps: AppDeps; orgId: string }): Promise<boolean> {
  const [org] = await context.deps.systemDb.select({ allow: schema.organization.allowPersonalProviders }).from(schema.organization).where(eq(schema.organization.id, context.orgId))
  return org?.allow ?? false
}

async function personalSpaceOf(context: { deps: AppDeps; orgId: string; user: { id: string } }) {
  const [sp] = await context.deps.systemDb.select().from(schema.space).where(and(eq(schema.space.ownerId, context.user.id), eq(schema.space.isPersonal, true), eq(schema.space.orgId, context.orgId)))
  if (!sp) throw new ORPCError('PRECONDITION_FAILED', { message: 'Tài khoản chưa có space cá nhân.' })
  return sp
}

/** Bot có dùng được nhà cung cấp này không, xét theo space của bot và công tắc của công ty. Không tìm thấy thì không chặn ở đây. */
async function modelBlocked(context: { deps: AppDeps; orgId: string }, credentialId: string, spaceId: string): Promise<boolean> {
  const [c] = await context.deps.systemDb.select({ spaceId: schema.modelCredential.spaceId }).from(schema.modelCredential).where(eq(schema.modelCredential.id, credentialId))
  return !!c && !usableBySpace(c, spaceId, await personalAllowed(context))
}

/** Gọi thử chat 1 token: trả null nếu dùng được, hoặc câu báo lỗi cho người dùng. */
/** Kiểm gói bằng danh sách model: không tiêu hạn mức của gói. */
async function checkPlan(context: { deps: AppDeps }, plan: NonNullable<ReturnType<typeof planOf>>, c: CredentialRow): Promise<string | null> {
  try {
    await plan.models(context.deps.env, c.baseUrl, await planAccess(context.deps, plan, c))
    return null
  } catch (e) {
    return e instanceof PlanReloginNeeded ? planRelogin(plan) : `Không kết nối được ${plan.vendor}.`
  }
}

async function preflight(egress: ModelEgressPolicy, baseUrl: string, apiKey: string, model: string): Promise<string | null> {
  const { status, denied } = await pingModel(egress, baseUrl, apiKey, model)
  if (denied) return MODEL_EGRESS_DENIED
  if (status === null) return 'Không kết nối được endpoint model; kiểm tra URL.'
  if (status === 401 || status === 403) return 'Khoá API không đúng hoặc đã bị thu hồi.'
  if (status === 404 || status === 400) return `Không dùng được model ${model}.`
  if (status < 200 || status > 299) return `Endpoint model trả lỗi ${status}.`
  return null
}

/**
 * Bắt tên model gõ sai, sau khi khoá đã qua preflight. Tên có trong danh sách của hãng thì cho qua; tên khác thì gọi thử.
 * Hãng bận, lỗi mạng, hay chỉ chê tham số `max_tokens` của lời thử (model đòi `max_completion_tokens`) thì không kết luận tên sai.
 */
async function rejectedModels(egress: ModelEgressPolicy, baseUrl: string, apiKey: string, models: string[]): Promise<string | null> {
  if (!models.length) return null
  const listed = new Set(await listModels(egress, baseUrl, apiKey).then((r) => r.models.map((m) => m.id), () => []))
  const unlisted = models.filter((m) => !listed.has(m))
  const bad: string[] = []
  // Hãng không có danh sách thì mọi model đều phải gọi thử: mỗi đợt 8 lời, kẻo chạm giới hạn tốc độ của hãng.
  for (let i = 0; i < unlisted.length; i += 8) {
    const batch = unlisted.slice(i, i + 8)
    const pings = await Promise.all(batch.map((m) => pingModel(egress, baseUrl, apiKey, m)))
    bad.push(...batch.filter((_, j) => [400, 401, 403, 404].includes(pings[j]!.status ?? 0) && !pings[j]!.badParam))
  }
  return bad.length ? `Không dùng được model ${bad.join(', ')}.` : null
}

/** Một lời chat 1 token. `status` null khi không kết nối được; `badParam`: hãng từ chối vì `max_tokens`, không phải vì model. */
async function pingModel(egress: ModelEgressPolicy, baseUrl: string, apiKey: string, model: string): Promise<{ status: number | null; denied: boolean; badParam: boolean }> {
  let denied = false
  const res = await modelFetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1, stream: false, messages: [{ role: 'user', content: 'ping' }] }),
    signal: AbortSignal.timeout(20_000),
  }, egress).catch((e) => { denied = e instanceof ModelEgressDenied; return undefined })
  const badParam = res?.status === 400 && /max_(completion_)?tokens/.test(JSON.stringify(await readJsonLimited(res).catch(() => null)))
  if (!badParam) await res?.body?.cancel().catch(() => {})
  return { status: res?.status ?? null, denied, badParam }
}

async function listModels(egress: ModelEgressPolicy, baseUrl: string, apiKey: string) {
  const res = await modelFetch(`${baseUrl.replace(/\/$/, '')}/models`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) }, egress).catch((e) => {
    if (e instanceof ModelEgressDenied) throw new ORPCError('BAD_REQUEST', { message: MODEL_EGRESS_DENIED })
    return undefined
  })
  if (!res?.ok) throw new ORPCError('BAD_REQUEST', { message: res?.status === 401 || res?.status === 403 ? 'Khoá API không đúng hoặc đã bị thu hồi.' : 'Không lấy được danh sách model; kiểm tra URL và khoá.' })
  const j = await readJsonLimited<{ data?: Array<{ id: string; context_length?: number }> }>(res).catch(() => { throw new ORPCError('BAD_REQUEST', { message: 'Không lấy được danh sách model; kiểm tra URL và khoá.' }) })
  return { models: (j.data ?? []).map((m) => ({ id: m.id, contextLength: typeof m.context_length === 'number' ? m.context_length : null })).sort((a, b) => a.id.localeCompare(b.id)) }
}

/** Nhà cung cấp dùng khoá API mà người gọi được sửa; gói đăng nhập thì đăng nhập lại chứ không sửa ở đây. */
async function editableCredential(context: { deps: AppDeps; tenant: Tenant; user: { id: string }; role: 'owner' | 'admin' | 'member' }, id: string): Promise<CredentialRow> {
  const [c] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, id)))
  if (!c) throw new ORPCError('NOT_FOUND')
  if (!canManageCredential(c, actorOf(context))) throw new ORPCError('FORBIDDEN')
  if (c.authKind !== 'api_key') throw new ORPCError('BAD_REQUEST', { message: 'Gói đăng nhập không có khoá API để sửa.' })
  return c
}

/** Việc chung của công ty đang trỏ vào model sắp bỏ (Model phụ, model kiểm đề xuất). */
async function systemRoles(db: Pick<Db, 'select'>, c: CredentialRow, removed: string[]): Promise<string[]> {
  if (c.spaceId !== null || !removed.length) return []
  const [p] = await db.select({ helper: schema.orgPolicy.helperModel, verifier: schema.orgPolicy.proactiveVerifierModel }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, c.orgId))
  const gone = (ref: string | null | undefined) => !!ref && removed.some((m) => ref === `${c.id}/${m}`)
  return [...(gone(p?.helper) ? ['Model phụ'] : []), ...(gone(p?.verifier) ? ['model kiểm đề xuất'] : [])]
}

function removalWarning(affected: Array<{ runsOn: string | null }>, roles: string[]): string | null {
  const lost = affected.filter((x) => !x.runsOn).length
  const bots = !affected.length ? '' : lost ? `${affected.length} bot đang có model bị bỏ trong chuỗi, trong đó ${lost} bot sẽ không còn model nào và báo lỗi cho tới khi chọn model khác.`
    : `${affected.length} bot đang có model bị bỏ trong chuỗi và sẽ chạy bằng model còn lại.`
  const jobs = roles.length ? `Công ty đang dùng model bị bỏ làm ${roles.join(' và ')}; việc đó dừng cho tới khi chọn model khác.` : ''
  return [bots, jobs].filter(Boolean).join(' ') || null
}

/** principal: chỉ mã /v1 đặt (sau khi kiểm khoá); context của /rpc dựng từ { deps, headers } nên mạng không đặt được. */
export interface BaseContext { deps: AppDeps; headers: Headers; principal?: ApiPrincipal }

const pub = implement(contract).$context<BaseContext>()

export const authed = pub.use(async ({ context, next }) => {
  if (context.principal) {
    const p = context.principal
    const tenant: Tenant = { userId: p.userId, orgId: p.orgId }
    // sessionId rỗng: thủ tục cần phiên thật (đăng nhập lại, đổi mật khẩu…) tự hỏng; các thủ tục đó không có trong /v1.
    return next({ context: { user: { id: p.userId, name: p.name, email: p.email }, sessionId: '', orgId: p.orgId, role: p.role, tenant, apiKey: { id: p.apiKeyId, spaceId: p.spaceId, level: p.level } as { id: string; spaceId: string; level: ApiKeyLevel } | undefined } })
  }
  const session = await context.deps.auth.api.getSession({ headers: context.headers })
  if (!session) throw new ORPCError('UNAUTHORIZED')
  const [m] = await context.deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, session.user.id))
  if (!m) throw new ORPCError('FORBIDDEN', { message: 'Tài khoản chưa thuộc tổ chức nào' })
  const tenant: Tenant = { userId: session.user.id, orgId: m.organizationId }
  return next({ context: { user: session.user, sessionId: session.session.id, orgId: m.organizationId, role: m.role as 'owner' | 'admin' | 'member', tenant, apiKey: undefined as { id: string; spaceId: string; level: ApiKeyLevel } | undefined } })
})

/** Mọi RPC admin.* đi qua đây: owner/admin của công ty của người phiên, còn lại FORBIDDEN. */
const adminProc = authed.use(({ context, next }) => { needAdmin(context); return next() })

/** Khoảng xem dài nhất cho mỗi kiểu kỳ, tính theo ngày. Màn Usage xem 30 ngày, 12 tuần, 12 tháng. */
const USAGE_MAX_DAYS = { day: 62, week: 62 * 7, month: 800 }

async function viewerTimezone(context: { deps: AppDeps; user: { id: string } }) {
  const [prof] = await context.deps.systemDb.select({ tz: schema.userProfile.timezone }).from(schema.userProfile).where(eq(schema.userProfile.userId, context.user.id))
  return prof?.tz && validTimezone(prof.tz) ? prof.tz : DEFAULT_TIMEZONE
}

async function meOf(context: { deps: AppDeps; orgId: string; role: 'owner' | 'admin' | 'member'; user: { id: string } }) {
  const [u] = await context.deps.systemDb.select().from(schema.user).where(eq(schema.user.id, context.user.id))
  const [org] = await context.deps.systemDb.select().from(schema.organization).where(eq(schema.organization.id, context.orgId))
  return { user: { id: u.id, name: u.name, email: u.email }, org: { id: org.id, name: org.name }, role: context.role, timezone: await viewerTimezone(context), chatShare: (await orgPolicyOf(context.deps.systemDb, context.orgId)).chatShare, modules: await orgModules(context.deps.systemDb, context.orgId) }
}

/** Bot Aris của người dùng: bot đầu tiên trong space Cá nhân do chính họ sở hữu. */
async function arisOf(context: { deps: AppDeps; orgId: string; user: { id: string } }) {
  const sys = context.deps.systemDb
  const [sp] = await sys.select().from(schema.space).where(and(eq(schema.space.ownerId, context.user.id), eq(schema.space.isPersonal, true), eq(schema.space.orgId, context.orgId)))
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.spaceId, sp.id)).orderBy(schema.bot.createdAt).limit(1)
  return b
}


/**
 * Chuỗi giao việc đọc theo lượt đầu chuỗi và thread của nó; RLS lo phần quyền. `false`: người xem không thấy chính lượt đó
 * (thread API, phòng, việc ngầm, khách, mật của người khác, hay lượt không có) nên nơi gọi không trả nội dung của lượt đó.
 * Thấy lượt mà không đọc được thread: NOT_FOUND. Tin không gắn lượt thì chỉ còn luật space.
 */
async function needThreadOfRun(tx: Tx, runId: string | null | undefined): Promise<boolean> {
  if (!runId) return true
  const [r] = await tx.select({ threadId: schema.run.threadId }).from(schema.run).where(eq(schema.run.id, runId))
  if (!r) return false
  const [th] = await tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, r.threadId))
  if (!th) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy chuỗi giao việc' })
  return true
}

/** Lượt mà người xem đọc được trong số `runIds`: cùng luật với needThreadOfRun, đọc một lần cho cả chuỗi. */
async function visibleRuns(tx: Tx, runIds: string[]): Promise<Set<string>> {
  if (!runIds.length) return new Set()
  const rows = await tx.select({ id: schema.run.id }).from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).where(inArray(schema.run.id, runIds))
  return new Set(rows.map((r) => r.id))
}

/** Quyền với máy của bot: xem cho mọi thành viên space (RLS lọc bot), điều khiển cho chủ bot hoặc quản trị space. */
async function botAccess(context: UserCtx & { orgId: string }, botId: string) {
  const [b] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.bot).where(eq(schema.bot.id, botId)))
  if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const [m] = await context.deps.systemDb.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, b.spaceId), eq(schema.spaceMember.userId, context.user.id)))
  return { bot: b, canControl: b.ownerId === context.user.id || m?.role === 'owner' || m?.role === 'admin' }
}

/** Bot và tên space của nó, đã kiểm thấy bot (RLS). */
async function botTarget(context: UserCtx & { orgId: string }, botId: string | undefined) {
  if (!botId) throw new ORPCError('BAD_REQUEST', { message: 'Thiếu botId' })
  const a = await botAccess(context, botId)
  const [sp] = await context.deps.systemDb.select({ name: schema.space.name }).from(schema.space).where(eq(schema.space.id, a.bot.spaceId))
  return { ...a, spaceName: sp?.name ?? '' }
}

/** Tài liệu memory và quyền: ghi chú riêng của bot là của người đang xem (thấy bot là sửa được của mình), memory chung theo vai trò trong space. */
async function memTarget(context: UserCtx & { orgId: string }, input: { scope: 'bot' | 'shared'; botId?: string; spaceId?: string }): Promise<MemTarget> {
  if (input.scope === 'bot') {
    const a = await botTarget(context, input.botId)
    return { scope: 'bot', botId: a.bot.id, userId: context.user.id, spaceId: a.bot.spaceId, spaceName: a.spaceName, canEdit: true }
  }
  if (!input.spaceId || input.botId) throw new ORPCError('BAD_REQUEST', { message: 'Memory chung cần spaceId' })
  const { admin } = await spaceRole(context, input.spaceId)
  const [sp] = await context.deps.systemDb.select({ name: schema.space.name, orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, input.spaceId))
  if (!sp || sp.orgId !== context.orgId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
  return { scope: 'shared', spaceId: input.spaceId, spaceName: sp.name, canEdit: admin }
}

/** Việc đang làm của bot: chung cho bot (không theo người); xem cho mọi thành viên space, đóng hoặc xoá cần quyền control. */
async function workTarget(context: UserCtx & { orgId: string }, botId: string): Promise<MemTarget> {
  const a = await botTarget(context, botId)
  return { scope: 'bot', botId: a.bot.id, spaceId: a.bot.spaceId, spaceName: a.spaceName, canEdit: a.canControl }
}

/** Phút dùng máy: cộng các đoạn làm việc liên tục; nghỉ quá 20 phút là phiên mới. */
export function busyMinutes(times: Date[]): number {
  let ms = 0
  for (let i = 1; i < times.length; i++) {
    const gap = times[i].getTime() - times[i - 1].getTime()
    if (gap <= 20 * 60_000) ms += gap
  }
  return times.length ? Math.max(1, Math.round(ms / 60_000)) : 0
}

function needControl(a: { canControl: boolean }) {
  if (!a.canControl) throw new ORPCError('FORBIDDEN', { message: 'Cần quyền quản trị space hoặc là chủ bot để điều khiển máy' })
}

/** Máy và quyền quản lý: owner/admin space, hoặc chủ bot với máy Private của bot đó. Không thuộc space thì NOT_FOUND. */
async function machineAccess(context: UserCtx, computerId: string) {
  const sys = context.deps.systemDb
  const [c] = await sys.select().from(schema.computer).where(eq(schema.computer.id, computerId))
  const [m] = c ? await sys.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, c.spaceId), eq(schema.spaceMember.userId, context.user.id))) : []
  if (!c || !m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy máy' })
  const [b] = c.botId ? await sys.select().from(schema.bot).where(eq(schema.bot.id, c.botId)) : []
  const [sp] = await sys.select().from(schema.space).where(eq(schema.space.id, c.spaceId))
  const admin = m.role === 'owner' || m.role === 'admin'
  return { computer: c, bot: b, space: sp, canManage: admin || (c.kind === 'private' && b?.ownerId === context.user.id) }
}

function needManage(a: { canManage: boolean }) {
  if (!a.canManage) throw new ORPCError('FORBIDDEN', { message: 'Cần quyền quản trị space, hoặc là chủ bot với máy riêng của bot' })
}

/** Máy ngoài chưa gỡ và quyền quản lý: máy device thuộc chủ máy, máy remote thuộc owner/admin space. */
async function deviceAccess(context: UserCtx, computerId: string) {
  const sys = context.deps.systemDb
  const [c] = await sys.select().from(schema.computer).where(eq(schema.computer.id, computerId))
  const [d] = c ? await sys.select().from(schema.computerDevice).where(eq(schema.computerDevice.computerId, computerId)) : []
  const [m] = c ? await sys.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, c.spaceId), eq(schema.spaceMember.userId, context.user.id))) : []
  if (!c || !d || d.revokedAt || c.provider !== 'external' || !m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy máy' })
  const admin = m.role === 'owner' || m.role === 'admin'
  return { computer: c, device: d, admin, canManage: c.target === 'device' ? d.ownerUserId === context.user.id : admin }
}

function needDevice(a: { canManage: boolean; computer: { target: string } }) {
  if (!a.canManage) throw new ORPCError('FORBIDDEN', { message: a.computer.target === 'device' ? 'Chỉ chủ máy làm được việc này' : 'Cần quyền owner hoặc admin space' })
}

async function spaceRole(context: UserCtx, spaceId: string) {
  const [m] = await context.deps.systemDb.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, context.user.id)))
  if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
  return { member: m, admin: m.role === 'owner' || m.role === 'admin' }
}

/** Chủ hoặc quản trị space. Không thuộc space (kể cả space của tổ chức khác): NOT_FOUND; thành viên thường: FORBIDDEN. */
async function spaceAdminOf(context: UserCtx & { orgId: string }, spaceId: string): Promise<typeof schema.space.$inferSelect> {
  const { admin } = await spaceRole(context, spaceId)
  // Ghi bằng systemDb nên phải tự kiểm: quản trị space ở tổ chức khác không được đụng space đó khi đang đăng nhập tổ chức này.
  const [sp] = await context.deps.systemDb.select().from(schema.space).where(eq(schema.space.id, spaceId))
  if (!sp || sp.orgId !== context.orgId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
  if (!admin) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ hoặc quản trị space' })
  return sp
}

const PERSONAL = 'Space Cá nhân chỉ có bạn, không thêm người được.'

/** Người trong space mà quản trị muốn đổi vai trò hoặc gỡ; space Cá nhân không có ai khác. */
async function spaceTarget(context: UserCtx & { orgId: string }, spaceId: string, userId: string) {
  const sp = await spaceAdminOf(context, spaceId)
  if (sp.isPersonal) throw new ORPCError('PRECONDITION_FAILED', { message: PERSONAL })
  const [target] = await context.deps.systemDb.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, userId)))
  if (!target) throw new ORPCError('NOT_FOUND', { message: 'Người này không ở trong space' })
  return { sp, target }
}

/** Kiểm mọi userId là thành viên tổ chức của người gọi; không thì BAD_REQUEST. */
async function orgUsers(context: UserCtx & { orgId: string }, userIds: string[]): Promise<string[]> {
  const want = [...new Set(userIds)]
  if (!want.length) return []
  const rows = await context.deps.systemDb.select({ userId: schema.member.userId }).from(schema.member)
    .where(and(eq(schema.member.organizationId, context.orgId), inArray(schema.member.userId, want)))
  if (rows.length !== want.length) throw new ORPCError('BAD_REQUEST', { message: 'Chỉ thêm được người đã ở trong công ty.' })
  return want
}

async function policyOf(context: UserCtx, spaceId: string) {
  const [p] = await context.deps.systemDb.select().from(schema.spaceComputerPolicy).where(eq(schema.spaceComputerPolicy.spaceId, spaceId))
  return { allowDevice: !!p?.allowDevice, allowRemote: !!p?.allowRemote }
}

/** Đóng kết nối đang mở của máy; máy offline thì bỏ qua. */
async function kick(context: UserCtx, computerId: string, code: 4403 | 4423 | 4424) {
  try { await context.deps.runtime.computer('kick', { computerId, code }) } catch (e) { console.error(`kick ${computerId}:`, (e as Error).message) }
}

/** Đổi lỗi route nội bộ của runtime thành lỗi RPC có lời nhắn tiếng Việt. */
/** Tên bot không trùng bot đang hoạt động cùng space: message_bot tìm bot theo tên. Khoá giữ tới hết transaction. */
async function uniqueBotName(tx: Tx, p: { spaceId: string; name: string; exceptId?: string }) {
  if (isReservedBotName(p.name)) throw new ORPCError('BAD_REQUEST', { message: 'Không đặt được tên "everyone" vì trong nhóm từ này gọi tất cả các bot.' })
  await lockBotNames(tx, p.spaceId)
  if (await botNameTaken(tx, p)) throw new ORPCError('CONFLICT', { message: `Tên "${p.name.trim()}" trùng một bot trong space, hãy chọn tên khác.` })
}

function rpcError(e: unknown): never {
  if (e instanceof RuntimeError) {
    const code = e.status === 409 ? 'CONFLICT' : e.status === 403 ? 'FORBIDDEN' : e.status === 404 ? 'NOT_FOUND' : e.status === 400 ? 'BAD_REQUEST' : e.status === 503 ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_SERVER_ERROR'
    throw new ORPCError(code, { message: e.message })
  }
  throw e
}

/** Phiên dạy và quyền control trên bot của phiên (như takeover). */
async function teachAccess(context: UserCtx & { orgId: string }, sessionId: string) {
  const [row] = await context.deps.systemDb.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  if (!row || row.orgId !== context.orgId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy phiên dạy' })
  needControl(await botAccess(context, row.botId))
  return row
}

/** Skill cá nhân chưa lưu trữ, chỉ chủ skill được đụng tới. Skill công ty không đi đường này (quản trị sửa qua /admin). */
async function ownSkill(context: UserCtx & { orgId: string }, id: string) {
  const [s] = await context.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.id, id))
  if (!s || s.orgId !== context.orgId || s.archivedAt || s.ownerKind !== 'user') throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy skill' })
  if (s.ownerUserId !== context.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ skill được sửa skill này' })
  return s
}

/**
 * Gán skill cá nhân cho bot (đường cũ Cài đặt → Skills): chỉ chủ bot, như ngăn bot (botCaps). Bot chỉ dùng skill cá nhân của chủ bot,
 * nên gán của người khác là hàng skill_bot chết, lại bị tính vào điều kiện bật công tắc.
 */
async function needBotOwner(context: UserCtx & { orgId: string }, botId: string) {
  const { bot } = await botAccess(context, botId)
  if (bot.ownerId !== context.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot gán được skill cá nhân của mình cho bot.' })
}

async function onSkills<T>(context: { deps: AppDeps }, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  try { return await context.deps.runtime.skills<T>(method, path, body) } catch (e) { return rpcError(e) }
}

/** Gọi route máy của runtime; lỗi của máy đổi thành lỗi RPC có lời nhắn tiếng Việt. */
async function onComputer<T>(context: { deps: AppDeps }, op: string, body: unknown): Promise<T> {
  try {
    return await context.deps.runtime.computer<T>(op, body)
  } catch (e) {
    return rpcError(e)
  }
}

type StreamCtx = BaseContext & { orgId: string; tenant: Tenant }

/** Luồng sự kiện của một thread, thoát khi mất quyền. */
async function* threadEvents(context: StreamCtx, threadId: string, afterSeq: number, signal?: AbortSignal) {
  const master = context.deps.env.masterKey
  let after = afterSeq
  let checkedAt = Date.now()
  while (!signal?.aborted) {
    // Thành viên kiểm ở mọi vòng (bị gỡ khỏi công ty là ngừng nhận ngay); phiên đăng nhập kiểm theo chu kỳ.
    const [m] = await context.deps.systemDb.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.userId, context.tenant.userId), eq(schema.member.organizationId, context.orgId)))
    if (!m) throw new ORPCError('UNAUTHORIZED')
    if (Date.now() - checkedAt >= context.deps.env.reauthMs) {
      if (!(await context.deps.auth.api.getSession({ headers: context.headers }))) throw new ORPCError('UNAUTHORIZED')
      checkedAt = Date.now()
    }
    const wake = context.deps.events.waitFor(threadId, Math.min(15_000, context.deps.env.reauthMs), signal)
    const items = await withTenant(context.deps.appDb, context.tenant, (tx) => listEvents(tx, master, { threadId, afterSeq: after, limit: 200 }))
    for (const it of items) { after = it.seq; yield { seq: it.seq, event: it.event } }
    if (items.length === 200) continue
    await wake
  }
}

/** Nhóm chưa lưu trữ mà người dùng thấy được (RLS lọc theo space). `lock`: giữ hàng nhóm tới hết transaction để hai lần gửi cùng lúc không mở hai lượt cho một bot. */
async function loadGroup(tx: Tx, id: string, o: { lock?: boolean } = {}) {
  const q = tx.select().from(schema.botGroup).where(and(eq(schema.botGroup.id, id), isNull(schema.botGroup.archivedAt)))
  const [g] = o.lock ? await q.for('update') : await q
  if (!g) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy nhóm' })
  return g
}

/** Thành viên kèm trạng thái nhận việc: bot đã lưu trữ, bot CLI hay hết model dùng được thì không nhận việc. */
async function groupMemberRows(context: { deps: AppDeps }, tx: Tx, groupId: string) {
  const members = await groupMembers(tx, groupId)
  // Tuần tự: các câu trên cùng một transaction đi qua một kết nối, chạy song song thì pg cảnh báo.
  const rows = []
  for (const m of members) {
    const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, m.botId))
    const usable = !!b && !b.archivedAt && b.engine !== 'agent' && (await usableChain(context.deps.systemDb, b)).length > 0
    rows.push({ botId: m.botId, name: m.name, mascot: b?.mascot ?? 'aris', usable, autoReply: m.autoReply })
  }
  return rows
}

/** Người trong space, để nhận ra @ người. Tên đọc bằng systemDb như history.people; không trả email. */
async function spacePeople(context: { deps: AppDeps }, spaceId: string) {
  return context.deps.systemDb.select({ userId: schema.spaceMember.userId, name: schema.user.name })
    .from(schema.spaceMember).innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId)).where(eq(schema.spaceMember.spaceId, spaceId)).orderBy(schema.user.name, schema.user.id)
}

/** Đổi quyết định của luật rẻ thành việc cần làm. Tin cần model mà chưa hỏi được: bot chính trả lời; gọi từ hai bot thì mọi bot được gọi. Đều được pass. */
function wakePlanOf(d: GroupDecision, members: GroupWakeMember[], mainBotId: string | null): { botIds: string[]; direct: boolean; mayPass: boolean; note: string | null; stage: 'rule' | 'fallback' } {
  if (d.kind === 'wake') return { botIds: d.botIds, direct: d.direct, mayPass: d.mayPass, note: d.note, stage: 'rule' }
  if (d.kind === 'silent') return { botIds: [], direct: false, mayPass: false, note: d.note, stage: 'rule' }
  if (d.reason === 'multi_direct') return { botIds: d.candidateIds, direct: true, mayPass: true, note: d.note, stage: 'fallback' }
  const f = fallbackBot(members, mainBotId)
  return { botIds: f ? [f.botId] : [], direct: false, mayPass: true, note: f?.note ?? null, stage: 'fallback' }
}

/** Quản trị space (owner hoặc admin) như sectionAdmin, nhưng trả boolean thay vì ném lỗi. */
async function isSpaceAdmin(context: UserCtx, spaceId: string): Promise<boolean> {
  const [m] = await context.deps.systemDb.select({ role: schema.spaceMember.role }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, context.user.id)))
  return m?.role === 'owner' || m?.role === 'admin'
}


/** Xem được thread của người khác với bot (chỉ đọc): chủ bot hoặc quản trị space. Khớp policy thread_read (0052). */
async function canViewOthers(context: UserCtx, b: { ownerId: string; spaceId: string }): Promise<boolean> {
  return b.ownerId === context.user.id || isSpaceAdmin(context, b.spaceId)
}

/** Thread owner_hidden của người khác: chủ bot không xem được (khớp policy thread_read trong 0056). */
const hiddenFromOwner = (th: { ownerHidden: boolean; userId: string | null }, b: { ownerId: string }, viewer: string) =>
  th.ownerHidden && b.ownerId === viewer && th.userId !== viewer

/** Thread để đọc: của mình, hoặc của người khác khi là chủ bot hay quản trị space (chỉ đọc, không tạo thread hộ). */
async function viewThread(context: UserCtx & { orgId: string }, tx: Tx, botId: string, userId?: string) {
  const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b) throw new ORPCError('NOT_FOUND')
  const who = userId ?? context.user.id
  const readOnly = who !== context.user.id
  if (readOnly && !(await canViewOthers(context, b))) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot hoặc quản trị space xem được thread của người khác' })
  const th = readOnly ? await botThreadOf(tx, { botId, userId: who }) : await ownThread(tx, context, botId)
  if (!th) throw new ORPCError('NOT_FOUND')
  // Thread của chủ cũ sau khi chuyển chủ: chủ bot hiện tại không xem (RLS thread_read cũng chặn).
  if (readOnly && hiddenFromOwner(th, b, context.user.id)) throw new ORPCError('NOT_FOUND')
  const [u] = await context.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, who))
  return { thread: th, readOnly, person: { id: who, name: u?.name ?? 'Người đã rời' } }
}

/** NC11: thread 'api' của chính người xem với bot; RLS đã giới hạn chủ thread, kiểm thêm loại và bot. */
async function ownApiThread(tx: Tx, context: UserCtx, botId: string, threadId: string) {
  const [th] = await tx.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  if (!th || th.kind !== 'api' || th.botId !== botId || th.userId !== context.user.id) throw new ORPCError('NOT_FOUND')
  return th
}

/** NC16: thread 'test' của nháp; người tạo nháp hoặc người điều khiển bot (RLS đã giới hạn người đọc). */
async function testThreadOf(tx: Tx, botId: string, threadId: string) {
  const [th] = await tx.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  if (!th || th.kind !== 'test' || th.botId !== botId) throw new ORPCError('NOT_FOUND')
  return th
}

type GroupRow = typeof schema.botGroup.$inferSelect

/**
 * Nhóm như người gọi thấy: thành viên, số chưa đọc của riêng họ, tin cuối, bot đang có lượt, quyền lưu trữ.
 * Đọc mọi nhóm của danh sách trong vài câu truy vấn, không theo từng nhóm (sidebar có thể có nhiều nhóm). `admin` truyền sẵn khi liệt kê nhiều nhóm cùng space.
 * Các câu chạy tuần tự: cùng một transaction đi qua một kết nối, chạy song song thì pg cảnh báo.
 */
async function groupSummaries(context: UserCtx, tx: Tx, groups: GroupRow[], o: { admin?: boolean } = {}) {
  if (!groups.length) return []
  const master = context.deps.env.masterKey
  const ids = groups.map((g) => g.id), threads = groups.map((g) => g.threadId)
  // Thành viên chưa rời, theo thứ tự trong nhóm, kèm hàng bot để biết nhận việc được không (như groupMembers).
  const mem = await tx.select({ groupId: schema.groupMember.groupId, botId: schema.groupMember.botId, autoReply: schema.groupMember.autoReply, b: schema.bot })
    .from(schema.groupMember).innerJoin(schema.bot, eq(schema.bot.id, schema.groupMember.botId))
    .where(and(inArray(schema.groupMember.groupId, ids), isNull(schema.groupMember.removedAt))).orderBy(schema.groupMember.groupId, schema.groupMember.position)
  // Bot đã lưu trữ, bot CLI hay hết model dùng được thì không nhận việc.
  const live = [...new Map(mem.filter((m) => !m.b.archivedAt && m.b.engine !== 'agent').map((m) => [m.botId, m.b])).values()]
  const chains = await usableChains(context.deps.systemDb, live)
  const lasts = await lastMessages(tx, master, threads)
  const runIds = [...new Set([...lasts.values()].filter((m) => m.role === 'bot' && m.runId).map((m) => m.runId!))]
  const runBot = new Map(runIds.length ? (await tx.select({ id: schema.run.id, botId: schema.run.botId }).from(schema.run).where(inArray(schema.run.id, runIds))).map((r) => [r.id, r.botId]) : [])
  // Tên người gửi tin cuối, lấy như history.people.
  const authorIds = [...new Set([...lasts.values()].filter((m) => m.role === 'user' && m.authorId).map((m) => m.authorId!))]
  const names = new Map(authorIds.length ? (await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, authorIds))).map((u) => [u.id, u.name]) : [])
  const reads = new Map((await tx.select({ groupId: schema.groupUserState.groupId, seq: schema.groupUserState.lastReadSeq }).from(schema.groupUserState)
    .where(and(eq(schema.groupUserState.userId, context.user.id), inArray(schema.groupUserState.groupId, ids)))).map((r) => [r.groupId, r.seq]))
  // Nhiều người chung thread: tin của người khác cũng là chưa đọc.
  const unread = await countUnreadMany(tx, master, groups.map((g) => ({ threadId: g.threadId, afterSeq: reads.get(g.id) ?? 0 })), { readerId: context.user.id })
  const runs = await tx.select({ threadId: schema.run.threadId, botId: schema.run.botId }).from(schema.run)
    .where(and(inArray(schema.run.threadId, threads), inArray(schema.run.status, ['queued', 'running']))).orderBy(schema.run.createdAt)
  const admins = new Map<string, boolean>()
  // Một lần cho mỗi space: danh sách nhóm thường cùng một space.
  const spaces = new Map<string, { people: Array<{ userId: string; name: string }>; helperReady: boolean }>()
  for (const g of groups) if (!spaces.has(g.spaceId)) spaces.set(g.spaceId, { people: await spacePeople(context, g.spaceId), helperReady: await helperUsable(context.deps.systemDb, g.orgId, g.spaceId) })
  const out = []
  for (const g of groups) {
    const members = mem.filter((m) => m.groupId === g.id).map((m) => ({ botId: m.botId, name: m.b.name, mascot: m.b.mascot, usable: (chains.get(m.botId)?.length ?? 0) > 0, autoReply: m.autoReply }))
    const last = lasts.get(g.threadId)
    const authorId = last?.role === 'user' ? last.authorId ?? null : null
    const authorName = authorId ? names.get(authorId) ?? null : null
    const lastBot = last?.role === 'bot' && last.runId ? runBot.get(last.runId) ?? null : null
    const running = [...new Set(runs.filter((r) => r.threadId === g.threadId).map((r) => r.botId))]
    let canManage = g.createdBy === context.user.id
    if (!canManage) {
      if (o.admin !== undefined) canManage = o.admin
      else {
        if (!admins.has(g.spaceId)) admins.set(g.spaceId, await isSpaceAdmin(context, g.spaceId))
        canManage = admins.get(g.spaceId)!
      }
    }
    out.push({
      id: g.id, threadId: g.threadId, spaceId: g.spaceId, name: g.name, mainBotId: g.mainBotId, members, unread: unread.get(g.threadId) ?? 0, running, canManage,
      last: last ? { text: previewOf(last.blocks), role: last.role, at: last.createdAt, botId: lastBot, authorId, authorName } : null,
      ...spaces.get(g.spaceId)!,
    })
  }
  return out
}

/** Một nhóm, cùng đường đọc với danh sách. */
async function groupSummary(context: UserCtx, tx: Tx, g: GroupRow) {
  return (await groupSummaries(context, tx, [g]))[0]!
}

/** Huỷ lượt chưa chạy (waiting, queued) trong thread nhóm, kèm sự kiện cho màn hình. Runtime chỉ dừng phiên đang chạy nên phần này làm ở API. `botIds` rỗng là không huỷ gì. */
async function cancelPending(tx: Tx, master: Buffer, threadId: string, botIds?: string[]) {
  if (botIds && !botIds.length) return []
  const run = schema.run
  const cancelled = await tx.update(run).set({ status: 'cancelled', endedAt: new Date() })
    .where(and(eq(run.threadId, threadId), botIds ? inArray(run.botId, botIds) : undefined, inArray(run.status, ['waiting', 'queued']))).returning({ id: run.id })
  for (const c of cancelled) await appendEvent(tx, master, { threadId, runId: c.id, event: { type: 'run.cancelled', runId: c.id } })
  return cancelled
}

/** Lời đánh thức không tới được runtime: lượt mới còn waiting thành lỗi để tin sau mở được lượt mới. Lượt runtime đã nhận (timeout giả) đã sang queued nên không bị đụng, và runtime không gửi lượt đã lỗi. */
const WAKE_FAILED = 'Không đánh thức được bot, hãy gửi lại'
async function failUnwoken(context: { deps: AppDeps; tenant: Tenant }, threadId: string, runIds: string[]) {
  if (!runIds.length) return
  const master = context.deps.env.masterKey
  await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const run = schema.run
    const failed = await tx.update(run).set({ status: 'failed', error: { message: WAKE_FAILED }, endedAt: new Date() })
      .where(and(inArray(run.id, runIds), eq(run.status, 'waiting'))).returning({ id: run.id })
    for (const f of failed) await appendEvent(tx, master, { threadId, runId: f.id, event: { type: 'run.failed', runId: f.id, error: WAKE_FAILED } })
  })
}

const groupError = (e: unknown): never => {
  if (e instanceof GroupError) throw new ORPCError('BAD_REQUEST', { message: e.message })
  throw e
}

/** Đưa bot vào nhóm hay đổi Tự trả lời là giao việc cho bot: chỉ chủ bot hoặc quản trị space. */
async function needBotsControl(context: UserCtx & { orgId: string }, botIds: string[], action = 'đưa bot vào nhóm') {
  for (const id of new Set(botIds)) {
    if (!(await botAccess(context, id)).canControl) throw new ORPCError('FORBIDDEN', { message: `Cần là chủ bot hoặc quản trị space để ${action}` })
  }
}

export function createRouter() {
  return pub.router({
    me: {
      get: authed.me.get.handler(({ context }) => meOf(context)),
      update: authed.me.update.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        if (input.name !== undefined) await sys.update(schema.user).set({ name: input.name, updatedAt: new Date() }).where(eq(schema.user.id, context.user.id))
        if (input.timezone !== undefined) {
          if (!validTimezone(input.timezone)) throw new ORPCError('BAD_REQUEST', { message: 'Múi giờ không hợp lệ' })
          await sys.insert(schema.userProfile).values({ userId: context.user.id, orgId: context.orgId, timezone: input.timezone })
            .onConflictDoUpdate({ target: schema.userProfile.userId, set: { timezone: input.timezone } })
        }
        return meOf(context)
      }),
    },
    onboarding: {
      get: authed.onboarding.get.handler(async ({ context }) => {
        const sys = context.deps.systemDb
        const [p] = await sys.select().from(schema.userProfile).where(eq(schema.userProfile.userId, context.user.id))
        const creds = await sys.select().from(schema.modelCredential).where(eq(schema.modelCredential.orgId, context.orgId))
        const aris = await arisOf(context)
        return { surveyDone: !!p?.survey, hasModel: creds.length > 0, done: !!p?.onboardedAt, arisBotId: aris.id }
      }),
      survey: authed.onboarding.survey.handler(async ({ context, input }) => {
        await context.deps.systemDb.insert(schema.userProfile).values({ userId: context.user.id, orgId: context.orgId, survey: input })
          .onConflictDoUpdate({ target: schema.userProfile.userId, set: { survey: input } })
        return { ok: true as const }
      }),
      finish: authed.onboarding.finish.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        const aris = await arisOf(context)
        if ('agent' in input) {
          // Máy của người khác không lộ ra là có hay không: NOT_FOUND như credential lạ.
          if (!(await ownMachine(context, input.computerId))) throw new ORPCError('NOT_FOUND')
          await setAgentModel(context, { id: aris.id, agent: input.agent, computerId: input.computerId, model: input.model })
        } else {
          const [cred] = await sys.select().from(schema.modelCredential)
            .where(and(eq(schema.modelCredential.id, input.credentialId), eq(schema.modelCredential.orgId, context.orgId)))
          if (!cred?.models.includes(input.model)) throw new ORPCError('NOT_FOUND')
          if (await modelBlocked(context, cred.id, aris.spaceId)) throw new ORPCError('NOT_FOUND')
        }
        const [u] = await sys.select().from(schema.user).where(eq(schema.user.id, context.user.id))
        await sys.transaction(async (tx) => {
          if (!('agent' in input) && !aris.modelProvider) await tx.update(schema.bot).set({ modelProvider: input.credentialId, modelId: input.model }).where(eq(schema.bot.id, aris.id))
          await tx.insert(schema.userProfile).values({ userId: context.user.id, orgId: context.orgId }).onConflictDoNothing()
          const [p] = await tx.select().from(schema.userProfile).where(eq(schema.userProfile.userId, context.user.id))
          if (!p.introPostedAt) {
            // Aris của chính người này: thread chủ bot là thread của người đó.
            const th = await ownerThreadOf(tx, aris.id)
            const card = { kind: 'choice', question: `Chào ${u.name}, em là Aris. Anh/chị muốn em lo việc gì trước?`, options: ['Hộp thư và email', 'Nghiên cứu và viết', 'Việc hằng ngày', 'Mỗi thứ một chút'] }
            const m = await appendMessage(tx, context.deps.env.masterKey, { threadId: th.id, role: 'bot', blocks: [{ type: 'card', card }] })
            await appendEvent(tx, context.deps.env.masterKey, { threadId: th.id, event: { type: 'thread.message.created', message: m } })
          }
          await tx.update(schema.userProfile).set({ onboardedAt: p.onboardedAt ?? new Date(), introPostedAt: p.introPostedAt ?? new Date() }).where(eq(schema.userProfile.userId, context.user.id))
        })
        await versioned(context, aris.id)
        await context.deps.runtime.botUpdated(aris.id)
        return { botId: aris.id }
      }),
    },

    spaces: {
      list: authed.spaces.list.handler(({ context }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const spaces = await tx.select({ id: schema.space.id, name: schema.space.name, isPersonal: schema.space.isPersonal }).from(schema.space).orderBy(schema.space.createdAt)
          const mine = await tx.select({ spaceId: schema.spaceMember.spaceId, role: schema.spaceMember.role }).from(schema.spaceMember).where(eq(schema.spaceMember.userId, context.user.id))
          const people = await tx.select({ spaceId: schema.spaceMember.spaceId, n: count() }).from(schema.spaceMember).groupBy(schema.spaceMember.spaceId)
          const bots = await tx.select({ spaceId: schema.bot.spaceId, n: count() }).from(schema.bot).where(isNull(schema.bot.archivedAt)).groupBy(schema.bot.spaceId)
          const groups = await tx.select({ spaceId: schema.botGroup.spaceId, n: count() }).from(schema.botGroup).where(isNull(schema.botGroup.archivedAt)).groupBy(schema.botGroup.spaceId)
          const role = new Map(mine.map((m) => [m.spaceId, m.role]))
          const tally = (rows: Array<{ spaceId: string; n: number }>) => new Map(rows.map((r) => [r.spaceId, r.n]))
          const [p, b, g] = [tally(people), tally(bots), tally(groups)]
          return spaces.map((sp) => ({ ...sp, role: SpaceRole.parse(role.get(sp.id) ?? 'member'), people: p.get(sp.id) ?? 0, bots: b.get(sp.id) ?? 0, groups: g.get(sp.id) ?? 0 }))
        })),
      create: authed.spaces.create.handler(async ({ context, input }) => {
        const others = (await orgUsers(context, input.userIds)).filter((id) => id !== context.user.id)
        const spaceId = crypto.randomUUID()
        await context.deps.systemDb.transaction(async (tx) => {
          await stillMember(tx, context.orgId, context.user.id)
          await tx.insert(schema.space).values({ id: spaceId, orgId: context.orgId, name: input.name, ownerId: context.user.id })
          await tx.insert(schema.spaceMember).values({ spaceId, userId: context.user.id, orgId: context.orgId, role: 'owner' })
          if (others.length) await tx.insert(schema.spaceMember).values(others.map((userId) => ({ spaceId, userId, orgId: context.orgId, role: 'member' }))).onConflictDoNothing()
          await tx.insert(schema.spaceKey).values({ spaceId, orgId: context.orgId, wrappedKey: newWrappedSpaceKey(context.deps.env.masterKey, spaceId) })
        })
        return { id: spaceId, name: input.name, isPersonal: false }
      }),
      rename: authed.spaces.rename.handler(async ({ context, input }) => {
        const sp = await spaceAdminOf(context, input.spaceId)
        if (sp.isPersonal) throw new ORPCError('PRECONDITION_FAILED', { message: 'Không đổi tên space Cá nhân ở đây.' })
        await context.deps.systemDb.update(schema.space).set({ name: input.name }).where(eq(schema.space.id, sp.id))
        return { id: sp.id, name: input.name, isPersonal: false }
      }),
      members: authed.spaces.members.handler(async ({ context, input }) => {
        await spaceAdminOf(context, input.spaceId)
        const sys = context.deps.systemDb
        const rows = await sys.select({ userId: schema.spaceMember.userId, role: schema.spaceMember.role, name: schema.user.name, email: schema.user.email })
          .from(schema.spaceMember).innerJoin(schema.user, eq(schema.user.id, schema.spaceMember.userId)).where(eq(schema.spaceMember.spaceId, input.spaceId))
        const owned = await sys.select({ ownerId: schema.bot.ownerId, name: schema.bot.name }).from(schema.bot)
          .where(and(eq(schema.bot.spaceId, input.spaceId), isNull(schema.bot.deletedAt))).orderBy(schema.bot.createdAt)
        return rows
          .map((r) => ({ ...r, role: SpaceRole.parse(r.role), bots: owned.filter((b) => b.ownerId === r.userId).map((b) => b.name) }))
          .sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner') || a.name.localeCompare(b.name, 'vi'))
      }),
      addMembers: authed.spaces.addMembers.handler(async ({ context, input }) => {
        const sp = await spaceAdminOf(context, input.spaceId)
        if (sp.isPersonal) throw new ORPCError('PRECONDITION_FAILED', { message: PERSONAL })
        const ids = await orgUsers(context, input.userIds)
        await context.deps.systemDb.insert(schema.spaceMember).values(ids.map((userId) => ({ spaceId: sp.id, userId, orgId: sp.orgId, role: input.role }))).onConflictDoNothing()
        // Skill của người mới (all_spaces, skill họ đã gán cho bot ở đây) có hiệu lực ở space này: runner làm mới danh mục.
        await context.deps.runtime.skillsChanged(sp.id).catch((e: unknown) => console.error(`thêm người, làm mới skill ${sp.id}:`, (e as Error).message))
        return { ok: true as const }
      }),
      setRole: authed.spaces.setRole.handler(async ({ context, input }) => {
        const { sp, target } = await spaceTarget(context, input.spaceId, input.userId)
        if (target.role === 'owner') throw new ORPCError('PRECONDITION_FAILED', { message: 'Không đổi được vai trò của chủ space.' })
        if (target.userId === context.user.id) throw new ORPCError('PRECONDITION_FAILED', { message: 'Không tự đổi vai trò của mình được.' })
        await context.deps.systemDb.update(schema.spaceMember).set({ role: input.role })
          .where(and(eq(schema.spaceMember.spaceId, sp.id), eq(schema.spaceMember.userId, target.userId)))
        return { ok: true as const }
      }),
      removeMember: authed.spaces.removeMember.handler(async ({ context, input }) => {
        const { sp, target } = await spaceTarget(context, input.spaceId, input.userId)
        if (target.role === 'owner') throw new ORPCError('PRECONDITION_FAILED', { message: 'Không gỡ được chủ space.' })
        if (target.userId === context.user.id) throw new ORPCError('PRECONDITION_FAILED', { message: 'Không tự gỡ mình khỏi space được.' })
        const sys = context.deps.systemDb
        const owned = await sys.select({ name: schema.bot.name }).from(schema.bot)
          .where(and(eq(schema.bot.spaceId, sp.id), eq(schema.bot.ownerId, target.userId), isNull(schema.bot.deletedAt))).orderBy(schema.bot.createdAt)
        if (owned.length) {
          const [u] = await sys.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, target.userId))
          throw new ORPCError('PRECONDITION_FAILED', { message: ownerBlockText(u?.name ?? '', owned.map((b) => b.name), sp.name) })
        }
        // Xoá dòng space_member và tắt lịch của họ cùng lúc; thread, ghi chú, bot_user_state giữ nguyên, RLS chặn đọc tới khi thêm lại. Thêm lại không tự bật lịch.
        // NC19: workflow họ chạy thay tắt, tên họ rời thẻ duyệt, người tạo workflow được báo (cùng giao dịch).
        const left = await retryDeadlock(() => sys.transaction(async (tx) => {
          await WF.personLock(tx, target.userId)
          return leaveSpaceIn(tx, context.deps.env.masterKey, { orgId: sp.orgId, spaceId: sp.id, userId: target.userId })
        }))
        await afterLeaveSpace(context.deps, { spaceId: sp.id, userId: target.userId }, left)
        return { ok: true as const }
      }),
    },
    workflows: {
      list: authed.workflows.list.handler(({ context, input }) => WF.listW(context, input)),
      get: authed.workflows.get.handler(({ context, input }) => WF.getW(context, input)),
      create: authed.workflows.create.handler(({ context, input }) => WF.createW(context, input)),
      rename: authed.workflows.rename.handler(({ context, input }) => WF.renameW(context, input)),
      saveDraft: authed.workflows.saveDraft.handler(({ context, input }) => WF.saveDraftW(context, input)),
      savePins: authed.workflows.savePins.handler(({ context, input }) => WF.savePinsW(context, input)),
      publish: authed.workflows.publish.handler(({ context, input }) => WF.publishW(context, input)),
      enable: authed.workflows.enable.handler(({ context, input }) => WF.enableW(context, input)),
      disable: authed.workflows.disable.handler(({ context, input }) => WF.disableW(context, input)),
      archive: authed.workflows.archive.handler(({ context, input }) => WF.archiveW(context, input)),
      delete: authed.workflows.delete.handler(({ context, input }) => WF.deleteW(context, input)),
      setAlert: authed.workflows.setAlert.handler(({ context, input }) => WF.setAlertW(context, input)),
      setCallers: authed.workflows.setCallers.handler(({ context, input }) => { fromAris(context.headers); return WF.setCallersW(context, input) }),
      setAppOutput: authed.workflows.setAppOutput.handler(({ context, input }) => { fromAris(context.headers); return WF.setAppOutputW(context, input) }),
      rotateKey: authed.workflows.rotateKey.handler(({ context, input }) => WF.rotateKeyW(context, input)),
      rotateForm: authed.workflows.rotateForm.handler(({ context, input }) => WF.rotateFormW(context, input)),
      connectorOptions: authed.workflows.connectorOptions.handler(({ context, input }) => WF.connectorOptionsW(context, input)),
      connectorOps: authed.workflows.connectorOps.handler(({ context, input }) => WF.connectorOpsW(context, input)),
      writesOf: authed.workflows.writesOf.handler(({ context, input }) => WF.writesOfW(context, input)),
      childUpdates: authed.workflows.childUpdates.handler(({ context, input }) => WF.childUpdatesW(context, input)),
      channelTargets: authed.workflows.channelTargets.handler(({ context, input }) => WF.channelTargetsW(context, input)),
      export: authed.workflows.export.handler(({ context, input }) => WFF.exportW(context, input)),
      importFile: authed.workflows.importFile.handler(({ context, input }) => WFF.importFileW(context, input)),
      templates: authed.workflows.templates.handler(() => WFF.templatesW()),
      backups: {
        list: authed.workflows.backups.list.handler(({ context, input }) => WFF.backupsListW(context, input)),
        restore: authed.workflows.backups.restore.handler(({ context, input }) => WFF.backupsRestoreW(context, input)),
      },
      versions: {
        list: authed.workflows.versions.list.handler(({ context, input }) => WF.versionsListW(context, input)),
        get: authed.workflows.versions.get.handler(({ context, input }) => WF.versionsGetW(context, input)),
        restoreToDraft: authed.workflows.versions.restoreToDraft.handler(({ context, input }) => WF.restoreW(context, input)),
      },
      runs: {
        start: authed.workflows.runs.start.handler(({ context, input }) => WF.startRunW(context, input, 'real')),
        test: authed.workflows.runs.test.handler(({ context, input }) => WF.startRunW(context, input, 'test')),
        testStep: authed.workflows.runs.testStep.handler(({ context, input }) => WF.testStepW(context, input)),
        list: authed.workflows.runs.list.handler(({ context, input }) => WF.listRunsW(context, input)),
        get: authed.workflows.runs.get.handler(({ context, input }) => WF.getRunW(context, input)),
        children: authed.workflows.runs.children.handler(({ context, input }) => WF.childrenW(context, input)),
        retry: authed.workflows.runs.retry.handler(({ context, input }) => WF.retryRunW(context, input)),
        cancel: authed.workflows.runs.cancel.handler(({ context, input }) => WF.cancelRunW(context, input)),
        skipWait: authed.workflows.runs.skipWait.handler(({ context, input }) => WF.skipWaitW(context, input)),
      },
      approvals: { decide: authed.workflows.approvals.decide.handler(({ context, input }) => WF.decideW(context, input)) },
    },
    sections: {
      list: authed.sections.list.handler(async ({ context, input }) => {
        await spaceRole(context, input.spaceId)
        return withTenant(context.deps.appDb, context.tenant, async (tx) =>
          (await tx.select().from(schema.botSection).where(eq(schema.botSection.spaceId, input.spaceId))).map(toSection).sort((a, b) => a.name.localeCompare(b.name, 'vi')))
      }),
      create: authed.sections.create.handler(async ({ context, input }) => {
        await spaceRole(context, input.spaceId)
        return withTenant(context.deps.appDb, context.tenant, async (tx) => toSection(await createSection(tx, { spaceId: input.spaceId, orgId: context.orgId, name: input.name }))).catch(rpcSectionError)
      }),
      rename: authed.sections.rename.handler(async ({ context, input }) => {
        await sectionAdmin(context, input.id)
        return withTenant(context.deps.appDb, context.tenant, async (tx) => toSection(await renameSection(tx, { id: input.id, name: input.name }))).catch(rpcSectionError)
      }),
      remove: authed.sections.remove.handler(async ({ context, input }) => {
        await sectionAdmin(context, input.id)
        await withTenant(context.deps.appDb, context.tenant, (tx) => deleteSection(tx, input.id))
        return { ok: true as const }
      }),
    },
    bots: {
      kb: {
        get: authed.bots.kb.get.handler(({ context, input }) => kb.botKbGet(context, input)),
        set: authed.bots.kb.set.handler(({ context, input }) => kb.botKbSet(context, input)),
      },
      list: authed.bots.list.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const rows = (await tx.select().from(schema.bot).where(input.spaceId ? eq(schema.bot.spaceId, input.spaceId) : undefined).orderBy(schema.bot.createdAt)).filter((b) => !b.archivedAt)
          const states = await tx.select().from(schema.botUserState).where(eq(schema.botUserState.userId, context.user.id))
          const roles = new Map((await context.deps.systemDb.select({ spaceId: schema.spaceMember.spaceId, role: schema.spaceMember.role }).from(schema.spaceMember).where(eq(schema.spaceMember.userId, context.user.id))).map((m) => [m.spaceId, m.role]))
          const waiting = new Map((await botsWaiting(tx, context.deps.env.masterKey, [...new Set(rows.map((b) => b.spaceId))], context.user.id)).map((w) => [w.botId, w]))
          const canManageOf = (b: typeof rows[number]) => b.ownerId === context.user.id || roles.get(b.spaceId) === 'owner' || roles.get(b.spaceId) === 'admin'
          // NC20: nhãn "Cần xem" tính một lần cho các bot người xem quản lý được.
          const needs = await needsReviewFor(context.deps.systemDb, rows.filter(canManageOf).map((b) => b.id))
          const out = []
          const parentOf = (b: typeof rows[number]) => { const p = b.createdByBotId ? rows.find((x) => x.id === b.createdByBotId) : undefined; return p ? { id: p.id, name: p.name, mascot: p.mascot } : null }
          for (const b of rows) {
            const st = states.find((s) => s.botId === b.id)
            // Chưa đọc, tin cuối theo thread riêng của người xem; chưa mở bot lần nào thì chưa có thread.
            const th = await botThreadOf(tx, { botId: b.id, userId: context.user.id })
            const [last] = th ? (await listMessages(tx, context.deps.env.masterKey, { threadId: th.id, limit: 1 })) : []
            const n = th ? await countUnread(tx, context.deps.env.masterKey, th.spaceId, th.id, st?.lastReadSeq ?? 0) : 0
            // Lượt cuối: của thread mình hoặc của nhóm (cả space thấy); lượt ở thread riêng người khác không báo cho mình.
            const seen = or(...(th ? [eq(schema.run.threadId, th.id)] : []), inArray(schema.run.threadId, tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.kind, 'group'))))
            const [lastRun] = await tx.select({ id: schema.run.id, status: schema.run.status, skipped: schema.run.skipped, quiet: schema.run.quiet, trigger: schema.run.trigger }).from(schema.run).where(and(eq(schema.run.botId, b.id), ne(schema.run.status, 'waiting'), seen)).orderBy(desc(schema.run.createdAt)).limit(1)
            // Lượt do bot khác giao đang chạy hoặc xếp hàng: ghi rõ ai giao. Tin 'reply' (bot đang tổng hợp) thì không.
            let assignedBy: string | null = null
            if (lastRun && lastRun.trigger === 'bot_message' && (lastRun.status === 'running' || lastRun.status === 'queued')) {
              const m = await byToRun(tx, context.deps.env.masterKey, lastRun.id)
              if (m && (m.kind === 'ask' || m.kind === 'handoff')) assignedBy = (await tx.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, m.fromBotId)))[0]?.name ?? null
            }
            const w = waiting.get(b.id)
            out.push({
              ...toBot(b, parentOf(b)), modelUsable: (b.engine === 'agent' && !!b.agentComputerId) || (await usableChain(tx, b)).length > 0, pinned: !!st?.pinnedAt, unread: n, notify: (st?.notify ?? 'all') as BotNotify, lastRun: lastRun ? { id: lastRun.id, status: lastRun.status, skipped: lastRun.skipped, quiet: lastRun.quiet } : null, assignedBy,
              waiting: w ? { runId: w.runId, messageId: w.messageId, kind: w.kind, tool: w.tool, since: w.since } : null,
              last: last ? { text: previewOf(last.blocks), role: last.role, at: last.createdAt } : null,
              canManage: canManageOf(b), needsReview: canManageOf(b) ? needs.get(b.id) ?? null : null,
            })
          }
          return out
        })),
      create: authed.bots.create.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          await stillMember(tx, context.orgId, context.user.id)
          const [sp] = await tx.select().from(schema.space).where(eq(schema.space.id, input.spaceId))
          if (!sp) throw new ORPCError('NOT_FOUND')
          await uniqueBotName(tx, { spaceId: sp.id, name: input.name })
          const [row] = await tx.insert(schema.bot).values({ orgId: context.orgId, spaceId: sp.id, ownerId: context.user.id, name: input.name, mascot: input.mascot ?? 'aris',
            // API công khai (có principal) đã hứa bot mới ở "Hỏi" (docs/api.md); người tạo trên web thì "Chỉ việc rủi ro".
            approvalMode: context.principal ? 'ask' : 'risky' }).returning()
          await tx.insert(schema.thread).values({ orgId: context.orgId, spaceId: sp.id, botId: row.id, userId: context.user.id })
          return toBot(row)
        })),
      setSection: authed.bots.setSection.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [cur] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.id))
          if (!cur) throw new ORPCError('NOT_FOUND')
          if (cur.ownerId !== context.user.id && context.role === 'member') throw new ORPCError('FORBIDDEN')
          if (input.sectionId) {
            const [sec] = await tx.select({ id: schema.botSection.id }).from(schema.botSection).where(and(eq(schema.botSection.id, input.sectionId), eq(schema.botSection.spaceId, cur.spaceId)))
            if (!sec) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy section' })
          }
          await tx.update(schema.bot).set({ sectionId: input.sectionId }).where(eq(schema.bot.id, cur.id))
          return { ok: true as const }
        })),
      pin: authed.bots.pin.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.id))
          if (!b) throw new ORPCError('NOT_FOUND')
          const pinnedAt = input.pinned ? new Date() : null
          await tx.insert(schema.botUserState).values({ userId: context.user.id, botId: b.id, orgId: b.orgId, spaceId: b.spaceId, pinnedAt })
            .onConflictDoUpdate({ target: [schema.botUserState.userId, schema.botUserState.botId], set: { pinnedAt } })
          return { ok: true as const }
        })),
      setNotify: authed.bots.setNotify.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.id))
          if (!b) throw new ORPCError('NOT_FOUND')
          await tx.insert(schema.botUserState).values({ userId: context.user.id, botId: b.id, orgId: b.orgId, spaceId: b.spaceId, notify: input.notify })
            .onConflictDoUpdate({ target: [schema.botUserState.userId, schema.botUserState.botId], set: { notify: input.notify } })
          return { ok: true as const }
        })),
      setBudget: authed.bots.setBudget.handler(({ context, input }) => bud.botSetBudget(context, input)),
      update: authed.bots.update.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          // Cùng thứ tự với chỗ đặt tên khác: khoá tên trước, khoá dòng bot sau. Space của bot không đổi nên đọc trước khi khoá được.
          if (input.patch.name !== undefined) {
            const [seen] = await tx.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, input.id))
            if (seen) await lockBotNames(tx, seen.spaceId)
          }
          // Khoá dòng bot: đọc cột model đầu rồi ghi chuỗi đi theo không được xen với lần đặt chuỗi khác.
          const [cur] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.id)).for('update')
          if (!cur) throw new ORPCError('NOT_FOUND')
          if (cur.ownerId !== context.user.id && context.role === 'member') throw new ORPCError('FORBIDDEN')
          // Bot do bot khác tạo (kể cả cha đã lưu trữ, còn chờ khôi phục ở 4D) không bật được quản lý bot con.
          if (input.patch.fleetEnabled === true && cur.createdByBotId != null) throw new ORPCError('FORBIDDEN', { message: 'Bot con không quản lý được bot khác' })
          // Hai cột model đi cùng nhau: gửi lẻ một trường sẽ để bot ở trạng thái nửa vời.
          const after = { modelProvider: input.patch.modelProvider !== undefined ? input.patch.modelProvider : cur.modelProvider, modelId: input.patch.modelId !== undefined ? input.patch.modelId : cur.modelId }
          if ((input.patch.modelProvider !== undefined || input.patch.modelId !== undefined) && !after.modelProvider !== !after.modelId) throw new ORPCError('BAD_REQUEST', { message: 'Cần chọn cả nhà cung cấp và model.' })
          if (input.patch.modelProvider && input.patch.modelProvider !== cur.modelProvider && await modelBlocked(context, input.patch.modelProvider, cur.spaceId)) throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được ở space của bot.' })
          // Chỉ kiểm khi đổi tên: bot trùng tên từ dữ liệu cũ vẫn sửa được trường khác.
          if (input.patch.name !== undefined && input.patch.name !== cur.name) await uniqueBotName(tx, { spaceId: cur.spaceId, name: input.patch.name, exceptId: cur.id })
          // Sửa instructions ở màn bot cũng là một bản trong lịch sử để khôi phục được.
          const { instructions, ...rest } = input.patch
          if (instructions !== undefined) await applyBotChange(tx, context.deps.env.masterKey, { botId: cur.id, changes: { instructions }, by: `user:${context.user.id}` })
          // Đổi model đầu thì chuỗi dự phòng đi theo, cùng transaction với cột model của bot.
          if (rest.modelProvider !== undefined || rest.modelId !== undefined) {
            await moveChainHead(tx, cur, after)
          }
          // Chọn model thường thì bot về chạy bằng runner.
          const engine = rest.modelProvider && cur.engine === 'agent' ? BACK_TO_RUNNER : {}
          const [row] = Object.keys(rest).length ? await tx.update(schema.bot).set({ ...rest, ...engine }).where(and(eq(schema.bot.id, cur.id))).returning() : await tx.select().from(schema.bot).where(eq(schema.bot.id, cur.id))
          return { bot: toBot(row, await parentOfBot(tx, row)), turnedOff: cur.fleetEnabled && !row.fleetEnabled }
        }).then(async ({ bot, turnedOff }) => {
          await versioned(context, bot.id)
          // Tắt thì huỷ thẻ fleet đang chờ, nhưng vẫn báo bridge dù huỷ lỗi: cờ đã lưu rồi. Lỗi huỷ ném lên để người dùng thấy.
          let off: unknown
          if (turnedOff) await context.deps.runtime.fleetOff(bot.id).catch((e) => { off = e })
          await context.deps.runtime.botUpdated(bot.id)
          if (off) fromRuntime(off)
          return bot
        })),
      models: authed.bots.models.handler(async ({ context, input }) => {
        const { b, creds } = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.id))
          if (!b) throw new ORPCError('NOT_FOUND')
          // Đọc qua RLS: nhà cung cấp riêng của người khác không hiện tên.
          return { b, creds: await tx.select().from(schema.modelCredential) }
        })
        const sys = context.deps.systemDb
        const usable = new Set(await usableChain(sys, b))
        const allowPersonal = await personalProvidersAllowed(sys, b.orgId)
        // Model của lượt chạy gần nhất; dòng compaction và các loại khác không tính.
        const [lastTurn] = await sys.select({ model: schema.usageRecord.model }).from(schema.usageRecord)
          .where(and(eq(schema.usageRecord.orgId, b.orgId), eq(schema.usageRecord.botId, b.id), eq(schema.usageRecord.kind, 'turn'))).orderBy(desc(schema.usageRecord.createdAt)).limit(1)
        // Nghỉ đọc từ bảng model_rest của tổ chức (chỉ systemDb đọc được); chỉ ghép vào dòng chuỗi của bot nên không lộ khoá khác.
        const rests = Object.fromEntries((await readRests(sys, b.orgId)).map((r) => [r.key, r]))
        const now = Date.now()
        const owners = await planOwners(context, creds)
        return {
          canEdit: b.ownerId === context.user.id || context.role !== 'member',
          chain: (await readChain(sys, b.id)).map((e) => {
            const c = creds.find((x) => x.id === e.credentialId)
            const key = `${e.credentialId}/${e.modelId}`
            // Khoá nghỉ muộn hơn quyết định cả giờ thử lại lẫn lý do. Credential người xem không thấy qua RLS thì không có giờ nghỉ.
            const rest = !c ? undefined : [rests[e.credentialId ?? ''], rests[key]].filter((r) => r && r.until > now).sort((x, y) => y.until - x.until)[0]
            return {
              credentialId: e.credentialId, modelId: e.modelId, usable: usable.has(key), label: c?.label ?? null, scope: c ? scopeOf(c) : null,
              restUntil: rest ? new Date(rest.until) : null, restKind: rest?.kind ?? null, inUse: e.credentialId !== null && lastTurn?.model === key,
              // Chỉ khi nhà cung cấp riêng của chính space này bị công ty tắt; nhà cung cấp người khác không hiện tên.
              offLabel: c && c.spaceId !== null && c.spaceId === b.spaceId && !allowPersonal ? c.label : null,
              planOwnerName: c ? owners.get(c.ownerId) ?? null : null,
              chatOnly: c ? freshTools(c.toolsOk)[e.modelId] === false : false,
            }
          }),
        }
      }),
      setAgentModel: authed.bots.setAgentModel.handler(({ context, input }) => setAgentModel(context, input).then(async () => {
        await context.deps.runtime.botUpdated(input.id)
        return { ok: true as const }
      })),
      setModels: authed.bots.setModels.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          // Khoá dòng bot: hai lần đặt chuỗi cùng lúc không xoá ghi chồng lên nhau.
          const [cur] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.id)).for('update')
          if (!cur) throw new ORPCError('NOT_FOUND')
          if (cur.ownerId !== context.user.id && context.role === 'member') throw new ORPCError('FORBIDDEN')
          type Entry = { credentialId: string | null; modelId: string }
          // So sánh từng trường: nối chuỗi làm credentialId "null" trùng với dòng đã xoá (credentialId null).
          const sameEntry = (a: Entry, b: Entry) => a.credentialId === b.credentialId && a.modelId === b.modelId
          if (input.chain.some((e, i) => input.chain.findIndex((x) => sameEntry(x, e)) !== i)) throw new ORPCError('BAD_REQUEST', { message: 'Mỗi model chỉ được xuất hiện một lần trong chuỗi.' })
          // Dòng đã có sẵn được giữ dù nay không dùng được; chỉ dòng thêm mới phải dùng được ở space của bot.
          const have = await readChain(tx, cur.id)
          const added = input.chain.filter((e) => !have.some((h) => sameEntry(h, e)))
          if (added.length) {
            const seen = new Set((await tx.select({ id: schema.modelCredential.id }).from(schema.modelCredential)).map((c) => c.id))
            const creds = (await credentialsForSpace(context.deps.systemDb, cur.orgId, cur.spaceId)).filter((c) => seen.has(c.id))
            if (added.some((e) => !creds.find((c) => c.id === e.credentialId)?.models.includes(e.modelId))) throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được cho bot này.' })
          }
          // Không xoay vòng nhiều tài khoản của cùng một gói đăng nhập (trái điều khoản của hãng). Chạy sau bước kiểm dòng mới, nên câu báo
          // không lộ loại gói của credential người xem không thấy. Đọc bằng systemDb theo tổ chức của bot: credential của người khác đã có sẵn trong chuỗi vẫn phải tính.
          const ids = [...new Set(input.chain.map((e) => e.credentialId).filter((x): x is string => !!x))]
          const kinds = ids.length ? await context.deps.systemDb.select({ id: schema.modelCredential.id, kind: schema.modelCredential.authKind }).from(schema.modelCredential)
            .where(and(eq(schema.modelCredential.orgId, cur.orgId), inArray(schema.modelCredential.id, ids))) : []
          const byPlan = new Map<string, Set<string>>()
          for (const k of kinds) if ((PLAN_KINDS as readonly string[]).includes(k.kind)) byPlan.set(k.kind, (byPlan.get(k.kind) ?? new Set()).add(k.id))
          if ([...byPlan.values()].some((s) => s.size > 1)) throw new ORPCError('BAD_REQUEST', { message: 'Mỗi gói chỉ dùng một tài khoản trong chuỗi.' })
          const [head, ...fallbacks] = input.chain
          if (!head.credentialId) throw new ORPCError('BAD_REQUEST', { message: 'Model đầu phải còn nhà cung cấp.' })
          // Model đầu đổi thì đi qua applyBotChange để có lịch sử hoàn tác; sau đó danh sách người dùng gửi thắng phần dự phòng.
          if (cur.modelProvider !== head.credentialId || cur.modelId !== head.modelId) {
            await applyBotChange(tx, context.deps.env.masterKey, { botId: cur.id, changes: { model: `${head.credentialId}/${head.modelId}` }, by: `user:${context.user.id}` })
          }
          await writeRest(tx, cur.id, cur.orgId, fallbacks)
          if (cur.engine === 'agent') await tx.update(schema.bot).set(BACK_TO_RUNNER).where(eq(schema.bot.id, cur.id))
          return { ok: true as const }
        }).then(async (r) => {
          await versioned(context, input.id)
          await context.deps.runtime.botUpdated(input.id)
          return r
        })),
      archive: authed.bots.archive.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.id)
        if (!acc.canControl) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để lưu trữ bot' })
        if ((await arisOf(context))?.id === input.id) throw new ORPCError('PRECONDITION_FAILED', { message: 'Không lưu trữ được Aris của bạn' })
        const done = await withTenant(context.deps.appDb, context.tenant, (tx) => archiveBot(tx, input.id))
        if (!done) throw new ORPCError('NOT_FOUND', { message: 'Bot đã lưu trữ' })
        // Phạm vi cả bot: dừng lượt của mọi người với bot, không chỉ thread của chủ bot.
        try { await context.deps.runtime.cancel(input.id, { stop: true, all: true }) } catch (e) { console.error(`cancel ${input.id}:`, (e as Error).message) }
        // Vẫn là thành viên nhóm (removed_at không đổi), chỉ không nhận việc. stop-bot dừng phiên nhóm và dọn thư mục session nhóm.
        try { await context.deps.runtime.internal('groups/stop-bot', { botId: input.id }) } catch (e) { console.error(`dừng nhóm ${input.id}:`, (e as Error).message) }
        return { ok: true as const }
      }),
      restore: authed.bots.restore.handler(async ({ context, input }) => {
        // Bot lưu trữ vẫn đọc được qua appDb; bot đã xoá thì botAccess trả NOT_FOUND.
        const acc = await botAccess(context, input.id)
        if (!acc.canControl) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để khôi phục bot' })
        const r = await withTenant(context.deps.appDb, context.tenant, (tx) => restoreBot(tx, input.id))
        if (!r) throw new ORPCError('NOT_FOUND', { message: 'Bot không ở trạng thái lưu trữ' })
        await context.deps.runtime.botUpdated(input.id)
        return r
      }),
      listArchived: authed.bots.listArchived.handler(async ({ context, input }) => {
        const { admin } = await spaceRole(context, input.spaceId)
        return withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const rows = await tx.select().from(schema.bot).where(and(eq(schema.bot.spaceId, input.spaceId), isNotNull(schema.bot.archivedAt))).orderBy(desc(schema.bot.archivedAt))
          const out = []
          for (const b of rows) {
            const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.routine).where(and(eq(schema.routine.botId, b.id), isNull(schema.routine.archivedAt), ne(schema.routine.kind, 'workflow')))
            const groups = await tx.select({ name: schema.botGroup.name }).from(schema.groupMember).innerJoin(schema.botGroup, eq(schema.botGroup.id, schema.groupMember.groupId))
              .where(and(eq(schema.groupMember.botId, b.id), isNull(schema.groupMember.removedAt), isNull(schema.botGroup.archivedAt)))
            out.push({ id: b.id, name: b.name, mascot: b.mascot as never, archivedAt: b.archivedAt as Date, pausedRoutines: n, groups: groups.map((g) => g.name), canEdit: admin || b.ownerId === context.user.id })
          }
          return out
        })
      }),
      remove: authed.bots.remove.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.id)
        if (!acc.canControl) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để xoá bot' })
        // Ghi chú riêng của người xoá: "chuyển" chỉ chuyển phần này, của người khác đi cùng bot.
        const t = await memTarget(context, { scope: 'bot', botId: input.id })
        if ((await arisOf(context))?.id === input.id) throw new ORPCError('PRECONDITION_FAILED', { message: 'Không xoá được Aris của bạn' })
        // Ngừng nhận việc trước (lịch tắt, bot ẩn), rồi runtime dừng mọi phiên và dọn thư mục. Runtime lỗi thì lần khởi động sau quét.
        await withTenant(context.deps.appDb, context.tenant, (tx) => archiveBot(tx, input.id))
        // cancel dự phòng (phạm vi cả bot): bots/purge lỗi thì lượt riêng của mọi người hay nhóm đang chạy hoặc xếp hàng vẫn dừng.
        try { await context.deps.runtime.cancel(input.id, { stop: true, all: true }) } catch (e) { console.error(`cancel ${input.id}:`, (e as Error).message) }
        try { await context.deps.runtime.internal('bots/purge', { botId: input.id }) } catch (e) { console.error(`dọn bot ${input.id}:`, (e as Error).message) }
        // systemDb: dòng có deleted_at bị RLS ẩn, bước cuối không đi qua appDb. Quyền đã kiểm ở trên.
        const out = await context.deps.systemDb.transaction(async (tx) => {
          // Khoá dòng bot trước khi chuyển ghi chú: hai lần xoá cùng lúc thì lần sau chờ, rồi không còn ghi chú để chuyển.
          await tx.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.id, input.id)).for('update')
          let r: { revision: number | null } = { revision: null }
          if (input.memory === 'move') r = await moveBotMemoryToShared(tx, context.deps.env.masterKey, { spaceId: t.spaceId, botId: input.id, userId: context.user.id, by: `user:${context.user.id}` })
          // Ghi chú riêng của mọi người với bot (kể cả phần không chuyển) đi cùng bot.
          await tx.delete(schema.memoryDocument).where(and(eq(schema.memoryDocument.botId, input.id), eq(schema.memoryDocument.scope, 'bot')))
          const { groupThreads } = await purgeBot(tx, input.id)
          return { revision: r.revision, groupThreads }
        }).catch(rpcMemoryError)
        for (const threadId of out.groupThreads) {
          try { await context.deps.runtime.internal('groups/changed', { threadId, removed: [input.id] }) } catch (e) { console.error(`nhóm ${threadId} đổi:`, (e as Error).message) }
        }
        await memoryChanged(context, { ...t, scope: 'shared', botId: undefined }, out.revision)
        return { ok: true as const }
      }),
      copyInfo: authed.bots.copyInfo.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.id)
        return withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const master = context.deps.env.masterKey
          const notes = (await readMemory(tx, master, { spaceId: acc.bot.spaceId, scope: 'bot', botId: acc.bot.id, userId: context.user.id })).items.length
          const [{ s }] = await tx.select({ s: sql<number>`count(*)::int` }).from(schema.skillBot).where(eq(schema.skillBot.botId, acc.bot.id))
          const all = await listRoutines(tx, master, { spaceId: acc.bot.spaceId, botId: acc.bot.id })
          const routines = all.filter((r) => routineCopyable(r.trigger)).length
          return { copyName: await freeBotName(tx, acc.bot.spaceId, copyNameOf(acc.bot.name)), notes, skills: s, routines, skippedRoutines: all.length - routines }
        })
      }),
      duplicate: authed.bots.duplicate.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.id)
        if (!acc.canControl) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để nhân bản bot' })
        // Bản sao mới tạo, chưa runner nào mở nên không cần botUpdated.
        const out = await withTenant(context.deps.appDb, context.tenant, (tx) => duplicateBot(tx, context.deps.env.masterKey, { botId: input.id, ownerId: context.user.id, name: input.name, withMemory: input.withMemory }))
          .catch(rpcLifecycleError)
        return { ...toBot(out.bot), skippedRoutines: out.skippedRoutines }
      }),
      export: authed.bots.export.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.id)
        if (!acc.canControl) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để export bot' })
        const { data, otherSkills } = await withTenant(context.deps.appDb, context.tenant, (tx) => exportBot(tx, context.deps.env.masterKey, { botId: input.id, userId: context.user.id, withMemory: input.withMemory }))
        // Schema chặt: trường nào ngoài định dạng (lỡ thêm sau này) làm export lỗi thay vì lọt ra tệp.
        const checked = BotFile.safeParse(data)
        if (!checked.success) {
          const issue = checked.error.issues[0]!
          // Trường lạ là lỗi của code (500); còn lại là bot vượt giới hạn tệp: báo người dùng đúng giới hạn nào.
          if (issue.code !== 'unrecognized_keys') {
            const [top] = issue.path
            if (issue.code === 'too_big' && issue.path.length === 1 && (top === 'skills' || top === 'routines' || top === 'memory')) {
              const what = top === 'skills' ? 'skill' : top === 'routines' ? 'lịch' : 'ghi chú'
              throw new ORPCError('BAD_REQUEST', { message: `Bot có ${data[top]!.length} ${what}, tệp bot chứa tối đa ${String(issue.maximum)} ${what}. Bớt ${what} rồi export lại.` })
            }
            throw new ORPCError('BAD_REQUEST', { message: `Không export được bot: trường ${issue.path.join('.')} vượt giới hạn của tệp bot.` })
          }
          console.error(`export ${input.id}:`, issue)
          throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Không export được bot này' })
        }
        const content = JSON.stringify(checked.data, null, 2)
        // Tệp quá 1 MB thì import từ chối; báo ngay lúc export thay vì đưa ra tệp không dùng được.
        if (new TextEncoder().encode(content).length > BOT_FILE_MAX_BYTES) throw new ORPCError('BAD_REQUEST', { message: 'Bot này quá 1 MB khi export. Bớt skill hoặc ghi chú rồi thử lại.' })
        return { fileName: botFileName(acc.bot.name), content, otherSkills }
      }),
      importPreview: authed.bots.importPreview.handler(async ({ context, input }) => {
        await importSpace(context, input.spaceId)
        const file = fileOrThrow(input.file)
        const available = await spaceModels(context, input.spaceId)
        return withTenant(context.deps.appDb, context.tenant, (tx) => previewImport(tx, { spaceId: input.spaceId, ownerId: context.user.id, file, available })
          // Linh vật đã kiểm bằng BotFile; lấy lại từ tệp để giữ kiểu Mascot.
          .then((d) => ({ ...d, bot: { ...d.bot, mascot: file.bot.mascot } })))
      }),
      import: authed.bots.import.handler(async ({ context, input }) => {
        await importSpace(context, input.spaceId)
        const file = fileOrThrow(input.file)
        const available = await spaceModels(context, input.spaceId)
        // Bot mới chưa có runner nào mở nên không gọi runtime.
        return withTenant(context.deps.appDb, context.tenant, (tx) => importBot(tx, context.deps.env.masterKey, {
          orgId: context.orgId, spaceId: input.spaceId, ownerId: context.user.id, file, pick: input.pick, modelMap: input.modelMap, skillMode: input.skillMode, available,
        })).catch(rpcLifecycleError).catch(rpcMemoryError)
      }),
      revisions: authed.bots.revisions.handler(({ context, input }) => botRevisions(context, input)),
      versions: {
        list: authed.bots.versions.list.handler(({ context, input }) => vrpc.versionsList(context, input)),
        compare: authed.bots.versions.compare.handler(({ context, input }) => vrpc.versionsCompare(context, input)),
        preview: authed.bots.versions.preview.handler(({ context, input }) => vrpc.versionsPreview(context, input)),
        restore: authed.bots.versions.restore.handler(({ context, input }) => vrpc.versionsRestore(context, input)),
        export: authed.bots.versions.export.handler(({ context, input }) => vrpc.versionsExport(context, input)),
        dismissCard: authed.bots.versions.dismissCard.handler(({ context, input }) => vrpc.versionsDismissCard(context, input)),
      },
      draft: {
        get: authed.bots.draft.get.handler(({ context, input }) => drafts.draftGet(context, input)),
        create: authed.bots.draft.create.handler(({ context, input }) => drafts.draftCreate(context, input)),
        update: authed.bots.draft.update.handler(({ context, input }) => drafts.draftUpdate(context, input)),
        apply: authed.bots.draft.apply.handler(({ context, input }) => drafts.draftApply(context, input)),
        discard: authed.bots.draft.discard.handler(({ context, input }) => drafts.draftDiscard(context, input)),
        resetChat: authed.bots.draft.resetChat.handler(({ context, input }) => drafts.draftResetChat(context, input)),
      },
      ratings: {
        summary: authed.bots.ratings.summary.handler(({ context, input }) => rat.ratingsSummary(context, input)),
        list: authed.bots.ratings.list.handler(({ context, input }) => rat.ratingsList(context, input)),
        clear: authed.bots.ratings.clear.handler(({ context, input }) => rat.ratingsClear(context, input)),
        prefill: authed.bots.ratings.prefill.handler(({ context, input }) => rat.ratingsPrefill(context, input)),
      },
      improve: {
        start: authed.bots.improve.start.handler(({ context, input }) => imp.improveStart(context, input)),
        get: authed.bots.improve.get.handler(({ context, input }) => imp.improveGet(context, input)),
        test: authed.bots.improve.test.handler(({ context, input }) => imp.improveTest(context, input)),
        retry: authed.bots.improve.retry.handler(({ context, input }) => imp.improveRetry(context, input)),
        discard: authed.bots.improve.discard.handler(({ context, input }) => imp.improveDiscard(context, input)),
        history: authed.bots.improve.history.handler(({ context, input }) => imp.improveHistory(context, input)),
      },
      tests: {
        list: authed.bots.tests.list.handler(({ context, input }) => btests.testsList(context, input)),
        create: authed.bots.tests.create.handler(({ context, input }) => btests.testsCreate(context, input)),
        update: authed.bots.tests.update.handler(({ context, input }) => btests.testsUpdate(context, input)),
        remove: authed.bots.tests.remove.handler(({ context, input }) => btests.testsRemove(context, input)),
        reorder: authed.bots.tests.reorder.handler(({ context, input }) => btests.testsReorder(context, input)),
        run: authed.bots.tests.run.handler(({ context, input }) => btests.testsRun(context, input)),
        status: authed.bots.tests.status.handler(({ context, input }) => btests.testsStatus(context, input)),
        stop: authed.bots.tests.stop.handler(({ context, input }) => btests.testsStop(context, input)),
      },
      undo: authed.bots.undo.handler(({ context, input }) => botUndo(context, input)),
      restoreRevision: authed.bots.restoreRevision.handler(({ context, input }) => botRestore(context, input)),
    },
    teams: {
      importPreview: authed.teams.importPreview.handler(async ({ context, input }) => {
        await importSpace(context, input.spaceId)
        const file = teamOrThrow(input.file)
        const available = await spaceModels(context, input.spaceId)
        return withTenant(context.deps.appDb, context.tenant, (tx) => previewTeam(tx, { spaceId: input.spaceId, ownerId: context.user.id, file, available }))
      }),
      import: authed.teams.import.handler(async ({ context, input }) => {
        await importSpace(context, input.spaceId)
        const file = teamOrThrow(input.file)
        const available = await spaceModels(context, input.spaceId)
        // Bot mới chưa có runner nào mở nên không gọi runtime.
        return withTenant(context.deps.appDb, context.tenant, (tx) => importTeam(tx, context.deps.env.masterKey, {
          orgId: context.orgId, spaceId: input.spaceId, ownerId: context.user.id, file, pick: input.pick,
          modelMap: input.modelMap, fallbackModel: input.fallbackModel, skillMode: input.skillMode, skipBots: input.skipBots, available,
        })).catch(rpcLifecycleError).catch(groupError)
      }),
      exportInfo: authed.teams.exportInfo.handler(async ({ context, input }) => {
        const { rows } = await teamBots(context, input.spaceId)
        const [sp] = await context.deps.systemDb.select({ name: schema.space.name }).from(schema.space).where(eq(schema.space.id, input.spaceId))
        const bots = []
        for (const { bot: b, reason } of rows) {
          let playbooks = 0, routines = 0
          if (!reason) {
            const { data } = await withTenant(context.deps.appDb, context.tenant, (tx) => exportBot(tx, context.deps.env.masterKey, { botId: b.id, userId: context.user.id, withMemory: false }))
            playbooks = data.skills.length; routines = data.routines.length
          }
          bots.push({ id: b.id, name: b.name, mascot: b.mascot as never, reason, playbooks, routines })
        }
        return { spaceName: sp?.name ?? '', bots }
      }),
      export: authed.teams.export.handler(async ({ context, input }) => {
        const { rows } = await teamBots(context, input.spaceId)
        const chosen = input.botIds.map((id) => rows.find((r) => r.bot.id === id))
        if (chosen.some((c) => !c)) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot trong space' })
        const blocked = chosen.find((c) => c!.reason)
        if (blocked) throw new ORPCError('FORBIDDEN', { message: `${blocked.bot.name}: ${blocked.reason}` })
        const { data, otherSkills, droppedGroups } = await withTenant(context.deps.appDb, context.tenant, (tx) =>
          exportTeam(tx, context.deps.env.masterKey, { spaceId: input.spaceId, userId: context.user.id, botIds: input.botIds, name: input.name, description: input.description }))
        // Schema chặt: trường nào ngoài định dạng (lỡ thêm sau này) làm export lỗi thay vì lọt ra tệp.
        const checked = validateTeamFile(data)
        if (!checked.ok) throw new ORPCError('BAD_REQUEST', { message: checked.error })
        const content = serializeTeamFile(checked.file)
        if (new TextEncoder().encode(content).length > TEAM_FILE_MAX_BYTES) throw new ORPCError('BAD_REQUEST', { message: 'Đội này quá 1 MB khi export. Bớt bot hoặc playbook rồi thử lại.' })
        return { fileName: teamFileName(input.name), content, notes: { otherSkills, droppedGroups } }
      }),
    },
    apiKeys: {
      list: authed.apiKeys.list.handler(({ context }) => keys.listMine(context)),
      listSpace: authed.apiKeys.listSpace.handler(({ context, input }) => keys.listSpace(context, input.spaceId)),
      create: authed.apiKeys.create.handler(({ context, input }) => keys.createKey(context, input)),
      revoke: authed.apiKeys.revoke.handler(({ context, input }) => keys.revokeKey(context, input.id)),
    },
    activity: { list: authed.activity.list.handler(({ context, input }) => activityList(context, input)) },
    files: {
      list: authed.files.list.handler(({ context, input }) => filesList(context, input)),
      trash: authed.files.trash.handler(({ context, input }) => filesTrash(context, input)),
      states: authed.files.states.handler(({ context, input }) => fileStates(context, input)),
    },
    memory: {
      get: authed.memory.get.handler(async ({ context, input }) => getMemory(context, await memTarget(context, input))),
      update: authed.memory.update.handler(async ({ context, input }) => updateMemory(context, await memTarget(context, input), input.baseRevision, input.items)),
      changes: authed.memory.changes.handler(async ({ context, input }) => memoryChanges(context, await memTarget(context, input), input)),
      undoBatch: authed.memory.undoBatch.handler(async ({ context, input }) => undoMemoryBatch(context, await memTarget(context, input), input.batchId)),
      suggestions: authed.memory.suggestions.handler(async ({ context, input }) => memorySuggestions(context, await memTarget(context, input))),
      resolveSuggestion: authed.memory.resolveSuggestion.handler(async ({ context, input }) => resolveMemorySuggestion(context, await memTarget(context, input), input.id, input.action)),
      unforget: authed.memory.unforget.handler(async ({ context, input }) => unforgetMemory(context, await memTarget(context, input), input.id)),
      revisions: authed.memory.revisions.handler(async ({ context, input }) => memoryRevisions(context, await memTarget(context, input))),
      restore: authed.memory.restore.handler(async ({ context, input }) => restoreMemory(context, await memTarget(context, input), input.revision, input.baseRevision)),
      undoReview: authed.memory.undoReview.handler(({ context, input }) => undoReview(context, input.cardId)),
      reviewSetting: authed.memory.reviewSetting.handler(async ({ context, input }) => reviewSetting(context, (await botAccess(context, input.botId)).bot)),
      overview: authed.memory.overview.handler(({ context }) => memoryOverview(context)),
      setReview: authed.memory.setReview.handler(async ({ context, input }) => setReview(context, (await botAccess(context, input.botId)).bot, input.on)),
    },
    openWork: {
      list: authed.openWork.list.handler(async ({ context, input }) => openWorkList(context, await workTarget(context, input.botId))),
      update: authed.openWork.update.handler(async ({ context, input }) => openWorkChange(context, await workTarget(context, input.botId), { id: input.id, state: input.state })),
      delete: authed.openWork.delete.handler(async ({ context, input }) => openWorkChange(context, await workTarget(context, input.botId), { id: input.id, remove: true })),
      save: authed.openWork.save.handler(async ({ context, input }) => openWorkSave(context, await workTarget(context, input.botId), input)),
    },
    members: {
      list: authed.members.list.handler(async ({ context }) => {
        const rows = await context.deps.systemDb
          .select({ userId: schema.member.userId, role: schema.member.role, name: schema.user.name, email: schema.user.email })
          .from(schema.member).innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
          .where(eq(schema.member.organizationId, context.orgId))
        return rows.map((r) => ({ ...r, role: r.role as 'owner' | 'admin' | 'member' }))
      }),
      invite: authed.members.invite.handler(async ({ context, input }) => {
        if (context.role === 'member') throw new ORPCError('FORBIDDEN')
        const id = crypto.randomUUID()
        const email = input.email.toLowerCase()
        const token = newSignupToken()
        // Thao tác ghi của quản trị: lời mời và dòng nhật ký cùng giao dịch (detail chỉ email và vai trò).
        await adminWrite(context, { action: 'member.invite', targetKind: 'user', targetId: email, detail: { email, role: input.role } }, async (tx) => {
          // Mời lại thì liên kết cũ (có thể sai vai) hết hiệu lực.
          await tx.update(schema.invitation).set({ status: 'canceled' })
            .where(and(eq(schema.invitation.organizationId, context.orgId), eq(schema.invitation.email, email), eq(schema.invitation.status, 'pending')))
          await tx.insert(schema.invitation).values({
            id, organizationId: context.orgId, email, role: input.role, status: 'pending', tokenHash: hashSignupToken(token),
            expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000), inviterId: context.user.id,
          })
        })
        return { invitationId: id, inviteUrl: `${context.deps.env.baseUrl.replace(/\/+$/, '')}/sign-up#invite=${token}` }
      }),
    },
    channels: {
      list: authed.channels.list.handler(({ context }) => ch.channelsList(context)),
      providers: authed.channels.providers.handler(({ context }) => ch.channelsProviders(context)),
      oauthPages: authed.channels.oauthPages.handler(({ context, input }) => ch.channelsOAuthPages(context, input)),
      oauthConnect: authed.channels.oauthConnect.handler(({ context, input }) => ch.channelsOAuthConnect(context, input)),
      get: authed.channels.get.handler(({ context, input }) => ch.channelsGet(context, input)),
      connectWidget: authed.channels.connectWidget.handler(({ context, input }) => ch.channelsConnectWidget(context, input)),
      updateWidget: authed.channels.updateWidget.handler(({ context, input }) => ch.channelsUpdateWidget(context, input)),
      rotateWidgetKey: authed.channels.rotateWidgetKey.handler(({ context, input }) => ch.channelsRotateWidgetKey(context, input)),
      connectTelegram: authed.channels.connectTelegram.handler(({ context, input }) => ch.channelsConnectTelegram(context, input)),
      reconnect: authed.channels.reconnect.handler(({ context, input }) => ch.channelsReconnect(context, input)),
      zaloStart: authed.channels.zaloStart.handler(({ context, input }) => ch.channelsZaloStart(context, input)),
      zaloStatus: authed.channels.zaloStatus.handler(({ context, input }) => ch.channelsZaloStatus(context, input)),
      zaloCancel: authed.channels.zaloCancel.handler(({ context, input }) => ch.channelsZaloCancel(context, input)),
      connect: authed.channels.connect.handler(({ context, input }) => ch.channelsConnect(context, input)),
      connectEmail: authed.channels.connectEmail.handler(({ context, input }) => ch.channelsConnectEmail(context, input)),
      reconnectEmail: authed.channels.reconnectEmail.handler(({ context, input }) => ch.channelsReconnectEmail(context, input)),
      mailOriginal: authed.channels.mailOriginal.handler(({ context, input }) => inbox.inboxMailOriginal(context, input)),
      memberLinks: authed.channels.memberLinks.handler(({ context, input }) => ch.channelsMemberLinks(context, input)),
      unlinkMember: authed.channels.unlinkMember.handler(({ context, input }) => ch.channelsUnlinkMember(context, input)),
      update: authed.channels.update.handler(({ context, input }) => ch.channelsUpdate(context, input)),
      staffCandidates: authed.channels.staffCandidates.handler(({ context, input }) => ch.channelsStaffCandidates(context, input)),
      addStaff: authed.channels.addStaff.handler(({ context, input }) => ch.channelsAddStaff(context, input)),
      removeStaff: authed.channels.removeStaff.handler(({ context, input }) => ch.channelsRemoveStaff(context, input)),
      blocked: authed.channels.blocked.handler(({ context, input }) => ch.channelsBlocked(context, input)),
      unblock: authed.channels.unblock.handler(({ context, input }) => ch.channelsUnblock(context, input)),
      remove: authed.channels.remove.handler(({ context, input }) => ch.channelsRemove(context, input)),
      inbox: authed.channels.inbox.handler(({ context, input }) => inbox.inboxList(context, input)),
      inboxSearch: authed.channels.inboxSearch.handler(({ context, input }) => inbox.inboxSearch(context, input)),
      thread: authed.channels.thread.handler(({ context, input }) => inbox.inboxThread(context, input)),
      send: authed.channels.send.handler(({ context, input }) => inbox.inboxSend(context, input)),
      takeover: authed.channels.takeover.handler(({ context, input }) => inbox.inboxTakeover(context, input)),
      typing: authed.channels.typing.handler(({ context, input }) => inbox.channelsTyping(context, input)),
      release: authed.channels.release.handler(({ context, input }) => inbox.inboxRelease(context, input)),
      assign: authed.channels.assign.handler(({ context, input }) => inbox.inboxAssign(context, input)),
      setBot: authed.channels.setBot.handler(({ context, input }) => inbox.inboxSetBot(context, input)),
      allowStranger: authed.channels.allowStranger.handler(({ context, input }) => inbox.inboxAllowStranger(context, input)),
      block: authed.channels.block.handler(({ context, input }) => inbox.inboxBlock(context, input)),
      roomUpdate: authed.channels.roomUpdate.handler(({ context, input }) => rooms.roomUpdate(context, input)),
      markAutomated: authed.channels.markAutomated.handler(({ context, input }) => inbox.inboxMarkAutomated(context, input)),
      memberGroups: authed.channels.memberGroups.handler(({ context, input }) => rooms.memberGroups(context, input)),
      setRoom: authed.channels.setRoom.handler(({ context, input }) => rooms.setRoom(context, input)),
      roomOwnerInvites: authed.channels.roomOwnerInvites.handler(({ context }) => rooms.roomOwnerInvites(context)),
      acceptRoomOwner: authed.channels.acceptRoomOwner.handler(({ context, input }) => rooms.acceptRoomOwner(context, input)),
      declineRoomOwner: authed.channels.declineRoomOwner.handler(({ context, input }) => rooms.declineRoomOwner(context, input)),
      approveGroup: authed.channels.approveGroup.handler(({ context, input }) => inbox.inboxApproveGroup(context, input)),
      rejectGroup: authed.channels.rejectGroup.handler(({ context, input }) => inbox.inboxRejectGroup(context, input)),
      overrideToday: authed.channels.overrideToday.handler(({ context, input }) => inbox.inboxOverrideToday(context, input)),
      retry: authed.channels.retry.handler(({ context, input }) => inbox.inboxRetry(context, input)),
      draftSend: authed.channels.draftSend.handler(({ context, input }) => inbox.inboxDraftSend(context, input)),
      draftDiscard: authed.channels.draftDiscard.handler(({ context, input }) => inbox.inboxDraftDiscard(context, input)),
      markRead: authed.channels.markRead.handler(({ context, input }) => inbox.inboxMarkRead(context, input)),
      summary: authed.channels.summary.handler(({ context }) => inbox.inboxSummary(context)),
      customerFiles: authed.channels.customerFiles.handler(({ context, input }) => inbox.inboxCustomerFiles(context, input)),
    },
    voice: {
      list: authed.voice.list.handler(({ context }) => voice.voiceList(context)),
      connect: authed.voice.connect.handler(({ context, input }) => voice.voiceConnect(context, input)),
      check: authed.voice.check.handler(({ context, input }) => voice.voiceCheck(context, input)),
      remove: authed.voice.remove.handler(({ context, input }) => voice.voiceRemove(context, input)),
      voices: authed.voice.voices.handler(({ context, input }) => voice.voiceVoices(context, input)),
      setBotVoice: authed.voice.setBotVoice.handler(({ context, input }) => voice.voiceSetBotVoice(context, input)),
      setPref: authed.voice.setPref.handler(({ context, input }) => voice.voiceSetPref(context, input)),
      keyVoices: authed.voice.keyVoices.handler(({ context, input }) => voice.voiceKeyVoices(context, input)),
      // Khoá công ty: đi qua đúng đường ghi của thẻ Giọng (kiểm lại quyền trong giao dịch, nhật ký trước/sau).
      setDefault: authed.voice.setDefault.handler(({ context, input }) => voice.voiceSetDefault(context, input, (v) => adminVoiceSet(context, { voice: v }))),
    },
    waiting: {
      list: authed.waiting.list.handler(({ context, input }) => waitingList(context, input)),
      count: authed.waiting.count.handler(({ context }) => waitingCount(context)),
    },
    push: {
      config: authed.push.config.handler(({ context }) => pushConfig(context)),
      subscribe: authed.push.subscribe.handler(({ context, input }) => pushSubscribe(context, input)),
      unsubscribe: authed.push.unsubscribe.handler(({ context, input }) => pushUnsubscribe(context, input)),
    },
    notifications: {
      list: authed.notifications.list.handler(({ context, input }) => notificationsList(context, input)),
      unread: authed.notifications.unread.handler(({ context }) => notificationsUnread(context)),
      markRead: authed.notifications.markRead.handler(({ context, input }) => notificationsMarkRead(context, input)),
      watch: authed.notifications.watch.handler(({ context, signal }) => notificationsWatch(context, signal)),
      prefs: authed.notifications.prefs.handler(({ context }) => notificationsPrefs(context)),
      setPref: authed.notifications.setPref.handler(({ context, input }) => notificationsSetPref(context, input)),
      resetPrefs: authed.notifications.resetPrefs.handler(({ context }) => notificationsResetPrefs(context)),
      chatLinks: {
        list: authed.notifications.chatLinks.list.handler(({ context }) => chatLinksList(context)),
        issue: authed.notifications.chatLinks.issue.handler(({ context, input }) => chatLinksIssue(context, input)),
        unlink: authed.notifications.chatLinks.unlink.handler(({ context, input }) => chatLinksUnlink(context, input)),
      },
    },
    today: {
      overview: authed.today.overview.handler(({ context }) => todayOverview(context)),
      badge: authed.today.badge.handler(({ context }) => todayBadge(context)),
      accept: authed.today.accept.handler(({ context, input }) => todayAccept(context, input)),
      dismiss: authed.today.dismiss.handler(({ context, input }) => todayDismiss(context, input)),
      answerExpired: authed.today.answerExpired.handler(({ context, input }) => todayAnswerExpired(context, input)),
      prefs: { get: authed.today.prefs.get.handler(({ context }) => todayPrefsGet(context)), set: authed.today.prefs.set.handler(({ context, input }) => todayPrefsSet(context, input)) },
      watches: {
        list: authed.today.watches.list.handler(({ context }) => watchesList(context)),
        create: authed.today.watches.create.handler(({ context, input }) => watchesCreate(context, input)),
        update: authed.today.watches.update.handler(({ context, input }) => watchesUpdate(context, input)),
        remove: authed.today.watches.remove.handler(({ context, input }) => watchesRemove(context, input)),
      },
      watchItems: { done: authed.today.watchItems.done.handler(({ context, input }) => watchItemDone(context, input)) },
    },
    usage: {
      report: authed.usage.report.handler(async ({ context, input }) => {
        const days = (Date.parse(input.to) - Date.parse(input.from)) / 86_400_000
        if (days < 0 || days > USAGE_MAX_DAYS[input.grain]) throw new ORPCError('BAD_REQUEST', { message: 'Khoảng xem không hợp lệ' })
        const timezone = await viewerTimezone(context)
        const read = async (db: Db | Tx) => {
          const u = schema.usageRecord
          const local = sql`${u.createdAt} at time zone ${timezone}`
          const rows = await db.select({
            period: sql<string>`to_char(date_trunc('${sql.raw(input.grain)}', ${local}), 'YYYY-MM-DD')`,
            botId: u.botId, model: u.model, kind: u.kind,
            inputTokens: sql`sum(${u.inputTokens})::bigint`.mapWith(Number),
            outputTokens: sql`sum(${u.outputTokens})::bigint`.mapWith(Number),
            cacheReadTokens: sql`sum(${u.cacheReadTokens})::bigint`.mapWith(Number),
            cacheWriteTokens: sql`sum(${u.cacheWriteTokens})::bigint`.mapWith(Number),
            calls: sql`count(*)::int`.mapWith(Number),
            units: sql`coalesce(sum(${u.units}), 0)::bigint`.mapWith(Number),
            costUsd: sql`coalesce(sum(${u.costUsd}), 0)`.mapWith(Number),
            unpricedCalls: sql`count(*) filter (where not ${u.priced})::int`.mapWith(Number),
            estimatedCalls: sql`count(*) filter (where ${u.estimated})::int`.mapWith(Number),
          }).from(u).where(and(eq(u.orgId, context.orgId), sql`${local} >= ${input.from}::date`, sql`${local} < ${input.to}::date + interval '1 ${sql.raw(input.grain)}'`))
            .groupBy(sql`1, 2, 3, 4`)
          const seen = new Set(rows.map((r) => r.botId))
          // Bot đã xoá hẳn không trả tên: admin đọc qua systemDb thấy dòng đó, thành viên thì RLS ẩn. Cả hai đều thấy "Bot đã xoá".
          const bots = await db.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot, archivedAt: schema.bot.archivedAt, spaceName: schema.space.name })
            .from(schema.bot).innerJoin(schema.space, eq(schema.space.id, schema.bot.spaceId)).where(and(eq(schema.bot.orgId, context.orgId), isNull(schema.bot.deletedAt)))
          // URL chỉ ra cho người quản lý được nhà cung cấp đó, giống models.list và overview; ai không quản lý thì chỉ có tên.
          const actor = actorOf(context)
          const credentials = (await db.select().from(schema.modelCredential).where(eq(schema.modelCredential.orgId, context.orgId)))
            .map((c) => ({ id: c.id, label: c.label, baseUrl: canManageCredential(c, actor) ? c.baseUrl : null, scope: scopeOf(c), authKind: authKindOf(c) }))
          // NC6: dòng embedding của Kho có bot_id 'kb:<id bộ>' (hay 'kb:try' khi thử tìm): trả tên bộ để màn Usage hiện "Kho kiến thức".
          const kbIds = [...seen].filter((b) => b.startsWith('kb:') && b !== 'kb:try').map((b) => b.slice(3))
          const kb = kbIds.length ? (await db.select({ id: schema.kbCollection.id, name: schema.kbCollection.name, scope: schema.kbCollection.scope }).from(schema.kbCollection)
            .where(and(eq(schema.kbCollection.orgId, context.orgId), inArray(schema.kbCollection.id, kbIds)))).map((c) => ({ id: c.id, name: c.name, org: c.scope === 'org' })) : []
          return { rows, credentials, kb, bots: bots.filter((b) => seen.has(b.id)).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot, spaceName: b.spaceName, archived: !!b.archivedAt })) }
        }
        // Admin xem usage cả công ty, không xem nội dung chat. Thành viên đi qua RLS: chỉ các space mình thuộc về.
        return context.role === 'member'
          ? { scope: 'spaces' as const, timezone, money: await bud.moneyOf(context.deps.systemDb, context.orgId), ...await withTenant(context.deps.appDb, context.tenant, read) }
          : { scope: 'org' as const, timezone, money: await bud.moneyOf(context.deps.systemDb, context.orgId), ...await read(context.deps.systemDb) }
      }),
      month: authed.usage.month.handler(({ context }) => bud.usageMonth(context)),
    },
    models: {
      list: authed.models.list.handler(async ({ context }) => {
        const allow = await personalAllowed(context)
        const actor = actorOf(context)
        const rows = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.modelCredential))
        const owners = await planOwners(context, rows)
        return rows.map((c) => toCredential(c, actor, allow, owners))
      }),
      connect: authed.models.connect.handler(async ({ context, input }) => {
        const scope = input.scope ?? (isAdminRole(context.role) ? 'org' : 'personal')
        if (scope === 'org' && !isAdminRole(context.role)) throw new ORPCError('FORBIDDEN', { message: 'Chỉ admin thêm được nhà cung cấp cho công ty.' })
        if (scope === 'personal' && !(await personalAllowed(context))) throw new ORPCError('FORBIDDEN', { message: PERSONAL_OFF })
        const spaceId = scope === 'personal' ? (await personalSpaceOf(context)).id : null
        const err = await preflight(context.deps.env.modelEgress, input.baseUrl, input.apiKey, input.models[0])
          ?? await rejectedModels(context.deps.env.modelEgress, input.baseUrl, input.apiKey, [...new Set(input.models.slice(1))])
        if (err) throw new ORPCError('BAD_REQUEST', { message: err })
        const id = crypto.randomUUID()
        let row = await withTenant(context.deps.appDb, context.tenant, async (tx) => (await tx.insert(schema.modelCredential).values({
          id, orgId: context.orgId, ownerId: context.user.id, spaceId, label: input.label, baseUrl: input.baseUrl,
          apiKey: seal(context.deps.env.masterKey, input.apiKey, `model_credential:${id}`), models: input.models, visionModels: input.models.filter(guessVision),
          keyHint: input.apiKey.length >= 8 ? input.apiKey.slice(-4) : '', lastCheckAt: new Date(), lastCheckOk: true, toolsOk: {},
        }).returning())[0])
        // Bài thử công cụ cần credential đã có trong DB (khoá giải mã theo id); kết quả ghi theo giờ bắt đầu thử.
        const probeAt = Date.now()
        await saveProbe(context.deps.systemDb, row.id, await probeCredential(context.deps, row), probeAt)
        const fresh = (await context.deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, row.id)))[0]
        if (!fresh) throw new ORPCError('NOT_FOUND')
        row = fresh
        await context.deps.runtime.modelsChanged(context.orgId, spaceId ?? undefined)
        return toCredential(row, actorOf(context), true)
      }),
      probe: authed.models.probe.handler(({ context, input }) => listModels(context.deps.env.modelEgress, input.baseUrl, input.apiKey)),
      available: authed.models.available.handler(async ({ context, input }) => {
        const c = await editableCredential(context, input.credentialId)
        return listModels(context.deps.env.modelEgress, c.baseUrl, input.apiKey ?? open(context.deps.env.masterKey, c.apiKey, `model_credential:${c.id}`))
      }),
      update: authed.models.update.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        const c = await editableCredential(context, input.credentialId)
        const stale = () => new ORPCError('CONFLICT', { message: 'Nhà cung cấp này vừa được sửa ở nơi khác. Quay lại rồi mở sửa lần nữa.' })
        if (c.models.join('\n') !== input.from.join('\n')) throw stale()
        const models = [...new Set(input.models)]
        const added = models.filter((m) => !c.models.includes(m)), removed = c.models.filter((m) => !models.includes(m))
        if (!input.apiKey && !added.length && !removed.length) return toCredential(c, actorOf(context), await personalAllowed(context))
        const usersOf = async (db: Pick<Db, 'select'>) => {
          const affected = await botsUsingModels(db, c, removed)
          const warning = input.detach ? null : removalWarning(affected, await systemRoles(db, c, removed))
          if (warning) throw new ORPCError('PRECONDITION_FAILED', { message: warning })
          return affected
        }
        // Hỏi trước khi gọi ra ngoài: người dùng chưa xác nhận thì chưa đổi và chưa thử gì.
        await usersOf(sys)
        const key = input.apiKey ?? open(context.deps.env.masterKey, c.apiKey, `model_credential:${c.id}`)
        const tested = input.apiKey ? models[0]! : added[0]
        // Model cũ không thử lại: một model hãng đã ngừng không được chặn việc đổi khoá.
        const err = tested ? await preflight(context.deps.env.modelEgress, c.baseUrl, key, tested) ?? await rejectedModels(context.deps.env.modelEgress, c.baseUrl, key, added.filter((m) => m !== tested)) : null
        if (err) throw new ORPCError('BAD_REQUEST', { message: err })
        const saved = await sys.transaction(async (tx) => {
          const [cur] = await tx.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, c.id)).for('update')
          if (!cur) throw new ORPCError('NOT_FOUND')
          if (cur.apiKey !== c.apiKey || cur.models.join('\n') !== c.models.join('\n')) throw stale()
          // Hỏi lại lần nữa: bot có thể vừa chọn model này trong lúc thử khoá.
          const affected = await usersOf(tx)
          const [row] = await tx.update(schema.modelCredential).set({
            models, visionModels: [...cur.visionModels.filter((m) => models.includes(m)), ...added.filter(guessVision)],
            toolsOk: Object.fromEntries(Object.entries(cur.toolsOk).filter(([m]) => models.includes(m))),
            ...(input.apiKey ? { apiKey: seal(context.deps.env.masterKey, input.apiKey, `model_credential:${c.id}`), keyHint: input.apiKey.length >= 8 ? input.apiKey.slice(-4) : '' } : {}),
            ...(tested ? { lastCheckAt: new Date(), lastCheckOk: true } : {}),
          }).where(eq(schema.modelCredential.id, c.id)).returning()
          // Nhà cung cấp riêng: chủ tự sửa nên không cần báo.
          if (c.spaceId === null) for (const x of affected) {
            const th = await ownerThreadOf(tx, x.bot.id)
            const next = x.runsOn ? `${x.bot.name} chạy bằng ${x.runsOn}.` : `${x.bot.name} không còn model nào dùng được, hãy chọn model khác.`
            const m = await appendMessage(tx, context.deps.env.masterKey, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: `Admin đã bỏ ${removed.join(', ')} khỏi nhà cung cấp ${c.label} của công ty. ${next}` }] })
            await appendEvent(tx, context.deps.env.masterKey, { threadId: th.id, event: { type: 'thread.message.created', message: m } })
          }
          return row!
        })
        // Khoá đọc lại ở mỗi lời gọi nên chỉ đổi khoá thì runner không cần biết; danh sách model đổi thì runner đang chạy phải nạp lại.
        // Đã lưu rồi: runtime lỗi không làm hỏng lần sửa, runner mở sau tự đọc cấu hình mới.
        if (added.length || removed.length) await context.deps.runtime.modelsChanged(context.orgId, c.spaceId ?? undefined).catch((e) => console.error(`modelsChanged ${c.id}:`, (e as Error).message))
        if (input.apiKey) await context.deps.runtime.modelChecked(context.orgId, c.id).catch((e) => console.error(`modelChecked ${c.id}:`, (e as Error).message))
        const toProbe = input.apiKey ? models : added
        if (toProbe.length) await probeAndSave(context.deps, saved, toProbe)
        const [fresh] = await sys.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, c.id))
        if (!fresh) throw new ORPCError('NOT_FOUND')
        return toCredential(fresh, actorOf(context), await personalAllowed(context))
      }),
      overview: authed.models.overview.handler(async ({ context }) => {
        const sys = context.deps.systemDb
        const tz = await viewerTimezone(context)
        const monthStart = sql`date_trunc('month', now() at time zone ${tz}) at time zone ${tz}`
        const usage = await sys.select({ model: schema.usageRecord.model, n: sql`sum(${schema.usageRecord.inputTokens}::bigint + ${schema.usageRecord.outputTokens})`.mapWith(Number) })
          .from(schema.usageRecord).where(and(eq(schema.usageRecord.orgId, context.orgId), sql`${schema.usageRecord.createdAt} >= ${monthStart}`)).groupBy(schema.usageRecord.model)
        const allow = await personalAllowed(context)
        const actor = actorOf(context)
        const canManageOrg = isAdminRole(context.role)
        // Admin không thấy bot trong space cá nhân của người khác, nhưng cần biết xoá nhà cung cấp sẽ đụng tới mấy bot và mấy bot mất hết model.
        const orgCreds = await sys.select().from(schema.modelCredential).where(eq(schema.modelCredential.orgId, context.orgId))
        const orgRows = await sys.select().from(schema.botModel).where(eq(schema.botModel.orgId, context.orgId))
        const liveChains = (await sys.select().from(schema.bot).where(and(eq(schema.bot.orgId, context.orgId), isNull(schema.bot.archivedAt))))
          .map((b) => ({ b, chain: chainOf(b, orgRows.filter((r) => r.botId === b.id)) }))
        // Model của chuỗi thuộc loại nào với bot này: dùng được nếu công ty cho (riêng của space bot) hay luôn dùng được (công ty); loại khác, đã xoá, đã gỡ khỏi nhà cung cấp là null.
        const kindOf = (b: { spaceId: string }, e: { credentialId: string | null; modelId: string }) => {
          const c = orgCreds.find((x) => x.id === e.credentialId)
          if (!c?.models.includes(e.modelId)) return null
          return c.spaceId === null ? 'company' : c.spaceId === b.spaceId ? 'personal' : null
        }
        const useOf = (credId: string) => {
          const hit = liveChains.filter((x) => x.chain.some((e) => e.credentialId === credId))
          const left = (x: (typeof hit)[number]) => x.chain.some((e) => {
            const c = e.credentialId === credId ? undefined : orgCreds.find((o) => o.id === e.credentialId)
            return !!c && usableBySpace(c, x.b.spaceId, allow) && c.models.includes(e.modelId)
          })
          return { botCount: hit.length, botsLosingAll: hit.filter((x) => !left(x)).length }
        }
        // Admin chỉ thấy tên, số model, số bot của nhà cung cấp riêng người khác; URL và khoá không ra khỏi đây.
        const others = canManageOrg ? (await sys.select({ c: schema.modelCredential, ownerName: schema.user.name }).from(schema.modelCredential)
          .innerJoin(schema.user, eq(schema.user.id, schema.modelCredential.ownerId))
          .where(and(eq(schema.modelCredential.orgId, context.orgId), isNotNull(schema.modelCredential.spaceId), ne(schema.modelCredential.ownerId, context.user.id))))
          .map(({ c, ownerName }) => ({
            id: c.id, label: c.label, ownerName, modelCount: c.models.length, ...useOf(c.id),
          })) : []
        // Nghỉ cả credential (khoá = id credential) của tổ chức; chỉ ghép vào credential người xem thấy qua RLS bên dưới.
        const restOf = new Map((await readRests(sys, context.orgId)).filter((r) => r.key === r.credentialId).map((r) => [r.key, r]))
        return withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const creds = await tx.select().from(schema.modelCredential).orderBy(schema.modelCredential.createdAt)
          const bots = (await tx.select().from(schema.bot)).filter((b) => !b.archivedAt)
          // Bot có model này ở vị trí dự phòng (không phải model đầu); chỉ đếm bot người xem được thấy.
          const spare = (await tx.select().from(schema.botModel)).reduce((acc, r) => acc.set(r.botId, [...(acc.get(r.botId) ?? []), r]), new Map<string, Array<typeof schema.botModel.$inferSelect>>())
          const fallbacks = bots.flatMap((b) => chainOf(b, spare.get(b.id) ?? []).slice(1).map((e) => ({ ...e, ownerId: b.ownerId })))
          // Tắt nhà cung cấp riêng thì bot nào chuỗi có model riêng mà không còn model công ty dùng được sẽ hết model. Admin đếm cả bot ở space cá nhân của người khác, thành viên chỉ bot mình thấy.
          const visible = new Set(bots.map((b) => b.id))
          const personalOffBots = liveChains.filter((x) => {
            if (!canManageOrg && !visible.has(x.b.id)) return false
            const kinds = x.chain.map((e) => kindOf(x.b, e))
            return kinds.includes('personal') && !kinds.includes('company')
          }).length
          const owners = await planOwners(context, creds)
          return { allowPersonal: allow, canManageOrg, plans: openPlans(context.deps.env), personalOffBots, internalHosts: canManageOrg ? context.deps.env.modelEgress.internalHosts : [], machineAgents: await machineAgents(context, allow, usage), others, credentials: creds.map((c) => {
            const canManage = canManageCredential(c, actor)
            const rest = restOf.get(c.id)
            // "Gần hết" từ 90% khi chưa nghỉ; đã nghỉ thì nhãn hết lượt thay chỗ.
            const nearLimit = !!c.planUsage && !rest && Math.max(c.planUsage.shortPercent, c.planUsage.weekPercent) >= 90
            return {
              id: c.id, label: c.label, baseUrl: canManage ? c.baseUrl : null, keyHint: canManage ? c.keyHint : null, checkedAt: c.lastCheckAt,
              scope: scopeOf(c), active: usableBySpace(c, c.spaceId ?? '', allow), canManage, authKind: authKindOf(c), embeddingModel: c.embeddingModel, planOwnerName: owners.get(c.ownerId) ?? null, planUsage: c.planUsage ?? null, restUntil: rest ? new Date(rest.until) : null, restKind: rest?.kind ?? null, nearLimit, ...(canManage ? useOf(c.id) : { botCount: 0, botsLosingAll: 0 }),
              status: (c.lastCheckOk === null ? 'unknown' : c.lastCheckOk ? 'ok' : 'down') as 'ok' | 'down' | 'unknown',
              models: c.models.map((m) => ({
                id: m,
                tools: typeof freshTools(c.toolsOk)[m] === 'boolean' ? freshTools(c.toolsOk)[m]! : null,
                tokensThisMonth: canManage ? usage.find((u) => u.model === `${c.id}/${m}`)?.n ?? 0 : 0,
                fallbackBotCount: fallbacks.filter((f) => f.credentialId === c.id && f.modelId === m && (canManage || f.ownerId === context.user.id)).length,
                bots: bots.filter((b) => b.modelProvider === c.id && b.modelId === m && (canManage || b.ownerId === context.user.id)).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot })),
              })),
            }
          }) }
        })
      }),
      check: authed.models.check.handler(async ({ context, input }) => {
        const [c] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, input.credentialId)))
        if (!c) throw new ORPCError('NOT_FOUND')
        if (!canManageCredential(c, actorOf(context))) throw new ORPCError('FORBIDDEN')
        const plan = planOf(c.authKind)
        const err = plan ? await checkPlan(context, plan, c) : await preflight(context.deps.env.modelEgress, c.baseUrl, open(context.deps.env.masterKey, c.apiKey, `model_credential:${c.id}`), c.models[0])
        // Kiểm thành công thì thử lại công cụ mọi model (cả gói); lỗi thì giữ kết quả cũ còn hạn.
        await context.deps.systemDb.update(schema.modelCredential).set({ lastCheckAt: new Date(), lastCheckOk: !err }).where(eq(schema.modelCredential.id, c.id))
        const tools = err ? Object.fromEntries(Object.entries(freshTools(c.toolsOk)).filter(([m]) => c.models.includes(m))) : await probeAndSave(context.deps, c)
        // Kết quả kiểm tra đã lưu: không xoá được nghỉ thì model tự thử lại khi hết giờ, không làm hỏng lần kiểm tra.
        if (!err) try { await context.deps.runtime.modelChecked(context.orgId, c.id) } catch (e) { console.error(`modelChecked ${c.id}:`, (e as Error).message) }
        return { ok: !err, message: err, tools }
      }),
      setEmbedding: authed.models.setEmbedding.handler(async ({ context, input }) => {
        const [c] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, input.credentialId)))
        if (!c) throw new ORPCError('NOT_FOUND')
        if (!canManageCredential(c, actorOf(context))) throw new ORPCError('FORBIDDEN')
        const model = input.embeddingModel?.trim() || null
        if (model && c.authKind !== 'api_key') throw new ORPCError('BAD_REQUEST', { message: 'Khoá này không dùng được cho embedding' })
        await admKb.setCredentialEmbedding(context, c, model)
        return { ok: true as const }
      }),
      remove: authed.models.remove.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        const [c] = await sys.select().from(schema.modelCredential).where(and(eq(schema.modelCredential.id, input.credentialId), eq(schema.modelCredential.orgId, context.orgId)))
        const actor = actorOf(context)
        const someoneElse = !!c && c.spaceId !== null && c.ownerId !== context.user.id
        // Thành viên không biết nhà cung cấp riêng của người khác tồn tại.
        if (!c || (someoneElse && !isAdminRole(context.role))) throw new ORPCError('NOT_FOUND')
        if (!canRemoveCredential(c, actor)) throw new ORPCError('FORBIDDEN')
        await sys.transaction(async (tx) => {
          // Gỡ trước rồi mới kiểm: báo lỗi ở dưới thì transaction huỷ, chuỗi về như cũ.
          const affected = await detachCredential(tx, c)
          // Bot đã lưu trữ không chặn xoá (màn Models không liệt kê chúng) và không ai cần được báo, nhưng vẫn gỡ model để không còn trỏ vào dòng đã xoá.
          const live = affected.filter((x) => !x.bot.archivedAt)
          // Admin xử lý sự cố thì không đòi đổi model trước: bot của chủ chạy bằng model còn lại, hết model thì báo lỗi cho tới khi chọn model khác, và chủ được báo.
          // Nhà cung cấp công ty cũng vậy, nhưng chỉ khi admin đã xác nhận, vì bot nằm ở space admin không thấy.
          const detach = someoneElse || (c.spaceId === null && input.detach === true)
          if (!detach && c.spaceId === null && live.length) {
            throw new ORPCError('PRECONDITION_FAILED', { message: `Còn ${live.length} bot có model của ${c.label} trong chuỗi. Xác nhận để gỡ khỏi các bot này, chủ bot sẽ được báo.` })
          }
          // Chủ tự xoá nhà cung cấp riêng: model đầu đang dùng thì phải đổi trước; chỉ nằm ở dự phòng thì xoá được, dòng thành Không khả dụng.
          const heads = live.filter((x) => x.bot.modelProvider === c.id)
          if (!detach && heads.length) throw new ORPCError('PRECONDITION_FAILED', { message: `Còn ${heads.length} bot đang dùng model của ${c.label}. Đổi model cho các bot đó trước.` })
          const noticeOf = (x: (typeof live)[number]) => x.runsOn ? `${x.bot.name} chạy tiếp bằng ${x.runsOn}.` : `${x.bot.name} không còn model nào dùng được, hãy chọn model khác.`
          const post = async (threadId: string, text: string) => {
            const m = await appendMessage(tx, context.deps.env.masterKey, { threadId, role: 'bot', blocks: [{ type: 'text', text }] })
            await appendEvent(tx, context.deps.env.masterKey, { threadId, event: { type: 'thread.message.created', message: m } })
          }
          if (someoneElse) {
            const [sp] = await tx.select().from(schema.space).where(eq(schema.space.id, c.spaceId!))
            const [first] = await tx.select().from(schema.bot).where(eq(schema.bot.spaceId, sp.id)).orderBy(schema.bot.createdAt).limit(1)
            // Báo chủ nhà cung cấp ở thread chủ bot của bot đầu trong space cá nhân (chủ space là chủ nhà cung cấp).
            const th = first ? await ownerThreadOf(tx, first.id) : null
            if (th) await post(th.id, [`Admin đã xoá nhà cung cấp ${c.label} của bạn.`, ...live.map(noticeOf)].join(' '))
          } else if (detach) {
            // Mỗi bot báo ngay trong cuộc trò chuyện của chính nó: chủ bot mở bot là thấy.
            for (const x of live) {
              // Tin hệ thống chỉ chủ bot cần biết: vào thread chủ bot, không vào thread riêng của người khác.
              const th = await ownerThreadOf(tx, x.bot.id)
              await post(th.id, `Admin đã xoá nhà cung cấp ${c.label} của công ty. ${noticeOf(x)}`)
            }
          }
          await tx.delete(schema.modelCredential).where(eq(schema.modelCredential.id, c.id))
        })
        await context.deps.runtime.modelsChanged(context.orgId, c.spaceId ?? undefined)
        return { ok: true as const }
      }),
      machineAgentLogin: authed.models.machineAgentLogin.handler(async ({ context, input }) => {
        if (!(await ownMachine(context, input.computerId))) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy máy' })
        return onComputer<{ verificationUrl: string; userCode: string }>(context, 'agent-login', { computerId: input.computerId, agent: input.agent })
      }),
      machineAgentLoginCancel: authed.models.machineAgentLoginCancel.handler(async ({ context, input }) => {
        if (!(await ownMachine(context, input.computerId))) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy máy' })
        await onComputer(context, 'agent-login-cancel', { computerId: input.computerId, agent: input.agent })
        return { ok: true as const }
      }),
      machineAgentRefresh: authed.models.machineAgentRefresh.handler(async ({ context, input }) => {
        if (!(await ownMachine(context, input.computerId))) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy máy' })
        await onComputer(context, 'agent-refresh', { computerId: input.computerId })
        return { ok: true as const }
      }),
      planBegin: authed.models.planBegin.handler(({ context, input }) => planBegin(context, input)),
      planPoll: authed.models.planPoll.handler(({ context, input }) => planPoll(context, input)),
      planCancel: authed.models.planCancel.handler(({ context, input }) => planCancel(context, input)),
      planFinish: authed.models.planFinish.handler(async ({ context, input }) => {
        if (input.scope === 'org' && !isAdminRole(context.role)) throw new ORPCError('FORBIDDEN', { message: 'Chỉ admin thêm được cho cả công ty.' })
        if (input.scope === 'personal' && !(await personalAllowed(context))) throw new ORPCError('FORBIDDEN', { message: PERSONAL_OFF })
        const spaceId = input.scope === 'personal' ? (await personalSpaceOf(context)).id : null
        const finished = await planFinish(context, input, spaceId)
        const { scopeChanged } = finished
        const probeAt = Date.now()
        await saveProbe(context.deps.systemDb, finished.row.id, await probeCredential(context.deps, finished.row), probeAt)
        const row = (await context.deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, finished.row.id)))[0]
        if (!row) throw new ORPCError('NOT_FOUND')
        await context.deps.runtime.modelsChanged(context.orgId, scopeChanged ? undefined : spaceId ?? undefined)
        // Đăng nhập lại thì hết nghỉ: xoá dòng model_rest của credential. Runtime lỗi không làm hỏng lần đăng nhập đã lưu.
        await context.deps.runtime.modelChecked(context.orgId, row.id).catch((e) => console.error(`modelChecked ${row.id}:`, (e as Error).message))
        return toCredential(row, actorOf(context), true, await planOwners(context, [row]))
      }),
      setPersonalPolicy: authed.models.setPersonalPolicy.handler(async ({ context, input }) => {
        if (!isAdminRole(context.role)) throw new ORPCError('FORBIDDEN')
        await context.deps.systemDb.update(schema.organization).set({ allowPersonalProviders: input.allow }).where(eq(schema.organization.id, context.orgId))
        await context.deps.runtime.modelsChanged(context.orgId)
        return { ok: true as const }
      }),
    },
    threads: {
      fork: authed.threads.fork.handler(({ context, input }) => forkThread(context, input.botId, input.messageId)),
      editDraft: authed.threads.editDraft.handler(({ context, input }) => editDraft(context, input)),
      search: authed.threads.search.handler(({ context, input, signal }) => searchChat(context, input, signal)),
      shares: {
        list: authed.threads.shares.list.handler(({ context, input }) => listChatShares(context, input.botId)),
        create: authed.threads.shares.create.handler(({ context, input }) => createChatShare(context, input)),
        preview: authed.threads.shares.preview.handler(({ context, input }) => previewChatShare(context, input)),
        revoke: authed.threads.shares.revoke.handler(({ context, input }) => revokeChatShare(context, input.id)),
      },
      runCosts: authed.threads.runCosts.handler(async ({ context, input }) => {
        // Qua RLS của run (mức space), thêm kiểm như threads.history: thread riêng của người khác chỉ chủ bot hay quản trị space xem được.
        const rows = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          if (!input.runIds.length) return []
          const [th] = await tx.select().from(schema.thread).where(eq(schema.thread.id, input.threadId))
          if (!th) return []
          if (th.userId && th.userId !== context.user.id) {
            const [b] = th.botId ? await tx.select().from(schema.bot).where(eq(schema.bot.id, th.botId)) : []
            if (!b || !(await canViewOthers(context, b)) || hiddenFromOwner(th, b, context.user.id)) return []
          }
          return tx.select({ runId: schema.run.id, cost: schema.run.cost }).from(schema.run).where(and(eq(schema.run.threadId, input.threadId), inArray(schema.run.id, input.runIds.slice(0, 200))))
        })
        return { costs: rows.flatMap((r) => (r.cost ? [{ runId: r.runId, cost: r.cost }] : [])), money: await bud.moneyOf(context.deps.systemDb, context.orgId) }
      }),
      history: authed.threads.history.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const { thread: th, readOnly, person } = input.workThreadId !== undefined
            ? { thread: await ownWorkThread(tx, context, input.botId, input.workThreadId, [input.sealedThreadId, input.apiThreadId, input.testThreadId, input.userId !== context.user.id && input.userId]), readOnly: false, person: { id: context.user.id, name: context.user.name } }
            : input.sealedThreadId !== undefined
            ? { thread: await ownSealedThread(tx, context, input.botId, input.sealedThreadId, [input.apiThreadId, input.testThreadId, input.userId !== context.user.id && input.userId]), readOnly: false, person: { id: context.user.id, name: context.user.name } }
            : input.apiThreadId
            ? { thread: await ownApiThread(tx, context, input.botId, input.apiThreadId), readOnly: false, person: { id: context.user.id, name: context.user.name } }
            : input.testThreadId
            ? { thread: await testThreadOf(tx, input.botId, input.testThreadId), readOnly: false, person: { id: context.user.id, name: context.user.name } }
            : await viewThread(context, tx, input.botId, input.userId)
          const messages = await listMessages(tx, context.deps.env.masterKey, { threadId: th.id, beforeSeq: input.beforeSeq, aroundSeq: input.aroundSeq, limit: input.limit })
          const [run] = await tx.select().from(schema.run).where(and(eq(schema.run.threadId, th.id), inArray(schema.run.status, ['queued', 'running']))).orderBy(desc(schema.run.createdAt)).limit(1)
          const active = run ? { runId: run.id, draft: await draftOfRun(tx, context.deps.env.masterKey, th.id, run.id) } : null
          return { threadId: th.id, eventSeq: Number(th.nextEventSeq) - 1, messages: await rat.withMyRatings(context, tx, th.spaceId, messages), active, readOnly, person, ...(input.workThreadId === undefined ? {} : { work: await issueWork.workOfThread(context, th.id) }) }
        })),
      send: authed.threads.send.handler(async ({ context, input }) => { const r = await sendMessage(context, input); return { messageId: r.messageId, runId: r.runId, mode: r.mode } }),
      stop: authed.threads.stop.handler(({ context, input }) => stopThread(context, input.botId, null, input.testThreadId ?? null, input.sealedThreadId, input.workThreadId)),
      sealed: {
        get: authed.threads.sealed.get.handler(({ context, input }) => withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const th = await sealedThreadOf(tx, { botId: input.botId, userId: context.user.id })
          return th ? { threadId: th.id, expiresAt: await sealedExpiresAt(tx, th) } : null
        })),
        open: authed.threads.sealed.open.handler(async ({ context, input }) => {
          // Quyền kiểm bằng RLS của người mở; RLS không cho aris_app tạo thread mật nên tạo bằng kết nối hệ thống.
          const b = await withTenant(context.deps.appDb, context.tenant, (tx) => sendableBot(tx, context, input.botId))
          if (b.engine === 'agent') throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI trên máy không có trò chuyện mật.' })
          return context.deps.systemDb.transaction(async (tx) => {
            const th = await openSealedThread(tx, { botId: b.id, userId: context.user.id })
            return { threadId: th.id, expiresAt: await sealedExpiresAt(tx, th) }
          })
        }),
        remove: authed.threads.sealed.remove.handler(async ({ context, input }) => {
          await withTenant(context.deps.appDb, context.tenant, (tx) => ownSealedThread(tx, context, input.botId, input.threadId))
          // Runtime dừng phiên rồi mới xoá. 'not_found': cuộc vừa được xoá bởi lần bấm khác hay vòng quét.
          const r = await context.deps.runtime.sealedPurge(input.threadId).catch((e: unknown) => { console.error('xoá cuộc mật:', (e as Error).name); return null })
          if (r?.result !== 'deleted' && r?.result !== 'not_found') throw new ORPCError('CONFLICT', { message: 'Chưa xoá được, thử lại sau ít giây.' })
          return { ok: true as const }
        }),
      },
      newSession: authed.threads.newSession.handler(({ context, input }) => newSession(context, input.botId, input.apiThreadId ?? null)),
      prewarm: authed.threads.prewarm.handler(({ context, input }) => prewarm(context, input.botId)),
      context: authed.threads.context.handler(({ context, input }) => threadContext(context, input.botId, input.apiThreadId ?? null)),
      skipModel: authed.threads.skipModel.handler(async ({ context, input }) => {
        const runId = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.botId))
          if (!b) throw new ORPCError('NOT_FOUND')
          const th = await ownThread(tx, context, b.id)
          // Có runId thì chỉ đổi đúng lượt đó (còn running, thuộc thread riêng này); không có thì giữ cách cũ: lượt running của thread.
          const [active] = await tx.select({ id: schema.run.id }).from(schema.run).where(and(eq(schema.run.threadId, th.id), eq(schema.run.status, 'running'), ...(input.runId ? [eq(schema.run.id, input.runId)] : [])))
          return active?.id ?? null
        })
        if (!runId) return { skipped: false }
        return context.deps.runtime.skipModel(runId)
      }),
      markRead: authed.threads.markRead.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.botId))
          if (!b) throw new ORPCError('NOT_FOUND')
          await tx.insert(schema.botUserState).values({ userId: context.user.id, botId: b.id, orgId: b.orgId, spaceId: b.spaceId, lastReadSeq: input.seq })
            .onConflictDoUpdate({ target: [schema.botUserState.userId, schema.botUserState.botId], set: { lastReadSeq: sql`greatest(${schema.botUserState.lastReadSeq}, ${input.seq})` } })
          return { ok: true as const }
        })),
      react: authed.threads.react.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [b] = await tx.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.id, input.botId))
          if (!b) throw new ORPCError('NOT_FOUND')
          const th = await ownThread(tx, context, b.id)
          const [m] = await tx.select({ id: schema.message.id }).from(schema.message).where(and(eq(schema.message.threadId, th.id), eq(schema.message.id, input.messageId)))
          if (!m) throw new ORPCError('NOT_FOUND')
          const reactions = await toggleReaction(tx, { messageId: m.id, userId: context.user.id, emoji: input.emoji, on: input.on })
          await appendEvent(tx, context.deps.env.masterKey, { threadId: th.id, event: { type: 'message.reactions', messageId: m.id, reactions } })
          return { reactions }
        })),
      rate: authed.threads.rate.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          // Ai đọc được thread thì chấm được (người xem hợp lệ cũng chấm cho riêng mình).
          const { thread: th } = await viewThread(context, tx, input.botId, input.userId)
          return rat.rateInThread(context, tx, th, input)
        })),
      subscribe: authed.threads.subscribe.handler(async function* ({ context, input, signal }) {
        const threadId = await withTenant(context.deps.appDb, context.tenant, async (tx) => (input.workThreadId !== undefined ? await ownWorkThread(tx, context, input.botId, input.workThreadId, [input.sealedThreadId, input.apiThreadId, input.testThreadId, input.userId !== context.user.id && input.userId]) : input.sealedThreadId !== undefined ? await ownSealedThread(tx, context, input.botId, input.sealedThreadId, [input.apiThreadId, input.testThreadId, input.userId !== context.user.id && input.userId]) : input.apiThreadId ? await ownApiThread(tx, context, input.botId, input.apiThreadId) : input.testThreadId ? await testThreadOf(tx, input.botId, input.testThreadId) : (await viewThread(context, tx, input.botId, input.userId)).thread).id)
        yield* threadEvents(context, threadId, input.afterSeq, signal)
      }),
      apiList: authed.threads.apiList.handler(({ context, input }) => withTenant(context.deps.appDb, context.tenant, async (tx) => {
        const T = schema.thread, R = schema.run
        const rows = await tx.select().from(T).where(and(eq(T.botId, input.botId), eq(T.kind, 'api'), eq(T.userId, context.user.id))).orderBy(desc(T.createdAt)).limit(50)
        const out = []
        for (const th of rows) {
          const [first] = await tx.select({ seq: schema.message.seq }).from(schema.message).where(and(eq(schema.message.threadId, th.id), eq(schema.message.role, 'user'))).orderBy(schema.message.seq).limit(1)
          const firstMsg = first ? (await listMessages(tx, context.deps.env.masterKey, { threadId: th.id, beforeSeq: first.seq + 1, limit: 1 }))[0] : undefined
          const [last] = await tx.select({ status: R.status, apiKeyId: R.apiKeyId, at: R.createdAt }).from(R).where(eq(R.threadId, th.id)).orderBy(desc(R.createdAt)).limit(1)
          const [k] = last?.apiKeyId ? await context.deps.systemDb.select({ prefix: schema.apiKey.prefix }).from(schema.apiKey).where(eq(schema.apiKey.id, last.apiKeyId)) : []
          const text = firstMsg?.blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join(' ') ?? ''
          out.push({ threadId: th.id, title: text.slice(0, 80) || 'Hội thoại API', at: last?.at ?? th.createdAt, keyPrefix: k?.prefix ?? null, status: last?.status ?? null })
        }
        return out
      })),
      people: authed.threads.people.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [b] = await tx.select().from(schema.bot).where(eq(schema.bot.id, input.botId))
          if (!b) throw new ORPCError('NOT_FOUND')
          if (!(await canViewOthers(context, b))) return { canView: false, people: [] }
          const ids = [...new Set((await threadPeople(tx, b.id)).map((p) => p.userId))].filter((id) => id !== context.user.id)
          const names = new Map(ids.length ? (await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, ids))).map((u) => [u.id, u.name]) : [])
          const people = []
          for (const userId of ids) {
            const th = await botThreadOf(tx, { botId: b.id, userId })
            if (!th || hiddenFromOwner(th, b, context.user.id)) continue
            const [m] = await tx.select({ n: count(), at: max(schema.message.createdAt) }).from(schema.message).where(eq(schema.message.threadId, th.id))
            const waiting = (await waitingCardsOfThread(tx, context.deps.env.masterKey, b.spaceId, th.id)).length
            people.push({ userId, name: names.get(userId) ?? 'Người đã rời', messages: m?.n ?? 0, lastAt: m?.at ?? null, waiting })
          }
          // Tin cuối mới nhất trước; thread chưa có tin xếp cuối.
          people.sort((x, y) => (y.lastAt?.getTime() ?? 0) - (x.lastAt?.getTime() ?? 0))
          return { canView: true, people }
        })),
    },

    groups: {
      list: authed.groups.list.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const rows = await tx.select().from(schema.botGroup).where(and(eq(schema.botGroup.spaceId, input.spaceId), isNull(schema.botGroup.archivedAt))).orderBy(schema.botGroup.createdAt)
          const admin = rows.length ? await isSpaceAdmin(context, input.spaceId) : false
          return groupSummaries(context, tx, rows, { admin })
        })),
      get: authed.groups.get.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => groupSummary(context, tx, await loadGroup(tx, input.id)))),
      create: authed.groups.create.handler(async ({ context, input }) => {
        await spaceRole(context, input.spaceId)
        await needBotsControl(context, input.botIds)
        return withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const { groupId } = await createGroup(tx, { orgId: context.orgId, spaceId: input.spaceId, name: input.name, createdBy: context.user.id, botIds: input.botIds }).catch(groupError)
          return groupSummary(context, tx, await loadGroup(tx, groupId))
        })
      }),
      update: authed.groups.update.handler(async ({ context, input }) => {
        await withTenant(context.deps.appDb, context.tenant, (tx) => loadGroup(tx, input.id))
        // Thêm hay gỡ bot đều là quyền trên bot đó. Đổi tên, đổi bot chính thì thành viên space thấy nhóm làm được.
        await needBotsControl(context, [...(input.addBotIds ?? []), ...(input.removeBotIds ?? [])])
        if (input.autoReply) await needBotsControl(context, [input.autoReply.botId], 'đổi Tự trả lời')
        const out = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const g = await loadGroup(tx, input.id)
          const ch = await updateGroup(tx, { groupId: input.id, name: input.name, mainBotId: input.mainBotId, addBotIds: input.addBotIds, removeBotIds: input.removeBotIds, autoReply: input.autoReply }).catch(groupError)
          // Lượt chưa chạy của bot rời huỷ ngay ở đây: không phụ thuộc runtime có nhận lời báo đổi nhóm hay không.
          await cancelPending(tx, context.deps.env.masterKey, g.threadId, ch.removed)
          return { removed: ch.removed, summary: await groupSummary(context, tx, await loadGroup(tx, input.id)) }
        })
        // Đã lưu: runtime đọc lại thông tin nhóm và dừng phiên của bot rời. Runtime không trả lời thì ghi log, không làm hỏng lần sửa.
        try { await context.deps.runtime.internal('groups/changed', { threadId: out.summary.threadId, removed: out.removed }) } catch (e) { console.error(`nhóm ${input.id} đổi:`, (e as Error).message) }
        return out.summary
      }),
      history: authed.groups.history.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const master = context.deps.env.masterKey
          const g = await loadGroup(tx, input.id)
          const [th] = await tx.select().from(schema.thread).where(eq(schema.thread.id, g.threadId))
          if (!th) throw new ORPCError('NOT_FOUND')
          const messages = await listMessages(tx, master, { threadId: th.id, beforeSeq: input.beforeSeq, aroundSeq: input.aroundSeq, limit: input.limit })
          const runIds = [...new Set(messages.flatMap((m) => (m.runId ? [m.runId] : [])))]
          // Tên người gửi đọc bằng systemDb như planOwners: thành viên không đọc được tên qua RLS. Id lấy từ tin người gọi đã thấy được.
          const authorIds = [...new Set(messages.flatMap((m) => (m.authorId ? [m.authorId] : [])))]
          const people = authorIds.length ? await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, authorIds)) : []
          const owners = runIds.length ? await tx.select({ id: schema.run.id, botId: schema.run.botId }).from(schema.run).where(inArray(schema.run.id, runIds)) : []
          // Bot đã xoá hẳn bị RLS ẩn nên đọc bằng systemDb, như people: chỉ các id lấy từ lượt người gọi đã thấy được.
          const ownerBots = [...new Set(owners.map((r) => r.botId))]
          const deleted = ownerBots.length ? await context.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot).where(and(inArray(schema.bot.id, ownerBots), isNotNull(schema.bot.deletedAt))) : []
          // Lượt waiting chưa có chữ nên không vào active.
          const runs = await tx.select().from(schema.run).where(and(eq(schema.run.threadId, th.id), inArray(schema.run.status, ['queued', 'running']))).orderBy(schema.run.createdAt)
          const active = []
          for (const r of runs) active.push({ runId: r.id, botId: r.botId, draft: await draftOfRun(tx, master, th.id, r.id) })
          const routes = await groupRoutesOf(tx, messages.filter((m) => m.role === 'user').map((m) => m.id))
          const routedRuns = routes.flatMap((r) => r.runIds)
          const skippedRuns = routedRuns.length ? (await tx.select({ id: schema.run.id }).from(schema.run).where(and(inArray(schema.run.id, routedRuns), eq(schema.run.skipped, true)))).map((r) => r.id) : []
          return { threadId: th.id, eventSeq: Number(th.nextEventSeq) - 1, routes, skippedRuns, messages: await rat.withMyRatings(context, tx, th.spaceId, messages), runBots: Object.fromEntries(owners.map((r) => [r.id, r.botId])), people: Object.fromEntries(people.map((u) => [u.id, u.name])), active, deletedBots: deleted.map((b) => b.id) }
        })),
      send: authed.groups.send.handler(async ({ context, input }) => {
        const master = context.deps.env.masterKey
        const out = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const g = await loadGroup(tx, input.id, { lock: true })
          const [dup] = await tx.select().from(schema.message).where(and(eq(schema.message.threadId, g.threadId), eq(schema.message.clientNonce, input.clientNonce)))
          if (dup) {
            const [rt] = await tx.select().from(schema.groupRoute).where(eq(schema.groupRoute.messageId, dup.id))
            const route: GroupRouteT = { messageId: dup.id, status: rt?.status ?? 'decided', reason: rt?.reason ?? 'needs_model', botIds: rt?.selectedBotIds ?? [], runIds: rt?.runIds ?? [] }
            return { threadId: g.threadId, messageId: dup.id, seq: dup.seq, wakes: [] as GroupWake[], route, defer: false }
          }
          const members = await groupMemberRows(context, tx, g.id)
          let replyTo: GroupWakeInput['replyTo'] = null
          if (input.replyToId) {
            const [t] = await listMessagesById(tx, master, g.threadId, input.replyToId)
            if (!t) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy tin được trả lời' })
            if (t.role === 'user' && t.authorId) replyTo = { userId: t.authorId }
            if (t.role === 'bot' && t.runId) {
              const [rb] = await tx.select({ botId: schema.run.botId }).from(schema.run).where(eq(schema.run.id, t.runId))
              if (rb) replyTo = { botId: rb.botId }
            }
          }
          const asker = { threadId: g.threadId, userId: context.user.id, hasOpenQuestion: (runId: string) => hasOpenCardOfRun(context.deps.systemDb, runId, 'ask') }
          const d = decideGroupWake({
            text: input.text, members, people: await spacePeople(context, g.spaceId), meId: context.user.id, replyTo,
            floor: await groupFloor(tx, master, asker), askingBotIds: await askingBots(tx, asker),
          })
          const helper = d.kind === 'model' && await helperUsable(context.deps.systemDb, g.orgId, g.spaceId)
          // Có Model phụ thì tin không gọi ai, hay gọi từ hai bot, chờ runtime chọn bot.
          const defer = helper
          const status = defer ? 'pending' as const : 'decided' as const
          const plan = defer ? { botIds: [], direct: false, mayPass: true, note: d.note, stage: null } : wakePlanOf(d, members, g.mainBotId)
          const wakes: GroupWake[] = [], cardWaits: string[] = []
          for (const botId of plan.botIds) {
            const { waitsCard, ...wake } = await openWake(tx, {
              orgId: g.orgId, spaceId: g.spaceId, threadId: g.threadId, botId, userId: context.user.id, direct: plan.direct, mayPass: plan.mayPass,
              // Thẻ của người khác bị RLS ẩn nên hỏi bằng systemDb.
              hasOpenCard: (runId) => hasOpenCardOfRun(context.deps.systemDb, runId),
            })
            wakes.push(wake)
            if (waitsCard) cardWaits.push(members.find((m) => m.botId === botId)!.name)
          }
          // Một tin có thể đánh thức nhiều lượt nhưng message.run_id chỉ có một: gắn lượt đầu. Tin của người không tính nhiễm nên run_id ở đây chỉ để hiển thị.
          const msg = await appendMessage(tx, master, { threadId: g.threadId, role: 'user', blocks: [{ type: 'text', text: input.text }], runId: wakes[0]?.runId, authorId: context.user.id, clientNonce: input.clientNonce, replyToId: input.replyToId })
          await appendEvent(tx, master, { threadId: g.threadId, runId: wakes[0]?.runId, event: { type: 'thread.message.created', message: msg } })
          const runIds = wakes.map((w) => w.runId)
          await addGroupRoute(tx, { messageId: msg.id, status, stage: plan.stage, reason: d.reason, errorCode: d.kind === 'model' && !helper ? 'no_helper' : null, candidateBotIds: d.kind === 'model' ? d.candidateIds : [], selectedBotIds: plan.botIds, runIds })
          const route: GroupRouteT = { messageId: msg.id, status, reason: d.reason, botIds: plan.botIds, runIds }
          await appendEvent(tx, master, { threadId: g.threadId, event: { type: 'group.routed', route } })
          const note = withCardWaitNote(plan.note, cardWaits)
          if (note) {
            const m = await appendMessage(tx, master, { threadId: g.threadId, role: 'system', blocks: [{ type: 'text', text: note }] })
            await appendEvent(tx, master, { threadId: g.threadId, event: { type: 'thread.message.created', message: m } })
          }
          return { threadId: g.threadId, messageId: msg.id, seq: msg.seq, wakes, route, defer }
        })
        // Gọi đúng một lần, lỗi cũng không gọi lại: runtime chỉ chống trùng lúc khởi động. Lượt chưa được đánh thức nằm ở waiting và runtime tự nối lại khi khởi động.
        if (out.wakes.length) {
          try { await context.deps.runtime.internal('groups/wake', { threadId: out.threadId, seq: out.seq, wakes: out.wakes }) } catch (e) {
            console.error(`đánh thức nhóm ${input.id}:`, (e as Error).message)
            // Lượt steer đã chạy sẵn, không cần xử lý. Lượt mới để waiting thì kẹt: mọi tin sau cho bot đó ra 'none'.
            await failUnwoken(context, out.threadId, out.wakes.filter((w) => w.mode === 'new').map((w) => w.runId))
          }
        }
        // Lỗi thì thôi: dòng pending còn trong DB, vòng quét của runtime sẽ nhặt.
        if (out.defer) await context.deps.runtime.internal('groups/route', { messageId: out.messageId }).catch((e: Error) => console.error(`chọn bot cho nhóm ${input.id}:`, e.message))
        return { messageId: out.messageId, wakes: out.wakes, route: out.route }
      }),
      stop: authed.groups.stop.handler(async ({ context, input }) => {
        const master = context.deps.env.masterKey
        const r = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          // Khoá nhóm như groups.send: tin gửi cùng lúc đứng hẳn trước hay hẳn sau mốc dừng.
          const g = await loadGroup(tx, input.id, { lock: true })
          const routes = input.botId ? [] : await cancelGroupRoutes(tx, g.threadId)
          // Nút Dừng của từng bot chỉ có ở bot trong nhóm: botId khác không được chạm phiên nào ở runtime.
          if (input.botId && !(await groupMembers(tx, g.id)).some((m) => m.botId === input.botId)) throw new ORPCError('NOT_FOUND', { message: 'Bot không ở trong nhóm này' })
          const run = schema.run
          // Như stopThread: khoá mọi lượt còn mở rồi mới quyết định, vì runtime đổi trạng thái lượt bất cứ lúc nào.
          // `runIds` cũng là mốc của lần Dừng, lấy trước khi huỷ gì: lượt `queued` ở DB có thể đã ở trong runner.
          const open = await tx.select({ id: run.id, status: run.status }).from(run).where(and(eq(run.threadId, g.threadId), input.botId ? eq(run.botId, input.botId) : undefined, inArray(run.status, ['waiting', 'queued', 'running', 'parked'])))
            .orderBy(run.id).for('no key update')
          // Lượt API không tự huỷ thì ghi dấu Dừng ngay (tin gửi liền sau không lái vào). Trước mọi sự kiện, vì ghi sự kiện khoá thread.
          const left = open.filter((x) => x.status === 'running' || x.status === 'parked').map((x) => x.id)
          for (const m of await groupMembers(tx, g.id)) if (!input.botId || m.botId === input.botId) await markRunStopped(tx, { threadId: g.threadId, botId: m.botId, runIds: left })
          // Runtime chỉ dừng phiên đang chạy: lượt chưa chạy (waiting, queued) huỷ ở đây, cùng transaction với sự kiện cho màn hình.
          const cancelled = await cancelPending(tx, master, g.threadId, input.botId ? [input.botId] : undefined)
          // Sau cancelPending: ghi sự kiện khoá thread, mà nơi khác khoá lượt trước rồi mới tới thread.
          for (const route of routes) await appendEvent(tx, master, { threadId: g.threadId, event: { type: 'group.routed', route } })
          return { threadId: g.threadId, cancelled: cancelled.length, running: left.length > 0, runIds: open.map((x) => x.id) }
        })
        // Không có lượt nào vẫn báo runtime: subagent của lượt đã xong có thể còn chạy.
        const live = await context.deps.runtime.internal<{ liveSubagents: number; failedStale: number }>('groups/stop', { threadId: r.threadId, botId: input.botId, runIds: r.runIds }).catch((e: unknown) => {
          if (r.running) return rpcError(e)
          console.error(`dừng nhóm ${input.id}:`, (e as Error).message)
          return { liveSubagents: 0, failedStale: 0 }
        })
        return { stopped: r.cancelled > 0 || r.running || live.liveSubagents > 0 || live.failedStale > 0 }
      }),
      skipModel: authed.groups.skipModel.handler(async ({ context, input }) => {
        const found = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          // Nhóm người gọi không thấy (RLS) hay đã lưu trữ: NOT_FOUND như các thao tác khác của nhóm.
          const g = await loadGroup(tx, input.groupId)
          const [run] = await tx.select({ id: schema.run.id, botId: schema.run.botId }).from(schema.run)
            .where(and(eq(schema.run.id, input.runId), eq(schema.run.threadId, g.threadId), eq(schema.run.status, 'running')))
          return run ?? null
        })
        // Lượt đã xong, hay không thuộc thread nhóm này: không có gì để đổi, không gọi runtime.
        if (!found) return { skipped: false }
        // Đổi model là quyền trên bot của lượt đó (như Dừng ở chat riêng): chủ bot hoặc quản trị space.
        if (!(await botAccess(context, found.botId)).canControl) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để đổi AI của bot này' })
        return context.deps.runtime.skipModel(found.id)
      }),
      markRead: authed.groups.markRead.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const g = await loadGroup(tx, input.id)
          // Không vượt tin cuối: mốc đọc quá xa thì tin tới sau bị coi là đã đọc.
          const [{ max }] = await tx.select({ max: sql<number | null>`max(${schema.message.seq})` }).from(schema.message).where(eq(schema.message.threadId, g.threadId))
          await markGroupRead(tx, { userId: context.user.id, groupId: g.id, orgId: g.orgId, spaceId: g.spaceId, seq: Math.min(input.seq, Number(max ?? 0)) })
          return { ok: true as const }
        })),
      react: authed.groups.react.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const g = await loadGroup(tx, input.id)
          const [m] = await tx.select({ id: schema.message.id }).from(schema.message).where(and(eq(schema.message.threadId, g.threadId), eq(schema.message.id, input.messageId)))
          if (!m) throw new ORPCError('NOT_FOUND')
          const reactions = await toggleReaction(tx, { messageId: m.id, userId: context.user.id, emoji: input.emoji, on: input.on })
          await appendEvent(tx, context.deps.env.masterKey, { threadId: g.threadId, event: { type: 'message.reactions', messageId: m.id, reactions } })
          return { reactions }
        })),
      rate: authed.groups.rate.handler(({ context, input }) =>
        withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const g = await loadGroup(tx, input.id)
          return rat.rateInThread(context, tx, { id: g.threadId, kind: 'group' }, input)
        })),
      archive: authed.groups.archive.handler(async ({ context, input }) => {
        const out = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const g = await loadGroup(tx, input.id, { lock: true })
          if (g.createdBy !== context.user.id && !(await isSpaceAdmin(context, g.spaceId))) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người tạo nhóm hoặc quản trị space được lưu trữ nhóm' })
          await cancelPending(tx, context.deps.env.masterKey, g.threadId)
          return { threadId: g.threadId, removed: await archiveGroup(tx, g.id) }
        })
        // Như gỡ bot: runtime dừng phiên đang chạy của mọi thành viên. Runtime không trả lời thì ghi log, nhóm vẫn đã lưu trữ.
        try { await context.deps.runtime.internal('groups/changed', { threadId: out.threadId, removed: out.removed, archived: true }) } catch (e) { console.error(`lưu trữ nhóm ${input.id}:`, (e as Error).message) }
        return { ok: true as const }
      }),
      listArchived: authed.groups.listArchived.handler(async ({ context, input }) => {
        const { admin } = await spaceRole(context, input.spaceId)
        return withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const rows = await tx.select().from(schema.botGroup).where(and(eq(schema.botGroup.spaceId, input.spaceId), isNotNull(schema.botGroup.archivedAt))).orderBy(desc(schema.botGroup.archivedAt))
          if (!rows.length) return []
          // Thành viên chưa rời, theo thứ tự trong nhóm. Bot đã xoá hẳn đã rời và bị RLS ẩn.
          const mem = await tx.select({ groupId: schema.groupMember.groupId, botId: schema.groupMember.botId, name: schema.bot.name, mascot: schema.bot.mascot, archivedAt: schema.bot.archivedAt })
            .from(schema.groupMember).innerJoin(schema.bot, eq(schema.bot.id, schema.groupMember.botId))
            .where(and(inArray(schema.groupMember.groupId, rows.map((g) => g.id)), isNull(schema.groupMember.removedAt))).orderBy(schema.groupMember.groupId, schema.groupMember.position)
          return rows.map((g) => ({
            id: g.id, name: g.name, archivedAt: g.archivedAt!, canManage: admin || g.createdBy === context.user.id,
            members: mem.filter((m) => m.groupId === g.id).map((m) => ({ botId: m.botId, name: m.name, mascot: m.mascot, archived: !!m.archivedAt })),
          }))
        })
      }),
      restore: authed.groups.restore.handler(async ({ context, input }) => {
        const out = await withTenant(context.deps.appDb, context.tenant, async (tx) => {
          const [g] = await tx.select().from(schema.botGroup).where(and(eq(schema.botGroup.id, input.id), isNotNull(schema.botGroup.archivedAt))).for('update')
          if (!g) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy nhóm đã lưu trữ' })
          if (g.createdBy !== context.user.id && !(await isSpaceAdmin(context, g.spaceId))) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người tạo nhóm hoặc quản trị space được khôi phục nhóm' })
          // Bot xoá hẳn đã rời nhóm (removed_at) và bị RLS ẩn; bot lưu trữ vẫn tính.
          if ((await groupMembers(tx, g.id)).length < GROUP_MIN_BOTS) throw new ORPCError('BAD_REQUEST', { message: 'Nhóm cần ít nhất 2 bot chưa bị xoá.' })
          await tx.update(schema.botGroup).set({ archivedAt: null }).where(eq(schema.botGroup.id, g.id))
          return groupSummary(context, tx, { ...g, archivedAt: null })
        })
        // Runtime đọc lại thông tin nhóm. Runtime không trả lời thì ghi log, nhóm vẫn đã khôi phục.
        try { await context.deps.runtime.internal('groups/changed', { threadId: out.threadId, removed: [] }) } catch (e) { console.error(`khôi phục nhóm ${input.id}:`, (e as Error).message) }
        return out
      }),
      subscribe: authed.groups.subscribe.handler(async function* ({ context, input, signal }) {
        const threadId = await withTenant(context.deps.appDb, context.tenant, async (tx) => (await loadGroup(tx, input.id)).threadId)
        yield* threadEvents(context, threadId, input.afterSeq, signal)
      }),
    },

    // NC23b: khung hỏi ngang (logic ở side-chat.ts).
    side: {
      list: authed.side.list.handler(({ context, input }) => side.sideList(context, input)),
      ask: authed.side.ask.handler(({ context, input }) => side.sideAsk(context, input)),
      cancel: authed.side.cancel.handler(({ context, input }) => side.sideCancel(context, input.entryId)),
      close: authed.side.close.handler(({ context, input }) => side.sideClose(context, input.chatId)),
      subscribe: authed.side.subscribe.handler(async function* ({ context, input, signal }) { yield* side.sideEvents(context, input.chatId, signal) }),
    },
    computer: {
      status: authed.computer.status.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.botId)
        const r = await onComputer<{ computerId?: string | null; online: boolean; state: string; lease: { userId: string; userName: string; expiresAt: string } | null; files: Array<{ path: string; size: number }>; external?: { name: string; target: 'device' | 'remote' } | null }>(context, 'status', { botId: input.botId })
        const day = new Date(); day.setHours(0, 0, 0, 0)
        const rows = await context.deps.systemDb.select({ seq: schema.computerEvent.seq, frame: schema.computerEvent.frameFileId, at: schema.computerEvent.createdAt })
          .from(schema.computerEvent).where(and(eq(schema.computerEvent.botId, input.botId), gte(schema.computerEvent.createdAt, day))).orderBy(schema.computerEvent.seq)
        const last = rows.at(-1)
        const [ev] = last ? await context.deps.systemDb.transaction((tx) => listComputerEvents(tx, context.deps.env.masterKey, { botId: input.botId, afterSeq: last.seq - 1, limit: 1 })) : []
        // Ảnh gần nhất của máy bot đang dùng, không lấy ảnh của máy trước.
        const [frame] = await context.deps.systemDb.select({ id: schema.computerEvent.frameFileId, computerId: schema.computerEvent.computerId }).from(schema.computerEvent)
          .where(and(eq(schema.computerEvent.botId, input.botId), sql`${schema.computerEvent.frameFileId} is not null`, r.computerId ? eq(schema.computerEvent.computerId, r.computerId) : undefined))
          .orderBy(desc(schema.computerEvent.seq)).limit(1)
        const d = ev && describeEvent(ev.kind, ev.data)
        const [ts] = await context.deps.systemDb.select().from(schema.teachSession)
          .where(and(eq(schema.teachSession.botId, input.botId), eq(schema.teachSession.state, 'recording'))).orderBy(desc(schema.teachSession.startedAt)).limit(1)
        return {
          computerId: r.computerId ?? null, online: r.online, state: r.state, canControl: acc.canControl,
          activity: ev && d ? { text: [d.title, d.detail].filter(Boolean).join(' · '), at: ev.createdAt } : null,
          frameFileId: frame?.id ?? null,
          frameComputerId: frame?.computerId ?? null,
          lease: r.lease && { ...r.lease, expiresAt: new Date(r.lease.expiresAt), mine: r.lease.userId === context.user.id },
          today: { actions: rows.length, frames: rows.filter((x) => x.frame).length, minutes: busyMinutes(rows.map((x) => x.at)) },
          files: r.files.map(({ path, size }) => ({ path, size })),
          external: r.external ?? null,
          teach: ts ? { sessionId: ts.id, mine: ts.userId === context.user.id, steps: ts.steps } : null,
        }
      }),
      session: authed.computer.session.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.botId)
        if (input.mode === 'control') {
          needControl(acc)
          if (input.kind === 'vnc') {
            const r = await onComputer<{ lease: { userId: string } | null }>(context, 'status', { botId: input.botId })
            if (r.lease?.userId !== context.user.id) throw new ORPCError('CONFLICT', { message: 'Bấm "Điều khiển" để giữ máy trước' })
          }
        }
        const exp = Date.now() + 60_000
        const cap = signCap(context.deps.runtime.secret, { botId: input.botId, kind: input.kind, mode: input.mode, userId: context.user.id, orgId: context.orgId, exp })
        return { url: `/api/computer/stream?cap=${cap}`, expiresAt: new Date(exp) }
      }),
      take: authed.computer.take.handler(async ({ context, input }) => {
        needControl(await botAccess(context, input.botId))
        const r = await onComputer<{ expiresAt: string }>(context, 'take', { botId: input.botId, userId: context.user.id })
        return { expiresAt: new Date(r.expiresAt) }
      }),
      extend: authed.computer.extend.handler(async ({ context, input }) => {
        needControl(await botAccess(context, input.botId))
        const r = await onComputer<{ expiresAt: string }>(context, 'extend', { botId: input.botId, userId: context.user.id })
        return { expiresAt: new Date(r.expiresAt) }
      }),
      release: authed.computer.release.handler(async ({ context, input }) => {
        await botAccess(context, input.botId)
        await onComputer(context, 'release', { botId: input.botId, userId: context.user.id, note: input.note })
        return { ok: true as const }
      }),
      hint: authed.computer.hint.handler(async ({ context, input }) => {
        await botAccess(context, input.botId)
        const { fileId } = await onComputer<{ fileId: string }>(context, 'hint-frame', { botId: input.botId, userId: context.user.id, x: input.x, y: input.y, note: input.note })
        const [u] = await context.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, context.user.id))
        const text = `${u?.name ?? 'Người dùng'} chỉ vào điểm (${Math.round(input.x)}, ${Math.round(input.y)}) trên màn hình máy (vòng tròn vàng trong ảnh): ${input.note}`
        const r = await sendMessage(context, { botId: input.botId, text, clientNonce: crypto.randomUUID(), fileIds: [fileId] })
        return { messageId: r.messageId }
      }),
      needAnswer: authed.computer.needAnswer.handler(async ({ context, input }) => {
        await botAccess(context, input.botId)
        const [u] = await context.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, context.user.id))
        return onComputer<{ ok: boolean }>(context, 'need-answer', { botId: input.botId, cardId: input.cardId, userId: context.user.id, userName: u?.name ?? 'Người dùng' })
      }),
      typeSecret: authed.computer.typeSecret.handler(async ({ context, input }) => {
        needControl(await botAccess(context, input.botId))
        await onComputer(context, 'type-secret', { botId: input.botId, cardId: input.cardId, value: input.value, submit: input.submit })
        return { ok: true as const }
      }),
      events: authed.computer.events.handler(async ({ context, input }) => {
        await botAccess(context, input.botId)
        return withTenant(context.deps.appDb, context.tenant, (tx) => listComputerEvents(tx, context.deps.env.masterKey, { botId: input.botId, afterSeq: input.afterSeq, limit: input.limit }))
      }),
      files: authed.computer.files.handler(async ({ context, input }) => {
        await botAccess(context, input.botId)
        return onComputer(context, 'files', { botId: input.botId, path: input.path })
      }),
      overview: authed.computer.overview.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        const [m] = await sys.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, input.spaceId), eq(schema.spaceMember.userId, context.user.id)))
        const [sp] = await sys.select().from(schema.space).where(eq(schema.space.id, input.spaceId))
        if (!m || !sp) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
        const admin = m.role === 'owner' || m.role === 'admin'
        // Bot đã xoá hẳn không còn ở màn Máy tính; bot lưu trữ vẫn trả (đặt tên máy riêng của nó) nhưng có cờ để bảng Bot dùng máy nào bỏ qua.
        const bots = await sys.select().from(schema.bot).where(and(eq(schema.bot.spaceId, input.spaceId), isNull(schema.bot.deletedAt))).orderBy(schema.bot.createdAt)
        const r = await onComputer<{ machines?: Array<{ id: string; kind: string; target?: string; botId: string | null; state: string; stoppedReason: string | null; ramMb: number | null; memCurrent?: number; chromiumSandbox?: boolean; screens?: Array<{ botId: string; lastActiveMs: number }>; lastActiveAt: string | null }>; ram?: { usedMb: number; totalMb: number } }>(context, 'overview', { spaceId: input.spaceId })
        const mine = (botId: string | null) => !!botId && bots.find((b) => b.id === botId)?.ownerId === context.user.id
        return {
          spaceName: sp.name, canManage: admin, ram: r.ram ?? { usedMb: 0, totalMb: 0 },
          machines: (r.machines ?? []).filter((x) => !x.target || x.target === 'sandbox').map((x) => ({
            id: x.id, kind: x.kind === 'private' ? 'private' as const : 'team' as const, botId: x.botId, state: x.state, stoppedReason: x.stoppedReason, ramMb: x.ramMb,
            memMb: x.memCurrent == null ? null : Math.round(x.memCurrent / 1048576), chromiumSandbox: x.chromiumSandbox ?? null,
            screens: x.screens ?? [], lastActiveAt: x.lastActiveAt ? new Date(x.lastActiveAt) : null,
            canManage: admin || (x.kind === 'private' && mine(x.botId)),
          })),
          bots: bots.map((b) => ({ id: b.id, name: b.name, mascot: b.mascot, computerKind: b.computerKind === 'private' ? 'private' as const : 'team' as const, canManage: admin || b.ownerId === context.user.id,
            computerId: b.computerId, offlineMode: (['wait', 'sandbox', 'fail'].includes(b.offlineMode) ? b.offlineMode : 'wait') as 'wait' | 'sandbox' | 'fail', ownerId: b.ownerId, archived: !!b.archivedAt })),
        }
      }),
      setKind: authed.computer.setKind.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.botId)
        needControl(acc)
        await onComputer(context, 'set-kind', { botId: input.botId, kind: input.kind, userId: context.user.id })
        return { ok: true as const }
      }),
      restart: authed.computer.restart.handler(async ({ context, input }) => {
        needManage(await machineAccess(context, input.computerId))
        await onComputer(context, 'restart', { computerId: input.computerId })
        return { ok: true as const }
      }),
      reset: authed.computer.reset.handler(async ({ context, input }) => {
        const acc = await machineAccess(context, input.computerId)
        needManage(acc)
        const want = acc.computer.kind === 'private' ? acc.bot?.name : acc.space?.name
        if (!want || input.confirm.trim() !== want) throw new ORPCError('BAD_REQUEST', { message: `Gõ đúng "${want ?? ''}" để xác nhận` })
        await onComputer(context, 'reset', { computerId: input.computerId })
        return { ok: true as const }
      }),
      pairStart: authed.computer.pairStart.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        const [m] = await sys.select().from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, input.spaceId), eq(schema.spaceMember.userId, context.user.id)))
        if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
        const [pol] = await sys.select().from(schema.spaceComputerPolicy).where(eq(schema.spaceComputerPolicy.spaceId, input.spaceId))
        const remote = input.target === 'remote'
        if (!(remote ? pol?.allowRemote : pol?.allowDevice)) throw new ORPCError('FORBIDDEN', { message: remote ? 'Space chưa bật VPS' : 'Space chưa bật máy của thành viên' })
        if (remote && m.role !== 'owner' && m.role !== 'admin') throw new ORPCError('FORBIDDEN', { message: 'Chỉ owner hoặc admin space ghép đôi VPS' })
        const pc = schema.computerPairCode
        const [{ n }] = await sys.select({ n: sql<number>`count(*)::int` }).from(pc).where(and(eq(pc.userId, context.user.id), sql`${pc.usedAt} is null`, gt(pc.expiresAt, new Date())))
        if (n >= 3) throw new ORPCError('TOO_MANY_REQUESTS', { message: 'Đã có 3 mã còn hạn; dùng mã cũ hoặc chờ hết hạn' })
        const raw = newPairCode()
        const expiresAt = new Date(Date.now() + PAIR_TTL_MS)
        await sys.insert(pc).values({ orgId: m.orgId, spaceId: input.spaceId, userId: context.user.id, target: input.target, codeHash: pairCodeHash(raw), expiresAt })
        const code = `${raw.slice(0, 4)}-${raw.slice(4)}`
        return { code, expiresAt, command: `aris-hand pair ${context.deps.env.baseUrl} ${code}`, baseUrl: context.deps.env.baseUrl }
      }),
      devices: authed.computer.devices.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        const { admin } = await spaceRole(context, input.spaceId)
        const c = schema.computer, d = schema.computerDevice
        const rows = await sys.select({ c, d }).from(c).innerJoin(d, eq(d.computerId, c.id))
          .where(and(eq(c.spaceId, input.spaceId), eq(c.provider, 'external'), sql`${d.revokedAt} is null`)).orderBy(d.pairedAt, c.id)
        const owners = [...new Set(rows.map((r) => r.d.ownerUserId).filter((x): x is string => !!x))]
        const users = owners.length ? await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, owners)) : []
        const bots = (await sys.select({ id: schema.bot.id, computerId: schema.bot.computerId, archivedAt: schema.bot.archivedAt }).from(schema.bot).where(eq(schema.bot.spaceId, input.spaceId))).filter((b) => !b.archivedAt)
        const live = rows.length ? await onComputer<{ online?: string[]; roots?: Record<string, string> }>(context, 'online', { ids: rows.map((r) => r.c.id) }) : {}
        const on = live.online ?? []
        const own = new Set((await ownMachines(context)).map((m) => m.id))
        const agents = rows.length ? await sys.select().from(schema.machineAgent).where(inArray(schema.machineAgent.computerId, rows.map((r) => r.c.id))) : []
        const agentsOf = (id: string) => {
          if (!own.has(id)) return []
          const mine = agents.filter((x) => x.computerId === id)
          // Máy của mình mà chưa thấy CLI nào vẫn có một dòng, để màn Máy tính nói là chưa thấy.
          return (mine.length ? mine : [{ agent: 'codex', found: false, version: null, accountType: null, planType: null }]).map((a) => ({ agent: a.agent as AgentId, found: a.found, version: a.version, accountType: a.accountType, planType: a.planType }))
        }
        return {
          canManage: admin, policy: await policyOf(context, input.spaceId),
          devices: rows.map(({ c: m, d: x }) => ({
            id: m.id, name: x.name, target: m.target === 'remote' ? 'remote' as const : 'device' as const, os: x.os, arch: x.arch, root: live.roots?.[m.id] ?? null,
            ownerUserId: x.ownerUserId, ownerName: users.find((u) => u.id === x.ownerUserId)?.name ?? null, mine: !!x.ownerUserId && x.ownerUserId === context.user.id,
            canManage: m.target === 'device' ? x.ownerUserId === context.user.id : admin,
            online: on.includes(m.id), paused: !!x.pausedAt, pairedAt: x.pairedAt, lastActiveAt: m.lastActiveAt,
            sharedBotIds: x.sharedBotIds, usedBy: bots.filter((b) => b.computerId === m.id).map((b) => b.id), agents: agentsOf(m.id),
          })),
        }
      }),
      rename: authed.computer.rename.handler(async ({ context, input }) => {
        needDevice(await deviceAccess(context, input.computerId))
        await context.deps.systemDb.update(schema.computerDevice).set({ name: input.name }).where(eq(schema.computerDevice.computerId, input.computerId))
        return { ok: true as const }
      }),
      pause: authed.computer.pause.handler(async ({ context, input }) => {
        needDevice(await deviceAccess(context, input.computerId))
        await context.deps.systemDb.update(schema.computerDevice).set({ pausedAt: new Date() }).where(eq(schema.computerDevice.computerId, input.computerId))
        await kick(context, input.computerId, 4423)
        return { ok: true as const }
      }),
      resume: authed.computer.resume.handler(async ({ context, input }) => {
        needDevice(await deviceAccess(context, input.computerId))
        await context.deps.systemDb.update(schema.computerDevice).set({ pausedAt: null }).where(eq(schema.computerDevice.computerId, input.computerId))
        return { ok: true as const }
      }),
      revoke: authed.computer.revoke.handler(async ({ context, input }) => {
        needDevice(await deviceAccess(context, input.computerId))
        const sys = context.deps.systemDb
        await sys.transaction(async (tx) => {
          await tx.update(schema.computerDevice).set({ revokedAt: new Date() }).where(eq(schema.computerDevice.computerId, input.computerId))
          // Token mất giá trị ngay; bot đang dùng máy quay về máy sandbox.
          await tx.update(schema.computer).set({ tokenHash: null }).where(eq(schema.computer.id, input.computerId))
          await tx.update(schema.bot).set({ computerId: null }).where(eq(schema.bot.computerId, input.computerId))
          await forgetMachine(tx, input.computerId)
        })
        await kick(context, input.computerId, 4403)
        return { ok: true as const }
      }),
      setBotMachine: authed.computer.setBotMachine.handler(async ({ context, input }) => {
        const acc = await botAccess(context, input.botId)
        needControl(acc)
        if (input.computerId) {
          const da = await deviceAccess(context, input.computerId)
          if (da.computer.spaceId !== acc.bot.spaceId) throw new ORPCError('BAD_REQUEST', { message: 'Máy không thuộc space của bot' })
          if (da.computer.target === 'device') {
            // Chủ máy gán cho bot của mình; bot khác cần chủ máy chia sẻ trước.
            const own = da.canManage && acc.bot.ownerId === context.user.id
            if (!own && !da.device.sharedBotIds.includes(acc.bot.id)) throw new ORPCError('FORBIDDEN', { message: 'Chủ máy cần chia sẻ máy cho bot này trước' })
          } else if (!da.admin) throw new ORPCError('FORBIDDEN', { message: 'Cần quyền owner hoặc admin space' })
        }
        await onComputer(context, 'set-bot-machine', { botId: input.botId, computerId: input.computerId, offlineMode: input.offlineMode, userId: context.user.id })
        return { ok: true as const }
      }),
      share: authed.computer.share.handler(async ({ context, input }) => {
        const da = await deviceAccess(context, input.computerId)
        if (da.computer.target !== 'device') throw new ORPCError('BAD_REQUEST', { message: 'VPS dùng chung cho cả space, không cần chia sẻ' })
        needDevice(da)
        const sys = context.deps.systemDb
        const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, input.botId))
        if (!b || b.spaceId !== da.computer.spaceId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
        const ids = new Set(da.device.sharedBotIds)
        if (input.on) ids.add(b.id); else ids.delete(b.id)
        await sys.update(schema.computerDevice).set({ sharedBotIds: [...ids] }).where(eq(schema.computerDevice.computerId, input.computerId))
        if (!input.on && b.computerId === input.computerId && b.ownerId !== context.user.id) await sys.update(schema.bot).set({ computerId: null }).where(eq(schema.bot.id, b.id))
        return { ok: true as const }
      }),
      rules: authed.computer.rules.handler(async ({ context, input }) => {
        needDevice(await deviceAccess(context, input.computerId))
        const r = schema.computerRule
        const rows = await context.deps.systemDb.select({ rule: r, name: schema.user.name }).from(r).innerJoin(schema.user, eq(schema.user.id, r.createdBy))
          .where(eq(r.computerId, input.computerId)).orderBy(r.createdAt)
        return rows.map(({ rule: x, name }) => ({ id: x.id, botId: x.botId, kind: x.kind as 'command' | 'dir' | 'write' | 'site', pattern: x.pattern, createdBy: x.createdBy, createdByName: name, createdAt: x.createdAt }))
      }),
      deleteRule: authed.computer.deleteRule.handler(async ({ context, input }) => {
        const sys = context.deps.systemDb
        const [rule] = await sys.select().from(schema.computerRule).where(eq(schema.computerRule.id, input.ruleId))
        if (!rule) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy luật' })
        needDevice(await deviceAccess(context, rule.computerId))
        await sys.delete(schema.computerRule).where(eq(schema.computerRule.id, rule.id))
        return { ok: true as const }
      }),
      approve: authed.computer.approve.handler(async ({ context, input }) => {
        await botAccess(context, input.botId)
        needDevice(await deviceAccess(context, input.computerId))
        // Runtime kiểm lại quyền theo máy thật của thẻ.
        await onComputer(context, 'approve', { cardId: input.cardId, userId: context.user.id, decision: input.decision, scope: input.scope, pattern: input.pattern })
        return { ok: true as const }
      }),
      spacePolicy: {
        get: authed.computer.spacePolicy.get.handler(async ({ context, input }) => {
          const { admin } = await spaceRole(context, input.spaceId)
          return { ...(await policyOf(context, input.spaceId)), canManage: admin }
        }),
        set: authed.computer.spacePolicy.set.handler(async ({ context, input }) => {
          const { admin, member } = await spaceRole(context, input.spaceId)
          if (!admin) throw new ORPCError('FORBIDDEN', { message: 'Chỉ owner hoặc admin space đổi được' })
          const sys = context.deps.systemDb
          const prev = await policyOf(context, input.spaceId)
          const next = { allowDevice: input.allowDevice ?? prev.allowDevice, allowRemote: input.allowRemote ?? prev.allowRemote }
          await sys.insert(schema.spaceComputerPolicy).values({ spaceId: input.spaceId, orgId: member.orgId, ...next })
            .onConflictDoUpdate({ target: schema.spaceComputerPolicy.spaceId, set: next })
          // Tắt loại máy nào thì ngắt ngay mọi máy loại đó.
          const off = [prev.allowDevice && !next.allowDevice && 'device', prev.allowRemote && !next.allowRemote && 'remote'].filter((x): x is string => !!x)
          if (off.length) {
            const ms = await sys.select({ id: schema.computer.id }).from(schema.computer)
              .where(and(eq(schema.computer.spaceId, input.spaceId), eq(schema.computer.provider, 'external'), inArray(schema.computer.target, off)))
            for (const m of ms) await kick(context, m.id, 4424)
          }
          return next
        }),
      },
      download: authed.computer.download.handler(async ({ context, input }) => {
        await botAccess(context, input.botId)
        const r = await onComputer<{ content: string; size: number }>(context, 'read', { botId: input.botId, path: input.path })
        if (r.size > MAX_FILE_BYTES) throw new ORPCError('PAYLOAD_TOO_LARGE', { message: 'Tệp lớn, nhờ bot gửi bằng attach_file' })
        const name = input.path.split('/').at(-1) || 'tep'
        const meta = await withTenant(context.deps.appDb, context.tenant, (tx) => putFile(tx, context.deps.env.masterKey, { botId: input.botId, name, mime: 'application/octet-stream', data: Buffer.from(r.content, 'base64'), createdBy: context.user.id }))
        return { fileId: meta.id }
      }),
    },
    teach: {
      start: authed.teach.start.handler(async ({ context, input }) => {
        needControl(await botAccess(context, input.botId))
        return onComputer<{ sessionId: string }>(context, 'teach/start', { botId: input.botId, userId: context.user.id })
      }),
      note: authed.teach.note.handler(async ({ context, input }) => {
        await teachAccess(context, input.sessionId)
        await onComputer(context, 'teach/note', { sessionId: input.sessionId, userId: context.user.id, text: input.text })
        return { ok: true as const }
      }),
      stop: authed.teach.stop.handler(async ({ context, input }) => {
        await teachAccess(context, input.sessionId)
        await onComputer(context, 'teach/stop', { sessionId: input.sessionId, userId: context.user.id })
        return { ok: true as const }
      }),
      discard: authed.teach.discard.handler(async ({ context, input }) => {
        await teachAccess(context, input.sessionId)
        await onComputer(context, 'teach/discard', { sessionId: input.sessionId, userId: context.user.id })
        return { ok: true as const }
      }),
      get: authed.teach.get.handler(async ({ context, input }) => {
        const row = await teachAccess(context, input.sessionId)
        const [d, st] = await Promise.all([
          onComputer<{ state: string; error: string | null; draft: unknown }>(context, 'teach/get', { sessionId: input.sessionId }),
          onComputer<{ steps: unknown[] }>(context, 'teach/steps', { sessionId: input.sessionId }),
        ])
        return { sessionId: row.id, botId: row.botId, state: d.state as never, error: d.error ?? null, draft: (d.draft ?? null) as never, steps: (st.steps ?? []) as never, trialRunId: row.trialRunId }
      }),
      trial: authed.teach.trial.handler(async ({ context, input }) => {
        await teachAccess(context, input.sessionId)
        return onComputer<{ runId: string }>(context, 'teach/trial', { sessionId: input.sessionId, userId: context.user.id, inputs: input.inputs })
      }),
      save: authed.teach.save.handler(async ({ context, input }) => {
        await teachAccess(context, input.sessionId)
        return onComputer<{ skillId: string; name: string }>(context, 'teach/save', { sessionId: input.sessionId, userId: context.user.id, draft: input.draft })
      }),
    },
    skills: {
      draftFromMessage: authed.skills.draftFromMessage.handler(({ context, input }) => draftSkillFromMessage(context, input.botId, input.messageId)),
      list: authed.skills.list.handler(async ({ context }) => {
        const r = await onSkills<{ skills: Array<{ id: string }> }>(context, 'GET', `?${new URLSearchParams({ userId: context.user.id, orgId: context.orgId })}`)
        const extra = await caps.skillListExtras(context, r.skills.map((s) => s.id))
        return r.skills.map((s) => ({ ...s, ...extra(s.id) })) as never
      }),
      orgList: authed.skills.orgList.handler(({ context }) => caps.orgSkillList(context)),
      orgGet: authed.skills.orgGet.handler(({ context, input }) => caps.orgSkillGet(context, input)),
      propose: authed.skills.propose.handler(({ context, input }) => caps.proposeSkill(context, input)),
      withdraw: authed.skills.withdraw.handler(({ context, input }) => caps.withdrawSkill(context, input)),
      create: authed.skills.create.handler(async ({ context, input }) => {
        for (const spaceId of new Set(input.spaceIds)) await spaceRole(context, spaceId)
        for (const botId of new Set(input.botIds ?? [])) await needBotOwner(context, botId)
        return onSkills<{ id: string }>(context, 'POST', '', { userId: context.user.id, orgId: context.orgId, ...input })
      }),
      githubPreview: authed.skills.githubPreview.handler(async ({ context, input }) =>
        onSkills<{ name: string; description: string; body: string; sourceUrl: string; note?: string }>(context, 'POST', '/github/preview', { url: input.url })),
      forBot: authed.skills.forBot.handler(async ({ context, input }) => {
        const { bot } = await botAccess(context, input.botId)
        // Như threads.send: bot chạy bằng CLI chỉ nhận tin của chủ bot.
        if (bot.engine === 'agent' && bot.ownerId !== context.user.id) throw new ORPCError('PRECONDITION_FAILED', { message: 'Bot chạy bằng CLI trên máy chỉ nhận tin của chủ bot.' })
        if (bot.deletedAt) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
        // Runner CLI không nạp skill: bảng chọn `/` không có gì để gợi ý.
        if (bot.engine === 'agent') return []
        const r = await onSkills<{ skills: never[] }>(context, 'GET', `/bots/${encodeURIComponent(input.botId)}`)
        return r.skills
      }),
      builtin: authed.skills.builtin.handler(async ({ context }) => {
        const r = await onSkills<{ skills: never[] }>(context, 'GET', '/builtin')
        return r.skills
      }),
      get: authed.skills.get.handler(async ({ context, input }) => {
        await ownSkill(context, input.id)
        const r = await onSkills<{ id: string; name: string; body: string; bots: string[] }>(context, 'GET', `/${input.id}?${new URLSearchParams({ userId: context.user.id })}`)
        return { id: r.id, name: r.name, body: r.body, bots: r.bots }
      }),
      update: authed.skills.update.handler(async ({ context, input }) => {
        const s = await ownSkill(context, input.id)
        if (s.installId) throw new ORPCError('FORBIDDEN', { message: PLUGIN_READ_ONLY })
        // Chỉ kiểm space mới thêm; space gốc và space đã có trong phạm vi (kể cả space đã rời) runtime tự giữ hoặc bỏ.
        const had = new Set((await context.deps.systemDb.select({ spaceId: schema.skillSpace.spaceId }).from(schema.skillSpace).where(eq(schema.skillSpace.skillId, s.id))).map((r) => r.spaceId))
        for (const spaceId of new Set(input.spaceIds ?? [])) if (spaceId !== s.spaceId && !had.has(spaceId)) await spaceRole(context, spaceId)
        const { id, ...patch } = input
        await onSkills(context, 'PATCH', `/${id}`, { userId: context.user.id, ...patch })
        return { ok: true as const }
      }),
      archive: authed.skills.archive.handler(async ({ context, input }) => {
        const s = await ownSkill(context, input.id)
        if (s.installId) throw new ORPCError('FORBIDDEN', { message: PLUGIN_READ_ONLY })
        await onSkills(context, 'DELETE', `/${input.id}?${new URLSearchParams({ userId: context.user.id })}`)
        return { ok: true as const }
      }),
      assign: authed.skills.assign.handler(async ({ context, input }) => {
        await ownSkill(context, input.id)
        await needBotOwner(context, input.botId)
        await onSkills(context, 'POST', `/${input.id}/bots`, { userId: context.user.id, botId: input.botId })
        return { ok: true as const }
      }),
      unassign: authed.skills.unassign.handler(async ({ context, input }) => {
        await ownSkill(context, input.id)
        await needBotOwner(context, input.botId)
        await onSkills(context, 'DELETE', `/${input.id}/bots/${encodeURIComponent(input.botId)}?${new URLSearchParams({ userId: context.user.id })}`)
        return { ok: true as const }
      }),
      undoSave: authed.skills.undoSave.handler(async ({ context, input }) => {
        // Chỉ chủ skill: người khác (kể cả cùng tổ chức) không biết skill có tồn tại.
        const [s] = await context.deps.systemDb.select().from(schema.skill).where(eq(schema.skill.id, input.skillId))
        if (!s || s.orgId !== context.orgId || s.archivedAt || s.ownerKind !== 'user' || s.ownerUserId !== context.user.id) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy skill' })
        await onSkills(context, 'POST', `/${encodeURIComponent(s.id)}/undo`, { userId: context.user.id, revision: input.revision })
        return { ok: true as const }
      }),
    },
    runs: {
      cancelParked: authed.runs.cancelParked.handler(({ context, input }) => cancelParkedRun(context, input.runId)),
      retryParked: authed.runs.retryParked.handler(({ context, input }) => retryParkedRun(context, input.runId)),
    },
    approvals: {
      get: authed.approvals.get.handler(({ context, input }) => approvalsGet(context, input.botId)),
      setMode: authed.approvals.setMode.handler(({ context, input }) => setMode(context, input.botId, input.mode)),
      answer: authed.approvals.answer.handler(({ context, input }) => answerApproval(context, input)),
      forward: authed.approvals.forward.handler(({ context, input }) => forwardApproval(context, input)),
      delegate: {
        get: authed.approvals.delegate.get.handler(({ context, input }) => delegateGet(context, input.spaceId)),
        set: authed.approvals.delegate.set.handler(({ context, input }) => delegateSet(context, input)),
        remove: authed.approvals.delegate.remove.handler(({ context, input }) => delegateRemove(context, input.spaceId)),
      },
      rules: {
        list: authed.approvals.rules.list.handler(({ context, input }) => listRulesOf(context, input)),
        add: authed.approvals.rules.add.handler(({ context, input }) => addRule(context, input)),
        remove: authed.approvals.rules.remove.handler(({ context, input }) => removeRule(context, input.id)),
      },
      space: {
        get: authed.approvals.space.get.handler(({ context, input }) => spaceGet(context, input.spaceId)),
        set: authed.approvals.space.set.handler(({ context, input }) => spaceSet(context, input.spaceId, input.minMode)),
      },
      log: {
        list: authed.approvals.log.list.handler(({ context, input }) => listDecisionLog(context, input)),
      },
    },
    human: {
      answer: authed.human.answer.handler(({ context, input }) => answerHuman(context, input)),
    },
    tables: {
      work: {
        start: authed.tables.work.start.handler(({ context, input }) => issueWork.startWork(context, input)),
        list: authed.tables.work.list.handler(({ context, input }) => issueWork.listWork(context, input)),
        stop: authed.tables.work.stop.handler(({ context, input }) => issueWork.stopWork(context, input)),
        rerun: authed.tables.work.rerun.handler(({ context, input }) => issueWork.rerunWork(context, input)),
        publish: authed.tables.work.publish.handler(({ context, input }) => issueWork.publishWork(context, input)),
      },
      list: authed.tables.list.handler(({ context, input }) => T.listT(context, input)),
      get: authed.tables.get.handler(({ context, input }) => T.getT(context, input)),
      create: authed.tables.create.handler(({ context, input }) => T.createT(context, input)),
      update: authed.tables.update.handler(({ context, input }) => T.updateT(context, input)),
      archive: authed.tables.archive.handler(({ context, input }) => T.archiveT(context, input)),
      restore: authed.tables.restore.handler(({ context, input }) => T.restoreT(context, input)),
      delete: authed.tables.delete.handler(({ context, input }) => T.deleteT(context, input)),
      members: authed.tables.members.handler(({ context, input }) => T.membersT(context, input)),
      files: authed.tables.files.handler(({ context, input }) => T.filesT(context, input)),
      columns: { save: authed.tables.columns.save.handler(({ context, input }) => T.saveColumnsT(context, input)) },
      rows: {
        query: authed.tables.rows.query.handler(({ context, input }) => T.queryT(context, input)),
        get: authed.tables.rows.get.handler(({ context, input }) => T.getRowT(context, input)),
        create: authed.tables.rows.create.handler(({ context, input }) => T.createRowT(context, input)),
        update: authed.tables.rows.update.handler(({ context, input }) => T.updateRowT(context, input)),
        move: authed.tables.rows.move.handler(({ context, input }) => T.moveRowT(context, input)),
        delete: authed.tables.rows.delete.handler(({ context, input }) => T.deleteRowsT(context, input)),
        restore: authed.tables.rows.restore.handler(({ context, input }) => T.restoreRowT(context, input)),
      },
      views: {
        create: authed.tables.views.create.handler(({ context, input }) => T.createViewT(context, input)),
        update: authed.tables.views.update.handler(({ context, input }) => T.updateViewT(context, input)),
        delete: authed.tables.views.delete.handler(({ context, input }) => T.deleteViewT(context, input)),
        reorder: authed.tables.views.reorder.handler(({ context, input }) => T.reorderViewsT(context, input)),
      },
      history: { list: authed.tables.history.list.handler(({ context, input }) => T.historyT(context, input)) },
      csv: {
        preview: authed.tables.csv.preview.handler(({ context, input }) => T.csvPreviewT(context, input)),
        import: authed.tables.csv.import.handler(({ context, input }) => T.csvImportT(context, input)),
        export: authed.tables.csv.export.handler(({ context, input }) => T.csvExportT(context, input)),
      },
    },
    apps: {
      list: authed.apps.list.handler(({ context, input }) => listApps(context, input)),
      get: authed.apps.get.handler(({ context, input }) => getApp(context, input)),
      restore: authed.apps.restore.handler(({ context, input }) => restoreApp(context, input, (botId) => botAccess(context, botId))),
      pin: authed.apps.pin.handler(({ context, input }) => pinApp(context, input, (botId) => botAccess(context, botId))),
      setShare: authed.apps.setShare.handler(({ context, input }) => setShareApp(context, input, (botId) => botAccess(context, botId))),
      rotateKey: authed.apps.rotateKey.handler(({ context, input }) => rotateKeyApp(context, input, (botId) => botAccess(context, botId))),
      archive: authed.apps.archive.handler(({ context, input }) => archiveApp(context, input, (botId) => botAccess(context, botId))),
      answerPublic: authed.apps.answerPublic.handler(({ context, input }) => answerPublic(context, input, (botId) => botAccess(context, botId))),
      runWorkflow: authed.apps.runWorkflow.handler(({ context, input }) => runAppWorkflow(context, input)),
      workflows: {
        list: authed.apps.workflows.list.handler(({ context, input }) => listAppWorkflows(context, input, (botId) => botAccess(context, botId))),
        link: authed.apps.workflows.link.handler(({ context, input }) => linkAppWorkflow(context, input, (botId) => botAccess(context, botId))),
        unlink: authed.apps.workflows.unlink.handler(({ context, input }) => unlinkAppWorkflow(context, input, (botId) => botAccess(context, botId))),
      },
    },
    secrets: {
      list: authed.secrets.list.handler(async ({ context, input }) => {
        const { admin } = await spaceRole(context, input.spaceId)
        const rows = await withTenant(context.deps.appDb, context.tenant, (tx) => listSecrets(tx, { spaceId: input.spaceId }))
        const ids = [...new Set(rows.map((r) => r.createdBy))]
        const users = ids.length ? await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, ids)) : []
        const botIds = [...new Set(rows.flatMap((r) => (r.botId ? [r.botId] : [])))]
        // Bí mật gắn bot đã xoá vẫn là dữ liệu của người: còn đó, nhưng không lộ tên bot đã xoá và không thành "Mọi bot trong space".
        const bots = (botIds.length ? await context.deps.systemDb.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot, deletedAt: schema.bot.deletedAt }).from(schema.bot).where(inArray(schema.bot.id, botIds)) : [])
          .map((b) => (b.deletedAt ? { id: b.id, name: 'bot đã xoá', mascot: null } : { id: b.id, name: b.name, mascot: b.mascot }))
        const items = rows.map((r) => {
          const own = r.createdBy === context.user.id || admin
          return {
            id: r.id, name: r.name, kind: r.kind as SecretKind, origins: r.origins, headerName: r.headerName, envName: r.envName,
            bot: bots.find((b) => b.id === r.botId) ?? null, createdBy: r.createdBy, createdByName: users.find((u) => u.id === r.createdBy)?.name ?? '',
            createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, canDelete: own, canReveal: own, twoFactor: r.hasTotp,
          }
        })
        return { canManage: true, items }
      }),
      create: authed.secrets.create.handler(async ({ context, input }) => {
        const { admin } = await spaceRole(context, input.spaceId)
        if (input.botId) {
          const [b] = await context.deps.systemDb.select({ spaceId: schema.bot.spaceId, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, input.botId))
          if (!b || b.spaceId !== input.spaceId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
          if (!admin && b.ownerId !== context.user.id) throw new ORPCError('FORBIDDEN', { message: 'Gắn bí mật cho bot cần quyền điều khiển bot' })
        }
        const [old] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select({ createdBy: schema.secret.createdBy }).from(schema.secret).where(and(eq(schema.secret.spaceId, input.spaceId), eq(schema.secret.name, input.name))))
        if (old && old.createdBy !== context.user.id && !admin) throw new ORPCError('FORBIDDEN', { message: 'Đã có bí mật cùng tên của người khác' })
        const value = input.kind === 'basic' && input.username != null ? `${input.username}:${input.password ?? ''}` : input.value
        try {
          return await withTenant(context.deps.appDb, context.tenant, (tx) => putSecret(tx, context.deps.env.masterKey, {
            spaceId: input.spaceId, name: input.name, kind: input.kind, origins: input.origins, botId: input.botId ?? null,
            headerName: input.headerName, envName: input.envName, value: value || undefined, fields: input.kind === 'login' ? input.fields : undefined, createdBy: context.user.id,
          }))
        } catch (e) {
          if (e instanceof ORPCError) throw e
          // Lỗi kiểm đầu vào của putSecret; lời nhắn không chứa giá trị.
          throw new ORPCError('BAD_REQUEST', { message: (e as Error).message })
        }
      }),
      delete: authed.secrets.delete.handler(async ({ context, input }) => {
        const [row] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select({ spaceId: schema.secret.spaceId, createdBy: schema.secret.createdBy }).from(schema.secret).where(eq(schema.secret.id, input.id)))
        if (!row) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bí mật' })
        const { admin } = await spaceRole(context, row.spaceId)
        if (row.createdBy !== context.user.id && !admin) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người tạo hoặc owner/admin space xoá được bí mật' })
        await withTenant(context.deps.appDb, context.tenant, (tx) => deleteSecret(tx, { id: input.id }))
        return { ok: true as const }
      }),
      provide: authed.secrets.provide.handler(({ context, input }) => provideSecret(context, input)),
      decline: authed.secrets.decline.handler(({ context, input }) => declineSecret(context, input)),
      reveal: authed.secrets.reveal.handler(async ({ context, input }) => {
        const [row] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select({ spaceId: schema.secret.spaceId, createdBy: schema.secret.createdBy }).from(schema.secret).where(eq(schema.secret.id, input.id)))
        if (!row) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bí mật' })
        const { admin } = await spaceRole(context, row.spaceId)
        if (row.createdBy !== context.user.id && !admin) throw new ORPCError('FORBIDDEN', { message: 'Chỉ người tạo hoặc owner/admin space xem được giá trị' })
        const [s] = await context.deps.systemDb.select({ reauthAt: schema.session.reauthAt }).from(schema.session).where(eq(schema.session.id, context.sessionId))
        if (!s?.reauthAt || Date.now() - s.reauthAt.getTime() > REAUTH_WINDOW_MS) {
          throw new ORPCError('PRECONDITION_FAILED', { message: 'Cần xác nhận lại danh tính bằng passkey hoặc mật khẩu', data: { reauth: true } })
        }
        const r = await withTenant(context.deps.appDb, context.tenant, (tx) => revealSecretById(tx, context.deps.env.masterKey, { id: input.id, userId: context.user.id }))
        if (!r) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bí mật' })
        return { value: r.value, fields: r.fields?.map((f) => ({ label: f.label, value: f.value })) ?? null }
      }),
    },
    botMessages: {
      chain: authed.botMessages.chain.handler(async ({ context, input }) => withTenant(context.deps.appDb, context.tenant, async (tx) => {
        const all = await listChain(tx, context.deps.env.masterKey, input.chainId)
        // Thấy lượt gốc mà không đọc được thread của nó: NOT_FOUND. Lượt gốc bị ẩn hẳn thì bộ lọc dưới bỏ tin của nó.
        if (all.length) await needThreadOfRun(tx, all[0]!.fromRunId ?? all[0]!.toRunId)
        // Mỗi tin theo quyền xem lượt đã viết ra nó. `result` đi cùng lời giao vì câu trả lời được giao về thread của lượt đó.
        const seen = await visibleRuns(tx, all.flatMap((m) => m.fromRunId ? [m.fromRunId] : []))
        const rows = all.filter((m) => !m.fromRunId || seen.has(m.fromRunId))
        const ids = [...new Set(rows.flatMap((m) => [m.fromBotId, m.toBotId]))]
        const bots = ids.length ? await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(inArray(schema.bot.id, ids)) : []
        const who = new Map(bots.map((b) => [b.id, b]))
        return { items: rows.flatMap((m) => {
          const from = who.get(m.fromBotId), to = who.get(m.toBotId)
          return from && to ? [{ id: m.id, hop: m.hop, kind: m.kind, from, to, text: chainText(m.text), textLength: m.text.length, result: m.result === null ? null : chainText(m.result), resultLength: m.result?.length ?? null, createdAt: m.createdAt, finishedAt: m.finishedAt }] : []
        }) }
      })),
      team: authed.botMessages.team.handler(async ({ context, input }) => withTenant(context.deps.appDb, context.tenant, async (tx) => {
        const master = context.deps.env.masterKey
        if (!await needThreadOfRun(tx, input.fromRunId)) return { chainId: null, items: [] }
        const asks = await asksOfRun(tx, master, input.fromRunId)
        if (!asks.length) return { chainId: null, items: [] }
        const bots = await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(inArray(schema.bot.id, asks.map((m) => m.toBotId)))
        const who = new Map(bots.map((b) => [b.id, b]))
        const unfinished = asks.filter((m) => !m.finishedAt && m.toRunId)
        const spaceId = asks[0]!.spaceId
        // Việc của một bot gồm lượt nhận việc và các lượt kết quả sinh ra từ nó: thẻ chờ ở lượt nào cũng là chờ người.
        const rootOf = new Map<string, string>()
        for (const m of unfinished) {
          const ids = new Set([m.toRunId!])
          for (const id of ids) {
            const subs = await tx.select({ runId: schema.botMessage.deliveredRunId }).from(schema.botMessage).where(and(eq(schema.botMessage.fromRunId, id), eq(schema.botMessage.kind, 'ask')))
            for (const sub of subs) if (sub.runId) ids.add(sub.runId)
          }
          for (const id of ids) rootOf.set(id, m.toRunId!)
        }
        const waits = new Map<string, string>()
        for (const w of await waitingCardsOfRuns(tx, master, spaceId, [...rootOf.keys()])) if (!waits.has(rootOf.get(w.runId)!)) waits.set(rootOf.get(w.runId)!, w.kind)
        return { chainId: asks[0]!.chainId, items: asks.flatMap((m) => {
          const b = who.get(m.toBotId)
          if (!b) return []
          const kind = m.toRunId ? waits.get(m.toRunId) : undefined
          const state = m.finishedAt ? (m.resultStatus === 'completed' ? 'done' as const : 'failed' as const) : kind ? 'needs_you' as const : 'working' as const
          return [{ id: m.id, botId: b.id, name: b.name, mascot: b.mascot, state, summary: m.text.slice(0, 120), startedAt: m.createdAt, finishedAt: m.finishedAt, waitingKind: m.finishedAt ? null : kind ?? null }]
        }) }
      })),
    },
    kb: {
      status: authed.kb.status.handler(({ context, input }) => kb.kbStatus(context, input)),
      list: authed.kb.list.handler(({ context, input }) => kb.kbList(context, input)),
      create: authed.kb.create.handler(({ context, input }) => kb.kbCreate(context, input)),
      update: authed.kb.update.handler(({ context, input }) => kb.kbUpdate(context, input)),
      archive: authed.kb.archive.handler(({ context, input }) => kb.kbArchive(context, input)),
      sources: authed.kb.sources.handler(({ context, input }) => kb.kbSources(context, input)),
      addUrl: authed.kb.addUrl.handler(({ context, input }) => kb.kbAddUrl(context, input)),
      addNote: authed.kb.addNote.handler(({ context, input }) => kb.kbAddNote(context, input)),
      note: authed.kb.note.handler(({ context, input }) => kb.kbNote(context, input)),
      updateNote: authed.kb.updateNote.handler(({ context, input }) => kb.kbUpdateNote(context, input)),
      renameSource: authed.kb.renameSource.handler(({ context, input }) => kb.kbRenameSource(context, input)),
      deleteSource: authed.kb.deleteSource.handler(({ context, input }) => kb.kbDeleteSource(context, input)),
      retrySource: authed.kb.retrySource.handler(({ context, input }) => kb.kbRetrySource(context, input)),
      chunks: authed.kb.chunks.handler(({ context, input }) => kb.kbChunks(context, input)),
      chunk: authed.kb.chunk.handler(({ context, input }) => kb.kbChunk(context, input)),
      trySearch: authed.kb.trySearch.handler(({ context, input }) => kb.kbTrySearch(context, input)),
      facts: {
        list: authed.kb.facts.list.handler(({ context, input }) => kbFacts.kbFactsList(context, input)),
        add: authed.kb.facts.add.handler(({ context, input }) => kbFacts.kbFactsAdd(context, input)),
        update: authed.kb.facts.update.handler(({ context, input }) => kbFacts.kbFactsUpdate(context, input)),
        delete: authed.kb.facts.delete.handler(({ context, input }) => kbFacts.kbFactsDelete(context, input)),
        check: authed.kb.facts.check.handler(({ context, input }) => kbFacts.kbFactsCheck(context, input)),
      },
      gaps: {
        list: authed.kb.gaps.list.handler(({ context, input }) => kbGaps.kbGapsList(context, input)),
        get: authed.kb.gaps.get.handler(({ context, input }) => kbGaps.kbGapsGet(context, input)),
        rename: authed.kb.gaps.rename.handler(({ context, input }) => kbGaps.kbGapsRename(context, input)),
        setStatus: authed.kb.gaps.setStatus.handler(({ context, input }) => kbGaps.kbGapsSetStatus(context, input)),
        draft: authed.kb.gaps.draft.handler(({ context, input }) => kbGaps.kbGapsDraft(context, input)),
        saveDraft: authed.kb.gaps.saveDraft.handler(({ context, input }) => kbGaps.kbGapsSaveDraft(context, input)),
        addToCollection: authed.kb.gaps.addToCollection.handler(({ context, input }) => kbGaps.kbGapsAddToCollection(context, input)),
        group: authed.kb.gaps.group.handler(({ context, input }) => kbGaps.kbGapsGroup(context, input)),
      },
      syncs: {
        driveStatus: authed.kb.syncs.driveStatus.handler(({ context, input }) => kbSyncs.driveStatus(context, input)),
        list: authed.kb.syncs.list.handler(({ context, input }) => kbSyncs.list(context, input)),
        probe: authed.kb.syncs.probe.handler(({ context, input }) => kbSyncs.probe(context, input)),
        create: authed.kb.syncs.create.handler(({ context, input }) => kbSyncs.create(context, input)),
        update: authed.kb.syncs.update.handler(({ context, input }) => kbSyncs.update(context, input)),
        pause: authed.kb.syncs.pause.handler(({ context, input }) => kbSyncs.pause(context, input)),
        runNow: authed.kb.syncs.runNow.handler(({ context, input }) => kbSyncs.runNow(context, input)),
        takeOver: authed.kb.syncs.takeOver.handler(({ context, input }) => kbSyncs.takeOver(context, input)),
        delete: authed.kb.syncs.delete.handler(({ context, input }) => kbSyncs.remove(context, input)),
        runs: authed.kb.syncs.runs.handler(({ context, input }) => kbSyncs.runs(context, input)),
      },
      librarian: {
        get: authed.kb.librarian.get.handler(({ context, input }) => lib.libGet(context, input)),
        set: authed.kb.librarian.set.handler(({ context, input }) => lib.libSet(context, input)),
        runNow: authed.kb.librarian.runNow.handler(({ context, input }) => lib.libRunNow(context, input)),
        restoreTopic: authed.kb.librarian.restoreTopic.handler(({ context, input }) => lib.libRestoreTopic(context, input)),
        pages: authed.kb.librarian.pages.handler(({ context, input }) => lib.libPages(context, input)),
        page: authed.kb.librarian.page.handler(({ context, input }) => lib.libPage(context, input)),
        editPage: authed.kb.librarian.editPage.handler(({ context, input }) => lib.libEditPage(context, input)),
        releasePage: authed.kb.librarian.releasePage.handler(({ context, input }) => lib.libReleasePage(context, input)),
        deletePage: authed.kb.librarian.deletePage.handler(({ context, input }) => lib.libDeletePage(context, input)),
        revisions: authed.kb.librarian.revisions.handler(({ context, input }) => lib.libRevisions(context, input)),
        revision: authed.kb.librarian.revision.handler(({ context, input }) => lib.libRevision(context, input)),
        restoreRevision: authed.kb.librarian.restoreRevision.handler(({ context, input }) => lib.libRestoreRevision(context, input)),
        proposals: authed.kb.librarian.proposals.handler(({ context, input }) => lib.libProposals(context, input)),
        proposal: authed.kb.librarian.proposal.handler(({ context, input }) => lib.libProposal(context, input)),
        decide: authed.kb.librarian.decide.handler(({ context, input }) => lib.libDecide(context, input)),
        issues: authed.kb.librarian.issues.handler(({ context, input }) => lib.libIssues(context, input)),
        dismissIssue: authed.kb.librarian.dismissIssue.handler(({ context, input }) => lib.libDismissIssue(context, input)),
        reviews: authed.kb.librarian.reviews.handler(({ context, input }) => lib.libReviews(context, input)),
        review: authed.kb.librarian.review.handler(({ context, input }) => lib.libReview(context, input)),
      },
    },
    routines: {
      list: authed.routines.list.handler(({ context, input }) => routine.routineList(context, input)),
      get: authed.routines.get.handler(({ context, input }) => routine.routineGet(context, input)),
      create: authed.routines.create.handler(({ context, input }) => routine.routineCreate(context, input)),
      update: authed.routines.update.handler(({ context, input }) => routine.routineUpdate(context, input)),
      delete: authed.routines.delete.handler(({ context, input }) => routine.routineDelete(context, input)),
      setEnabled: authed.routines.setEnabled.handler(({ context, input }) => routine.routineSetEnabled(context, input)),
      runNow: authed.routines.runNow.handler(({ context, input }) => routine.routineRunNow(context, input)),
      runs: authed.routines.runs.handler(({ context, input }) => routine.routineRuns(context, input)),
      rotateKey: authed.routines.rotateKey.handler(({ context, input }) => routine.routineRotateKey(context, input)),
      permits: {
        list: authed.routines.permits.list.handler(({ context, input }) => routine.permitList(context, input.routineId)),
        remove: authed.routines.permits.remove.handler(({ context, input }) => routine.permitRemove(context, input.id)),
        reapprove: authed.routines.permits.reapprove.handler(({ context, input }) => routine.permitReapprove(context, input)),
      },
      preview: authed.routines.preview.handler(({ context, input }) => routine.routinePreview(context, input)),
    },
    connections: {
      list: authed.connections.list.handler(({ context }) => conn.connectionsList(context)),
      composioApps: authed.connections.composioApps.handler(({ context, input }) => conn.connectionsComposioApps(context, input)),
      connectComposio: authed.connections.connectComposio.handler(({ context, input }) => conn.connectionsConnectComposio(context, input)),
      disconnect: authed.connections.disconnect.handler(({ context, input }) => conn.connectionsDisconnect(context, input)),
      refreshTools: authed.connections.refreshTools.handler(({ context, input }) => conn.connectionsRefreshTools(context, input)),
      probeMcp: authed.connections.probeMcp.handler(({ context, input }) => conn.connectionsProbeMcp(context, input)),
      addMcp: authed.connections.addMcp.handler(({ context, input }) => conn.connectionsAddMcp(context, input)),
      setMcpKey: authed.connections.setMcpKey.handler(({ context, input }) => conn.connectionsSetMcpKey(context, input)),
      botList: authed.connections.botList.handler(({ context, input }) => conn.connectionsBotList(context, input)),
      setBotShared: authed.connections.setBotShared.handler(({ context, input }) => conn.connectionsSetBotShared(context, input)),
      declineConnect: authed.connections.declineConnect.handler(({ context, input }) => conn.connectionsDeclineConnect(context, input)),
      company: authed.connections.company.handler(({ context }) => conn.connectionsCompany(context)),
    },
    plugins: {
      preview: authed.plugins.preview.handler(({ context, input }) => plg.pluginsPreview(context, input)),
      install: authed.plugins.install.handler(({ context, input }) => plg.pluginsInstall(context, input)),
      list: authed.plugins.list.handler(({ context }) => plg.pluginsList(context)),
      get: authed.plugins.get.handler(({ context, input }) => plg.pluginsGet(context, input)),
      check: authed.plugins.check.handler(({ context, input }) => plg.pluginsCheck(context, input)),
      update: authed.plugins.update.handler(({ context, input }) => plg.pluginsUpdate(context, input)),
      uninstall: authed.plugins.uninstall.handler(({ context, input }) => plg.pluginsUninstall(context, input)),
      cloneSkill: authed.plugins.cloneSkill.handler(({ context, input }) => plg.pluginsCloneSkill(context, input)),
    },
    promotions: {
      propose: authed.promotions.propose.handler(({ context, input }) => prm.promotionsPropose(context, input)),
      withdraw: authed.promotions.withdraw.handler(({ context, input }) => prm.promotionsWithdraw(context, input)),
    },
    sources: {
      preview: authed.sources.preview.handler(({ context, input }) => src.sourcesPreview(context, input)),
      save: authed.sources.save.handler(({ context, input }) => src.sourcesSave(context, input)),
      get: authed.sources.get.handler(({ context, input }) => src.sourcesGet(context, input)),
      setKey: authed.sources.setKey.handler(({ context, input }) => src.sourcesSetKey(context, input)),
      clearKey: authed.sources.clearKey.handler(({ context, input }) => src.sourcesClearKey(context, input)),
      setOperations: authed.sources.setOperations.handler(({ context, input }) => src.sourcesSetOperations(context, input)),
      reload: authed.sources.reload.handler(({ context, input }) => src.sourcesReload(context, input)),
      remove: authed.sources.remove.handler(({ context, input }) => src.sourcesRemove(context, input)),
    },
    botCaps: {
      skills: authed.botCaps.skills.handler(({ context, input }) => caps.botSkillsView(context, input.botId)),
      skillChoices: authed.botCaps.skillChoices.handler(({ context, input }) => caps.botSkillChoices(context, input.botId)),
      setSkills: authed.botCaps.setSkills.handler(({ context, input }) => caps.setBotSkills(context, input)),
      setSkillsOnly: authed.botCaps.setSkillsOnly.handler(({ context, input }) => caps.setBotSkillsOnly(context, input)),
      connections: authed.botCaps.connections.handler(({ context, input }) => caps.botConnsView(context, input.botId)),
      connectionChoices: authed.botCaps.connectionChoices.handler(({ context, input }) => caps.botConnChoices(context, input.botId)),
      setConnections: authed.botCaps.setConnections.handler(({ context, input }) => caps.setBotConns(context, input)),
      setConnectionsOnly: authed.botCaps.setConnectionsOnly.handler(({ context, input }) => caps.setBotConnsOnly(context, input)),
    },
    orgSearch: {
      get: authed.orgSearch.get.handler(({ context }) => webSearch.orgSearchGet(context)),
      setKey: authed.orgSearch.setKey.handler(({ context, input }) => webSearch.orgSearchSetKey(context, input)),
      setChain: authed.orgSearch.setChain.handler(({ context, input }) => webSearch.orgSearchSetChain(context, input)),
    },
    orgConnect: {
      get: authed.orgConnect.get.handler(({ context }) => conn.orgConnectGet(context)),
      set: authed.orgConnect.set.handler(({ context, input }) => conn.orgConnectSet(context, input)),
      removeServer: authed.orgConnect.removeServer.handler(({ context, input }) => conn.orgConnectRemoveServer(context, input)),
    },
    admin: {
      overview: adminProc.admin.overview.handler(({ context }) => adminOverview(context)),
      backup: {
        status: adminProc.admin.backup.status.handler(({ context }) => adminBackupStatus(context)),
      },
      members: {
        list: adminProc.admin.members.list.handler(({ context }) => admMembers.adminMembersList(context)),
        setRole: adminProc.admin.members.setRole.handler(({ context, input }) => admMembers.adminSetRole(context, input)),
        setDepartments: adminProc.admin.members.setDepartments.handler(({ context, input }) => admMembers.adminSetDepartments(context, input)),
        removePreview: adminProc.admin.members.removePreview.handler(({ context, input }) => admOffboard.adminRemovePreview(context, input)),
        remove: adminProc.admin.members.remove.handler(({ context, input }) => admOffboard.adminRemoveMember(context, input)),
      },
      departments: {
        list: adminProc.admin.departments.list.handler(({ context }) => admMembers.adminDepartmentsList(context)),
        create: adminProc.admin.departments.create.handler(({ context, input }) => admMembers.adminDepartmentCreate(context, input)),
        rename: adminProc.admin.departments.rename.handler(({ context, input }) => admMembers.adminDepartmentRename(context, input)),
        remove: adminProc.admin.departments.remove.handler(({ context, input }) => admMembers.adminDepartmentRemove(context, input)),
      },
      spaces: { list: adminProc.admin.spaces.list.handler(({ context }) => admMembers.adminSpacesList(context)) },
      skills: {
        list: adminProc.admin.skills.list.handler(({ context }) => adm.adminSkillsList(context)),
        read: adminProc.admin.skills.read.handler(({ context, input }) => adm.adminReadSkill(context, input)),
        save: adminProc.admin.skills.save.handler(({ context, input }) => adm.adminSaveSkill(context, input)),
        archive: adminProc.admin.skills.archive.handler(({ context, input }) => adm.adminArchiveSkill(context, input)),
        approvePreview: adminProc.admin.skills.approvePreview.handler(({ context, input }) => adm.adminApprovePreview(context, input)),
        approve: adminProc.admin.skills.approve.handler(({ context, input }) => adm.adminApprove(context, input)),
        reject: adminProc.admin.skills.reject.handler(({ context, input }) => adm.adminReject(context, input)),
        promote: adminProc.admin.skills.promote.handler(({ context, input }) => adm.adminPromote(context, input)),
        setDisabled: adminProc.admin.skills.setDisabled.handler(({ context, input }) => adm.adminSetSkillDisabled(context, input)),
      },
      connections: {
        shared: adminProc.admin.connections.shared.handler(({ context }) => admConn.adminSharedConnections(context)),
        shareable: adminProc.admin.connections.shareable.handler(({ context }) => admConn.adminShareableConnections(context)),
        setShared: adminProc.admin.connections.setShared.handler(({ context, input }) => admConn.adminSetShared(context, input)),
        setDisabled: adminProc.admin.connections.setDisabled.handler(({ context, input }) => admConn.adminSetConnectionDisabled(context, input)),
        revoke: adminProc.admin.connections.revoke.handler(({ context, input }) => admConn.adminRevokeConnection(context, input)),
      },
      policies: {
        list: adminProc.admin.policies.list.handler(({ context }) => admConn.adminPoliciesList(context)),
        set: adminProc.admin.policies.set.handler(({ context, input }) => admConn.adminSetPolicy(context, input)),
      },
      people: {
        skills: adminProc.admin.people.skills.handler(({ context, input }) => admPeople.adminPeopleSkills(context, input)),
        connections: adminProc.admin.people.connections.handler(({ context, input }) => admPeople.adminPeopleConnections(context, input)),
        bots: adminProc.admin.people.bots.handler(({ context, input }) => admPeople.adminPeopleBots(context, input)),
      },
      bots: {
        transferPreview: adminProc.admin.bots.transferPreview.handler(({ context, input }) => admBots.adminTransferPreview(context, input)),
        transfer: adminProc.admin.bots.transfer.handler(({ context, input }) => admBots.adminTransferBot(context, input)),
      },
      notifications: {
        prefs: adminProc.admin.notifications.prefs.handler(({ context }) => adminNotificationsPrefs(context)),
        setPref: adminProc.admin.notifications.setPref.handler(({ context, input }) => adminNotificationsSetPref(context, input)),
        setDigestHour: adminProc.admin.notifications.setDigestHour.handler(({ context, input }) => adminNotificationsSetDigestHour(context, input)),
      },
      budget: {
        overview: adminProc.admin.budget.overview.handler(({ context }) => bud.budgetOverview(context)),
        set: adminProc.admin.budget.set.handler(({ context, input }) => bud.budgetSet(context, input)),
        setMoney: adminProc.admin.budget.setMoney.handler(({ context, input }) => bud.budgetSetMoney(context, input)),
        dismissNudge: adminProc.admin.budget.dismissNudge.handler(({ context }) => bud.budgetDismissNudge(context)),
      },
      prices: {
        list: adminProc.admin.prices.list.handler(({ context }) => bud.pricesList(context)),
        set: adminProc.admin.prices.set.handler(({ context, input }) => bud.pricesSet(context, input)),
        reset: adminProc.admin.prices.reset.handler(({ context, input }) => bud.pricesReset(context, input)),
      },
      usage: adminProc.admin.usage.handler(({ context, input }) => adminUsage(context, input)),
      ratings: {
        summary: adminProc.admin.ratings.summary.handler(({ context, input }) => adminRatingsSummary(context, input)),
        list: adminProc.admin.ratings.list.handler(({ context, input }) => adminRatingsList(context, input)),
      },
      audit: adminProc.admin.audit.handler(({ context, input }) => adminAudit(context, input)),
      pluginsApi: {
        list: adminProc.admin.pluginsApi.list.handler(({ context }) => admPa.adminPluginsApiList(context)),
        preview: adminProc.admin.pluginsApi.preview.handler(({ context, input }) => plg.pluginsPreview(context, input, true)),
        install: adminProc.admin.pluginsApi.install.handler(({ context, input }) => plg.pluginsInstall(context, input, { scope: input.scope })),
        addSource: adminProc.admin.pluginsApi.addSource.handler(({ context, input }) => src.sourcesSave(context, input, { scope: input.scope })),
        setScope: adminProc.admin.pluginsApi.setScope.handler(({ context, input }) => admPa.adminPluginsApiSetScope(context, input)),
        remove: adminProc.admin.pluginsApi.remove.handler(({ context, input }) => admPa.adminPluginsApiRemove(context, input)),
      },
      installRequests: {
        list: adminProc.admin.installRequests.list.handler(({ context }) => admPa.adminInstallRequestsList(context)),
        approve: adminProc.admin.installRequests.approve.handler(({ context, input }) => admPa.adminInstallRequestApprove(context, input)),
        reject: adminProc.admin.installRequests.reject.handler(({ context, input }) => admPa.adminInstallRequestReject(context, input)),
      },
      orgPolicy: {
        get: adminProc.admin.orgPolicy.get.handler(({ context }) => admPa.adminOrgPolicyGet(context)),
        set: adminProc.admin.orgPolicy.set.handler(({ context, input }) => admPa.adminOrgPolicySet(context, input)),
      },
      kb: {
        list: adminProc.admin.kb.list.handler(({ context }) => admKb.adminKbList(context)),
        create: adminProc.admin.kb.create.handler(({ context, input }) => admKb.adminKbCreate(context, input)),
        update: adminProc.admin.kb.update.handler(({ context, input }) => admKb.adminKbUpdate(context, input)),
        archive: adminProc.admin.kb.archive.handler(({ context, input }) => admKb.adminKbArchive(context, input)),
        gaps: adminProc.admin.kb.gaps.handler(({ context, input }) => kbGaps.adminKbGaps(context, input)),
        gap: adminProc.admin.kb.gap.handler(({ context, input }) => kbGaps.adminKbGap(context, input)),
        facts: adminProc.admin.kb.facts.handler(({ context, input }) => kbFacts.adminKbFactsList(context, input)),
        factsAdd: adminProc.admin.kb.factsAdd.handler(({ context, input }) => kbFacts.adminKbFactsAdd(context, input)),
        factsUpdate: adminProc.admin.kb.factsUpdate.handler(({ context, input }) => kbFacts.adminKbFactsUpdate(context, input)),
        factsDelete: adminProc.admin.kb.factsDelete.handler(({ context, input }) => kbFacts.adminKbFactsDelete(context, input)),
        factsCheck: adminProc.admin.kb.factsCheck.handler(({ context, input }) => kbFacts.adminKbFactsCheck(context, input)),
      },
      kbEmbedding: {
        get: adminProc.admin.kbEmbedding.get.handler(({ context }) => admKb.adminKbEmbeddingGet(context)),
        set: adminProc.admin.kbEmbedding.set.handler(({ context, input }) => admKb.adminKbEmbeddingSet(context, input)),
        setRerank: adminProc.admin.kbEmbedding.setRerank.handler(({ context, input }) => admKb.adminKbSetRerank(context, input)),
        check: adminProc.admin.kbEmbedding.check.handler(({ context, input }) => admKb.adminKbEmbeddingCheck(context, input)),
      },
      memoryReview: {
        get: adminProc.admin.memoryReview.get.handler(({ context }) => adminMemoryReviewGet(context)),
        set: adminProc.admin.memoryReview.set.handler(({ context, input }) => adminMemoryReviewSet(context, input)),
      },
      proactive: {
        get: adminProc.admin.proactive.get.handler(({ context }) => adminProactiveGet(context)),
        set: adminProc.admin.proactive.set.handler(({ context, input }) => adminProactiveSet(context, input)),
      },
      voice: {
        get: adminProc.admin.voice.get.handler(({ context }) => adminVoiceGet(context)),
        set: adminProc.admin.voice.set.handler(({ context, input }) => adminVoiceSet(context, input)),
      },
      features: {
        get: adminProc.admin.features.get.handler(({ context }) => adminFeaturesGet(context)),
        set: adminProc.admin.features.set.handler(({ context, input }) => adminFeaturesSet(context, input)),
      },
    },
    auth: {
      reauth: authed.auth.reauth.handler(async ({ context, input }) => {
        const ok = await context.deps.auth.api.verifyPassword({ body: { password: input.password }, headers: context.headers }).then(() => true, () => false)
        if (!ok) throw new ORPCError('UNAUTHORIZED', { message: 'Mật khẩu không đúng' })
        await context.deps.systemDb.update(schema.session).set({ reauthAt: new Date() }).where(eq(schema.session.id, context.sessionId))
        return { ok: true as const }
      }),
    },

  })
}

const toSection = (r: { id: string; spaceId: string; name: string }) => ({ id: r.id, spaceId: r.spaceId, name: r.name })

/** SectionError của @aris/db thành lỗi RPC. */
function rpcSectionError(e: unknown): never {
  if (e instanceof SectionError) throw new ORPCError(e.code === 'INVALID' ? 'BAD_REQUEST' : e.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'CONFLICT', { message: e.message })
  throw e
}

/** Model dùng được ở space, kèm host để khớp tệp nhập. Đọc qua RLS như setModels: nhà cung cấp riêng của người khác không lộ. */
async function spaceModels(context: UserCtx & { orgId: string }, spaceId: string): Promise<ModelChoice[]> {
  const seen = new Set((await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select({ id: schema.modelCredential.id }).from(schema.modelCredential))).map((c) => c.id))
  const creds = (await credentialsForSpace(context.deps.systemDb, context.orgId, spaceId)).filter((c) => seen.has(c.id))
  return creds.flatMap((c) => c.models.map((m) => ({ credentialId: c.id, modelId: m, label: `${c.label} · ${m}`, host: providerOf(c.baseUrl) })))
}

/** Tệp đội là dữ liệu ngoài: kiểm chặt, lỗi thành BAD_REQUEST với câu tiếng Việt của parseTeamFile. */
function teamOrThrow(text: string) {
  const r = parseTeamFile(text)
  if (!r.ok) throw new ORPCError('BAD_REQUEST', { message: r.error })
  return r.file
}

/** Bot của space có thể đưa vào đội: chưa lưu trữ, không xoá (RLS), kèm lý do nếu người gọi không xuất được. */
async function teamBots(context: UserCtx & { orgId: string }, spaceId: string) {
  const { admin } = await spaceRole(context, spaceId)
  const rows = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.bot).where(and(eq(schema.bot.spaceId, spaceId), isNull(schema.bot.archivedAt))))
  return { admin, rows: rows.map((b) => ({ bot: b, reason: teamBotReason(b, { userId: context.user.id, admin }) })) }
}

/** Tệp nhập là dữ liệu ngoài: kiểm chặt, lỗi thành BAD_REQUEST với câu tiếng Việt của parseBotFile. */
function fileOrThrow(text: string) {
  const r = parseBotFile(text)
  if (!r.ok) throw new ORPCError('BAD_REQUEST', { message: r.error })
  return r.file
}

/** Space đích của lần nhập: người nhập phải là thành viên, và space thuộc tổ chức đang dùng (đọc qua RLS). */
async function importSpace(context: UserCtx, spaceId: string) {
  await spaceRole(context, spaceId)
  const [sp] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select({ id: schema.space.id }).from(schema.space).where(eq(schema.space.id, spaceId)))
  if (!sp) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
}

/** BotLifecycleError của @aris/db thành lỗi RPC, lời giữ nguyên. */
function rpcLifecycleError(e: unknown): never {
  if (e instanceof BotLifecycleError) throw new ORPCError(e.code === 'INVALID' ? 'BAD_REQUEST' : e.code, { message: e.message })
  throw e
}

/** Đổi tên, xoá section: owner hoặc admin của space chứa section; section không thấy được thì NOT_FOUND. */
async function sectionAdmin(context: UserCtx & { orgId: string }, id: string) {
  const [sec] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select().from(schema.botSection).where(eq(schema.botSection.id, id)))
  if (!sec) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy section' })
  const { admin } = await spaceRole(context, sec.spaceId)
  if (!admin) throw new ORPCError('FORBIDDEN', { message: 'Cần là quản trị space để đổi tên hay xoá section' })
}

/** Bot cha chưa lưu trữ của bot (theo createdByBotId); null nếu không có. */
async function parentOfBot(tx: Parameters<Parameters<typeof withTenant>[2]>[0], b: { createdByBotId: string | null }) {
  if (!b.createdByBotId) return null
  const [p] = await tx.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot }).from(schema.bot).where(and(eq(schema.bot.id, b.createdByBotId), isNull(schema.bot.archivedAt)))
  return p ?? null
}

export function toBot(b: typeof schema.bot.$inferSelect, parent: { id: string; name: string; mascot: string } | null = null) {
  return {
    id: b.id, spaceId: b.spaceId, name: b.name, mascot: b.mascot as never, description: b.description,
    instructions: b.instructions, modelProvider: b.modelProvider, modelId: b.modelId, thinking: b.thinking,
    engine: b.engine === 'agent' ? 'agent' as const : 'dsh' as const, agent: b.agent as 'codex' | null, agentComputerId: b.agentComputerId, agentModel: b.agentModel,
    fleetEnabled: b.fleetEnabled, sectionId: b.sectionId, parent: parent as { id: string; name: string; mascot: never } | null,
    linked: b.createdByBotId != null, costReport: b.costReport, ownerId: b.ownerId, approvalMode: b.approvalMode as ApprovalMode,
  }
}
