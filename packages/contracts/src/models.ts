import { z } from 'zod'
import { KbLoc } from './kb.ts'
import { LibrarianRun, LintKind, PageCite } from './kb-librarian.ts'
import { ApprovalMode, BotSpecZ, VersionSourceZ } from './bot-spec.ts'
import { MessageRating, NeedsReview } from './ratings.ts'
import { ROUTE_REASONS } from './group-wake.ts'

/** Id linh vật lấy từ design/screens/mascots.js (bộ linh vật của aris-agent). */
export const MASCOT_IDS = [
  'aris', 'lam', 'mai', 'tin', 'dev', 'ha', 'tron', 'qua-trung', 'vien-thuoc-ngang', 'tam-giac-bo',
  'dam-may', 'luc-giac', 'hinh-thang', 'hat-dau', 'co-bon-la', 'bong-hoa', 'bat-giac', 'vien-thuoc-dung',
  'mai-vom', 'khien', 'chiec-chuong', 'trang-khuyet', 'sao-nam-canh', 'qua-le', 'vien-ngoc', 'chu-thap',
  'banh-rang', 'bong-bong-thoai', 'chiec-la', 'vuong-mien', 'tia-chop', 'trang-giay', 'coc-ca-phe',
  'ngon-lua', 'banh-quy', 'qua-tao', 'mui-ten-len', 'o-khoa', 'bong-den', 'da-cuoi',
] as const

export const Role = z.enum(['owner', 'admin', 'member'])
export const Mascot = z.enum(MASCOT_IDS)
export type Mascot = z.infer<typeof Mascot>

export const Me = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  org: z.object({ id: z.string(), name: z.string() }),
  role: Role,
  /** Múi giờ IANA của người dùng, dùng cho lịch việc tạo sau này. */
  timezone: z.string(),
  /** NC23a: tổ chức đang cho chia sẻ hội thoại bằng link (nút Chia sẻ ở web). */
  chatShare: z.boolean(),
  /** Lớp Module: module công ty đang bật (đã tính requires). */
  modules: z.record(z.string(), z.boolean()),
})

export const Space = z.object({ id: z.string(), name: z.string(), isPersonal: z.boolean() })

export const AgentId = z.enum(['codex', 'claude', 'grok', 'copilot', 'opencode', 'muse'])
export type AgentId = z.infer<typeof AgentId>
/**
 * Bản CLI đã đo với bản thật: thư mục cấm giữ được, duyệt và dừng chạy đúng. null là chưa đo: CLI hiện trên thẻ nhưng chưa cho bot chạy.
 * Đo xong một CLI thì điền bản vào đây, xem docs/design/agent-cli/ghi-chep-do.md.
 */
export const AGENT_TESTED: Record<AgentId, string | null> = { codex: '0.160.0', claude: '2.1.260', grok: null, copilot: null, opencode: null, muse: null }
export const PlanId = z.enum(['chatgpt', 'supergrok', 'copilot'])
export const AuthKind = z.enum(['api_key', 'chatgpt', 'supergrok', 'copilot'])

export const Bot = z.object({
  id: z.string(), spaceId: z.string(), name: z.string().min(1).max(60), mascot: Mascot,
  description: z.string().max(200), instructions: z.string().max(20_000),
  modelProvider: z.string().nullable(), modelId: z.string().nullable(), thinking: z.string().nullable(),
  /** Bot chạy bằng gì: dsh (runner của aris) hoặc agent (CLI trên máy đã ghép); agent thì không có chuỗi model. */
  engine: z.enum(['dsh', 'agent']), agent: AgentId.nullable(), agentComputerId: z.string().nullable(), agentModel: z.string().nullable(),
  /** Bot này được tạo và sửa bot con (fleet). */
  fleetEnabled: z.boolean(),
  /** Section trong sidebar; null là chưa xếp. */
  sectionId: z.string().nullable(),
  /** Bot cha đã tạo bot này (chưa lưu trữ); null nếu do người tạo. */
  parent: z.object({ id: z.string(), name: z.string(), mascot: Mascot }).nullable(),
  approvalMode: ApprovalMode,
  /** Bot do bot khác tạo (kể cả khi cha đã lưu trữ): không bật được fleet, chỉ tắt được. */
  linked: z.boolean(),
  /** NC15b: báo chi phí cuối mỗi lượt: tắt, luôn báo, hoặc chỉ khi gần trần (từ 80%). */
  costReport: z.enum(['off', 'always', 'near_limit']).default('near_limit'),
  /** Chủ bot (để web biết ai được đặt trần của bot). */
  ownerId: z.string().optional(),
})

export const Section = z.object({ id: z.string(), spaceId: z.string(), name: z.string() })

/** Mỗi người tự chọn cho từng bot: khi xong hoặc cần tôi, chỉ khi cần tôi, tắt. */
export const BotNotify = z.enum(['all', 'needs', 'off'])
export type BotNotify = z.infer<typeof BotNotify>
export const WaitingKind = z.enum(['tool-approval', 'ask', 'secret-request', 'connect', 'need', 'approval', 'app-public', 'budget_stop'])
export type WaitingKind = z.infer<typeof WaitingKind>

export const ActivityStatus = z.enum(['queued', 'running', 'needs_input', 'needs_takeover', 'completed', 'failed', 'cancelled'])
export const ActivityItem = z.object({
  runId: z.string(), status: ActivityStatus, source: z.string(), routineId: z.string().nullable(), title: z.string().nullable(),
  toolCount: z.number().int(), hadToolError: z.boolean(), skipped: z.boolean(), error: z.string().nullable(), endReason: z.string().nullable().default(null),
  waiting: z.object({ kind: WaitingKind, tool: z.string().optional() }).nullable(),
  createdAt: z.coerce.date(), startedAt: z.coerce.date().nullable(), endedAt: z.coerce.date().nullable(), durationMs: z.number().nullable(),
  messageId: z.string().nullable(), messageSeq: z.number().int().nullable(),
})
export const BotRevision = z.object({
  id: z.string(), revision: z.number().int(), field: z.enum(['name', 'mascot', 'model', 'instructions', 'description']), before: z.string(), after: z.string(),
  by: z.object({ kind: z.enum(['bot', 'user']), name: z.string(), me: z.boolean() }), undoOf: z.string().nullable(), createdAt: z.coerce.date(),
})
// NC16: phiên bản bot, nháp, câu thử.
export const PermissionRowZ = z.object({ key: z.string(), label: z.string(), before: z.string(), after: z.string(), widens: z.boolean() })
export const SkippedZ = z.object({ kind: z.enum(['model', 'skill', 'connection', 'computer', 'voice', 'name', 'agent', 'text', 'approval']), label: z.string(), reason: z.string() })
export const BotVersionItem = z.object({
  version: z.number().int(), source: VersionSourceZ, restoredFrom: z.number().int().nullable(),
  by: z.object({ kind: z.enum(['user', 'bot', 'system']), name: z.string(), me: z.boolean() }), note: z.string(), createdAt: z.coerce.date(), changes: z.array(z.string()),
  /** Nhóm quyền bản này nới so với bản liền trước (khoá của widensPermissions). */
  widens: z.array(z.string()),
  tests: z.object({ candidatePass: z.number().int(), baselinePass: z.number().int(), total: z.number().int(), regressed: z.number().int() }).nullable(),
})
export const SharedSkillZ = z.object({ skillId: z.string(), name: z.string(), otherBots: z.array(z.string()) })
export const SkillBodyZ = z.object({ name: z.string(), description: z.string(), body: z.string() })
export const DraftViewZ = z.object({
  spec: BotSpecZ, skillOverrides: z.record(z.string(), SkillBodyZ), baseVersion: z.number().int(), liveVersion: z.number().int(), stale: z.boolean(),
  source: z.enum(['manual', 'proposal']), note: z.string(), testThreadId: z.string(), updatedAt: z.coerce.date(),
})
export const TestCaseViewZ = z.object({ id: z.string(), position: z.number().int(), message: z.string(), mustInclude: z.array(z.string()), mustExclude: z.array(z.string()), rubric: z.string(), source: z.string() })
const TestResultZ = z.object({ passed: z.boolean().nullable(), reply: z.string(), reasons: z.array(z.string()) })
export const TestRunViewZ = z.object({
  id: z.string(), status: z.string(), stopReason: z.string().nullable(), candidateKind: z.string(), candidateVersion: z.number().int().nullable(), baselineVersion: z.number().int(),
  total: z.number().int(), done: z.number().int(),
  results: z.array(z.object({ caseId: z.string(), message: z.string(), candidate: TestResultZ.optional(), baseline: TestResultZ.optional(), regressed: z.boolean() })),
  summary: z.object({ candidatePass: z.number().int(), baselinePass: z.number().int(), regressed: z.number().int() }),
})
export const VersionRefZ = z.union([z.number().int(), z.literal('live'), z.literal('draft')])
/** patch của draft.update: mọi trường của BotSpec trừ specVersion. */
/** Không gồm cách chạy CLI và tự nhớ: đổi ở ngăn bot (có kiểm riêng). */
export const DraftPatchZ = BotSpecZ.partial().omit({ specVersion: true, engine: true, agent: true, agentComputerId: true, agentModel: true, memoryReview: true }).strict()

/** Tệp bot đã gửi trong chat (files.list); khác tệp cấu hình `.aris.json` (BotFile ở bot-file.ts). */
export const SentFile = z.object({ id: z.string(), name: z.string(), mime: z.string(), size: z.number().int(), createdAt: z.coerce.date() })

export const BotListItem = Bot.extend({
  pinned: z.boolean(), unread: z.number().int(), notify: BotNotify,
  /** Thẻ chờ lâu nhất của bot, không kèm nội dung thẻ. */
  waiting: z.object({ runId: z.string(), messageId: z.string(), kind: WaitingKind, tool: z.string().optional(), since: z.string().optional() }).nullable(),
  /** Tên bot đã giao lượt đang chạy của bot này; null nếu lượt không do bot khác giao. */
  assignedBy: z.string().nullable().optional(),
  lastRun: z.object({ id: z.string(), status: z.string(), skipped: z.boolean().optional(), quiet: z.boolean().optional() }).nullable(),
  /** Chuỗi model còn ít nhất một model dùng được; false thì bot chưa chạy được dù có thể vẫn còn model đầu. */
  modelUsable: z.boolean(),
  last: z.object({ text: z.string(), role: z.enum(['user', 'bot', 'system']), at: z.date() }).nullable(),
  /** Chủ bot hoặc quản trị space: được lưu trữ, xoá bot. */
  canManage: z.boolean().default(false),
  /** NC20: số đánh giá 👎 và lượt lỗi trong 30 ngày; null khi chưa cần xem lại. */
  needsReview: NeedsReview.nullable().default(null),
})

/** Mức suy luận của bot. null là mặc định của model (không gửi tham số nào). Chỉ có tác dụng với model của kết nối DeepSeek. */
export const Thinking = z.enum(['off', 'high', 'max']).nullable()
export type Thinking = z.infer<typeof Thinking>

export const BotPatch = Bot.pick({ name: true, mascot: true, description: true, instructions: true, modelProvider: true, modelId: true, fleetEnabled: true })
  .extend({ thinking: Thinking, costReport: z.enum(['off', 'always', 'near_limit']) })
  .partial().strict()

export const MessageBlock = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('card'), card: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('file'), fileId: z.string(), name: z.string(), mime: z.string(), size: z.number().int() }),
])

/** Tin thông báo: có block và mọi block là thẻ "Đã nhớ" (memory_saved, memory review ghi riêng sau câu trả lời). Không tính là tin cuối của thread. */
export function isNoticeOnlyMessage(blocks: ReadonlyArray<{ type: string; card?: unknown }>): boolean {
  return blocks.length > 0 && blocks.every((b) => b.type === 'card' && (b.card as { kind?: string } | undefined)?.kind === 'memory_saved')
}

export const REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '🙏'] as const
export const Reaction = z.object({ emoji: z.string().max(16), userIds: z.array(z.string()) })

export const Message = z.object({
  id: z.string(), seq: z.number().int(), role: z.enum(['user', 'bot', 'system']),
  blocks: z.array(MessageBlock), runId: z.string().nullable(), createdAt: z.date(),
  replyToId: z.string().nullable().default(null), reactions: z.array(Reaction).default([]),
  /** Người gửi tin của người dùng; tin bot, tin hệ thống và tin cũ là null. */
  authorId: z.string().nullable().default(null),
  /** Tin gửi từ Slack/Lark (chế độ Thành viên). */
  via: z.enum(['slack', 'lark', 'telegram', 'zalo_bot', 'zalo_personal']).nullable().default(null),
  /** NC20: đánh giá của người xem hiện tại cho tin bot này. */
  rating: MessageRating.nullable().default(null),
})
export type Message = z.infer<typeof Message>

export const Member = z.object({ userId: z.string(), name: z.string(), email: z.string(), role: Role })

/** GĐ 2: ai được chọn trả lời một tin của người trong nhóm. */
export const GroupRoute = z.object({
  messageId: z.string(), status: z.enum(['pending', 'decided', 'cancelled', 'expired']), reason: z.enum(ROUTE_REASONS),
  botIds: z.array(z.string()), runIds: z.array(z.string()),
})
export type GroupRouteT = z.infer<typeof GroupRoute>

export const ProductEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('thread.message.created'), message: Message }),
  z.object({ type: z.literal('thread.message.updated'), message: Message }),
  z.object({ type: z.literal('thread.progress'), runId: z.string(), delta: z.string() }),
  z.object({ type: z.literal('run.started'), runId: z.string(), botId: z.string().optional() }),
  z.object({ type: z.literal('run.completed'), runId: z.string(), skipped: z.literal(true).optional(), quiet: z.literal(true).optional() }),
  z.object({ type: z.literal('run.cancelled'), runId: z.string() }),
  /** NC5: model chưa ra token sau 20 giây; `canSwitch` là còn model khác trong chuỗi để đổi. */
  z.object({ type: z.literal('run.model_stuck'), runId: z.string(), model: z.string(), canSwitch: z.boolean() }),
  z.object({ type: z.literal('run.failed'), runId: z.string(), error: z.string() }),
  /** NC15b: chi phí của lượt lúc kết thúc; show theo cài đặt "Báo chi phí lượt" của bot (lượt khách luôn false). */
  z.object({ type: z.literal('run.cost'), runId: z.string(), cost: z.object({ usd: z.number(), tokens: z.number().int(), estimated: z.boolean(), unpriced: z.boolean(), share: z.number().nullable(), show: z.boolean() }) }),
  z.object({ type: z.literal('message.reactions'), messageId: z.string(), reactions: z.array(Reaction) }),
  z.object({ type: z.literal('memory.revised'), spaceId: z.string(), scope: z.enum(['bot', 'shared']), botId: z.string().optional(), revision: z.number().int() }),
  z.object({ type: z.literal('open_work.changed'), botId: z.string() }),
  z.object({ type: z.literal('group.routed'), route: GroupRoute }),
])
export type ProductEventT = z.infer<typeof ProductEvent>

export const StreamItem = z.object({ seq: z.number().int(), event: ProductEvent })

/** baseUrl chỉ trả cho người quản lý được nhà cung cấp. spaceId có giá trị là nhà cung cấp riêng; active false là công ty đang tắt nhà cung cấp riêng. */
export const ModelCredential = z.object({
  id: z.string(), label: z.string(), baseUrl: z.string().nullable(), models: z.array(z.string()),
  scope: z.enum(['org', 'personal']), spaceId: z.string().nullable(), active: z.boolean(), deepseek: z.boolean(),
  /** Khác api_key: gói của planOwnerName, người dùng thấy nhãn này ở mọi chỗ chọn model. */
  authKind: AuthKind, planOwnerName: z.string().nullable(),
  /** Model chỉ trò chuyện (trượt bài thử công cụ, còn hạn 7 ngày): vẫn chọn được, chuỗi xếp nó sau. */
  noTools: z.array(z.string()).default([]),
})
export const ChoiceCard = z.object({ kind: z.literal('choice'), question: z.string(), options: z.array(z.string()).min(2).max(6) })
export const Survey = z.object({
  use: z.enum(['personal', 'work', 'both']),
  teamSize: z.enum(['1', '2-10', '11-50', '50+']),
  focus: z.string().max(200),
})
/** Nguồn skill: dạy, viết tay, bot tự lưu, lấy từ GitHub. */
export const SkillSource = z.enum(['taught', 'manual', 'bot', 'github', 'plugin'])
export type SkillSourceT = z.infer<typeof SkillSource>

/** Bản nháp skill do Aris soạn từ thao tác đã dạy; runtime kiểm lại kỹ khi lưu. */
export const SkillDraft = z.object({
  name: z.string().max(64), description: z.string().max(300), whenToUse: z.string().max(4000),
  inputs: z.array(z.object({ key: z.string().max(40), label: z.string().max(200), example: z.string().max(500) })).max(30),
  secrets: z.array(z.object({ label: z.string().max(200), how: z.enum(['fill_secret', 'request_takeover']), secretName: z.string().max(64).optional() })).max(30),
  steps: z.array(z.object({ text: z.string().max(2000), tool: z.string().max(40).optional(), fromStep: z.number().int().optional() })).max(200),
  check: z.string().max(4000), output: z.string().max(4000), approval: z.string().max(4000), onError: z.string().max(4000),
})
export type SkillDraftT = z.infer<typeof SkillDraft>

/** Một thao tác đã ghi lúc dạy; bước bí mật không có value. */
export const TeachStep = z.object({
  kind: z.string(), url: z.string().default(''), title: z.string().default(''),
  target: z.object({ role: z.string(), name: z.string(), label: z.string(), placeholder: z.string(), text: z.string(), tag: z.string() }).partial().nullable(),
  value: z.string().optional(), secret: z.boolean().default(false), key: z.string().optional(), note: z.string().optional(), frameFileId: z.string().optional(),
})
export type TeachStepT = z.infer<typeof TeachStep>

/** Vì sao lượt không chạy bằng model đầu. `name` là tên model bỏ tiền tố credential và tiền tố hãng, riêng `off` là tên nhà cung cấp. */
/** until: giờ hết nghỉ (ms) khi model trước nghỉ vì hết lượt hay khoá hỏng. */
export const ChainCause = z.object({ kind: z.enum(['limit', 'auth', 'timeout', 'error', 'off', 'unpriced']), name: z.string(), until: z.number().optional() })
export type ChainCause = z.infer<typeof ChainCause>

/** Kết nối DeepSeek chính chủ: tên miền đúng là api.deepseek.com (không khớp đuôi, để api.deepseek.com.evil.vn không lọt). `extraHosts` (host:port) chỉ để test khai mock là DeepSeek. */
export function isDeepseekBaseUrl(baseUrl: string, extraHosts: string[] = []): boolean {
  let u: URL
  try { u = new URL(baseUrl) } catch { return false }
  return u.hostname === 'api.deepseek.com' || extraHosts.includes(u.host)
}

/** API Claude chính chủ: tên miền đúng bằng, không khớp đuôi. */
export function isAnthropicBaseUrl(baseUrl: string): boolean {
  try { return new URL(baseUrl).hostname === 'api.anthropic.com' } catch { return false }
}

/** Nguồn tìm kiếm web của công ty (GĐ 5B), theo thứ tự mặc định của chuỗi dự phòng. */
export const SearchSource = z.enum(['brave', 'tavily', 'deepseek', 'duckduckgo'])
export type SearchSource = z.infer<typeof SearchSource>
export const SearchChain = z.array(z.object({ source: SearchSource, enabled: z.boolean() })).length(4).refine((c) => new Set(c.map((e) => e.source)).size === 4, 'Đủ bốn nguồn, không trùng.')
/** Cài đặt tìm kiếm web của công ty; không bao giờ mang khoá. */
export const OrgSearch = z.object({
  chain: SearchChain, hasBraveKey: z.boolean(), hasTavilyKey: z.boolean(),
  /** Công ty có khoá DeepSeek dùng được cho tìm kiếm. */
  deepseekReady: z.boolean(),
  /** Lỗi gần nhất của từng nguồn (không chứa khoá). */
  errors: z.partialRecord(SearchSource, z.object({ at: z.string(), message: z.string() })),
})
export type OrgSearch = z.infer<typeof OrgSearch>

/** Kết nối (GĐ 5A). Không bao giờ mang token hay bí mật. */
export const ConnectorKind = z.enum(['google_gmail', 'google_calendar', 'google_drive', 'composio_app', 'mcp', 'openapi', 'graphql'])
export const ConnectionStatus = z.enum(['ok', 'needs_reauth', 'revoked'])
export const PromotionView = z.object({ status: z.enum(['pending', 'rejected']), reason: z.string().nullable(), decidedByName: z.string().nullable(), decidedAt: z.coerce.date().nullable(), createdAt: z.coerce.date() })
export const ConnectionView = z.object({
  id: z.string(), connectorId: z.string(), kind: ConnectorKind, label: z.string(), accountLabel: z.string(),
  status: ConnectionStatus, /** Số thao tác trong bản lưu công cụ; 0 nếu chưa lấy. */ operations: z.number().int(), createdAt: z.coerce.date(),
  /** Nguồn MCP do plugin này cài (null hay thiếu: thêm tay). */
  pluginName: z.string().nullable().optional(),
  /** Máy chủ MCP cá nhân của người xem, không thuộc plugin: đề xuất lên công ty được. */
  promotable: z.boolean().optional(),
  /** Đề xuất gần nhất của người xem với nguồn này (đang chờ hay bị từ chối). */
  promotion: PromotionView.nullable().optional(),
  /** Máy chủ MCP đăng nhập bằng khoá API: header gửi khoá (`Authorization` là Bearer). null hay thiếu: không dùng khoá. */
  keyHeader: z.string().nullable().optional(),
})
/** Vì sao người xem không tự nối được nguồn này: công ty chặn app, hoặc không cho thành viên tự kết nối. */
export const Locked = z.enum(['blocked', 'no_member_connect']).nullable()
export const ConnectorView = z.object({
  id: z.string(), kind: ConnectorKind, label: z.string(), url: z.string().nullable(),
  /** true: nguồn của công ty; false: thành viên tự thêm (chỉ chủ nguồn thấy). */
  company: z.boolean(),
  /** Chính sách công ty với nguồn chưa nối (API luôn đặt; thiếu là null). */
  locked: Locked.optional(),
  pluginName: z.string().nullable().optional(),
  keyHeader: z.string().nullable().optional(),
  /** Máy chủ MCP cá nhân của người xem, không thuộc plugin: đề xuất lên công ty được. */
  promotable: z.boolean().optional(),
  /** Đề xuất gần nhất của người xem với nguồn này (đang chờ hay bị từ chối). */
  promotion: PromotionView.nullable().optional(),
})
/** Một app trong danh mục Composio. logo: https hoặc null. connected: người xem đã nối app này. */
/**
 * Kết quả thử máy chủ MCP dán tay (hộp K2): ok_no_auth nối thẳng; needs_login cần đăng nhập (aris tự đăng ký client);
 * needs_client máy chủ không cho đăng ký client động, quản trị nhập client; error kèm câu báo tiếng Việt.
 */
export const McpProbe = z.object({ status: z.enum(['ok_no_auth', 'ok_key', 'needs_login', 'needs_client', 'error']), message: z.string() })
export const ComposioAppView = z.object({ slug: z.string(), name: z.string(), logo: z.string().nullable(), description: z.string(), connected: z.boolean(), locked: Locked.optional() })
export const BotConnectionItem = z.object({
  connectorId: z.string(), kind: ConnectorKind, label: z.string(),
  /** Kết nối dùng chung đang gắn cho bot. accountLabel chỉ hiện cho người có quyền điều khiển bot hoặc chủ kết nối. */
  shared: z.object({ connectionId: z.string(), accountLabel: z.string().nullable(), ownerName: z.string(), status: ConnectionStatus, mine: z.boolean() }).nullable(),
  /** Kết nối của chính người xem với nguồn này. */
  mine: z.object({ connectionId: z.string(), accountLabel: z.string(), status: ConnectionStatus }).nullable(),
  /** Bot sẽ dùng kết nối nào cho người xem (theo thứ tự chọn của runtime). */
  effective: z.enum(['shared', 'mine']).nullable(),
})
export const OrgConnect = z.object({
  googleClientId: z.string().nullable(), hasGoogleSecret: z.boolean(), hasComposioKey: z.boolean(), allowMemberMcp: z.boolean(),
  redirectUri: z.string(),
  /** login: máy chủ cần đăng nhập OAuth. connected: số người đã nối. */
  servers: z.array(z.object({ id: z.string(), label: z.string(), url: z.string().nullable(), login: z.boolean().default(false), connected: z.number().int(), keyHeader: z.string().nullable().optional() })),
})

/** GĐ 5D: ngăn bot Skills/Kết nối, đề xuất skill, kết nối công ty. Không bao giờ mang token hay thân skill (trừ orgGet). */
export const ScopeMatch = z.discriminatedUnion('kind', [z.object({ kind: z.literal('all') }), z.object({ kind: z.literal('department'), name: z.string() }), z.object({ kind: z.literal('space'), name: z.string() })])
export const Perm = z.enum(['read', 'write', 'send'])
export const CapSkillView = z.object({
  id: z.string(), name: z.string(), description: z.string(), source: SkillSource.or(z.literal('builtin')),
  ownerKind: z.enum(['user', 'org', 'builtin']), reason: z.enum(['mandatory', 'assigned', 'org', 'own', 'builtin']),
  match: ScopeMatch.nullable(), assigned: z.object({ byName: z.string().nullable(), at: z.coerce.date() }).nullable(),
  /** "Phòng Kế toán", "Kế toán" (space), "Toàn công ty", "Tất cả space"; rỗng với có sẵn. */
  scopeText: z.string(), authorName: z.string().nullable(),
  /** Tên plugin cài ra skill này; null nếu không phải skill plugin. */
  pluginName: z.string().nullable().optional(),
})
export const BotSkillsView = z.object({
  canEdit: z.boolean(), only: z.boolean(), spaceName: z.string(),
  /** Được gán (kể cả bot tự gán) và bắt buộc, theo thứ tự: gán trước, bắt buộc sau. */
  assigned: z.array(CapSkillView), effective: z.array(CapSkillView), hidden: z.array(CapSkillView),
  /** Số skill dùng chung (công ty + cá nhân) đang có hiệu lực khi chưa gán. */
  sharedCount: z.number().int(), builtinCount: z.number().int(),
})
export const SkillChoice = z.object({ id: z.string(), name: z.string(), description: z.string(), scopeText: z.string(), authorName: z.string().nullable(), source: SkillSource, assigned: z.boolean(), pluginName: z.string().nullable().optional() })
export const BotConnItem = z.object({
  connectorId: z.string(), kind: ConnectorKind, label: z.string(),
  reason: z.enum(['assigned', 'person', 'company', 'open', 'blocked', 'none']),
  account: z.string().nullable(), ownerName: z.string().nullable(), permissions: z.array(Perm).nullable(),
  status: z.enum(['ok', 'needs_reauth', 'revoked']).nullable(), connectable: z.boolean(),
})
export const BotConnsView = z.object({ canEdit: z.boolean(), only: z.boolean(), items: z.array(BotConnItem) })
export const ConnChoiceGroup = z.object({
  connectorId: z.string(), kind: ConnectorKind, label: z.string(), current: z.string().nullable(), effectiveText: z.string(),
  options: z.array(z.object({ connectionId: z.string(), kind: z.enum(['mine', 'company']), account: z.string(), permissions: z.array(Perm).nullable(), scopeText: z.string().nullable() })),
})
/** Kiểu đăng nhập của nguồn API (GĐ 5E): không có OAuth2. */
export const ApiAuthZ = z.object({ type: z.enum(['none', 'api_key', 'bearer', 'basic']), in: z.enum(['header', 'query']).optional(), name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() })
export const ApiOpView = z.object({ id: z.string(), name: z.string(), description: z.string(), kind: z.enum(['read', 'write']), method: z.string().nullable(), path: z.string().nullable(), enabled: z.boolean() })
export const SourcePreview = z.object({
  name: z.string(), baseUrl: z.string(), auth: ApiAuthZ, operations: z.array(ApiOpView), skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
  tooMany: z.object({ total: z.number().int(), tags: z.array(z.object({ name: z.string(), count: z.number().int() })) }).nullable(),
  /** GraphQL: endpoint đòi khoá để introspection; chọn kiểu đăng nhập, nhập khoá rồi xem trước lại. */
  needsKey: z.boolean(),
})
export const SourceDetail = z.object({
  connectorId: z.string(), kind: z.enum(['openapi', 'graphql']), label: z.string(), baseUrl: z.string(), auth: ApiAuthZ, operations: z.array(ApiOpView),
  specSourceUrl: z.string().nullable(), specFetchedAt: z.coerce.date().nullable(), company: z.boolean(), canManage: z.boolean(),
})
export const ApiSourceRow = z.object({
  connectorId: z.string(), kind: z.enum(['openapi', 'graphql']), label: z.string(), authType: z.enum(['none', 'api_key', 'bearer', 'basic']),
  /** '•••• ab12' của khoá của người xem; null khi chưa nhập hoặc không cần khoá. */
  keyHint: z.string().nullable(), status: ConnectionStatus.nullable(), company: z.boolean(), mine: z.boolean(), operations: z.number().int(), reloadable: z.boolean(),
  promotion: PromotionView.nullable(),
})
/** Đầu vào thêm nguồn API: đường dẫn hoặc nội dung dán (OpenAPI), endpoint (GraphQL). Khoá chỉ dùng cho introspection hay lưu, không bao giờ trả lại. */
export const SourceInputZ = z.object({
  kind: z.enum(['openapi', 'graphql']), url: z.string().trim().max(2000).optional(), text: z.string().max(2 * 1024 * 1024).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(), auth: ApiAuthZ.optional(), key: z.string().min(1).max(4000).optional(),
})
/** baseUrl: địa chỉ gốc của bản xem trước người dùng đã thấy; tệp tải lại ra địa chỉ khác thì server báo lỗi. */
export const SourceSaveZ = SourceInputZ.extend({ label: z.string().trim().min(1).max(80), auth: ApiAuthZ, enabled: z.array(z.string().max(80)).max(200), baseUrl: z.string().max(2000).optional() })
export type SourcePreviewT = z.infer<typeof SourcePreview>
/** Plugin GitHub (GĐ 5E): xem trước, danh sách, chi tiết, khác biệt khi kiểm bản mới. Không có thân skill. */
export const PluginTakenView = z.object({ type: z.enum(['skill', 'mcp']), name: z.string(), /** 'Skill' | 'Đổi tên vì trùng' | 'MCP từ xa' */ detail: z.string(), /** Mô tả skill, hoặc địa chỉ MCP (spec §C bước 4). */ description: z.string(), renamedFrom: z.string().nullable() })
export const PluginSkippedView = z.object({ path: z.string(), reason: z.string() })
export const PluginPreview = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('marketplace'), repoUrl: z.string(), commitSha: z.string(), plugins: z.array(z.object({ name: z.string(), description: z.string(), pick: z.string().nullable(), reason: z.string().nullable() })) }),
  z.object({ kind: z.literal('plugin'), repoUrl: z.string(), ref: z.string(), subdir: z.string(), commitSha: z.string(), name: z.string(), version: z.string(), description: z.string(), taken: z.array(PluginTakenView), skipped: z.array(PluginSkippedView) }),
])
export const PluginRow = z.object({ id: z.string(), name: z.string(), version: z.string(), commitShort: z.string(), skills: z.number().int(), sources: z.number().int(), company: z.boolean(), mine: z.boolean() })
export const PluginDetail = z.object({
  id: z.string(), name: z.string(), version: z.string(), description: z.string(), repoUrl: z.string(), ref: z.string(), subdir: z.string(), commitSha: z.string(),
  installerName: z.string(), createdAt: z.coerce.date(), company: z.boolean(), canManage: z.boolean(), scopeText: z.string(),
  skills: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
  sources: z.array(z.object({ connectorId: z.string(), label: z.string(), url: z.string().nullable(), connected: z.boolean() })),
  skipped: z.array(PluginSkippedView), promotion: PromotionView.nullable(),
})
export const PluginDiff = z.union([
  z.object({ upToDate: z.literal(true) }),
  z.object({ upToDate: z.literal(false), commitSha: z.string(), version: z.string(), added: z.array(z.string()), changed: z.array(z.string()), removed: z.array(z.string()) }),
])
export type PluginPreviewT = z.infer<typeof PluginPreview>
export type PluginRowT = z.infer<typeof PluginRow>
export type PluginDetailT = z.infer<typeof PluginDetail>
export type PluginDiffT = z.infer<typeof PluginDiff>
export type SourceDetailT = z.infer<typeof SourceDetail>
export type ApiSourceRowT = z.infer<typeof ApiSourceRow>
export const OrgSkillView = z.object({ id: z.string(), name: z.string(), description: z.string(), mandatory: z.boolean(), scopeText: z.string(), authorName: z.string().nullable(), updatedAt: z.coerce.date() })
export const PolicyView = z.object({ appKey: z.string(), label: z.string(), kind: ConnectorKind, blocked: z.boolean(), companyOnly: z.boolean(), noMemberConnect: z.boolean() })

/** GĐ 6B: khoá giọng. Khoá không bao giờ ra khỏi server; chỉ 4 ký tự cuối. */
export const VoiceKindZ = z.enum(['openai', 'elevenlabs', 'openai_compat', 'fpt'])
export const VoiceInfoZ = z.object({ id: z.string(), name: z.string(), language: z.string().optional(), gender: z.string().optional(), accent: z.string().optional(), own: z.boolean().optional() })
export const VoiceCredential = z.object({
  id: z.string(), label: z.string(), kind: VoiceKindZ, keyHint: z.string(),
  scope: z.enum(['org', 'personal']), canSpeak: z.boolean(), canListen: z.boolean(),
  /** Chỉ người quản lý được khoá mới thấy địa chỉ server tương thích. */
  baseUrl: z.string().nullable(), canManage: z.boolean(),
  status: z.enum(['ok', 'down', 'unknown']), voiceCount: z.number().int(),
  /** Giọng mặc định của khoá (khoá công ty: giọng mặc định của công ty nếu là khoá này; khoá riêng: cho bot ở space cá nhân). */
  defaultVoice: z.object({ id: z.string(), name: z.string() }).nullable().default(null),
  /** Đổi được giọng mặc định: quản trị với khoá công ty, chủ khoá với khoá riêng. */
  canSetDefault: z.boolean().default(false),
})
export const VoicePref = z.object({ readWith: z.enum(['bot', 'browser']), sttWith: z.string(), sttLang: z.enum(['vi-VN', 'en-US']) })
export const VoiceChoice = z.object({ credentialId: z.string(), label: z.string(), kind: VoiceKindZ, voices: z.array(VoiceInfoZ) })

/** NC6: bộ tài liệu trên trang Kho kiến thức. canEdit: thêm/sửa nguồn được; canArchive: lưu trữ được bộ. */
export const KbCollectionV = z.object({
  id: z.string(), scope: z.enum(['space', 'org']), spaceId: z.string().nullable(), name: z.string(), description: z.string(), forGuests: z.boolean(), showSourcesToGuests: z.boolean(),
  orgScope: z.object({ all: z.boolean(), spaceIds: z.array(z.string()), departmentIds: z.array(z.string()) }).nullable(),
  sources: z.number(), chunks: z.number(), processing: z.number(), errors: z.number(), required: z.boolean(), pages: z.number(), bots: z.array(z.object({ id: z.string(), name: z.string() })),
  updatedAt: z.coerce.date(), canEdit: z.boolean(), canArchive: z.boolean(),
  /** NC6d: số dữ kiện theo trạng thái chấm (null khi bộ chưa có dữ kiện) và số chủ đề lỗ hổng đang mở. */
  facts: z.object({ total: z.number(), covered: z.number(), partial: z.number(), missing: z.number() }).nullable(), openGaps: z.number(),
})
export const KbSourceV = z.object({
  id: z.string(), collectionId: z.string(), kind: z.enum(['file', 'url', 'note', 'page']), title: z.string(), url: z.string().nullable(), mime: z.string().nullable(),
  status: z.enum(['pending', 'processing', 'ready', 'ready_lexical', 'error']), error: z.string().nullable(), chunkCount: z.number(), charCount: z.number(),
  addedByName: z.string(), createdAt: z.coerce.date(), processedAt: z.coerce.date().nullable(), size: z.number().nullable(),
  /** NC6d: nguồn tạo từ chủ đề lỗ hổng: id và tên chủ đề (không có tên khi chủ đề đã bị xoá hay người xem không đọc được). */
  gapTopicId: z.string().nullable(), gapTopicTitle: z.string().optional(),
  syncId: z.string().nullable(), externalUrl: z.string().nullable(), externalPath: z.string().nullable(),
})
/** NC6b: Thủ thư. */
export const LibStateV = z.object({
  collectionId: z.string(), enabled: z.boolean(), lastRun: LibrarianRun.nullable(), distilledAt: z.coerce.date().nullable(), runRequestedAt: z.coerce.date().nullable(), running: z.boolean(),
  dismissedTopics: z.array(z.string()), stewards: z.array(z.object({ userId: z.string(), name: z.string() })),
  hasHelper: z.boolean(), canWrite: z.boolean(), canManage: z.boolean(), scope: z.enum(['space', 'org']),
})
const KbStatusZ = z.enum(['pending', 'processing', 'ready', 'ready_lexical', 'error'])
export const PageCiteV = PageCite.extend({ title: z.string().nullable() })
export const PageListItemV = z.object({ sourceId: z.string(), title: z.string(), status: KbStatusZ, humanEdited: z.boolean(), revision: z.number(), stale: z.boolean(), hasProposal: z.boolean(), sourceCount: z.number(), updatedAt: z.coerce.date().nullable() })
export const PageViewV = z.object({
  sourceId: z.string(), collectionId: z.string(), title: z.string(), body: z.string(), cites: z.array(PageCiteV), revision: z.number(), status: KbStatusZ,
  humanEditedAt: z.coerce.date().nullable(), humanEditedByName: z.string().nullable(), stale: z.boolean(),
  proposal: z.object({ id: z.string(), reason: z.enum(['stale', 'conflict']), createdAt: z.coerce.date() }).nullable(), updatedAt: z.coerce.date().nullable(),
})
export const RevisionItemV = z.object({ id: z.string(), revision: z.number(), title: z.string(), author: z.string(), authorName: z.string().nullable(), note: z.string(), createdAt: z.coerce.date() })
export const RevisionV = RevisionItemV.extend({ pageId: z.string(), body: z.string(), cites: z.array(PageCite) })
export const ProposalItemV = z.object({ id: z.string(), pageId: z.string(), pageTitle: z.string(), reason: z.enum(['stale', 'conflict']), createdAt: z.coerce.date() })
export const ProposalV = z.object({
  id: z.string(), pageId: z.string(), collectionId: z.string(), title: z.string(), body: z.string(), cites: z.array(PageCiteV), reason: z.enum(['stale', 'conflict']), status: z.string(),
  baseRevision: z.number(), currentRevision: z.number(), changed: z.boolean(), current: z.object({ title: z.string(), body: z.string() }), createdAt: z.coerce.date(),
})
export const IssueV = z.object({
  id: z.string(), kind: LintKind, subjectId: z.string(), refs: z.array(z.object({ id: z.string(), title: z.string().nullable(), kind: z.string().nullable() })), detail: z.string(),
  status: z.enum(['open', 'resolved', 'dismissed']), firstSeenAt: z.coerce.date(), lastSeenAt: z.coerce.date(),
})
export const ReviewItemV = z.object({ id: z.string(), week: z.string(), sections: z.record(z.string(), z.unknown()), notifiedAt: z.coerce.date().nullable(), createdAt: z.coerce.date() })
export const ReviewV = z.object({ id: z.string(), collectionId: z.string(), week: z.string(), sections: z.record(z.string(), z.unknown()), notifiedAt: z.coerce.date().nullable(), labels: z.record(z.string(), z.string().nullable()) })
export const KbHitV = z.object({
  chunkId: z.string(), sourceId: z.string(), collectionId: z.string(), title: z.string(), loc: KbLoc, text: z.string(), score: z.number(),
  via: z.enum(['lexical', 'vector', 'both']), similarity: z.number().nullable(),
})
export const KbChunkV = z.object({ id: z.string(), sourceId: z.string(), collectionId: z.string(), collectionName: z.string(), title: z.string(), loc: KbLoc, ord: z.number(), text: z.string(),
  externalUrl: z.string().nullable(), syncKind: z.enum(['drive', 'github', 'website']).nullable() })
/** NC6c: đồng bộ định kỳ của Kho. */
export const KbSyncScheduleV = z.object({ every: z.enum(['hour', '6h', 'day', 'week']), at: z.string().optional(), weekday: z.number().int().min(0).max(6).optional() })
export const KbSyncKindV = z.enum(['drive', 'github', 'website'])
const KbSyncStatsV = z.object({ added: z.number(), updated: z.number(), removed: z.number(), unchanged: z.number(), failed: z.number() })
export const KbSyncV = z.object({ id: z.string(), collectionId: z.string(), kind: KbSyncKindV, title: z.string(), config: z.record(z.string(), z.unknown()), schedule: KbSyncScheduleV,
  scheduleText: z.string(), paused: z.boolean(), hasSecret: z.boolean(), running: z.boolean(), queued: z.boolean(), nextRunAt: z.string().nullable(), lastRunAt: z.string().nullable(),
  lastStatus: z.enum(['ok', 'partial', 'error', 'needs_reauth']).nullable(), lastError: z.string().nullable(), lastStats: KbSyncStatsV.nullable(),
  sourceCount: z.number(), chunkCount: z.number(), createdByName: z.string(), canEdit: z.boolean(), canRun: z.boolean(), canTakeOver: z.boolean() })
export const KbSyncRunV = z.object({ id: z.string(), trigger: z.enum(['schedule', 'manual']), status: z.enum(['ok', 'partial', 'error', 'needs_reauth']),
  stats: KbSyncStatsV, error: z.string().nullable(), items: z.array(z.object({ title: z.string(), change: z.enum(['added', 'updated', 'removed', 'failed']), reason: z.string().optional() })),
  startedAt: z.string(), finishedAt: z.string() })
export const KbDriveStatusV = z.object({ googleReady: z.boolean(), connectorId: z.string().nullable(),
  connection: z.object({ id: z.string(), accountLabel: z.string(), status: z.enum(['ok', 'needs_reauth', 'revoked']) }).nullable() })

export const KbSyncConfigDraft = z.object({ recursive: z.boolean().optional(), branch: z.string().max(200).optional(), path: z.string().max(500).optional(), exts: z.array(z.string().max(10)).max(20).optional(),
    mode: z.enum(['sitemap', 'prefix']).optional(), sitemapUrl: z.string().max(2000).optional(), prefix: z.string().max(2000).optional(), maxPages: z.number().int().min(1).max(500).optional() })
export const KbSyncDraft = z.object({ collectionId: z.string(), kind: KbSyncKindV, link: z.string().max(2000), config: KbSyncConfigDraft.default({}),
  token: z.string().max(500).optional() })


/** NC6d: dữ kiện bắt buộc của bộ và kết quả kiểm độ phủ (khớp KbFactView). */
export const KbFactV = z.object({
  id: z.string(), collectionId: z.string(), question: z.string(), expected: z.string(), keywords: z.array(z.string()),
  status: z.enum(['unchecked', 'queued', 'checking', 'covered', 'partial', 'missing', 'error']), verdictBy: z.enum(['model', 'keywords']).nullable(), reason: z.string().nullable(),
  evidence: z.array(z.object({ chunkId: z.string(), sourceId: z.string(), title: z.string(), loc: KbLoc })), checkedAt: z.string().nullable(), position: z.number(),
})
export const KbFactItemZ = z.object({ question: z.string().min(1).max(500), expected: z.string().max(1000), keywords: z.array(z.string().max(100)).max(10) })
export const KbFactPatchZ = z.object({ id: z.string(), question: z.string().min(1).max(500).optional(), expected: z.string().max(1000).optional(), keywords: z.array(z.string().max(100)).max(10).optional() })

/** NC6d: chủ đề lỗ hổng tri thức (khớp KbGapTopic). */
export const KbGapTopicV = z.object({
  id: z.string(), spaceId: z.string(), title: z.string(), status: z.enum(['open', 'dismissed', 'covered']), collectionIds: z.array(z.string()),
  questionCount: z.number(), runCount: z.number(), botIds: z.array(z.string()), lastAskedAt: z.string(), createdAt: z.string(), examples: z.array(z.string()),
  guest: z.boolean(), coveredSourceId: z.string().nullable(), draftState: z.enum(['none', 'queued', 'drafting', 'ready', 'error']), newSinceCovered: z.number(),
})
export const KbGapQuestionV = z.object({
  logId: z.string(), runId: z.string().nullable(), botId: z.string(), query: z.string(), hits: z.number(), topSimilarity: z.number().nullable(),
  answerCited: z.boolean().nullable(), guest: z.boolean(), createdAt: z.string(), collectionIds: z.array(z.string()),
})
/** Chủ đề kèm nháp FAQ (đã giải mã), chỗ trống còn lại trong nháp và 20 câu hỏi gần nhất. */
export const KbGapDetailV = z.object({
  topic: KbGapTopicV,
  draft: z.object({ title: z.string(), body: z.string(), note: z.string().nullable(), error: z.string().nullable(), edited: z.boolean(), at: z.string().nullable(), model: z.string().nullable() }).nullable(),
  /** Lý do lỗi viết nháp (cả khi chưa từng có nháp). canEdit: người xem là thành viên space của chủ đề (quản trị ngoài space thì false). */
  draftError: z.string().nullable(), canEdit: z.boolean(), spaceName: z.string().nullable(),
  blanks: z.array(z.string()), questions: z.array(KbGapQuestionV),
})
