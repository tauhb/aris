import { staleStops } from './stale-stops.ts'
import { timingSafeEqual } from 'node:crypto'
import { writeMachineFile, type ChunkedFile } from './computers/file-transfer.ts'
import { automationPaused, mailHold } from '@aris/contracts/automation-paused'
import { existsSync } from 'node:fs'
import { totalmem } from 'node:os'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { IMPROVE_LIMITS, LIB_LIMITS, redactKeys, SIDE_IDLE_DAYS } from '@aris/contracts'
import { selfFromEnv, type SourceNet } from '@aris/contracts/source-egress'
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { botHasIssueTable, DEFAULT_TIMEZONE, cleanupTables, deleteIdleSideChats, failOrphanSideEntries, MAX_FILE_BYTES, backfillBotVersions, notifyCard, notifyIn, orgPolicyOf, type SealedDelete, recoverImprovements, pruneDecisions, pruneGroupRoutes, pruneMemoryChanges, purgeFiles, purgeMail, purgeWorkflowData, ModuleGate, schema, workflowLinkSecret, type Db, type WaitingCardRow } from '@aris/db'
import { askJudge, askRoute } from './bots/group-route-model.ts'
import { GroupRouter } from './bots/group-router.ts'
import { groupRoutes } from './bots/group-routes.ts'
import { handleGroupPassCall, isGroupPassCall } from './bots/group-pass.ts'
import { Groups, isGroupReadCall } from './bots/groups.ts'
import { purgeBotSessions } from './bots/purge.ts'
import { purgeSealed, sweepSealed } from './sealed/purge.ts'
import { sweepDeletedBots, sweepGroupSessions } from './session-dirs.ts'
import { BotMessages, isBotMessageCall } from './bots/messages.ts'
import { DoneGuard } from './done-guard.ts'
import { PromiseSweeper } from './promises/sweeper.ts'
import { BotSettings, botSettingsRoutes, isBotRestoreCall, isBotSettingsCall, isBotVersionsCall } from './bot-settings.ts'
import { Approvals } from './computers/approvals.ts'
import { autoJudge } from './approvals/auto.ts'
import { Fleet, FLEET_HARD_TOOLS, isFleetCall } from './bots/fleet.ts'
import { Parking } from './approvals/parking.ts'
import { CARD_SWEEP_MS, CardSweeper } from './approvals/card-sweeper.ts'
import { Gate, isApprovalCall } from './approvals/gate.ts'
import { IssueWorkRunner, issueWorkRoutes } from './issue-work.ts'
import { BudgetParking } from './budget-parking.ts'
import { budgetRoutes } from './budget-routes.ts'
import { isSecretsCall, Redactors } from './secrets/redact.ts'
import { handleSecretHttpCall, isSecretHttpCall, secretEnv } from './secrets/http.ts'
import type { SafeFetchOptions } from './secrets/egress.ts'
import { WEB_NET, WebFetchCalls, checkLinkVia, webFetch, type WebFetchNet } from './web-fetch.ts'
import { KbLibrarian } from './kb/librarian/job.ts'
import { KbFactChecker } from './kb/fact-check.ts'
import { KbGapDrafter } from './kb/gap-draft.ts'
import { KbGapGrouper } from './kb/gap-group.ts'
import { KbIngest } from './kb/ingest.ts'
import { makeListerFor, probeSync, type KbSyncNets } from './kb/sync/index.ts'
import { KbSync } from './kb/sync/runner.ts'
import { CitationBook, citeAndMark } from './kb/citations.ts'
import { isKbCall, KbCalls } from './kb/calls.ts'
import { probeCompanyEmbedding } from './kb/embed.ts'
import { SEARCH_NET, type SearchNet } from './web-search/chain.ts'
import { WebSearchCalls } from './web-search/calls.ts'
import { EphemeralSecrets, isSecretRequestCall, SecretRequests, secretRoutes } from './secrets/request.ts'
import { Human, humanRoutes, isHumanCall } from './human.ts'
import { approvalRoutes } from './approvals/routes.ts'
import { handleBridgeCall, readBotFileBytes, type BridgeCall, type BridgeResult } from './computers/bridge-calls.ts'
import { DockerApi, dockerSocket } from './computers/docker-api.ts'
import { containerHubUrl, DockerProvider } from './computers/docker-provider.ts'
import { Activity } from './computers/activity.ts'
import { ScreenOwners } from './computers/screen-owner.ts'
import { ComputerHub } from './computers/hub.ts'
import { LateBound } from './computers/late-bound.ts'
import { defaultRamMb } from './computers/budget.ts'
import { ComputerManager, type RamOptions } from './computers/manager.ts'
import { ProcessProvider } from './computers/process-provider.ts'
import { attachHandEndpoint, attachStreamEndpoint } from './computers/streams.ts'
import { reconcile } from './computers/reconcile.ts'
import { DEFAULT_IDLE, Reaper, type IdleConfig } from './computers/reaper.ts'
import { computerRoutes } from './computers/internal-routes.ts'
import { sweepLostComputers } from './computers/lost-notify.ts'
import { Leases } from './computers/lease.ts'
import { Needs } from './computers/need.ts'
import { Teach } from './computers/teach.ts'
import { frameSaver } from './computers/screen-calls.ts'
import type { ComputerProvider } from './computers/provider.ts'
import { RunnerHub } from './hub.ts'
import { AgentDetect } from './agents/detect.ts'
import { AgentSessions } from './agents/sessions.ts'
import { GITHUB_NET, type GithubNet } from './skill-github.ts'
import { handleSkillCall, isBuiltinSkill, isSkillCall, skillRoutes, type SkillCall } from './skills.ts'
import { askModel, MemoryReview } from './memory-review/review.ts'
import { Suggester } from './suggest.ts'
import { SideDesk } from './side.ts'
import { helperFor } from './helper-model.ts'
import { draftSkill } from './skill-draft.ts'
import { publicOriginOf, WorkflowEngine } from './workflows/engine.ts'
import { createWorkflowGmail } from './workflows/gmail.ts'
import type { StepServices } from './workflows/types.ts'
import { resendBotTasks } from './workflows/steps/bot-task.ts'
import { createWorkflowMailer, type MailOptions } from './workflows/mailer.ts'
import { WorkflowSweeper } from './workflows/sweeper.ts'
import { MailTrigger } from './workflows/mail-trigger.ts'
import { WorkflowCleanup } from './workflows/cleanup.ts'
import { ChannelEventDispatcher } from './workflows/channel-events.ts'
import { workflowRoutes } from './workflows/routes.ts'
import { attachBotWake, cancelBotRun, isWorkflowCall, WorkflowResultTool } from './workflows/result-tool.ts'
import { sessionOfRunId } from './session-thread.ts'
import { MemorySweep } from './memory-sweep/sweep.ts'
import { ProactiveNightly, PROACTIVE_TICK_MS } from './proactive/nightly.ts'
import { handleSkillSaveCall, isSkillSaveCall, skillSaveRoutes, type SkillSaveCall } from './skill-save.ts'
import { handleDraftsCall, isDraftsCall, type DraftsCall } from './drafts-card.ts'
import { handlePlotCall, isPlotCall, type PlotCall } from './plot.ts'
import { AppTools, isAppCall, type AppCall } from './app-tools.ts'
import { shouldRunDaily } from './table-cleanup.ts'
import { TableTools, isTableCall, isTableWriteCall, type TableCall } from './table-tools.ts'
import { IssueTools, isIssueCall, isIssueWriteCall, type IssueCall } from './issue-tools.ts'
import { WorkflowTools, isWorkflowDraftCall, type WorkflowDraftCall } from './workflow-tools.ts'
import { isWorkflowCallTool, WorkflowCallTools, type WorkflowCallCall } from './workflow-call-tools.ts'
import { AppPublicRequests, isAppPublicCall } from './app-public.ts'
import { isVoiceCall, VoiceTools, type VoiceCall } from './voice-tools.ts'
import type { VoiceFetch } from '@aris/contracts/voice'
import { handleSearchCardCall, isSearchCardCall, type SearchCardCall } from './web-search/card.ts'
import { CONNECTOR_NET, Connectors, isConnectorCall, type ConnectorCall } from './connectors/service.ts'
import type { ConnectorNet } from './connectors/client.ts'
import { ConnectRequests } from './connectors/connect-requests.ts'
import { connectorRoutes } from './connectors/routes.ts'
import { handleMemoryCall, isMemoryCall, type MemoryCall } from './memory.ts'
import { internalApp } from './internal-api.ts'
import { healthCheck } from './health.ts'
import { checkRunner } from './runner-process.ts'
import type { CompactionPolicy, RouteOverrides } from './profile.ts'
import { createScopeGuard } from './runner-scope.ts'
import { Projector } from './projector.ts'
import { RepeatGuard } from './approvals/repeat-guard.ts'
import { routineRoutes } from './routines/routes.ts'
import { Scheduler } from './routines/scheduler.ts'
import { TableRowDispatcher } from './routines/table-rows.ts'
import { isRoutineCall, RoutineTools } from './routines/tools.ts'
import { isWatchCall, WatchTools, watchCallDenied } from './watch/tools.ts'
import { guestCallAllowed, GUEST_TOOL_DENIED } from './guest/policy.ts'
import { createSealedScreen } from './sealed/policy.ts'
import { GuestTurns, isGuestCall, type GuestCall } from './guest/turns.ts'
import { guestCareOn } from './guest/feature.ts'
import { runGuestBrief } from './guest/brief.ts'
import { isRoomPassCall, RoomPass } from './room-pass.ts'
import { ISSUES_FLAG, MODULE_KEYS, type ModuleKey } from '@aris/contracts/modules'
import { isModuleCall, moduleCallDenied, moduleToolsOff } from './modules.ts'
import { isGuestSession, realBot, tryAsSession, type SessionKey } from './session-key.ts'
import { sha256Hex, Supervisor, type PromptInput } from './supervisor.ts'
import { defaultMaxRunners } from './runner-slots.ts'
import { TestSessions } from './bot-test/spec-source.ts'
import { BotTestRunner, recoverBotTestRuns } from './bot-test/runner.ts'
import { botTestRoutes } from './bot-test/routes.ts'
import { BotImprover } from './improve/analyze.ts'
import { improveRoutes } from './improve/routes.ts'
import { docsOnlyActive } from './kb/docs-only.ts'
import { TEST_TOOL_DENIED } from './approvals/test.ts'

export { Projector } from './projector.ts'
export { Supervisor } from './supervisor.ts'
export { Scheduler } from './routines/scheduler.ts'

export interface ComputerOptions { provider: 'process' | 'docker'; handListen?: string; handUrlForContainers?: string; handBin?: string; image?: string; /** Image, tên và mạng của container egress; thiếu thì aris-egress:dev, aris-egress, mạng bridge. */ egressImage?: string; egressName?: string; egressNetwork?: string; idle?: Partial<IdleConfig>; /** chờ máy ngoài online, mặc định 5 phút */ offlineWaitMs?: number; /** chờ người duyệt, mặc định 30 phút */ approvalTimeoutMs?: number
  /** Ngân sách RAM cho mọi máy (MB, mặc định 60% RAM host), thời gian chờ chỗ, mức rảnh tối thiểu để thu hồi màn. */
  ram?: Partial<RamOptions> }
export interface RuntimeOptions { db: Db; /** Thư hệ thống của bước Gửi tin (ARIS_SMTP_URL, ARIS_MAIL_FROM, ARIS_MAIL_OUTBOX); thiếu cả smtpUrl lẫn outboxFile thì thư bị từ chối rõ. */ mail?: MailOptions; /** Gốc web (ARIS_BASE_URL) để ghép previewUrl của trang App. */ baseUrl?: string; /** Tên miền riêng của trang App (ARIS_APP_ORIGIN): link công khai dùng nó, thiếu thì dùng baseUrl. */ appOrigin?: string; master: Buffer; dataDir: string; gatewayUrl: string; internalSecret: string; idleMs?: number; turnTimeoutMs?: number; /** Hạn tổng của một goal (ms), mặc định 60 phút. */ goalLimitMs?: number; sweepMs?: number; /** Trần runner cùng sống (ARIS_MAX_RUNNERS); mặc định theo RAM máy. */ maxRunners?: number; port?: number; /** Địa chỉ nghe cổng nội bộ (ARIS_INTERNAL_HOST), mặc định 127.0.0.1. */ internalHost?: string; computers?: ComputerOptions; /** ARIS_RUNNER_UID_BASE: mỗi space một uid riêng cho runner (bản cài trong container). */ runnerUidBase?: number; compaction?: Partial<CompactionPolicy>
  /** Host ngoài api.deepseek.com cũng coi là DeepSeek (host:port). Chỉ test đặt, vì mock gateway không nằm ở api.deepseek.com. */
  deepseekHosts?: string[]
  /** Địa chỉ của aris luôn chặn khi gọi nguồn API (ARIS_SELF_CIDRS, ARIS_SELF_HOSTS); thiếu thì chỉ nhóm luôn chặn mặc định. */
  sourceSelf?: SourceNet['self']
  /** Chỉ cho test: route riêng của từng model. Phần B thay bằng cột protocol. */
  routeOverrides?: RouteOverrides
  /** Chỉ cho test: chờ token đầu tiên của model trong chuỗi (ms), mặc định 180 giây. */
  firstEventMs?: number
  /** Chỉ cho test: chờ token đầu bao lâu (ms) thì báo kẹt; mặc định 20 giây ở bridge. */
  stuckMs?: number
  /** Chỉ cho test: bot rảnh bao lâu thì tóm tắt sẵn (ms); không đặt thì bridge dùng 180 giây. */
  warmIdleMs?: number
  /** Chu kỳ bộ lịch routine (ms), mặc định 15 giây. */
  routineTickMs?: number
  /** NC25b: chu kỳ quét Gmail của kích hoạt Email tới (ms), mặc định 5 phút (e2e đặt ngắn qua ARIS_WORKFLOW_MAIL_MS). */
  workflowMailMs?: number
  /** NC6b: chu kỳ việc nền Thủ thư (ms), mặc định 5 phút */
  kbLibrarianTickMs?: number
  /** Gốc API Composio (ARIS_COMPOSIO_URL, cùng biến với api); mặc định của Composio. */
  composioUrl?: string
  /** Địa chỉ gốc của Brave và Tavily (ARIS_BRAVE_URL, ARIS_TAVILY_URL, cùng biến với API); thiếu thì dùng địa chỉ chính thức. */
  searchUrls?: { brave?: string; tavily?: string }
  /** Điểm cuối Google cho kết nối (ARIS_GOOGLE_TOKEN_URL, ARIS_GOOGLE_MCP_GMAIL_URL, ARIS_GOOGLE_MCP_CALENDAR_URL, cùng tên với api); mặc định của Google. Vẫn đi bộ lọc mạng của kết nối. */
  google?: ConnectorNet['google']
  /** Chỉ cho test: mạng của secret_request (DNS, CA tự ký) và fetch của approval model. */
  testing?: { /** chu kỳ bộ quét đồng hồ workflow (ms), mặc định 15 giây */ workflowSweepMs?: number; secretNet?: Partial<SafeFetchOptions>; /** mạng của tool web_fetch (DNS giả, cổng, luật chặn) */ webNet?: Partial<WebFetchNet>; /** mạng của các nguồn tìm (DNS giả, CA, địa chỉ gốc giả) */ searchNet?: Partial<SearchNet>; /** mạng tải SKILL.md từ GitHub (DNS giả, CA, địa chỉ raw giả) */ githubNet?: Partial<GithubNet>; approvalFetch?: typeof fetch; /** mạng tới máy chủ MCP, OAuth giả của kết nối */ connectorNet?: ConnectorNet; /** chờ người nối nguồn (ms), mặc định 10 phút */ connectTimeoutMs?: number; /** mạng gọi nguồn API (DNS giả, luật luôn chặn thay thế) */ sourceNet?: Partial<SourceNet>; /** fetch của lượt rà memory (model giả) */ reviewFetch?: typeof fetch; /** thời gian tối đa mỗi câu thử (ms), mặc định 180 giây */ botTestCaseMs?: number; /** false: không rà memory sau lượt (test không chủ ý rà, kẻo lời gọi rà chen vào model giả) */ memoryReview?: boolean; /** đồng hồ của bộ lịch và tool routine */ now?: () => Date; /** chu kỳ bộ phát dòng mới trong bảng (ms), mặc định 15 giây */ tableRowMs?: number; /** mạng tới hãng giọng (GĐ 6B) */ voiceFetch?: VoiceFetch; /** fetch của embedding Kho (máy chủ giả) */ kbFetch?: typeof fetch; /** chu kỳ việc nạp Kho (ms), mặc định 5 giây */ kbIngestMs?: number; /** chu kỳ bộ chạy đồng bộ Kho (ms), mặc định 30 giây */ kbSyncMs?: number; /** mạng của đồng bộ Kho (DNS giả, cổng, địa chỉ GitHub giả...) đè lên mạng thật */ kbSyncNets?: Partial<KbSyncNets>; /** chu kỳ việc gom lỗ hổng Kho (ms), mặc định 15 phút */ kbGapMs?: number; /** chu kỳ việc viết nháp FAQ từ lỗ hổng (ms), mặc định 5 giây */ kbGapDraftMs?: number; /** chu kỳ việc chấm độ phủ dữ kiện (ms), mặc định 5 giây */ kbFactMs?: number; /** chu kỳ vòng dọn theo giờ (ms), mặc định 1 giờ */ pruneMs?: number } }
export interface Runtime {
  internalUrl: string; internalWsUrl: string; hubUrl: string; dataDir: string; supervisor: Supervisor; projector: Projector
  /** Lớp Module: đệm bộ module theo công ty và bot (test xoá đệm). */
  modules: ModuleGate
  budgetParking: BudgetParking
  issueWork: IssueWorkRunner
  scheduler: Scheduler; connectors: Connectors; botMessages: BotMessages; groups: Groups; computers: ComputerManager; computerHub: ComputerHub; approvals: Approvals; gate: Gate; fleet: Fleet; human: Human; botSettings: BotSettings; routineTools: RoutineTools; activity: Activity; reaper: Reaper; processProvider?: ProcessProvider; leases: Leases; screens: ScreenOwners; needs: Needs; teach: Teach; memoryReview: MemoryReview; memorySweep(o?: { now?: Date }): Promise<void>; kbLibrarian(o?: { now?: Date }): Promise<number>; proactive(o?: { now?: Date }): Promise<void>; redactors: Redactors; ephemeral: EphemeralSecrets; secretRequests: SecretRequests; connectRequests: ConnectRequests
  /** Lượt khách qua kênh (GĐ 6D). */
  guest: GuestTurns
  secretEnv(botId: string, runId: string | undefined, names: string[]): Promise<Record<string, string>>
  /** Xoá hẳn bot: dừng mọi phiên riêng và nhóm, xoá thư mục session riêng (thư mục nhóm xoá ở nền, xem groups.dropping). */
  purgeBot(botId: string): Promise<{ removed: number; stopped: boolean }>
  /** GĐ 3 đợt 4: xoá một cuộc trò chuyện mật (nút Xoá) và vòng quét quá hạn 60 ngày. */
  sealedPurge(threadId: string): Promise<SealedDelete>
  sealedSweep(o?: { now?: Date }): Promise<{ purged: number; failed: number; orphans: number }>
  /** NC19: bộ chạy workflow (test và eval gọi `start`). */
  workflowEngine: WorkflowEngine
  /** Xong các bước dọn lúc khởi động (đánh lỗi lượt còn sót, nối lại việc giao và lượt nhóm). Không bao giờ reject. */
  started: Promise<void>
  close(): Promise<void>
}

/** File chạy aris-hand cho provider process: ARIS_HAND_BIN hoặc bản build trong repo (`pnpm hand:build`). */
function resolveHandBin(): string {
  const p = process.env.ARIS_HAND_BIN ?? resolve(import.meta.dirname, '../../../machines/hand/bin/aris-hand')
  if (!existsSync(p)) throw new Error(`không thấy aris-hand ở ${p}; chạy \`pnpm hand:build\``)
  return p
}

function createDockerProvider(cfg: ComputerOptions): DockerProvider {
  return new DockerProvider({ api: new DockerApi(dockerSocket()), image: cfg.image ?? 'aris-computer:dev', egressImage: cfg.egressImage, egressName: cfg.egressName, egressNetwork: cfg.egressNetwork })
}

export async function startRuntime(o: RuntimeOptions): Promise<Runtime> {
  // Mốc trước khi mở listener: bước dọn lượt chờ chỉ đánh lỗi lượt tạo trước mốc này.
  const bootAt = new Date()
  // Mốc khởi động theo giờ CSDL (so với run.created_at do CSDL ghi).
  const dbBoot = await o.db.execute<{ t: Date | string }>(sql`select now() as t`).then((r) => new Date((r.rows ?? (r as unknown as Array<{ t: Date | string }>))[0]!.t)).catch(() => bootAt)
  // NC6: sổ số trích dẫn theo lượt; kb_search gán số, projector và lượt khách soát số khi bot trả lời.
  const citeBook = new CitationBook()
  const cite = citeAndMark(citeBook, o.db)
  const projector = new Projector(o.db, o.master, { dataDir: o.dataDir, redact: async (botId, text) => (await redactors.forUser(botId))(text), botRedactor: (botId) => redactors.forBot(botId), botRedactorVersion: () => redactors.version(), cite })
  const verify = async (scopeId: string, token: string) => {
    const [r] = await o.db.select().from(schema.runner).where(eq(schema.runner.scopeId, scopeId))
    if (!r) return false
    const a = Buffer.from(r.tokenHash), b = Buffer.from(sha256Hex(token))
    return a.length === b.length && timingSafeEqual(a, b)
  }
  const cfg: ComputerOptions = { handListen: '127.0.0.1:0', ...(o.computers ?? { provider: 'process' }) }
  // hand trong container đang chạy có thể nối lại trước khi manager tạo xong → chờ manager
  const managerRef = new LateBound<ComputerManager>()
  const activity = new Activity()
  const computerHub = new ComputerHub({
    listen: cfg.handListen!, verify: async (id, token) => (await managerRef.get()).verify(id, token),
    onState: (id, online) => {
      void managerRef.get().then((m) => online ? m.markOnline(id) : m.markOffline(id)).catch(() => {})
      if (online) void agentDetect.online(id).catch(() => {})
    },
  })
  await computerHub.listen()
  const agentDetect = new AgentDetect({ db: o.db, hub: computerHub })
  agentDetect.start()
  const processProvider = cfg.provider === 'process' ? new ProcessProvider({ dataDir: o.dataDir, handBin: cfg.handBin ?? resolveHandBin }) : undefined
  const docker = processProvider ? undefined : createDockerProvider(cfg)
  const provider: ComputerProvider = processProvider ?? docker!
  const hubUrl = docker ? (cfg.handUrlForContainers ?? containerHubUrl(Number(new URL(computerHub.url).port))) : computerHub.url
  if (docker) void docker.ensureEgress(new URL(hubUrl).host).catch((e) => console.error('egress:', (e as Error).message))
  const ramTotal = cfg.ram?.totalMb ?? defaultRamMb(docker ? await docker.hostMemory() : null, totalmem())
  // NC16: phiên chạy thử (thread kind 'test') dựng cấu hình từ spec của nháp; tra theo khoá phiên.
  const tests = new TestSessions({ db: o.db, master: o.master })
  const approvals = new Approvals({ tests, db: o.db, master: o.master, projector, timeoutMs: cfg.approvalTimeoutMs,
    resolve: async (id, path) => (await computerHub.call<{ path: string }>(id, 'fs.resolve', { path }, 5000)).path })
  const manager = new ComputerManager({ db: o.db, master: o.master, approvals, hub: computerHub, provider, hubUrl, activity, offlineWaitMs: cfg.offlineWaitMs,
    ram: { totalMb: ramTotal, waitMs: cfg.ram?.waitMs ?? 60_000, minIdleMs: cfg.ram?.minIdleMs ?? 60_000 } })
  managerRef.set(manager)
  const human = new Human({ db: o.db, projector, redact: (botId) => redactors.forBot(botId) })
  const ephemeral = new EphemeralSecrets()
  const redactors = new Redactors({ db: o.db, master: o.master, ephemeral })
  const envOf = (botId: string, runId: string | undefined, names: string[]) => secretEnv({ db: o.db, master: o.master, ephemeral }, botId, runId, names)
  const secretRequests = new SecretRequests({ db: o.db, master: o.master, ephemeral, projector, changed: () => redactors.invalidate() })
  const botSettings = new BotSettings({ db: o.db, master: o.master, projector, redact: (botId) => redactors.forBot(botId), updated: (botId) => supervisor.botUpdated(botId), inject: (botId, text) => supervisor.injectAll(botId, text) })
  const fleet = new Fleet({ db: o.db, master: o.master, projector, settings: botSettings, updated: (botId) => supervisor.botUpdated(botId), groupChanged: (t, r) => groups.changed({ threadId: t, removed: r }) })
  const parking = new Parking({ db: o.db, master: o.master, projector, gate: { parkRun: (runId) => gate.parkRun(runId) }, supervisor: () => supervisor })
  const promises = new PromiseSweeper({ db: o.db, master: o.master, projector, supervisor: () => supervisor })
  const budgetParking = new BudgetParking({ db: o.db, master: o.master, projector, supervisor: () => supervisor })
  const repeatGuard = new RepeatGuard()
  projector.setRepeatGuard(repeatGuard)
  const gate: Gate = new Gate({ db: o.db, master: o.master, projector, parking, redact: (botId) => redactors.forBot(botId), timeoutMs: cfg.approvalTimeoutMs, settings: botSettings, fleet,
    isExternal: (botId) => manager.usesExternal(botId), judge: (p) => autoJudge({ db: o.db, master: o.master, ephemeral, fetch: o.testing?.approvalFetch }, p),
    connectorOp: (p) => connectors.resolveOp(p), guest: (s, runId) => guest.stateOf(s, runId), repeat: repeatGuard, tests,
    workflows: { preview: (p) => workflowTools.preview(p) }, workflowCalls: { preview: (p) => workflowCalls.preview(p) } })
  const kbCalls = new KbCalls({ db: o.db, master: o.master, book: citeBook, fetch: o.testing?.kbFetch, taint: (p) => gate.taint(p) })
  const connectRequests = new ConnectRequests({ db: o.db, master: o.master, projector, timeoutMs: o.testing?.connectTimeoutMs })
  const connectorNet: ConnectorNet = o.testing?.connectorNet ?? { ...CONNECTOR_NET, ...(o.composioUrl ? { composio: { baseUrl: o.composioUrl } } : {}), ...(o.google ? { google: o.google } : {}) }
  const connectors: Connectors = new Connectors({ db: o.db, master: o.master, net: connectorNet, tests, redact: (botId) => redactors.forBot(botId), taint: (p) => gate.taint(p), connect: connectRequests, isWatchRun: (id) => scheduler.isWatchRun(id),
    sourceNet: async (orgId) => ({ allow: (await orgPolicyOf(o.db, orgId)).internalAllow, self: o.sourceSelf ?? selfFromEnv({}), ...o.testing?.sourceNet }) })

  const reaper = new Reaper({ db: o.db, master: o.master, hub: computerHub, manager, activity, provider, idle: { ...DEFAULT_IDLE, ...Object.fromEntries(Object.entries(cfg.idle ?? {}).filter(([, v]) => v !== undefined)) } })
  reaper.start()
  const closing = new AbortController()
  void reconcile({ db: o.db, provider, hub: computerHub, signal: closing.signal }).catch((e) => console.error('đối chiếu máy:', (e as Error).message))
  const leases = new Leases({ db: o.db, master: o.master, manager, saveFrame: frameSaver(o.db, o.master), activity })
  // Màn hình của bot (một Chromium): một phiên giữ tới hết lượt; Supervisor nhả khi phiên hết lượt (onTurnEnd).
  const screens = new ScreenOwners()
  const isWorkRun = async (runId: string) => (await o.db.select({ trigger: schema.run.trigger }).from(schema.run).where(eq(schema.run.id, runId)))[0]?.trigger === 'work'
  const needs = new Needs({ projector, leases })
  const teach = new Teach({ db: o.db, master: o.master, manager, leases, projector, saveFrame: frameSaver(o.db, o.master),
    prompt: (p) => supervisor.prompt(p), skillsChanged: (spaceId, botId) => supervisor.skillsChanged(spaceId, botId) })
  /** Lời gọi tool máy tính đang chạy, khoá `${scope}:${callId}`: runner nào cũng chỉ huỷ được lời gọi của chính nó. `conn` là kết nối runner đã gửi lời gọi. */
  const machineCalls = new Map<string, { ac: AbortController; scope: string; conn: object }>()
  /** `job`: lời gọi khác đụng máy (render_plot đọc tệp) dùng chung sổ huỷ; mặc định là tool máy tính. */
  const runMachineCall = (scope: string, m: Record<string, unknown>, conn: object, job?: (signal: AbortSignal) => Promise<BridgeResult>) => {
    const key = `${scope}:${String(m.callId)}`
    const ac = new AbortController()
    const entry = { ac, scope, conn }
    machineCalls.set(key, entry)
    return (job ? job(ac.signal) : handleBridgeCall({ manager, projector, db: o.db, master: o.master, baseUrl: o.baseUrl, scope, leases, needs, ephemeral, screens, isWorkRun, secretEnv: envOf }, m as unknown as BridgeCall, ac.signal))
      .finally(() => { if (machineCalls.get(key) === entry) machineCalls.delete(key) })
  }
  /** Tin của một lượt, từ runner hoặc từ phiên Codex. */
  const project = (m: Parameters<Projector['handle']>[0], scope?: string, lost?: () => boolean) => {
    supervisor.observe(m, scope)
    // Lượt kết thúc hoặc lỗi: bỏ bí mật tạm của lượt.
    if (typeof m.runId === 'string' && (m.type === 'error' || m.eventType === 'turn/end')) ephemeral.endRun(m.runId)
    const done = projector.handle(m, lost)
    // Lượt chạy thử kết thúc: thẻ teach hiện kết quả.
    if (typeof m.runId === 'string' && (m.type === 'error' || m.eventType === 'turn/end')) void done.then(() => teach.observeRun(m.runId as string)).catch(() => {})
    // Phiên vừa rảnh: gửi lượt routine đang chờ trong hàng. Tin của runner mang khoá phiên.
    const fromSession = typeof m.botId === 'string' ? tryAsSession(m.botId) : undefined
    if (fromSession && (m.type === 'error' || m.eventType === 'turn/end')) void done.then(() => supervisor.settled(fromSession))
    // Con của phiên xong (projector đã bỏ nó khỏi sổ): con cuối của phiên đã Dừng mà phiên không còn lượt thì nhả màn hình con có thể đang giữ. Phiên chưa Dừng thì không nhả ở đây, lượt tự mở của runner nhả ở turn/end của nó.
    if (fromSession && m.type === 'subagent' && m.phase === 'end') void done.then(() => supervisor.childEnded(fromSession)).catch(() => {})
    return done
  }
  const agents = new AgentSessions({ db: o.db, hub: computerHub, approvals, deliver: (m) => project(m) })
  // web_fetch của bot: provider `aris` trong bridge chuyển về đây để tải theo luật egress của aris (chặn mạng nội bộ, nối đúng IP đã kiểm).
  const appTools = new AppTools({ db: o.db })
  // Bot dựng nháp workflow (NC24): kiểm theo người của lượt; tra thao tác kết nối bằng lõi gọi kết nối chung với bước Gọi kết nối.
  const workflowTools = new WorkflowTools({ db: o.db, master: o.master, tests, projector, invoke: () => ({ db: o.db, master: o.master, net: connectorNet, sourceNet: async (orgId) => ({ allow: (await orgPolicyOf(o.db, orgId)).internalAllow, self: o.sourceSelf ?? selfFromEnv({}), ...o.testing?.sourceNet }) }) })
  const tableTools = new TableTools({ db: o.db, master: o.master, changed: (spaceId) => sweepWork(spaceId), readBotFile: (m, path) => readBotFileBytes(manager, m, path, MAX_FILE_BYTES) })
  const issueTools = new IssueTools({ db: o.db, master: o.master, kick: (spaceId) => sweepWork(spaceId) })
  /** Việc nền mới mở, hay issue vừa bị đổi: xử lý ngay, không đợi vòng quét. */
  const sweepWork = (spaceId: string) => { void issueWork.sweep(spaceId).catch((e) => console.error('[issue-work] sau khi tool ghi:', (e as Error).message)) }
  const appPublic = new AppPublicRequests({ db: o.db, projector, baseUrl: o.baseUrl, appOrigin: o.appOrigin })
  const voiceTools = new VoiceTools({ db: o.db, master: o.master, projector, fetch: o.testing?.voiceFetch })
  const webCalls = new WebFetchCalls({ net: () => ({ ...WEB_NET, ...o.testing?.webNet }), send: (scope, m) => { hub.send(scope, m) } })
  // web_search của bot: provider `aris` trong bridge gửi từng câu về đây, runtime chạy chuỗi tìm kiếm của công ty. Địa chỉ Brave, Tavily đọc từ cùng biến môi trường với API (như Composio); baseUrls khác chỉ test đặt.
  const searchCalls = new WebSearchCalls({ db: o.db, master: o.master, net: () => ({ ...SEARCH_NET, ...o.testing?.searchNet, baseUrls: { ...(o.searchUrls?.brave ? { brave: o.searchUrls.brave } : {}), ...(o.searchUrls?.tavily ? { tavily: o.searchUrls.tavily } : {}), ...o.testing?.searchNet?.baseUrls } }), deepseekHosts: o.deepseekHosts, send: (scope, m) => { hub.send(scope, m) } })
  const modules = new ModuleGate(o.db, () => new Date())
  const guardScope = createScopeGuard(o.db)
  const sealedScreen = createSealedScreen(o.db)
  const hub: RunnerHub = new RunnerHub(verify, (scope, m, conn) => guardScope(scope, m, () => onRunner(scope, m, conn), () => {
    // Bridge đang chờ kết quả của lời gọi: trả lỗi thay vì để treo.
    if (m.type === 'computer.call') hub.send(scope, { type: 'computer.result', callId: String(m.callId), ok: false, text: '[DENIED] không thuộc space này' })
  }), (scope, conn) => {
    // Runner mất kết nối (chết, hoặc bị kết nối mới của runner khởi động lại thay): bridge đã trả MACHINE_LOST cho tool, lệnh trên máy không còn ai chờ nên huỷ ngay thay vì chạy tới hết giờ.
    for (const c of machineCalls.values()) if (c.scope === scope && c.conn === conn) c.ac.abort()
    webCalls.abortConn(scope, conn)
    searchCalls.abortConn(scope, conn)
    void sideDesk.runnerClosed(scope).catch((e: Error) => console.warn(`[hỏi ngang] ${e.name}`))
  })
  function onRunner(scope: string, m: Parameters<Projector['handle']>[0] & Record<string, unknown>, conn: object): void {
    if (webCalls.handle(scope, m, conn) || searchCalls.handle(scope, m, conn)) return
    // NC23b: câu trả lời hỏi ngang từ bridge đi thẳng tới SideDesk, không qua supervisor.observe.
    if (m.type === 'side.chunk' || m.type === 'side.done' || m.type === 'side.failed') { supervisor.touch(scope); void sideDesk.onRunner(m as never, scope).catch((e: Error) => console.warn(`[hỏi ngang] ${e.name}`)); return }
    // Bridge báo lời gọi bị huỷ (bấm Dừng, quá giờ): huỷ lệnh trên máy. callId lạ thì bỏ qua; không tới supervisor.observe.
    if (m.type === 'computer.cancel') {
      machineCalls.get(`${scope}:${String(m.callId)}`)?.ac.abort()
      return
    }
    // Tool máy tính của bot: bridge gửi computer.call, runtime chuyển tới aris-hand rồi trả kết quả.
    if (m.type === 'computer.call') {
      // Điểm dịch duy nhất: bridge gửi khoá phiên trong trường botId. Từ đây trở xuống botId là bot thật, session là phiên gọi.
      // Khoá sai thì trả lỗi cho lời gọi đó (bridge đang chờ kết quả), không để ném lên hub.
      const session = tryAsSession(m.botId)
      if (!session) {
        console.error(`[runtime] computer.call có khoá phiên sai, bỏ lời gọi ${String(m.tool)}: ${String(m.botId)}`)
        hub.send(scope, { type: 'computer.result', callId: String(m.callId), ok: false, text: `[BAD_PARAMS] khoá phiên sai: ${String(m.botId)}` })
        return
      }
      m.session = session
      m.botId = realBot(session)
      if (m.tool === 'app.publish') m.tool = 'publish_app'
      // Phiên khách: chặn mọi lời gọi ngoài danh sách trước khi định tuyến (lớp thứ hai sau bridge, trước cửa duyệt).
      if (isGuestSession(session) && !guestCallAllowed(String(m.tool))) {
        hub.send(scope, { type: 'computer.result', callId: String(m.callId), ok: false, text: `[DENIED] ${GUEST_TOOL_DENIED}` })
        return
      }
      // Lượt Theo dõi (đọc mail/lịch, dữ liệu ngoài không tin được): chỉ bốn tool trong danh sách cho phép, mọi tool khác bị chặn trước khi định tuyến.
      const watchDenied = watchCallDenied((id) => scheduler.isWatchRun(id), m.runId as string | undefined, String(m.tool))
      if (watchDenied) {
        hub.send(scope, { type: 'computer.result', callId: String(m.callId), ok: false, text: watchDenied })
        return
      }
      // create_speech của khách chỉ dùng giọng mặc định của bot: khách không được chọn giọng khác (giọng nhân bản của người).
      if (isGuestSession(session) && m.tool === 'voice.speak' && m.args && typeof m.args === 'object') delete (m.args as Record<string, unknown>).voice
      const route = () => isApprovalCall(String(m.tool)) ? gate.handleCall(scope, m as unknown as BridgeCall)
        : isSecretsCall(String(m.tool)) ? redactors.handleCall(scope, m as unknown as BridgeCall)
        : isSecretHttpCall(String(m.tool)) ? handleSecretHttpCall({ db: o.db, master: o.master, ephemeral, redactors, net: o.testing?.secretNet }, scope, m as unknown as BridgeCall)
        : isSecretRequestCall(String(m.tool)) ? secretRequests.handleCall(scope, m as unknown as BridgeCall)
        : isBotSettingsCall(String(m.tool)) || isBotVersionsCall(String(m.tool)) ? botSettings.handleCall(scope, m as unknown as BridgeCall)
        : isFleetCall(String(m.tool)) ? fleet.handleCall(scope, m as unknown as BridgeCall)
        : isHumanCall(String(m.tool)) ? human.handleCall(scope, m as unknown as BridgeCall)
        : isGroupPassCall(String(m.tool)) ? handleGroupPassCall({ db: o.db, projector }, scope, m as never)
        : isGroupReadCall(String(m.tool)) ? groups.handleCall(scope, m as unknown as BridgeCall)
        : isBotMessageCall(String(m.tool)) ? botMessages.handleCall(scope, m as unknown as BridgeCall)
        : isRoutineCall(String(m.tool)) ? routineTools.handleCall(scope, m as unknown as BridgeCall)
        : isWatchCall(String(m.tool)) ? watchTools.handleCall(scope, m as unknown as BridgeCall)
        : isConnectorCall(String(m.tool)) ? connectors.handleCall(scope, m as unknown as ConnectorCall)
        : isSkillCall(String(m.tool)) ? handleSkillCall({ db: o.db, master: o.master, tests }, scope, m as unknown as SkillCall)
        // Bot tự lưu skill: thẻ skill_saved vào thread, danh mục đổi qua skills.changed.
        : isSkillSaveCall(String(m.tool)) ? handleSkillSaveCall({ db: o.db, master: o.master, projector, redact: (botId) => redactors.forBot(botId), changed: (spaceId) => supervisor.skillsChanged(spaceId), builtin: isBuiltinSkill }, scope, m as unknown as SkillSaveCall)
        // Biểu đồ: đọc tệp (nếu có) như read_file và huỷ được như tool máy tính.
        : isPlotCall(String(m.tool)) ? runMachineCall(scope, m, conn, (signal) => handlePlotCall({ db: o.db, manager, projector, redact: (botId) => redactors.forBot(botId) }, scope, m as unknown as PlotCall, signal))
        // Bản nháp email/bài đăng (NC23a): đăng thẻ drafts, không gọi ra ngoài.
        : isDraftsCall(String(m.tool)) ? handleDraftsCall({ db: o.db, projector, redact: (botId) => redactors.forBot(botId) }, scope, m as unknown as DraftsCall).then((r) => ({ type: 'computer.result' as const, callId: String(m.callId), ...r }))
        // Dòng tìm kiếm: bridge báo web_search vừa xong, runtime đăng thẻ cho người xem (model không đọc lại).
        : isSearchCardCall(String(m.tool)) ? handleSearchCardCall({ db: o.db, projector, redact: (botId) => redactors.forBot(botId) }, scope, m as unknown as SearchCardCall)
        // Tool khách (6D): tài liệu "Cho khách", gửi tệp, chuyển người. Phiên không phải khách thì handleCall từ chối.
        : isGuestCall(String(m.tool)) ? guest.handleCall(scope, m as unknown as GuestCall)
        // Chuyển lượt ở phòng Thành viên (6B): chỉ phiên thread phòng, lượt 'room' (RoomPass kiểm lại).
        : isRoomPassCall(String(m.tool)) ? roomPass.handleCall(scope, m as unknown as { callId: string; runId?: string; session?: SessionKey; args?: unknown })
        // Giọng (6B): list_voices, create_speech.
        : isVoiceCall(String(m.tool)) ? voiceTools.handleCall(scope, m as unknown as VoiceCall)
        // Kho kiến thức (NC6): tìm trong bộ gán cho bot; phiên khách chỉ bộ Dành cho khách.
        : isKbCall(String(m.tool)) ? kbCalls.handleCall(scope, m as unknown as BridgeCall)
        // Trang App (NC8b): list_apps, read_app đọc DB; publish_app đọc tệp trên máy bot nên đi đường máy (tên tool của bridge-calls là publish_app).
        : isAppCall(String(m.tool)) ? appTools.handleCall(scope, m as unknown as AppCall)
        // Bảng dữ liệu (NC18): list_tables ... change_table_columns, ghi bằng kết nối hệ thống với actor bot:<id>.
        : isTableCall(String(m.tool)) ? tableTools.handleCall(scope, m as unknown as TableCall)
        // Issues (GĐ 4): list_issues ... claim_issue, lớp theo vai trên cùng hàm ghi của Bảng.
        : isIssueCall(String(m.tool)) ? issueTools.handleCall(scope, m as unknown as IssueCall)
        // Dựng nháp workflow (NC24): list_workflows, get_workflow, workflow_guide, save_workflow_draft.
        : isWorkflowDraftCall(String(m.tool)) ? workflowTools.handleCall(scope, m as unknown as WorkflowDraftCall)
        // NC25b: bot gọi workflow (run_workflow, workflow_run_status), dưới tên người của lượt.
        : isWorkflowCallTool(String(m.tool)) ? workflowCalls.handleCall(scope, m as unknown as WorkflowCallCall)
        // request_public_app: thẻ duyệt app-public, chờ người duyệt; mật khẩu đi web → api, không qua đây.
        : isAppPublicCall(String(m.tool)) ? appPublic.request(scope, m as unknown as BridgeCall)
        // NC19: bot nộp kết quả cho bước Giao việc cho bot của workflow.
        : isWorkflowCall(String(m.tool)) ? workflowResult.handleCall(scope, m as unknown as { callId: string; botId: string; runId?: string; tool: string; args: unknown })
        : isMemoryCall(String(m.tool)) ? handleMemoryCall({ db: o.db, master: o.master, tests, projector, changed: (spaceId, botId) => supervisor.memoryChanged(spaceId, botId) }, scope, m as unknown as MemoryCall)
        : runMachineCall(scope, m, conn)
      // NC16: phiên chạy thử không giao việc cho bot khác, không đổi cài đặt, không quản lý bot con (lớp thứ hai sau cửa duyệt, phòng khi bridge vẫn gọi).
      const afterGate = () => isBotMessageCall(String(m.tool)) || isFleetCall(String(m.tool)) || isBotSettingsCall(String(m.tool)) || isBotRestoreCall(String(m.tool)) || isTableWriteCall(String(m.tool)) || isIssueWriteCall(String(m.tool))
        ? tests.get(session).then((ts): BridgeResult | Promise<BridgeResult> => (ts ? { type: 'computer.result', callId: String(m.callId), ok: false, text: `[DENIED] ${TEST_TOOL_DENIED}` } : route()))
        : route()
      // Lớp Module: lời gọi của module bot không có (công ty tắt hoặc bot không được gán) bị chặn trước khi định tuyến, kể cả khi phiên còn giữ tool cũ.
      // Phiên khách chưa áp module ở bước 0 (kb_search của khách xử lý ở bước 2).
      // Chỉ lời gọi của module mới chờ tra bộ module; mọi lời gọi khác đi đồng bộ như trước (không trễ, không đảo thứ tự).
      const gated = (): Promise<BridgeResult> => isGuestSession(session) || !isModuleCall(String(m.tool), m.args) ? afterGate() : modules.bot(m.botId as string).then((mods): BridgeResult | Promise<BridgeResult> => {
        const denied = moduleCallDenied(mods, String(m.tool), m.args)
        if (!denied) return afterGate()
        // approval.check: bridge đọc JSON quyết định; ok:false sẽ thành "Chưa kiểm được quyền chạy thao tác: …".
        const isCheck = m.tool === 'approval.check'
        return { type: 'computer.result', callId: String(m.callId), ok: isCheck, text: isCheck ? JSON.stringify({ verdict: 'deny', reason: denied }) : denied }
      }, (e): BridgeResult => {
        // Chỉ lỗi tra cứu vào đây; lỗi của afterGate() vẫn lộ ra như trước.
        console.error(`[runtime] không tra được module của bot ${String(m.botId)}:`, (e as Error).message)
        return { type: 'computer.result', callId: String(m.callId), ok: false, text: `[INTERNAL] không tra được module của bot: ${(e as Error).message}` }
      })
      // Trò chuyện mật (GĐ 3 đợt 4): lời gọi ngoài danh sách trắng bị chặn trước mọi định tuyến. Chỉ phiên `<bot>+<thread>` phải tra.
      const dispatch = (): Promise<BridgeResult> => {
        const screened = sealedScreen(session, { callId: String(m.callId), tool: String(m.tool) })
        return screened ? screened.then((no) => no ?? gated()) : gated()
      }
      // Mọi lời gọi tool qua approval.check: chờ turn/start đã nhận của lượt ghi xong rồi mới quyết định (projector.startRecorded).
      const starting = m.tool === 'approval.check' && typeof m.runId === 'string' ? projector.startRecorded(m.runId) : undefined
      const job = starting ? starting.catch(() => false).then((ok): BridgeResult | Promise<BridgeResult> => ok ? dispatch()
        : { type: 'computer.result', callId: String(m.callId), ok: false, text: '[INTERNAL] chưa ghi được lượt đang chạy, thử lại sau' }) : dispatch()
      // Che thêm một lần ở runtime cho kết quả tool của aris, phòng hook của bridge đổi.
      const safe = isSecretsCall(String(m.tool)) ? job : job.then(async (r) => {
        const x = r as { text?: unknown }
        if (typeof x.text !== 'string' || typeof m.botId !== 'string') return r
        try { return { ...r, text: (await redactors.forBot(m.botId))(x.text) } } catch { return { ...r, ok: false, text: '[INTERNAL] không che được bí mật trong kết quả' } }
      })
      void safe.then((r) => hub.send(scope, r as never))
      return
    }
    // Tin khác của runner cũng mang khoá phiên ở botId: khoá sai thì ghi log và bỏ tin, không để ném lên hub.
    const fromSession = typeof m.botId === 'string' ? tryAsSession(m.botId) : undefined
    if (typeof m.botId === 'string' && !fromSession) { console.error(`[runtime] tin ${m.type} của runner có khoá phiên sai, bỏ tin: ${m.botId}`); return }
    // `until` hỏng (NaN, vô hạn) thì bỏ tin, không coi là xoá nghỉ.
    if (m.type === 'model.rest' && (typeof m.key !== 'string' || !Number.isFinite(Number(m.until)))) { console.error('[runtime] tin model.rest sai, bỏ tin'); return }
    if (m.type === 'model.rest') { void supervisor.noteRest(scope, String(m.key), Number(m.until), m.kind === 'auth' ? 'auth' : 'limit').catch((e) => console.error('[runtime] model.rest:', (e as Error).message)); return }
    // Kết quả của model.skip chỉ có supervisor.skipModel chờ qua hub.waitFor.
    if (m.type === 'model.skip.result') return
    project(m, scope, () => !supervisor.alive(scope) || !hub.current(scope, conn))
  }
  await hub.listen()
  const writeToMachine = async (botId: string, rel: string, file: ChunkedFile, signal?: AbortSignal) => {
    const computerId = await manager.forBot(botId)
    await writeMachineFile({ sandbox: !(await manager.isExternal(computerId)), caps: async () => computerHub.info(computerId)?.caps, call: (method, params, followUp) => manager.call(botId, method, params, 60_000, { computerId, internal: followUp, signal }) }, rel, file)
  }
  const writeToAgentMachine = async (computerId: string, botId: string, rel: string, file: ChunkedFile, signal?: AbortSignal) => {
    await writeMachineFile({ sandbox: !(await manager.isExternal(computerId)), caps: async () => computerHub.info(computerId)?.caps, call: (method, params) => computerHub.call(computerId, method, params, 60_000, signal) }, `bots/${botId}/${rel}`, file)
  }
  const supervisor: Supervisor = new Supervisor({ writeToMachine, agents, writeToAgentMachine, db: o.db, master: o.master, hub, projector, dataDir: o.dataDir, gatewayUrl: o.gatewayUrl, idleMs: o.idleMs ?? 10 * 60_000, turnTimeoutMs: o.turnTimeoutMs ?? 10 * 60_000, goalLimitMs: o.goalLimitMs ?? 60 * 60_000, compaction: o.compaction, runnerUidBase: o.runnerUidBase, deepseekHosts: o.deepseekHosts, modelFetch: o.testing?.reviewFetch, signal: closing.signal, routeOverrides: o.routeOverrides, firstEventMs: o.firstEventMs, stuckMs: o.stuckMs, warmIdleMs: o.warmIdleMs, maxRunners: o.maxRunners ?? defaultMaxRunners(totalmem()), hasSideAsk: (scopeId) => sideDesk.busy(scopeId),
    parkAll: (p) => parking.parkAll(p), resumeParked: (spaceId, crashed) => parking.resumeSpace(spaceId, crashed), steerParked: (p, lost) => parking.steer(p, lost), releaseSteered: (runId) => parking.releaseSteered(runId), steeredText: (runId) => parking.steeredText(runId), steeredSent: (runId) => parking.steeredSent(runId), beforeSend: (runId, text) => promises.beforeSend(runId, text),
    modulesFor: async (botId) => {
      const s = await modules.bot(botId)
      const keys = MODULE_KEYS.filter((k) => s.has(k))
      // Dấu tables.issues không phải module nhưng đi cùng trường `modules` tới bridge: ép kiểu ở đây để không đổi supervisor.
      return s.has('tables') && await botHasIssueTable(o.db, botId) ? [...keys, ISSUES_FLAG as ModuleKey] : keys
    },
    activity, computerIdOf: (botId) => manager.computerIdOf(botId), connectorsFor: async (session) => (isGuestSession(session) ? [] : connectors.personaConnectors(realBot(session), session)), tests, guestDocsOnly: (session) => guest.stateOf(session)?.docsOnly, guestPassTo: (session) => guest.stateOf(session)?.passTo, roomPassTo: (session) => roomPass.namesFor(session), kbFor: async (session) => {
      const k = await kbCalls.kbFor(session)
      const ts = await tests.get(session)
      return ts ? { names: k.names, docsOnly: docsOnlyActive(ts.spec.kbDocsOnly, k.names) } : k
    }, onTurnEnd: (session) => screens.leave(session), redactUser: async (botId, text) => (await redactors.forUser(botId))(text),
    // cancelCards và noteFor nhận khoá phiên; mọi sổ thẻ lọc theo phiên, nên tin mới hay Dừng ở nhóm không đụng thẻ của phiên riêng cùng bot.
    cancelCards: async (key, why, opt) => { const keep = opt?.keep; approvals.cancelBot(key, why, keep); human.cancelBot(key, why, keep); secretRequests.cancelBot(key, why, keep); connectRequests.cancelBot(key, why, keep); appPublic.cancelBot(key, keep); await gate.cancelBot(key, why, keep); if (!opt?.keepParked) await parking.cancelParked(key, why, keep).catch((e) => console.error('[parking] bỏ thẻ đỗ:', (e as Error).message)) },
    hasWaitingCards: async (spaceId) => {
      if (gate.hasWaiting(spaceId)) return true
      const ids = approvals.waitingBots()
      if (!ids.length) return false
      return (await o.db.select({ id: schema.bot.id }).from(schema.bot).where(and(inArray(schema.bot.id, ids), eq(schema.bot.spaceId, spaceId))).limit(1)).length > 0
    },
    // Giữ theo bot thật: sweep chỉ hỏi khi lượt có thẻ waiting trong DB, mà lượt thuộc về bot; phiên nào đang chờ thì lượt vẫn không phải lượt treo.
    hasLiveCards: (botId) => gate.hasWaitingOf(botId) || human.hasWaitingOf(botId) || secretRequests.hasWaitingOf(botId) || appPublic.hasWaitingOf(botId) || connectRequests.hasWaitingOf(botId) || needs.hasWaitingOf(botId) || approvals.waitingBots().includes(botId),
    runnerLost: (spaceId) => { human.runnerLost(spaceId); secretRequests.runnerLost(spaceId); connectRequests.runnerLost(spaceId); appPublic.runnerLost(spaceId) }, noteFor: (key) => human.takeNote(key), onRunFailed: (runId): Promise<void> => { ephemeral.endRun(runId); return teach.observeRun(runId) } })
  const groups = new Groups({ db: o.db, master: o.master, projector, supervisor, dataDir: o.dataDir })
  const routeDeps = { db: o.db, master: o.master, fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal }
  const groupRouter = new GroupRouter({ db: o.db, master: o.master, signal: closing.signal, groups, redact: (spaceId) => redactors.forSpace(spaceId), ask: (p) => askRoute(routeDeps, p), judge: (p) => askJudge(routeDeps, p) })
  const guest = new GuestTurns({ db: o.db, master: o.master, supervisor, projector, redact: (botId) => redactors.forBot(botId), dataDir: o.dataDir, cite })
  const roomPass = new RoomPass({ db: o.db, master: o.master, redact: (botId) => redactors.forBot(botId) })
  // NC19: bộ chạy workflow. Bước Giao việc cho bot vào luồng bền bỉ của bot (threadForPerson); lượt bot kết thúc thì đánh thức bước đang chờ nó.
  const workflowSupervisor: StepServices['supervisor'] = {
    prompt: (p) => supervisor.prompt(p),
    failRun: (runId, message) => projector.failRun(runId, message),
    cancel: (runId, reason) => cancelBotRun({ db: o.db, projector, supervisor, sessionOf: (id) => sessionOfRunId(o.db, id) }, runId, reason),
  }
  const workflowGmail = createWorkflowGmail({ db: o.db, master: o.master, net: connectorNet })
  const workflowEngine = new WorkflowEngine({
    db: o.db, master: o.master, now: o.testing?.now, closing: closing.signal,
    svc: {
      supervisor: workflowSupervisor,
      askModel, helperFor, modelDeps: { db: o.db, master: o.master, fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal }, notify: notifyIn, publicUrl: publicOriginOf(o),
      linkSecret: workflowLinkSecret(o.master),
      gmail: workflowGmail,
      connectors: { db: o.db, master: o.master, net: connectorNet, sourceNet: async (orgId) => ({ allow: (await orgPolicyOf(o.db, orgId)).internalAllow, self: o.sourceSelf ?? selfFromEnv({}), ...o.testing?.sourceNet }) },
      mailer: createWorkflowMailer(o.mail),
    },
  })
  // NC19: routine ẩn của workflow (lịch, webhook, dòng bảng) gọi workflowEngine.start qua bộ lịch.
  const scheduler = new Scheduler({ db: o.db, master: o.master, supervisor, projector, tickMs: o.routineTickMs, now: o.testing?.now, workflows: workflowEngine,
    watch: { call: (botId, method, params, ms) => manager.call(botId, method, params, ms), net: o.testing?.secretNet } })
  // NC25b: bot gọi workflow; cửa duyệt dùng `preview` (thẻ, tự gọi), kết quả nhiễm lượt qua gate.
  const workflowCalls = new WorkflowCallTools({ db: o.db, master: o.master, engine: workflowEngine, taint: (p) => gate.taint(p), tests, projector })
  const workflowResult = new WorkflowResultTool({ db: o.db, master: o.master })
  attachBotWake(projector, workflowEngine, o.db)
  const workflowSweeper = new WorkflowSweeper({ db: o.db, engine: workflowEngine, now: o.testing?.now })
  // NC19: tin kênh khớp trigger.channel (apps/channels ghi workflow_event) → lần chạy workflow, đọc mỗi 15 giây.
  const channelEvents = new ChannelEventDispatcher({ db: o.db, master: o.master, engine: workflowEngine, now: o.testing?.now })
  // NC25b: thư tới Gmail của người bật khớp trigger.email → lần chạy, quét 5 phút một lần.
  const mailTrigger = new MailTrigger({ db: o.db, master: o.master, engine: workflowEngine, gmail: workflowGmail, now: o.testing?.now, mailerFrom: o.mail?.from, hold: mailHold() })
  const watchTools = new WatchTools({ db: o.db, isWatchRun: (id) => scheduler.isWatchRun(id) })
  const routineTools = new RoutineTools({ db: o.db, master: o.master, now: o.testing?.now, skip: (runId) => scheduler.skip(runId) })
  // Nhắn giữa bot: khôi phục lượt giao việc dở dang khi khởi động lại.
  const botMessages = new BotMessages({ db: o.db, master: o.master, projector, supervisor, groups, redact: (botId) => redactors.forBot(botId), now: o.testing?.now })
  // NC5 cơ chế C: báo xong khi chưa có kết quả thì gắn nhãn, nhắc một lần, rồi báo người.
  const doneGuard = new DoneGuard({ db: o.db, master: o.master, projector, bots: botMessages, redact: (botId) => redactors.forBot(botId), fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal })
  doneGuard.watch()
  // GĐ 4: việc nền của issue. Gắn trước bước đánh lỗi lượt sót để việc của lượt đó được đóng.
  const issueWork = new IssueWorkRunner({ db: o.db, master: o.master, projector, supervisor: () => supervisor, parking, budgetParking })
  projector.onFinish((runId, status, error) => issueWork.onRunEnd(runId, status, error))
  projector.onPark((runId) => { void issueWork.onPark(runId).catch((e) => console.error('[issue-work] sau khi đỗ:', (e as Error).message)) })
  projector.onCard((runId) => { void issueWork.onPark(runId).catch((e) => console.error('[issue-work] sau khi mở thẻ:', (e as Error).message)) })
  // GĐ 5F: rà memory sau lượt người của chủ bot ở thread riêng; chạy nền, không chặn câu trả lời.
  const memoryReview = new MemoryReview({
    db: o.db, master: o.master, projector, changed: (spaceId, botId) => supervisor.memoryChanged(spaceId, botId),
    redactModel: (botId) => redactors.forBot(botId), redactCard: (botId) => redactors.forUser(botId),
    fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal,
  })
  if (o.testing?.memoryReview !== false) memoryReview.attach(projector)
  // NC23a: gợi ý bước tiếp sau câu trả lời; nền, lỗi im lặng.
  const sideDesk: SideDesk = new SideDesk({ db: o.db, master: o.master, hub, ensureBot: (key) => supervisor.ensureForSide(key), redact: (botId) => redactors.forBot(botId), notify: async (ch) => { await o.db.execute(sql`select pg_notify('aris_events', ${ch})`) } })
  const suggester = new Suggester({ db: o.db, master: o.master, projector, redact: (botId) => redactors.forBot(botId), fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal })
  projector.onFinish(async (runId, status) => {
    if (status !== 'completed') return
    const [r] = await o.db.select({ threadId: schema.run.threadId }).from(schema.run).where(eq(schema.run.id, runId))
    if (r) suggester.afterRun({ runId, threadId: r.threadId })
  })
  // NC7: dọn memory hằng đêm (3 giờ sáng theo giờ sổ), kiểm mỗi giờ.
  const memorySweep = new MemorySweep({
    db: o.db, master: o.master, projector, changed: (spaceId, botId) => supervisor.memoryChanged(spaceId, botId),
    redactModel: (botId) => redactors.forBot(botId), fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal,
  })
  // NC21a: job đêm của trợ lý chủ động (sau 3:30 theo giờ người dùng), kiểm mỗi 15 phút.
  const proactive = new ProactiveNightly({
    db: o.db, master: o.master, redactModel: (botId) => redactors.forBot(botId), fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal,
  })
  // Có thứ tự: đánh lỗi lượt còn sót trước để thẻ của chúng được đóng và lượt trong hàng không bị chặn. Bước lỗi không làm bỏ bước sau.
  const log = (what: string) => (e: Error) => { console.error(`[khởi động] ${what}:`, e.message) }
  // NC19: xong phần đánh lỗi lượt còn sót thì workflow mới khôi phục (lượt bot chết giữa chừng thành bước bot_done failed, lượt chưa chạy được gửi lại).
  let restartFailedDone!: () => void
  const restartFailed = new Promise<void>((res) => { restartFailedDone = res })
  const started = (async () => {
    const freed = await projector.failRunningAfterRestart('runtime đã khởi động lại giữa lượt').catch((e) => { log('lượt còn sót')(e); return [] as SessionKey[] })
    // Lượt của người chưa bắt đầu (hàng bộ nhớ đã mất): lấy lại lời nhắn để gửi lại sau các bước nối lại khác.
    const pending = await projector.takeUserRunsAfterRestart('Hệ thống khởi động lại trước khi bot xử lý tin này. Tin không được tự gửi lại, bạn cần gửi lại tin.', dbBoot).catch((e) => { log('lượt chờ còn sót')(e); return [] as PromptInput[] })
    await projector.failStaleSubagentsOfAllBots().catch(log('thẻ subagent mồ côi'))
    await projector.closeOrphanCards().catch(log('thẻ chờ mồ côi'))
    // Lượt có quyền đã duyệt mà chưa ai gọi lại (runtime chết sau khi người duyệt) mở lại ở đây, trước các bước nối lại khác.
    await parking.closeStopped().catch(log('đóng lượt đã bấm Dừng'))
    await parking.resumeAll().catch(log('nối lại lượt đã duyệt'))
    await budgetParking.resendAfterRestart().catch(log('gửi lại lượt chờ ngân sách'))
    const rest = await issueWork.recover(pending).catch((e) => { log('gửi lại việc nền')(e); return pending })
    restartFailedDone()
    // Dọn thư mục session nhóm trước hai bước nối lại (chỗ đầu tiên mở runner), sau bước đánh lỗi lượt sót để không làm bước đó chậm đi: cặp đã rời hay nhóm đã lưu trữ thì xoá hết, cặp còn sống giữ segment hiện tại và ngay trước.
    await liveGroupSegments(o.db).then((live) => {
      const n = sweepGroupSessions(o.dataDir, live)
      if (n) console.log(`[khởi động] đã xoá ${n} thư mục session nhóm`)
    }).catch(log('dọn thư mục session nhóm'))
    // Bot đã xoá hẳn: session riêng không còn ai dùng (session nhóm của chúng đã rời nhóm nên bước trên xoá). o.db không qua RLS nên thấy dòng đã xoá.
    await o.db.select({ id: schema.bot.id, spaceId: schema.bot.spaceId }).from(schema.bot).where(isNotNull(schema.bot.deletedAt)).then((rows) => {
      // Chỉ mục tìm lịch sử chép chữ của các phiên vừa xoá: đánh dấu để vòng quét của supervisor bỏ.
      const n = sweepDeletedBots(o.dataDir, rows.map((r) => r.id), (id) => supervisor.markSearchIndex(rows.find((r) => r.id === id)!.spaceId))
      if (n) console.log(`[khởi động] đã xoá ${n} thư mục session riêng của bot đã xoá`)
    }).catch(log('dọn thư mục session của bot đã xoá'))
    supervisor.requeue(rest)
    await botMessages.resume(dbBoot).catch(log('khôi phục việc giao'))
    await groups.resume().catch(log('khôi phục lượt nhóm'))
    // Không chờ: model chậm không giữ bước khởi động.
    void groupRouter.sweep().catch(log('chọn bot trong nhóm'))
    // Lượt routine nối lại song song có thể đã thấy phiên còn bận. failRunningAfterRestart trả khoá phiên (riêng hay nhóm), xả hàng đúng phiên.
    for (const session of freed) void supervisor.settled(session)
  })().catch(log('khởi động')).finally(() => { restartFailedDone(); supervisor.requeue([]) })
  // NC19: khôi phục bước workflow dở (lượt bot đã kết thúc, bước running bỏ dở, lần chạy queued) trước khi bộ quét và lịch bắt đầu.
  // Chuỗi workflow chạy nền, không chặn serve và không làm lịch routine chờ lâu hơn trước NC19 (onFinish → nhắn bot → prompt có thể chờ runner cả phút).
  const workflowBoot = (async () => {
    await restartFailed
    if (closing.signal.aborted || automationPaused()) return
    await resendBotTasks({ db: o.db, master: o.master, supervisor: workflowSupervisor, before: dbBoot, signal: closing.signal }).catch((e: Error) => console.warn(`[khởi động] gửi lại việc giao bot lỗi ${e.name}`))
    if (closing.signal.aborted) return
    await scheduler.relaunchQueued().catch((e: Error) => console.warn(`[khởi động] gọi lại lần kích hoạt workflow dở lỗi ${e.name}`))
    await workflowEngine.recover().catch((e: Error) => console.warn(`[khởi động] khôi phục workflow lỗi ${e.name}`))
    if (!closing.signal.aborted) {
      workflowSweeper.start(o.testing?.workflowSweepMs ?? 15_000); channelEvents.start(o.testing?.workflowSweepMs ?? 15_000)
      mailTrigger.start(o.workflowMailMs ?? WORKFLOW_LIMITS.mailScanMinutes * 60_000)
    }
  })().catch((e: Error) => console.warn(`[khởi động] workflow lỗi ${e.name}`))
  scheduler.start(dbBoot)
  // NC16: bản đầu cho bot chưa có phiên bản; chạy nền, không chờ, lỗi chỉ ghi log.
  // NC16: lần chạy bộ câu thử còn dở từ trước khi khởi động lại không còn ai chạy: đánh dấu hỏng, dọn thread thử.
  await recoverBotTestRuns(o.db).catch((e: Error) => console.warn(`[khởi động] dọn bộ câu thử dở: ${e.message}`))
  // NC20: phiên Cải thiện bot đang phân tích dở từ trước khi khởi động lại: đánh dấu hỏng.
  await recoverImprovements(o.db, { olderThan: new Date() }).catch((e: Error) => console.warn(`[khởi động] dọn phiên cải thiện dở: ${e.name}`))
  void backfillBotVersions(o.db, o.master).catch((e: Error) => console.warn(`[khởi động] bản đầu của bot: ${e.message}`))
  const purgeBot = async (botId: string) => {
    const [b] = await o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
    const out = await purgeBotSessions({ supervisor, groups, dataDir: o.dataDir }, botId)
    // Thư mục đã xoá nhưng chỉ mục tìm lịch sử còn giữ chữ (gồm của trò chuyện mật).
    if (b && out.removed) {
      supervisor.markSearchIndex(b.spaceId)
      await supervisor.forgetSearchIndex(b.spaceId).catch((e) => console.error('[purge] dọn chỉ mục tìm kiếm:', (e as Error).name))
    }
    return out
  }
  const sealedDeps = { db: o.db, master: o.master, supervisor, dataDir: o.dataDir }
  // GĐ 3 đợt 4: trò chuyện mật tự xoá sau 60 ngày; quét lúc khởi động và mỗi giờ, mỗi lần một vòng.
  let sealedSweeping: Promise<unknown> = Promise.resolve()
  const sealedSweep = (x?: { now?: Date }) => {
    const next = sealedSweeping.then(() => sweepSealed(sealedDeps, x?.now))
    sealedSweeping = next.catch((e: Error) => console.warn(`[sealed] quét lỗi ${e.name}`))
    return next
  }
  void restartFailed.then(() => { if (!closing.signal.aborted) void sealedSweep().catch(() => {}) })
  const sealedTimer = setInterval(() => void sealedSweep().catch(() => {}), 3_600_000)
  const botTests = new BotTestRunner({ db: o.db, master: o.master, supervisor, tests, caseTimeoutMs: o.testing?.botTestCaseMs, ask: { db: o.db, master: o.master, fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal } })
  const kbGapGrouper = new KbGapGrouper({ db: o.db, master: o.master, now: o.testing?.now })
  const kbGapDrafter = new KbGapDrafter({ db: o.db, master: o.master, fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal })
  const improver = new BotImprover({ db: o.db, master: o.master, fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal })
  const kbFactChecker = new KbFactChecker({ db: o.db, master: o.master, fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal, calls: kbCalls, now: o.testing?.now })
  // Đồng bộ định kỳ của Kho (NC6c): mạng web/nguồn/kết nối dùng chung luật egress, test đè qua testing.kbSyncNets.
  const kbSyncNets: KbSyncNets = { web: { ...WEB_NET, ...o.testing?.webNet }, source: { allow: [], self: o.sourceSelf ?? selfFromEnv({}), ...o.testing?.sourceNet }, connector: connectorNet, ...o.testing?.kbSyncNets }
  const internal = internalApp(supervisor, o.internalSecret, { holdPrompt: (p) => issueWork.hold(p), sideAsk: (session, p) => sideDesk.ask(session, p), sideOwns: (session, p) => sideDesk.owns(session, p), sideCancel: (entryId) => sideDesk.cancel(entryId), fleetOff: (botId) => gate.cancelTools(botId, FLEET_HARD_TOOLS, 'fleet-off'), purge: purgeBot, sealedPurge: (threadId) => purgeSealed(sealedDeps, threadId), guestTurn: (p) => guest.run(p), guestPurge: (refs) => guest.purge(refs), guestOn: (p) => guestCareOn(o.db, p),
    modulesChanged: async (p) => {
      modules.invalidate(p.orgId)
      const keys = await supervisor.modulesChanged(p.orgId, p.botId)
      for (const botId of new Set(keys.map(realBot))) {
        try { await gate.cancelTools(botId, moduleToolsOff(await modules.bot(botId)), 'module-off') } catch (e) { console.error(`[runtime] modulesChanged huỷ thẻ ${botId}:`, (e as Error).message) }
      }
    },
    guestBrief: (p) => runGuestBrief({ db: o.db, master: o.master, redactModel: (botId) => redactors.forBot(botId), fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal }, p),
    kbSearch: (p) => kbCalls.trySearch(p), appAnswer: (p) => appPublic.answer(p), kbProbe: (p) => probeCompanyEmbedding(o.db, o.master, p, o.testing?.kbFetch),
    kbSyncProbe: (p) => probeSync({ db: o.db, master: o.master, nets: kbSyncNets }, p), gapGroup: (p) => kbGapGrouper.tick(p),
    skillDraft: (p) => draftSkill({ db: o.db, master: o.master, redact: (botId) => redactors.forBot(botId), fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal }, p) })
  internal.route('/internal/skills', skillSaveRoutes({ db: o.db, master: o.master, changed: (spaceId) => supervisor.skillsChanged(spaceId) }))
  internal.route('/internal/skills', skillRoutes({ db: o.db, master: o.master, changed: (spaceId) => supervisor.skillsChanged(spaceId), githubNet: () => ({ ...GITHUB_NET, ...o.testing?.githubNet }) }))
  internal.route('/internal/approvals', approvalRoutes(gate))
  internal.route('/internal/budget', budgetRoutes(budgetParking))
  internal.route('/internal/issue-work', issueWorkRoutes(issueWork))
  internal.route('/internal/bots', botSettingsRoutes(botSettings))
  internal.route('/internal/bot-tests', botTestRoutes({ db: o.db, supervisor, tests, runner: botTests }))
  internal.route('/internal/improve', improveRoutes({ db: o.db, master: o.master, improver }))
  internal.route('/internal/human', humanRoutes(human))
  internal.route('/internal/routines', routineRoutes(scheduler))
  internal.route('/internal/workflows', workflowRoutes(workflowEngine, { db: o.db, master: o.master, now: o.testing?.now }))
  internal.route('/internal/secrets', secretRoutes(secretRequests))
  internal.route('/internal/groups', groupRoutes(groups, groupRouter))
  internal.route('/internal/connectors', connectorRoutes({ db: o.db, master: o.master, net: () => connectorNet, requests: connectRequests, botUpdated: (botId) => supervisor.botUpdated(botId) }))
  internal.route('/internal/computer', computerRoutes({ db: o.db, master: o.master, hub: computerHub, manager, leases, needs, approvals, teach, agentDetect }))
  // Ngoài /internal/*: không cần khoá, chỉ trả cờ đúng/sai.
  const health = healthCheck({
    db: () => o.db.execute(sql`select 1`),
    docker: docker ? () => docker.ping() : null,
    runner: () => checkRunner(o.runnerUidBase),
  })
  internal.get('/health', async (c) => { const h = await health(); return c.json(h, h.ok ? 200 : 503) })
  // NC23b: mục hỏi ngang đang trả lời từ trước khi khởi động không còn lời gọi nào chạy; dọn xong mới nghe để không đè lên mục mới.
  await failOrphanSideEntries(o.db, { except: new Set() }).catch((e: Error) => console.warn(`[hỏi ngang] dọn mục mồ côi lỗi ${e.name}`))
  const server = serve({ fetch: internal.fetch, port: o.port ?? 0, hostname: o.internalHost ?? '127.0.0.1' })
  await new Promise<void>((r) => server.once('listening', () => r()))
  const internalUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const streams = attachStreamEndpoint({ server: server as unknown as import('node:http').Server, secret: o.internalSecret, hub: computerHub, manager, activity })
  const handEp = attachHandEndpoint({ server: server as unknown as import('node:http').Server, secret: o.internalSecret, hub: computerHub })
  const stops = staleStops(o.db, { supervisor, projector })
  const timer = setInterval(() => { void stops().catch((e: Error) => console.error('[dừng] quét:', e.message)); void supervisor.sweep(); void botMessages.sweep().catch(() => {}); void groupRouter.sweep().catch(() => {}); citeBook.sweep(); void recoverImprovements(o.db, { olderThan: new Date(Date.now() - IMPROVE_LIMITS.analyzeStaleMs) }).catch(() => {}) }, o.sweepMs ?? 60_000)
  // Hạn 24 giờ và nhắc 4 giờ của thẻ chờ người, tính từ DB nên sống qua restart. Bắt đầu quét sau khi thẻ mồ côi đã đóng.
  const OTHER_CARD_GRACE_MS = 5 * 60_000
  const expireCard = async (c: WaitingCardRow) => {
    if (c.kind === 'tool-approval' || c.kind === 'approval') {
      if (c.kind === 'tool-approval' ? gate.expire(c.messageId) : approvals.expire(c.messageId)) return
      // Thẻ đỗ (lượt đã đỗ khi runtime chết): từ chối theo hạn trong DB và đóng lượt nếu không còn quyền nào.
      if (c.kind === 'tool-approval' && await parking.expire(c)) return
      // Không còn lời chờ trong bộ nhớ: đóng thẻ ở DB để không bị quét lại mãi.
      const closed = await projector.updateCardIf(c.messageId, (card) => card.state === 'waiting' ? { ...card, state: 'timeout', doneAt: new Date().toISOString() } : undefined)
      if (closed && c.kind === 'tool-approval') await o.db.update(schema.approvalDecision).set({ verdict: 'deny', source: 'timeout', decidedAt: new Date() }).where(and(eq(schema.approvalDecision.cardMessageId, c.messageId), eq(schema.approvalDecision.verdict, 'ask')))
      return
    }
    // Thẻ chờ ngân sách: hạn là hạn của lượt đỗ, `budgetParking.sweep` huỷ lượt và đóng thẻ.
    if (c.kind === 'budget_stop') return
    // Câu hỏi, bí mật, kết nối, nhờ cầm máy, thẻ công khai: giữ bộ đếm riêng. Quá hạn thêm 5 phút mà thẻ vẫn mở (bộ đếm mất) thì đóng.
    if (Date.now() - c.expiresAt.getTime() >= OTHER_CARD_GRACE_MS) await projector.closeCard(c.messageId)
  }
  const cardSweeper = new CardSweeper({ db: o.db, expire: expireCard, remind: (c) => o.db.transaction((tx) => notifyCard(tx, c, true)), also: async (now) => { await sweepLostComputers(o.db, now); await parking.closeStopped().catch((e) => console.error('[parking] đóng lượt đã bấm Dừng:', (e as Error).message)); await budgetParking.sweep(now); await issueWork.sweep(); await promises.sweep(now).catch((e) => console.error('[promise] quét:', (e as Error).message)) } })
  void restartFailed.then(() => { if (!closing.signal.aborted) cardSweeper.start(o.sweepMs ?? CARD_SWEEP_MS) })
  const kbIngest = new KbIngest({
    db: o.db, master: o.master, fetch: o.testing?.kbFetch, signal: closing.signal,
    fetchPage: async (url, signal) => {
      const r = await webFetch(url, { ...WEB_NET, ...o.testing?.webNet, maxBodyChars: 2_000_000 }, signal)
      if (r.statusCode >= 400) throw Object.assign(new Error(`HTTP ${r.statusCode}`), { code: 'HTTP_ERROR', status: r.statusCode })
      return r.body.kind === 'html' ? { html: r.body.content, url: r.url } : { text: r.body.content, url: r.url }
    },
  })
  // Nhật ký quyết định duyệt và nhật ký sửa memory (NC7) giữ 90 ngày: mỗi giờ xoá dòng cũ hơn.
  let tableCleanupLast: Date | null = null
  // NC19: dọn lịch sử workflow cùng giờ (3 giờ theo giờ sổ), tách khỏi dọn bảng: lỗi bên nào không làm hỏng bên kia.
  // NC25b: kèm dọn thư đã xử lý / thư đã gửi của Email tới quá 30 ngày.
  const workflowCleanup = new WorkflowCleanup({ purge: async (now, shouldStop) => { const r = await purgeWorkflowData(o.db, now, { shouldStop }); if (!shouldStop()) await purgeMail(o.db, now); return r }, tz: DEFAULT_TIMEZONE, hour: 3 })
  const pruneTimer = setInterval(() => {
    const cutoff = new Date(Date.now() - 90 * 86_400_000)
    void pruneDecisions(o.db, cutoff).catch(() => console.warn('[nhật ký duyệt] dọn dòng cũ hơn 90 ngày lỗi'))
    void pruneMemoryChanges(o.db, cutoff).catch(() => console.warn('[nhật ký memory] dọn dòng cũ hơn 90 ngày lỗi'))
    void pruneGroupRoutes(o.db, cutoff).catch(() => console.warn('[nhóm] dọn nhật ký chọn bot cũ hơn 90 ngày lỗi'))
    void purgeFiles(o.db, o.testing?.now?.() ?? new Date()).catch((e: Error) => console.warn(`[tệp] dọn thùng rác và tệp tải dở lỗi ${e.name}`))
    void kbIngest.prune().catch(() => console.warn('[kho] dọn bộ lưu trữ và nhật ký tìm lỗi'))
    void kbFactChecker.nightly().catch((e: Error) => console.warn(`[kho] tự kiểm đêm lỗi ${e.name}`))
    // NC18: dọn bảng dữ liệu một lần mỗi ngày lúc 3 giờ theo giờ sổ (kết nối hệ thống).
    const now = o.testing?.now?.() ?? new Date()
    if (shouldRunDaily(tableCleanupLast, now, DEFAULT_TIMEZONE, 3)) {
      // đánh dấu sau khi dọn xong; lỗi thì vòng giờ sau thử lại
      void cleanupTables(o.db, now).then((r) => {
        tableCleanupLast = now
        if (r.history || r.events || r.columns || r.files) console.log(`[bảng] dọn: ${r.history} lịch sử, ${r.events} sự kiện, ${r.columns} cột, ${r.files} tệp`)
      }).catch((e: Error) => console.warn(`[bảng] dọn lỗi ${e.name}`))
    }
    void workflowCleanup.tick(now)
  }, o.testing?.pruneMs ?? 3_600_000)
  const kbTimer = setInterval(() => void kbIngest.tick().catch((e: Error) => console.warn(`[kho] nạp lỗi ${e.name}`)), o.testing?.kbIngestMs ?? 5_000)
  const kbGapTimer = setInterval(() => void kbGapGrouper.tick().catch((e: Error) => console.warn(`[kho] gom lỗ hổng lỗi ${e.name}`)), o.testing?.kbGapMs ?? 900_000)
  const kbGapDraftTimer = setInterval(() => void kbGapDrafter.tick().catch((e: Error) => console.warn(`[kho] viết nháp lỗi ${e.name}`)), o.testing?.kbGapDraftMs ?? 5_000)
  const kbFactTimer = setInterval(() => void kbFactChecker.tick().catch((e: Error) => console.warn(`[kho] kiểm độ phủ lỗi ${e.name}`)), o.testing?.kbFactMs ?? 5_000)
  const kbSync = new KbSync({ db: o.db, master: o.master, listerFor: makeListerFor({ db: o.db, master: o.master, nets: kbSyncNets, now: o.testing?.now }), signal: closing.signal, now: o.testing?.now })
  const tableRows = new TableRowDispatcher({ db: o.db, master: o.master, fire: (id, trigger, payload, chain) => scheduler.fire(id, trigger, payload, chain), now: o.testing?.now })
  const tableRowTimer = setInterval(() => void tableRows.tick().catch((e: Error) => console.warn(`[bảng] bộ phát lỗi ${e.name}`)), o.testing?.tableRowMs ?? 15_000)
  const kbSyncTimer = setInterval(() => { if (!automationPaused()) void kbSync.tick().catch((e: Error) => console.warn(`[kho] đồng bộ lỗi ${e.name}`)) }, o.testing?.kbSyncMs ?? 30_000)
  const kbEmbedTimer = setInterval(() => void kbIngest.backfill().catch((e: Error) => console.warn(`[kho] bù vector lỗi ${e.name}`)), 60_000)
  // NC6b: Thủ thư của Kho (chưng cất đêm, lint ngày, review tuần), kiểm mỗi 5 phút.
  const kbLibrarian = new KbLibrarian({
    db: o.db, master: o.master, fetch: o.testing?.reviewFetch, deepseekHosts: o.deepseekHosts, signal: closing.signal,
    redact: async (spaceId) => (spaceId ? redactors.forSpace(spaceId) : (t: string) => redactKeys(t)),
    checkLink: (url, signal) => checkLinkVia(url, { ...WEB_NET, ...o.testing?.webNet }, signal),
  })
  const kbLibTimer = setInterval(() => void kbLibrarian.tick().catch((e: Error) => console.warn(`[thủ thư] ${e.name}`)), o.kbLibrarianTickMs ?? LIB_LIMITS.tickMs)
  const proactiveTimer = setInterval(() => { if (!automationPaused()) void proactive.run().catch((e: Error) => console.warn(`[trợ lý chủ động] ${e.name}`)) }, PROACTIVE_TICK_MS)
  // NC23b: lúc khởi động mục hỏi ngang đang trả lời không còn lời gọi nào chạy; mỗi giờ xoá cuộc không hoạt động quá SIDE_IDLE_DAYS ngày.
  const sideTimer = setInterval(() => void deleteIdleSideChats(o.db, { before: new Date(Date.now() - SIDE_IDLE_DAYS * 86_400_000), limit: 500 }).catch((e: Error) => console.warn(`[hỏi ngang] dọn cuộc cũ lỗi ${e.name}`)), 3_600_000)
  const sweepTimer = setInterval(() => void memorySweep.run().catch((e: Error) => console.warn(`[dọn memory] ${e.name}`)), 3_600_000)
  return {
    internalUrl, internalWsUrl: internalUrl.replace('http', 'ws'), hubUrl: hub.url, dataDir: o.dataDir, supervisor, projector, modules, scheduler, connectors, botMessages, groups, computers: manager, computerHub, approvals, gate, fleet, human, botSettings, routineTools, activity, reaper, processProvider, leases, screens, needs, teach, memoryReview, budgetParking, issueWork, memorySweep: (x) => memorySweep.run(x), kbLibrarian: (x) => kbLibrarian.tick(x), proactive: (x) => proactive.run(x), redactors, ephemeral, secretRequests, connectRequests, guest, secretEnv: envOf, purgeBot, sealedPurge: (threadId) => purgeSealed(sealedDeps, threadId), sealedSweep, workflowEngine, started,
    async close() {
      cardSweeper.stop(); manager.shuttingDown(); clearInterval(timer); clearInterval(pruneTimer); clearInterval(sweepTimer); clearInterval(sideTimer); clearInterval(sealedTimer); sideDesk.close(); clearInterval(proactiveTimer); clearInterval(kbTimer); clearInterval(kbSyncTimer); clearInterval(tableRowTimer); clearInterval(kbEmbedTimer); clearInterval(kbLibTimer); clearInterval(kbGapTimer); clearInterval(kbGapDraftTimer); clearInterval(kbFactTimer); closing.abort(); webCalls.abortAll(); searchCalls.abortAll(); agentDetect.stop(); agents.stopAll(); agentDetect.stopLogins(); reaper.stop(); await memoryReview.close(); await suggester.close(); await doneGuard.close(); await memorySweep.idle(); await sealedSweeping; await proactive.idle(); await kbIngest.idle(); await kbSync.idle(); await kbLibrarian.idle(); await kbGapGrouper.idle(); await kbGapDrafter.idle(); await kbFactChecker.idle(); await improver.idle(); await scheduler.stop(); workflowCleanup.stop(); await workflowCleanup.idle(); await workflowSweeper.stop(); await channelEvents.stop(); await mailTrigger.stop(); await Promise.race([workflowEngine.idle(), new Promise<void>((r) => { setTimeout(r, 5000).unref() })]); await Promise.race([workflowBoot, new Promise<void>((r) => { setTimeout(r, 5000).unref() })]); await supervisor.stopAll(); await projector.flushAll(); await hub.close()
      streams.close(); handEp.close(); leases.stopAll(); teach.stopAll(); await processProvider?.stopAll(); await computerHub.close()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

/** Cặp (bot, nhóm) còn sống: thành viên chưa rời, chưa lưu trữ, của nhóm chưa lưu trữ, khoá `${botId}~${threadId}` → segment hiện tại. */
async function liveGroupSegments(db: Db): Promise<Map<string, number>> {
  const m = schema.groupMember, g = schema.botGroup
  const rows = await db.select({ botId: m.botId, threadId: g.threadId, segment: m.segment }).from(m).innerJoin(g, eq(g.id, m.groupId)).innerJoin(schema.bot, eq(schema.bot.id, m.botId))
    .where(and(isNull(m.removedAt), isNull(g.archivedAt), isNull(schema.bot.archivedAt)))
  return new Map(rows.map((r) => [`${r.botId}~${r.threadId}`, r.segment]))
}
