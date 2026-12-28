import { oc } from '@orpc/contract'
import { z } from 'zod'
import { MODULE_KEYS } from './modules.ts'
import { RatingDays, RatingFilter, RatingRow, RatingSummary } from './ratings.ts'
import { NOTIFICATION_CHANNELS } from './notification-types.ts'
import { KbCollectionV, KbFactItemZ, KbFactPatchZ, KbFactV, KbGapDetailV, KbGapTopicV, ConnectorKind, Perm, PluginPreview, Role, SkillSource, SourceSaveZ, VoiceChoice } from './models.ts'

/** Phạm vi skill công ty: toàn công ty, hoặc các space và phòng ban được tích. Để trống hết thì máy chủ hiểu là Toàn công ty. */
export const OrgScopeZ = z.object({ all: z.boolean(), spaceIds: z.array(z.string()).max(200), departmentIds: z.array(z.string()).max(200) })
/** Một dòng nhật ký quản trị đã dựng tên người làm và tên đối tượng. */
export const AuditItem = z.object({ id: z.string(), at: z.coerce.date(), actorName: z.string(), action: z.string(), targetKind: z.string(), targetName: z.string() })

const KbEmbeddingView = z.object({ ref: z.string().nullable(), options: z.array(z.object({ ref: z.string(), label: z.string() })), chunks: z.number(), rerank: z.boolean(), helperModel: z.string().nullable() })
const Ok = z.object({ ok: z.literal(true) })
const Money = z.object({ currency: z.enum(['USD', 'VND']), vndPerUsd: z.number().nullable() })
const Cap = z.number().nullable()
const BudgetOverview = z.object({
  money: Money,
  org: z.object({ spentUsd: z.number(), limitUsd: Cap }),
  userDefault: Cap,
  people: z.array(z.object({ userId: z.string(), name: z.string(), departments: z.array(z.string()), spentUsd: z.number(), limitUsd: Cap, kind: z.enum(['own', 'default', 'unlimited', 'none']), share: Cap })),
  departments: z.array(z.object({ id: z.string(), name: z.string(), members: z.number(), spentUsd: z.number(), limitUsd: Cap, share: Cap })),
  bots: z.array(z.object({ id: z.string(), name: z.string(), ownerName: z.string(), spentUsd: z.number(), limitUsd: Cap, share: Cap })),
  nudge: z.boolean(),
})
const PriceList = z.object({
  asOf: z.string(),
  rows: z.array(z.object({ model: z.string(), credentialId: z.string().nullable(), credentialLabel: z.string().nullable(), input: Cap, output: Cap, cacheRead: Cap, cacheWrite: Cap, source: z.enum(['company', 'builtin', 'none']), calls90d: z.number() })),
  voice: z.array(z.object({ kind: z.string(), perThousandChars: Cap, perMinute: Cap, source: z.enum(['company', 'builtin', 'none']) })),
})
const Mini = z.object({ id: z.string(), name: z.string(), mascot: z.string() })
const ConnStatus = z.enum(['ok', 'needs_reauth', 'revoked'])
const Sha = z.string().regex(/^[0-9a-f]{40}$/)
/** mcp: máy chủ MCP của công ty không thuộc plugin (thêm ở Kết nối của công ty hay được duyệt lên). */
const ItemKind = z.enum(['plugin', 'openapi', 'graphql', 'mcp'])
/** Chính sách một app của công ty. Chặn thì hai cờ kia bị bỏ qua. */
export const PolicyRow = z.object({ appKey: z.string(), label: z.string(), kind: ConnectorKind, blocked: z.boolean(), companyOnly: z.boolean(), noMemberConnect: z.boolean() })
export const PeopleSkillRow = z.object({ id: z.string(), name: z.string(), ownerId: z.string(), ownerName: z.string(), ownerKind: z.enum(['user', 'org']), source: SkillSource, scopeText: z.string(), mandatory: z.boolean(), disabled: z.boolean(), pending: z.boolean(), bots: z.array(Mini) })
/** Không có trường token nào; account là nhãn tài khoản (email) như ở Cài đặt → Kết nối. */
export const PeopleConnRow = z.object({ id: z.string(), ownerId: z.string(), ownerName: z.string(), kind: ConnectorKind, label: z.string(), appKey: z.string(), account: z.string(), status: ConnStatus, disabled: z.boolean(), shared: z.boolean(), note: z.string().nullable() })
/** Bot tự nhớ của công ty: helperUsable false khi khoá của model phụ đã xoá hay hỏng (lúc đó runtime theo model của bot). */
/** Thẻ Giọng ở Tổng quan (GĐ 6B): chỉ khoá công ty. */
export const VoicePolicyZ = z.object({
  voiceCredentialId: z.string().nullable(), voiceId: z.string().nullable(), sttCredentialId: z.string().nullable(), memberVoiceKeys: z.boolean(),
  speakKeys: z.array(VoiceChoice), listenKeys: z.array(z.object({ credentialId: z.string(), label: z.string() })),
})
/** Thẻ "Tính năng" ở Tổng quan: dựng từ manifest module (chỉ module available). */
export const FeaturesViewZ = z.object({ features: z.array(z.object({
  key: z.enum(MODULE_KEYS as [string, ...string[]]), label: z.string(), description: z.string(), icon: z.string(),
  /** Trạng thái đã tính requires. */ enabled: z.boolean(),
  /** Giá trị đặt riêng của khoá (không tính requires). */ own: z.boolean(),
  requires: z.array(z.string()), uses: z.array(z.string()), offNote: z.string(),
  /** Module available đang bật mà cần module này: tắt module này thì chúng tắt theo. */ dependents: z.array(z.string()),
})) })
export const MemoryReviewPolicy = z.object({ on: z.boolean(), /** NC23a: gợi ý trả lời nhanh cả công ty. */ chatSuggest: z.boolean(), helperModel: z.string().nullable(), helperUsable: z.boolean(), models: z.array(z.object({ ref: z.string(), label: z.string() })) })
export const PeopleBotRow = z.object({ id: z.string(), name: z.string(), mascot: z.string(), spaceId: z.string(), spaceName: z.string(), ownerId: z.string(), ownerName: z.string(), skills: z.number(), connections: z.number() })

/** Trang quản trị /admin: chỉ chủ sở hữu và quản trị của công ty; người khác FORBIDDEN. Không trả token nào. */
export const adminContract = {
  /** N1: sao lưu của máy chủ tự cài; chỉ chủ công ty. */
  backup: {
    status: oc.input(z.object({})).output(z.object({
      enabled: z.boolean(), offsite: z.boolean(), stale: z.boolean(),
      lastOk: z.object({ at: z.coerce.date(), bytes: z.number().nullable(), destination: z.enum(['local', 'local+s3']).nullable() }).nullable(),
      lastRun: z.object({ at: z.coerce.date(), ok: z.boolean(), errorCode: z.string().nullable() }).nullable(),
    })),
  },
  overview: oc.input(z.object({})).output(z.object({
    month: z.object({ tokens: z.number(), turns: z.number(), costUsd: z.number() }), members: z.number(), bots: z.number(), orgSkills: z.number(), sharedConnections: z.number(),
    todo: z.object({ pendingSkills: z.number(), blockedStillConnected: z.array(z.object({ appKey: z.string(), label: z.string(), count: z.number() })), sharedNeedsReauth: z.number(), pendingInstalls: z.number(), personalInstalls: z.number() }),
    recent: z.array(AuditItem), byPerson: z.array(z.object({ userId: z.string(), name: z.string(), tokens: z.number(), costUsd: z.number() })),
    departments: z.array(z.object({ id: z.string(), name: z.string(), members: z.number(), bots: z.number() })),
  })),
  members: {
    list: oc.input(z.object({})).output(z.array(z.object({ userId: z.string(), name: z.string(), email: z.string(), role: Role, departmentIds: z.array(z.string()), bots: z.number(), joinedAt: z.coerce.date() }))),
    setRole: oc.input(z.object({ userId: z.string(), role: z.enum(['admin', 'member']) })).output(Ok),
    setDepartments: oc.input(z.object({ userId: z.string(), departmentIds: z.array(z.string()).max(50) })).output(Ok),
    /** Gỡ người khỏi công ty: xem trước điều sẽ xảy ra, rồi gỡ (có bot, space hay kênh đứng tên thì phải chọn người nhận). */
    removePreview: oc.input(z.object({ userId: z.string() })).output(z.object({
      name: z.string(), email: z.string(), needsReceiver: z.boolean(),
      bots: z.array(z.object({ id: z.string(), name: z.string(), spaceName: z.string() })),
      spaces: z.array(z.object({ id: z.string(), name: z.string() })), channels: z.array(z.object({ id: z.string(), name: z.string() })),
      sharedConnections: z.number(), workflows: z.number(),
      /** Zalo cá nhân của họ: bị ngắt, không chuyển. */
      closedChannels: z.array(z.object({ id: z.string(), name: z.string() })),
      /** Webhook còn bật trên bot được chuyển: quản trị nên đổi khoá. */
      webhooks: z.array(z.object({ id: z.string(), name: z.string() })),
      pausedMachines: z.number(), companyModelKeys: z.number(),
    })),
    remove: oc.input(z.object({ userId: z.string(), receiverId: z.string().optional() })).output(Ok),
  },
  departments: {
    list: oc.input(z.object({})).output(z.array(z.object({ id: z.string(), name: z.string(), members: z.number() }))),
    create: oc.input(z.object({ name: z.string().trim().min(1).max(60) })).output(z.object({ id: z.string() })),
    rename: oc.input(z.object({ id: z.string(), name: z.string().trim().min(1).max(60) })).output(Ok),
    remove: oc.input(z.object({ id: z.string() })).output(Ok),
  },
  /** Mọi space không phải Cá nhân của công ty (kể cả space quản trị chưa vào): cho ô chọn phạm vi và bộ lọc Space. Chỉ id và tên. */
  spaces: {
    list: oc.input(z.object({})).output(z.array(z.object({ id: z.string(), name: z.string() }))),
  },
  skills: {
    list: oc.input(z.object({})).output(z.object({
      org: z.array(z.object({ id: z.string(), name: z.string(), description: z.string(), mandatory: z.boolean(), disabled: z.boolean(), scope: OrgScopeZ, scopeText: z.string(), authorName: z.string().nullable(), updatedAt: z.coerce.date(), bots: z.number() })),
      pending: z.array(z.object({ requestId: z.string(), skillId: z.string(), name: z.string(), description: z.string(), requesterId: z.string(), requesterName: z.string(), createdAt: z.coerce.date(), bots: z.array(z.object({ id: z.string(), name: z.string(), mascot: z.string() })) })),
    })),
    /** Đọc nội dung bất kỳ skill nào trong công ty (cá nhân hay công ty). Không ghi nhật ký (không phải thao tác ghi). */
    read: oc.input(z.object({ id: z.string() })).output(z.object({ id: z.string(), name: z.string(), description: z.string(), body: z.string(), ownerKind: z.enum(['user', 'org']), ownerName: z.string() })),
    save: oc.input(z.object({ id: z.string().optional(), name: z.string().min(1).max(64), description: z.string().max(300), body: z.string().min(1).max(20_000), scope: OrgScopeZ, mandatory: z.boolean() })).output(z.object({ id: z.string() })),
    archive: oc.input(z.object({ id: z.string() })).output(Ok),
    approvePreview: oc.input(z.object({ requestId: z.string(), scope: OrgScopeZ })).output(z.object({ requesterName: z.string(), unassignBots: z.array(z.object({ id: z.string(), name: z.string() })) })),
    approve: oc.input(z.object({ requestId: z.string(), scope: OrgScopeZ, mandatory: z.boolean() })).output(Ok),
    reject: oc.input(z.object({ requestId: z.string(), reason: z.string().trim().min(1).max(500) })).output(Ok),
    /** Nâng thẳng skill cá nhân lên công ty (Đồ của nhân sự), không cần đề xuất. */
    promote: oc.input(z.object({ skillId: z.string(), scope: OrgScopeZ, mandatory: z.boolean() })).output(Ok),
    setDisabled: oc.input(z.object({ id: z.string(), disabled: z.boolean() })).output(Ok),
  },
  connections: {
    shared: oc.input(z.object({})).output(z.array(z.object({ id: z.string(), kind: ConnectorKind, label: z.string(), account: z.string(), creatorName: z.string(), status: ConnStatus, permissions: z.array(Perm), canSend: z.boolean(), scope: OrgScopeZ, scopeText: z.string() }))),
    /** Kết nối của chính quản trị trên nguồn công ty, chưa dùng chung: để chọn ở "Thêm kết nối dùng chung". */
    shareable: oc.input(z.object({})).output(z.array(z.object({ id: z.string(), kind: ConnectorKind, label: z.string(), account: z.string(), canSend: z.boolean() }))),
    /** Đặt dùng chung (chỉ kết nối của chính người gọi lần đầu), sửa quyền/phạm vi, hay thôi dùng chung (shared false). */
    setShared: oc.input(z.object({ connectionId: z.string(), shared: z.boolean(), permissions: z.array(Perm).min(1).max(3), scope: OrgScopeZ })).output(Ok),
    setDisabled: oc.input(z.object({ id: z.string(), disabled: z.boolean() })).output(Ok),
    revoke: oc.input(z.object({ id: z.string() })).output(Ok),
  },
  policies: {
    /** Mọi app công ty có (nguồn chưa lưu trữ + app đã có chính sách), kèm cờ. */
    list: oc.input(z.object({})).output(z.array(PolicyRow)),
    set: oc.input(z.object({ appKey: z.string().max(200), label: z.string().max(80), blocked: z.boolean(), companyOnly: z.boolean(), noMemberConnect: z.boolean() })).output(Ok),
  },
  people: {
    skills: oc.input(z.object({ userId: z.string().optional(), q: z.string().max(100).optional() })).output(z.array(PeopleSkillRow)),
    /** Không có cột token nào. */
    connections: oc.input(z.object({ userId: z.string().optional(), appKey: z.string().optional() })).output(z.array(PeopleConnRow)),
    bots: oc.input(z.object({ userId: z.string().optional(), spaceId: z.string().optional() })).output(z.array(PeopleBotRow)),
  },
  bots: {
    transferPreview: oc.input(z.object({ botId: z.string(), newOwnerId: z.string() })).output(z.object({ removeConnections: z.array(z.object({ label: z.string(), account: z.string() })), removeSkills: z.array(z.string()), joinSpace: z.boolean(), spaceName: z.string(), keep: z.object({ orgSkills: z.number(), sharedConnections: z.number(), routines: z.number() }) })),
    transfer: oc.input(z.object({ botId: z.string(), newOwnerId: z.string() })).output(Ok),
  },
  /** Plugin và nguồn API của công ty (GĐ 5E): cài, thêm, sửa phạm vi, gỡ; mỗi thao tác ghi một dòng nhật ký cùng giao dịch. */
  pluginsApi: {
    list: oc.input(z.object({})).output(z.object({
      items: z.array(z.object({ kind: ItemKind, id: z.string(), name: z.string(), detail: z.string(), scope: OrgScopeZ, scopeText: z.string() })),
      /** Đồ cá nhân của nhân sự (chỉ xem; R17). */
      personal: z.array(z.object({ kind: ItemKind, id: z.string(), name: z.string(), ownerName: z.string() })),
    })),
    preview: oc.input(z.object({ url: z.string().trim().min(1).max(500), pick: z.string().max(300).nullable().optional() })).output(PluginPreview),
    install: oc.input(z.object({ url: z.string().trim().min(1).max(500), pick: z.string().max(300).nullable().optional(), commitSha: Sha, scope: OrgScopeZ })).output(z.object({ id: z.string() })),
    addSource: oc.input(SourceSaveZ.extend({ scope: OrgScopeZ })).output(z.object({ connectorId: z.string() })),
    setScope: oc.input(z.object({ kind: z.enum(['plugin', 'source']), id: z.string(), scope: OrgScopeZ })).output(Ok),
    remove: oc.input(z.object({ kind: z.enum(['plugin', 'source']), id: z.string() })).output(Ok),
  },
  /** Đề xuất plugin, nguồn cá nhân lên công ty đang chờ duyệt. Duyệt: mã hoá lại skill bằng khoá công ty trong cùng giao dịch. */
  installRequests: {
    list: oc.input(z.object({})).output(z.array(z.object({
      requestId: z.string(), targetKind: z.enum(['plugin', 'connector']), targetId: z.string(), name: z.string(),
      /** 'Plugin', 'OpenAPI', 'GraphQL', 'MCP' */ kindLabel: z.string(), requesterId: z.string(), requesterName: z.string(), createdAt: z.coerce.date(),
      skills: z.number().int(), mcp: z.number().int(), operations: z.number().int(),
    }))),
    approve: oc.input(z.object({ requestId: z.string(), scope: OrgScopeZ })).output(Ok),
    reject: oc.input(z.object({ requestId: z.string(), reason: z.string().trim().min(1).max(500) })).output(Ok),
  },
  /** Công tắc nhân sự tự cài và địa chỉ nội bộ được phép (chỉ quản trị). */
  orgPolicy: {
    get: oc.input(z.object({})).output(z.object({ memberInstall: z.boolean(), /** NC23a: cho phép chia sẻ lịch sử chat qua liên kết. */ chatShare: z.boolean(), internalAllow: z.array(z.string()) })),
    set: oc.input(z.object({ memberInstall: z.boolean().optional(), chatShare: z.boolean().optional(), internalAllow: z.array(z.string().max(253)).max(50).optional() })).output(z.object({ memberInstall: z.boolean(), chatShare: z.boolean(), internalAllow: z.array(z.string()) })),
  },
  /** Bot tự nhớ: công tắc cả công ty và model phụ (chỉ quản trị). helperModel null là theo model của bot. */
  memoryReview: {
    get: oc.input(z.object({})).output(MemoryReviewPolicy),
    set: oc.input(z.object({ on: z.boolean().optional(), chatSuggest: z.boolean().optional(), helperModel: z.string().min(3).max(300).nullable().optional() })).output(MemoryReviewPolicy),
  },
  /** NC21a: trợ lý chủ động (chỉ quản trị): công tắc công ty và model kiểm chứng. */
  proactive: {
    get: oc.output(z.object({ enabled: z.boolean(), verifierModel: z.string().nullable(), helperModel: z.string().nullable(), helperUsable: z.boolean(), digestHour: z.number().int(), models: z.array(z.object({ ref: z.string(), label: z.string() })), members: z.number().int() })),
    set: oc.input(z.object({ enabled: z.boolean(), verifierModel: z.string().nullable() })).output(Ok),
  },
  /** NC6: bộ tài liệu công ty (chỉ quản trị). */
  kb: {
    list: oc.input(z.object({})).output(z.array(KbCollectionV)),
    create: oc.input(z.object({ name: z.string().min(1).max(100), description: z.string().max(500).optional(), forGuests: z.boolean().optional(), showSourcesToGuests: z.boolean().optional(), required: z.boolean().optional(), scope: OrgScopeZ })).output(z.object({ id: z.string() })),
    update: oc.input(z.object({ id: z.string(), name: z.string().min(1).max(100).optional(), description: z.string().max(500).optional(), forGuests: z.boolean().optional(), showSourcesToGuests: z.boolean().optional(), required: z.boolean().optional(), scope: OrgScopeZ.optional() })).output(Ok),
    archive: oc.input(z.object({ id: z.string() })).output(Ok),
    /** NC6d: chủ đề lỗ hổng có bộ công ty này trong collection_ids, mọi space. */
    gaps: oc.input(z.object({ collectionId: z.string(), spaceId: z.string().optional(), status: z.enum(['open', 'dismissed', 'covered']).optional() })).output(z.object({ topics: z.array(KbGapTopicV.extend({ spaceName: z.string() })), helperReady: z.boolean() })),
    gap: oc.input(z.object({ id: z.string() })).output(KbGapDetailV),
    /** NC6d: dữ kiện độ phủ của bộ công ty (cùng hàm với kb.facts.*, đi đường quản trị). */
    facts: oc.input(z.object({ collectionId: z.string() })).output(z.array(KbFactV)),
    factsAdd: oc.input(z.object({ collectionId: z.string(), items: z.array(KbFactItemZ).max(200) })).output(z.object({ ids: z.array(z.string()) })),
    factsUpdate: oc.input(KbFactPatchZ).output(Ok),
    factsDelete: oc.input(z.object({ id: z.string() })).output(Ok),
    factsCheck: oc.input(z.object({ collectionId: z.string(), ids: z.array(z.string()).max(200).optional() })).output(z.object({ queued: z.number() })),
  },
  /** NC6: model embedding của Kho (ref = '<credId>/<model>'), chunks = số đoạn của công ty. */
  kbEmbedding: {
    get: oc.input(z.object({})).output(KbEmbeddingView),
    set: oc.input(z.object({ ref: z.string().max(400).nullable() })).output(KbEmbeddingView),
    /** NC6d: bật xếp hạng lại kết quả tìm bằng Model phụ; bật khi chưa có Model phụ là BAD_REQUEST. */
    setRerank: oc.input(z.object({ on: z.boolean() })).output(KbEmbeddingView),
    check: oc.input(z.object({ ref: z.string().max(400) })).output(z.union([z.object({ ok: z.literal(true), dims: z.number(), ms: z.number() }), z.object({ ok: z.literal(false), message: z.string() })])),
  },
  voice: {
    get: oc.input(z.object({})).output(VoicePolicyZ),
    set: oc.input(z.object({
      voice: z.object({ credentialId: z.string(), voiceId: z.string().max(200) }).nullable().optional(),
      sttCredentialId: z.string().nullable().optional(), memberVoiceKeys: z.boolean().optional(),
    })).output(VoicePolicyZ),
  },
  features: {
    get: oc.input(z.object({})).output(FeaturesViewZ),
    set: oc.input(z.object({ key: z.enum(MODULE_KEYS as [string, ...string[]]), enabled: z.boolean() })).output(FeaturesViewZ),
  },
  /** Usage theo người trong tháng: lượt và token (không có chi phí). */
  usage: oc.input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) })).output(z.object({ totals: z.object({ turns: z.number(), tokens: z.number(), people: z.number(), costUsd: z.number() }), rows: z.array(z.object({ userId: z.string(), name: z.string(), departments: z.array(z.string()), bots: z.array(Mini), turns: z.number(), tokens: z.number(), /** GĐ 6B: ký tự đọc to, ký tự tạo giọng nói, giây nhận giọng. */ readChars: z.number().default(0), createChars: z.number().default(0), sttSeconds: z.number().default(0), costUsd: z.number() })), money: Money })),
  /** NC20: đánh giá câu trả lời của cả tổ chức (chỉ quản trị). */
  ratings: {
    summary: oc.input(z.object({ days: RatingDays })).output(RatingSummary),
    list: oc.input(z.object({ filter: RatingFilter, cursor: z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)\|[^|]+$/).max(200).nullish() })).output(z.object({ rows: z.array(RatingRow), next: z.string().nullable() })),
  },
  /** NC15b: trần chi tiêu tháng và đơn vị tiền. amount theo đơn vị công ty. */
  budget: {
    overview: oc.input(z.object({})).output(BudgetOverview),
    set: oc.input(z.object({ scope: z.enum(['org', 'department', 'user', 'user_default', 'bot']), scopeId: z.string().optional(), amount: z.number().positive().nullable(), unlimited: z.boolean().optional() })).output(Ok),
    setMoney: oc.input(z.object({ currency: z.enum(['USD', 'VND']), vndPerUsd: z.number().positive().optional() })).output(Ok),
    dismissNudge: oc.input(z.object({})).output(Ok),
  },
  /** NC15b: bảng giá model (USD / 1 triệu token) và giọng. */
  prices: {
    list: oc.input(z.object({})).output(PriceList),
    set: oc.input(z.object({ model: z.string().min(1).max(200), credentialId: z.string().nullable().optional(), input: z.number().min(0).nullable().optional(), output: z.number().min(0).nullable().optional(), cacheRead: z.number().min(0).nullable().optional(), cacheWrite: z.number().min(0).nullable().optional(), perThousandChars: z.number().min(0).nullable().optional(), perMinute: z.number().min(0).nullable().optional() })).output(Ok),
    reset: oc.input(z.object({ model: z.string(), credentialId: z.string().nullable().optional() })).output(Ok),
  },
  /** NC15a: mặc định thông báo của công ty. */
  notifications: {
    prefs: oc.input(z.object({})).output(z.object({
      cells: z.array(z.object({ type: z.string(), channel: z.string(), enabled: z.boolean(), locked: z.boolean() })),
      timezone: z.string(), digestHour: z.number().int(), emailConfigured: z.boolean(), emailFailed7d: z.number().int(),
    })),
    setPref: oc.input(z.object({ type: z.string(), channel: z.enum(NOTIFICATION_CHANNELS), enabled: z.boolean() })).output(Ok),
    setDigestHour: oc.input(z.object({ hour: z.number().int().min(0).max(23) })).output(Ok),
  },
  audit: oc.input(z.object({ actorId: z.string().optional(), action: z.string().optional(), from: z.string().optional(), to: z.string().optional(), before: z.string().optional(), limit: z.number().int().min(1).max(200).default(50) })).output(z.object({ items: z.array(AuditItem), next: z.string().nullable() })),
}
