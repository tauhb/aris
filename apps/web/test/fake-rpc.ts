import { NOTIFICATION_CHANNELS, NOTIFICATION_TYPES, ownerBlockText, type ApiKeyItemT, type BotListItem, type GroupRouteT, type Member, type Message, type PluginDetailT, type PluginDiffT, type PluginPreviewT, type PluginRowT, type SourceDetailT, type SourcePreviewT, type SpaceMember, type SpaceRole, type StreamItem } from '@aris/contracts'
import { normalizeAllowList } from '@aris/contracts/source-egress'
import type { z } from 'zod'
import type { Rpc } from '../src/lib/rpc.ts'

type Item = z.infer<typeof StreamItem>
/** Dữ liệu giả không bắt buộc các trường NC6d (facts, openGaps, gapTopicId): thiếu thì như bộ chưa có dữ kiện hay nguồn thường. */
type KbCollectionFull = Awaited<ReturnType<Rpc['kb']['list']>>[number]
type KbCollectionVLike = Omit<KbCollectionFull, 'facts' | 'openGaps'> & { facts?: KbCollectionFull['facts']; openGaps?: number }
type KbSourceFull = Awaited<ReturnType<Rpc['kb']['sources']>>[number]
type KbSourceVLike = Omit<KbSourceFull, 'gapTopicId'> & { gapTopicId?: string | null }
type KbSyncVLike = Awaited<ReturnType<Rpc['kb']['syncs']['list']>>[number]
type KbHitVLike = Awaited<ReturnType<Rpc['kb']['trySearch']>>['hits'][number]
export interface FakeData {
  /** NC21a: today.overview; thiếu thì trợ lý chưa bật, không có gì chờ. */
  todayOverview?: import('@aris/contracts').TodayOverview
  /** NC21b: dữ liệu today.watches.list; create/update/remove ghi vào calls và sửa watches. */
  todayWatches?: { watches: import('@aris/contracts').WatchRow[]; bots: import('@aris/contracts').WatchBot[] }
  /** NC21b: nếu đặt, create/update/remove/done ném lỗi với câu này. */
  todayWatchError?: string
  /** NC21a: số nhẹ today.badge; thiếu thì lấy badge của todayOverview. */
  todayBadge?: number
  /** NC21a: công tắc cá nhân của Hôm nay (today.prefs); mặc định bật. */
  todayPrefs?: { enabled: boolean }
  /** NC21b: kênh chat của người dùng (notifications.chatLinks.list); thiếu thì rỗng. */
  chatLinks?: Array<{ channelId: string; kind: 'slack' | 'lark' | 'telegram' | 'zalo_bot' | 'zalo_personal'; channelName: string; botHandle: string | null; linked: boolean; linkedAt: string | null; byCode: boolean }>
  chatLinkIssue?: { code: string; expiresAt: string }
  /** NC20: admin.ratings; thiếu thì không có đánh giá nào. */
  adminRatings?: { summary?: Awaited<ReturnType<Rpc['admin']['ratings']['summary']>>; rows?: Awaited<ReturnType<Rpc['admin']['ratings']['list']>>['rows'] }
  /** GĐ 3: nếu đặt, runs.cancelParked ném lỗi này. */
  cancelParkedError?: string
  budgetOverview?: Awaited<ReturnType<Rpc['admin']['budget']['overview']>>
  priceList?: Awaited<ReturnType<Rpc['admin']['prices']['list']>>
  notifications: Array<{ id: string; type: string; severity: 'info' | 'warning' | 'critical'; title: string; body: string; link: string | null; actions: Array<{ id: string; label: string; link?: string }>; createdAt: string; read: boolean; resolved: boolean }>
  notificationPrefs: { types: Array<{ code: string; label: string; group: string; severity: 'info' | 'warning' | 'critical'; mandatoryInApp: boolean }>; channels: string[]; cells: Array<{ type: string; channel: string; enabled: boolean; locked: boolean; changed: boolean }> }
  adminNotificationPrefs: { cells: Array<{ type: string; channel: string; enabled: boolean; locked: boolean }>; timezone: string; digestHour: number; emailConfigured: boolean; emailFailed7d: number }
  /** GĐ1: dữ liệu waiting.list; thiếu thì không có gì chờ. */
  waiting?: { cards: import('@aris/contracts').WaitingItem[]; workflows: import('@aris/contracts/workflows').WorkflowApprovalView[]; focus: { by: string | null } | null }
  waitingError?: boolean
  /** GĐ1: khoá VAPID công khai; thiếu thì máy chủ chưa cấu hình thông báo đẩy. */
  pushKey?: string
  /** NC6: kb.status; thiếu thì chưa có model embedding, không phải quản trị. */
  kbStatus?: { embedding: boolean; isAdmin: boolean }
  /** NC6: bộ tài liệu cho kb.list (lọc theo space, bộ công ty hiện ở mọi space); kb.create thêm vào, kb.archive bỏ ra. */
  kbCollections?: KbCollectionVLike[]
  /** NC6: kb.list ném lỗi này cho space có trong bảng. */
  kbListError?: Record<string, Error>
  /** NC6: nguồn theo id bộ cho kb.sources. */
  kbSources?: Record<string, KbSourceVLike[]>
  /** NC6c: đồng bộ theo id bộ cho kb.syncs.list. */
  kbSyncs?: Record<string, KbSyncVLike[]>
  /** NC6c: lần chạy theo id đồng bộ cho kb.syncs.runs. */
  kbSyncRuns?: Record<string, unknown[]>
  /** NC6c: kb.syncs.driveStatus; mặc định đã nối. */
  kbDriveStatus?: Awaited<ReturnType<Rpc['kb']['syncs']['driveStatus']>>
  /** NC6c: kb.syncs.probe; mặc định qua, thấy 2 trang. */
  kbSyncProbe?: Awaited<ReturnType<Rpc['kb']['syncs']['probe']>>
  /** NC6: kết quả kb.trySearch. */
  kbHits?: KbHitVLike[]
  /** NC6d: kb.trySearch.reranked (null khi công ty tắt xếp hạng lại). */
  kbReranked?: boolean | null
  /** NC6d: chủ đề cho kb.gaps.list mặc định (test gaps tự thay cả kb.gaps). */
  kbGapTopics?: Array<Record<string, unknown>>
  /** NC6: kb.chunks theo id nguồn. */
  kbChunks?: Record<string, { total: number; items: unknown[] }>
  /** NC6: bots.kb.get/set theo id bot. */
  botKb?: Record<string, { collectionIds: string[]; docsOnly: boolean; required?: string[] }>
  /** NC6b: Thủ thư theo id bộ. */
  libState?: Record<string, any>
  libPages?: Record<string, any[]>
  libPage?: Record<string, any>
  libRevisions?: Record<string, any[]>
  libRevision?: Record<string, any>
  libProposals?: Record<string, any[]>
  libProposal?: Record<string, any>
  libIssues?: Record<string, any[]>
  libReviews?: Record<string, any[]>
  libReview?: Record<string, any>
  /** NC6b: lỗi ném theo tên thủ tục (vd 'decide', 'runNow'); ném một lần. */
  libError?: Record<string, Error>
  /** NC6: bots.kb.get / bots.kb.set ném lỗi này cho bot có trong bảng. */
  botKbGetError?: Record<string, Error>
  botKbSetError?: Record<string, Error>
  /** Thiếu vai trò, số người, bot, nhóm thì spaces.list lấy mặc định (chủ, 1 người, 0). */
  spaces: Array<{ id: string; name: string; isPersonal: boolean; role?: SpaceRole; people?: number; bots?: number; groups?: number }>
  /** Người trong từng space cho spaces.members; removeMember ném PRECONDITION_FAILED khi người đó còn bot. */
  spaceMembers?: Record<string, SpaceMember[]>
  /** Người trong công ty cho members.list. */
  orgMembers?: Array<z.infer<typeof Member>>
  bots: Array<z.infer<typeof BotListItem>>
  /** Bot đã lưu trữ: bots.archive chuyển sang đây, bots.restore chuyển về. Dạng bots.listArchived cũng được (thiếu trường thì lấy mặc định). */
  archivedBots: Array<z.infer<typeof BotListItem> | ArchivedBot>
  /** Nhóm đã lưu trữ cho groups.listArchived; groups.restore chuyển đi. */
  archivedGroups: ArchivedGroup[]
  sections: Array<{ id: string; spaceId: string; name: string }>
  models: Array<{ id: string; label: string; baseUrl: string | null; models: string[]; scope?: 'org' | 'personal'; spaceId?: string | null; active?: boolean; deepseek?: boolean; status?: 'ok' | 'down' | 'unknown'; authKind?: 'api_key' | 'chatgpt' | 'supergrok' | 'copilot'; planOwnerName?: string | null; planUsage?: { shortPercent: number; shortResetAt: number; weekPercent: number; weekResetAt: number } | null; restUntil?: Date | null; restKind?: 'limit' | 'auth' | null; nearLimit?: boolean; /** NC6: model embedding khai cho khoá. */ embeddingModel?: string | null; fallbackBots?: Record<string, number>; botCount?: number; botsLosingAll?: number; /** Kết quả thử gọi công cụ theo model. */ tools?: Record<string, boolean> }>
  /** Kết quả thử gọi công cụ mà models.check trả và ghi vào nhà cung cấp được kiểm. */
  checkTools?: Record<string, boolean>
  /** Kết quả thử gọi công cụ mà models.connect ghi vào nhà cung cấp vừa tạo. */
  connectTools?: Record<string, boolean>
  role?: 'owner' | 'admin' | 'member'
  /** NC23a: cờ chia sẻ hội thoại của tổ chức trong me.get (mặc định bật). */
  chatShare?: boolean
  allowPersonal?: boolean
  chatgptSignin?: boolean
  plans?: string[]
  /** Kết quả models.chatgptPoll; Error thì ném ra. Mặc định: đang chờ xác nhận. */
  chatgptPoll?: unknown
  personalOffBots?: number
  others?: Array<{ id: string; label: string; ownerName: string; modelCount: number; botCount: number; botsLosingAll?: number }>
  machineAgents?: Array<Record<string, unknown>>
  internalHosts?: string[]
  /** Luồng theo id bot; thread người khác theo khoá '<botId>:<userId>'. */
  history: Record<string, Message[]>
  /** threads.apiList theo botId; threads.history với apiThreadId đọc history[`api:<apiThreadId>`]. */
  apiThreads?: Record<string, Array<{ threadId: string; title: string; at: Date; keyPrefix: string | null; status: string | null }>>
  /** threads.people; thiếu thì người xem không phải quản trị. */
  people?: Awaited<ReturnType<Rpc['threads']['people']>>
  /** threads.history với userId ném FORBIDDEN như API khi người xem không phải quản trị. */
  viewForbidden?: boolean
  onboarded: boolean
  activity: unknown[]
  files: unknown[]
  trash: unknown[]
  fileStates: Record<string, { state: string; canDelete: boolean; canRestore: boolean }>
  revisions: unknown[]
  undoResult: { ok: boolean; reason?: string }
  /** Memory theo khoá 'bot:<botId>' hoặc 'shared:<spaceId>'. */
  memory: Record<string, MemoryView>
  /** GĐ 7 P1: memory.overview; thiếu thì suy từ spaces, bots và memory. */
  memoryOverview?: Awaited<ReturnType<Rpc['memory']['overview']>>
  openWork: Record<string, OpenWorkView>
  /** Số lần memory.update tiếp theo trả CONFLICT. */
  conflicts: number
  /** GĐ 5F: memory.reviewSetting theo botId; thiếu thì { on: true, orgOn: true, canChange: true }. setReview ghi tại chỗ, ném như API. */
  memoryReview?: Record<string, { on: boolean; orgOn: boolean; canChange: boolean }>
  /** Lỗi cho memory.undoReview. */
  undoReviewError?: Error
  /** NC7: memory.changes theo khoá sổ (bot:<id> | shared:<id>). */
  memoryChanges?: Record<string, MemoryBatch[]>
  /** NC7: memory.suggestions theo khoá sổ. */
  memorySuggestions?: Record<string, MemorySuggestion[]>
  /** NC7: số thao tác bỏ qua mà memory.undoBatch trả. */
  undoSkipped?: number
  routines: RoutineDetail[]
  routinesCanAdd: boolean
  /** NC18: bảng của space cho tables.list và tables.get. */
  dataTables?: TableDetail[]
  routineRuns: RoutineRun[]
  routineKey: string
  /** Chuỗi tin giữa các bot cho botMessages.chain. */
  chain: ChainItem[]
  /** Tiến độ các việc đã giao cho botMessages.team. */
  team: Awaited<ReturnType<Rpc['botMessages']['team']>>
  usage: Awaited<ReturnType<Rpc['usage']['report']>>
  usageError?: Error
  /** NC15b: thẻ Tháng này cho usage.month. */
  usageMonth: Awaited<ReturnType<Rpc['usage']['month']>>
  /** NC15b: chi phí theo lượt cho threads.runCosts. */
  runCosts?: Awaited<ReturnType<Rpc['threads']['runCosts']>>['costs']
  /** Chuỗi model của bot cho bots.models; bot không có mục thì chuỗi một model theo cột model của bot. */
  botModels: Record<string, { canEdit?: boolean; chain: ModelRow[] }>
  /** Lỗi bots.setModels trả về. */
  setModelsError?: Error
  /** Mỗi lần bots.setModels chờ ngần này ms; peak ghi số lần chạy đồng thời lớn nhất. */
  setModelsDelay?: number
  setModelsPeak?: number
  /** bots.models không bao giờ trả về, hoặc trả lỗi. */
  modelsPending?: boolean
  modelsError?: Error
  removeError?: Error
  /** models.available lỗi: không lấy được danh sách model. */
  availableError?: Error
  /** models.update hỏi lại với câu này khi thiếu detach. */
  updateWarning?: string
  /** GĐ 5C: skills.list (của mình), skills.builtin, skills.forBot theo bot, skills.get thân theo id; lỗi tuỳ chọn cho create/githubPreview/undoSave. */
  /** promotion, disabled thiếu thì là null, false; propose/withdraw sửa promotion tại chỗ. */
  skillList?: Array<Omit<SkillItem, 'promotion' | 'disabled'> & Partial<Pick<SkillItem, 'promotion' | 'disabled'>>>
  skillBodies?: Record<string, string>
  builtinSkills?: Awaited<ReturnType<Rpc['skills']['builtin']>>
  botSkills?: Record<string, Awaited<ReturnType<Rpc['skills']['forBot']>>>
  skillCreateError?: Error
  githubPreview?: Awaited<ReturnType<Rpc['skills']['githubPreview']>>
  githubError?: Error
  undoError?: Error
  approval: { mode: 'ask' | 'risky' | 'auto' | 'never'; spaceMin: 'ask' | 'risky' | 'auto' | 'never'; canEdit: boolean; canEditSpace: boolean; rules: ApprovalRule[] }
  /** Nhật ký duyệt cho approvals.log.list; cursor là chỉ số dòng đầu của trang sau, mỗi trang `page` dòng (mặc định 50). */
  approvalLog?: { items: ApprovalLogItem[]; bots: Array<{ id: string; name: string; mascot: string }>; page?: number }
  /** bots.copyInfo trả về; thiếu skippedRoutines thì là 0. */
  copyInfo: { copyName: string; notes: number; skills: number; routines: number; skippedRoutines?: number }
  /** Số lịch bots.duplicate báo không chép được. */
  duplicateSkipped?: number
  /** apiKeys.list, apiKeys.listSpace trả về; apiKeys.create thêm vào apiKeys. */
  apiKeys?: ApiKeyItemT[]
  apiKeysSpace?: ApiKeyItemT[]
  /** apiKeys.create đòi xác nhận lại danh tính (PRECONDITION_FAILED, data.reauth) cho tới khi đặt về false. */
  apiKeyCreateNeedsReauth?: boolean
  /** teams.importPreview trả về; thiếu thì lỗi. */
  teamPreview?: Awaited<ReturnType<Rpc['teams']['importPreview']>>
  /** teams.import trả về (mặc định: tạo các bot trong teamPreview). */
  teamImportResult?: Awaited<ReturnType<Rpc['teams']['import']>>
  /** teams.exportInfo trả về. */
  teamExportInfo?: Awaited<ReturnType<Rpc['teams']['exportInfo']>>
  /** teams.export trả về. */
  teamExport?: Awaited<ReturnType<Rpc['teams']['export']>>
  /** bots.importPreview trả về; thiếu thì lỗi. */
  importPreview?: Awaited<ReturnType<Rpc['bots']['importPreview']>>
  /** bots.import trả về; mặc định bot b-imp, không bỏ gì. */
  importResult?: Awaited<ReturnType<Rpc['bots']['import']>>
  /** Kết nối (GĐ 5A): connections.list; thiếu thì rỗng, chưa có khoá Composio, thêm được máy chủ MCP. */
  conn?: Partial<Awaited<ReturnType<Rpc['connections']['list']>>>
  /** Nguồn API (5E): kết quả xem trước và chi tiết theo connectorId cho sources.get. */
  sources?: { preview?: SourcePreviewT; detail?: Record<string, SourceDetailT> }
  /** Plugin (5E): xem trước, danh sách, chi tiết theo id, khác biệt khi kiểm bản mới. */
  plugins?: { preview?: PluginPreviewT; list?: PluginRowT[]; detail?: Record<string, PluginDetailT>; diff?: PluginDiffT }
  /** connections.composioApps (lọc theo q như máy chủ). */
  composioApps?: Awaited<ReturnType<Rpc['connections']['composioApps']>>
  /** connections.botList theo id bot. */
  botConns?: Record<string, Awaited<ReturnType<Rpc['connections']['botList']>>>
  /** orgConnect.get; set cập nhật vào đây. Khoá Composio "sai" bị từ chối như máy chủ. */
  org?: Awaited<ReturnType<Rpc['orgConnect']['get']>>
  /** Cài đặt tìm kiếm web của công ty; setKey, setChain sửa tại chỗ. Khoá 'sai' thì setKey ném BAD_REQUEST như API. */
  search?: Awaited<ReturnType<Rpc['orgSearch']['get']>>
  /** Số lần orgSearch.get tiếp theo ném lỗi mạng. */
  searchGetFails?: number
  /** orgSearch.setChain chờ bấy nhiêu ms; searchChainError thì ném lỗi đó. searchChainMax ghi số lời gọi chồng nhau nhiều nhất. */
  searchChainDelay?: number
  /** orgSearch.setChain chờ promise này xong mới trả (test tự mở cổng, không phụ thuộc thời gian). */
  searchChainGate?: Promise<void>
  searchChainError?: Error
  searchChainMax?: number
  /** connections.probeMcp và probe của addMcp. */
  probe?: Awaited<ReturnType<Rpc['connections']['probeMcp']>>
  /**
   * GĐ 5D ngăn bot (mọi bot dùng chung một bộ): skills, choices (bảng Gán skill), conns, connChoices (bảng Gán kết nối).
   * setSkills dựng lại assigned từ choices và bật/tắt công tắc như API; setConnections sửa current và lý do tại chỗ.
   */
  botCaps?: { skills?: BotSkillsView; choices?: SkillChoices; conns?: BotConnsView; connChoices?: ConnChoiceGroup[] }
  /** skills.orgList; orgGet lấy thân ở skillBodies, không có thì NOT_FOUND. */
  orgSkills?: Awaited<ReturnType<Rpc['skills']['orgList']>>
  /**
   * GĐ 5D trang quản trị (admin.*): vai trò member thì mọi RPC admin ném FORBIDDEN với câu quản trị như API.
   * members/departments/skills sửa tại chỗ khi gọi RPC ghi; read là thân skill theo id (không có thì NOT_FOUND);
   * approvePreview thiếu thì lấy tên người đề xuất từ skills.pending, không gỡ bot nào.
   * Phần B (Task 7): connections (shared, shareable), policies, people (skills, connections, bots), transferPreview, usage, audit.
   * Ghi sửa tại chỗ: setShared chuyển dòng giữa shareable và shared; setDisabled, revoke đổi dòng people.connections; policies.set ghi cờ;
   * transfer đổi chủ ở people.bots. transferPreview thiếu thì không gỡ gì; usage, audit thiếu thì rỗng; people lọc theo đầu vào.
   */
  admin?: {
    /** N1: thẻ Sao lưu; thiếu thì máy không có dịch vụ sao lưu. */
    backup?: Awaited<ReturnType<Rpc['admin']['backup']['status']>>
    overview?: AdminOverview; members?: AdminMember[]; departments?: AdminDept[]; skills?: AdminSkills; read?: Record<string, AdminSkillRead>; approvePreview?: AdminPreview
    connections?: { shared?: AdminShared[]; shareable?: AdminShareable[] }; policies?: AdminPolicy[]
    people?: { skills?: AdminPeopleSkill[]; connections?: AdminPeopleConn[]; bots?: AdminPeopleBot[] }
    transferPreview?: AdminTransferPreview; usage?: AdminUsage; audit?: AdminAuditItem[]
    /** GĐ 5E: Plugin và API của công ty; installRequests.approve|reject bỏ dòng khỏi danh sách; orgPolicy.set chuẩn hoá như máy chủ. */
    pluginsApi?: AdminPluginsApi; installRequests?: AdminInstallRequest[]; orgPolicy?: { memberInstall: boolean; chatShare?: boolean; internalAllow: string[] }
    /** GĐ 5F: thẻ Bot tự nhớ; set gộp tại chỗ (đặt helperModel thì helperUsable thành true). */
    /** NC21a: thẻ Trợ lý chủ động; set ghi đè tại chỗ. */
    proactive?: { enabled: boolean; verifierModel: string | null; helperModel: string | null; helperUsable: boolean; digestHour?: number; models: Array<{ ref: string; label: string }>; members: number }
    memoryReview?: { on: boolean; chatSuggest?: boolean; helperModel: string | null; helperUsable: boolean; models: Array<{ ref: string; label: string }> }
    /** NC6: bộ tài liệu công ty cho admin.kb.list; create thêm vào, update sửa tại chỗ, archive bỏ ra. */
    kb?: KbCollectionVLike[]
    /** NC6: admin.kbEmbedding.get; set đổi ref tại chỗ. check trả kbEmbeddingCheck, thiếu thì gọi thử được 1.024 chiều trong 0,4 giây. */
    kbEmbedding?: { ref: string | null; options: Array<{ ref: string; label: string }>; chunks: number; rerank?: boolean; helperModel?: string | null }
    kbEmbeddingCheck?: { ok: true; dims: number; ms: number } | { ok: false; message: string }
  }
  /** connections.company. */
  company?: Awaited<ReturnType<Rpc['connections']['company']>>
  /** Nhóm chat theo id. */
  groups: Record<string, GroupSummary>
  /** groups.history theo id nhóm; không có thì luồng trống. */
  groupHistory: Record<string, { messages: Message[]; runBots: Record<string, string>; active: Array<{ runId: string; botId: string; draft: string }>; people: Record<string, string>; routes?: GroupRouteT[]; skippedRuns?: string[] }>
  /** Sự kiện groups.subscribe phát sẵn theo id nhóm; thêm sau bằng pushGroup. */
  groupEvents: Record<string, Item[]>
  /** GĐ 7 P2: channels.summary (thiếu thì khu Hội thoại khách ẩn: show false). */
  inboxSummary?: Partial<Awaited<ReturnType<Rpc['channels']['summary']>>>
  /** channels.inboxSearch theo đầu vào; thiếu thì rỗng. inboxSearchError: ném lỗi. */
  inboxSearch?: (input: { q: string } | { ids: string[] }) => Awaited<ReturnType<Rpc['channels']['inboxSearch']>>
  inboxSearchError?: boolean
  /** NC23a: threads.search theo chữ gõ; thiếu thì không có tin nào. threadSearchError: ném lỗi. */
  threadSearch?: (input: { q: string }) => { hits: unknown[]; more: boolean; cursor: string | null } | Promise<{ hits: unknown[]; more: boolean; cursor: string | null }>
  threadSearchError?: boolean
}
type GroupSummary = Awaited<ReturnType<Rpc['groups']['get']>>
type SkillItem = Awaited<ReturnType<Rpc['skills']['list']>>[number]
type BotSkillsView = Awaited<ReturnType<Rpc['botCaps']['skills']>>
type CapSkillView = BotSkillsView['assigned'][number]
type SkillChoices = Awaited<ReturnType<Rpc['botCaps']['skillChoices']>>
type BotConnsView = Awaited<ReturnType<Rpc['botCaps']['connections']>>
type ConnChoiceGroup = Awaited<ReturnType<Rpc['botCaps']['connectionChoices']>>[number]
type AdminOverview = Awaited<ReturnType<Rpc['admin']['overview']>>
type AdminMember = Awaited<ReturnType<Rpc['admin']['members']['list']>>[number]
type AdminDept = Awaited<ReturnType<Rpc['admin']['departments']['list']>>[number]
type AdminSkills = Awaited<ReturnType<Rpc['admin']['skills']['list']>>
type AdminSkillRead = Awaited<ReturnType<Rpc['admin']['skills']['read']>>
type AdminPreview = Awaited<ReturnType<Rpc['admin']['skills']['approvePreview']>>
type AdminScope = AdminSkills['org'][number]['scope']
type AdminShared = Awaited<ReturnType<Rpc['admin']['connections']['shared']>>[number]
type AdminShareable = Awaited<ReturnType<Rpc['admin']['connections']['shareable']>>[number]
type AdminPolicy = Awaited<ReturnType<Rpc['admin']['policies']['list']>>[number]
type AdminPeopleSkill = Awaited<ReturnType<Rpc['admin']['people']['skills']>>[number]
type AdminPeopleConn = Awaited<ReturnType<Rpc['admin']['people']['connections']>>[number]
type AdminPeopleBot = Awaited<ReturnType<Rpc['admin']['people']['bots']>>[number]
type AdminTransferPreview = Awaited<ReturnType<Rpc['admin']['bots']['transferPreview']>>
type AdminUsage = Awaited<ReturnType<Rpc['admin']['usage']>>
type AdminAuditItem = Awaited<ReturnType<Rpc['admin']['audit']>>['items'][number]
type AdminPluginsApi = Awaited<ReturnType<Rpc['admin']['pluginsApi']['list']>>
type AdminInstallRequest = Awaited<ReturnType<Rpc['admin']['installRequests']['list']>>[number]
type Perm = AdminShared['permissions'][number]
/** Câu của API khi người không phải chủ sở hữu hay quản trị gọi admin.*. */
export const ADMIN_ONLY = 'Chỉ chủ sở hữu và quản trị mới vào trang quản trị.'
const emptyOverview = (): AdminOverview => ({
  month: { tokens: 0, turns: 0, costUsd: 0 }, members: 0, bots: 0, orgSkills: 0, sharedConnections: 0,
  todo: { pendingSkills: 0, blockedStillConnected: [], sharedNeedsReauth: 0, pendingInstalls: 0, personalInstalls: 0 }, recent: [], byPerson: [], departments: [],
})
const rpcError = (message: string, code: string) => Object.assign(new Error(message), { code })
/** Bản ghi lời gọi có khoá: thay khoá bằng '***'. */
const noKey = <T extends { key?: string }>(i: T): T => (i.key === undefined ? i : { ...i, key: '***' })
const emptySkillsView = (): BotSkillsView => ({ canEdit: true, only: false, spaceName: '', assigned: [], effective: [], hidden: [], sharedCount: 0, builtinCount: 0 })
type ArchivedBot = Awaited<ReturnType<Rpc['bots']['listArchived']>>[number]
type ArchivedGroup = Awaited<ReturnType<Rpc['groups']['listArchived']>>[number]
type ModelRow = Awaited<ReturnType<Rpc['bots']['models']>>['chain'][number]
type ChainItem = Awaited<ReturnType<Rpc['botMessages']['chain']>>['items'][number]
type RoutineDetail = Awaited<ReturnType<Rpc['routines']['get']>>
type TableDetail = Awaited<ReturnType<Rpc['tables']['get']>>
type RoutineRun = Awaited<ReturnType<Rpc['routines']['runs']>>['items'][number]
type ApprovalRule = Awaited<ReturnType<Rpc['approvals']['rules']['list']>>['rules'][number]
type ApprovalLogItem = Awaited<ReturnType<Rpc['approvals']['log']['list']>>['items'][number]
type MemoryView = Awaited<ReturnType<Rpc['memory']['get']>>
type MemoryBatch = Awaited<ReturnType<Rpc['memory']['changes']>>[number]
type MemorySuggestion = Awaited<ReturnType<Rpc['memory']['suggestions']>>[number]
type OpenWorkView = Awaited<ReturnType<Rpc['openWork']['list']>>
const memKey = (i: { scope: string; botId?: string; spaceId?: string }) => (i.scope === 'bot' ? `bot:${i.botId}` : `shared:${i.spaceId}`)
const emptyMemory = (spaceId: string): MemoryView => ({ revision: 0, spaceId, spaceName: '', canEdit: true, canAdd: true, items: [], last: null })

const baseRoutine = {
  id: 'r1', botId: 'b1', botName: 'Aris', botMascot: 'aris', spaceId: 's1', name: 'Routine', enabled: true, trigger: { kind: 'webhook' }, describe: '', notify: 'always',
  timezone: 'Asia/Ho_Chi_Minh', nextRunAt: null, failCount: 0, last: null, canEdit: true, createdByName: null, instruction: 'Việc', model: null, hasKey: false,
} as RoutineDetail

export function fakeRpc(over: Partial<FakeData> = {}) {
  const data: FakeData = {
    spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true, role: 'owner', people: 1, bots: 1, groups: 0 }, { id: 's2', name: 'Chăm sóc khách hàng', isPersonal: false, role: 'admin', people: 3, bots: 1, groups: 1 }],
    bots: [
      { id: 'b1', spaceId: 's1', name: 'Aris', mascot: 'aris', modelUsable: true, description: '', instructions: '', modelProvider: 'c1', modelId: 'mock-a', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all', waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask', canManage: true },
      { id: 'b2', spaceId: 's2', name: 'Lan', mascot: 'tron', modelUsable: true, description: 'Chăm sóc khách hàng', instructions: '', modelProvider: null, modelId: null, thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all', waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask', canManage: true },
    ],
    sections: [],
    models: [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'mock-a'] }],
    usage: {
      scope: 'org', timezone: 'Asia/Ho_Chi_Minh',
      rows: [
        { period: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()), botId: 'b1', model: 'c1/deepseek-flash', kind: 'turn', inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 2, units: 0, costUsd: 0.5, unpricedCalls: 0, estimatedCalls: 0 },
        { period: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()), botId: 'b2', model: 'c2/gpt-5', kind: 'turn', inputTokens: 800, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 1, units: 0, costUsd: 0, unpricedCalls: 0, estimatedCalls: 0 },
        { period: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()), botId: 'b3', model: 'c1/mock-a', kind: 'compaction', inputTokens: 300, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 1, units: 0, costUsd: 0, unpricedCalls: 1, estimatedCalls: 0 },
      ],
      bots: [{ id: 'b1', name: 'Aris', mascot: 'aris', spaceName: 'Cá nhân', archived: false }, { id: 'b2', name: 'Lan', mascot: 'tron', spaceName: 'Chăm sóc khách hàng', archived: false }, { id: 'b3', name: 'Tín', mascot: 'tin', spaceName: 'Cá nhân', archived: false }],
      credentials: [
        { id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', scope: 'org', authKind: 'api_key' },
        { id: 'c2', label: 'ChatGPT của công ty', baseUrl: null, scope: 'org', authKind: 'chatgpt' },
      ],
      money: { currency: 'USD', vndPerUsd: null },
    },
    usageMonth: { month: '2026-11', spentUsd: 0, resetsAt: '2026-12-01', limits: [], money: { currency: 'USD', vndPerUsd: null } },
    history: {},
    onboarded: true,
    activity: [],
    files: [],
    trash: [],
    fileStates: {},
    revisions: [],
    undoResult: { ok: true },
    memory: {},
    openWork: {},
    conflicts: 0,
    routines: [],
    routinesCanAdd: true,
    routineRuns: [],
    routineKey: 'khoa-thu',
    chain: [],
    team: { chainId: null, items: [] },
    botModels: {},
    approval: { mode: 'ask', spaceMin: 'never', canEdit: true, canEditSpace: true, rules: [] },
    archivedBots: [],
    archivedGroups: [],
    copyInfo: { copyName: 'Bản sao', notes: 0, skills: 0, routines: 0 },
    groups: {},
    notifications: [],
    notificationPrefs: {
      types: [
        { code: 'budget.warning', label: 'Sắp chạm trần chi tiêu', group: 'Ngân sách', severity: 'warning', mandatoryInApp: false },
        { code: 'budget.exceeded', label: 'Đã chạm trần chi tiêu', group: 'Ngân sách', severity: 'critical', mandatoryInApp: true },
        { code: 'budget.unpriced', label: 'Model chưa có giá', group: 'Ngân sách', severity: 'info', mandatoryInApp: false },
      ],
      channels: ['in_app', 'email', 'chat'],
      cells: [
        { type: 'budget.warning', channel: 'in_app', enabled: true, locked: false, changed: false },
        { type: 'budget.warning', channel: 'email', enabled: false, locked: false, changed: true },
        { type: 'budget.warning', channel: 'chat', enabled: false, locked: false, changed: false },
        { type: 'budget.exceeded', channel: 'in_app', enabled: true, locked: true, changed: false },
        { type: 'budget.exceeded', channel: 'email', enabled: true, locked: false, changed: false },
        { type: 'budget.exceeded', channel: 'chat', enabled: false, locked: false, changed: false },
        { type: 'budget.unpriced', channel: 'in_app', enabled: true, locked: false, changed: false },
        { type: 'budget.unpriced', channel: 'email', enabled: false, locked: false, changed: false },
        { type: 'budget.unpriced', channel: 'chat', enabled: false, locked: false, changed: false },
      ],
    },
    adminNotificationPrefs: { cells: NOTIFICATION_TYPES.flatMap((t) => NOTIFICATION_CHANNELS.map((channel) => (
      { type: t.code, channel, enabled: t.defaultChannels.includes(channel), locked: channel === 'in_app' && t.mandatoryInApp }))), timezone: 'Asia/Ho_Chi_Minh', digestHour: 8, emailConfigured: true, emailFailed7d: 2 },
    groupHistory: {},
    groupEvents: {},
    ...over,
  }
  const calls: Array<[string, unknown]> = []
  let active = 0
  const queues = new Map<string, { items: Item[]; wake?: () => void }>()
  const q = (botId: string) => { let v = queues.get(botId); if (!v) { v = { items: [] }; queues.set(botId, v) } return v }
  const gq = (id: string) => { const k = `group:${id}`; let v = queues.get(k); if (!v) { v = { items: [...(data.groupEvents[id] ?? [])] }; queues.set(k, v) } return v }
  const drain = (queue: { items: Item[]; wake?: () => void }, signal?: AbortSignal) => (async function* () {
    while (!signal?.aborted) {
      const it = queue.items.shift()
      if (it) { yield it; continue }
      await new Promise<void>((r) => { queue.wake = r; signal?.addEventListener('abort', () => r()) })
    }
  })()
  const group = (id: string) => { const g = data.groups[id]; if (!g) throw Object.assign(new Error('Không tìm thấy nhóm.'), { code: 'NOT_FOUND' }); return g }
  const memberOf = (botId: string) => { const b = data.bots.find((x) => x.id === botId); return { botId, name: b?.name ?? botId, mascot: b?.mascot ?? 'aris', usable: b?.modelUsable ?? true, autoReply: true } }

  let chainActive = 0
  const capsOf = () => { if (!data.botCaps) data.botCaps = {}; return data.botCaps }
  const adm = () => {
    if ((data.role ?? 'owner') === 'member') throw rpcError(ADMIN_ONLY, 'FORBIDDEN')
    if (!data.admin) data.admin = {}
    return data.admin
  }
  const admSkills = () => { const a = adm(); if (!a.skills) a.skills = { org: [], pending: [] }; return a.skills }
  const admConns = () => { const a = adm(); if (!a.connections) a.connections = {}; return a.connections }
  const admDepts = () => { const a = adm(); if (!a.departments) a.departments = []; return a.departments }
  const deptTaken = (name: string, except?: string) => admDepts().some((d) => d.id !== except && d.name.toLowerCase() === name.trim().toLowerCase())
  const scopeText = (s: AdminScope) => (s.all || (!s.spaceIds.length && !s.departmentIds.length) ? 'Toàn công ty' : [...s.departmentIds.map((id) => `Phòng ${admDepts().find((d) => d.id === id)?.name ?? id}`), ...s.spaceIds.map((id) => data.spaces.find((x) => x.id === id)?.name ?? id)].join(', '))
  /** Chữ phạm vi kết nối dùng chung như API: "Toàn công ty", "Phòng Kế toán", "space Bán hàng". */
  const connScopeText = (s: AdminScope) => (s.all ? 'Toàn công ty' : [...s.departmentIds.map((id) => `Phòng ${admDepts().find((d) => d.id === id)?.name ?? id}`), ...s.spaceIds.map((id) => `space ${data.spaces.find((x) => x.id === id)?.name ?? id}`)].join(', '))
  const rpc = {
    today: {
      overview: async () => { calls.push(['today.overview', {}]); return data.todayOverview ?? { enabled: false, mine: true, isAdmin: false, report: null, night: null, cards: [], suggestions: [], openWork: [], badge: 0, watches: [], watchItems: [], workflowApprovals: [] } },
      badge: async () => { calls.push(['today.badge', {}]); return { count: data.todayBadge ?? data.todayOverview?.badge ?? 0 } },
      accept: async (i: { id: string }) => { calls.push(['today.accept', i]); const s = data.todayOverview?.suggestions.find((x) => x.id === i.id); return { botId: s?.botId ?? 'b1', draft: s?.draft ?? '' } },
      dismiss: async (i: { id: string }) => { calls.push(['today.dismiss', i]); if (data.todayOverview) data.todayOverview = { ...data.todayOverview, suggestions: data.todayOverview.suggestions.filter((x) => x.id !== i.id) }; return { ok: true as const } },
      answerExpired: async (i: { messageId: string }) => { calls.push(['today.answerExpired', i]); if (data.todayOverview) data.todayOverview = { ...data.todayOverview, cards: data.todayOverview.cards.filter((x) => x.messageId !== i.messageId) }; return { ok: true as const } },
      watches: {
        list: async () => { calls.push(['today.watches.list', {}]); return data.todayWatches ?? { watches: data.todayOverview?.watches ?? [], bots: [] } },
        create: async (i: unknown) => { calls.push(['today.watches.create', i]); if (data.todayWatchError) throw new Error(data.todayWatchError); return { id: 'w-new' } },
        update: async (i: unknown) => { calls.push(['today.watches.update', i]); if (data.todayWatchError) throw new Error(data.todayWatchError); return { ok: true as const } },
        remove: async (i: unknown) => { calls.push(['today.watches.remove', i]); if (data.todayWatchError) throw new Error(data.todayWatchError); return { ok: true as const } },
      },
      watchItems: {
        done: async (i: { id: string }) => { calls.push(['today.watchItems.done', i]); if (data.todayWatchError) throw new Error(data.todayWatchError); return { ok: true as const } },
      },
      prefs: {
        get: async () => ({ enabled: data.todayPrefs?.enabled ?? true }),
        set: async (i: { enabled: boolean }) => { calls.push(['today.prefs.set', i]); data.todayPrefs = { enabled: i.enabled }; return { ok: true as const } },
      },
    },
    runs: {
      cancelParked: async (i: unknown) => { calls.push(['runs.cancelParked', i]); if (data.cancelParkedError) throw new Error(data.cancelParkedError); return { ok: true as const } },
      retryParked: async (i: unknown) => { calls.push(['runs.retryParked', i]); return { ok: true as const } },
    },
    waiting: {
      list: async (i: { card?: string }) => {
        calls.push(['waiting.list', i])
        if (data.waitingError) throw new Error('mất mạng')
        return { cards: [...(data.waiting?.cards ?? [])], workflows: data.waiting?.workflows ?? [], focus: data.waiting?.focus ?? null }
      },
      count: async () => { calls.push(['waiting.count', {}]); return { count: data.waiting?.cards.length ?? 0 } },
    },
    push: {
      config: async () => ({ publicKey: data.pushKey ?? null }),
      subscribe: async (i: unknown) => { calls.push(['push.subscribe', i]); return { ok: true as const } },
      unsubscribe: async (i: unknown) => { calls.push(['push.unsubscribe', i]); return { ok: true as const } },
    },
    notifications: {
      list: async (i: { before?: string }) => { calls.push(['notifications.list', i]); return { items: data.notifications } },
      unread: async () => { calls.push(['notifications.unread', {}]); return { count: data.notifications.filter((n) => !n.read).length, critical: data.notifications.filter((n) => n.severity === 'critical' && !n.resolved) } },
      markRead: async (i: { ids?: string[]; all?: boolean }) => { calls.push(['notifications.markRead', i]); for (const n of data.notifications) if (i.all || i.ids?.includes(n.id)) n.read = true; return { ok: true as const } },
      watch: () => new Promise<{ changed: boolean }>(() => {}),
      prefs: async () => { calls.push(['notifications.prefs', {}]); return data.notificationPrefs },
      setPref: async (i: unknown) => { calls.push(['notifications.setPref', i]); return { ok: true as const } },
      resetPrefs: async () => { calls.push(['notifications.resetPrefs', {}]); return { ok: true as const } },
      chatLinks: {
        list: async () => { calls.push(['notifications.chatLinks.list', {}]); return { links: (data.chatLinks ?? []).map((l) => ({ ...l })) } },
        issue: async (i: { channelId: string }) => { calls.push(['notifications.chatLinks.issue', i]); return data.chatLinkIssue ?? { code: '123456', expiresAt: new Date(Date.now() + 600_000).toISOString() } },
        unlink: async (i: { channelId: string }) => { calls.push(['notifications.chatLinks.unlink', i]); const l = data.chatLinks?.find((x) => x.channelId === i.channelId); if (l) { l.linked = false; l.linkedAt = null } return { ok: true as const } },
      },
    },
    admin: {
      notifications: {
        prefs: async () => { calls.push(['admin.notifications.prefs', {}]); return data.adminNotificationPrefs },
        setPref: async (i: unknown) => { calls.push(['admin.notifications.setPref', i]); return { ok: true as const } },
        setDigestHour: async (i: unknown) => { calls.push(['admin.notifications.setDigestHour', i]); return { ok: true as const } },
      },
      backup: { status: async () => adm().backup ?? { enabled: false, offsite: false, stale: false, lastOk: null, lastRun: null } },
      overview: async () => { calls.push(['admin.overview', {}]); return adm().overview ?? emptyOverview() },
      members: {
        list: async () => { calls.push(['admin.members.list', {}]); return adm().members ?? [] },
        setRole: async (i: { userId: string; role: 'admin' | 'member' }) => {
          calls.push(['admin.members.setRole', i])
          const m = adm().members?.find((x) => x.userId === i.userId)
          if (!m) throw rpcError('Không tìm thấy thành viên', 'NOT_FOUND')
          if (m.role === 'owner') throw rpcError('Không đổi được vai trò của chủ sở hữu.', 'FORBIDDEN')
          m.role = i.role
          return { ok: true as const }
        },
        removePreview: async (i: { userId: string }) => {
          calls.push(['admin.members.removePreview', i])
          const m = adm().members?.find((x) => x.userId === i.userId)
          if (!m) throw rpcError('Không tìm thấy thành viên', 'NOT_FOUND')
          const bots = m.bots ? [{ id: 'b-kho', name: 'Kho nhập', spaceName: 'Kho' }] : []
          return { name: m.name, email: m.email, needsReceiver: bots.length > 0, bots, spaces: [], channels: [], closedChannels: [], webhooks: [], pausedMachines: 0, companyModelKeys: 0, sharedConnections: m.bots ? 1 : 0, workflows: 0 }
        },
        remove: async (i: { userId: string; receiverId?: string }) => {
          calls.push(['admin.members.remove', i])
          const list = adm().members!
          list.splice(list.findIndex((x) => x.userId === i.userId), 1)
          return { ok: true as const }
        },
        setDepartments: async (i: { userId: string; departmentIds: string[] }) => {
          calls.push(['admin.members.setDepartments', i])
          const m = adm().members?.find((x) => x.userId === i.userId)
          if (!m) throw rpcError('Không tìm thấy thành viên', 'NOT_FOUND')
          m.departmentIds = [...new Set(i.departmentIds)]
          return { ok: true as const }
        },
      },
      spaces: { list: async () => { calls.push(['admin.spaces.list', {}]); return data.spaces.filter((s) => !s.isPersonal).map((s) => ({ id: s.id, name: s.name })) } },
      departments: {
        list: async () => { calls.push(['admin.departments.list', {}]); return admDepts() },
        create: async (i: { name: string }) => {
          calls.push(['admin.departments.create', i])
          if (deptTaken(i.name)) throw rpcError('Đã có phòng ban tên này', 'CONFLICT')
          const id = `d${admDepts().length + 1}`
          admDepts().push({ id, name: i.name.trim(), members: 0 })
          return { id }
        },
        rename: async (i: { id: string; name: string }) => {
          calls.push(['admin.departments.rename', i])
          const d = admDepts().find((x) => x.id === i.id)
          if (!d) throw rpcError('Không tìm thấy phòng ban', 'NOT_FOUND')
          if (deptTaken(i.name, i.id)) throw rpcError('Đã có phòng ban tên này', 'CONFLICT')
          d.name = i.name.trim()
          return { ok: true as const }
        },
        remove: async (i: { id: string }) => {
          calls.push(['admin.departments.remove', i])
          const a = adm()
          if (!admDepts().some((x) => x.id === i.id)) throw rpcError('Không tìm thấy phòng ban', 'NOT_FOUND')
          a.departments = admDepts().filter((x) => x.id !== i.id)
          for (const m of a.members ?? []) m.departmentIds = m.departmentIds.filter((x) => x !== i.id)
          return { ok: true as const }
        },
      },
      skills: {
        list: async () => { calls.push(['admin.skills.list', {}]); return admSkills() },
        read: async (i: { id: string }) => {
          calls.push(['admin.skills.read', i])
          const r = adm().read?.[i.id]
          if (!r) throw rpcError('Không tìm thấy skill', 'NOT_FOUND')
          return r
        },
        save: async (i: { id?: string; name: string; description: string; body: string; scope: AdminScope; mandatory: boolean }) => {
          calls.push(['admin.skills.save', i])
          const list = admSkills().org
          if (list.some((k) => k.id !== i.id && k.name === i.name)) throw rpcError('Công ty đã có skill tên này', 'CONFLICT')
          const scope = !i.scope.all && !i.scope.spaceIds.length && !i.scope.departmentIds.length ? { all: true, spaceIds: [], departmentIds: [] } : i.scope
          const k = i.id ? list.find((x) => x.id === i.id) : undefined
          if (i.id && !k) throw rpcError('Không tìm thấy skill', 'NOT_FOUND')
          const next = { name: i.name, description: i.description, mandatory: i.mandatory, scope, scopeText: scopeText(scope), updatedAt: new Date() }
          if (k) { Object.assign(k, next); return { id: k.id } }
          const id = `ks${list.length + 1}`
          list.push({ id, disabled: false, authorName: 'Minh Anh', bots: 0, ...next })
          return { id }
        },
        archive: async (i: { id: string }) => {
          calls.push(['admin.skills.archive', i])
          const sk = admSkills()
          if (!sk.org.some((k) => k.id === i.id)) throw rpcError('Không tìm thấy skill', 'NOT_FOUND')
          sk.org = sk.org.filter((k) => k.id !== i.id)
          return { ok: true as const }
        },
        approvePreview: async (i: { requestId: string; scope: AdminScope }) => {
          calls.push(['admin.skills.approvePreview', i])
          const p = admSkills().pending.find((x) => x.requestId === i.requestId)
          if (!p) throw rpcError('Không tìm thấy đề xuất', 'NOT_FOUND')
          return adm().approvePreview ?? { requesterName: p.requesterName, unassignBots: [] }
        },
        approve: async (i: { requestId: string; scope: AdminScope; mandatory: boolean }) => {
          calls.push(['admin.skills.approve', i])
          const sk = admSkills()
          const p = sk.pending.find((x) => x.requestId === i.requestId)
          if (!p) throw rpcError('Không tìm thấy đề xuất', 'NOT_FOUND')
          sk.pending = sk.pending.filter((x) => x !== p)
          const scope = !i.scope.all && !i.scope.spaceIds.length && !i.scope.departmentIds.length ? { all: true, spaceIds: [], departmentIds: [] } : i.scope
          sk.org.push({ id: p.skillId, name: p.name, description: p.description, mandatory: i.mandatory, disabled: false, scope, scopeText: scopeText(scope), authorName: p.requesterName, updatedAt: new Date(), bots: 0 })
          return { ok: true as const }
        },
        reject: async (i: { requestId: string; reason: string }) => {
          calls.push(['admin.skills.reject', i])
          const sk = admSkills()
          if (!sk.pending.some((x) => x.requestId === i.requestId)) throw rpcError('Không tìm thấy đề xuất', 'NOT_FOUND')
          sk.pending = sk.pending.filter((x) => x.requestId !== i.requestId)
          return { ok: true as const }
        },
        promote: async (i: { skillId: string; scope: AdminScope; mandatory: boolean }) => { calls.push(['admin.skills.promote', i]); adm(); return { ok: true as const } },
        setDisabled: async (i: { id: string; disabled: boolean }) => {
          calls.push(['admin.skills.setDisabled', i])
          const k = admSkills().org.find((x) => x.id === i.id)
          if (k) k.disabled = i.disabled
          const p = adm().people?.skills?.find((x) => x.id === i.id)
          if (p) p.disabled = i.disabled
          return { ok: true as const }
        },
      },
      connections: {
        shared: async () => { calls.push(['admin.connections.shared', {}]); return admConns().shared ?? [] },
        shareable: async () => { calls.push(['admin.connections.shareable', {}]); return admConns().shareable ?? [] },
        setShared: async (i: { connectionId: string; shared: boolean; permissions: Perm[]; scope: AdminScope }) => {
          calls.push(['admin.connections.setShared', i])
          const c = admConns()
          c.shared ??= []; c.shareable ??= []
          const cur = c.shared.find((x) => x.id === i.connectionId)
          if (!i.shared) {
            if (!cur) throw rpcError('Kết nối này chưa dùng chung.', 'BAD_REQUEST')
            c.shared = c.shared.filter((x) => x !== cur)
            c.shareable.push({ id: cur.id, kind: cur.kind, label: cur.label, account: cur.account, canSend: cur.canSend })
            return { ok: true as const }
          }
          const scope = !i.scope.all && !i.scope.spaceIds.length && !i.scope.departmentIds.length ? { all: true, spaceIds: [], departmentIds: [] } : i.scope
          if (cur) { Object.assign(cur, { permissions: i.permissions, scope, scopeText: connScopeText(scope) }); return { ok: true as const } }
          const s = c.shareable.find((x) => x.id === i.connectionId)
          if (!s) throw rpcError('Chỉ đặt dùng chung được kết nối của chính bạn.', 'FORBIDDEN')
          if (i.permissions.includes('send') && !s.canSend) throw rpcError('App này không có thao tác gửi.', 'BAD_REQUEST')
          c.shareable = c.shareable.filter((x) => x !== s)
          c.shared.push({ ...s, creatorName: 'Minh Anh', status: 'ok', permissions: i.permissions, scope, scopeText: connScopeText(scope) })
          return { ok: true as const }
        },
        setDisabled: async (i: { id: string; disabled: boolean }) => {
          calls.push(['admin.connections.setDisabled', i])
          const r = adm().people?.connections?.find((x) => x.id === i.id)
          if (r) r.disabled = i.disabled
          return { ok: true as const }
        },
        revoke: async (i: { id: string }) => {
          calls.push(['admin.connections.revoke', i])
          const r = adm().people?.connections?.find((x) => x.id === i.id)
          if (r) r.status = 'revoked'
          const sh = admConns().shared?.find((x) => x.id === i.id)
          if (sh) sh.status = 'revoked'
          return { ok: true as const }
        },
      },
      policies: {
        list: async () => { calls.push(['admin.policies.list', {}]); return adm().policies ?? [] },
        set: async (i: { appKey: string; label: string; blocked: boolean; companyOnly: boolean; noMemberConnect: boolean }) => {
          calls.push(['admin.policies.set', i])
          const a = adm()
          a.policies ??= []
          const p = a.policies.find((x) => x.appKey === i.appKey)
          const flags = { blocked: i.blocked, companyOnly: i.companyOnly, noMemberConnect: i.noMemberConnect }
          if (p) Object.assign(p, flags)
          else a.policies.push({ appKey: i.appKey, label: i.label, kind: i.appKey.startsWith('composio:') ? 'composio_app' : i.appKey.startsWith('mcp:') ? 'mcp' : i.appKey as AdminPolicy['kind'], ...flags })
          return { ok: true as const }
        },
      },
      people: {
        skills: async (i: { userId?: string; q?: string }) => {
          calls.push(['admin.people.skills', i])
          return (adm().people?.skills ?? []).filter((x) => (!i.userId || x.ownerId === i.userId) && (!i.q || x.name.toLowerCase().includes(i.q.toLowerCase())))
        },
        connections: async (i: { userId?: string; appKey?: string }) => {
          calls.push(['admin.people.connections', i])
          return (adm().people?.connections ?? []).filter((x) => (!i.userId || x.ownerId === i.userId) && (!i.appKey || x.appKey === i.appKey))
        },
        bots: async (i: { userId?: string; spaceId?: string }) => {
          calls.push(['admin.people.bots', i])
          return (adm().people?.bots ?? []).filter((x) => (!i.userId || x.ownerId === i.userId) && (!i.spaceId || x.spaceId === i.spaceId))
        },
      },
      bots: {
        transferPreview: async (i: { botId: string; newOwnerId: string }) => {
          calls.push(['admin.bots.transferPreview', i])
          const b = adm().people?.bots?.find((x) => x.id === i.botId)
          if (!b) throw rpcError('Không tìm thấy bot', 'NOT_FOUND')
          if (b.ownerId === i.newOwnerId) throw rpcError('Người này đã là chủ bot.', 'BAD_REQUEST')
          return adm().transferPreview ?? { removeConnections: [], removeSkills: [], joinSpace: false, spaceName: b.spaceName, keep: { orgSkills: 0, sharedConnections: 0, routines: 0 } }
        },
        transfer: async (i: { botId: string; newOwnerId: string }) => {
          calls.push(['admin.bots.transfer', i])
          const b = adm().people?.bots?.find((x) => x.id === i.botId)
          if (!b) throw rpcError('Không tìm thấy bot', 'NOT_FOUND')
          if (b.ownerId === i.newOwnerId) throw rpcError('Người này đã là chủ bot.', 'BAD_REQUEST')
          const m = adm().members?.find((x) => x.userId === i.newOwnerId)
          Object.assign(b, { ownerId: i.newOwnerId, ownerName: m?.name ?? i.newOwnerId })
          return { ok: true as const }
        },
      },
      ratings: {
        summary: async (i: { days: 7 | 30 | 90 }) => { calls.push(['admin.ratings.summary', i]); return data.adminRatings?.summary ?? { total: 0, up: 0, down: 0, withComment: 0, satisfaction: null, failed: 0, byDay: [], byBot: [], bySurface: [], needsReviewBots: 0 } },
        list: async (i: unknown) => { calls.push(['admin.ratings.list', i]); return { rows: data.adminRatings?.rows ?? [], next: null } },
      },
      budget: {
        overview: async () => { calls.push(['admin.budget.overview', {}]); return data.budgetOverview ?? { money: { currency: 'USD' as const, vndPerUsd: null }, org: { spentUsd: 0, limitUsd: null }, userDefault: null, people: [], departments: [], bots: [], nudge: false } },
        set: async (i: unknown) => { calls.push(['admin.budget.set', i]); return { ok: true as const } },
        setMoney: async (i: unknown) => { calls.push(['admin.budget.setMoney', i]); return { ok: true as const } },
        dismissNudge: async () => { calls.push(['admin.budget.dismissNudge', {}]); return { ok: true as const } },
      },
      prices: {
        list: async () => { calls.push(['admin.prices.list', {}]); return data.priceList ?? { asOf: '2026-11-25', rows: [], voice: [] } },
        set: async (i: unknown) => { calls.push(['admin.prices.set', i]); return { ok: true as const } },
        reset: async (i: unknown) => { calls.push(['admin.prices.reset', i]); return { ok: true as const } },
      },
      usage: async (i: { month: string }) => { calls.push(['admin.usage', i]); return adm().usage ?? { totals: { turns: 0, tokens: 0, people: 0, costUsd: 0 }, rows: [], money: { currency: 'USD' as const, vndPerUsd: null } } },
      audit: async (i: { actorId?: string; action?: string; from?: string; to?: string; before?: string; limit?: number }) => {
        calls.push(['admin.audit', i])
        const all = (adm().audit ?? []).filter((x) => !i.action || x.action === i.action)
        const start = i.before ? all.findIndex((x) => x.id === i.before) + 1 : 0
        const limit = i.limit ?? 50
        const page = all.slice(start, start + limit)
        return { items: page, next: start + limit < all.length ? page[page.length - 1]!.id : null }
      },
      pluginsApi: {
        list: async () => { calls.push(['admin.pluginsApi.list', {}]); return adm().pluginsApi ?? { items: [], personal: [] } },
        preview: async (i: unknown) => { calls.push(['admin.pluginsApi.preview', i]); if (!data.plugins?.preview) throw rpcError('Dán đường dẫn repo GitHub công khai, ví dụ https://github.com/an-phat/ban-hang-b2b', 'BAD_REQUEST'); return data.plugins.preview },
        install: async (i: unknown) => { calls.push(['admin.pluginsApi.install', i]); return { id: 'p-cong-ty' } },
        // Khoá không vào bản ghi lời gọi.
        addSource: async (i: { key?: string }) => { calls.push(['admin.pluginsApi.addSource', noKey(i)]); return { connectorId: 'cn-cong-ty' } },
        setScope: async (i: unknown) => { calls.push(['admin.pluginsApi.setScope', i]); return { ok: true as const } },
        remove: async (i: { kind: 'plugin' | 'source'; id: string }) => {
          calls.push(['admin.pluginsApi.remove', i])
          const pa = adm().pluginsApi
          if (pa) pa.items = pa.items.filter((x) => x.id !== i.id)
          return { ok: true as const }
        },
      },
      installRequests: {
        list: async () => { calls.push(['admin.installRequests.list', {}]); return adm().installRequests ?? [] },
        approve: async (i: { requestId: string }) => {
          calls.push(['admin.installRequests.approve', i])
          const a = adm()
          if (!(a.installRequests ?? []).some((r) => r.requestId === i.requestId)) throw rpcError('Đề xuất không còn chờ duyệt', 'BAD_REQUEST')
          a.installRequests = (a.installRequests ?? []).filter((r) => r.requestId !== i.requestId)
          return { ok: true as const }
        },
        reject: async (i: { requestId: string; reason: string }) => {
          calls.push(['admin.installRequests.reject', i])
          const a = adm()
          if (!i.reason.trim()) throw rpcError('Cần lý do từ chối', 'BAD_REQUEST')
          if (!(a.installRequests ?? []).some((r) => r.requestId === i.requestId)) throw rpcError('Đề xuất không còn chờ duyệt', 'BAD_REQUEST')
          a.installRequests = (a.installRequests ?? []).filter((r) => r.requestId !== i.requestId)
          return { ok: true as const }
        },
      },
      orgPolicy: {
        get: async () => { calls.push(['admin.orgPolicy.get', {}]); return adm().orgPolicy ?? { memberInstall: true, internalAllow: [] } },
        set: async (i: { memberInstall?: boolean; chatShare?: boolean; internalAllow?: string[] }) => {
          calls.push(['admin.orgPolicy.set', i])
          const a = adm()
          const cur = a.orgPolicy ?? { memberInstall: true, internalAllow: [] }
          let allow = cur.internalAllow
          if (i.internalAllow !== undefined) {
            const n = normalizeAllowList(i.internalAllow)
            if (n.bad.length) throw rpcError(`Mục không hợp lệ: ${n.bad.join(', ')}`, 'BAD_REQUEST')
            allow = n.ok
          }
          a.orgPolicy = { memberInstall: i.memberInstall ?? cur.memberInstall, chatShare: i.chatShare ?? cur.chatShare ?? true, internalAllow: allow }
          return a.orgPolicy
        },
      },
      proactive: {
        get: async () => { calls.push(['admin.proactive.get', {}]); return adm().proactive ?? { enabled: false, verifierModel: null, helperModel: null, helperUsable: true, digestHour: 8, models: [], members: 0 } },
        set: async (i: { enabled: boolean; verifierModel: string | null }) => {
          calls.push(['admin.proactive.set', i])
          const a = adm()
          a.proactive = { ...(a.proactive ?? { enabled: false, verifierModel: null, helperModel: null, helperUsable: true, digestHour: 8, models: [], members: 0 }), ...i }
          return { ok: true as const }
        },
      },
      memoryReview: {
        get: async () => { calls.push(['admin.memoryReview.get', {}]); return adm().memoryReview ?? { on: true, helperModel: null, helperUsable: true, models: [] } },
        set: async (i: { on?: boolean; chatSuggest?: boolean; helperModel?: string | null }) => {
          calls.push(['admin.memoryReview.set', i])
          const a = adm()
          const cur = a.memoryReview ?? { on: true, helperModel: null, helperUsable: true, models: [] }
          a.memoryReview = { ...cur, ...(i.on !== undefined ? { on: i.on } : {}), ...(i.chatSuggest !== undefined ? { chatSuggest: i.chatSuggest } : {}), ...(i.helperModel !== undefined ? { helperModel: i.helperModel, helperUsable: true } : {}) }
          return a.memoryReview
        },
      },
      kb: {
        list: async () => { calls.push(['admin.kb.list', {}]); return adm().kb ?? [] },
        create: async (i: { name: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean; required?: boolean; scope: AdminScope }) => {
          calls.push(['admin.kb.create', i])
          const a = adm()
          if (!i.scope.all && !i.scope.spaceIds.length && !i.scope.departmentIds.length) throw rpcError('Chọn phạm vi cho bộ tài liệu', 'BAD_REQUEST')
          const id = `ko${(a.kb ?? []).length + 1}`
          ;(a.kb ??= []).push({ id, scope: 'org', spaceId: null, name: i.name, description: i.description ?? '', forGuests: !!i.forGuests, showSourcesToGuests: !!i.showSourcesToGuests, orgScope: i.scope, sources: 0, chunks: 0, processing: 0, errors: 0, required: !!i.required, pages: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true })
          return { id }
        },
        update: async (i: { id: string; name?: string; description?: string; forGuests?: boolean; showSourcesToGuests?: boolean; required?: boolean; scope?: AdminScope }) => {
          calls.push(['admin.kb.update', i])
          const c = adm().kb?.find((x) => x.id === i.id)
          if (!c) throw rpcError('Không tìm thấy bộ tài liệu', 'NOT_FOUND')
          const { id: _id, scope, ...rest } = i
          Object.assign(c, Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)), scope ? { orgScope: scope } : {})
          return { ok: true as const }
        },
        archive: async (i: { id: string }) => { calls.push(['admin.kb.archive', i]); const a = adm(); a.kb = (a.kb ?? []).filter((x) => x.id !== i.id); return { ok: true as const } },
      },
      kbEmbedding: {
        get: async () => { calls.push(['admin.kbEmbedding.get', {}]); const e = adm().kbEmbedding ?? { ref: null, options: [], chunks: 0 }; return { rerank: false, helperModel: null, ...e } },
        setRerank: async (i: { on: boolean }) => {
          calls.push(['admin.kbEmbedding.setRerank', i])
          const a = adm()
          const cur = { rerank: false, helperModel: null, ...(a.kbEmbedding ?? { ref: null, options: [], chunks: 0 }) }
          if (i.on && !cur.helperModel) throw rpcError('Cần chọn Model phụ trước', 'BAD_REQUEST')
          a.kbEmbedding = { ...cur, rerank: i.on }
          return a.kbEmbedding
        },
        set: async (i: { ref: string | null }) => {
          calls.push(['admin.kbEmbedding.set', i])
          const a = adm()
          const cur = a.kbEmbedding ?? { ref: null, options: [], chunks: 0 }
          if (i.ref && !cur.options.some((o) => o.ref === i.ref)) throw rpcError('Model này không dùng được', 'BAD_REQUEST')
          a.kbEmbedding = { ...cur, ref: i.ref }
          return a.kbEmbedding
        },
        check: async (i: { ref: string }) => { calls.push(['admin.kbEmbedding.check', i]); return adm().kbEmbeddingCheck ?? { ok: true as const, dims: 1024, ms: 400 } },
      },
    },
    me: {
      get: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' }, org: { id: 'o1', name: 'An Phát' }, role: data.role ?? 'owner', timezone: 'Asia/Ho_Chi_Minh', chatShare: data.chatShare ?? true }),
      update: async (i: { name?: string; timezone?: string }) => { calls.push(['me.update', i]); return { user: { id: 'u1', name: i.name ?? 'Minh Anh', email: 'a@anphat.vn' }, org: { id: 'o1', name: 'An Phát' }, role: 'owner', timezone: i.timezone ?? 'Asia/Ho_Chi_Minh', chatShare: data.chatShare ?? true } },
    },
    spaces: {
      list: async () => data.spaces.map((s) => ({ role: 'owner' as const, people: 1, bots: 0, groups: 0, ...s })),
      create: async (i: { name: string; userIds?: string[] }) => { calls.push(['spaces.create', i]); const s = { id: `s${data.spaces.length + 1}`, name: i.name, isPersonal: false }; data.spaces.push(s); return s },
      rename: async (i: { spaceId: string; name: string }) => { calls.push(['spaces.rename', i]); const s = data.spaces.find((x) => x.id === i.spaceId)!; s.name = i.name; return { id: s.id, name: s.name, isPersonal: s.isPersonal } },
      members: async (i: { spaceId: string }) => data.spaceMembers?.[i.spaceId] ?? [],
      addMembers: async (i: { spaceId: string; userIds: string[]; role: 'member' | 'admin' }) => { calls.push(['spaces.addMembers', i]); return { ok: true as const } },
      setRole: async (i: { spaceId: string; userId: string; role: 'member' | 'admin' }) => { calls.push(['spaces.setRole', i]); return { ok: true as const } },
      removeMember: async (i: { spaceId: string; userId: string }) => {
        calls.push(['spaces.removeMember', i])
        const list = data.spaceMembers?.[i.spaceId] ?? []
        const m = list.find((x) => x.userId === i.userId)
        if (m?.bots.length) throw Object.assign(new Error(ownerBlockText(m.name, m.bots, data.spaces.find((x) => x.id === i.spaceId)?.name ?? '')), { code: 'PRECONDITION_FAILED' })
        if (data.spaceMembers) data.spaceMembers[i.spaceId] = list.filter((x) => x.userId !== i.userId)
        return { ok: true as const }
      },
    },
    sections: {
      list: async (i: any) => data.sections.filter((x) => x.spaceId === i.spaceId),
      create: async (i: any) => { calls.push(['sections.create', i]); const x = { id: `sec${data.sections.length + 1}`, spaceId: i.spaceId, name: i.name }; data.sections.push(x); return x },
      rename: async (i: any) => { calls.push(['sections.rename', i]); const x = data.sections.find((y) => y.id === i.id)!; x.name = i.name; return x },
      remove: async (i: any) => { calls.push(['sections.remove', i]); data.sections = data.sections.filter((y) => y.id !== i.id); for (const b of data.bots) if (b.sectionId === i.id) b.sectionId = null; return { ok: true } },
    },
    apiKeys: {
      list: async () => data.apiKeys ?? [],
      listSpace: async (i: any) => { calls.push(['apiKeys.listSpace', i]); return data.apiKeysSpace ?? [] },
      create: async (i: any) => {
        calls.push(['apiKeys.create', i])
        if (data.apiKeyCreateNeedsReauth) throw Object.assign(new Error('Cần xác nhận lại danh tính bằng passkey hoặc mật khẩu'), { code: 'PRECONDITION_FAILED', data: { reauth: true } })
        const item = { id: `k${(data.apiKeys ?? []).length + 1}`, name: i.name, prefix: 'Nw8xYz12', spaceId: i.spaceId, spaceName: data.spaces.find((s) => s.id === i.spaceId)?.name ?? '', level: i.level, createdAt: new Date(), lastUsedAt: null, expiresAt: null, revokedAt: null, status: 'active', userId: 'u1', userName: 'Minh Anh' }
        data.apiKeys = [...(data.apiKeys ?? []), item as never]
        return { key: `aris_Nw8xYz12_${'Q'.repeat(43)}`, item }
      },
      revoke: async (i: any) => { calls.push(['apiKeys.revoke', i]); const k = (data.apiKeys ?? []).find((x: any) => x.id === i.id) as any; if (k) { k.status = 'revoked'; k.revokedAt = new Date() } return { ok: true } },
    },
    teams: {
      importPreview: async (i: any) => { calls.push(['teams.importPreview', i]); if (!data.teamPreview) throw new Error('Chưa có bản xem trước.'); return data.teamPreview },
      import: async (i: any) => {
        calls.push(['teams.import', i])
        return data.teamImportResult ?? { bots: (data.teamPreview?.bots ?? []).map((b, k) => ({ name: b.name, botId: `nb${k}` })), groups: [], droppedGroups: [], skippedRoutines: [] }
      },
      exportInfo: async (i: any) => { calls.push(['teams.exportInfo', i]); return data.teamExportInfo ?? { spaceName: 'Cá nhân', bots: [] } },
      export: async (i: any) => { calls.push(['teams.export', i]); return data.teamExport ?? { fileName: 'doi.aris-team.md', content: '---\n', notes: { otherSkills: 0, droppedGroups: 0 } } },
    },
    kb: {
      status: async () => { calls.push(['kb.status', {}]); return data.kbStatus ?? { embedding: false, isAdmin: false } },
      // Như API: bộ của chính space đó và mọi bộ công ty.
      list: async (i: any) => { calls.push(['kb.list', i]); const e = data.kbListError?.[i.spaceId]; if (e) throw e; return (data.kbCollections ?? []).filter((c) => c.scope === 'org' || c.spaceId === i.spaceId) },
      create: async (i: any) => { calls.push(['kb.create', i]); const id = `k${(data.kbCollections ?? []).length + 1}`; (data.kbCollections ??= []).push({ id, scope: 'space', spaceId: i.spaceId, name: i.name, description: i.description ?? '', forGuests: !!i.forGuests, showSourcesToGuests: !!i.showSourcesToGuests, orgScope: null, sources: 0, chunks: 0, processing: 0, errors: 0, required: false, pages: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true, facts: null, openGaps: 0 }); return { id } },
      update: async (i: any) => { calls.push(['kb.update', i]); return { ok: true } },
      archive: async (i: any) => { calls.push(['kb.archive', i]); data.kbCollections = (data.kbCollections ?? []).filter((c: any) => c.id !== i.id); return { ok: true } },
      sources: async (i: any) => { calls.push(['kb.sources', i]); return data.kbSources?.[i.collectionId] ?? [] },
      addUrl: async (i: any) => { calls.push(['kb.addUrl', i]); return { id: 'su1' } },
      addNote: async (i: any) => { calls.push(['kb.addNote', i]); return { id: 'sn1' } },
      note: async (i: any) => { calls.push(['kb.note', i]); return { title: 'Câu hỏi giao hàng', body: '## Giao hàng\nNội thành 1–2 ngày.' } },
      updateNote: async (i: any) => { calls.push(['kb.updateNote', i]); return { ok: true } },
      renameSource: async (i: any) => { calls.push(['kb.renameSource', i]); return { ok: true } },
      deleteSource: async (i: any) => { calls.push(['kb.deleteSource', i]); return { ok: true } },
      retrySource: async (i: any) => { calls.push(['kb.retrySource', i]); return { ok: true } },
      // Như API: 100 đoạn một trang theo offset.
      chunks: async (i: any) => { calls.push(['kb.chunks', i]); const all = data.kbChunks?.[i.sourceId] ?? { total: 0, items: [] }; const off = i.offset ?? 0; return { total: all.total, items: all.items.slice(off, off + 100) } },
      chunk: async (i: any) => {
        calls.push(['kb.chunk', i]); if (i.chunkId === 'mat') throw Object.assign(new Error('Nguồn đã xoá hoặc anh không có quyền xem'), { code: 'NOT_FOUND' })
        // Đoạn có trong kbChunks thì trả đúng nguồn và thứ tự của nó.
        const base = { id: i.chunkId, sourceId: 's1', collectionId: 'k1', collectionName: 'Sản phẩm và bảng giá', title: 'Chính sách đổi trả và bảo hành.docx', loc: { heading: 'Mục 3. Đổi trả trong 7 ngày' }, ord: 6, text: 'Trong 7 ngày kể từ ngày nhận hàng, khách được đổi.', externalUrl: null as string | null, syncKind: null as 'drive' | 'github' | 'website' | null }
        for (const [sourceId, v] of Object.entries(data.kbChunks ?? {})) { const c = (v.items as any[]).find((x) => x.id === i.chunkId); if (c) return { ...base, sourceId, ord: c.ord, loc: c.loc, text: c.text, externalUrl: c.externalUrl ?? null, syncKind: c.syncKind ?? null } }
        return base
      },
      trySearch: async (i: any) => { calls.push(['kb.trySearch', i]); return { hits: data.kbHits ?? [], reranked: data.kbReranked ?? null } },
      gaps: { list: async (i: any) => { calls.push(['kb.gaps.list', i]); return { topics: data.kbGapTopics ?? [], ungrouped: 0, helperReady: false } } },
      syncs: {
        driveStatus: async () => { calls.push(['kb.syncs.driveStatus', {}]); return data.kbDriveStatus ?? { googleReady: true, connectorId: 'cd1', connection: { id: 'cn1', accountLabel: 'ha.nguyen@anphat.vn', status: 'ok' as const } } },
        list: async (i: any) => { calls.push(['kb.syncs.list', i]); return data.kbSyncs?.[i.collectionId] ?? [] },
        probe: async (i: any) => { calls.push(['kb.syncs.probe', i]); return data.kbSyncProbe ?? { ok: true as const, title: 'anphat.vn/ho-tro', count: 2, skipped: 0, failed: 0 } },
        create: async (i: any) => { calls.push(['kb.syncs.create', i]); return { id: 'sy1' } },
        update: async (i: any) => { calls.push(['kb.syncs.update', i]); return { ok: true as const } },
        pause: async (i: any) => { calls.push(['kb.syncs.pause', i]); return { ok: true as const } },
        runNow: async (i: any) => { calls.push(['kb.syncs.runNow', i]); return { ok: true as const } },
        takeOver: async (i: any) => { calls.push(['kb.syncs.takeOver', i]); return { ok: true as const } },
        delete: async (i: any) => { calls.push(['kb.syncs.delete', i]); return { ok: true as const } },
        runs: async (i: any) => { calls.push(['kb.syncs.runs', i]); return (data.kbSyncRuns?.[i.id] ?? []) as never },
      },
      librarian: (() => {
        const c = (name: string, i: any) => { calls.push([`kb.librarian.${name}`, i]); const e = data.libError?.[name]; if (e) { delete data.libError![name]; throw e } }
        const st = (id: string) => data.libState?.[id] ?? { collectionId: id, enabled: false, lastRun: null, distilledAt: null, runRequestedAt: null, running: false, dismissedTopics: [], stewards: [], hasHelper: true, canWrite: true, canManage: true, scope: 'space' }
        return {
          get: async (i: any) => { c('get', i); return st(i.collectionId) },
          set: async (i: any) => { c('set', i); const s = { ...st(i.collectionId), ...(i.enabled !== undefined ? { enabled: i.enabled } : {}) }; (data.libState ??= {})[i.collectionId] = s; return s },
          runNow: async (i: any) => { c('runNow', i); return { ok: true } },
          restoreTopic: async (i: any) => { c('restoreTopic', i); return { ok: true } },
          pages: async (i: any) => { c('pages', i); return data.libPages?.[i.collectionId] ?? [] },
          page: async (i: any) => { c('page', i); const p = data.libPage?.[i.sourceId]; if (!p) throw Object.assign(new Error('Không tìm thấy trang'), { code: 'NOT_FOUND' }); return p },
          editPage: async (i: any) => { c('editPage', i); return { revision: i.baseRevision + 1 } },
          releasePage: async (i: any) => { c('releasePage', i); return { ok: true } },
          deletePage: async (i: any) => { c('deletePage', i); return { ok: true } },
          revisions: async (i: any) => { c('revisions', i); return data.libRevisions?.[i.sourceId] ?? [] },
          revision: async (i: any) => { c('revision', i); return data.libRevision?.[i.id] },
          restoreRevision: async (i: any) => { c('restoreRevision', i); return { revision: 9 } },
          proposals: async (i: any) => { c('proposals', i); return data.libProposals?.[i.collectionId] ?? [] },
          proposal: async (i: any) => { c('proposal', i); return data.libProposal?.[i.id] },
          decide: async (i: any) => { c('decide', i); return { status: i.accept ? 'accepted' : 'rejected', ...(i.accept ? { revision: 5 } : {}) } },
          issues: async (i: any) => { c('issues', i); return (data.libIssues?.[i.collectionId] ?? []).filter((x: any) => x.status === (i.status ?? 'open')) },
          dismissIssue: async (i: any) => { c('dismissIssue', i); return { ok: true } },
          reviews: async (i: any) => { c('reviews', i); return data.libReviews?.[i.collectionId] ?? [] },
          review: async (i: any) => { c('review', i); return data.libReview?.[i.id] },
        }
      })(),
    },
    bots: {
      kb: {
        get: async (i: any) => { calls.push(['bots.kb.get', i]); const e = data.botKbGetError?.[i.botId]; if (e) throw e; return data.botKb?.[i.botId] ?? { collectionIds: [], docsOnly: false, required: [] } },
        set: async (i: any) => {
          calls.push(['bots.kb.set', i])
          const err = data.botKbSetError?.[i.botId]; if (err) throw err
          const cur = data.botKb?.[i.botId] ?? { collectionIds: [], docsOnly: false }
          const ids = i.collectionIds ?? cur.collectionIds
          const req = (cur as { required?: string[] }).required ?? []
          const next = { collectionIds: ids, docsOnly: ids.length || req.length ? (i.docsOnly ?? cur.docsOnly) : false, required: req }
          ;(data.botKb ??= {})[i.botId] = next
          return { ...next, docsOnlyOff: cur.docsOnly && !next.docsOnly }
        },
      },
      list: async () => data.bots,
      setSection: async (i: any) => { calls.push(['bots.setSection', i]); data.bots.find((x) => x.id === i.id)!.sectionId = i.sectionId; return { ok: true } },
      create: async (i: any) => { calls.push(['bots.create', i]); const b = { ...data.bots[0], id: `b${data.bots.length + 1}`, spaceId: i.spaceId, name: i.name, mascot: i.mascot ?? 'aris', modelProvider: null, modelId: null }; data.bots.push(b); return b },
      pin: async (i: any) => { calls.push(['bots.pin', i]); const b = data.bots.find((x) => x.id === i.id)!; b.pinned = i.pinned; return { ok: true } },
      setNotify: async (i: any) => { calls.push(['bots.setNotify', i]); data.bots.find((x) => x.id === i.id)!.notify = i.notify; return { ok: true } },
      update: async (i: any) => { calls.push(['bots.update', i]); const b = data.bots.find((x) => x.id === i.id)!; Object.assign(b, i.patch); return b },
      remove: async (i: any) => { calls.push(['bots.remove', i]); data.bots = data.bots.filter((x) => x.id !== i.id); return { ok: true } },
      archive: async (i: any) => { calls.push(['bots.archive', i]); const b = data.bots.find((x) => x.id === i.id)!; data.bots = data.bots.filter((x) => x !== b); data.archivedBots.push(b); return { ok: true as const } },
      copyInfo: async (i: any) => { calls.push(['bots.copyInfo', i]); return { skippedRoutines: 0, ...data.copyInfo } },
      duplicate: async (i: any) => {
        calls.push(['bots.duplicate', i])
        const src = [...data.bots, ...data.archivedBots].find((x) => x.id === i.id) ?? data.bots[0]!
        const b = { ...src, id: `b${data.bots.length + data.archivedBots.length + 1}-copy`, name: i.name ?? data.copyInfo.copyName, pinned: false, unread: 0, last: null } as FakeData['bots'][number]
        data.bots.push(b)
        return { ...b, skippedRoutines: data.duplicateSkipped ?? 0 }
      },
      importPreview: async (i: any) => { calls.push(['bots.importPreview', i]); if (!data.importPreview) throw new Error('Chưa có bản xem trước.'); return data.importPreview },
      import: async (i: any) => {
        calls.push(['bots.import', i])
        const r = data.importResult ?? { botId: 'b-imp', skippedRoutines: [], skippedMemory: 0 }
        data.bots.push({ ...data.bots[0]!, id: r.botId, spaceId: i.spaceId, name: data.importPreview?.name ?? 'Bot nhập', pinned: false, unread: 0, last: null })
        return r
      },
      restore: async (i: any) => { calls.push(['bots.restore', i]); const b = data.archivedBots.find((x) => x.id === i.id)!; data.archivedBots = data.archivedBots.filter((x) => x !== b); data.bots.push(b as FakeData['bots'][number]); return { name: b.name } },
      listArchived: async (i: any) => { calls.push(['bots.listArchived', i]); return data.archivedBots.map((b) => ({ archivedAt: new Date(), pausedRoutines: 0, groups: [], canEdit: true, ...b })) },
      models: async (i: any) => {
        if (data.modelsPending) return new Promise(() => {})
        if (data.modelsError) throw data.modelsError
        const b = data.bots.find((x) => x.id === i.id)!
        const own = data.botModels[i.id]
        const credOf = (id: string) => data.models.find((c) => c.id === id)
        const head: ModelRow[] = b.modelProvider && b.modelId
          ? [{ credentialId: b.modelProvider, modelId: b.modelId, usable: true, label: credOf(b.modelProvider)?.label ?? null, scope: credOf(b.modelProvider)?.scope ?? 'org', restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, chatOnly: false }] : []
        return { canEdit: own?.canEdit ?? true, chain: own?.chain ?? head }
      },
      setBudget: async (i: any) => { calls.push(['bots.setBudget', i]); return { ok: true as const } },
      setAgentModel: async (i: any) => { calls.push(['bots.setAgentModel', i]); return { ok: true as const } },
      setModels: async (i: any) => {
        calls.push(['bots.setModels', i])
        active++; data.setModelsPeak = Math.max(data.setModelsPeak ?? 0, active)
        try { if (data.setModelsDelay) await new Promise((r) => setTimeout(r, data.setModelsDelay)) } finally { active-- }
        if (data.setModelsError) throw data.setModelsError
        const old = data.botModels[i.id]?.chain ?? []
        data.botModels[i.id] = { ...data.botModels[i.id], chain: i.chain.map((e: { credentialId: string; modelId: string }) => old.find((r) => r.credentialId === e.credentialId && r.modelId === e.modelId)
          ?? { ...e, usable: true, label: data.models.find((c) => c.id === e.credentialId)?.label ?? null, scope: 'org' as const, restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: null, chatOnly: false }) }
        return { ok: true }
      },
      revisions: async (_i: any) => data.revisions,
      // NC16: ngăn bot gọi danh sách phiên bản và nháp khi mở; mặc định chưa có bản nào.
      versions: { list: async (_i: any) => ({ live: 0, items: [], hasMore: false }) },
      draft: { get: async (_i: any) => null },
      undo: async (i: any) => { calls.push(['bots.undo', i]); return data.undoResult },
      restoreRevision: async (i: any) => { calls.push(['bots.restoreRevision', i]); return { ok: true } },
    },
    activity: { list: async (i: any) => { calls.push(['activity.list', i]); return { items: data.activity } } },
    files: {
      list: async (i: any) => { calls.push(['files.list', i]); return { items: data.files, total: data.files.length } },
      trash: async (i: any) => { calls.push(['files.trash', i]); return { items: [...data.trash] } },
      states: async (i: any) => { calls.push(['files.states', i]); return i.ids.map((id: string) => ({ id, ...(data.fileStates[id] ?? { state: 'ok', canDelete: false, canRestore: false }) })) },
    },
    usage: { report: async (i: any) => { calls.push(['usage.report', i]); if (data.usageError) throw data.usageError; return data.usage }, month: async (i: any) => { calls.push(['usage.month', i]); return data.usageMonth } },
    connections: {
      list: async (i: unknown) => { calls.push(['connections.list', i]); return { mine: [], available: [], canAddMcp: true, composioReady: false, apiSources: [], canInstall: true, ...data.conn } },
      composioApps: async (i: { q?: string }) => { calls.push(['connections.composioApps', i]); const q = (i.q ?? '').toLowerCase(); return (data.composioApps ?? []).filter((a) => !q || a.name.toLowerCase().includes(q)) },
      connectComposio: async (i: { app: string }) => { calls.push(['connections.connectComposio', i]); return { redirectUrl: `https://composio.test/link/${i.app}` } },
      disconnect: async (i: { id: string }) => { calls.push(['connections.disconnect', i]); if (data.conn?.mine) data.conn.mine = data.conn.mine.filter((m) => m.id !== i.id); return { ok: true as const } },
      refreshTools: async (i: unknown) => { calls.push(['connections.refreshTools', i]); return { ok: true as const } },
      probeMcp: async (i: unknown) => { calls.push(['connections.probeMcp', i]); return data.probe ?? { status: 'needs_login' as const, message: 'Kết nối được, máy chủ cần đăng nhập' } },
      addMcp: async (i: { label: string; url: string }) => { calls.push(['connections.addMcp', i]); return { id: 'mcp-moi', kind: 'mcp' as const, label: i.label, url: i.url, company: (data.role ?? 'owner') !== 'member', probe: data.probe ?? { status: 'needs_login' as const, message: 'Kết nối được, máy chủ cần đăng nhập' } } },
      setMcpKey: async (i: { connectorId: string; apiKey: string }) => { calls.push(['connections.setMcpKey', i]); if (i.apiKey === 'sai') throw new Error('Máy chủ không nhận khoá này.'); return { ok: true as const } },
      botList: async (i: { botId: string }) => { calls.push(['connections.botList', i]); return data.botConns?.[i.botId] ?? { canEdit: true, items: [] } },
      setBotShared: async (i: unknown) => { calls.push(['connections.setBotShared', i]); return { ok: true as const } },
      declineConnect: async (i: unknown) => { calls.push(['connections.declineConnect', i]); return { ok: true as const } },
      company: async (i: unknown) => { calls.push(['connections.company', i]); return data.company ?? { shared: [], policies: [] } },
    },
    plugins: {
      preview: async (i: unknown) => { calls.push(['plugins.preview', i]); if (!data.plugins?.preview) throw rpcError('Dán đường dẫn repo GitHub công khai, ví dụ https://github.com/an-phat/ban-hang-b2b', 'BAD_REQUEST'); return data.plugins.preview },
      install: async (i: unknown) => { calls.push(['plugins.install', i]); return { id: 'p-moi' } },
      list: async (i: unknown) => { calls.push(['plugins.list', i]); return data.plugins?.list ?? [] },
      get: async (i: { id: string }) => { calls.push(['plugins.get', i]); const d = data.plugins?.detail?.[i.id]; if (!d) throw rpcError('Không tìm thấy plugin này', 'NOT_FOUND'); return d },
      check: async (i: unknown) => { calls.push(['plugins.check', i]); return data.plugins?.diff ?? { upToDate: true as const } },
      update: async (i: unknown) => { calls.push(['plugins.update', i]); return { ok: true as const } },
      uninstall: async (i: { id: string }) => { calls.push(['plugins.uninstall', i]); if (data.plugins?.list) data.plugins.list = data.plugins.list.filter((p) => p.id !== i.id); return { ok: true as const } },
      cloneSkill: async (i: unknown) => { calls.push(['plugins.cloneSkill', i]); return { id: 'sk-ban-sao', name: 'lap-bao-gia-b2b-copy' } },
    },
    promotions: {
      propose: async (i: unknown) => { calls.push(['promotions.propose', i]); return { ok: true as const } },
      withdraw: async (i: unknown) => { calls.push(['promotions.withdraw', i]); return { ok: true as const } },
    },
    sources: {
      // Khoá không bao giờ vào bản ghi lời gọi: test web kiểm khoá không nằm trong calls.
      preview: async (i: { key?: string }) => { calls.push(['sources.preview', noKey(i)]); return data.sources?.preview ?? { name: 'Kho hàng nội bộ', baseUrl: 'https://kho.anphat.test/v1', auth: { type: 'api_key' as const, in: 'header' as const, name: 'X-Api-Key' }, operations: [], skipped: [], tooMany: null, needsKey: false } },
      save: async (i: { key?: string }) => { calls.push(['sources.save', noKey(i)]); return { connectorId: 'cn-moi' } },
      get: async (i: { connectorId: string }) => { calls.push(['sources.get', i]); const d = data.sources?.detail?.[i.connectorId]; if (!d) throw rpcError('Không tìm thấy nguồn này', 'NOT_FOUND'); return d },
      // Gợi ý như apiKeyHint của máy chủ: khoá từ 12 ký tự mới hiện bốn ký tự cuối.
      setKey: async (i: { connectorId: string; key: string }) => { calls.push(['sources.setKey', noKey(i)]); return { keyHint: i.key.length >= 12 ? `•••• ${i.key.slice(-4)}` : '••••' } },
      clearKey: async (i: unknown) => { calls.push(['sources.clearKey', i]); return { ok: true as const } },
      setOperations: async (i: unknown) => { calls.push(['sources.setOperations', i]); return { ok: true as const } },
      reload: async (i: unknown) => { calls.push(['sources.reload', i]); return { changed: true, added: 1, removed: 0, baseUrlChanged: null } },
      remove: async (i: unknown) => { calls.push(['sources.remove', i]); return { ok: true as const } },
    },
    orgSearch: {
      get: async (i: unknown) => {
        calls.push(['orgSearch.get', i])
        if (data.searchGetFails) { data.searchGetFails--; throw new TypeError('Failed to fetch') }
        data.search ??= { chain: (['brave', 'tavily', 'deepseek', 'duckduckgo'] as const).map((source) => ({ source, enabled: true })), hasBraveKey: false, hasTavilyKey: false, deepseekReady: false, errors: {} }
        return structuredClone(data.search)
      },
      // Khoá 'sai': BAD_REQUEST như API khi nhà cung cấp từ chối khoá; 'mang': BAD_GATEWAY như khi không gọi được nhà cung cấp.
      setKey: async (i: { source: 'brave' | 'tavily'; key: string | null }) => {
        calls.push(['orgSearch.setKey', i])
        const name = i.source === 'brave' ? 'Brave' : 'Tavily'
        if (i.key === 'sai') throw Object.assign(new Error(`${name} không nhận khoá này. Kiểm lại khoá rồi lưu lại.`), { code: 'BAD_REQUEST' })
        if (i.key === 'mang') throw Object.assign(new Error(`Không gọi được ${name} để thử khoá. Thử lại sau ít phút.`), { code: 'BAD_GATEWAY' })
        const o = await rpc.orgSearch.get({})
        o[i.source === 'brave' ? 'hasBraveKey' : 'hasTavilyKey'] = i.key !== null
        delete o.errors[i.source]
        data.search = o
        return structuredClone(o)
      },
      setChain: async (i: { chain: Awaited<ReturnType<Rpc['orgSearch']['get']>>['chain'] }) => {
        calls.push(['orgSearch.setChain', i])
        chainActive++; data.searchChainMax = Math.max(data.searchChainMax ?? 0, chainActive)
        try {
          if (data.searchChainGate) await data.searchChainGate
          if (data.searchChainDelay) await new Promise((r) => setTimeout(r, data.searchChainDelay))
          if (data.searchChainError) throw data.searchChainError
          const o = await rpc.orgSearch.get({})
          o.chain = i.chain
          data.search = o
          return structuredClone(o)
        } finally { chainActive-- }
      },
    },
    orgConnect: {
      get: async () => data.org ?? { googleClientId: null, hasGoogleSecret: false, hasComposioKey: false, allowMemberMcp: false, redirectUri: 'https://aris.test/api/connect/callback', servers: [] },
      set: async (i: Record<string, unknown>) => {
        calls.push(['orgConnect.set', i])
        if (i.composioKey === 'sai') throw Object.assign(new Error('Composio không nhận khoá này. Kiểm lại khoá rồi lưu lại.'), { code: 'BAD_REQUEST' })
        const o = { ...(data.org ?? await rpc.orgConnect.get({})) }
        if (i.googleClientId !== undefined) o.googleClientId = i.googleClientId as string | null
        if (i.googleClientSecret !== undefined) o.hasGoogleSecret = i.googleClientSecret !== null
        if (i.composioKey !== undefined) o.hasComposioKey = i.composioKey !== null
        if (i.allowMemberMcp !== undefined) o.allowMemberMcp = i.allowMemberMcp as boolean
        data.org = o
        return o
      },
      removeServer: async (i: { id: string }) => { calls.push(['orgConnect.removeServer', i]); const o = { ...(data.org ?? await rpc.orgConnect.get({})) }; o.servers = o.servers.filter((x) => x.id !== i.id); data.org = o; return o },
    },
    models: {
      overview: async () => {
        const role = data.role ?? 'owner', admin = role !== 'member'
        const manage = (c: FakeData['models'][number]) => (c.scope === 'personal' ? true : admin)
        return { allowPersonal: data.allowPersonal ?? true, canManageOrg: admin, plans: (data.chatgptSignin ?? true ? (data.plans ?? ['chatgpt', 'supergrok']) : (data.plans ?? []).filter((x) => x !== 'chatgpt')) as never, personalOffBots: data.personalOffBots ?? 0, internalHosts: data.internalHosts ?? [], machineAgents: (data.machineAgents ?? []) as never, others: (data.others ?? []).map((o) => ({ ...o, botsLosingAll: o.botsLosingAll ?? o.botCount })), credentials: data.models.map((c) => ({
          id: c.id, label: c.label, baseUrl: manage(c) ? c.baseUrl : null, keyHint: manage(c) ? '7c3d' : null, status: c.status ?? 'ok', checkedAt: new Date(0),
          scope: c.scope ?? 'org', active: c.active ?? true, canManage: manage(c), authKind: c.authKind ?? 'api_key', embeddingModel: c.embeddingModel ?? null, planOwnerName: c.planOwnerName ?? null, planUsage: c.planUsage ?? null, restUntil: c.restUntil ?? null, restKind: c.restKind ?? null, nearLimit: c.nearLimit ?? false, botCount: manage(c) ? c.botCount ?? 0 : 0, botsLosingAll: manage(c) ? c.botsLosingAll ?? c.botCount ?? 0 : 0,
          models: c.models.map((m) => ({ id: m, tools: c.tools?.[m] ?? null, tokensThisMonth: 0, fallbackBotCount: c.fallbackBots?.[m] ?? 0, bots: data.bots.filter((b) => b.modelProvider === c.id && b.modelId === m).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot })) })),
        })) }
      },
      planBegin: async (i: any) => { calls.push(['models.planBegin', i]); return { loginId: 'l1', userCode: 'AB12-CD345', verificationUrl: 'https://auth.openai.com/codex/device', expiresInSeconds: 900 } },
      planPoll: async (i: any) => {
        calls.push(['models.planPoll', i])
        if (data.chatgptPoll instanceof Error) throw data.chatgptPoll
        return data.chatgptPoll ?? { state: 'pending', message: null, planLabel: null, models: [], existing: null }
      },
      machineAgentRefresh: async (i: any) => { calls.push(['models.machineAgentRefresh', i]); return { ok: true as const } },
      machineAgentLogin: async (i: any) => { calls.push(['models.machineAgentLogin', i]); return { verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'AB12-CD345' } },
      machineAgentLoginCancel: async (i: any) => { calls.push(['models.machineAgentLoginCancel', i]); return { ok: true as const } },
      planFinish: async (i: any) => { calls.push(['models.planFinish', i]); return { id: 'g1', label: 'ChatGPT Plus', baseUrl: null, models: i.models, scope: i.scope, spaceId: null, active: true, deepseek: false, authKind: 'chatgpt', planOwnerName: 'Trần Minh Anh' } },
      planCancel: async (i: any) => { calls.push(['models.planCancel', i]); return { ok: true } },
      setEmbedding: async (i: { credentialId: string; embeddingModel: string | null }) => {
        calls.push(['models.setEmbedding', i])
        const c = data.models.find((x) => x.id === i.credentialId)
        if (!c || (c.authKind ?? 'api_key') !== 'api_key') throw rpcError('Khoá này không dùng được cho embedding', 'BAD_REQUEST')
        c.embeddingModel = i.embeddingModel
        return { ok: true as const }
      },
      setPersonalPolicy: async (i: any) => { calls.push(['models.setPersonalPolicy', i]); data.allowPersonal = i.allow; return { ok: true } },
      probe: async (i: any) => { calls.push(['models.probe', i]); return { models: [{ id: 'deepseek-flash', contextLength: 1048576 }, { id: 'deepseek-v4-pro', contextLength: 1048576 }] } },
      available: async (i: any) => { calls.push(['models.available', i]); if (data.availableError) throw data.availableError; return { models: [{ id: 'deepseek-flash', contextLength: 1048576 }, { id: 'deepseek-v4-pro', contextLength: 1048576 }] } },
      update: async (i: any) => {
        calls.push(['models.update', i])
        if (data.updateWarning && !i.detach) throw rpcError(data.updateWarning, 'PRECONDITION_FAILED')
        const c = data.models.find((x) => x.id === i.credentialId)!
        c.models = i.models
        return { id: c.id, label: c.label, baseUrl: c.baseUrl ?? null, models: c.models, scope: c.scope ?? 'org', spaceId: null, active: true, deepseek: false, authKind: 'api_key' as const, planOwnerName: null, noTools: [] }
      },
      check: async (i: any) => {
        calls.push(['models.check', i])
        // Kết quả thử gọi công cụ mới (checkTools) ghi vào nhà cung cấp, như api ghi tools_ok.
        const c = data.models.find((x) => x.id === i.credentialId)
        if (c && data.checkTools) c.tools = { ...c.tools, ...data.checkTools }
        return { ok: true, message: null, tools: c?.tools ?? {} }
      },
      remove: async (i: any) => { calls.push(['models.remove', i]); if (data.removeError) throw data.removeError; return { ok: true } },
      list: async () => data.models.map((c) => ({ scope: 'org' as const, spaceId: null, active: true, deepseek: !!c.baseUrl?.includes('api.deepseek.com'), authKind: 'api_key' as const, planOwnerName: null, noTools: Object.entries(c.tools ?? {}).filter(([, ok]) => !ok).map(([m]) => m), ...c, baseUrl: (data.role ?? 'owner') === 'member' && (c.scope ?? 'org') === 'org' ? null : c.baseUrl })), connect: async (i: any) => { calls.push(['models.connect', i]); const c = { id: `c${data.models.length + 1}`, label: i.label, baseUrl: i.baseUrl, models: i.models, ...(data.connectTools ? { tools: data.connectTools } : {}) }; data.models.push(c); return c }, },
    onboarding: {
      get: async () => ({ surveyDone: data.onboarded, hasModel: data.models.length > 0, done: data.onboarded, arisBotId: 'b1' }),
      survey: async (i: unknown) => { calls.push(['onboarding.survey', i]); return { ok: true } },
      finish: async (i: unknown) => { calls.push(['onboarding.finish', i]); data.onboarded = true; return { botId: 'b1' } },
    },
    computer: {
      status: async () => ({ online: true, state: 'running', canControl: true, activity: { text: 'Mở trang · vi.wikipedia.org', at: new Date(0) }, frameFileId: 'f1', lease: null, today: { actions: 38, frames: 11, minutes: 14 }, files: [{ path: 'bao-cao.xlsx', size: 43008 }] }),
      take: async (i: unknown) => { calls.push(['computer.take', i]); return { expiresAt: new Date(Date.now() + 900_000) } },
      needAnswer: async (i: unknown) => { calls.push(['computer.needAnswer', i]); return { ok: true } },
      typeSecret: async (i: unknown) => { calls.push(['computer.typeSecret', i]); return { ok: true } },
      events: async () => [],
    },
    botMessages: {
      chain: async (i: unknown) => { calls.push(['botMessages.chain', i]); return { items: data.chain } },
      team: async (i: unknown) => { calls.push(['botMessages.team', i]); return data.team },
    },
    memory: {
      overview: async () => {
        calls.push(['memory.overview', {}])
        return data.memoryOverview ?? [
          ...data.spaces.map((s) => ({ scope: 'shared' as const, id: s.id, name: s.name, count: data.memory[`shared:${s.id}`]?.items.length ?? 0, pending: data.memorySuggestions?.[`shared:${s.id}`]?.length ?? 0 })),
          ...data.bots.map((b) => ({ scope: 'bot' as const, id: b.id, name: b.name, mascot: b.mascot, count: data.memory[`bot:${b.id}`]?.items.length ?? 0, pending: data.memorySuggestions?.[`bot:${b.id}`]?.length ?? 0 })),
        ]
      },
      get: async (i: any) => data.memory[memKey(i)] ?? emptyMemory(i.spaceId ?? 's1'),
      update: async (i: any) => {
        calls.push(['memory.update', i])
        const cur = data.memory[memKey(i)] ?? emptyMemory(i.spaceId ?? 's1')
        if (data.conflicts > 0) {
          data.conflicts--
          const latest = { ...cur, revision: cur.revision + 1, items: [...cur.items, { id: 'zz00', text: 'Mục bot vừa thêm', by: { kind: 'bot' as const, id: 'b1', name: 'Aris', mascot: 'aris', me: false }, at: new Date(), canEdit: true }] }
          data.memory[memKey(i)] = latest
          throw Object.assign(new Error('Ghi chú vừa đổi ở nơi khác.'), { code: 'CONFLICT', data: { revision: latest.revision } })
        }
        const items = i.items.map((n: any, k: number) => {
          const prev = cur.items.find((x) => x.id === n.id)
          const exp = n.exp === undefined ? prev?.exp : n.exp ?? undefined
          return { ...(prev ?? { by: { kind: 'user', id: 'u1', name: 'Minh Anh', mascot: null, me: true }, at: new Date(), canEdit: true }), id: n.id ?? `n${k}`, text: n.text, exp }
        })
        const next = { ...cur, revision: cur.revision + 1, items }
        data.memory[memKey(i)] = next
        return next
      },
      changes: async (i: any) => { calls.push(['memory.changes', i]); return data.memoryChanges?.[memKey(i)] ?? [] },
      undoBatch: async (i: any) => {
        calls.push(['memory.undoBatch', i])
        const k = memKey(i)
        const b = data.memoryChanges?.[k]?.find((x) => x.batchId === i.batchId)
        if (b) b.undone = true
        const cur = data.memory[k] ?? emptyMemory(i.spaceId ?? 's1')
        const next = { ...cur, revision: cur.revision + 1 }
        data.memory[k] = next
        return { view: next, undone: b ? b.ops.length : 0, skipped: data.undoSkipped ?? 0 }
      },
      suggestions: async (i: any) => { calls.push(['memory.suggestions', i]); return data.memorySuggestions?.[memKey(i)] ?? [] },
      resolveSuggestion: async (i: any) => {
        calls.push(['memory.resolveSuggestion', i])
        const k = memKey(i)
        const s = data.memorySuggestions?.[k]?.find((x) => x.id === i.id)
        if (data.memorySuggestions?.[k]) data.memorySuggestions[k] = data.memorySuggestions[k]!.filter((x) => x.id !== i.id)
        const drop = new Set(i.action === 'drop' ? s?.drop.map((d) => d.id) ?? [] : [])
        const cur = data.memory[k] ?? emptyMemory(i.spaceId ?? 's1')
        const next = { ...cur, revision: cur.revision + 1, items: cur.items.filter((x) => !drop.has(x.id)) }
        data.memory[k] = next
        return next
      },
      unforget: async (i: any) => {
        calls.push(['memory.unforget', i])
        const k = memKey(i)
        const cur = data.memory[k] ?? emptyMemory(i.spaceId ?? 's1')
        const next = { ...cur, revision: cur.revision + 1, forgotten: (cur.forgotten ?? []).filter((f) => f.id !== i.id) }
        data.memory[k] = next
        return next
      },
      revisions: async () => [],
      restore: async (i: any) => { calls.push(['memory.restore', i]); return data.memory[memKey(i)] },
      undoReview: async (i: { cardId: string }) => { calls.push(['memory.undoReview', i]); if (data.undoReviewError) throw data.undoReviewError; return { ok: true as const, changed: 1 } },
      reviewSetting: async (i: { botId: string }) => ({ ...(data.memoryReview?.[i.botId] ?? { on: true, orgOn: true, canChange: true }) }),
      setReview: async (i: { botId: string; on: boolean }) => {
        calls.push(['memory.setReview', i])
        const cur = data.memoryReview?.[i.botId] ?? { on: true, orgOn: true, canChange: true }
        if (!cur.canChange) throw rpcError('Chỉ chủ bot đổi được công tắc này.', 'FORBIDDEN')
        if (!cur.orgOn) throw rpcError('Quản trị đã tắt', 'PRECONDITION_FAILED')
        data.memoryReview = { ...data.memoryReview, [i.botId]: { ...cur, on: i.on } }
        return { ...cur, on: i.on }
      },
    },
    openWork: {
      list: async (i: any) => data.openWork[i.botId] ?? { canEdit: true, items: [] },
      update: async (i: any) => { calls.push(['openWork.update', i]); const w = data.openWork[i.botId]?.items.find((x) => x.id === i.id); if (w) { w.state = i.state; w.doneAt = i.state === 'done' ? new Date() : null } if (i.state === 'done' && data.todayOverview) data.todayOverview = { ...data.todayOverview, openWork: data.todayOverview.openWork.filter((x) => x.id !== i.id) }; return { ok: true } },
      delete: async (i: any) => { calls.push(['openWork.delete', i]); return { ok: true } },
    },
    approvals: {
      get: async (i: { botId: string }) => {
        const sp = data.spaces.find((x) => x.id === data.bots.find((b) => b.id === i.botId)?.spaceId) ?? data.spaces[0]
        const a = data.approval
        calls.push(['approvals.get', i])
        return { mode: a.mode, spaceMin: a.spaceMin, spaceId: sp.id, spaceName: sp.name, canEdit: a.canEdit, canEditSpace: a.canEditSpace }
      },
      setMode: async (i: any) => { calls.push(['approvals.setMode', i]); data.approval.mode = i.mode; return { mode: i.mode } },
      answer: async (i: unknown) => { calls.push(['approvals.answer', i]); return { ok: true } },
      // GĐ 3 đợt 2: gửi thẻ và người duyệt thay.
      forward: async (i: unknown) => { calls.push(['approvals.forward', i]); return { ok: true } },
      delegate: {
        get: async (i: unknown) => { calls.push(['approvals.delegate.get', i]); return { delegate: null, members: [] } },
        set: async (i: unknown) => { calls.push(['approvals.delegate.set', i]); return { delegate: null } },
        remove: async (i: unknown) => { calls.push(['approvals.delegate.remove', i]); return { ok: true } },
      },
      rules: {
        list: async (i: { botId?: string }) => ({
          canEdit: i.botId ? data.approval.canEdit : data.approval.canEditSpace,
          rules: i.botId ? data.approval.rules : data.approval.rules.filter((r) => r.scope === 'space'),
        }),
        add: async (i: any) => {
          calls.push(['approvals.rules.add', i])
          const r: ApprovalRule = { id: `r${data.approval.rules.length + 1}`, effect: i.effect, tool: i.tool, pattern: i.pattern ?? null, scope: i.botId ? 'bot' : 'space', createdBy: 'u1', createdByName: 'Minh Anh', createdAt: new Date(), canRemove: true }
          data.approval.rules.push(r)
          return r
        },
        remove: async (i: { id: string }) => { calls.push(['approvals.rules.remove', i]); data.approval.rules = data.approval.rules.filter((r) => r.id !== i.id); return { ok: true } },
      },
      space: {
        get: async (i: { spaceId: string }) => ({ minMode: data.approval.spaceMin, spaceName: data.spaces.find((x) => x.id === i.spaceId)?.name ?? '', canManage: data.approval.canEditSpace }),
        set: async (i: any) => { calls.push(['approvals.space.set', i]); data.approval.spaceMin = i.minMode; return { minMode: i.minMode } },
      },
      log: {
        list: async (i: { spaceId: string; botId?: string; verdict?: 'allow' | 'deny' | 'ask'; cursor?: string }) => {
          calls.push(['approvals.log.list', i])
          const d = data.approvalLog ?? { items: [], bots: [] }
          const all = d.items.filter((x) => (!i.botId || x.botId === i.botId) && (!i.verdict || x.verdict === i.verdict))
          const from = i.cursor ? Number(i.cursor) : 0, n = d.page ?? 50
          return { items: all.slice(from, from + n), next: from + n < all.length ? String(from + n) : null, bots: d.bots }
        },
      },
    },
    botCaps: {
      skills: async (i: { botId: string }) => { calls.push(['botCaps.skills', i]); return data.botCaps?.skills ?? emptySkillsView() },
      skillChoices: async (i: { botId: string }) => { calls.push(['botCaps.skillChoices', i]); return data.botCaps?.choices ?? { org: [], mine: [] } },
      setSkills: async (i: { botId: string; skillIds: string[] }) => {
        calls.push(['botCaps.setSkills', i])
        const caps = capsOf()
        const cur = caps.skills ?? emptySkillsView()
        const choices = caps.choices ?? { org: [], mine: [] }
        const mandatory = cur.assigned.filter((s) => s.reason === 'mandatory')
        const was = cur.assigned.filter((s) => s.reason === 'assigned')
        const want = [...new Set(i.skillIds)].filter((id) => !mandatory.some((m) => m.id === id))
        const fromChoice = (id: string): CapSkillView | null => {
          const c = [...choices.org, ...choices.mine].find((x) => x.id === id)
          if (!c) return null
          return { id: c.id, name: c.name, description: c.description, source: c.source, ownerKind: choices.org.includes(c) ? 'org' : 'user', reason: 'assigned', match: null, assigned: { byName: 'Minh Anh', at: new Date() }, scopeText: c.scopeText, authorName: c.authorName }
        }
        const kept = was.filter((s) => want.includes(s.id))
        const added = want.filter((id) => !was.some((s) => s.id === id)).map((id) => fromChoice(id))
        if (added.some((s) => !s)) throw rpcError('Có skill không gán được cho bot này.', 'BAD_REQUEST')
        const manualBefore = kept.some((s) => s.assigned?.byName != null)
        const after = kept.length + added.length
        const only = after === 0 ? false : !manualBefore && added.length > 0 ? true : cur.only
        const assigned = [...kept, ...(added as CapSkillView[]), ...mandatory]
        caps.skills = { ...cur, only, assigned }
        for (const c of [...choices.org, ...choices.mine]) c.assigned = want.includes(c.id)
        return caps.skills
      },
      setSkillsOnly: async (i: { botId: string; on: boolean }) => {
        calls.push(['botCaps.setSkillsOnly', i])
        const caps = capsOf()
        const cur = caps.skills ?? emptySkillsView()
        if (i.on && !cur.assigned.some((s) => s.reason === 'assigned')) throw rpcError('Gán skill trước rồi mới bật được.', 'PRECONDITION_FAILED')
        caps.skills = { ...cur, only: i.on }
        return caps.skills
      },
      connections: async (i: { botId: string }) => { calls.push(['botCaps.connections', i]); return data.botCaps?.conns ?? { canEdit: true, only: false, items: [] } },
      connectionChoices: async (i: { botId: string }) => { calls.push(['botCaps.connectionChoices', i]); return data.botCaps?.connChoices ?? [] },
      setConnections: async (i: { botId: string; picks: Array<{ connectorId: string; connectionId: string | null }> }) => {
        calls.push(['botCaps.setConnections', i])
        const caps = capsOf()
        if (!caps.conns) caps.conns = { canEdit: true, only: false, items: [] }
        const conns = caps.conns
        for (const p of i.picks) {
          const g = caps.connChoices?.find((x) => x.connectorId === p.connectorId)
          if (g) g.current = p.connectionId
          const opt = g?.options.find((o) => o.connectionId === p.connectionId)
          const it = conns.items.find((x) => x.connectorId === p.connectorId)
          if (it) Object.assign(it, p.connectionId ? { reason: 'assigned', account: opt?.account ?? it.account, permissions: opt?.permissions ?? null } : { reason: 'none', account: null, permissions: null })
        }
        return conns
      },
      setConnectionsOnly: async (i: { botId: string; on: boolean }) => {
        calls.push(['botCaps.setConnectionsOnly', i])
        const caps = capsOf()
        caps.conns = { ...(caps.conns ?? { canEdit: true, items: [] }), only: i.on }
        return caps.conns
      },
    },
    skills: {
      list: async () => { calls.push(['skills.list', {}]); return (data.skillList ?? []).map((k) => ({ promotion: null, disabled: false, ...k })) },
      orgList: async () => { calls.push(['skills.orgList', {}]); return data.orgSkills ?? [] },
      orgGet: async (i: { id: string }) => {
        calls.push(['skills.orgGet', i])
        const k = data.orgSkills?.find((x) => x.id === i.id)
        if (!k) throw rpcError('Không tìm thấy skill', 'NOT_FOUND')
        return { id: k.id, name: k.name, description: k.description, body: data.skillBodies?.[k.id] ?? '' }
      },
      propose: async (i: { id: string }) => {
        calls.push(['skills.propose', i])
        const k = data.skillList?.find((x) => x.id === i.id)
        if (!k) throw rpcError('Không tìm thấy skill', 'NOT_FOUND')
        if (k.disabled) throw rpcError('Skill đang bị quản trị tắt, không đề xuất được', 'BAD_REQUEST')
        if (k.promotion?.status === 'pending') throw rpcError('Skill này đang chờ duyệt', 'CONFLICT')
        k.promotion = { status: 'pending', reason: null, decidedByName: null, decidedAt: null, createdAt: new Date() }
        return { ok: true as const }
      },
      withdraw: async (i: { id: string }) => {
        calls.push(['skills.withdraw', i])
        const k = data.skillList?.find((x) => x.id === i.id)
        if (!k) throw rpcError('Không tìm thấy skill', 'NOT_FOUND')
        if (k.promotion?.status === 'pending') k.promotion = null
        return { ok: true as const }
      },
      get: async (i: { id: string }) => { calls.push(['skills.get', i]); const k = data.skillList?.find((x) => x.id === i.id); return { id: i.id, name: k?.name ?? '', body: data.skillBodies?.[i.id] ?? '', bots: k?.bots ?? [] } },
      create: async (i: any) => { calls.push(['skills.create', i]); if (data.skillCreateError) throw data.skillCreateError; return { id: 'k-new' } },
      update: async (i: any) => { calls.push(['skills.update', i]); return { ok: true as const } },
      archive: async (i: { id: string }) => { calls.push(['skills.archive', i]); return { ok: true as const } },
      builtin: async () => data.builtinSkills ?? [],
      forBot: async (i: { botId: string }) => { calls.push(['skills.forBot', i]); return data.botSkills?.[i.botId] ?? [] },
      githubPreview: async (i: { url: string }) => { calls.push(['skills.githubPreview', i]); if (data.githubError) throw data.githubError; return data.githubPreview! },
      undoSave: async (i: { skillId: string; revision: number }) => { calls.push(['skills.undoSave', i]); if (data.undoError) throw data.undoError; return { ok: true as const } },
    },
    tables: {
      list: async (i: { spaceId: string }) => { calls.push(['tables.list', i]); return (data.dataTables ?? []).filter((t) => !t.archivedAt) },
      get: async (i: { tableId: string }) => {
        calls.push(['tables.get', i])
        const t = data.dataTables?.find((x) => x.id === i.tableId)
        if (!t) throw rpcError('Không tìm thấy bảng', 'NOT_FOUND')
        return t
      },
    },
    routines: {
      permits: {
        list: async (i: unknown) => { calls.push(['routines.permits.list', i]); return { epoch: 0, canManage: true, items: [] } },
        remove: async (i: unknown) => { calls.push(['routines.permits.remove', i]); return { ok: true } },
        reapprove: async (i: unknown) => { calls.push(['routines.permits.reapprove', i]); return { count: 0 } },
      },
      list: async () => ({ canAdd: data.routinesCanAdd, items: data.routines }),
      get: async (i: { id: string }) => data.routines.find((r) => r.id === i.id) ?? { ...baseRoutine, id: i.id, trigger: { kind: 'webhook' }, describe: 'Khi có webhook', hasKey: true },
      create: async (i: any) => {
        calls.push(['routines.create', i])
        const routine = { ...baseRoutine, ...i, describe: 'Khi có webhook', hasKey: i.trigger.kind === 'webhook' }
        data.routines.push(routine)
        return { routine, key: i.trigger.kind === 'webhook' || i.trigger.kind === 'github' ? data.routineKey : null }
      },
      update: async (i: any) => {
        calls.push(['routines.update', i])
        const r = data.routines.find((x) => x.id === i.id)!
        Object.assign(r, Object.fromEntries(Object.entries(i).filter(([, v]) => v !== undefined)))
        return { routine: r, key: null }
      },
      delete: async (i: any) => { calls.push(['routines.delete', i]); data.routines = data.routines.filter((r) => r.id !== i.id); return { ok: true } },
      setEnabled: async (i: any) => { calls.push(['routines.setEnabled', i]); const r = data.routines.find((x) => x.id === i.id)!; r.enabled = i.enabled; return r },
      runNow: async (i: any) => { calls.push(['routines.runNow', i]); return { routineRunId: 'rr' } },
      runs: async (i: any) => {
        calls.push(['routines.runs', i])
        const after = i.before ? data.routineRuns.filter((r) => new Date(r.scheduledFor) < new Date(i.before)) : data.routineRuns
        return { total: data.routineRuns.length, items: after.slice(0, i.limit ?? 20) }
      },
      rotateKey: async (i: any) => { calls.push(['routines.rotateKey', i]); return { key: data.routineKey } },
      preview: async (i: any) => {
        calls.push(['routines.preview', i])
        const t = i.trigger
        if (t.kind === 'schedule' && t.every === 'day' && !/^\d\d:\d\d$/.test(t.at ?? '')) throw new Error('Lịch không hợp lệ: giờ phải theo dạng HH:MM, ví dụ 07:00')
        const hook = t.kind === 'webhook' || t.kind === 'github'
        return {
          describe: t.kind === 'schedule' && t.every === 'day' ? `Mỗi ngày lúc ${t.at}` : 'Mô tả', timezone: i.timezone ?? 'Asia/Ho_Chi_Minh',
          runs: hook ? [] : Array.from({ length: 5 }, (_, n) => new Date(Date.UTC(2026, 10, 4 + n))),
        }
      },
    },
    human: { answer: async (i: unknown) => { calls.push(['human.answer', i]); return { ok: true } } },
    secrets: {
      list: async () => ({ canManage: true, items: [] }),
      create: async (i: unknown) => { calls.push(['secrets.create', i]); return { id: 'x', name: 'y' } },
      delete: async (i: unknown) => { calls.push(['secrets.delete', i]); return { ok: true } },
      reveal: async (i: unknown) => { calls.push(['secrets.reveal', i]); return { value: '', fields: null } },
      provide: async (i: unknown) => { calls.push(['secrets.provide', i]); return { ok: true } },
      decline: async (i: unknown) => { calls.push(['secrets.decline', i]); return { ok: true } },
    },
    auth: { reauth: async (i: unknown) => { calls.push(['auth.reauth', i]); return { ok: true } } },
    members: { list: async () => data.orgMembers ?? [], invite: async (i: unknown) => { calls.push(['members.invite', i]); return { invitationId: 'i', inviteUrl: 'https://aris.test/sign-up#invite=abc' } } },
    threads: {
      prewarm: async (i: { botId: string }) => { calls.push(['threads.prewarm', i]); return { ok: true as const } },
      search: async (i: { q: string }) => {
        calls.push(['threads.search', i])
        if (data.threadSearchError) throw new Error('lỗi')
        return (await data.threadSearch?.(i)) ?? { hits: [], more: false, cursor: null }
      },
      apiList: async (i: { botId: string }) => { calls.push(['threads.apiList', i]); return data.apiThreads?.[i.botId] ?? [] },
      history: async (i: { botId: string; userId?: string; apiThreadId?: string; sealedThreadId?: string; beforeSeq?: number; aroundSeq?: number }) => {
        calls.push(['threads.history', i])
        // GĐ 3 đợt 4: cuộc mật đọc history[`sealed:<id>`]; không có mục là cuộc đã xoá.
        if (i.sealedThreadId) {
          const messages = data.history[`sealed:${i.sealedThreadId}`]
          if (!messages) throw Object.assign(new Error('Không tìm thấy'), { code: 'NOT_FOUND' })
          return { threadId: i.sealedThreadId, eventSeq: 0, active: null, readOnly: false, messages, person: { id: 'u1', name: 'Minh Anh' } }
        }
        if (i.apiThreadId) return { threadId: i.apiThreadId, eventSeq: 0, active: null, readOnly: false, messages: data.history[`api:${i.apiThreadId}`] ?? [], person: { id: 'u1', name: 'Minh Anh' } }
        if (i.userId && data.viewForbidden) throw Object.assign(new Error('Chỉ chủ bot hoặc quản trị space xem được thread của người khác'), { code: 'FORBIDDEN' })
        const name = data.people?.people.find((p) => p.userId === i.userId)?.name ?? 'Người đã rời'
        return {
          threadId: `th-${i.botId}${i.userId ? `-${i.userId}` : ''}`, eventSeq: 0, active: null, readOnly: !!i.userId,
          messages: (i.userId ? data.history[`${i.botId}:${i.userId}`] : data.history[i.botId]) ?? [],
          person: i.userId ? { id: i.userId, name } : { id: 'u1', name: 'Minh Anh' },
        }
      },
      runCosts: async (i: { threadId: string; runIds: string[] }) => { calls.push(['threads.runCosts', i]); return { costs: (data.runCosts ?? []).filter((c) => i.runIds.includes(c.runId)), money: data.usageMonth.money } },
      people: async (i: { botId: string }) => { calls.push(['threads.people', i]); return data.people ?? { canView: false, people: [] } },
      sealed: {
        open: async (i: { botId: string }) => { calls.push(['threads.sealed.open', i]); data.history[`sealed:s-${i.botId}`] ??= []; return { threadId: `s-${i.botId}`, expiresAt: new Date(Date.now() + 60 * 86_400_000) } },
        remove: async (i: { botId: string; threadId: string }) => { calls.push(['threads.sealed.remove', i]); delete data.history[`sealed:${i.threadId}`]; return { ok: true as const } },
      },
      send: async (i: any) => { calls.push(['threads.send', i]); return { messageId: 'm', runId: 'r', mode: 'followup' } },
      stop: async (i: any) => { calls.push(['threads.stop', i]); return { stopped: true } },
      markRead: async (i: any) => { calls.push(['threads.markRead', i]); return { ok: true } },
      react: async (i: any) => { calls.push(['threads.react', i]); return { reactions: i.on ? [{ emoji: i.emoji, userIds: ['u1'] }] : [] } },
      subscribe: async (i: { botId: string }, opts?: { signal?: AbortSignal }) => (async function* () {
        const queue = q(i.botId)
        while (!opts?.signal?.aborted) {
          const it = queue.items.shift()
          if (it) { yield it; continue }
          await new Promise<void>((r) => { queue.wake = r; opts?.signal?.addEventListener('abort', () => r()) })
        }
      })(),
    },
    groups: {
      list: async (i: { spaceId: string }) => { calls.push(['groups.list', i]); return Object.values(data.groups).filter((g) => g.spaceId === i.spaceId) },
      get: async (i: { id: string }) => { calls.push(['groups.get', i]); return group(i.id) },
      create: async (i: { spaceId: string; name: string; botIds: string[] }) => {
        calls.push(['groups.create', i])
        const id = `g${Object.keys(data.groups).length + 1}`
        const g: GroupSummary = { id, threadId: `th-${id}`, spaceId: i.spaceId, name: i.name, mainBotId: i.botIds[0] ?? null, members: i.botIds.map(memberOf), unread: 0, last: null, running: [], canManage: true, people: [], helperReady: true }
        data.groups[id] = g
        return g
      },
      update: async (i: { id: string; name?: string; mainBotId?: string; addBotIds?: string[]; removeBotIds?: string[]; autoReply?: { botId: string; on: boolean } }) => {
        calls.push(['groups.update', i])
        // Bản mới mỗi lần như máy chủ thật: cùng tham chiếu thì TanStack Query không vẽ lại.
        const g = { ...group(i.id) }
        data.groups[i.id] = g
        if (i.name !== undefined) g.name = i.name
        if (i.mainBotId !== undefined) g.mainBotId = i.mainBotId
        if (i.addBotIds) g.members = [...g.members, ...i.addBotIds.filter((b) => !g.members.some((m) => m.botId === b)).map(memberOf)]
        if (i.removeBotIds) g.members = g.members.filter((m) => !i.removeBotIds!.includes(m.botId))
        if (i.autoReply) g.members = g.members.map((m) => (m.botId === i.autoReply!.botId ? { ...m, autoReply: i.autoReply!.on } : m))
        return g
      },
      history: async (i: { id: string; beforeSeq?: number; limit?: number }) => {
        calls.push(['groups.history', i])
        const h: (typeof data.groupHistory)[string] = data.groupHistory[i.id] ?? { messages: [], runBots: {}, active: [], people: {} }
        const messages = i.beforeSeq ? h.messages.filter((m) => m.seq < i.beforeSeq!).slice(-(i.limit ?? 50)) : h.messages
        return { threadId: `th-${i.id}`, eventSeq: 0, messages, runBots: h.runBots, people: h.people, active: i.beforeSeq ? [] : h.active, routes: h.routes ?? [], skippedRuns: h.skippedRuns ?? [] }
      },
      send: async (i: { id: string }) => { calls.push(['groups.send', i]); return { messageId: 'm', wakes: [], route: { messageId: 'm', status: 'decided', reason: 'needs_model', botIds: [], runIds: [] } } },
      stop: async (i: unknown) => { calls.push(['groups.stop', i]); return { stopped: true } },
      markRead: async (i: unknown) => { calls.push(['groups.markRead', i]); return { ok: true } },
      react: async (i: any) => { calls.push(['groups.react', i]); return { reactions: i.on ? [{ emoji: i.emoji, userIds: ['u1'] }] : [] } },
      archive: async (i: { id: string }) => { calls.push(['groups.archive', i]); delete data.groups[i.id]; return { ok: true } },
      listArchived: async (i: { spaceId: string }) => { calls.push(['groups.listArchived', i]); return data.archivedGroups },
      restore: async (i: { id: string }) => {
        calls.push(['groups.restore', i])
        const g = data.archivedGroups.find((x) => x.id === i.id)!
        if (g.members.length < 2) throw Object.assign(new Error('Nhóm cần ít nhất 2 bot chưa bị xoá.'), { code: 'BAD_REQUEST' })
        data.archivedGroups = data.archivedGroups.filter((x) => x !== g)
        const back: GroupSummary = { id: g.id, threadId: `th-${g.id}`, spaceId: 's1', name: g.name, mainBotId: g.members[0]?.botId ?? null, members: g.members.map((m) => memberOf(m.botId)), unread: 0, last: null, running: [], canManage: g.canManage, people: [], helperReady: true }
        data.groups[g.id] = back
        return back
      },
      subscribe: async (i: { id: string; afterSeq: number }, opts?: { signal?: AbortSignal }) => { calls.push(['groups.subscribe', i]); return drain(gq(i.id), opts?.signal) },
    },
    /** NC19: stub workflows (danh sách rỗng, lần chạy ghi vào calls); màn hình workflow dùng ở các task web. */
    workflows: {
      list: async (i: unknown) => { calls.push(['workflows.list', i]); return [] },
      channelTargets: async (i: unknown) => { calls.push(['workflows.channelTargets', i]); return { rooms: [], threads: [] } },
      writesOf: async (i: unknown) => { calls.push(['workflows.writesOf', i]); return [] },
      runs: {
        start: async (i: unknown) => { calls.push(['workflows.runs.start', i]); return { runId: 'run-fake' } },
        test: async (i: unknown) => { calls.push(['workflows.runs.test', i]); return { runId: 'run-fake' } },
        testStep: async (i: unknown) => { calls.push(['workflows.runs.testStep', i]); return { runId: 'run-fake' } },
        list: async (i: unknown) => { calls.push(['workflows.runs.list', i]); return { items: [], nextBefore: null, nextBeforeId: null } },
        get: async (i: { runId: string }) => { calls.push(['workflows.runs.get', i]); throw rpcError('Không tìm thấy lần chạy', 'NOT_FOUND') },
        retry: async (i: unknown) => { calls.push(['workflows.runs.retry', i]); return { ok: true as const } },
        cancel: async (i: unknown) => { calls.push(['workflows.runs.cancel', i]); return { ok: true as const } },
        skipWait: async (i: unknown) => { calls.push(['workflows.runs.skipWait', i]); return { ok: true as const } },
      },
      approvals: {
        decide: async (i: { approvalId: string; choice: string }) => {
          calls.push(['workflows.approvals.decide', i])
          if (data.todayOverview) data.todayOverview = { ...data.todayOverview, workflowApprovals: data.todayOverview.workflowApprovals.map((a) => (a.id === i.approvalId ? { ...a, decision: i.choice, decidedAt: new Date().toISOString() } : a)) }
          return { ok: true as const }
        },
      },
    },
    channels: {
      summary: async () => { calls.push(['channels.summary', {}]); return { show: false, unread: 0, needs: 0, alerts: [], ...data.inboxSummary } },
      inboxSearch: async (input: { q: string } | { ids: string[] }) => {
        calls.push(['channels.inboxSearch', input])
        if (data.inboxSearchError) throw new Error('lỗi')
        return data.inboxSearch?.(input) ?? { items: [] }
      },
      // Đủ để mở /app/inbox/<id> từ bảng ⌘K không lỗi: hộp thư trống, hội thoại tải mãi (không bị đưa về /app/inbox).
      inbox: async () => ({ items: [], counts: { all: 0, needs: 0, mine: 0, strangers: 0, groups: 0 }, next: null }),
      list: async () => ({ mine: [], staffed: [] }),
      thread: () => new Promise(() => {}),
      customerFiles: async () => [],
      markRead: async () => ({ ok: true }),
    },
  } as unknown as Rpc
  return {
    rpc, calls, data,
    push(botId: string, item: Item) { const queue = q(botId); queue.items.push(item); queue.wake?.() },
    pushGroup(id: string, item: Item) { const queue = gq(id); queue.items.push(item); queue.wake?.() },
  }
}
