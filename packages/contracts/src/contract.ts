import { eventIterator, oc } from '@orpc/contract'
import { ISSUE_WORK_LIMITS, IssueWorkViewZ } from './issues.ts'
import { z } from 'zod'
import { BOT_FILE_TRANSPORT_MAX } from './bot-file.ts'
import { SIDE_QUESTION_MAX, type SideChat } from './side-chat.ts'
import { DRAFT_LIMITS, SHARE_EXPIRY, type DraftsCard, type MessageHit, type ThreadShare } from './chat-tools.ts'
import { TEAM_FILE_TRANSPORT_MAX } from './team-file.ts'
import { ApiKeyLevelZ } from './public-api.ts'
import { SpaceListItem, SpaceMember } from './spaces.ts'
import { adminContract } from './admin-contract.ts'
import { WidgetConfigZ } from './widget.ts'
import { AppLinkKeyZ, AppPageZ, AppRunInputZ, AppRunOutputZ, AppVersionZ, AppWorkflowsZ } from './apps.ts'
import { ColumnZ, FilterZ, HistoryItemZ, MemberZ as TableMemberZ, RowPageZ, RowZ, TableDetailZ, TableQueryZ, TableSummaryZ, ViewConfigZ, ViewKindZ, IssueTemplateMapZ } from './tables.ts'
import { ChatLinkRow, ChannelDetailZ, ConnectAppZ, ConnectEmailZ, MailOriginalZ, ReconnectEmailZ, ChannelPatchZ, ChannelRowZ, InboxFilterZ, InboxReasonZ, InboxSummaryZ, InboxSearchItemZ, InboxThreadDetailZ, InboxThreadZ, MemberGroupZ, OAuthConnectResultZ, RoomOwnerInviteZ, OAuthConnectZ, OAuthPageZ, RoomPatchZ, RoomZ, ZaloLoginZ } from './channels.ts'
import { PluginDetail, PluginDiff, PluginPreview, PluginRow, ApiSourceRow, SourceDetail, SourceInputZ, SourcePreview, SourceSaveZ, BotConnectionItem, BotConnsView, BotSkillsView, ConnChoiceGroup, ConnectorKind, OrgSkillView, Perm, PolicyView, PromotionView, SkillChoice, ComposioAppView, ConnectionView, ConnectorView, McpProbe, OrgConnect, OrgSearch, SearchChain, ActivityItem, ActivityStatus, AgentId, AuthKind, PlanId, Bot, BotListItem, BotNotify, BotRevision, BotPatch, BotVersionItem, DraftPatchZ, DraftViewZ, PermissionRowZ, SharedSkillZ, SkillBodyZ, SkippedZ, TestCaseViewZ, TestRunViewZ, VersionRefZ, Me, Member, Mascot, Message, ModelCredential, REACTIONS, Reaction, Role, Section, SentFile, GroupRoute, SkillDraft, SkillSource, Space, StreamItem, Survey, TeachStep, VoiceChoice, VoiceCredential, VoiceInfoZ, VoiceKindZ, VoicePref, KbChunkV, KbCollectionV, KbHitV, KbSourceV, LibStateV, PageListItemV, PageViewV, RevisionItemV, RevisionV, ProposalItemV, ProposalV, IssueV, ReviewItemV, ReviewV, KbSyncV, KbSyncRunV, KbSyncScheduleV, KbDriveStatusV, KbSyncDraft, KbSyncConfigDraft, KbGapDetailV, KbFactItemZ, KbFactPatchZ, KbFactV, KbGapTopicV } from './models.ts'
import { KbLoc } from './kb.ts'
import { BotTestCaseInputZ, ApprovalMode } from './bot-spec.ts'
import { MessageRating, RATING_COMMENT_MAX, RatingFilter, RatingRow, RatingSummary, RatingValue, RatingDays } from './ratings.ts'
import { ImproveHistoryItem, ImproveSelection, ImproveView } from './improve.ts'
import { NOTIFICATION_CHANNELS } from './notification-types.ts'
import { AlertZ, CallersZ, ChildRunZ, ConsentGivenZ, GraphZ, ViaZ, RunDetailZ, RunStatusZ, RunSummaryZ, VersionZ, WorkflowDetailZ, WorkflowSummaryZ } from './workflows.ts'
import { NEED_CAP, WORKFLOW_FILE_TRANSPORT_MAX, WorkflowFileZ, WorkflowNeedZ } from './workflow-file.ts'
import { WorkflowApprovalZ } from './workflows.ts'
import { DismissReason, TodayOverview, WaitingItem, WatchBot, WatchRow, WatchSchedule } from './today.ts'

/** NC15b: đơn vị tiền của công ty (số lưu luôn là USD). */
export const MoneyZ = z.object({ currency: z.enum(['USD', 'VND']), vndPerUsd: z.number().nullable() })

/** Tài liệu memory: ghi chú của một bot, hoặc memory chung của một space. */
const MemoryDoc = z.object({ scope: z.enum(['bot', 'shared']), botId: z.string().optional(), spaceId: z.string().optional() })
/** review: lượt bot tự nhớ (GĐ 5F), tên luôn là "Tự nhớ". */
const Who = z.object({ kind: z.enum(['bot', 'user', 'review']), id: z.string(), name: z.string(), mascot: z.string().nullable(), me: z.boolean() })
/** Công tắc "Tự nhớ điều bạn nói" của một bot: on của bot, orgOn của công ty, canChange khi người xem là chủ bot. */
const ReviewSetting = z.object({ on: z.boolean(), orgOn: z.boolean(), canChange: z.boolean() })
/** Một sổ ở cột trang Memory (GĐ 7 P1): chỉ tên và số ghi chú, không có nội dung. shared: id là spaceId; bot: id là botId, kèm linh vật. */
const MemoryOverviewRow = z.object({ scope: z.enum(['shared', 'bot']), id: z.string(), name: z.string(), mascot: z.string().optional(), count: z.number().int(), pending: z.number().int().optional() })
const MemoryExp = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
/** Dòng "Đã quên" (NC7): bot không tự học lại chủ đề này. */
const ForgottenRow = z.object({ id: z.string(), topic: z.string(), by: Who.nullable(), at: z.coerce.date().nullable(), canEdit: z.boolean() })
const ChangeSide = z.object({ text: z.string(), exp: z.string().optional() }).nullable()
/** Một lô nhật ký (NC7): một lần ghi; by null là hệ thống (dọn đêm, hết hạn). */
const MemoryBatch = z.object({
  batchId: z.string(), at: z.coerce.date(), source: z.enum(['user', 'bot', 'review', 'forget', 'sweep', 'expire', 'undo']), by: Who.nullable(), undone: z.boolean(),
  ops: z.array(z.object({ kind: z.enum(['add', 'edit', 'remove', 'forget_add', 'forget_remove']), itemId: z.string(), before: ChangeSide, after: ChangeSide, reason: z.string().optional(), issue: z.enum(['duplicate', 'conflict']).optional() })),
})
const SuggestionCard = z.object({ id: z.string(), text: z.string(), by: Who.nullable(), at: z.coerce.date().nullable() })
/** Đề xuất "Cần xem" (NC7): giữ `keep`, bỏ `drop`; mục người dặn nên dọn đêm không tự xoá. */
const MemorySuggestion = z.object({ id: z.string(), keep: SuggestionCard, drop: z.array(SuggestionCard), reason: z.string(), issue: z.enum(['duplicate', 'conflict']) })
const MemoryView = z.object({
  revision: z.number().int(), spaceId: z.string(), spaceName: z.string(),
  /** bot: quyền control; shared: owner/admin space (sửa mọi mục, khôi phục). */
  canEdit: z.boolean(), canAdd: z.boolean(),
  items: z.array(z.object({ id: z.string(), text: z.string(), by: Who.nullable(), at: z.coerce.date().nullable(), canEdit: z.boolean(), exp: z.string().optional() })),
  last: z.object({ by: Who.nullable(), at: z.coerce.date() }).nullable(),
  forgotten: z.array(ForgottenRow).optional(),
})

/** CLI trên máy của người xem. Không có email hay token: đăng nhập nằm trong CLI trên máy đó. active: công ty còn cho dùng nhà cung cấp riêng. */
const MachineAgent = z.object({
  agent: AgentId, computerId: z.string(), machineName: z.string(), online: z.boolean(), active: z.boolean(), found: z.boolean(),
  version: z.string().nullable(), versionTested: z.boolean(), /** Đã đo với CLI thật; chưa đo thì bot chưa chạy được. */ measured: z.boolean(), accountType: z.string().nullable(), planType: z.string().nullable(),
  rateLimits: z.object({ shortPercent: z.number(), shortResetAt: z.number(), weekPercent: z.number(), weekResetAt: z.number() }).nullable(),
  policyBlocks: z.boolean(), checkedAt: z.date().nullable(),
  models: z.array(z.object({ id: z.string(), tokensThisMonth: z.number().int(), bots: z.array(z.object({ id: z.string(), name: z.string(), mascot: z.string() })) })),
})
const ApprovalRule = z.object({
  id: z.string(), effect: z.enum(['allow', 'block']), tool: z.string(), pattern: z.string().nullable(), scope: z.enum(['bot', 'space']),
  createdBy: z.string(), createdByName: z.string(), createdAt: z.coerce.date(), canRemove: z.boolean(),
  /** Luật use_tool: mẫu `<connectorId>:<thao tác>` đọc thành "Gmail · Gửi thư". */
  patternLabel: z.string().optional(),
})
/** Luật của một bot (kèm luật space) hoặc của cả space: đúng một trong hai. */
const RuleTarget = z.object({ botId: z.string().optional(), spaceId: z.string().optional() })
  .refine((v) => !!v.botId !== !!v.spaceId, { message: 'Cần botId hoặc spaceId' })

const PluginSha = z.string().regex(/^[0-9a-f]{40}$/)
const SecretKind = z.enum(['text', 'bearer', 'header', 'basic', 'login', 'env'])
const SecretField = z.object({ label: z.string().trim().min(1).max(64), value: z.string().max(16 * 1024), type: z.enum(['text', 'totp']).optional() })
const SecretValues = z.object({ value: z.string().max(16 * 1024).optional(), username: z.string().max(1024).optional(), password: z.string().max(16 * 1024).optional(), fields: z.array(SecretField).max(8).optional() })
const SecretMeta = z.object({
  id: z.string(), name: z.string(), kind: SecretKind, origins: z.array(z.string()), headerName: z.string().nullable(), envName: z.string().nullable(),
  bot: z.object({ id: z.string(), name: z.string(), mascot: z.string().nullable() }).nullable(),
  createdBy: z.string(), createdByName: z.string(), createdAt: z.coerce.date(), lastUsedAt: z.coerce.date().nullable(), canDelete: z.boolean(), canReveal: z.boolean(), twoFactor: z.boolean(),
})
const SecretCreate = z.object({
  spaceId: z.string(), name: z.string().regex(/^[a-z0-9][a-z0-9._/-]{1,63}$/, 'Tên chỉ gồm chữ thường không dấu, số và . _ / -'), kind: SecretKind.default('text'),
  origins: z.array(z.string().max(300)).max(20).default([]), botId: z.string().nullable().optional(),
  headerName: z.string().max(64).optional(), envName: z.string().max(64).optional(),
}).extend(SecretValues.shape)

const RoutineTrigger = z.union([
  z.object({ kind: z.literal('schedule'), every: z.enum(['hour', 'day', 'weekday', 'week', 'month', 'minutes', 'cron']), at: z.string().optional(), weekday: z.number().optional(), day: z.number().optional(), minutes: z.number().optional(), cron: z.string().optional() }),
  z.object({ kind: z.literal('watch'), source: z.enum(['file', 'command', 'url']), target: z.string(), selector: z.string().optional(), intervalMin: z.number() }),
  z.object({ kind: z.literal('webhook') }),
  z.object({ kind: z.literal('github'), events: z.array(z.string()), branches: z.array(z.string()).optional() }),
  z.object({ kind: z.literal('table_row'), tableId: z.string(), filters: z.array(FilterZ).optional(), on: z.enum(['created', 'updated', 'both']).optional(), watch: z.array(z.string()).optional() }),
  z.object({ kind: z.literal('once'), at: z.string(), remind: z.literal(true).optional() }),
])
const RoutineRunStatus = z.enum(['queued', 'running', 'done', 'tool_error', 'skipped', 'failed', 'missed'])
const RoutineRunTrigger = z.enum(['schedule', 'watch', 'webhook', 'github', 'table_row', 'manual', 'reminder'])
const RoutineItem = z.object({
  id: z.string(), botId: z.string(), botName: z.string(), botMascot: z.string(), spaceId: z.string(), name: z.string(), enabled: z.boolean(),
  trigger: RoutineTrigger, describe: z.string(), notify: z.enum(['always', 'when_new']), timezone: z.string(), nextRunAt: z.coerce.date().nullable(), failCount: z.number().int(),
  last: z.object({ status: RoutineRunStatus, trigger: RoutineRunTrigger, at: z.coerce.date(), note: z.string().nullable() }).nullable(),
  /** Quyền control trên bot của routine. */
  canEdit: z.boolean(),
  /** Tên bot đã đặt lịch này (createdBy dạng bot:<id>); null khi do người đặt. */
  createdByName: z.string().nullable(),
})
const RoutineDetail = RoutineItem.extend({ instruction: z.string(), model: z.string().nullable(), hasKey: z.boolean() })
/** Trigger để z.unknown: lỗi lịch do validateTrigger báo bằng lời tiếng Việt. Key chỉ có ở lần vừa cấp. */
const RoutineSaved = z.object({ routine: RoutineDetail, key: z.string().nullable() })
const RoutineFields = { name: z.string().max(4000), instruction: z.string().max(64 * 1024), trigger: z.unknown(), notify: z.enum(['always', 'when_new']), model: z.string().max(300).nullable(), timezone: z.string().max(100) }

/** Nhóm chat nhiều bot. `usable`: bot nhận việc được ngay (chưa lưu trữ, không chạy bằng CLI, còn model dùng được). */
const GroupSummary = z.object({
  id: z.string(), threadId: z.string(), spaceId: z.string(), name: z.string(), mainBotId: z.string().nullable(),
  members: z.array(z.object({ botId: z.string(), name: z.string(), mascot: z.string(), usable: z.boolean(), autoReply: z.boolean() })),
  /** Người trong space, để gợi ý @. Chỉ id và tên. */
  people: z.array(z.object({ userId: z.string(), name: z.string() })),
  /** Công ty có Model phụ dùng được ở space này: không có thì bot chính trả lời mọi tin không gọi ai. */
  helperReady: z.boolean(),
  /** Tin bot và tin hệ thống chưa đọc của người gọi, như bot. */
  unread: z.number().int(),
  /** `authorId`, `authorName`: người gửi tin cuối (tin của người); null với tin bot và tin hệ thống. */
  last: z.object({ text: z.string(), role: z.enum(['user', 'bot', 'system']), at: z.coerce.date(), botId: z.string().nullable(), authorId: z.string().nullable(), authorName: z.string().nullable() }).nullable(),
  /** Bot có lượt queued hoặc running trong nhóm. */
  running: z.array(z.string()),
  /** Người tạo nhóm hoặc quản trị space: được lưu trữ nhóm. */
  canManage: z.boolean(),
})
/** Nhóm đã lưu trữ. `members`: thành viên chưa rời; bot đã xoá hẳn đã rời nên không có ở đây. `canManage`: người tạo nhóm hoặc quản trị space, được khôi phục. */
const ArchivedGroup = z.object({
  id: z.string(), name: z.string(), archivedAt: z.coerce.date(),
  members: z.array(z.object({ botId: z.string(), name: z.string(), mascot: z.string(), archived: z.boolean() })),
  canManage: z.boolean(),
})
/** Bot đã lưu trữ trong space. `pausedRoutines`: lịch còn đó, đang tạm dừng. `groups`: tên nhóm bot vẫn là thành viên. `canEdit`: chủ bot hoặc quản trị space. */
const ArchivedBot = z.object({ id: z.string(), name: z.string(), mascot: Mascot, archivedAt: z.coerce.date(), pausedRoutines: z.number().int(), groups: z.array(z.string()), canEdit: z.boolean() })

const ModelRef = z.object({ credentialId: z.string(), modelId: z.string() })
const ImportPick = z.object({ instructions: z.boolean(), models: z.boolean(), skills: z.boolean(), routines: z.boolean(), memory: z.boolean() })
/** Xem trước tệp bot trước khi nhập vào space. */
const ImportPreview = z.object({
  bot: z.object({ name: z.string(), mascot: Mascot, description: z.string() }),
  /** Tên bot sẽ có trong space, đã thêm số nếu trùng. */
  name: z.string(), exportedAt: z.coerce.date(),
  instructions: z.object({ chars: z.number().int() }),
  /** key = `${provider}/${model}`; match null là space chưa có model này. */
  models: z.array(z.object({ key: z.string(), provider: z.string(), model: z.string(), match: ModelRef.nullable() })),
  available: z.array(ModelRef.extend({ label: z.string() })),
  /** existingId: skill cùng tên của người nhập trong space; newName: tên khi tạo bản mới. */
  skills: z.array(z.object({ name: z.string(), description: z.string(), existingId: z.string().nullable(), newName: z.string() })),
  /** error: lịch sẽ bị bỏ khi nhập; warning: lịch nhập được nhưng cần kiểm trước khi bật (theo dõi chạy lệnh, đọc tệp). */
  routines: z.array(z.object({ name: z.string(), describe: z.string(), error: z.string().nullable(), warning: z.string().nullable() })),
  /** count: số ghi chú sẽ nhập; skipped: mục bỏ vì trống, nhiều dòng, có <!-- hoặc vượt 16 KiB. */
  memory: z.object({ count: z.number().int(), skipped: z.number().int() }),
})

/** Nhập đội từ tệp .md (NC10). */
const TeamImportPick = z.object({ instructions: z.boolean(), models: z.boolean(), playbooks: z.boolean(), routines: z.boolean() })
const TeamPreview = z.object({
  name: z.string(), description: z.string(),
  /** declaredName: tên trong tệp; name: tên sẽ có trong space (thêm số nếu trùng). instructions: toàn văn, để người nhập đọc trước khi tạo. */
  bots: z.array(z.object({
    declaredName: z.string(), name: z.string(), mascot: Mascot, description: z.string(), instructions: z.string(),
    models: z.array(z.object({ key: z.string(), provider: z.string(), model: z.string(), match: ModelRef.nullable() })),
    playbooks: z.array(z.string()),
  })),
  available: z.array(ModelRef.extend({ label: z.string() })),
  groups: z.array(z.object({ name: z.string(), members: z.array(z.string()) })),
  /** existingId: skill cùng tên của người nhập; newName: tên khi tạo bản mới; usedBy rỗng thì playbook không được tạo. */
  playbooks: z.array(z.object({ name: z.string(), description: z.string(), content: z.string(), existingId: z.string().nullable(), newName: z.string(), usedBy: z.array(z.string()) })),
  routines: z.array(z.object({ bot: z.string(), name: z.string(), describe: z.string(), error: z.string().nullable(), warning: z.string().nullable() })),
  /** Kênh và kết nối chỉ khai; have: người nhập đã có (kênh cùng loại đang nối ở space; kết nối khớp loại và tên). */
  channels: z.array(z.object({ kind: z.string(), name: z.string(), defaultBot: z.string().nullable(), note: z.string().nullable(), have: z.boolean() })),
  connections: z.array(z.object({ kind: z.string(), app: z.string().nullable(), label: z.string().nullable(), why: z.string().nullable(), bots: z.array(z.string()), have: z.boolean() })),
})
const TeamExportBot = z.object({ id: z.string(), name: z.string(), mascot: Mascot, reason: z.string().nullable(), playbooks: z.number().int(), routines: z.number().int() })

const NotificationItem = z.object({
  id: z.string(), type: z.string(), severity: z.enum(['info', 'warning', 'critical']), title: z.string(), body: z.string(), link: z.string().nullable(),
  actions: z.array(z.object({ id: z.string(), label: z.string(), link: z.string().optional() })), createdAt: z.string(), read: z.boolean(), resolved: z.boolean(),
})
const NotifyCell = z.object({ type: z.string(), channel: z.string(), enabled: z.boolean(), locked: z.boolean() })
const NotifyPrefInput = z.object({ type: z.string(), channel: z.enum(NOTIFICATION_CHANNELS), enabled: z.boolean() })
const ApiKeyItem = z.object({
  id: z.string(), name: z.string(), prefix: z.string(), spaceId: z.string(), spaceName: z.string(), level: ApiKeyLevelZ,
  createdAt: z.coerce.date(), lastUsedAt: z.coerce.date().nullable(), expiresAt: z.coerce.date().nullable(), revokedAt: z.coerce.date().nullable(),
  status: z.enum(['active', 'expired', 'revoked', 'orphaned']), userId: z.string(), userName: z.string(),
})
export type ApiKeyItemT = z.infer<typeof ApiKeyItem>

/** Con trỏ danh sách đánh giá `<thời điểm>|<id>`; db ép ::timestamptz nên chặn dạng lạ ngay ở đầu vào. */
const RatingCursor = z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)\|[^|]+$/).max(200).nullish()
const RatingList = z.object({ rows: z.array(RatingRow), next: z.string().nullable() })

const ApprovalDelegateView = z.object({ toUserId: z.string(), toName: z.string(), awayFrom: z.string().nullable(), awayUntil: z.string().nullable(), onReminder: z.boolean(), includeCritical: z.boolean() })

export const contract = {
  me: { get: oc.output(Me), update: oc.input(z.object({ name: z.string().min(1).max(80).optional(), timezone: z.string().max(80).optional() })).output(Me) },
  onboarding: {
    get: oc.output(z.object({ surveyDone: z.boolean(), hasModel: z.boolean(), done: z.boolean(), arisBotId: z.string() })),
    survey: oc.input(Survey).output(z.object({ ok: z.literal(true) })),
    finish: oc.input(z.union([
      z.object({ credentialId: z.string(), model: z.string().min(1) }),
      z.object({ agent: AgentId, computerId: z.string(), model: z.string().min(1).max(120) }),
    ])).output(z.object({ botId: z.string() })),
  },
  spaces: {
    list: oc.output(z.array(SpaceListItem)),
    create: oc.input(z.object({ name: z.string().trim().min(1).max(60), userIds: z.array(z.string()).max(50).default([]) })).output(Space),
    rename: oc.input(z.object({ spaceId: z.string(), name: z.string().trim().min(1).max(60) })).output(Space),
    members: oc.input(z.object({ spaceId: z.string() })).output(z.array(SpaceMember)),
    addMembers: oc.input(z.object({ spaceId: z.string(), userIds: z.array(z.string()).min(1).max(50), role: z.enum(['member', 'admin']) })).output(z.object({ ok: z.literal(true) })),
    setRole: oc.input(z.object({ spaceId: z.string(), userId: z.string(), role: z.enum(['member', 'admin']) })).output(z.object({ ok: z.literal(true) })),
    removeMember: oc.input(z.object({ spaceId: z.string(), userId: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  sections: {
    list: oc.input(z.object({ spaceId: z.string() })).output(z.array(Section)),
    create: oc.input(z.object({ spaceId: z.string(), name: z.string().max(200) })).output(Section),
    rename: oc.input(z.object({ id: z.string(), name: z.string().max(200) })).output(Section),
    remove: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  bots: {
    /** NC6: bộ tài liệu gán cho bot và chế độ chỉ trả lời theo tài liệu. docsOnlyOff: vừa tắt chế độ vì bot hết bộ. */
    kb: {
      get: oc.input(z.object({ botId: z.string() })).output(z.object({ collectionIds: z.array(z.string()), docsOnly: z.boolean(), required: z.array(z.string()) })),
      set: oc.input(z.object({ botId: z.string(), collectionIds: z.array(z.string()).max(50).optional(), docsOnly: z.boolean().optional() })).output(z.object({ collectionIds: z.array(z.string()), docsOnly: z.boolean(), docsOnlyOff: z.boolean() })),
    },
    list: oc.input(z.object({ spaceId: z.string().optional() })).output(z.array(BotListItem)),
    pin: oc.input(z.object({ id: z.string(), pinned: z.boolean() })).output(z.object({ ok: z.literal(true) })),
    setNotify: oc.input(z.object({ id: z.string(), notify: BotNotify })).output(z.object({ ok: z.literal(true) })),
    /** Xếp bot vào section của cùng space; null là bỏ khỏi section. */
    setSection: oc.input(z.object({ id: z.string(), sectionId: z.string().nullable() })).output(z.object({ ok: z.literal(true) })),
    create: oc.input(z.object({ spaceId: z.string(), name: z.string().min(1).max(60), mascot: Bot.shape.mascot.optional() })).output(Bot),
    update: oc.input(z.object({ id: z.string(), patch: BotPatch })).output(Bot),
    /** NC15b: trần tháng của bot (chủ bot hoặc quản trị), amount theo đơn vị công ty; null là bỏ trần. */
    setBudget: oc.input(z.object({ id: z.string(), amount: z.number().positive().nullable() })).output(z.object({ ok: z.literal(true) })),
    /**
     * Chuỗi model của bot, từ model đầu; usable=false là nhà cung cấp đã xoá hoặc đang bị tắt.
     * restUntil: giờ model được thử lại khi đang nghỉ; restKind: nghỉ vì hết lượt hay vì khoá không còn hiệu lực; inUse: model của lượt chạy gần nhất; offLabel: tên nhà cung cấp riêng mà công ty đã tắt.
     */
    models: oc.input(z.object({ id: z.string() })).output(z.object({ canEdit: z.boolean(), chain: z.array(z.object({
      credentialId: z.string().nullable(), modelId: z.string(), usable: z.boolean(), label: z.string().nullable(), scope: z.enum(['org', 'personal']).nullable(),
      restUntil: z.coerce.date().nullable(), restKind: z.enum(['limit', 'auth']).nullable(), inUse: z.boolean(), offLabel: z.string().nullable(), planOwnerName: z.string().nullable(),
      /** Model trượt bài thử công cụ (còn hạn 7 ngày): chạy sau các model dùng được công cụ. */
      chatOnly: z.boolean(),
    })) })),
    /** Đặt cả chuỗi (1 đến 5 model, không trùng); dòng đầu là model chính. */
    /** Cho bot chạy bằng CLI trên máy của chủ bot; chỉ bot của chính người gọi, trong space cá nhân. */
    setAgentModel: oc.input(z.object({ id: z.string(), agent: AgentId, computerId: z.string(), model: z.string().min(1).max(120) })).output(z.object({ ok: z.literal(true) })),
    setModels: oc.input(z.object({ id: z.string(), chain: z.array(z.object({ credentialId: z.string().nullable(), modelId: z.string() })).min(1).max(5) })).output(z.object({ ok: z.literal(true) })),
    /** Lưu trữ bot: ẩn khỏi danh sách, lịch tạm dừng, ghi chú và lịch sử giữ nguyên. Chủ bot hoặc quản trị space. */
    archive: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Khôi phục bot đã lưu trữ; lịch vẫn tạm dừng. Tên trùng bot đang hoạt động thì thêm số, trả tên sau cùng. */
    restore: oc.input(z.object({ id: z.string() })).output(z.object({ name: z.string() })),
    /** Bot đã lưu trữ của space, mới lưu trữ trước. */
    listArchived: oc.input(z.object({ spaceId: z.string() })).output(z.array(ArchivedBot)),
    /** Xoá hẳn bot, không khôi phục được; memory: 'move' nối ghi chú vào memory chung, 'delete' xoá luôn. */
    remove: oc.input(z.object({ id: z.string(), memory: z.enum(['move', 'delete']) })).output(z.object({ ok: z.literal(true) })),
    /** Thông tin cho hộp nhân bản: tên gợi ý và số ghi chú, skill, lịch sẽ chép; skippedRoutines là lịch không chép được (lịch một lần đã qua giờ). */
    copyInfo: oc.input(z.object({ id: z.string() })).output(z.object({ copyName: z.string(), notes: z.number().int(), skills: z.number().int(), routines: z.number().int(), skippedRoutines: z.number().int() })),
    /** Nhân bản bot, chủ là người gọi. Lịch chép sang ở trạng thái tạm dừng; ghi chú chỉ chép khi withMemory. Chủ bot hoặc quản trị space. skippedRoutines: số lịch không chép được. */
    duplicate: oc.input(z.object({ id: z.string(), name: z.string().trim().min(1).max(60).optional(), withMemory: z.boolean().default(false) })).output(Bot.extend({ skippedRoutines: z.number().int() })),
    /** Export bot ra tệp .aris.json: cấu hình, chuỗi model (host + tên), skill, lịch giờ/một lần/theo dõi; ghi chú chỉ khi withMemory. Không bí mật, không id nội bộ. Chủ bot hoặc quản trị space. */
    /** otherSkills: số skill của người khác gắn với bot, không vào tệp (chỉ skill của người export). */
    export: oc.input(z.object({ id: z.string(), withMemory: z.boolean().default(false) })).output(z.object({ fileName: z.string(), content: z.string(), otherSkills: z.number().int().default(0) })),
    /** Bước 1 nhập bot: đọc tệp .aris.json, chưa ghi gì. Thành viên space đích. */
    importPreview: oc.input(z.object({ spaceId: z.string(), file: z.string().max(BOT_FILE_TRANSPORT_MAX) })).output(ImportPreview),
    /**
     * Bước 2: tạo bot mới, chủ là người nhập, luôn ở chế độ Hỏi. modelMap[key]: model chọn thay (null là không dùng), thiếu thì dùng model khớp.
     * skillMode[tên]: 'use' gắn skill có sẵn, 'new' tạo bản mới; mặc định 'use' khi có skill cùng tên. Lịch tạo ở trạng thái tạm dừng.
     */
    import: oc.input(z.object({
      spaceId: z.string(), file: z.string().max(BOT_FILE_TRANSPORT_MAX), pick: ImportPick,
      modelMap: z.record(z.string(), ModelRef.nullable()).default({}), skillMode: z.record(z.string(), z.enum(['use', 'new'])).default({}),
    })).output(z.object({ botId: z.string(), skippedRoutines: z.array(z.string()), skippedMemory: z.number().int() })),
    revisions: oc.input(z.object({ botId: z.string(), field: BotRevision.shape.field.optional(), limit: z.number().int().min(1).max(50).optional() })).output(z.array(BotRevision)),
    /** NC16: lịch sử phiên bản, so sánh, xem trước, quay về, tải về. Ai xem được bot thì xem được; sửa cần control. */
    versions: {
      list: oc.input(z.object({ botId: z.string(), before: z.number().int().optional(), limit: z.number().int().min(1).max(50).optional() })).output(z.object({ live: z.number().int(), items: z.array(BotVersionItem), hasMore: z.boolean() })),
      compare: oc.input(z.object({ botId: z.string(), a: VersionRefZ, b: VersionRefZ })).output(z.object({
        a: z.object({ label: z.string(), text: z.string() }), b: z.object({ label: z.string(), text: z.string() }), permissions: z.array(PermissionRowZ), sharedSkills: z.array(SharedSkillZ),
      })),
      preview: oc.input(z.object({ botId: z.string(), target: z.union([z.number().int(), z.literal('draft')]) })).output(z.object({
        live: z.number().int(), changes: z.array(z.string()), widens: z.array(z.string()), permissions: z.array(PermissionRowZ), skipped: z.array(SkippedZ),
        sharedSkills: z.array(SharedSkillZ.extend({ differs: z.boolean(), overridden: z.boolean() })),
      })),
      restore: oc.input(z.object({
        botId: z.string(), version: z.number().int(), expectLive: z.number().int(), restoreSkills: z.array(z.string()), acceptWiden: z.boolean(),
        note: z.string().max(200).optional(), fromMessageId: z.string().optional(),
      })).output(z.object({ version: z.number().int(), skipped: z.array(SkippedZ) })),
      export: oc.input(z.object({ botId: z.string(), version: z.number().int() })).output(z.object({ filename: z.string(), text: z.string() })),
      /** Bỏ thẻ đề xuất quay về (chỉ control). */
      dismissCard: oc.input(z.object({ botId: z.string(), messageId: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
    draft: {
      get: oc.input(z.object({ botId: z.string() })).output(DraftViewZ.nullable()),
      create: oc.input(z.object({ botId: z.string() })).output(DraftViewZ),
      update: oc.input(z.object({ botId: z.string(), patch: DraftPatchZ, skillOverrides: z.record(z.string(), SkillBodyZ.nullable()).optional() })).output(DraftViewZ),
      apply: oc.input(z.object({ botId: z.string(), expectLive: z.number().int(), restoreSkills: z.array(z.string()), acceptWiden: z.boolean(), note: z.string().max(200).optional() })).output(z.object({ version: z.number().int(), skipped: z.array(SkippedZ) })),
      discard: oc.input(z.object({ botId: z.string() })).output(z.object({ ok: z.literal(true) })),
      /** Xoá thread thử cũ, tạo thread mới. */
      resetChat: oc.input(z.object({ botId: z.string() })).output(z.object({ testThreadId: z.string() })),
    },
    tests: {
      list: oc.input(z.object({ botId: z.string() })).output(z.array(TestCaseViewZ)),
      /** NC20: `ratingId` thêm câu thử từ một đánh giá 👎 của bot (source 'feedback'). */
      create: oc.input(z.object({ botId: z.string(), input: BotTestCaseInputZ, ratingId: z.string().optional() })).output(TestCaseViewZ),
      update: oc.input(z.object({ id: z.string(), botId: z.string(), input: BotTestCaseInputZ })).output(TestCaseViewZ),
      remove: oc.input(z.object({ id: z.string(), botId: z.string() })).output(z.object({ ok: z.literal(true) })),
      reorder: oc.input(z.object({ botId: z.string(), ids: z.array(z.string()) })).output(z.object({ ok: z.literal(true) })),
      /** 0 câu thử thì runId null và không gọi runtime. */
      run: oc.input(z.object({ botId: z.string(), candidate: z.union([z.literal('draft'), z.object({ version: z.number().int() })]) })).output(z.object({ runId: z.string().nullable(), caseCount: z.number().int() })),
      status: oc.input(z.object({ botId: z.string(), runId: z.string() })).output(TestRunViewZ),
      stop: oc.input(z.object({ botId: z.string(), runId: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
    /** NC20: đánh giá câu trả lời của bot (chủ bot hay quản trị space): thống kê, danh sách, xoá nhãn Cần xem, điền sẵn câu thử. */
    ratings: {
      summary: oc.input(z.object({ botId: z.string(), days: RatingDays })).output(RatingSummary),
      list: oc.input(z.object({ botId: z.string(), filter: RatingFilter, cursor: RatingCursor })).output(RatingList),
      clear: oc.input(z.object({ botId: z.string() })).output(z.object({ ok: z.literal(true) })),
      prefill: oc.input(z.object({ botId: z.string(), ratingId: z.string() })).output(z.object({ message: z.string(), rubric: z.string(), testCaseId: z.string().nullable() })),
    },
    /** NC20: vòng Cải thiện bot (chủ bot hay quản trị space): phân tích, chạy thử đề xuất, thử lại, bỏ, lịch sử. */
    improve: {
      start: oc.input(z.object({ botId: z.string() })).output(z.object({ id: z.string() })),
      get: oc.input(z.object({ botId: z.string() })).output(ImproveView.nullable()),
      test: oc.input(z.object({ botId: z.string(), id: z.string(), selection: ImproveSelection })).output(z.object({ testRunId: z.string().nullable() })),
      retry: oc.input(z.object({ botId: z.string(), id: z.string(), note: z.string().max(1000) })).output(z.object({ ok: z.literal(true) })),
      discard: oc.input(z.object({ botId: z.string(), id: z.string() })).output(z.object({ ok: z.literal(true) })),
      history: oc.input(z.object({ botId: z.string() })).output(z.array(ImproveHistoryItem)),
    },
    /** Hoàn tác thẻ "Đã đổi". Trường đã đổi tiếp thì ok=false, reason=NEWER_CHANGE, không ghi đè. */
    undo: oc.input(z.object({ botId: z.string(), messageId: z.string() })).output(z.object({ ok: z.boolean(), reason: z.literal('NEWER_CHANGE').optional() })),
    /** Khôi phục instructions của một bản; side 'before' là nội dung trước bản đó. */
    restoreRevision: oc.input(z.object({ botId: z.string(), revisionId: z.string(), side: z.enum(['before', 'after']).optional() })).output(z.object({ ok: z.literal(true) })),
  },
  teams: {
    /** Bước 1 nhập đội: đọc tệp .md từ chữ gốc, chưa ghi gì. Thành viên space đích. */
    importPreview: oc.input(z.object({ spaceId: z.string(), file: z.string().max(TEAM_FILE_TRANSPORT_MAX) })).output(TeamPreview),
    /**
     * Bước 2: tạo cả đội trong một giao dịch. Bot luôn ở chế độ Hỏi, lịch tạm dừng, không tạo kênh hay kết nối.
     * modelMap[host/model]: model chọn thay (null là không dùng); model chưa khớp mà thiếu trong modelMap thì dùng fallbackModel.
     * skillMode[tên playbook]; skipBots: tên bot không lấy (nhóm còn dưới 2 bot thì bỏ).
     */
    import: oc.input(z.object({
      spaceId: z.string(), file: z.string().max(TEAM_FILE_TRANSPORT_MAX), pick: TeamImportPick,
      modelMap: z.record(z.string(), ModelRef.nullable()).default({}), fallbackModel: ModelRef.nullable().default(null),
      skillMode: z.record(z.string(), z.enum(['use', 'new'])).default({}), skipBots: z.array(z.string()).default([]),
    })).output(z.object({
      bots: z.array(z.object({ name: z.string(), botId: z.string() })), groups: z.array(z.object({ name: z.string(), groupId: z.string() })),
      droppedGroups: z.array(z.string()), skippedRoutines: z.array(z.object({ bot: z.string(), name: z.string() })),
    })),
    /** Bot của space cho hộp Xuất đội: reason khác null là bot không xuất được (hiện mờ kèm lý do). Thành viên space. */
    exportInfo: oc.input(z.object({ spaceId: z.string() })).output(z.object({ spaceName: z.string(), bots: z.array(TeamExportBot) })),
    /** Xuất các bot đã chọn thành tệp đội .md. Không memory, khoá, id. Quyền theo từng bot như bots.export. */
    export: oc.input(z.object({ spaceId: z.string(), botIds: z.array(z.string()).min(1).max(20), name: z.string().trim().min(1).max(100), description: z.string().max(500).default('') }))
      .output(z.object({ fileName: z.string(), content: z.string(), notes: z.object({ otherSkills: z.number().int(), droppedGroups: z.number().int() }) })),
  },
  /** NC11: khoá API cá nhân theo space. Chỉ qua phiên đăng nhập; /v1 không có đường nào chạm khoá. */
  apiKeys: {
    list: oc.input(z.object({})).output(z.array(ApiKeyItem)),
    /** Admin space: mọi khoá trong space. */
    listSpace: oc.input(z.object({ spaceId: z.string() })).output(z.array(ApiKeyItem)),
    /** Cần đăng nhập lại trong 5 phút. Khoá chỉ có trong phản hồi này. */
    create: oc.input(z.object({ name: z.string().trim().min(1).max(60), spaceId: z.string(), level: ApiKeyLevelZ, expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]) }))
      .output(z.object({ key: z.string(), item: ApiKeyItem })),
    revoke: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  activity: {
    /** Lượt của bot, mới trước; không lọc trạng thái thì lượt đang chờ người lên đầu. */
    list: oc.input(z.object({
      botId: z.string(), status: ActivityStatus.optional(), trigger: z.string().max(40).optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional(),
      text: z.string().max(200).optional(), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional(),
    })).output(z.object({ items: z.array(ActivityItem), next: z.string().optional() })),
  },
  files: {
    /** Tệp bot đã gửi, mới trước. Không gồm ảnh mốc màn hình và tệp người tải lên. Có folder thì trả tệp trong thư mục đó thay vì tệp bot gửi. */
    list: oc.input(z.object({ botId: z.string(), text: z.string().max(200).optional(), from: z.coerce.date().optional(), folder: z.literal('guest-docs').optional(), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() }))
      .output(z.object({ items: z.array(SentFile), total: z.number().int(), next: z.string().optional() })),
    /** Thùng rác của bot theo quyền người xem, mới xoá trước; quá 30 ngày thì xoá hẳn. */
    trash: oc.input(z.object({ botId: z.string() })).output(z.object({ items: z.array(SentFile.extend({ deletedAt: z.coerce.date() })) })),
    /** Trạng thái các tệp đang hiện trên màn: còn, trong thùng rác hay đã mất, và người xem làm được gì. */
    states: oc.input(z.object({ ids: z.array(z.string()).max(200) }))
      .output(z.array(z.object({ id: z.string(), state: z.enum(['ok', 'trashed', 'gone']), canDelete: z.boolean(), canRestore: z.boolean() }))),
  },
  memory: {
    get: oc.input(MemoryDoc).output(MemoryView),
    /** Ghi cả danh sách; mục không có id là mục mới. exp: không gửi là giữ hạn cũ, null là bỏ hạn. baseRevision lệch thì CONFLICT, data.revision là bản mới nhất. */
    update: oc.input(MemoryDoc.extend({ baseRevision: z.number().int().min(0), items: z.array(z.object({ id: z.string().optional(), text: z.string().trim().min(1).max(500), exp: MemoryExp.nullable().optional() })).max(400) })).output(MemoryView),
    /** NC7: nhật ký theo lô, mới trước (giữ 90 ngày). */
    changes: oc.input(MemoryDoc.extend({ before: z.coerce.date().optional(), limit: z.number().int().min(1).max(100).optional() })).output(z.array(MemoryBatch)),
    /**
     * NC7: hoàn tác cả lô qua mọi sổ của lô mà người gọi đủ quyền (sổ chung cần owner/admin space; sổ riêng chỉ người của sổ).
     * view là sổ đang xem; skipped là số thao tác bỏ qua (mục đã đổi sau đó, hoặc sổ không đủ quyền).
     */
    undoBatch: oc.input(MemoryDoc.extend({ batchId: z.string().min(1).max(100) })).output(z.object({ view: MemoryView, undone: z.number().int(), skipped: z.number().int() })),
    /** NC7: đề xuất "Cần xem" đang chờ của sổ. */
    suggestions: oc.input(MemoryDoc).output(z.array(MemorySuggestion)),
    /** NC7: drop xoá mục cũ, keep_both giữ cả hai (đêm sau không đề xuất lại). Quyền như sửa mục. */
    resolveSuggestion: oc.input(MemoryDoc.extend({ id: z.string().min(1).max(100), action: z.enum(['drop', 'keep_both']) })).output(MemoryView),
    /** NC7: gỡ một dòng "Đã quên". */
    unforget: oc.input(MemoryDoc.extend({ id: z.string().min(1).max(20) })).output(MemoryView),
    revisions: oc.input(MemoryDoc).output(z.array(z.object({ revision: z.number().int(), at: z.coerce.date(), by: Who.nullable(), count: z.number().int() }))),
    restore: oc.input(MemoryDoc.extend({ revision: z.number().int().positive(), baseRevision: z.number().int().min(0) })).output(MemoryView),
    /** Hoàn tác một lần bot tự nhớ (thẻ memory_saved, cardId là id tin chứa thẻ). Chỉ chủ bot; người khác NOT_FOUND. changed = 0 khi đã hoàn tác trước đó. */
    undoReview: oc.input(z.object({ cardId: z.string().min(1).max(100) })).output(z.object({ ok: z.literal(true), changed: z.number().int() })),
    reviewSetting: oc.input(z.object({ botId: z.string() })).output(ReviewSetting),
    /** Chỉ chủ bot; công ty tắt thì PRECONDITION_FAILED. */
    setReview: oc.input(z.object({ botId: z.string(), on: z.boolean() })).output(ReviewSetting),
    /**
     * Cột trang Memory (GĐ 7 P1): memory chung của mỗi space người xem là thành viên và ghi chú riêng của người xem với mỗi bot
     * thấy được (chưa lưu trữ). Cùng phạm vi đọc với memory.get; chỉ đếm, không trả nội dung.
     */
    overview: oc.input(z.object({})).output(z.array(MemoryOverviewRow)),
  },
  openWork: {
    list: oc.input(z.object({ botId: z.string() })).output(z.object({
      canEdit: z.boolean(),
      items: z.array(z.object({ id: z.string(), title: z.string(), note: z.string().nullable(), state: z.enum(['open', 'done']), createdAt: z.coerce.date(), doneAt: z.coerce.date().nullable(), dueAt: z.coerce.date().nullable(), /** Việc của người đang xem: tự đánh dấu xong được dù không điều khiển bot. */ mine: z.boolean() })),
    })),
    update: oc.input(z.object({ botId: z.string(), id: z.string(), state: z.enum(['open', 'done']) })).output(z.object({ ok: z.literal(true) })),
    delete: oc.input(z.object({ botId: z.string(), id: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** NC11: thêm việc (cần title) hoặc sửa tiêu đề, ghi chú. Quyền như update (điều khiển được bot). Giới hạn khớp MEMORY_LIMITS. */
    save: oc.input(z.object({ botId: z.string(), id: z.string().optional(), title: z.string().trim().min(1).max(500).optional(), note: z.string().max(2000).nullable().optional() }))
      .output(z.object({ id: z.string(), state: z.enum(['open', 'done']) })),
  },
  /** GĐ 6B: khoá giọng, giọng của bot, cách đọc to và nhận giọng của từng người. */
  voice: {
    list: oc.output(z.object({
      keys: z.array(VoiceCredential), canAddOrg: z.boolean(), canAddPersonal: z.boolean(), pref: VoicePref,
      /** Khoá nhận giọng mặc định của công ty (tên), để hiện lựa chọn "Theo công ty". */
      orgStt: z.object({ credentialId: z.string(), label: z.string() }).nullable(),
    })),
    connect: oc.input(z.object({
      kind: VoiceKindZ, label: z.string().trim().max(60).optional(), apiKey: z.string().min(1).max(500),
      baseUrl: z.url().max(300).optional(), scope: z.enum(['org', 'personal']).optional(),
      canSpeak: z.boolean().default(true), canListen: z.boolean().default(false),
      /** Server tương thích không trả danh sách giọng thì nhập tay. */
      voices: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    })).output(VoiceCredential),
    check: oc.input(z.object({ credentialId: z.string() })).output(z.object({ ok: z.boolean(), message: z.string().nullable() })),
    remove: oc.input(z.object({ credentialId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Giọng các khoá bot dùng được, giọng đang chọn của bot và giọng mặc định của công ty. */
    voices: oc.input(z.object({ botId: z.string() })).output(z.object({
      canEdit: z.boolean(),
      current: z.object({ credentialId: z.string(), voiceId: z.string() }).nullable(),
      orgDefault: z.object({ credentialId: z.string(), voiceId: z.string(), name: z.string(), label: z.string() }).nullable(),
      options: z.array(VoiceChoice),
    })),
    setBotVoice: oc.input(z.object({ botId: z.string(), credentialId: z.string().nullable(), voiceId: z.string().max(200).nullable() })).output(z.object({ ok: z.literal(true) })),
    /** Giọng của một khoá để chọn giọng mặc định (giọng của tài khoản và tiếng Việt lên đầu). */
    keyVoices: oc.input(z.object({ credentialId: z.string() })).output(z.object({ voices: z.array(VoiceInfoZ), current: z.string().nullable() })),
    /** Đặt giọng mặc định của khoá; null là bỏ. */
    setDefault: oc.input(z.object({ credentialId: z.string(), voiceId: z.string().max(200).nullable() })).output(z.object({ ok: z.literal(true) })),
    setPref: oc.input(z.object({ readWith: VoicePref.shape.readWith.optional(), sttWith: z.string().max(100).optional(), sttLang: VoicePref.shape.sttLang.optional() })).output(VoicePref),
  },
  /** NC19: workflow kéo-thả: nháp, ghim, phiên bản, bật tắt. Người ngoài space nhận NOT_FOUND như không có. Lần chạy và duyệt ở Task 19. */
  workflows: {
    list: oc.input(z.object({ spaceId: z.string(), archived: z.boolean().optional() })).output(z.array(WorkflowSummaryZ)),
    get: oc.input(z.object({ id: z.string() })).output(WorkflowDetailZ),
    create: oc.input(z.object({ spaceId: z.string(), name: z.string().min(1).max(80), graph: GraphZ.optional() })).output(z.object({ id: z.string() })),
    rename: oc.input(z.object({ id: z.string(), name: z.string().min(1).max(80).optional(), description: z.string().max(500).nullable().optional() })).output(z.object({ ok: z.literal(true) })),
    /** revision lệch thì CONFLICT với data.code 'STALE'. */
    saveDraft: oc.input(z.object({ id: z.string(), graph: GraphZ, revision: z.number().int() })).output(z.object({ revision: z.number().int() })),
    savePins: oc.input(z.object({ id: z.string(), pins: z.record(z.string(), z.unknown()) })).output(z.object({ ok: z.literal(true) })),
    /** Đồ lỗi thì BAD_REQUEST với data.issues. */
    publish: oc.input(z.object({ id: z.string(), note: z.string().max(200).nullable().optional(), /** draftRevision người bấm thấy; nháp đã đổi → CONFLICT STALE. */ revision: z.number().int().optional(), /** NC24/NC25: đồng ý của các thao tác ghi (writesOf): (khoá, chữ ký) từng thao tác. Thiếu, không khớp hay đổi tham số → BAD_REQUEST data.code NEED_CONSENT; lệch phiên bản → CONFLICT data.code STALE kèm data.writes của bản mới. */ consent: ConsentGivenZ.optional() })).output(z.object({ versionId: z.string(), version: z.number().int(), webhookKey: z.string().nullable() })),
    /** versionId: phiên bản người bấm đang thấy; bản hiện hành đã đổi → CONFLICT STALE. */
    enable: oc.input(z.object({ id: z.string(), versionId: z.string().optional(), consent: ConsentGivenZ.optional() })).output(z.object({ ok: z.literal(true), webhookKey: z.string().nullable() })),
    disable: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    archive: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Chỉ người tạo hoặc admin/owner space; confirmName phải bằng tên. */
    /** NC25: workflow đang được workflow khác gọi (bản hiện hành có bước Gọi/Lặp trỏ tới): CONFLICT data.code CALLERS kèm data.callers [{id, name}]; `force` sau khi người dùng xác nhận thì vẫn xoá. */
    delete: oc.input(z.object({ id: z.string(), confirmName: z.string(), force: z.boolean().optional() })).output(z.object({ ok: z.literal(true) })),
    /** Báo lỗi: người nhận phải là thành viên space; ngoài space NOT_FOUND. */
    setAlert: oc.input(z.object({ id: z.string(), alert: AlertZ })).output(z.object({ ok: z.literal(true) })),
    /**
     * NC25b: ai được gọi workflow (workflow khác, bot, Cho tự gọi). Chỉ thành viên space; bot phải thuộc cùng space (NOT_FOUND nếu không);
     * thêm bot hay bật Cho tự gọi cho bot mà người sửa không điều khiển (chủ bot, quản trị space) thì FORBIDDEN. Gỡ bot, tắt tự gọi: ai trong space cũng được. Workflow đã lưu trữ: CONFLICT.
     */
    setCallers: oc.input(z.object({ id: z.string(), callers: CallersZ })).output(z.object({ ok: z.literal(true) })),
    /** NC25b: "Cho trang đọc kết quả" (mặc định tắt): trang App gọi workflow nhận được kết quả của bước Trả kết quả. Thành viên space; lưu trữ: CONFLICT. */
    setAppOutput: oc.input(z.object({ id: z.string(), on: z.boolean() })).output(z.object({ ok: z.literal(true) })),
    rotateKey: oc.input(z.object({ id: z.string() })).output(z.object({ key: z.string() })),
    rotateForm: oc.input(z.object({ id: z.string() })).output(z.object({ formUrl: z.string() })),
    /** Phòng và cuộc trò chuyện của một kênh cùng space (tối đa 200, mới nhất trước) để chọn ở kích hoạt tin kênh và bước gửi tin. Kênh người gọi không thấy hoặc ở space khác: NOT_FOUND. */
    channelTargets: oc.input(z.object({ id: z.string(), channelId: z.string(), /** Tìm theo tên cuộc trò chuyện (phía máy chủ). */ q: z.string().max(100).optional() })).output(z.object({
      rooms: z.array(z.object({ id: z.string(), name: z.string() })), threads: z.array(z.object({ id: z.string(), name: z.string(), kind: z.enum(['direct', 'group']) })),
    })),
    /** NC24: nguồn kết nối người gọi dùng được trong space: kết nối riêng (mine) và dùng chung mở cho space. Người ngoài space: NOT_FOUND. */
    connectorOptions: oc.input(z.object({ spaceId: z.string() })).output(z.array(z.object({
      connectorId: z.string(), label: z.string(), kind: z.string(), mine: z.boolean(),
      shared: z.array(z.object({ connectionId: z.string(), account: z.string(), permissions: z.array(z.string()) })),
    }))),
    /** NC24: thao tác của một nguồn theo kết nối được chọn (đã lọc theo quyền của kết nối dùng chung). Kết nối không dùng được: BAD_REQUEST. */
    connectorOps: oc.input(z.object({ spaceId: z.string(), connectorId: z.string(), via: ViaZ })).output(z.array(z.object({ op: z.string(), description: z.string(), kind: z.enum(['read', 'write']), schema: z.unknown() }))),
    /** NC24: thao tác ghi qua kết nối trong đồ (bản `versionId`, mặc định bản nháp), kèm khoá đồng ý. */
    writesOf: oc.input(z.object({ id: z.string(), versionId: z.string().optional() })).output(z.array(z.object({
      stepId: z.string(), stepName: z.string(), label: z.string(), op: z.string(), via: ViaZ, key: z.string(),
      /** Tham số của bước rút gọn dạng chữ thuần (`tên: giá trị; …`, tối đa 400 ký tự) để người đồng ý đọc. */
      args: z.string(),
      /** Băm của TOÀN BỘ tham số (không chỉ chuỗi rút gọn ở `args`): đổi dù một ký tự cắt mất thì chữ ký đổi. */
      sig: z.string(),
      /** NC25: thao tác nằm trong workflow con (theo bản ghim, hoặc bản hiện hành của con khi xem bản nháp): tên workflow con. */
      childName: z.string().optional(),
      /** NC25: mã workflow con và số phiên bản của bản con chứa thao tác. */
      childId: z.string().optional(), childVersion: z.number().int().optional(),
    }))),
    /** NC25: bước Gọi/Lặp của phiên bản hiện hành: workflow con (tên), số phiên bản đang ghim và số phiên bản hiện hành mới nhất của con. Chưa xuất bản: rỗng. */
    childUpdates: oc.input(z.object({ id: z.string() })).output(z.array(z.object({ stepId: z.string(), workflowId: z.string(), name: z.string(), pinned: z.number().int(), latest: z.number().int() }))),
    /** NC24: tệp `.aris-workflow.json` của nháp (hoặc phiên bản `versionId` của chính workflow này). Không còn mã bot, bảng, cột, kênh, kết nối, người; nhãn ở `needs`. */
    export: oc.input(z.object({ id: z.string(), versionId: z.string().optional() })).output(z.object({ filename: z.string(), file: WorkflowFileZ, /** Chỗ đã bỏ mã cố định hoặc đổi nghĩa (kết nối chung, phòng, email...): hộp xuất hiện cho người xuất. */ warnings: z.array(z.string()) })),
    /**
     * NC24: nhập tệp (`file`, JSON) hoặc mẫu (`template`) thành workflow nháp mới của người gọi (đúng một trong hai). `dryRun` chỉ trả `needs` và `suggestions` (gợi ý khi trùng tên duy nhất).
     * `picks`: người nhập đã xác nhận (chỉ mục trong `needs` + mã); mã không thuộc space/người gọi bị bỏ kèm cảnh báo. Tệp hỏng: BAD_REQUEST lời tiếng Việt; người ngoài space: NOT_FOUND.
     */
    importFile: oc.input(z.object({
      spaceId: z.string(), file: z.string().max(WORKFLOW_FILE_TRANSPORT_MAX).optional(), template: z.string().max(100).optional(), dryRun: z.boolean().optional(),
      picks: z.array(z.object({ need: z.number().int().min(0), id: z.string().max(200) })).max(NEED_CAP).optional(),
    }).refine((i) => (i.file === undefined) !== (i.template === undefined), { message: 'Chọn tệp hoặc mẫu, không chọn cả hai' })).output(z.object({
      id: z.string().nullable(), needs: z.array(WorkflowNeedZ), suggestions: z.array(z.object({ need: z.number().int(), id: z.string(), name: z.string() })),
      applied: z.array(z.number().int()), warnings: z.array(z.string()),
    })),
    /** NC24: 5 mẫu có sẵn. `needs` là chỗ trống có nhãn (không kể cột). */
    templates: oc.input(z.object({}).optional()).output(z.array(z.object({ id: z.string(), name: z.string(), description: z.string(), stepCount: z.number().int(), needs: z.array(WorkflowNeedZ) }))),
    /** NC24: bản sao nháp trước khi bot sửa (mới nhất trước, tối đa 10), kèm đồ để so với nháp. Người ngoài space: NOT_FOUND. */
    backups: {
      list: oc.input(z.object({ id: z.string() })).output(z.array(z.object({
        id: z.string(), revision: z.number().int(), createdAt: z.iso.datetime(), restoredAt: z.iso.datetime().nullable(),
        botId: z.string(), by: z.object({ id: z.string(), name: z.string() }), graph: GraphZ,
      }))),
      /** revision: draftRevision người bấm đang thấy; nháp đã đổi → CONFLICT STALE. Workflow đã lưu trữ → CONFLICT. */
      restore: oc.input(z.object({ id: z.string(), backupId: z.string(), revision: z.number().int() })).output(z.object({ revision: z.number().int() })),
    },
    versions: {
      list: oc.input(z.object({ id: z.string() })).output(z.array(VersionZ)),
      get: oc.input(z.object({ versionId: z.string() })).output(VersionZ.extend({ graph: GraphZ })),
      restoreToDraft: oc.input(z.object({ id: z.string(), versionId: z.string(), revision: z.number().int() })).output(z.object({ revision: z.number().int() })),
    },
    /** Lần chạy. Lỗi nghiệp vụ: BAD_REQUEST (chưa xuất bản, đầu vào quá 64 KB), CONFLICT (trạng thái không cho), NOT_FOUND (ngoài space). */
    runs: {
      /** versionId: bản người bấm đang xem (khác bản hiện hành → CONFLICT, data.code STALE). requestId: mã của lần mở hộp, gửi lại cùng mã trả lần chạy cũ. */
      start: oc.input(z.object({ id: z.string(), input: z.record(z.string(), z.unknown()).default({}), versionId: z.string().optional(), requestId: z.string().uuid().optional(), consent: ConsentGivenZ.optional() })).output(z.object({ runId: z.string() })),
      /** revision: draftRevision người bấm thấy (chạy đúng bản nháp đó); nháp đã đổi → CONFLICT STALE. */
      test: oc.input(z.object({ id: z.string(), input: z.record(z.string(), z.unknown()).default({}), revision: z.number().int().optional() })).output(z.object({ runId: z.string() })),
      testStep: oc.input(z.object({ id: z.string(), stepId: z.string(), revision: z.number().int().optional() })).output(z.object({ runId: z.string() })),
      /** Con trỏ trang là cặp (before, beforeId) lấy từ nextBefore/nextBeforeId của trang trước. */
      list: oc.input(z.object({ id: z.string(), status: z.array(RunStatusZ).optional(), mode: z.enum(['real', 'test']).optional(), before: z.iso.datetime().optional(), beforeId: z.string().optional() }))
        .output(z.object({ items: z.array(RunSummaryZ), nextBefore: z.iso.datetime().nullable(), nextBeforeId: z.string().nullable() })),
      get: oc.input(z.object({ runId: z.string() })).output(RunDetailZ),
      /**
       * NC25: lần chạy con của một bước, theo thứ tự (phần tử, nhánh). Con trỏ là `nextCursor` của trang trước (thứ tự của con cuối trang).
       * limit mặc định 30, tối đa 50. Lần chạy ngoài space: NOT_FOUND.
       */
      children: oc.input(z.object({ runId: z.string(), stepId: z.string(), status: z.array(RunStatusZ).optional(), cursor: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(50).optional() }))
        .output(z.object({ items: z.array(ChildRunZ), nextCursor: z.number().int().nullable() })),
      /** useCurrentConfig chỉ người chạy (run_as) dùng được, người khác nhận FORBIDDEN. */
      retry: oc.input(z.object({ runId: z.string(), useCurrentConfig: z.boolean().default(false), /** NC25: đồng ý cho thao tác ghi của cấu hình mới; thiếu → BAD_REQUEST data.code NEED_CONSENT kèm data.writes. */ consent: ConsentGivenZ.optional() })).output(z.object({ ok: z.literal(true) })),
      cancel: oc.input(z.object({ runId: z.string() })).output(z.object({ ok: z.literal(true) })),
      /** stepRunId: bước chờ người dùng đang thấy; lần chạy đã đi sang bước chờ khác → CONFLICT (không bỏ qua nhầm). */
      skipWait: oc.input(z.object({ runId: z.string(), stepRunId: z.string().optional() })).output(z.object({ ok: z.literal(true) })),
    },
    approvals: {
      /** Chỉ người có tên trong thẻ; đã có người quyết hoặc hết hạn thì CONFLICT. */
      decide: oc.input(z.object({ approvalId: z.string(), choice: z.string(), proposal: z.string().max(4000).nullable().optional(), /** NC25 duyệt cả lô: chỉ số dòng được chọn. */ picked: z.array(z.number().int()).max(100).optional() })).output(z.object({ ok: z.literal(true) })),
    },
  },
  /** GĐ 6D: kênh nhắn tin với khách, người trực, hộp thư Hội thoại khách. Token không bao giờ có trong phản hồi. */
  channels: {
    list: oc.output(z.object({ mine: z.array(ChannelRowZ), staffed: z.array(ChannelRowZ) })),
    /** Menu "Nối kênh": app Meta/Zalo đã cấu hình ở server chưa. */
    providers: oc.output(z.object({ meta: z.boolean(), zalo: z.boolean() })),
    /** Hộp nối Facebook: danh sách Page (+ Instagram) của lượt đăng nhập vừa xong; chỉ người bắt đầu lượt đọc được. */
    oauthPages: oc.input(z.object({ oauthId: z.string().max(64) })).output(z.array(OAuthPageZ)),
    /** "Nối các kênh đã chọn". */
    oauthConnect: oc.input(OAuthConnectZ).output(OAuthConnectResultZ),
    get: oc.input(z.object({ channelId: z.string() })).output(ChannelDetailZ),
    /** Token đi thẳng tới apps/channels; kênh thuộc space của botId, botId là bot mặc định. */
    /** NC8a: kênh website chat widget. */
    connectWidget: oc.input(z.object({ botId: z.string(), name: z.string().trim().min(1).max(80), origins: z.array(z.string()).max(20) })).output(z.object({ channelId: z.string(), publicKey: z.string() })),
    updateWidget: oc.input(z.object({ channelId: z.string(), widget: WidgetConfigZ.optional(), origins: z.array(z.string()).max(20).optional() })).output(z.object({ ok: z.literal(true) })),
    rotateWidgetKey: oc.input(z.object({ channelId: z.string() })).output(z.object({ publicKey: z.string() })),
    connectTelegram: oc.input(z.object({ token: z.string().trim().min(20).max(200), botId: z.string() })).output(z.object({ channelId: z.string() })),
    /** Không có token: đặt lại webhook bằng token đã lưu. */
    reconnect: oc.input(z.object({ channelId: z.string(), token: z.string().trim().min(20).max(200).optional() })).output(z.object({ ok: z.literal(true) })),
    /** Zalo cá nhân: bắt đầu lượt quét mã. botId: kênh mới (bot mặc định, space của bot). channelId: "Quét lại" kênh đã có (chỉ người nối). */
    zaloStart: oc.input(z.object({ botId: z.string().max(64).optional(), channelId: z.string().max(64).optional() }).refine((v) => !!v.botId !== !!v.channelId))
      .output(z.object({ loginId: z.string(), login: ZaloLoginZ })),
    /** Web hỏi mỗi 1,5 giây tới khi confirmed/expired/declined/failed. Chỉ người bắt đầu lượt quét hỏi được. */
    zaloStatus: oc.input(z.object({ loginId: z.string().max(64) })).output(ZaloLoginZ),
    zaloCancel: oc.input(z.object({ loginId: z.string().max(64) })).output(z.object({ ok: z.literal(true) })),
    /** Nối Zalo Bot, Slack, Lark (mới: botId; nối lại: channelId, chỉ người nối). */
    connect: oc.input(ConnectAppZ).output(z.object({ channelId: z.string() })),
    /** NC4 Email: nối hộp thư bằng mật khẩu ứng dụng (mới: botId). Lỗi nhập có data.field ('imap' | 'smtp' | 'password' | null) để web viền đúng khối. */
    connectEmail: oc.input(ConnectEmailZ).output(z.object({ channelId: z.string() })),
    reconnectEmail: oc.input(ReconnectEmailZ).output(z.object({ ok: z.literal(true) })),
    /** NC4 Email: thư gốc đầy đủ của một tin (chỉ người trực của hội thoại; chữ thường, không HTML). */
    mailOriginal: oc.input(z.object({ messageId: z.string().max(64) })).output(MailOriginalZ),
    memberLinks: oc.input(z.object({ channelId: z.string() })).output(ChannelDetailZ.shape.links),
    /** Chỉ người nối gỡ. */
    unlinkMember: oc.input(z.object({ channelId: z.string(), externalUserId: z.string().max(128) })).output(z.object({ ok: z.literal(true) })),
    update: oc.input(z.object({ channelId: z.string(), patch: ChannelPatchZ })).output(ChannelDetailZ),
    staffCandidates: oc.input(z.object({ channelId: z.string() })).output(z.array(z.object({ id: z.string(), name: z.string() }))),
    addStaff: oc.input(z.object({ channelId: z.string(), userId: z.string() })).output(z.object({ ok: z.literal(true) })),
    removeStaff: oc.input(z.object({ channelId: z.string(), userId: z.string() })).output(z.object({ ok: z.literal(true) })),
    blocked: oc.input(z.object({ channelId: z.string() })).output(z.array(z.object({ contactId: z.string(), name: z.string() }))),
    unblock: oc.input(z.object({ contactId: z.string() })).output(z.object({ ok: z.literal(true) })),
    remove: oc.input(z.object({ channelId: z.string() })).output(z.object({ ok: z.literal(true) })),
    inbox: oc.input(z.object({ filter: InboxFilterZ, reason: InboxReasonZ.optional(), channelId: z.string().optional(), before: z.coerce.date().optional() }))
      .output(z.object({ items: z.array(InboxThreadZ), counts: z.record(InboxFilterZ, z.number().int()), next: z.coerce.date().nullable() })),
    /** GĐ 7 P2: tìm khách cho bảng ⌘K — theo tên (không dấu, chuỗi con) hoặc lấy lại theo id (Gần đây); cùng phạm vi `inbox`, tối đa 8. */
    inboxSearch: oc.input(z.union([z.object({ q: z.string().trim().min(2).max(100) }), z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(5) })]))
      .output(z.object({ items: z.array(InboxSearchItemZ) })),
    thread: oc.input(z.object({ threadId: z.string(), before: z.coerce.date().optional() })).output(InboxThreadDetailZ),
    /** paid: người trực đã bấm Gửi trong hộp "Tin này Zalo tính phí". */
    send: oc.input(z.object({ threadId: z.string(), text: z.string().trim().min(1).max(4000).optional(), fileId: z.string().optional(), paid: z.boolean().optional() }).refine((v) => !!v.text || !!v.fileId))
      .output(z.object({ ok: z.literal(true) })),
    takeover: oc.input(z.object({ threadId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** NC4: nhịp "người trực đang gõ" (web gửi mỗi vài giây khi đang soạn): bot dời lượt tới 15 giây sau nhịp cuối. */
    typing: oc.input(z.object({ threadId: z.string(), typing: z.boolean() })).output(z.object({ ok: z.literal(true) })),
    release: oc.input(z.object({ threadId: z.string() })).output(z.object({ ok: z.literal(true) })),
    assign: oc.input(z.object({ threadId: z.string(), userId: z.string().nullable() })).output(z.object({ ok: z.literal(true) })),
    setBot: oc.input(z.object({ threadId: z.string(), botId: z.string() })).output(z.object({ ok: z.literal(true) })),
    allowStranger: oc.input(z.object({ threadId: z.string(), botId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Riêng: chặn khách của hội thoại. Nhóm: chặn một thành viên (contactId). */
    block: oc.input(z.object({ threadId: z.string(), contactId: z.string().optional() })).output(z.object({ ok: z.literal(true) })),
    /** GĐ 6E3: sửa cài đặt phòng (RLS: người trực phòng khách; người nối/chủ phòng ở phòng Thành viên). */
    roomUpdate: oc.input(z.object({ roomId: z.string().max(64), patch: RoomPatchZ })).output(RoomZ),
    /** Đánh dấu / bỏ đánh dấu người gửi tự động (áp mọi kênh trong phòng). */
    markAutomated: oc.input(z.object({ threadId: z.string(), contactId: z.string(), automated: z.boolean() })).output(z.object({ ok: z.literal(true) })),
    /** Nhóm bot của kênh Thành viên đang ở. */
    memberGroups: oc.input(z.object({ channelId: z.string() })).output(z.array(MemberGroupZ)),
    /** Bật/tắt Phòng cho một nhóm Thành viên (chỉ người nối); bật cần chủ phòng. */
    setRoom: oc.input(z.object({ channelId: z.string(), threadId: z.string(), enabled: z.boolean(), ownerId: z.string().max(64).optional() })).output(MemberGroupZ),
    /** GĐ 6E3: phòng Thành viên mà người gọi được chọn làm chủ phòng, chưa nhận. */
    roomOwnerInvites: oc.output(z.array(RoomOwnerInviteZ)),
    /** Chủ phòng tự nhận (chỉ chính chủ phòng, còn ở space, đã gắn tài khoản ở kênh bot chính): tạo thread phòng riêng. */
    acceptRoomOwner: oc.input(z.object({ roomId: z.string().max(64) })).output(z.object({ ok: z.literal(true) })),
    /** Chủ phòng từ chối: ô chủ phòng trống, "Mọi tin" về "Chỉ khi được nhắc", báo người nối. */
    declineRoomOwner: oc.input(z.object({ roomId: z.string().max(64) })).output(z.object({ ok: z.literal(true) })),
    approveGroup: oc.input(z.object({ threadId: z.string(), botId: z.string() })).output(z.object({ ok: z.literal(true) })),
    rejectGroup: oc.input(z.object({ threadId: z.string() })).output(z.object({ ok: z.literal(true) })),
    overrideToday: oc.input(z.object({ threadId: z.string() })).output(z.object({ ok: z.literal(true) })),
    retry: oc.input(z.object({ messageId: z.string() })).output(z.object({ ok: z.literal(true) })),
    draftSend: oc.input(z.object({ messageId: z.string(), text: z.string().trim().min(1).max(4000).optional() })).output(z.object({ ok: z.literal(true) })),
    draftDiscard: oc.input(z.object({ messageId: z.string() })).output(z.object({ ok: z.literal(true) })),
    markRead: oc.input(z.object({ threadId: z.string() })).output(z.object({ ok: z.literal(true) })),
    summary: oc.output(InboxSummaryZ),
    /** Tệp "Cho khách" của bot của hội thoại, để người trực gửi (nút kẹp giấy). */
    customerFiles: oc.input(z.object({ threadId: z.string() })).output(z.array(z.object({ id: z.string(), name: z.string(), size: z.number().int() }))),
  },
  members: {
    list: oc.output(z.array(Member)),
    invite: oc.input(z.object({ email: z.email(), role: Role.exclude(['owner']) })).output(z.object({ invitationId: z.string(), /** Liên kết mời, chỉ trả một lần: DB giữ mã băm (N1). */ inviteUrl: z.string() })),
  },
  models: {
    list: oc.output(z.array(ModelCredential)),
    connect: oc.input(z.object({
      label: z.string().min(1).max(60), baseUrl: z.url(), apiKey: z.string().max(500),
      models: z.array(z.string().min(1).max(120)).min(1).max(50),
      /** Mặc định: admin thêm cho công ty, thành viên thêm cho riêng mình. */
      scope: z.enum(['org', 'personal']).optional(),
    })).output(ModelCredential),
    probe: oc.input(z.object({ baseUrl: z.url(), apiKey: z.string().max(500) }))
      .output(z.object({ models: z.array(z.object({ id: z.string(), contextLength: z.number().nullable() })) })),
    /** Danh sách model của nhà cung cấp đã thêm; không gửi apiKey thì dùng khoá đang lưu. */
    available: oc.input(z.object({ credentialId: z.string(), apiKey: z.string().min(1).max(500).optional() }))
      .output(z.object({ models: z.array(z.object({ id: z.string(), contextLength: z.number().nullable() })) })),
    /**
     * Đổi khoá, thêm bớt model của nhà cung cấp dùng khoá API; không gửi apiKey thì giữ khoá cũ. URL không đổi được: khoá đang lưu không bao giờ đi tới địa chỉ khác.
     * from: danh sách model lúc mở form; khác danh sách đang lưu thì báo CONFLICT, không ghi đè lần sửa của người khác.
     * Bỏ model còn bot dùng mà thiếu detach thì báo PRECONDITION_FAILED, nêu số bot; gửi lại với detach là đã xác nhận.
     */
    update: oc.input(z.object({
      credentialId: z.string(), apiKey: z.string().min(1).max(500).optional(),
      from: z.array(z.string().max(120)).max(50), models: z.array(z.string().min(1).max(120)).min(1).max(50), detach: z.boolean().optional(),
    })).output(ModelCredential),
    /** personalOffBots: bot người xem thấy mà chuỗi có model riêng và không có model công ty dùng được, tức là sẽ hết model nếu công ty tắt nhà cung cấp riêng. */
    overview: oc.output(z.object({ allowPersonal: z.boolean(), canManageOrg: z.boolean(), /** Gói đăng nhập qua server đang mở trên máy chủ này. */ plans: z.array(PlanId), personalOffBots: z.number().int(), internalHosts: z.array(z.string()), machineAgents: z.array(MachineAgent), others: z.array(z.object({
      id: z.string(), label: z.string(), ownerName: z.string(), modelCount: z.number().int(), botCount: z.number().int(), botsLosingAll: z.number().int(),
    })), credentials: z.array(z.object({
      id: z.string(), label: z.string(), baseUrl: z.string().nullable(), keyHint: z.string().nullable(),
      scope: z.enum(['org', 'personal']), active: z.boolean(), canManage: z.boolean(),
      authKind: AuthKind, embeddingModel: z.string().nullable(), planOwnerName: z.string().nullable(),
      planUsage: z.object({ shortPercent: z.number(), shortResetAt: z.number(), weekPercent: z.number(), weekResetAt: z.number() }).nullable(),
      /** Cả nhà cung cấp đang nghỉ (bảng model_rest): tới lúc nào, vì hết lượt hay khoá hỏng. nearLimit: mức dùng gói từ 90% mà chưa nghỉ. */
      restUntil: z.coerce.date().nullable(), restKind: z.enum(['limit', 'auth']).nullable(), nearLimit: z.boolean(),
      /** Số bot chưa lưu trữ đang dùng, ở mọi space; chỉ người quản lý được mới thấy số này. */
      /** botCount: bot có model của nhà cung cấp này ở mọi vị trí trong chuỗi; botsLosingAll: bot sẽ không còn model nào nếu xoá nhà cung cấp này. */
      botCount: z.number().int(), botsLosingAll: z.number().int(),
      status: z.enum(['ok', 'down', 'unknown']), checkedAt: z.date().nullable(),
      models: z.array(z.object({
        id: z.string(), tokensThisMonth: z.number().int(), fallbackBotCount: z.number().int(),
        /** Kết quả thử gọi công cụ còn hạn: true dùng được công cụ, false chỉ trò chuyện, null chưa thử hoặc quá 7 ngày. */
        tools: z.boolean().nullable().default(null),
        bots: z.array(z.object({ id: z.string(), name: z.string(), mascot: z.string() })),
      })),
    })) })),
    check: oc.input(z.object({ credentialId: z.string() })).output(z.object({ ok: z.boolean(), message: z.string().nullable(), tools: z.record(z.string(), z.boolean()) })),
    /** detach: admin xác nhận xoá nhà cung cấp công ty còn bot có trong chuỗi; các bot đó chạy bằng model còn lại, không còn thì về chưa có model, và chủ bot được báo. */
    remove: oc.input(z.object({ credentialId: z.string(), detach: z.boolean().optional() })).output(z.object({ ok: z.literal(true) })),
    /** NC6: khai model embedding của khoá (null: bỏ). Khoá công ty chỉ quản trị; khoá riêng chỉ chủ khoá. */
    setEmbedding: oc.input(z.object({ credentialId: z.string(), embeddingModel: z.string().max(200).nullable() })).output(z.object({ ok: z.literal(true) })),
    setPersonalPolicy: oc.input(z.object({ allow: z.boolean() })).output(z.object({ ok: z.literal(true) })),
    /** Kết nối gói bằng device code. Lấy mã mới thì huỷ phiên cũ của người đó. */
    planBegin: oc.input(z.object({ plan: PlanId })).output(z.object({ loginId: z.string(), userCode: z.string(), verificationUrl: z.string(), expiresInSeconds: z.number().int() })),
    planPoll: oc.input(z.object({ loginId: z.string() })).output(z.object({
      state: z.enum(['pending', 'done', 'failed']), message: z.string().nullable(), planLabel: z.string().nullable(),
      models: z.array(z.object({ id: z.string(), contextWindow: z.number().int(), image: z.boolean() })),
      /** Thẻ cũ của đúng tài khoản này: đăng nhập lại thì cập nhật thẻ đó. */
      existing: z.object({ id: z.string(), models: z.array(z.string()), scope: z.enum(['org', 'personal']) }).nullable(),
    })),
    planFinish: oc.input(z.object({ loginId: z.string(), models: z.array(z.string().min(1).max(120)).min(1).max(50), scope: z.enum(['org', 'personal']) })).output(ModelCredential),
    planCancel: oc.input(z.object({ loginId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Dò lại CLI trên máy của người xem. */
    machineAgentRefresh: oc.input(z.object({ computerId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Đăng nhập CLI bằng mã trên máy đó; token ở lại trên máy, không đi qua Aris. */
    machineAgentLogin: oc.input(z.object({ computerId: z.string(), agent: AgentId })).output(z.object({ verificationUrl: z.string(), userCode: z.string() })),
    machineAgentLoginCancel: oc.input(z.object({ computerId: z.string(), agent: AgentId })).output(z.object({ ok: z.literal(true) })),
  },
  /** GĐ 1: hộp "Chờ bạn". */
  waiting: {
    /** `focus`: thẻ được mở từ thông báo mà không còn chờ người gọi; `by` là tên người đã xử lý nếu biết. */
    list: oc.input(z.object({ card: z.string().max(100).optional() })).output(z.object({ cards: z.array(WaitingItem), workflows: z.array(WorkflowApprovalZ), focus: z.object({ by: z.string().nullable() }).nullable() })),
    count: oc.output(z.object({ count: z.number().int() })),
  },
  /** GĐ 1: web push của người đang đăng nhập, mỗi trình duyệt một thiết bị. */
  push: {
    /** null: máy chủ chưa cấu hình khoá VAPID. */
    config: oc.input(z.object({})).output(z.object({ publicKey: z.string().nullable() })),
    subscribe: oc.input(z.object({ endpoint: z.string().max(2000), p256dh: z.string().regex(/^[A-Za-z0-9_-]+=*$/).max(200), auth: z.string().regex(/^[A-Za-z0-9_-]+=*$/).max(100), label: z.string().max(80) })).output(z.object({ ok: z.literal(true) })),
    unsubscribe: oc.input(z.object({ endpoint: z.string().max(2000) })).output(z.object({ ok: z.literal(true) })),
  },
  /** NC15a: thông báo của người đang đăng nhập. */
  notifications: {
    list: oc.input(z.object({ before: z.iso.datetime().optional(), limit: z.number().int().min(1).max(100).optional() })).output(z.object({ items: z.array(NotificationItem) })),
    unread: oc.input(z.object({})).output(z.object({ count: z.number().int(), critical: z.array(NotificationItem) })),
    markRead: oc.input(z.object({ ids: z.array(z.string()).max(100).optional(), all: z.boolean().optional() })).output(z.object({ ok: z.literal(true) })),
    /** Chờ tối đa 25 giây; có thông báo mới hoặc đổi trạng thái thì trả sớm. */
    watch: oc.input(z.object({})).output(z.object({ changed: z.boolean() })),
    prefs: oc.input(z.object({})).output(z.object({
      types: z.array(z.object({ code: z.string(), label: z.string(), group: z.string(), severity: z.enum(['info', 'warning', 'critical']), mandatoryInApp: z.boolean() })),
      channels: z.array(z.string()),
      cells: z.array(NotifyCell.extend({ changed: z.boolean() })),
    })),
    setPref: oc.input(NotifyPrefInput).output(z.object({ ok: z.literal(true) })),
    resetPrefs: oc.input(z.object({})).output(z.object({ ok: z.literal(true) })),
    /** NC21b: nối tài khoản Aris với bot Telegram/Zalo của công ty (mã 6 số). */
    chatLinks: {
      list: oc.output(z.object({ links: z.array(ChatLinkRow) })),
      issue: oc.input(z.object({ channelId: z.string() })).output(z.object({ code: z.string(), expiresAt: z.iso.datetime() })),
      unlink: oc.input(z.object({ channelId: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
  },
  /** NC21a: trang Hôm nay của người đang đăng nhập. */
  today: {
    overview: oc.output(TodayOverview),
    /** Số nhẹ cho huy hiệu thanh bên (không kiểm nguồn, không ghi). */
    badge: oc.output(z.object({ count: z.number().int() })),
    accept: oc.input(z.object({ id: z.string() })).output(z.object({ botId: z.string(), draft: z.string() })),
    dismiss: oc.input(z.object({ id: z.string(), reason: DismissReason })).output(z.object({ ok: z.literal(true) })),
    answerExpired: oc.input(z.object({ messageId: z.string(), cardId: z.string(), answer: z.string().trim().min(1).max(2000) })).output(z.object({ ok: z.literal(true) })),
    prefs: {
      get: oc.output(z.object({ enabled: z.boolean() })),
      set: oc.input(z.object({ enabled: z.boolean() })).output(z.object({ ok: z.literal(true) })),
    },
    /** NC21b: Theo dõi tài khoản Google của chính mình (chỉ đọc). */
    watches: {
      list: oc.output(z.object({ watches: z.array(WatchRow), bots: z.array(WatchBot) })),
      create: oc.input(z.object({ botId: z.string(), instruction: z.string().trim().min(3).max(1000), schedule: WatchSchedule })).output(WatchRow),
      update: oc.input(z.object({ id: z.string(), enabled: z.boolean().optional(), instruction: z.string().trim().min(3).max(1000).optional(), schedule: WatchSchedule.optional() })).output(WatchRow),
      remove: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
    watchItems: {
      done: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
  },
  usage: {
    /** Sổ usage gộp theo kỳ, bot, model, loại. from và to là ngày đầu của kỳ đầu và kỳ cuối. */
    report: oc.input(z.object({ grain: z.enum(['day', 'week', 'month']), from: z.iso.date(), to: z.iso.date() })).output(z.object({
      scope: z.enum(['org', 'spaces']), timezone: z.string(),
      rows: z.array(z.object({
        period: z.string(), botId: z.string(), model: z.string(), kind: z.string(),
        inputTokens: z.number().int(), outputTokens: z.number().int(), cacheReadTokens: z.number().int(), cacheWriteTokens: z.number().int(), calls: z.number().int(),
        /** Dòng giọng (GĐ 6B): ký tự (tts_read, tts_create) hoặc giây (stt). Dòng token là 0. */
        units: z.number().int().default(0),
        /** NC15b: tiền (USD) của dòng, số lời gọi chưa có giá, số lời gọi ước tính. */
        costUsd: z.number(), unpricedCalls: z.number().int(), estimatedCalls: z.number().int(),
      })),
      bots: z.array(z.object({ id: z.string(), name: z.string(), mascot: z.string(), spaceName: z.string(), archived: z.boolean() })),
      credentials: z.array(z.object({ id: z.string(), label: z.string(), baseUrl: z.string().nullable(), scope: z.enum(['org', 'personal']), authKind: AuthKind })),
      /** NC6: bộ tài liệu của các dòng bot_id 'kb:<id>' (embedding Kho) mà người xem thấy được; org: bộ công ty. */
      kb: z.array(z.object({ id: z.string(), name: z.string(), org: z.boolean() })).optional(),
      money: MoneyZ,
    })),
    /** NC15b: thẻ "Tháng này" của người đang xem: đã chi và các trần áp lên mình. */
    month: oc.input(z.object({})).output(z.object({
      month: z.string(), spentUsd: z.number(), resetsAt: z.string(),
      limits: z.array(z.object({ scope: z.enum(['org', 'department', 'user', 'bot']), scopeId: z.string(), name: z.string(), spentUsd: z.number(), limitUsd: z.number(), share: z.number(), kind: z.enum(['own', 'default']).optional() })),
      money: MoneyZ,
    })),
  },
  threads: {
    /** NC15b: chi phí của các lượt (qua RLS: chỉ thread người xem thấy). */
    runCosts: oc.input(z.object({ threadId: z.string(), runIds: z.array(z.string()).max(200) })).output(z.object({
      costs: z.array(z.object({ runId: z.string(), cost: z.object({ usd: z.number(), tokens: z.number().int(), estimated: z.boolean(), unpriced: z.boolean(), share: z.number().nullable(), show: z.boolean() }) })),
      money: MoneyZ,
    })),
    /** `userId` khác người xem: quản trị space xem thread của người đó, chỉ đọc. */
    history: oc.input(z.object({ botId: z.string(), beforeSeq: z.number().int().positive().optional(), limit: z.number().int().min(1).max(200).optional(), userId: z.string().optional(),
      /** NC11: thread 'api' của chính người xem với bot này. */
      apiThreadId: z.string().optional(),
      /** NC16: thread 'test' của nháp (người tạo nháp hoặc người điều khiển bot). */
      testThreadId: z.string().optional(),
      /** GĐ 3 đợt 4: cuộc mật của chính người xem. */
      sealedThreadId: z.string().min(1).optional(),
      /** GĐ 4: cuộc chat việc nền của chính người xem. */
      workThreadId: z.string().min(1).optional(),
      /** NC23a: trang chứa tin có seq này (40 tin trước, 20 tin sau). Loại trừ với beforeSeq. */
      aroundSeq: z.number().int().positive().optional() })
      .refine((v) => v.aroundSeq === undefined || v.beforeSeq === undefined, { message: 'aroundSeq và beforeSeq loại trừ nhau' }))
      .output(z.object({
        threadId: z.string(), eventSeq: z.number().int(), messages: z.array(Message),
        active: z.object({ runId: z.string(), draft: z.string() }).nullable().default(null),
        /** Quản trị đang xem thread của người khác: không nhắn, không bấm thẻ. */
        readOnly: z.boolean().default(false),
        /** Người của thread. */
        person: z.object({ id: z.string(), name: z.string() }),
        /** GĐ 4: cuộc việc nền thuộc issue nào; tiêu đề là chữ người giao đã duyệt. */
        work: z.object({ tableId: z.string(), rowId: z.string(), title: z.string() }).optional(),
      })),
    send: oc.input(z.object({
      botId: z.string(), text: z.string().max(20_000), clientNonce: z.string().min(1).max(64), replyToId: z.string().optional(),
      fileIds: z.array(z.string()).max(10).optional(),
      /** NC16: gửi vào thread thử của nháp. */
      testThreadId: z.string().optional(),
      /** GĐ 3 đợt 4: gửi vào cuộc mật của chính mình. */
      sealedThreadId: z.string().min(1).optional(),
      /** GĐ 4: nhắn thêm trong cuộc chat việc nền của chính mình. */
      workThreadId: z.string().min(1).optional(),
    }).refine((v) => v.text.trim().length > 0 || (v.fileIds?.length ?? 0) > 0, { message: 'Tin nhắn trống' }))
      .output(z.object({ messageId: z.string(), runId: z.string(), mode: z.enum(['followup', 'steer']) })),
    stop: oc.input(z.object({ botId: z.string(), testThreadId: z.string().optional(), sealedThreadId: z.string().min(1).optional(), workThreadId: z.string().min(1).optional() })).output(z.object({ stopped: z.boolean() })),
    /** GĐ 3 đợt 4: trò chuyện mật của chính người xem với bot (mỗi cặp một cuộc). */
    sealed: {
      get: oc.input(z.object({ botId: z.string() })).output(z.object({ threadId: z.string(), expiresAt: z.coerce.date() }).nullable()),
      open: oc.input(z.object({ botId: z.string() })).output(z.object({ threadId: z.string(), expiresAt: z.coerce.date() })),
      remove: oc.input(z.object({ botId: z.string(), threadId: z.string().min(1) })).output(z.object({ ok: z.literal(true) })),
    },
    /** NC23a: rẽ nhánh: mở phiên mới, ngữ cảnh dừng ở tin bot được chọn. */
    fork: oc.input(z.object({ botId: z.string(), messageId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** NC23a: sửa hoặc chọn một bản của thẻ drafts. Có body thì lưu bản sửa; choose thì ghi chosen. */
    editDraft: oc.input(z.object({ botId: z.string(), messageId: z.string(), index: z.number().int().min(0).max(DRAFT_LIMITS.max - 1), subject: z.string().max(DRAFT_LIMITS.subject).optional(), body: z.string().min(1).max(DRAFT_LIMITS.body).optional(), choose: z.boolean().optional() }))
      .output(z.object({ card: z.custom<DraftsCard>() })),
    /** NC23a: tìm trong tin nhắn của chính người xem (chat riêng, api, nhóm). */
    search: oc.input(z.object({ q: z.string().trim().min(2).max(100), cursor: z.string().optional() })).output(z.object({ hits: z.array(z.custom<MessageHit>()), more: z.boolean(), cursor: z.string().nullable(), scannedTo: z.string().nullable().optional() })),
    /** NC23a: chia sẻ lịch sử chat qua liên kết chỉ đọc. */
    shares: {
      list: oc.input(z.object({ botId: z.string() })).output(z.array(z.custom<ThreadShare>())),
      create: oc.input(z.object({ botId: z.string(), scope: z.enum(['session', 'all']), expiry: z.enum(SHARE_EXPIRY) })).output(z.custom<ThreadShare & { secrets: number }>()),
      preview: oc.input(z.object({ botId: z.string(), scope: z.enum(['session', 'all']) })).output(z.object({ messages: z.number().int(), hiddenCards: z.number().int(), secrets: z.number().int(), from: z.string() })),
      revoke: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
    /** NC17: mở phiên mới cho chat riêng của người xem (hoặc hội thoại API của chính họ). Bận thì CONFLICT. */
    newSession: oc.input(z.object({ botId: z.string(), apiThreadId: z.string().optional() })).output(z.object({ ok: z.literal(true) })),
    /** Mở sẵn runner cho chat riêng của người xem khi họ vào trang chat: không tạo lượt, không gọi model. */
    prewarm: oc.input(z.object({ botId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** NC17: đồng hồ ngữ cảnh của phiên đang mở; chưa có lượt thì gauge null. */
    context: oc.input(z.object({ botId: z.string(), apiThreadId: z.string().optional() }))
      .output(z.object({ gauge: z.object({ usedTokens: z.number(), window: z.number(), sessionStartedAt: z.string(), level: z.enum(['ok', 'warn', 'full']) }).nullable(), sessionStartedAt: z.string().nullable() })),
    /** NC5: bấm "Đổi AI" khi model chưa trả lời: bỏ model đang chờ, sang model kế trong chuỗi. */
    skipModel: oc.input(z.object({ botId: z.string(), runId: z.string().optional() })).output(z.object({ skipped: z.boolean() })),
    markRead: oc.input(z.object({ botId: z.string(), seq: z.number().int().min(0) })).output(z.object({ ok: z.literal(true) })),
    react: oc.input(z.object({ botId: z.string(), messageId: z.string(), emoji: z.enum(REACTIONS), on: z.boolean() }))
      .output(z.object({ reactions: z.array(Reaction) })),
    /** NC20: chấm 👍/👎 tin của bot (value null = gỡ). Chỉ lưu cho người chấm. */
    rate: oc.input(z.object({ botId: z.string(), userId: z.string().optional(), messageId: z.string(), value: RatingValue.nullable(), comment: z.string().max(RATING_COMMENT_MAX).optional() }))
      .output(z.object({ rating: MessageRating.nullable() })),
    subscribe: oc.input(z.object({ botId: z.string(), afterSeq: z.number().int().min(0), userId: z.string().optional(),
      /** NC11: thread 'api' của chính người xem với bot này. */
      apiThreadId: z.string().optional(),
      testThreadId: z.string().optional(),
      sealedThreadId: z.string().min(1).optional(),
      workThreadId: z.string().min(1).optional() })).output(eventIterator(StreamItem)),
    /** NC11: hội thoại API của chính người xem với bot (mục "Từ API"), mới nhất trước. */
    apiList: oc.input(z.object({ botId: z.string() })).output(z.array(z.object({ threadId: z.string(), title: z.string(), at: z.coerce.date(), keyPrefix: z.string().nullable(), status: z.string().nullable() }))),
    /** Người đã có thread với bot (trừ người xem), tin cuối mới nhất trước; chỉ chủ bot hoặc quản trị space của bot xem được (`canView`). */
    people: oc.input(z.object({ botId: z.string() })).output(z.object({
      canView: z.boolean(),
      people: z.array(z.object({ userId: z.string(), name: z.string(), messages: z.number().int(), lastAt: z.coerce.date().nullable(), waiting: z.number().int() })),
    })),
  },

  groups: {
    list: oc.input(z.object({ spaceId: z.string() })).output(z.array(GroupSummary)),
    get: oc.input(z.object({ id: z.string() })).output(GroupSummary),
    create: oc.input(z.object({ spaceId: z.string(), name: z.string().trim().min(1).max(60), botIds: z.array(z.string()).min(2).max(10) })).output(GroupSummary),
    update: oc.input(z.object({
      id: z.string(), name: z.string().trim().min(1).max(60).optional(), mainBotId: z.string().optional(),
      addBotIds: z.array(z.string()).max(10).optional(), removeBotIds: z.array(z.string()).max(10).optional(),
      /** Tắt thì bot chỉ trả lời khi được gọi. */
      autoReply: z.object({ botId: z.string(), on: z.boolean() }).optional(),
    })).output(GroupSummary),
    history: oc.input(z.object({ id: z.string(), beforeSeq: z.number().int().positive().optional(), limit: z.number().int().min(1).max(200).optional(),
      /** NC23a: trang chứa tin có seq này. Loại trừ với beforeSeq. */
      aroundSeq: z.number().int().positive().optional() })
      .refine((v) => v.aroundSeq === undefined || v.beforeSeq === undefined, { message: 'aroundSeq và beforeSeq loại trừ nhau' }))
      .output(z.object({
        threadId: z.string(), eventSeq: z.number().int(), messages: z.array(Message),
        /** Tin của bot không có authorId: tác giả lấy qua lượt. */
        runBots: z.record(z.string(), z.string()),
        /** Tên người gửi theo authorId của các tin trong trang. */
        people: z.record(z.string(), z.string()),
        active: z.array(z.object({ runId: z.string(), botId: z.string(), draft: z.string() })),
        /** Bot của các lượt trong trang đã bị xoá hẳn: màn hình ghi "Bot đã xoá". */
        deletedBots: z.array(z.string()).default([]),
        /** GĐ 2: ai được chọn trả lời các tin của người trong trang, và lượt trong đó đã chọn im lặng. */
        routes: z.array(GroupRoute).default([]), skippedRuns: z.array(z.string()).default([]),
      })),
    send: oc.input(z.object({ id: z.string(), text: z.string().trim().min(1).max(20_000), clientNonce: z.string().min(1).max(64), replyToId: z.string().optional() }))
      .output(z.object({ messageId: z.string(), wakes: z.array(z.object({ botId: z.string(), runId: z.string(), mode: z.enum(['new', 'steer', 'none']) })), route: GroupRoute })),
    stop: oc.input(z.object({ id: z.string(), botId: z.string().optional() })).output(z.object({ stopped: z.boolean() })),
    /** NC5: bấm "Đổi AI" ở dòng kẹt của một bot trong nhóm. Chủ bot hoặc quản trị space; lượt phải còn chạy và thuộc nhóm. */
    skipModel: oc.input(z.object({ groupId: z.string(), runId: z.string() })).output(z.object({ skipped: z.boolean() })),
    markRead: oc.input(z.object({ id: z.string(), seq: z.number().int().min(0) })).output(z.object({ ok: z.literal(true) })),
    react: oc.input(z.object({ id: z.string(), messageId: z.string(), emoji: z.enum(REACTIONS), on: z.boolean() }))
      .output(z.object({ reactions: z.array(Reaction) })),
    rate: oc.input(z.object({ id: z.string(), messageId: z.string(), value: RatingValue.nullable(), comment: z.string().max(RATING_COMMENT_MAX).optional() }))
      .output(z.object({ rating: MessageRating.nullable() })),
    archive: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    listArchived: oc.input(z.object({ spaceId: z.string() })).output(z.array(ArchivedGroup)),
    /** Cần ít nhất 2 bot chưa bị xoá (bot lưu trữ vẫn tính). */
    restore: oc.input(z.object({ id: z.string() })).output(GroupSummary),
    subscribe: oc.input(z.object({ id: z.string(), afterSeq: z.number().int().min(0) })).output(eventIterator(StreamItem)),
  },
  /** NC23b: hỏi ngang trong chat riêng với bot; không chen vào lượt đang chạy, không vào lịch sử bot. */
  side: {
    list: oc.input(z.object({ botId: z.string() })).output(z.array(z.custom<SideChat>())),
    ask: oc.input(z.object({ botId: z.string(), chatId: z.string().optional(), question: z.string().trim().min(1).max(SIDE_QUESTION_MAX) })).output(z.object({ chatId: z.string(), entryId: z.string() })),
    cancel: oc.input(z.object({ entryId: z.string() })).output(z.object({ ok: z.literal(true) })),
    close: oc.input(z.object({ chatId: z.string() })).output(z.object({ ok: z.literal(true) })),
    subscribe: oc.input(z.object({ chatId: z.string(), after: z.string().optional() })).output(eventIterator(z.custom<SideChat>())),
  },
  computer: {
    status: oc.input(z.object({ botId: z.string() })).output(z.object({
      computerId: z.string().nullable().default(null), online: z.boolean(), state: z.string(), canControl: z.boolean(),
      activity: z.object({ text: z.string(), at: z.coerce.date() }).nullable(),
      frameFileId: z.string().nullable(),
      /** Máy chụp ảnh frameFileId; khác computerId thì là ảnh của máy cũ. */
      frameComputerId: z.string().nullable().default(null),
      lease: z.object({ userId: z.string(), userName: z.string(), expiresAt: z.coerce.date(), mine: z.boolean() }).nullable(),
      today: z.object({ actions: z.number().int(), frames: z.number().int(), minutes: z.number().int() }),
      files: z.array(z.object({ path: z.string(), size: z.number() })),
      /** Máy ngoài bot đang dùng; null là máy sandbox. */
      external: z.object({ name: z.string(), target: z.enum(['device', 'remote']) }).nullable().default(null),
      /** Phiên dạy việc đang ghi trên máy này. */
      teach: z.object({ sessionId: z.string(), mine: z.boolean(), steps: z.number().int() }).nullable().default(null),
    })),
    session: oc.input(z.object({ botId: z.string(), kind: z.enum(['vnc', 'pty']), mode: z.enum(['view', 'control']) }))
      .output(z.object({ url: z.string(), expiresAt: z.coerce.date() })),
    take: oc.input(z.object({ botId: z.string() })).output(z.object({ expiresAt: z.coerce.date() })),
    extend: oc.input(z.object({ botId: z.string() })).output(z.object({ expiresAt: z.coerce.date() })),
    release: oc.input(z.object({ botId: z.string(), note: z.string().max(2000).optional() })).output(z.object({ ok: z.literal(true) })),
    hint: oc.input(z.object({ botId: z.string(), x: z.number().min(0).max(1023), y: z.number().min(0).max(639), note: z.string().min(1).max(500) }))
      .output(z.object({ messageId: z.string() })),
    needAnswer: oc.input(z.object({ botId: z.string(), cardId: z.string(), action: z.literal('skip') })).output(z.object({ ok: z.boolean() })),
    typeSecret: oc.input(z.object({ botId: z.string(), cardId: z.string().optional(), value: z.string().min(1).max(200), submit: z.boolean().default(true) }))
      .output(z.object({ ok: z.literal(true) })),
    events: oc.input(z.object({ botId: z.string(), afterSeq: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(1000).optional() }))
      .output(z.array(z.object({ id: z.string(), seq: z.number().int(), kind: z.string(), data: z.unknown(), frameFileId: z.string().nullable(), runId: z.string().nullable(), createdAt: z.coerce.date() }))),
    files: oc.input(z.object({ botId: z.string(), path: z.string().max(1024).optional() }))
      .output(z.object({ entries: z.array(z.object({ path: z.string(), type: z.string(), size: z.number(), mtime: z.number() })), truncated: z.boolean() })),
    download: oc.input(z.object({ botId: z.string(), path: z.string().max(1024) })).output(z.object({ fileId: z.string() })),
    /** Mã ghép đôi máy ngoài: 8 ký tự, hạn 10 phút, dùng một lần. */
    pairStart: oc.input(z.object({ spaceId: z.string(), target: z.enum(['device', 'remote']) })).output(z.object({ code: z.string(), expiresAt: z.coerce.date(), command: z.string(), baseUrl: z.string().default('') })),
    overview: oc.input(z.object({ spaceId: z.string() })).output(z.object({
      spaceName: z.string(), canManage: z.boolean(),
      ram: z.object({ usedMb: z.number(), totalMb: z.number() }),
      machines: z.array(z.object({
        id: z.string(), kind: z.enum(['team', 'private']), botId: z.string().nullable(), state: z.string(), stoppedReason: z.string().nullable(),
        ramMb: z.number().nullable(), memMb: z.number().nullable(), chromiumSandbox: z.boolean().nullable(),
        screens: z.array(z.object({ botId: z.string(), lastActiveMs: z.number() })), lastActiveAt: z.coerce.date().nullable(), canManage: z.boolean(),
      })),
      bots: z.array(z.object({
        id: z.string(), name: z.string(), mascot: z.string(), computerKind: z.enum(['team', 'private']), canManage: z.boolean(),
        computerId: z.string().nullable().default(null), offlineMode: z.enum(['wait', 'sandbox', 'fail']).default('wait'), ownerId: z.string().default(''),
        /** Bot đang lưu trữ: chỉ để đặt tên máy riêng của nó, không vào bảng Bot dùng máy nào. */
        archived: z.boolean().default(false),
      })),
    })),
    setKind: oc.input(z.object({ botId: z.string(), kind: z.enum(['team', 'private']) })).output(z.object({ ok: z.literal(true) })),
    /** Máy ngoài của space (chưa gỡ), kèm quyền quản lý từng máy. */
    devices: oc.input(z.object({ spaceId: z.string() })).output(z.object({
      canManage: z.boolean(),
      policy: z.object({ allowDevice: z.boolean(), allowRemote: z.boolean() }),
      devices: z.array(z.object({
        id: z.string(), name: z.string(), target: z.enum(['device', 'remote']), os: z.string(), arch: z.string(), root: z.string().nullable(),
        ownerUserId: z.string().nullable(), ownerName: z.string().nullable(), mine: z.boolean(), canManage: z.boolean(),
        online: z.boolean(), paused: z.boolean(), pairedAt: z.coerce.date(), lastActiveAt: z.coerce.date().nullable(),
        sharedBotIds: z.array(z.string()), usedBy: z.array(z.string()),
        /** CLI trên máy; chỉ có với máy của chính người xem. */
        agents: z.array(z.object({ agent: AgentId, found: z.boolean(), version: z.string().nullable(), accountType: z.string().nullable(), planType: z.string().nullable() })),
      })),
    })),
    rename: oc.input(z.object({ computerId: z.string(), name: z.string().trim().min(1).max(100) })).output(z.object({ ok: z.literal(true) })),
    pause: oc.input(z.object({ computerId: z.string() })).output(z.object({ ok: z.literal(true) })),
    resume: oc.input(z.object({ computerId: z.string() })).output(z.object({ ok: z.literal(true) })),
    revoke: oc.input(z.object({ computerId: z.string() })).output(z.object({ ok: z.literal(true) })),
    setBotMachine: oc.input(z.object({ botId: z.string(), computerId: z.string().nullable(), offlineMode: z.enum(['wait', 'sandbox', 'fail']) })).output(z.object({ ok: z.literal(true) })),
    share: oc.input(z.object({ computerId: z.string(), botId: z.string(), on: z.boolean() })).output(z.object({ ok: z.literal(true) })),
    rules: oc.input(z.object({ computerId: z.string() })).output(z.array(z.object({
      id: z.string(), botId: z.string(), kind: z.enum(['command', 'dir', 'write', 'site']), pattern: z.string(), createdBy: z.string(), createdByName: z.string(), createdAt: z.coerce.date(),
    }))),
    deleteRule: oc.input(z.object({ ruleId: z.string() })).output(z.object({ ok: z.literal(true) })),
    approve: oc.input(z.object({
      botId: z.string(), computerId: z.string(), cardId: z.string(), decision: z.enum(['once', 'always', 'deny']),
      scope: z.enum(['command', 'dir', 'site']).optional(), pattern: z.string().max(2000).optional(),
    })).output(z.object({ ok: z.literal(true) })),
    spacePolicy: {
      get: oc.input(z.object({ spaceId: z.string() })).output(z.object({ allowDevice: z.boolean(), allowRemote: z.boolean(), canManage: z.boolean() })),
      set: oc.input(z.object({ spaceId: z.string(), allowDevice: z.boolean().optional(), allowRemote: z.boolean().optional() }))
        .output(z.object({ allowDevice: z.boolean(), allowRemote: z.boolean() })),
    },
    restart: oc.input(z.object({ computerId: z.string() })).output(z.object({ ok: z.literal(true) })),
    reset: oc.input(z.object({ computerId: z.string(), confirm: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  teach: {
    start: oc.input(z.object({ botId: z.string() })).output(z.object({ sessionId: z.string() })),
    note: oc.input(z.object({ sessionId: z.string(), text: z.string().trim().min(1).max(1000) })).output(z.object({ ok: z.literal(true) })),
    stop: oc.input(z.object({ sessionId: z.string() })).output(z.object({ ok: z.literal(true) })),
    discard: oc.input(z.object({ sessionId: z.string() })).output(z.object({ ok: z.literal(true) })),
    get: oc.input(z.object({ sessionId: z.string() })).output(z.object({
      sessionId: z.string(), botId: z.string(), state: z.enum(['recording', 'drafting', 'draft', 'trial', 'saved', 'discarded']),
      error: z.string().nullable(), draft: SkillDraft.nullable(), steps: z.array(TeachStep), trialRunId: z.string().nullable(),
    })),
    trial: oc.input(z.object({ sessionId: z.string(), inputs: z.record(z.string(), z.string().max(500)) })).output(z.object({ runId: z.string() })),
    save: oc.input(z.object({ sessionId: z.string(), draft: SkillDraft })).output(z.object({ skillId: z.string(), name: z.string() })),
  },
  skills: {
    /** NC23a: soạn nháp skill từ một tin bot (Model phụ; hỏng thì dự phòng). Chưa lưu: người dùng xem rồi mới lưu. */
    draftFromMessage: oc.input(z.object({ botId: z.string(), messageId: z.string() })).output(z.object({ draft: z.object({ name: z.string(), description: z.string(), body: z.string() }), source: z.enum(['helper', 'fallback']) })),
    /** Mọi skill (chưa lưu trữ) của người gọi, kèm phạm vi "Có hiệu lực ở". */
    list: oc.input(z.object({})).output(z.array(z.object({
      id: z.string(), name: z.string(), description: z.string(), source: SkillSource, sourceUrl: z.string().optional(),
      allSpaces: z.boolean(), spaceIds: z.array(z.string()),
      createdAt: z.coerce.date(), updatedAt: z.coerce.date(), bots: z.array(z.string()),
      /** Đề xuất lên công ty mới nhất của người gọi (đang chờ hay bị từ chối); null nếu không có. */
      promotion: PromotionView.nullable(),
      /** Quản trị đã tắt skill này. */
      disabled: z.boolean(),
      /** Tên plugin cài ra skill này; null nếu không phải skill plugin. */
      pluginName: z.string().nullable().optional(),
    }))),
    /** Skill công ty có hiệu lực với người gọi (RLS lọc phạm vi). */
    orgList: oc.input(z.object({})).output(z.array(OrgSkillView)),
    /** Nội dung skill công ty trong phạm vi của người gọi (đọc qua tenant: RLS + aris_org_key); ngoài phạm vi NOT_FOUND. */
    orgGet: oc.input(z.object({ id: z.string() })).output(z.object({ id: z.string(), name: z.string(), description: z.string(), body: z.string() })),
    /** Đề xuất skill cá nhân của mình lên công ty; đang chờ: CONFLICT; bị tắt: BAD_REQUEST; không phải của mình: NOT_FOUND. */
    propose: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Rút đề xuất đang chờ. */
    withdraw: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    get: oc.input(z.object({ id: z.string() })).output(z.object({ id: z.string(), name: z.string(), body: z.string(), bots: z.array(z.string()) })),
    /** Skill viết tay (nguồn manual) hoặc lấy từ GitHub (nguồn github, kèm sourceUrl); tên trùng skill của mình: CONFLICT. */
    create: oc.input(z.object({
      name: z.string().min(1).max(64), description: z.string().max(300), body: z.string().min(1).max(20_000),
      allSpaces: z.boolean(), spaceIds: z.array(z.string()).max(200),
      /** Tuỳ chọn: trang Skills không gán bot (bot tự chọn skill); giữ cho chỗ gọi khác. */
      botIds: z.array(z.string()).max(200).optional(),
      source: z.enum(['manual', 'github']).optional(),
      /** Bắt buộc khi source github: đường dẫn github.com đã xem trước. */
      sourceUrl: z.string().max(2000).optional(),
    }).refine((v) => v.source !== 'github' || !!v.sourceUrl, { message: 'Thiếu đường dẫn GitHub', path: ['sourceUrl'] })).output(z.object({ id: z.string() })),
    /** Xem trước skill từ một thư mục hoặc tệp SKILL.md công khai trên github.com: chỉ đọc chữ SKILL.md, chưa lưu. Lỗi: BAD_REQUEST có câu tiếng Việt. */
    githubPreview: oc.input(z.object({ url: z.string().min(1).max(2000) })).output(z.object({
      name: z.string(), description: z.string(), body: z.string(), sourceUrl: z.string(), note: z.string().optional(),
    })),
    update: oc.input(z.object({
      id: z.string(), name: z.string().max(64).optional(), description: z.string().max(300).optional(), body: z.string().min(1).max(20_000).optional(),
      allSpaces: z.boolean().optional(), spaceIds: z.array(z.string()).max(200).optional(),
    })).output(z.object({ ok: z.literal(true) })),
    /** Skill bot đang thấy (bảng chọn `/`), cho người nhắn được bot. */
    forBot: oc.input(z.object({ botId: z.string() })).output(z.array(z.object({ name: z.string(), description: z.string(), source: SkillSource.or(z.literal('builtin')) }))),
    /** Bộ skill Office có sẵn (trang Skills → Bộ Office). */
    builtin: oc.input(z.object({})).output(z.array(z.object({ name: z.string(), description: z.string(), body: z.string() }))),
    archive: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    assign: oc.input(z.object({ id: z.string(), botId: z.string() })).output(z.object({ ok: z.literal(true) })),
    unassign: oc.input(z.object({ id: z.string(), botId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /**
     * Hoàn tác một lần bot lưu skill (thẻ skill_saved), chỉ chủ skill; người khác NOT_FOUND. revision lấy từ thẻ: 0 → lưu trữ skill bot vừa tạo,
     * còn lại → khôi phục bản cũ đó. Skill đã đổi sau lần lưu: CONFLICT.
     */
    undoSave: oc.input(z.object({ skillId: z.string(), revision: z.number().int().min(0) })).output(z.object({ ok: z.literal(true) })),
  },
  runs: {
    /** GĐ 3: huỷ việc đang chờ ngân sách hay chờ model. Ai thấy thẻ thì huỷ được. */
    cancelParked: oc.input(z.object({ runId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Việc đang chờ model hồi phục: thử lại ngay, không đợi tới giờ. */
    retryParked: oc.input(z.object({ runId: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  approvals: {
    /** Chế độ của bot, mức tối thiểu của space và quyền: canEdit là quyền control trên bot. */
    get: oc.input(z.object({ botId: z.string() })).output(z.object({
      mode: ApprovalMode, spaceMin: ApprovalMode, spaceId: z.string(), spaceName: z.string(), canEdit: z.boolean(), canEditSpace: z.boolean(),
    })),
    setMode: oc.input(z.object({ botId: z.string(), mode: ApprovalMode })).output(z.object({ mode: ApprovalMode })),
    answer: oc.input(z.object({ botId: z.string(), cardId: z.string(), decision: z.enum(['once', 'always', 'deny', 'here', 'routine']), pattern: z.string().max(2000).optional(), edited: z.string().max(20_000).optional(), note: z.string().max(2000).optional() }))
      .output(z.object({ ok: z.literal(true) })),
    /** Người của chat riêng gửi thẻ `request_approval` cho người được nêu. */
    forward: oc.input(z.object({ botId: z.string(), cardId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Người duyệt thay của chính mình trong một space. */
    delegate: {
      get: oc.input(z.object({ spaceId: z.string() })).output(z.object({ delegate: ApprovalDelegateView.nullable(), members: z.array(z.object({ id: z.string(), name: z.string() })) })),
      set: oc.input(z.object({
        spaceId: z.string(), toUserId: z.string(), awayFrom: z.iso.date().nullable().optional(), awayUntil: z.iso.date().nullable().optional(),
        onReminder: z.boolean(), includeCritical: z.boolean(),
      }).refine((v) => !v.awayFrom === !v.awayUntil && (!v.awayFrom || v.awayFrom <= v.awayUntil!), { message: 'Cần đủ từ ngày, đến ngày và đúng thứ tự' })).output(z.object({ delegate: ApprovalDelegateView })),
      remove: oc.input(z.object({ spaceId: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
    rules: {
      list: oc.input(RuleTarget).output(z.object({ canEdit: z.boolean(), rules: z.array(ApprovalRule) })),
      add: oc.input(z.object({
        botId: z.string().optional(), spaceId: z.string().optional(), effect: z.enum(['allow', 'block']),
        tool: z.string().regex(/^(\*|[a-z][a-z0-9_]{0,63})$/, 'Tên tool không hợp lệ'), pattern: z.string().trim().max(2000).optional(),
      }).refine((v) => !!v.botId !== !!v.spaceId, { message: 'Cần botId hoặc spaceId' })).output(ApprovalRule),
      remove: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
    space: {
      get: oc.input(z.object({ spaceId: z.string() })).output(z.object({ minMode: ApprovalMode, spaceName: z.string(), canManage: z.boolean() })),
      set: oc.input(z.object({ spaceId: z.string(), minMode: ApprovalMode })).output(z.object({ minMode: ApprovalMode })),
    },
    /** Nhật ký quyết định duyệt của space, mới nhất trước, 50 dòng một trang. Quản trị space xem cả space, người khác chỉ bot mình sở hữu. */
    log: {
      list: oc.input(z.object({ spaceId: z.string(), botId: z.string().optional(), verdict: z.enum(['allow', 'deny', 'ask']).optional(), cursor: z.string().optional() }))
        .output(z.object({
          items: z.array(z.object({
            id: z.string(), at: z.date(), botId: z.string(), botName: z.string(), botMascot: z.string(), tool: z.string(),
            summary: z.string(), verdict: z.enum(['allow', 'deny', 'ask']), source: z.string(), reason: z.string().nullable(), decidedByName: z.string().nullable(),
            /** Người được duyệt thay (null: tự duyệt). */ decidedForName: z.string().nullable(), hasNote: z.boolean(),
          })),
          next: z.string().nullable(), bots: z.array(z.object({ id: z.string(), name: z.string(), mascot: z.string() })),
        })),
    },
  },
  human: {
    answer: oc.input(z.object({ botId: z.string(), cardId: z.string(), answer: z.union([z.string().trim().min(1).max(4000), z.array(z.string().trim().min(1).max(4000)).min(1).max(8)]) }))
      .output(z.object({ ok: z.literal(true) })),
  },
  secrets: {
    list: oc.input(z.object({ spaceId: z.string() })).output(z.object({ canManage: z.boolean(), items: z.array(SecretMeta) })),
    /** Thêm hoặc thay bí mật theo kiểu; gắn bot cần quyền control bot. */
    create: oc.input(SecretCreate).output(z.object({ id: z.string(), name: z.string() })),
    delete: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Xem giá trị: cần xác nhận lại danh tính trong 5 phút; thiếu thì PRECONDITION_FAILED kèm data.reauth. */
    reveal: oc.input(z.object({ id: z.string() })).output(z.object({ value: z.string(), fields: z.array(z.object({ label: z.string(), value: z.string() })).nullable() })),
    /** Trả lời thẻ xin bí mật: giá trị đi API → runtime, không vào chat. */
    provide: oc.input(z.object({ botId: z.string(), cardId: z.string(), save: z.boolean(), values: SecretValues })).output(z.object({ ok: z.literal(true) })),
    decline: oc.input(z.object({ botId: z.string(), cardId: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  apps: {
    /** Danh sách trang của một space (bỏ trang đã lưu trữ); totalViews cộng lượt xem các trang trong danh sách. */
    list: oc.input(z.object({ spaceId: z.string(), botId: z.string().optional(), q: z.string().max(200).optional(), filter: z.enum(['all', 'public', 'private', 'expired']).optional() }))
      .output(z.object({ items: z.array(AppPageZ), totalViews: z.number().int().nonnegative() })),
    /** Trang và tối đa 21 bản mới nhất (20 bản giữ lại và bản ghim). */
    get: oc.input(z.object({ pageId: z.string() })).output(z.object({ page: AppPageZ, versions: z.array(AppVersionZ) })),
    /** Khôi phục một bản cũ thành bản mới nhất (tạo bản mới). */
    restore: oc.input(z.object({ pageId: z.string(), n: z.number().int().positive() })).output(z.object({ version: z.number().int().positive() })),
    /** n = null: bỏ ghim. */
    pin: oc.input(z.object({ pageId: z.string(), n: z.number().int().positive().nullable() })).output(z.object({ ok: z.literal(true) })),
    /** public true bật (lần đầu sinh khoá), false thu hồi; password null xoá mật khẩu; expiresAt null bỏ hạn. */
    setShare: oc.input(z.object({
      pageId: z.string(), public: z.boolean().optional(),
      password: z.string().min(8, 'Mật khẩu tối thiểu 8 ký tự.').max(128, 'Mật khẩu tối đa 128 ký tự.').nullable().optional(),
      expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
      embedOrigins: z.array(z.string().max(300)).max(50).optional(),
    })).output(z.object({ page: AppPageZ })),
    /** Đổi khoá: link cũ hết dùng ngay. Chỉ với trang đang công khai. */
    rotateKey: oc.input(z.object({ pageId: z.string() })).output(z.object({ publicUrl: z.string() })),
    archive: oc.input(z.object({ pageId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** Trả lời thẻ app-public (NC8b): mật khẩu đi web → API (băm scrypt), không vào chat hay runtime. */
    answerPublic: oc.input(z.object({ cardId: z.string(), decision: z.enum(['approved', 'denied']), password: z.string().min(8, 'Mật khẩu tối thiểu 8 ký tự.').max(128, 'Mật khẩu tối đa 128 ký tự.').optional() }))
      .output(z.object({ ok: z.literal(true) })),
    /**
     * NC25b: người xem bấm Chạy trên hộp xác nhận của khung Aris. Chạy dưới người bật workflow, nhiễm; `requestId` chống chạy hai lần.
     * Lỗi: data.code (mã cho trang, xem APP_CALL_CODES), không lời chi tiết. `output` chỉ khi workflow cho trang đọc kết quả và lần chạy xong trong 30 giây.
     */
    runWorkflow: oc.input(AppRunInputZ).output(AppRunOutputZ),
    /** NC25b: workflow gắn vào trang. Đọc: thành viên space thấy trang. Gắn, bỏ gắn: chủ bot của trang hoặc quản trị space (bot không tự gắn). */
    workflows: {
      list: oc.input(z.object({ pageId: z.string() })).output(AppWorkflowsZ),
      link: oc.input(z.object({ pageId: z.string(), workflowId: z.string(), key: AppLinkKeyZ })).output(z.object({ ok: z.literal(true) })),
      unlink: oc.input(z.object({ pageId: z.string(), workflowId: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
  },
  tables: {
    /** GĐ 4: việc nền của issue. */
    work: {
      /** `title`, `description`: đoạn chữ người giao đã đọc và xác nhận trong hộp thoại. */
      start: oc.input(z.object({ tableId: z.string(), rowId: z.string(), botId: z.string(), title: z.string().trim().min(1).max(ISSUE_WORK_LIMITS.titleChars), description: z.string().max(ISSUE_WORK_LIMITS.descriptionChars) }))
        .output(z.object({ id: z.string(), threadId: z.string() })),
      /** Mới nhất trước; `threadId` chỉ có ở việc của người gọi, `result` riêng tư chỉ người giao thấy. Không nêu `rowIds` (cả bảng) thì không kèm `result`. */
      list: oc.input(z.object({ tableId: z.string(), rowIds: z.array(z.string()).max(500).optional() })).output(z.array(IssueWorkViewZ)),
      stop: oc.input(z.object({ workId: z.string() })).output(z.object({ ok: z.literal(true) })),
      rerun: oc.input(z.object({ workId: z.string() })).output(z.object({ id: z.string(), threadId: z.string() })),
      publish: oc.input(z.object({ workId: z.string() })).output(z.object({ ok: z.literal(true) })),
    },
    list: oc.input(z.object({ spaceId: z.string(), archived: z.boolean().optional() })).output(z.array(TableSummaryZ)),
    get: oc.input(z.object({ tableId: z.string() })).output(TableDetailZ),
    create: oc.input(z.object({ spaceId: z.string(), name: z.string(), description: z.string().max(500).nullable().optional(), columns: z.array(ColumnZ).optional(), template: z.literal('issues').optional() })
      .refine((v) => !(v.template && v.columns), 'Tạo từ mẫu thì không gửi kèm cột.')).output(z.object({ id: z.string(), viewId: z.string() })),
    update: oc.input(z.object({ tableId: z.string(), name: z.string().optional(), description: z.string().max(500).nullable().optional() })).output(z.object({ ok: z.literal(true) })),
    archive: oc.input(z.object({ tableId: z.string() })).output(z.object({ ok: z.literal(true) })),
    restore: oc.input(z.object({ tableId: z.string() })).output(z.object({ ok: z.literal(true) })),
    delete: oc.input(z.object({ tableId: z.string(), confirmName: z.string() })).output(z.object({ ok: z.literal(true) })),
    members: oc.input(z.object({ spaceId: z.string() })).output(z.array(TableMemberZ)),
    /** Tên, kiểu, cỡ của các tệp trong ô bảng (không kèm nội dung). Mã không thuộc bảng thì không có trong kết quả. */
    files: oc.input(z.object({ tableId: z.string(), ids: z.array(z.string()).max(200) })).output(z.array(z.object({ id: z.string(), name: z.string(), mime: z.string(), size: z.number().int() }))),
    /** `templateMap`: bỏ trống thì giữ, null thì bỏ mẫu Issues. */
    columns: { save: oc.input(z.object({ tableId: z.string(), expectedRev: z.number().int(), columns: z.array(ColumnZ), templateMap: IssueTemplateMapZ.nullable().optional() })).output(z.object({ schemaRev: z.number().int(), columns: z.array(ColumnZ) })) },
    rows: {
      query: oc.input(z.object({ tableId: z.string(), query: TableQueryZ })).output(RowPageZ),
      get: oc.input(z.object({ tableId: z.string(), rowId: z.string() })).output(RowZ),
      create: oc.input(z.object({ tableId: z.string(), values: z.record(z.string(), z.unknown()), after: z.string().nullable().optional() })).output(RowZ),
      update: oc.input(z.object({ tableId: z.string(), rowId: z.string(), expectedRevision: z.number().int(), values: z.record(z.string(), z.unknown()) })).output(RowZ),
      move: oc.input(z.object({ tableId: z.string(), rowId: z.string(), expectedRevision: z.number().int(), before: z.string().nullable().optional(), after: z.string().nullable().optional(), set: z.record(z.string(), z.unknown()).optional() })).output(RowZ),
      delete: oc.input(z.object({ tableId: z.string(), rowIds: z.array(z.string()).min(1).max(200) })).output(z.object({ deleted: z.number().int() })),
      restore: oc.input(z.object({ tableId: z.string(), historyId: z.string() })).output(z.object({ rowId: z.string() })),
    },
    views: {
      create: oc.input(z.object({ tableId: z.string(), name: z.string(), kind: ViewKindZ, config: ViewConfigZ })).output(z.object({ id: z.string() })),
      update: oc.input(z.object({ viewId: z.string(), name: z.string().optional(), config: ViewConfigZ.optional() })).output(z.object({ ok: z.literal(true) })),
      delete: oc.input(z.object({ viewId: z.string() })).output(z.object({ ok: z.literal(true) })),
      reorder: oc.input(z.object({ tableId: z.string(), ids: z.array(z.string()) })).output(z.object({ ok: z.literal(true) })),
    },
    history: { list: oc.input(z.object({ tableId: z.string(), rowId: z.string().optional(), before: z.string().optional() })).output(z.object({ items: z.array(HistoryItemZ), next: z.string().nullable() })) },
    csv: {
      preview: oc.input(z.object({ fileBase64: z.string().max(7_000_000) })).output(z.object({ encoding: z.string(), delimiter: z.string(), header: z.array(z.string()), sample: z.array(z.array(z.string())), rowCount: z.number().int(), guesses: z.array(z.object({ name: z.string(), type: z.enum(['text', 'number', 'date', 'select']), withTime: z.boolean().optional() })) })),
      import: oc.input(z.object({
        fileBase64: z.string().max(7_000_000), fileName: z.string().max(200),
        target: z.union([z.object({ kind: z.literal('new'), spaceId: z.string(), name: z.string() }), z.object({ kind: z.literal('existing'), tableId: z.string() })]),
        mapping: z.array(z.object({ source: z.number().int(), skip: z.boolean().optional(), type: z.enum(['text', 'number', 'date', 'select']).optional(), withTime: z.boolean().optional(), columnId: z.string().optional() })),
      })).output(z.union([z.object({ ok: z.literal(true), tableId: z.string(), rows: z.number().int() }), z.object({ ok: z.literal(false), errors: z.array(z.object({ line: z.number().int(), column: z.string(), message: z.string() })) })])),
      export: oc.input(z.object({ tableId: z.string(), viewId: z.string() })).output(z.object({ fileName: z.string(), csv: z.string() })),
    },
  },
  botMessages: {
    /** Chuỗi tin giữa các bot theo thứ tự, chỉ gồm tin do lượt người xem đọc được viết ra; người ngoài space nhận danh sách rỗng. */
    chain: oc.input(z.object({ chainId: z.string() })).output(z.object({ items: z.array(z.object({
      id: z.string(), hop: z.number().int(), kind: z.enum(['ask', 'reply', 'stopped', 'handoff']),
      from: z.object({ id: z.string(), name: z.string(), mascot: z.string() }), to: z.object({ id: z.string(), name: z.string(), mascot: z.string() }),
      /** text và result chỉ là phần đầu (tối đa vài nghìn ký tự); độ dài thật nằm ở textLength và resultLength. */
      text: z.string(), textLength: z.number().int().optional(), result: z.string().nullable(), resultLength: z.number().int().nullable().optional(), createdAt: z.coerce.date(), finishedAt: z.coerce.date().nullable(),
    })) })),
    /** Tiến độ các việc một lượt đã giao cho bot khác; người ngoài space hay không thấy lượt thì nhận danh sách rỗng. */
    team: oc.input(z.object({ fromRunId: z.string() })).output(z.object({ chainId: z.string().nullable(), items: z.array(z.object({
      id: z.string(), botId: z.string(), name: z.string(), mascot: z.string(), state: z.enum(['working', 'needs_you', 'done', 'failed']),
      summary: z.string(), startedAt: z.coerce.date(), finishedAt: z.coerce.date().nullable(), waitingKind: z.string().nullable(),
    })) })),
  },
  /** NC6: Kho kiến thức. Bộ space: thành viên space sửa; bộ công ty: mọi người trong phạm vi xem, chỉ quản trị sửa nguồn. */
  kb: {
    status: oc.input(z.object({})).output(z.object({ embedding: z.boolean(), isAdmin: z.boolean() })),
    list: oc.input(z.object({ spaceId: z.string() })).output(z.array(KbCollectionV)),
    create: oc.input(z.object({ spaceId: z.string(), name: z.string().min(1).max(120), description: z.string().max(500).optional(), forGuests: z.boolean().optional(), showSourcesToGuests: z.boolean().optional() })).output(z.object({ id: z.string() })),
    update: oc.input(z.object({ id: z.string(), name: z.string().min(1).max(120).optional(), description: z.string().max(500).optional(), forGuests: z.boolean().optional(), showSourcesToGuests: z.boolean().optional() })).output(z.object({ ok: z.literal(true) })),
    archive: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    sources: oc.input(z.object({ collectionId: z.string() })).output(z.array(KbSourceV)),
    addUrl: oc.input(z.object({ collectionId: z.string(), url: z.string().max(2000) })).output(z.object({ id: z.string() })),
    addNote: oc.input(z.object({ collectionId: z.string(), title: z.string().max(200), body: z.string().max(200_000) })).output(z.object({ id: z.string() })),
    note: oc.input(z.object({ id: z.string() })).output(z.object({ title: z.string(), body: z.string() })),
    updateNote: oc.input(z.object({ id: z.string(), title: z.string().max(200).optional(), body: z.string().max(200_000).optional() })).output(z.object({ ok: z.literal(true) })),
    renameSource: oc.input(z.object({ id: z.string(), title: z.string().min(1).max(200) })).output(z.object({ ok: z.literal(true) })),
    deleteSource: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    retrySource: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    chunks: oc.input(z.object({ sourceId: z.string(), offset: z.number().int().min(0).optional() })).output(z.object({ total: z.number(), items: z.array(z.object({ id: z.string(), ord: z.number(), loc: KbLoc, text: z.string() })) })),
    chunk: oc.input(z.object({ chunkId: z.string() })).output(KbChunkV),
    /** reranked: true/false khi công ty bật xếp hạng lại (đã xếp được hay không); null khi tắt. sources: một phần tên tài liệu; updatedAfter: YYYY-MM-DD. */
    trySearch: oc.input(z.object({ spaceId: z.string(), query: z.string().min(1).max(1000), collectionId: z.string().optional(), sources: z.array(z.string()).max(5).optional(), updatedAfter: z.string().optional() })).output(z.object({ hits: z.array(KbHitV), reranked: z.boolean().nullable() })),
    /** NC6d: dữ kiện bắt buộc của bộ (bộ space: thành viên; bộ công ty: chỉ quản trị sửa) và hàng chờ kiểm độ phủ. */
    facts: {
      list: oc.input(z.object({ collectionId: z.string() })).output(z.array(KbFactV)),
      add: oc.input(z.object({ collectionId: z.string(), items: z.array(KbFactItemZ).max(200) })).output(z.object({ ids: z.array(z.string()) })),
      update: oc.input(KbFactPatchZ).output(z.object({ ok: z.literal(true) })),
      delete: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
      check: oc.input(z.object({ collectionId: z.string(), ids: z.array(z.string()).max(200).optional() })).output(z.object({ queued: z.number() })),
    },
    /** NC6d: lỗ hổng tri thức. Thành viên space (RLS); thêm vào bộ cần quyền ghi bộ đích. */
    gaps: {
      list: oc.input(z.object({ spaceId: z.string(), collectionId: z.string().optional(), status: z.enum(['open', 'dismissed', 'covered']).optional(), createdSince: z.string().datetime().optional(), limit: z.number().int().min(1).max(500).optional() })).output(z.object({ topics: z.array(KbGapTopicV), ungrouped: z.number(), helperReady: z.boolean() })),
      get: oc.input(z.object({ id: z.string() })).output(KbGapDetailV),
      rename: oc.input(z.object({ id: z.string(), title: z.string().min(1).max(200) })).output(z.object({ ok: z.literal(true) })),
      setStatus: oc.input(z.object({ id: z.string(), status: z.enum(['open', 'dismissed']) })).output(z.object({ ok: z.literal(true) })),
      draft: oc.input(z.object({ id: z.string() })).output(z.object({ queued: z.boolean() })),
      saveDraft: oc.input(z.object({ id: z.string(), title: z.string().max(200), body: z.string().max(20_000) })).output(z.object({ ok: z.literal(true) })),
      /** CONFLICT kèm data.personal: còn số hay email chưa xác nhận (gửi lại với confirmPersonal). */
      addToCollection: oc.input(z.object({ id: z.string(), collectionId: z.string(), title: z.string().max(200), body: z.string().max(20_000), confirmPersonal: z.boolean().optional() })).output(z.object({ sourceId: z.string() })),
      group: oc.input(z.object({ spaceId: z.string() })).output(z.object({ grouped: z.number() })),
    },
    /** NC6c: đồng bộ định kỳ (Drive, GitHub, website) vào bộ tài liệu. */
    syncs: {
      driveStatus: oc.input(z.object({})).output(KbDriveStatusV),
      list: oc.input(z.object({ collectionId: z.string() })).output(z.array(KbSyncV)),
      probe: oc.input(KbSyncDraft).output(z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), title: z.string(), count: z.number(), skipped: z.number(), failed: z.number(), note: z.string().optional() }), z.object({ ok: z.literal(false), message: z.string() })])),
      create: oc.input(KbSyncDraft.extend({ schedule: KbSyncScheduleV, title: z.string().max(200).optional() })).output(z.object({ id: z.string() })),
      update: oc.input(z.object({ id: z.string(), title: z.string().max(200).optional(), schedule: KbSyncScheduleV.optional(), link: z.string().max(2000).optional(), config: KbSyncConfigDraft.optional(), token: z.string().max(500).optional(), clearToken: z.boolean().optional() })).output(z.object({ ok: z.literal(true) })),
      pause: oc.input(z.object({ id: z.string(), paused: z.boolean() })).output(z.object({ ok: z.literal(true) })),
      runNow: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
      takeOver: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
      delete: oc.input(z.object({ id: z.string(), keepSources: z.boolean().default(false) })).output(z.object({ ok: z.literal(true) })),
      runs: oc.input(z.object({ id: z.string() })).output(z.array(KbSyncRunV)),
    },
    /** NC6b: Thủ thư. Bộ space: thành viên space thao tác (bật/tắt, người phụ trách: người tạo bộ, người phụ trách, chủ space); bộ công ty: chỉ quản trị ghi. */
    librarian: {
      get: oc.input(z.object({ collectionId: z.string() })).output(LibStateV),
      set: oc.input(z.object({ collectionId: z.string(), enabled: z.boolean().optional(), stewards: z.array(z.string()).max(50).optional() })).output(LibStateV),
      runNow: oc.input(z.object({ collectionId: z.string() })).output(z.object({ ok: z.literal(true) })),
      restoreTopic: oc.input(z.object({ collectionId: z.string(), topicKey: z.string().max(100) })).output(z.object({ ok: z.literal(true) })),
      pages: oc.input(z.object({ collectionId: z.string() })).output(z.array(PageListItemV)),
      page: oc.input(z.object({ sourceId: z.string() })).output(PageViewV),
      editPage: oc.input(z.object({ sourceId: z.string(), title: z.string().min(1).max(200).optional(), body: z.string().max(200_000), baseRevision: z.number().int(), note: z.string().max(200).optional() })).output(z.object({ revision: z.number() })),
      releasePage: oc.input(z.object({ sourceId: z.string() })).output(z.object({ ok: z.literal(true) })),
      deletePage: oc.input(z.object({ sourceId: z.string() })).output(z.object({ ok: z.literal(true) })),
      revisions: oc.input(z.object({ sourceId: z.string() })).output(z.array(RevisionItemV)),
      revision: oc.input(z.object({ id: z.string() })).output(RevisionV),
      restoreRevision: oc.input(z.object({ id: z.string() })).output(z.object({ revision: z.number() })),
      proposals: oc.input(z.object({ collectionId: z.string() })).output(z.array(ProposalItemV)),
      proposal: oc.input(z.object({ id: z.string() })).output(ProposalV),
      decide: oc.input(z.object({ id: z.string(), accept: z.boolean(), confirmChanged: z.boolean().optional() })).output(z.object({ status: z.enum(['accepted', 'rejected']), revision: z.number().optional() })),
      issues: oc.input(z.object({ collectionId: z.string(), status: z.enum(['open', 'dismissed']).optional() })).output(z.array(IssueV)),
      dismissIssue: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
      reviews: oc.input(z.object({ collectionId: z.string() })).output(z.array(ReviewItemV)),
      review: oc.input(z.object({ id: z.string() })).output(ReviewV),
    },
  },
  routines: {
    /** Routine của một bot, hoặc của cả space. canAdd: có quyền control trên bot (chỉ khi lọc theo bot). */
    list: oc.input(z.object({ botId: z.string().optional(), spaceId: z.string().optional() }).refine((v) => !!v.botId !== !!v.spaceId, { message: 'Cần botId hoặc spaceId' }))
      .output(z.object({ canAdd: z.boolean(), items: z.array(RoutineItem) })),
    get: oc.input(z.object({ id: z.string() })).output(RoutineDetail),
    create: oc.input(z.object({ botId: z.string(), ...RoutineFields, notify: RoutineFields.notify.optional(), model: RoutineFields.model.optional(), timezone: RoutineFields.timezone.optional() })).output(RoutineSaved),
    update: oc.input(z.object({ id: z.string(), name: RoutineFields.name.optional(), instruction: RoutineFields.instruction.optional(), trigger: z.unknown().optional(), notify: RoutineFields.notify.optional(), model: RoutineFields.model.optional(), timezone: RoutineFields.timezone.optional() })).output(RoutineSaved),
    delete: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    setEnabled: oc.input(z.object({ id: z.string(), enabled: z.boolean() })).output(RoutineDetail),
    runNow: oc.input(z.object({ id: z.string() })).output(z.object({ routineRunId: z.string() })),
    /** Lịch sử chạy, mới nhất trước; before là scheduledFor cuối của trang trước. messageId là tin routine của lượt. */
    runs: oc.input(z.object({ id: z.string(), before: z.coerce.date().optional(), limit: z.number().int().min(1).max(100).optional() })).output(z.object({
      total: z.number().int(),
      items: z.array(z.object({
        id: z.string(), scheduledFor: z.coerce.date(), startedAt: z.coerce.date().nullable(), status: RoutineRunStatus, trigger: RoutineRunTrigger,
        missedCount: z.number().int(), note: z.string().nullable(), messageId: z.string().nullable(),
      })),
    })),
    /** Key webhook hoặc secret GitHub mới; chỉ trả ở lần này, key cũ hết hiệu lực ngay. */
    rotateKey: oc.input(z.object({ id: z.string() })).output(z.object({ key: z.string() })),
    /** Mô tả và 5 lần chạy tới của trigger đang sửa. */
    preview: oc.input(z.object({ trigger: z.unknown(), timezone: z.string().max(100).optional() })).output(z.object({ describe: z.string(), timezone: z.string(), runs: z.array(z.coerce.date()) })),
    /** Quyền đã duyệt trước ("Luôn trong routine này"). `epoch`: bản chỉ dẫn và lịch đang xem. */
    permits: {
      list: oc.input(z.object({ routineId: z.string() })).output(z.object({
        epoch: z.number().int(), canManage: z.boolean(),
        items: z.array(z.object({ id: z.string(), tool: z.string(), label: z.string(), createdByName: z.string(), createdAt: z.coerce.date(), suspended: z.boolean(), lastUsedAt: z.coerce.date().nullable(), canRemove: z.boolean(), canReapprove: z.boolean() })),
      })),
      remove: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
      reapprove: oc.input(z.object({ routineId: z.string(), epoch: z.number().int(), ids: z.array(z.string()).min(1).max(20) })).output(z.object({ count: z.number().int() })),
    },
  },
  connections: {
    /** composioReady: công ty đã có khoá Composio (không có thì web hiện câu nhờ quản trị thêm khoá thay cho danh mục). */
    /** apiSources: nguồn API (OpenAPI, GraphQL) của mình và của công ty trong phạm vi; canInstall: được tự thêm nguồn API, cài plugin (member_install). */
    list: oc.input(z.object({})).output(z.object({ mine: z.array(ConnectionView), available: z.array(ConnectorView), canAddMcp: z.boolean(), composioReady: z.boolean(), apiSources: z.array(ApiSourceRow), canInstall: z.boolean() })),
    /** Danh mục app Composio; công ty chưa có khoá thì rỗng. */
    composioApps: oc.input(z.object({ q: z.string().trim().max(100).optional() })).output(z.array(ComposioAppView)),
    /** Liên kết nối của Composio cho người gọi (mở trong cửa sổ đăng nhập); Composio chuyển về /api/connect/composio/callback. */
    connectComposio: oc.input(z.object({ app: z.string().trim().min(1).max(64) })).output(z.object({ redirectUrl: z.string() })),
    /** Xoá kết nối của mình; thu hồi phía nhà cung cấp nếu có, lỗi thu hồi không chặn. */
    disconnect: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    refreshTools: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true), note: z.string().optional() })),
    /** Thử máy chủ MCP (không ghi gì, không đăng ký client): kết quả cho hộp thêm máy chủ. */
    probeMcp: oc.input(z.object({ url: z.string().trim().max(2000) })).output(McpProbe),
    /**
     * Thử rồi thêm máy chủ MCP: cần đăng nhập thì khám phá máy chủ uỷ quyền và đăng ký client động; không cần thì nối thẳng.
     * clientId/clientSecret: chỉ quản trị, cho máy chủ không cho đăng ký client động. Secret chỉ ghi, không đọc lại được.
     * apiKey: máy chủ đăng nhập bằng khoá API (headerName trống hay "Authorization" là Bearer). Thử thật bằng khoá trước khi lưu;
     * khoá thành kết nối của người thêm. Khoá chỉ ghi.
     */
    addMcp: oc.input(z.object({
      label: z.string().trim().min(1).max(80), url: z.string().trim().max(2000),
      clientId: z.string().trim().min(1).max(300).optional(), clientSecret: z.string().min(1).max(500).optional(),
      apiKey: z.string().min(1).max(4000).optional(), headerName: z.string().max(100).optional(),
    })).output(ConnectorView.extend({ probe: McpProbe })),
    /** Nối (hay nối lại) máy chủ MCP dùng khoá API bằng khoá của chính người gọi. Khoá sai thì không lưu gì; khoá chỉ ghi. */
    setMcpKey: oc.input(z.object({ connectorId: z.string(), apiKey: z.string().min(1).max(4000) })).output(z.object({ ok: z.literal(true) })),
    botList: oc.input(z.object({ botId: z.string() })).output(z.object({ canEdit: z.boolean(), items: z.array(BotConnectionItem) })),
    /** Người của thẻ "Nối …" bấm Không nối: lượt đang chờ nhận "chưa nối" và thẻ đóng. */
    declineConnect: oc.input(z.object({ botId: z.string(), cardId: z.string() })).output(z.object({ ok: z.literal(true) })),
    /** connectionId null: bỏ kết nối dùng chung. */
    setBotShared: oc.input(z.object({ botId: z.string(), connectorId: z.string(), connectionId: z.string().nullable() })).output(z.object({ ok: z.literal(true) })),
    /** Kết nối chung của công ty mở cho người gọi (khớp phạm vi) và quy định app của công ty. */
    company: oc.input(z.object({})).output(z.object({
      shared: z.array(z.object({ id: z.string(), kind: ConnectorKind, label: z.string(), account: z.string(), permissions: z.array(Perm), scopeText: z.string() })),
      policies: z.array(PolicyView),
    })),
  },
  /** Nguồn API (OpenAPI, GraphQL) của GĐ 5E: thêm, xem trước, khoá, nạp lại, sửa thao tác, gỡ. member_install và quyền chủ kiểm ở server. */
  sources: {
    preview: oc.input(SourceInputZ).output(SourcePreview),
    save: oc.input(SourceSaveZ).output(z.object({ connectorId: z.string() })),
    get: oc.input(z.object({ connectorId: z.string() })).output(SourceDetail),
    /** Khoá chỉ ghi, không đọc lại; trả gợi ý '•••• ab12'. */
    setKey: oc.input(z.object({ connectorId: z.string(), key: z.string().min(1).max(4000) })).output(z.object({ keyHint: z.string() })),
    /** Xoá khoá của chính người gọi với nguồn (kết nối và gán bot dùng chung theo kết nối đó). */
    clearKey: oc.input(z.object({ connectorId: z.string() })).output(z.object({ ok: z.literal(true) })),
    setOperations: oc.input(z.object({ connectorId: z.string(), enabled: z.array(z.string().max(80)).max(200) })).output(z.object({ ok: z.literal(true) })),
    /** Địa chỉ gốc đổi thì không ghi gì, trả baseUrlChanged; gọi lại với acceptBaseUrl để nhận địa chỉ mới. */
    reload: oc.input(z.object({ connectorId: z.string(), acceptBaseUrl: z.boolean().optional() }))
      .output(z.object({ changed: z.boolean(), added: z.number().int(), removed: z.number().int(), baseUrlChanged: z.object({ from: z.string(), to: z.string() }).nullable() })),
    remove: oc.input(z.object({ connectorId: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  /** Plugin GitHub (GĐ 5E): xem trước, cài ghim commit, kiểm bản mới, cập nhật, gỡ, nhân bản skill để sửa. member_install và quyền chủ kiểm ở server. */
  plugins: {
    preview: oc.input(z.object({ url: z.string().trim().min(1).max(500), pick: z.string().max(300).nullable().optional() })).output(PluginPreview),
    install: oc.input(z.object({ url: z.string().trim().min(1).max(500), pick: z.string().max(300).nullable().optional(), commitSha: PluginSha })).output(z.object({ id: z.string() })),
    list: oc.input(z.object({})).output(z.array(PluginRow)),
    get: oc.input(z.object({ id: z.string() })).output(PluginDetail),
    check: oc.input(z.object({ id: z.string() })).output(PluginDiff),
    update: oc.input(z.object({ id: z.string(), commitSha: PluginSha })).output(z.object({ ok: z.literal(true) })),
    uninstall: oc.input(z.object({ id: z.string() })).output(z.object({ ok: z.literal(true) })),
    cloneSkill: oc.input(z.object({ skillId: z.string() })).output(z.object({ id: z.string(), name: z.string() })),
  },
  /** Đề xuất plugin, nguồn cá nhân lên công ty (GĐ 5E, R19). */
  promotions: {
    /** Đề xuất plugin hay nguồn (API, MCP) cá nhân của mình lên công ty; đang chờ: CONFLICT; nguồn thuộc plugin: BAD_REQUEST; không phải của mình: NOT_FOUND. */
    propose: oc.input(z.object({ targetKind: z.enum(['plugin', 'connector']), targetId: z.string() })).output(z.object({ ok: z.literal(true) })),
    withdraw: oc.input(z.object({ targetKind: z.enum(['plugin', 'connector']), targetId: z.string() })).output(z.object({ ok: z.literal(true) })),
  },
  /** Ngăn bot → Skills và Kết nối (GĐ 5D). Ghi: chủ bot hoặc quản trị space. */
  botCaps: {
    skills: oc.input(z.object({ botId: z.string() })).output(BotSkillsView),
    skillChoices: oc.input(z.object({ botId: z.string() })).output(z.object({ org: z.array(SkillChoice), mine: z.array(SkillChoice) })),
    /** Lưu một lần bảng chọn Gán skill: danh sách đầy đủ skill được gán (bắt buộc bị bỏ qua). */
    setSkills: oc.input(z.object({ botId: z.string(), skillIds: z.array(z.string()).max(200) })).output(BotSkillsView),
    /** Bật khi chưa gán gì: PRECONDITION_FAILED. */
    setSkillsOnly: oc.input(z.object({ botId: z.string(), on: z.boolean() })).output(BotSkillsView),
    connections: oc.input(z.object({ botId: z.string() })).output(BotConnsView),
    connectionChoices: oc.input(z.object({ botId: z.string() })).output(z.array(ConnChoiceGroup)),
    /** Lưu một lần bảng chọn Gán kết nối; connectionId null = Không gán. */
    setConnections: oc.input(z.object({ botId: z.string(), picks: z.array(z.object({ connectorId: z.string(), connectionId: z.string().nullable() })).max(100) })).output(BotConnsView),
    setConnectionsOnly: oc.input(z.object({ botId: z.string(), on: z.boolean() })).output(BotConnsView),
  },
  orgConnect: {
    get: oc.input(z.object({})).output(OrgConnect),
    /** Trường bỏ trống giữ nguyên; null xoá. Bí mật chỉ ghi, không đọc lại được. */
    set: oc.input(z.object({
      googleClientId: z.string().trim().min(1).max(300).nullable().optional(), googleClientSecret: z.string().min(1).max(500).nullable().optional(),
      composioKey: z.string().min(1).max(500).nullable().optional(), allowMemberMcp: z.boolean().optional(),
    })).output(OrgConnect),
    /** Gỡ máy chủ MCP của công ty: nguồn lưu trữ, bot không dùng được nữa. */
    removeServer: oc.input(z.object({ id: z.string() })).output(OrgConnect),
  },
  /** Tìm kiếm web của công ty (chỉ quản trị). */
  orgSearch: {
    get: oc.input(z.object({})).output(OrgSearch),
    /** key null: xoá. Khoá được thử với nhà cung cấp: sai thì BAD_REQUEST và không lưu. Chỉ ghi, không đọc lại được. */
    setKey: oc.input(z.object({ source: z.enum(['brave', 'tavily']), key: z.string().trim().min(1).max(500).nullable() })).output(OrgSearch),
    setChain: oc.input(z.object({ chain: SearchChain })).output(OrgSearch),
  },
  auth: {
    /** Xác nhận lại bằng mật khẩu cho phiên hiện tại (passkey đi đường đăng nhập passkey). */
    reauth: oc.input(z.object({ password: z.string().min(1).max(200) })).output(z.object({ ok: z.literal(true) })),
  },
  /** Trang quản trị /admin (owner, admin). */
  admin: adminContract,

}

export type Contract = typeof contract
