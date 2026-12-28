import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { actionHash, byToRun, claimOwnPermit, claimPermit, colByName, effectiveMode, settleLive, type Tx, findTable, forwardCard, addRoutinePermit, findRoutinePermit, permitKeyHash, readDecisionPermit, routineOfRun, touchRoutinePermit, RoutineError, peopleBehindRun, chimedIn, touchesApiChat, readDecisionNote, setDecisionNote, getRow, spacePeople, valuesToNames, listRules, readDecision, recordDecision, routineTimezone, schema, setDecisionReason, setDecisionSummary, type Db, type Decision, type DecisionSource, type Delegation, type Mode, tableHasActiveTrigger, findIssue, resolveIssueTable, TableError, type IssueTable, issueWorkOfRun, markReadPrivate } from '@aris/db'
import { ISSUE_STATUS_ROLES } from '@aris/contracts/tables'
import { FLEET_HARD_TOOLS, FLEET_TOOLS, type Fleet } from '../bots/fleet.ts'
import { SETTINGS_TOOL, type BotSettings } from '../bot-settings.ts'
import type { BridgeCall, BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'
import type { Projector } from '../projector.ts'
import type { WorkflowTools } from '../workflow-tools.ts'
import { SUBAGENT_WORKFLOW_DENIED, type WorkflowCallTools } from '../workflow-call-tools.ts'
import { isGuestSession, privateSession, type SessionKey } from '../session-key.ts'
import { parseRequest, REQUEST_APPROVAL_LIMITS, REQUEST_APPROVAL_TOOL, resolveApprovers, stillMembers, TOO_MANY } from './request-approval.ts'
import { isRoomSession, isSealedSession } from '../session-thread.ts'
import { SEALED_ALLOW_USE_TOOL, SEALED_TOOL_DENIED, sealedToolAllowed } from '../sealed/policy.ts'
import { permitTarget } from './permit-key.ts'
import { guestVerdict } from '../guest/policy.ts'
import { ROOM_TRIGGER, roomVerdict } from './room.ts'
import { isTestMemoryWrite, TEST_AUTO_DENIED, TEST_TOOL_DENIED, testVerdict } from './test.ts'
import { TEST_MEMORY_DENIED, type TestSessions } from '../bot-test/spec-source.ts'
import { cardRuleKey, cellText, TABLE_HARD_REASON, TABLE_HARD_TOOLS, WORKFLOW_HARD_REASON, WORKFLOW_HARD_TOOLS, WORKFLOW_SAVE_TOOL, RUN_WORKFLOW_TOOL, RUN_WORKFLOW_REASON, PUBLISH_DATA_REASON, SCHEDULE_TOOLS, summarize, updateRowSummary, publishDataLines, publishDataItems, dataLine, PUBLIC_DATA_WARNING, writeOwner, type ConnectorOp } from './classify.ts'
import type { AutoInput } from './auto.ts'
import { shellNet } from './shell-floor.ts'
import { BLOCKED, decide, floorReason, NET_TOOLS, ruleMatches, urlKey, urlOf, usesSecrets, type AutoAnswer } from './policy.ts'
import { canControl } from '../computers/teach.ts'
import { canDecide, canDecideAsPerson, canDecideAsDelegate, canDecideOwned } from './who.ts'
import { workVerdict } from './work-policy.ts'
import { isOwnerTurn, othersInGroupTurn, SAVE_SKILL_TOOL, SKILL_DENIED } from '../skill-save.ts'
import { FLOOR_UNREADABLE } from './shell-floor.ts'
import { REPEAT_DENIED, type RepeatGuard } from './repeat-guard.ts'
import { ALREADY_DECIDED, CANCELLED, DENIED, PARKED_WAITING, PERMIT_USED, SPAWN_HERE, type CancelReason } from './texts.ts'

export type GateDecision = 'once' | 'always' | 'deny' | 'here' | 'routine'
/** external: thao tác được nhường cho bộ duyệt máy ngoài (2E). */
/** park: runtime hay runner sắp mất khi thẻ còn chờ; lượt đã đỗ trong DB, bridge dừng lượt và không chờ nối lại. */
export type GateResult = { verdict: 'allow'; external?: true; /** Kết quả mang nội dung từ ngoài: bridge ghi kèm khi lưu toàn văn. */ taint?: string } | { verdict: 'deny'; reason: string } | { verdict: 'park' }
/** Phần của thẻ mà phần kiểm quyền cần; thẻ chờ nóng và thẻ đỗ dựng lại từ DB đều có. */
export type Answerable = Omit<Waiting, 'resolve' | 'done'>
type Outcome = { decision: 'once' | 'always' | 'deny' | 'here' | 'routine' | 'timeout' | 'cancelled' | 'parked'; userId?: string; summary?: string; why?: CancelReason; /** `answer` đã ghi kết quả vào DB: `ask` không ghi lại. */ settled?: true }

/** "Cho phép một lần" chỉ dùng lại được trong 10 phút khi tool bị gọi lại. */
const ONCE_TTL_MS = 10 * 60_000
/** Tool tới máy ngoài mà bộ duyệt 2E đã hỏi theo lệnh, thư mục, site. */
const EXTERNAL_TOOLS = new Set(['shell', 'list_files', 'read_file', 'write_file', 'edit_file', 'search_files', 'attach_file', 'browser_navigate', 'open_path', 'launch_app'])
/** Đổi cài đặt của bot: luôn hỏi, kể cả ở Không hỏi hay có luật Allow. */
/** Bảng dữ liệu (NC18): xoá dòng, tạo bảng, đổi cột luôn hỏi và không có "Luôn cho phép". Thêm và sửa dòng thì có luật theo bảng. */
const ISSUE_FIELDS = ['title', 'status', 'assignee', 'priority', 'due', 'description'] as const
const TABLE_RULE_TOOLS = new Set(['add_rows', 'update_row', 'create_issue', 'update_issue', 'claim_issue'])
/** secret_request gọi ra ngoài bằng bí mật đã lưu: cũng luôn hỏi. */
const SECRET_REQUEST_TOOL = 'secret_request'
const SECRET_REQUEST_REASON = 'Yêu cầu này dùng bí mật đã lưu nên luôn cần duyệt'
const HARD_TOOLS = new Set([SECRET_REQUEST_TOOL, REQUEST_APPROVAL_TOOL, SETTINGS_TOOL, ...FLEET_HARD_TOOLS, ...TABLE_HARD_TOOLS, ...WORKFLOW_HARD_TOOLS])
/** Thẻ không bao giờ tạo luật "Luôn cho phép", lời gọi lặp đã áp dụng thì cho qua. NC25b: run_workflow (cứng trừ khi được tự gọi, xem decideCall). */
const ONCE_ONLY_TOOLS = new Set([...HARD_TOOLS, RUN_WORKFLOW_TOOL])
/** Lịch và nhắc hẹn sau này chạy thành chuỗi mới: trong lượt do bot giao hoặc lượt routine của bot con thì luôn hỏi, tránh vượt giới hạn giao việc và sàn 30 phút. */
const CHAIN_ESCAPE_TOOLS = new Set(['schedule_create', 'schedule_update', 'schedule_cancel', 'remind_me'])
const FLEET_HARD_REASON = 'Việc này luôn hỏi bạn, kể cả ở chế độ Không hỏi'
const CHAIN_ESCAPE_REASON = 'Việc do bot khác giao: đổi lịch hoặc nhắc hẹn sẽ mở chuỗi mới ngoài giới hạn giao việc nên luôn cần bạn duyệt'
/** dsh coi mọi tin có nguồn user là người (routine và bot giao cũng đi qua đó): cửa này mới biết lượt thật do ai chạy. complete, blocked vẫn cho vì vòng goal cần báo kết quả. */
/** Nguồn nội dung ngoài mà một lệnh shell mang vào lượt, nếu có. */
function shellTaint(args: unknown): string | undefined {
  const { command, cwd } = (args ?? {}) as { command?: unknown; cwd?: unknown }
  if (typeof command !== 'string') return undefined
  if (shellNet(command).fetches) return 'web'
  return /(^|[\s/'"=<>])(?:[Dd]ownloads\/|Downloads(?=$|[\s'";&|)<>]))/.test(command) || (typeof cwd === 'string' && /(^|\/)[Dd]ownloads(\/|$)/.test(cwd)) ? 'tệp tải về' : undefined
}

/** Đọc nội dung chỉ người của lượt được thấy (hoặc câu trả lời của bot khác, có thể mang nội dung đó). */
const PRIVATE_READS = new Set(['recall_memory', 'search_history', 'read_history', 'message_bot', 'read_bot_message'])
const READ_PRIVATE_REASON = 'Lượt này đã đọc dữ liệu riêng, chữ ghi ra chỗ người khác đọc được cần bạn duyệt'
/** Luôn đưa chữ hay tệp của bot tới chỗ người khác đọc được: cả space, hoặc bot khác (bot đó ghi tiếp được). */
const TEXT_TOOLS = new Set(['publish_app', 'create_issue', 'create_table', 'change_table_columns', 'schedule_create', 'schedule_update', 'remind_me', 'run_workflow', 'message_bot', 'handoff_to_bot', 'attach_file'])
const hasText = (v: unknown): boolean => (typeof v === 'string' ? v !== '' : !!v && typeof v === 'object' && Object.values(v).some(hasText))
function writesText(tool: string, args: unknown, op: ConnectorOp | null | undefined): boolean {
  if (TEXT_TOOLS.has(tool)) return true
  if (tool === 'use_tool') return !!op && op.kind !== 'read'
  const a = (args && typeof args === 'object' ? args : {}) as { title?: unknown; description?: unknown; values?: unknown; rows?: unknown }
  if (tool === 'update_issue') return a.title !== undefined || a.description !== undefined
  return (tool === 'update_row' && hasText(a.values)) || (tool === 'add_rows' && hasText(a.rows))
}
const needsDirectHuman = (tool: string, args: unknown) => tool === 'create_goal' || (tool === 'update_goal' && ['edit', 'pause', 'resume'].includes(String((args as { action?: unknown } | null)?.action)))
const GOAL_HUMAN_REASON = 'Goal chỉ tạo hoặc sửa được khi người dùng trực tiếp yêu cầu trong chat. Lượt này do lịch hoặc bot khác chạy: làm việc ngay trong lượt, không dùng goal.'
const CHILD_ROUTINE_REASON = 'Lịch của bot con đang chạy: đổi lịch hoặc nhắc hẹn từ lượt này có thể vượt giới hạn lịch của bot con nên luôn cần bạn duyệt'

/** Số lượt gần nhất còn nhớ URL đã mở. Runtime khởi động lại thì quên, nên hỏi nhiều hơn chứ không lỏng hơn. */
const URL_RUNS = 1000

const CALLS = ['approval.check', 'approval.request', 'run.taint', 'run.inheritTaint'] as const
export const isApprovalCall = (tool: string) => (CALLS as readonly string[]).includes(tool)

const NO_RIGHT = 'bạn không có quyền duyệt thao tác của bot này'

/**
 * Thẻ có chuyển cho người duyệt thay được không. 'never': việc dùng thứ riêng của một người (kết nối riêng, chạy quy trình dưới tên họ, bí mật, máy ngoài, phiên thử).
 * 'critical': cần người giao tích "Cả việc quan trọng". Phòng, API, khách không chuyển: `syncDelegate` chỉ nhận thread bot và nhóm.
 */
export function delegationOf(p: { privateOnly: boolean; critical: boolean }): Delegation {
  return p.privateOnly ? 'never' : p.critical ? 'critical' : 'normal'
}

/** Phần thêm của thẻ `request_approval` và cột tương ứng trên quyết định. */
interface RequestInfo { card: { title: string; detail: string; approvers: string[]; forwarded: boolean }; approverIds: string[] | null; forward: boolean }

interface Waiting { /** Đối tượng thẻ đang hiện: `forward` sửa tại chỗ để lần cập nhật cuối không ghi đè. */ card?: Record<string, unknown>; /** Lượt của lời gọi, để đỗ cả lượt. */ runId?: string; /** Tin của thẻ, để CardSweeper tìm theo `message_id`. */ messageId?: string; /** Phiên gọi tool: Dừng hay tin mới ở một phiên chỉ huỷ thẻ của phiên đó, dù cùng bot. */ session: SessionKey; botId: string; spaceId: string; orgId: string; tool: string; summary: string; /** Thẻ không cho "Luôn cho phép" (shell có bí mật). */ noAlways?: boolean; /** use_tool: luật theo tên thao tác thay vì tóm tắt. */ ruleKey?: string; /** use_tool trên kết nối riêng: chỉ người này duyệt (R14). */ onlyUser?: string; /** Space đặt tối thiểu Hỏi lúc đăng thẻ. */ spaceAsk?: boolean; /** Thẻ không có dòng quyết định trong DB: chặn người thứ hai bằng cờ này. */ claimed?: boolean; resolve(o: Outcome): void; done: Promise<GateResult> }

/** Cửa duyệt trước mỗi lần gọi tool: đọc chế độ, luật, taint; hỏi người bằng thẻ khi cần. */
export class Gate {
  private waiting = new Map<string, Waiting>()
  private urls = new Map<string, Set<string>>()

  constructor(private o: {
    db: Db; master: Buffer; projector: Pick<Projector, 'postCard' | 'updateCard'> & Partial<Pick<Projector, 'updateCardIf'>>; timeoutMs?: number
    /** Thẻ đỗ (lượt đã đỗ khi runtime chết): không còn lời chờ trong bộ nhớ, bấm thẻ đi qua đây. */
    redact?: (botId: string) => Promise<(t: string) => string>
    parking?: { cardOf?(messageId: string): Promise<Record<string, unknown> | undefined>; load(decisionId: string): Promise<Answerable | undefined>; answer(p: { decisionId: string; userId: string; allow: boolean; onWin?: (tx: Tx) => Promise<void> }): Promise<boolean> }
    /** Lời gọi kế tiếp của bot chạy trên máy ngoài (2E), theo máy thực sự được chọn. */
    isExternal?(botId: string): Promise<boolean>
    /** Approval model cho chế độ Tự động. */
    judge?(p: AutoInput): Promise<AutoAnswer>
    /** Kiểm và hiện so sánh của tool đổi cài đặt bot. */
    settings?: Pick<BotSettings, 'preview' | 'edit'>
    /** Quản lý bot con (4B): quyền, và thẻ của các tool cứng. */
    fleet?: Pick<Fleet, 'authorize' | 'preview' | 'edit'>
    /** NC24: thẻ của save_workflow_draft (so với nháp cũ). Ném BAD_PARAMS khi tham số hỏng: cửa duyệt từ chối ngay, không hiện thẻ. */
    workflows?: Pick<WorkflowTools, 'preview'>
    /** NC25b: thẻ và quyền của run_workflow (kiểm theo người của lượt). Ném BAD_PARAMS khi không gọi được: từ chối ngay, không hiện thẻ. */
    workflowCalls?: Pick<WorkflowCallTools, 'preview'>
    /** Kết nối (5A): thao tác use_tool sẽ gọi, theo người của lượt. */
    connectorOp?(p: { botId: string; session: SessionKey; runId?: string; toolCallId?: string; name: string }): Promise<ConnectorOp | null>
    /** Lượt khách (GĐ 6D) đang chạy của phiên khách, đúng lượt của lời gọi; không có là lượt đã kết thúc hay lượt khác (từ chối hết). */
    guest?(session: SessionKey, runId: string | undefined): { docsOnly: boolean; peers?: number } | undefined
    /** NC5: chặn lời gọi đã lỗi liên tiếp quá ngưỡng trong lượt. */
    repeat?: RepeatGuard
    /** NC16: phiên chạy thử dùng chế độ duyệt của spec, chặn tool giao việc/gửi ra ngoài/đổi cài đặt, và (câu thử) tự từ chối thao tác cần duyệt. */
    tests?: Pick<TestSessions, 'get'>
    /** Q1: chat mật có được gọi use_tool đọc không. Mặc định theo công tắc; chỉ test đặt. */
    sealedUseTool?: boolean
  }) {}

  /** relatedRunIds: lượt khác cùng bot mà lời gọi này mang theo; sàn và nhiễm lấy chặt nhất, quyết định vẫn ghi theo runId. */
  async check(p: CheckInput): Promise<GateResult> {
    // Trò chuyện mật (GĐ 3 đợt 4): ngoài danh sách trắng thì từ chối trước mọi luật, chế độ duyệt, model tự duyệt, và không ghi tóm tắt tham số.
    const session = p.session ?? privateSession(p.botId)
    const sealed = await isSealedSession(this.o.db, session).catch(() => null)
    if (sealed === null || (sealed && !(await this.sealedAllows(p, session)))) return { verdict: 'deny', reason: SEALED_TOOL_DENIED }
    // NC5: lời gọi đã lỗi liên tiếp quá ngưỡng trong lượt này bị từ chối ngay, không hỏi người, ghi vào nhật ký (nguồn rule).
    if (p.runId && this.o.repeat?.blocked(p.runId, p.tool, p.args)) {
      if (sealed) return { verdict: 'deny', reason: REPEAT_DENIED }
      const [bot] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, p.botId))
      const [run] = await this.o.db.select({ id: schema.run.id }).from(schema.run).where(eq(schema.run.id, p.runId))
      if (bot) return this.denyByRule(p, run, bot, REPEAT_DENIED)
      return { verdict: 'deny', reason: REPEAT_DENIED }
    }
    const r = await this.decideCall(p)
    if (r.verdict !== 'allow') return r
    this.remember(p)
    if (p.runId) this.o.repeat?.register(p.runId, p.toolCallId, p.tool, p.args)
    // Lệnh shell tải từ mạng: nhiễm lượt trước khi lệnh chạy (lệnh lỗi hay quá giờ vẫn tính). Ghi không được thì lệnh không chạy.
    const source = p.tool === 'shell' ? shellTaint(p.args) : undefined
    if (!source || !p.runId) return r
    await this.taint({ botId: p.botId, runId: p.runId, source })
    return { ...r, taint: source }
  }

  /** Danh sách trắng của chat mật; use_tool (khi mở) chỉ thao tác đọc, không tra được loại thì coi là không đọc. */
  private async sealedAllows(p: CheckInput, session: SessionKey): Promise<boolean> {
    if (!sealedToolAllowed(p.tool, this.o.sealedUseTool ?? SEALED_ALLOW_USE_TOOL)) return false
    if (p.tool !== 'use_tool') return true
    const name = (p.args as { name?: unknown } | null)?.name
    if (typeof name !== 'string' || !this.o.connectorOp) return false
    const op = await this.o.connectorOp({ botId: p.botId, session, runId: p.runId, toolCallId: p.toolCallId, name }).catch(() => null)
    return op?.kind === 'read'
  }

  /** Ghi URL đầy đủ vừa được phép mở (tự cho phép hoặc người duyệt) trong lượt. */
  private remember(p: { runId?: string; tool: string; args: unknown }) {
    const u = NET_TOOLS.has(p.tool) ? urlOf(p.args) : null
    if (!p.runId || !u) return
    const set = this.urls.get(p.runId) ?? new Set<string>()
    this.urls.delete(p.runId)
    this.urls.set(p.runId, set.add(urlKey(u)))
    if (this.urls.size > URL_RUNS) this.urls.delete(this.urls.keys().next().value!)
  }

  /** Từ chối trước mọi luật (save_skill ngoài lượt chủ bot, tool bot con thiếu quyền): vẫn ghi vào nhật ký với nguồn rule. */
  private async denyByRule(p: CheckInput, run: { id: string } | undefined, bot: { spaceId: string }, reason: string): Promise<GateResult> {
    if (p.runId && run && p.toolCallId) {
      await this.o.db.transaction((tx) => recordDecision(tx, this.o.master, {
        spaceId: bot.spaceId, botId: p.botId, runId: p.runId!, toolCallId: p.toolCallId, tool: p.tool, summary: summarize(p.tool, p.args), verdict: 'deny', source: 'rule', reason,
      }))
    }
    return { verdict: 'deny', reason }
  }

  private async decideCall(p: CheckInput): Promise<GateResult> {
    const db = this.o.db
    // Không có khoá thì là phiên riêng của bot (đường gọi trực tiếp, không qua bridge).
    const session = p.session ?? privateSession(p.botId)
    // Phiên khách: chỉ danh sách trắng, không thẻ, không luật, không chế độ duyệt của bot.
    if (isGuestSession(session)) return guestVerdict(p.tool, this.o.guest?.(session, p.runId))
    const [realBotRow] = await db.select().from(schema.bot).where(eq(schema.bot.id, p.botId))
    if (!realBotRow) throw new HandError('NOT_FOUND', 'không có bot')
    // NC16: phiên chạy thử lấy chế độ duyệt của spec (nháp), còn sàn Hỏi của lượt (approval_floor) vẫn ép Hỏi như lượt phòng.
    const ts = await this.o.tests?.get(session) ?? null
    const bot = ts ? { ...realBotRow, approvalMode: ts.spec.approvalMode } : realBotRow
    const [pol] = await db.select({ min: schema.spaceApprovalPolicy.minMode }).from(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, bot.spaceId))
    const ids = [...new Set([p.runId, ...(p.relatedRunIds ?? [])])].filter((x): x is string => !!x)
    const rows = ids.length ? await db.select({ id: schema.run.id, botId: schema.run.botId, tainted: schema.run.tainted, source: schema.run.taintSource, floor: schema.run.approvalFloor, trigger: schema.run.trigger, userId: schema.run.userId, startedBy: schema.run.startedBy, othersJoined: schema.run.othersJoined, readPrivate: schema.run.readPrivate, fromWork: schema.run.fromWork }).from(schema.run).where(inArray(schema.run.id, ids)) : []
    const run = rows.find((r) => r.id === p.runId)
    if (ts && testVerdict(p.tool) === 'deny') return this.denyByRule(p, run, bot, TEST_TOOL_DENIED)
    if (ts && isTestMemoryWrite(p.tool)) return this.denyByRule(p, run, bot, TEST_MEMORY_DENIED)
    if (needsDirectHuman(p.tool, p.args) && run?.trigger !== 'user') return this.denyByRule(p, run, bot, GOAL_HUMAN_REASON)
    // NC25b: agent con dùng lượt của cha nhưng không gọi workflow (runtime từ chối lần nữa): không thẻ.
    if (p.subagent && p.tool === RUN_WORKFLOW_TOOL) return this.denyByRule(p, run, bot, SUBAGENT_WORKFLOW_DENIED)
    // Lượt chính trước để nguồn nhiễm và lý do ưu tiên lượt chính. Lượt liên quan phải cùng bot.
    const carried = [...(run ? [run] : []), ...rows.filter((r) => r.id !== p.runId && r.botId === p.botId)]
    // GĐ 6E3: lượt phòng Thành viên (hay lời gọi mang theo lượt phòng): chỉ danh sách trắng, trước mọi luật/chế độ duyệt; tool trong danh sách vẫn qua cửa như thường (nhiễm, sàn Hỏi).
    if (carried.some((r) => r.trigger === ROOM_TRIGGER)) { const no = roomVerdict(p.tool); if (no) return no.verdict === 'deny' ? this.denyByRule(p, run, bot, no.reason) : no }
    // GĐ 4: việc nền bị từ chối một số tool, trước mọi luật Cho phép.
    if (carried.some((r) => r.trigger === 'work')) { const no = workVerdict(p.tool); if (no) return this.denyByRule(p, run, bot, no.reason) }
    // save_skill ghi thư viện skill của chủ bot (dùng ở space và bot khác): chỉ trong lượt chính chủ bot nhắn, lượt khác từ chối luôn, không thẻ.
    if (p.tool === SAVE_SKILL_TOOL && (!isOwnerTurn(carried, bot.ownerId) || await othersInGroupTurn(db, carried, bot.ownerId))) return this.denyByRule(p, run, bot, SKILL_DENIED)
    // Tool quản lý bot con: kiểm quyền trước mọi thứ khác, cả tool đọc.
    if (FLEET_TOOLS.has(p.tool)) {
      if (!this.o.fleet) return { verdict: 'deny', reason: 'Quản lý bot con chưa được bật trên runtime này.' }
      const why = await this.o.fleet.authorize(p.botId, carried)
      if (why) return this.denyByRule(p, run, bot, why)
    }
    const dirty = carried.find((r) => r.tainted)
    const floors = carried.flatMap((r) => (r.floor ? [r.floor as Mode] : []))
    // NC16: phiên thử tự ép Hỏi, không dựa vào run.approvalFloor (luật Cho phép, Không hỏi, Tự động đều không bỏ qua được).
    if (ts) floors.push('ask')
    const floor = floors.length ? floors.reduce((a, b) => effectiveMode(a, b)) : null
    let rules = await db.transaction((tx) => listRules(tx, { spaceId: bot.spaceId, botId: p.botId }))
    const external = EXTERNAL_TOOLS.has(p.tool) && !!(await this.o.isExternal?.(p.botId))
    const timezone = SCHEDULE_TOOLS.has(p.tool) ? await db.transaction((tx) => routineTimezone(tx, `bot:${p.botId}`)) : undefined
    const name = (p.args as { name?: unknown } | null)?.name
    const op = p.tool === 'use_tool' && this.o.connectorOp ? (typeof name === 'string' ? await this.o.connectorOp({ botId: p.botId, session, runId: p.runId, toolCallId: p.toolCallId, name }) : null) : undefined
    // GĐ 4: việc nền đã đọc dữ liệu riêng thì không tự ghi chữ ra chỗ người khác đọc. Xét cờ trước khi lời gọi này bật nó.
    const privateWork = carried.some((r) => r.trigger === 'work' || r.fromWork) && carried.some((r) => r.readPrivate)
    const leaking = privateWork && writesText(p.tool, p.args, op)
    // Ghi cờ trước khi cho phép: ghi lỗi thì không cho đọc.
    if ((op?.owner || PRIVATE_READS.has(p.tool)) && carried.length) {
      try { await markReadPrivate(db, carried.map((r) => r.id)) } catch (e) {
        console.error('[approval] không ghi được cờ đã đọc dữ liệu riêng', e)
        return { verdict: 'deny', reason: 'Chưa ghi nhận được việc đọc dữ liệu riêng nên chưa cho chạy. Thử lại sau.' }
      }
    }
    // Space đặt tối thiểu Hỏi: luật "Luôn cho phép" gắn tên do người sở hữu kết nối riêng tự đặt chỉ còn tác dụng khi người đó điều khiển được bot.
    const spaceAsk = (pol?.min ?? 'never') === 'ask'
    const owner = writeOwner(p.tool, op)
    if (spaceAsk && owner && !(await canControl(db, p.botId, owner))) rules = rules.filter((r) => !(r.effect === 'allow' && r.createdBy === owner))
    let summary = summarize(p.tool, p.args, timezone, op)
    let request: RequestInfo | undefined
    if (p.tool === REQUEST_APPROVAL_TOOL) {
      if (p.subagent || !p.runId || !p.toolCallId || await isRoomSession(db, session) || await this.isWatchRun(p.runId)) return { verdict: 'deny', reason: 'Chỗ này không xin duyệt được.' }
      try {
        const q = parseRequest(p.args)
        const redact = this.o.redact ? await this.o.redact(p.botId) : (t: string) => t
        const title = redact(q.title), detail = redact(q.detail)
        summary = `${title}\n\n${detail}`
        // Xét mọi lượt của lời gọi (goal chạy qua nhiều lượt). Lời gọi đã có quyết định thì không xét lại người chen vào sau.
        const ids = [...new Set([p.runId, ...carried.map((r) => r.id)])]
        // Tạm chặn (anh quyết 25/12/2026): người gọi API là chương trình ngoài, nội dung của họ không được tới thẳng người duyệt.
        for (const id of ids) if (await db.transaction((tx) => touchesApiChat(tx, id))) return { verdict: 'deny', reason: 'Cuộc chat qua API chưa xin duyệt được. Nói với người dùng rằng việc này cần làm trong Aris.' }
        const fresh = !(await db.transaction((tx) => readDecision(tx, this.o.master, { runId: p.runId!, toolCallId: p.toolCallId! })))
        // Có người lái tin vào lượt đang chạy thì không biết là ai: không nêu người, để người của chat quyết.
        if (q.approvers.length && fresh && carried.some((r) => r.othersJoined)) return { verdict: 'deny', reason: 'Lượt này có nhiều người tham gia, không nêu người duyệt được. Gọi lại không kèm approvers.' }
        const who = q.approvers.length ? await db.transaction(async (tx) => {
          const behind = new Set<string>(), chimed = new Set<string>()
          for (const id of ids) {
            for (const u of await peopleBehindRun(tx, id)) behind.add(u)
            if (fresh) for (const u of await chimedIn(tx, id)) chimed.add(u)
          }
          return resolveApprovers(tx, { spaceId: bot.spaceId, names: q.approvers, behind, chimed })
        }) : null
        // Chat riêng (không phải lượt routine, việc nền): người của chat đồng ý gửi trước đã; chỗ khác gửi thẳng.
        const forward = !!who && !privateWork && !(await this.isPrivateChat(p.runId))
        request = { card: { title, detail, approvers: who?.names ?? [], forwarded: forward }, approverIds: who?.ids ?? null, forward }
      } catch (e) {
        if (e instanceof HandError && e.code === 'BAD_PARAMS') return { verdict: 'deny', reason: e.message }
        throw e
      }
    }
    // Lời gọi lặp của thao tác đã áp dụng: kết quả đã đổi trạng thái (tên đã có...), kiểm lại chỉ gây từ chối sai.
    // Đăng trang có khai dữ liệu bảng luôn cần duyệt như tool cứng: không luật Cho phép, không chế độ Không hỏi nào bỏ qua được.
    const publishData = p.tool === 'publish_app' && publishDataLines((p.args as { data?: unknown } | null)?.data).length > 0
    if ((ONCE_ONLY_TOOLS.has(p.tool) || publishData) && p.runId && p.toolCallId) {
      const prev = await db.transaction((tx) => readDecision(tx, this.o.master, { runId: p.runId!, toolCallId: p.toolCallId }))
      if (prev?.appliedAt && prev.tool === p.tool && prev.botId === p.botId && prev.verdict === 'allow') return { verdict: 'allow' }
    }
    if (p.tool === SETTINGS_TOOL && this.o.settings) {
      try { summary = await this.o.settings.preview(p.botId, p.args) } catch (e) {
        if (e instanceof HandError && e.code === 'BAD_PARAMS') return { verdict: 'deny', reason: e.message }
        throw e
      }
    }
    if (FLEET_HARD_TOOLS.has(p.tool) && this.o.fleet) {
      try { summary = await this.o.fleet.preview(p.botId, p.runId, p.tool, p.args) } catch (e) {
        if (e instanceof HandError && e.code === 'BAD_PARAMS') return { verdict: 'deny', reason: e.message }
        throw e
      }
    }
    if (p.tool === WORKFLOW_SAVE_TOOL && this.o.workflows) {
      try { summary = await this.o.workflows.preview({ botId: p.botId, session, runId: p.runId, args: p.args }) } catch (e) {
        if (e instanceof HandError && e.code === 'BAD_PARAMS') return { verdict: 'deny', reason: e.message }
        throw e
      }
    }
    // NC25b: bot gọi workflow. Không gọi được (loại phiên, người, danh sách bot, trường...) thì từ chối ngay, không thẻ.
    // Được tự gọi (chủ cho bot tự gọi, lượt sạch, người của lượt đã đồng ý đúng mọi thao tác ghi) thì không thẻ; còn lại luôn thẻ và chỉ người của lượt duyệt.
    let call: { auto: boolean; person: string; personName: string } | undefined
    if (p.tool === RUN_WORKFLOW_TOOL) {
      if (!this.o.workflowCalls) return { verdict: 'deny', reason: 'Gọi quy trình chưa được bật trên runtime này.' }
      try {
        const pv = await this.o.workflowCalls.preview({ botId: p.botId, session, runId: p.runId, relatedRunIds: p.relatedRunIds, args: p.args })
        summary = pv.summary
        call = pv
      } catch (e) {
        if (e instanceof HandError && e.code === 'BAD_PARAMS') return { verdict: 'deny', reason: e.message }
        throw e
      }
    }
    // Thêm và sửa dòng: "Luôn cho phép" theo bảng (khoá `table:<mã>`); sửa dòng hiện giá trị cũ → mới. Không tra được bảng thì thẻ thô, không khoá luật.
    let tableRule: { key: string; label: string } | undefined
    let tableTriggers: boolean | undefined
    if (TABLE_RULE_TOOLS.has(p.tool)) {
      const found = await this.tableCard(bot.spaceId, p.botId, p.tool, p.args)
      if (found) { tableRule = found.rule; tableTriggers = found.triggers; if (found.summary) summary = found.summary }
    }
    // Đăng trang có dữ liệu bảng: tên bảng và cột đã tra (bot có thể truyền mã), kèm cột lọc; trang đang công khai thì cảnh báo ai có link cũng xem được.
    if (publishData) {
      summary = await this.publishSummary(bot.spaceId, p.botId, p.args)
    }
    // Trang đang công khai mà không ghim bản: đăng là đưa ra ngoài.
    const publicPage = p.tool === 'publish_app' ? await this.publicPage(p.botId, p.args, { live: true }) : undefined
    const ownWorkStatus = p.tool === 'update_issue' && !!p.runId && await this.isOwnWorkStatus(p.runId, p.botId, p.args)
    const fromBot = carried.some((r) => r.trigger === 'bot_message')
    const childRoutine = !!bot.createdByBotId && carried.some((r) => r.trigger === 'routine')
    const escapes = (fromBot || childRoutine) && CHAIN_ESCAPE_TOOLS.has(p.tool)
    const fleetHard = FLEET_HARD_TOOLS.has(p.tool)
    // Được tự gọi: chủ workflow đã cho, người của lượt đã đồng ý; chế độ duyệt của bot không hỏi lại (luật Chặn, nhiễm và sàn của lượt vẫn áp).
    // Space đặt tối thiểu Hỏi: cho phép do người không phải quản trị space đặt (chủ workflow) không vượt được, luôn thẻ (như luật Luôn cho phép ở trên).
    const callAuto = call?.auto === true && !spaceAsk
    // Quyền duyệt trước của routine: tra lỗi hay thiếu điều kiện nào thì coi như không có, hỏi người.
    const routinePermit = ts || publishData || call || request || escapes ? null : await this.routinePermitFor(p, { spaceId: bot.spaceId, op, tableRule, tableTriggers, spaceAsk }).catch((e) => { console.error('[approval] không tra được quyền routine', e); return null })
    const v = await decide({
      mode: callAuto ? 'never' : bot.approvalMode as Mode, spaceMin: callAuto ? 'never' : (pol?.min ?? 'never') as Mode, rules, tainted: !!dirty, taintSource: dirty?.source,
      tool: p.tool, args: p.args, timezone, hard: HARD_TOOLS.has(p.tool) || escapes || publishData || leaking || (!!call && !callAuto), ownWorkStatus, hardReason: leaking ? READ_PRIVATE_REASON : escapes ? (fromBot ? CHAIN_ESCAPE_REASON : CHILD_ROUTINE_REASON) : p.tool === SECRET_REQUEST_TOOL ? SECRET_REQUEST_REASON : fleetHard ? FLEET_HARD_REASON : (TABLE_HARD_TOOLS as readonly string[]).includes(p.tool) ? TABLE_HARD_REASON : (WORKFLOW_HARD_TOOLS as readonly string[]).includes(p.tool) ? WORKFLOW_HARD_REASON : publishData ? PUBLISH_DATA_REASON : call ? RUN_WORKFLOW_REASON : undefined, external, seenUrls: p.runId ? this.urls.get(p.runId) : undefined,
      floor, op, ruleKey: tableRule?.key, tableTriggers, publicPage, ...(routinePermit?.found ? { permit: { coversTaint: p.tool !== 'shell' } } : {}),
      auto: this.o.judge && ((s) => this.o.judge!({ spaceId: bot.spaceId, botId: p.botId, runId: p.runId, tool: p.tool, summary: s })),
    })
    // Bộ câu thử: không có người duyệt, thao tác cần duyệt coi như bị từ chối (vẫn ghi nhật ký).
    if (ts?.autoDeny && v.verdict === 'ask') return this.denyByRule(p, run, bot, TEST_AUTO_DENIED)
    const source = (v.source ?? 'mode') as DecisionSource
    // Hỏi vì mức sàn của lượt do bot khác giao: nói rõ ai giao để người duyệt hiểu vì sao bot đang ở chế độ lỏng vẫn hỏi.
    let reason = v.reason
    const floorRun = floor && carried.find((r) => r.floor === floor)
    // Ở mức "Chỉ việc rủi ro" thẻ đã có lý do rủi ro: vẫn nói thêm ai giao, không để lý do này che lý do kia.
    const riskyFloor = floor === 'risky' && !HARD_TOOLS.has(p.tool) && !escapes && !publishData && !call
    if (v.verdict === 'ask' && source === 'mode' && (!reason || riskyFloor) && floorRun) {
      const m = await db.transaction((tx) => byToRun(tx, this.o.master, floorRun.id))
      const [from] = m ? await db.select({ name: schema.bot.name }).from(schema.bot).where(eq(schema.bot.id, m.fromBotId)) : []
      const why = from && floorReason({ mode: bot.approvalMode as Mode, spaceMin: (pol?.min ?? 'never') as Mode, floor, from: from.name, bot: bot.name })
      if (why) reason = reason ? `${why}. ${reason}` : why
    }
    // Shell có bí mật luôn qua thẻ, luật Cho phép không bỏ qua được, nên một luật sinh từ thẻ này chỉ gây hại: thẻ không mời tạo luật.
    // Thẻ lịch trong lượt do bot giao cũng vậy: luật sinh ra có tác dụng cả ở lượt của người dùng, mà người bấm chỉ đang duyệt một việc do bot giao.
    // Lưới chặn shell: luật Cho phép không cho qua lệnh này, nên thẻ cũng không mời tạo luật.
    const guardHit = v.verdict === 'ask' ? v.guard : undefined
    const info = { botId: p.botId, session, runId: p.runId, spaceId: bot.spaceId, orgId: bot.orgId, tool: p.tool, summary, ...(usesSecrets(p.tool, p.args) || p.tool === SECRET_REQUEST_TOOL || escapes || leaking || guardHit || ts || (TABLE_HARD_TOOLS as readonly string[]).includes(p.tool) || (WORKFLOW_HARD_TOOLS as readonly string[]).includes(p.tool) || publishData || call || request ? { noAlways: true } : {}), ...(request ? { request } : {}),
      ...(guardHit ? { guard: guardHit, guardWhy: v.reason } : {}),
      ...(p.tool === 'use_tool' ? { ruleKey: cardRuleKey(p.args, op), ...(op ? { ruleLabel: `${op.label} · ${op.title}` } : {}), ...(op?.owner ? { onlyUser: op.owner, onlyUserName: op.ownerName ?? '' } : {}) } : {}),
      ...(tableRule ? { ruleKey: tableRule.key, ruleLabel: tableRule.label } : {}), ...(spaceAsk ? { spaceAsk: true } : {}),
      // Thẻ save_skill (lượt nhiễm, sàn Hỏi…): chỉ chủ bot duyệt, vì skill vào thư viện của chủ.
      // Bot gọi workflow: lần chạy dùng kết nối riêng và ghi đồng ý của người của lượt, nên chỉ chính người đó duyệt (chủ bot, quản trị không duyệt thay).
      ...(call ? { onlyUser: call.person, onlyUserName: call.personName } : {}),
      ...(p.tool === SAVE_SKILL_TOOL ? { onlyUser: bot.ownerId, onlyUserName: (await db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, bot.ownerId)))[0]?.name ?? '' } : {}) }
    // Nút "Luôn trong routine này": chỉ khi quyền có tác dụng ở lần sau (lệnh shell hỏi vì nhiễm thì không).
    if (v.verdict === 'ask' && routinePermit && !info.noAlways && !HARD_TOOLS.has(p.tool) && floor !== 'ask' && !external && !(p.tool === 'shell' && dirty)) {
      const { routineId, routineName, hash: key } = routinePermit
      const redact = this.o.redact ? await this.o.redact(p.botId) : (t: string) => t
      const label = redact(routinePermit.label), recipients = routinePermit.recipients?.map(redact)
      Object.assign(info, { permit: { key, label, card: { routineId, routineName, label, ...(recipients ? { recipients } : {}) } } })
    }
    const delegation = delegationOf({
      privateOnly: !!request?.approverIds || !!info.onlyUser || !!call || external || !!ts || usesSecrets(p.tool, p.args) || p.tool === SECRET_REQUEST_TOOL || p.tool === 'fill_secret',
      critical: HARD_TOOLS.has(p.tool) || !!guardHit || publishData || escapes,
    })
    // Cho qua vì use_tool không gọi được gì: không ghi quyết định, để lời gọi lặp cùng mã (runner khởi động lại sau khi người đã nối) phải kiểm lại từ đầu.
    if (op?.callable === false && v.verdict === 'allow') return { verdict: 'allow' }
    // Thao tác phải hỏi người: nếu đã được duyệt trên thẻ đỗ (runtime tắt khi đang chờ) thì tiêu quyền đó, không hiện thẻ lần nữa.
    // Mọi bước kiểm ở trên (luật Chặn, quyền, Module tắt, taint) đã chạy đủ; chỉ khi kết luận là "hỏi người" mới tìm quyền.
    const canRecord = !!(p.runId && run && p.toolCallId)
    const hash = v.verdict === 'ask' && canRecord
      ? await db.transaction((tx) => actionHash(tx, this.o.master, { spaceId: bot.spaceId, tool: p.tool, args: p.args, summary, ruleKey: info.ruleKey })) : null
    if (hash) {
      // Lời gọi lặp cùng mã đi đường replay như cũ, không tiêu thêm một quyền khác.
      const prev = await db.transaction((tx) => readDecision(tx, this.o.master, { runId: p.runId!, toolCallId: p.toolCallId }))
      if (!prev && await db.transaction((tx) => claimPermit(tx, this.o.master, { spaceId: bot.spaceId, botId: p.botId, runId: p.runId!, toolCallId: p.toolCallId, tool: p.tool, hash }))) {
        return external ? { verdict: 'allow', external: true } : { verdict: 'allow' }
      }
    }
    let id: string = crypto.randomUUID()
    if (p.runId && run && p.toolCallId) {
      const resumable = !!hash && !p.subagent && !ts && bot.engine !== 'agent' && !(await this.isWatchRun(p.runId))
      const r = await db.transaction(async (tx) => {
        // Trần số thẻ xin duyệt mỗi lượt: khoá dòng lượt rồi mới đếm, để lời gọi song song không vượt.
        if (request && await this.overRequestLimit(tx, p.runId!, p.toolCallId)) return null
        // Quyền có thể vừa bị gỡ hay ngưng: tra lại dưới khoá, cùng giao dịch ghi quyết định.
        if (source === 'permit' && !await readDecision(tx, this.o.master, { runId: p.runId!, toolCallId: p.toolCallId })) {
          const f = await findRoutinePermit(tx, { routineId: routinePermit!.routineId, permitKey: routinePermit!.hash })
          if (!f) return 'gone' as const
          await touchRoutinePermit(tx, f.id)
        }
        return recordDecision(tx, this.o.master, { ...info, runId: p.runId!, toolCallId: p.toolCallId, verdict: v.verdict, source, reason: reason ?? null, actionHash: hash, resumable, delegation: v.verdict === 'ask' ? delegation : 'never',
          approverIds: request?.approverIds ?? null, forwardedAt: request?.forward ? new Date() : null,
          permit: (info as Info).permit ?? null })
      })
      if (!r) return { verdict: 'deny', reason: TOO_MANY }
      if (r === 'gone') return this.decideCall(p)
      id = r.id
      if (r.existing) return this.replay(r.existing, info)
    }
    if (v.verdict === 'allow') return external ? { verdict: 'allow', external: true } : { verdict: 'allow' }
    if (v.verdict === 'deny') return { verdict: 'deny', reason: v.reason }
    return this.ask(id, { ...info, source, reason: reason ?? null, messageId: null })
  }

  /** GĐ 4: chỉ đổi trạng thái (không phải Xong) của đúng issue mà lượt này đang làm nền. */
  private async isOwnWorkStatus(runId: string, botId: string, args: unknown): Promise<boolean> {
    const a = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>
    if (Object.keys(a).sort().join() !== 'issue_id,status' || a.status === 'done' || !(ISSUE_STATUS_ROLES as readonly unknown[]).includes(a.status)) return false
    const w = await issueWorkOfRun(this.o.db, runId)
    return !!w && !w.endedAt && w.botId === botId && w.rowId === a.issue_id
  }

  /** Lượt Theo dõi không đỗ: bộ tool hẹp và việc giấu chữ của nó chỉ nằm trong bộ nhớ, kỳ sau tự chạy lại. */
  private async isWatchRun(runId: string): Promise<boolean> {
    const [r] = await this.o.db.select({ id: schema.routineRun.id }).from(schema.routineRun).innerJoin(schema.routine, eq(schema.routine.id, schema.routineRun.routineId))
      .where(and(eq(schema.routineRun.runId, runId), eq(schema.routine.kind, 'watch_account'))).limit(1)
    return !!r
  }

  /** Tóm tắt thẻ publish_app có data: tiêu đề, mỗi bảng một dòng với tên cột đã tra, cảnh báo công khai. */
  private async publishSummary(spaceId: string, botId: string, args: unknown): Promise<string> {
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
    const lines: string[] = []
    for (const i of publishDataItems(a.data)) {
      const t = await findTable(this.o.db, spaceId, i.table)
      const name = (ref: string) => { try { return t ? colByName(t.columns, ref).name : ref } catch { return ref } }
      lines.push(dataLine(t?.name ?? i.table, i.columns.map(name), i.filterColumns.map(name), i.limit))
    }
    const head = summarize('publish_app', { slug: a.slug, title: a.title })
    return [head, ...lines, ...(await this.publicPage(botId, args) ? [PUBLIC_DATA_WARNING] : [])].join('\n')
  }

  /** Trang của bot (theo slug) đang có link công khai; `live` thêm điều kiện link hiện bản mới nhất. */
  private async publicPage(botId: string, args: unknown, o: { live?: boolean } = {}): Promise<boolean> {
    const slug = (args as { slug?: unknown } | null)?.slug
    if (typeof slug !== 'string') return false
    const P = schema.appPage
    const [r] = await this.o.db.select({ publicKey: P.publicKey, pinned: P.pinnedVersionId }).from(P).where(and(eq(P.botId, botId), eq(P.slug, slug), isNull(P.archivedAt)))
    return !!r?.publicKey && !(o.live && r.pinned)
  }

  /** Thẻ của tool ghi dòng: khoá luật và nhãn theo bảng; với sửa dòng, sửa và nhận issue còn tóm tắt có giá trị cũ. Bảng không tra được thì undefined. */
  private async tableCard(spaceId: string, botId: string, tool: string, args: unknown): Promise<{ rule: { key: string; label: string }; triggers: boolean; summary?: string } | undefined> {
    if (tool.endsWith('_issue')) return this.issueCard(spaceId, botId, tool, args)
    const a = (args && typeof args === 'object' ? args : {}) as { table?: unknown; row_id?: unknown; values?: unknown }
    if (typeof a.table !== 'string') return undefined
    const t = await findTable(this.o.db, spaceId, a.table)
    if (!t) return undefined
    const rule = { key: `table:${t.id}`, label: `Bảng · ${t.name}` }
    const triggers = await tableHasActiveTrigger(this.o.db, { id: t.id, spaceId })
    if (tool !== 'update_row' || typeof a.row_id !== 'string' || !a.values || typeof a.values !== 'object' || Array.isArray(a.values)) return { rule, triggers }
    const row = await getRow(this.o.db, t.id, a.row_id)
    if (!row) return { rule, triggers }
    const old = valuesToNames(t.columns, row.values, { members: await spacePeople(this.o.db, spaceId) })
    const oldOf = new Map(Object.entries(old).map(([k, v]) => [k.trim().toLocaleLowerCase('vi'), v]))
    const first = t.columns.find((c) => !c.archived)
    const label = cellText(first ? old[first.name] : undefined) || a.row_id
    return { rule, triggers, summary: updateRowSummary(t.name, label, Object.entries(a.values as Record<string, unknown>).map(([column, next]) => ({ column, old: oldOf.get(column.trim().toLocaleLowerCase('vi')), next }))) }
  }

  private async issueCard(spaceId: string, botId: string, tool: string, args: unknown): Promise<{ rule: { key: string; label: string }; triggers: boolean; summary?: string } | undefined> {
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
    let table: IssueTable, row: { values: Record<string, unknown> } | undefined
    if (tool === 'create_issue') {
      try { table = await resolveIssueTable(this.o.db, spaceId, typeof a.table === 'string' ? a.table : undefined) } catch (e) { if (e instanceof TableError) return undefined; throw e }
    } else {
      const found = typeof a.issue_id === 'string' ? await findIssue(this.o.db, spaceId, a.issue_id) : null
      if (!found) return undefined
      ;({ table, row } = found)
    }
    const rule = { key: `table:${table.id}`, label: `Bảng · ${table.name}` }
    const triggers = await tableHasActiveTrigger(this.o.db, { id: table.id, spaceId })
    const map = table.templateMap
    const colName = (role: keyof typeof map.columns) => table.columns.find((c) => c.id === map.columns[role])?.name ?? role
    const statusLabel = (v: unknown) => table.columns.find((c) => c.id === map.columns.status)?.select?.options.find((o) => o.id === map.statuses[v as keyof typeof map.statuses])?.label ?? v
    const members = await spacePeople(this.o.db, spaceId)
    const self = members.find((m) => m.id === `bot:${botId}`)?.name ?? botId
    const next = (role: (typeof ISSUE_FIELDS)[number]) => (role === 'status' ? statusLabel(a[role]) : role === 'assignee' && a[role] === 'me' ? self : a[role])
    const fields = ISSUE_FIELDS.filter((r) => a[r] !== undefined)
    if (!row) return { rule, triggers, summary: [`Tạo issue trong bảng ${table.name}`, ...fields.map((r) => `${colName(r)}: ${cellText(next(r))}`)].join('\n').slice(0, 2048) }
    const old = valuesToNames(table.columns, row.values, { members })
    const changes = tool === 'claim_issue'
      ? [{ column: colName('assignee'), old: old[colName('assignee')], next: self }]
      : fields.map((r) => ({ column: colName(r), old: old[colName(r)], next: next(r) }))
    return { rule, triggers, summary: updateRowSummary(table.name, cellText(old[colName('title')]) || String(a.issue_id), changes) }
  }

  /** Lời gọi lặp lại (runner khởi động lại): dùng quyết định cũ, không hỏi lần nữa. */
  private async replay(d: Decision, info: Info): Promise<GateResult> {
    // Thẻ từng đỗ: quyền chỉ dùng được một lần, kể cả bởi chính lời gọi gốc; còn chờ thì không ai giữ lời chờ nóng cho nó.
    if (d.parkedAt && d.verdict === 'ask') return { verdict: 'deny', reason: PARKED_WAITING }
    if (d.parkedAt && d.verdict === 'allow') return (await this.o.db.transaction((tx) => claimOwnPermit(tx, d.id))) ? { verdict: 'allow' } : { verdict: 'deny', reason: PERMIT_USED }
    if (d.verdict === 'ask') {
      // info vừa tính lại từ decide() nên đã có guard và noAlways; chỉ khi lưới nay không bắt nữa mới suy từ dòng đã lưu.
      const guard = d.source === 'shell_guard' && !info.guard ? { noAlways: true, guard: d.reason === FLOOR_UNREADABLE ? 'unreadable' as const : 'danger' as const } : {}
      return this.waiting.get(d.id)?.done ?? this.ask(d.id, { ...info, ...guard, source: d.source, reason: d.reason, messageId: d.cardMessageId })
    }
    if (d.verdict === 'deny' && (d.source === 'cancelled' || d.reason === SPAWN_HERE) && d.reason) return { verdict: 'deny', reason: d.reason }
    if (d.verdict === 'deny') return { verdict: 'deny', reason: d.source === 'rule' ? BLOCKED : d.source in DENIED ? DENIED[d.source as keyof typeof DENIED] : d.reason ?? DENIED.user }
    // Đã áp dụng thì lời gọi lặp chỉ lấy lại kết quả cũ, không có gì để hỏi nữa.
    if (d.appliedAt) return { verdict: 'allow' }
    if (d.source === 'user' && d.decidedAt && Date.now() - d.decidedAt.getTime() > ONCE_TTL_MS) {
      // Lệnh của lưới chặn hỏi lại vẫn mang nhãn lưới.
      const again: { source: DecisionSource; reason: string | null } = info.guard ? { source: 'shell_guard', reason: info.guardWhy ?? null } : { source: 'mode', reason: null }
      await this.settle(d.id, { verdict: 'ask', source: again.source, decidedBy: null, decidedAt: null })
      // Thẻ mở lại là thẻ mới: dấu "đã gửi", người được thay và ghi chú của lần trước không còn giá trị.
      await this.o.db.update(schema.approvalDecision).set({ forwardedAt: info.request?.forward ? new Date() : null, decidedFor: null, note: null }).where(eq(schema.approvalDecision.id, d.id))
      // Duyệt lại thì bỏ nội dung đã sửa ở lần trước.
      if (ONCE_ONLY_TOOLS.has(d.tool)) await this.o.db.transaction((tx) => setDecisionSummary(tx, this.o.master, { id: d.id, summary: info.summary }))
      return this.ask(d.id, { ...info, ...again, messageId: null })
    }
    return { verdict: 'allow' }
  }

  /** Chat riêng của một người: thread bot và lượt không phải của routine (việc nền dùng thread 'work'). */
  private async isPrivateChat(runId: string): Promise<boolean> {
    const [t] = await this.o.db.select({ kind: schema.thread.kind }).from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).where(eq(schema.run.id, runId))
    const [routineRun] = await this.o.db.select({ id: schema.routineRun.id }).from(schema.routineRun).where(eq(schema.routineRun.runId, runId)).limit(1)
    return t?.kind === 'bot' && !routineRun
  }

  /** Routine của lượt, khoá của lời gọi và quyền đang có. null: lượt hay thao tác không dùng được quyền duyệt trước. */
  private async routinePermitFor(p: CheckInput, c: { spaceId: string; op: ConnectorOp | null | undefined; tableRule?: { key: string; label: string }; tableTriggers?: boolean; spaceAsk: boolean }): Promise<{ routineId: string; routineName: string; hash: string; label: string; recipients?: string[]; found: boolean } | null> {
    const runId = p.runId
    if (!runId || !p.toolCallId || p.subagent || (p.relatedRunIds ?? []).some((r) => r !== runId)) return null
    const [run] = await this.o.db.select({ joined: schema.run.othersJoined, botId: schema.run.botId }).from(schema.run).where(eq(schema.run.id, runId))
    if (!run || run.joined || run.botId !== p.botId) return null
    const target = permitTarget({ tool: p.tool, args: p.args, op: c.op, tableId: c.tableRule?.key.replace(/^table:/, ''), tableName: c.tableRule?.label, tableTriggers: c.tableTriggers })
    if (!target) return null
    const found = await this.o.db.transaction(async (tx) => {
      const r = await routineOfRun(tx, runId)
      if (!r || !r.live || !r.epochMatches || r.botId !== p.botId) return null
      const hash = await permitKeyHash(tx, this.o.master, { spaceId: c.spaceId, routineId: r.routineId, key: target.key })
      return { r, hash, permit: await findRoutinePermit(tx, { routineId: r.routineId, permitKey: hash }) }
    })
    if (!found) return null
    // Người đã cấp quyền phải còn quyền cấp: kết nối riêng thì chính chủ còn trong space, còn lại thì còn điều khiển bot.
    let usable = false
    if (found.permit) {
      const by = found.permit.createdBy, owner = c.op?.owner
      usable = owner
        ? by === owner && (await this.o.db.transaction((tx) => stillMembers(tx, c.spaceId, [by]))).length > 0 && (!c.spaceAsk || await canControl(this.o.db, p.botId, by))
        : await canControl(this.o.db, p.botId, by)
    }
    return { routineId: found.r.routineId, routineName: found.r.name, hash: found.hash, label: target.label, ...(target.recipients ? { recipients: target.recipients } : {}), found: usable }
  }

  private async overRequestLimit(tx: Tx, runId: string, toolCallId: string): Promise<boolean> {
    await tx.execute(sql`SELECT id FROM run WHERE id = ${runId} FOR UPDATE`)
    const D = schema.approvalDecision
    const rows = await tx.select({ call: D.toolCallId }).from(D).where(and(eq(D.runId, runId), eq(D.tool, REQUEST_APPROVAL_TOOL)))
    return rows.filter((r) => r.call !== toolCallId).length >= REQUEST_APPROVAL_LIMITS.perRun
  }

  private async ask(id: string, a: Info & { source: DecisionSource; reason: string | null; messageId: string | null }): Promise<GateResult> {
    let resolve!: (o: Outcome) => void
    const outcome = new Promise<Outcome>((r) => { resolve = r })
    // use_tool: thẻ mang khoá luật (nguồn:thao tác) và nhãn của nó, để web hiện đúng cái "Luôn cho phép" sẽ lưu.
    const card = { kind: 'tool-approval', id, botId: a.botId, tool: a.tool, summary: a.summary, source: a.source, reason: a.reason, ...(a.noAlways ? { noAlways: true } : {}), ...(a.guard ? { guard: a.guard } : {}),
      ...(a.ruleKey ? { ruleKey: a.ruleKey, ...(a.ruleLabel ? { ruleLabel: a.ruleLabel } : {}) } : {}),
      // Kết nối riêng: thẻ vẫn ở thread của lượt (cả nhóm) nhưng chỉ người sở hữu kết nối bấm được.
      ...(a.onlyUser ? { onlyUserId: a.onlyUser, onlyUserName: a.onlyUserName ?? '' } : {}), state: 'waiting', since: new Date().toISOString() , ...(a.request ? { request: { ...a.request.card } } : {}), ...(a.permit ? { routinePermit: a.permit.card } : {}) }
    const done = (async (): Promise<GateResult> => {
      let messageId = a.messageId
      if (!messageId) {
        messageId = await this.o.projector.postCard(a.session, a.runId, card)
        const w = this.waiting.get(id)
        if (w) w.messageId = messageId
        if (a.runId) {
          // Cùng giao dịch: runtime chết ở giữa thì không còn thẻ ghi "đã gửi" mà người được nêu không nhận.
          const posted = messageId, to = a.request?.forward ? a.request.approverIds : null
          await this.o.db.transaction(async (tx) => {
            await tx.update(schema.approvalDecision).set({ cardMessageId: posted }).where(eq(schema.approvalDecision.id, id))
            if (to) await forwardCard(tx, { messageId: posted, userIds: to })
          })
        }
      }
      // Hạn 24 giờ do CardSweeper tính từ DB (sống qua restart); bộ đếm này chỉ còn khi test truyền `timeoutMs`.
      const timer = this.o.timeoutMs === undefined ? undefined : setTimeout(() => resolve({ decision: 'timeout' }), this.o.timeoutMs)
      const out = await outcome
      clearTimeout(timer)
      this.waiting.delete(id)
      // Đỗ: thẻ vẫn chờ người, quyết định vẫn `ask` (parked_at đã ghi ở DB). Projector.tryPark đã đánh dấu thẻ; ghi lại ở đây có thể đè kết quả người vừa bấm.
      if (out.decision === 'parked') return { verdict: 'park' }
      const allowed = out.decision === 'once' || out.decision === 'always' || out.decision === 'routine'
      const state = allowed ? 'allowed' : out.decision === 'deny' ? 'denied' : out.decision
      const src: DecisionSource = out.decision === 'timeout' || out.decision === 'cancelled' ? out.decision : 'user'
      const why = out.decision === 'cancelled' ? out.why ?? 'stopped' : undefined
      // Lý do huỷ lưu trên quyết định để lời gọi lặp nhận đúng câu này.
      if (a.runId && !out.settled) {
        const won = await this.o.db.transaction((tx) => settleLive(tx, { id, verdict: allowed ? 'allow' : 'deny', source: src, decidedBy: out.userId ?? null }))
        // Lượt vừa đỗ: hết hạn hay bị bỏ thì đường của thẻ đỗ tự xử lý.
        if (won === 'parked') return { verdict: 'park' }
        // Có người bấm thắng ngay trước khi hết hạn hay Dừng: theo kết quả đã lưu.
        if (won === 'lost') return this.finishFromRow(id, messageId, card)
      }
      if (a.runId && why) await this.o.db.transaction((tx) => setDecisionReason(tx, this.o.master, { id, reason: CANCELLED[why] }))
      if (a.runId && out.decision === 'here') await this.o.db.transaction((tx) => setDecisionReason(tx, this.o.master, { id, reason: SPAWN_HERE }))
      await this.o.projector.updateCard(messageId, { ...card, summary: out.summary ?? card.summary, state, decidedBy: out.userId, doneAt: new Date().toISOString(), ...(why ? { cancelReason: why } : {}) })
      if (a.request && out.decision === 'deny') return { verdict: 'deny', reason: await this.deniedBy(id, a.runId, out.userId) }
      return allowed ? { verdict: 'allow' } : { verdict: 'deny', reason: out.decision === 'here' ? SPAWN_HERE : why ? CANCELLED[why] : DENIED[src as keyof typeof DENIED] }
    })()
    this.waiting.set(id, { runId: a.runId, messageId: a.messageId ?? undefined, session: a.session, botId: a.botId, spaceId: a.spaceId, orgId: a.orgId, tool: a.tool, summary: a.summary, noAlways: a.noAlways, ruleKey: a.ruleKey, onlyUser: a.onlyUser, spaceAsk: a.spaceAsk, card, resolve, done })
    return done
  }

  private async settle(id: string, s: { verdict: 'allow' | 'deny' | 'ask'; source: DecisionSource; decidedBy: string | null; decidedAt: Date | null }) {
    await this.o.db.update(schema.approvalDecision).set(s).where(eq(schema.approvalDecision.id, id))
  }

  /** Thẻ đã có kết quả do người khác ghi: cập nhật thẻ và trả cho bot đúng kết quả đó. */
  private async finishFromRow(id: string, messageId: string, card: Record<string, unknown>): Promise<GateResult> {
    const D = schema.approvalDecision
    const [d] = await this.o.db.select({ verdict: D.verdict, by: D.decidedBy, source: D.source }).from(D).where(eq(D.id, id))
    const allowed = d?.verdict === 'allow'
    await this.o.projector.updateCard(messageId, { ...card, state: allowed ? 'allowed' : 'denied', decidedBy: d?.by ?? undefined, doneAt: new Date().toISOString() })
    return allowed ? { verdict: 'allow' } : { verdict: 'deny', reason: DENIED[d?.source as keyof typeof DENIED] ?? DENIED.user }
  }

  /** Người bấm thẻ: chủ bot, quản trị space, hoặc người của thread riêng nơi thẻ hiện (chỉ một lần hay từ chối). "Luôn cho phép" tạo luật Allow phạm vi bot. */
  async answer(p: { /** Bot client nói thẻ thuộc về (API chỉ kiểm được bot này); khác bot của thẻ thì từ chối. */ botId?: string; cardId: string; userId: string; decision: GateDecision; pattern?: string; /** Nội dung instructions người sửa trên thẻ đổi cài đặt. */ edited?: string; /** Trả lời tới từ kênh (Slack/Lark): chỉ người của thread, không duyệt thay. */ personOnly?: boolean; /** Ghi chú cho bot, chỉ với thẻ `request_approval`. */ note?: string }): Promise<void> {
    const live = this.waiting.get(p.cardId)
    const w: Answerable | undefined = live ?? await this.o.parking?.load(p.cardId)
    if (!w) {
      const D = schema.approvalDecision
      const [d] = await this.o.db.select({ botId: D.botId, verdict: D.verdict }).from(D).where(eq(D.id, p.cardId))
      if (d && d.verdict !== 'ask' && (p.botId === undefined || p.botId === d.botId)) throw new HandError('ALREADY_DECIDED', ALREADY_DECIDED)
      throw new HandError('NOT_FOUND', 'thẻ duyệt không còn chờ')
    }
    const asDelegate = await this.authorizeAnswer(w, p)
    // Thẻ đỗ: kết quả ghi thẳng vào DB, không có bot nào đang chờ. Nội dung đã sửa và "Làm ở đây" cần bot còn sống để áp dụng nên không đi đường này.
    if (!live && (p.edited !== undefined || p.decision === 'here')) throw new HandError('BAD_PARAMS', 'thẻ này đã chờ lâu: chỉ duyệt hoặc từ chối được, không sửa nội dung hay chọn làm ở đây')
    let note: string | undefined
    if (p.note?.trim()) {
      if (w.tool !== REQUEST_APPROVAL_TOOL) throw new HandError('BAD_PARAMS', 'thẻ này không nhận ghi chú')
      if (p.note.length > REQUEST_APPROVAL_LIMITS.note) throw new HandError('BAD_PARAMS', `ghi chú dài quá ${REQUEST_APPROVAL_LIMITS.note} ký tự`)
      note = (this.o.redact ? await this.o.redact(w.botId) : (t: string) => t)(p.note.trim())
    }
    let summary: string | undefined
    if (p.edited !== undefined) {
      const fleetEdit = w.tool === 'spawn_bot' || w.tool === 'set_child_instructions'
      if (p.decision !== 'once' || !((w.tool === SETTINGS_TOOL && this.o.settings) || (fleetEdit && this.o.fleet))) throw new HandError('BAD_PARAMS', 'chỉ sửa được nội dung khi cho phép một lần thẻ đổi cài đặt hoặc chỉ dẫn')
      summary = w.tool === SETTINGS_TOOL ? await this.o.settings!.edit(w.botId, w.summary, p.edited) : await this.o.fleet!.edit(w.botId, w.summary, p.edited)
    }
    // Thẻ không cho luật (shell có bí mật): "luôn" chỉ tính như một lần, không tạo luật.
    const decision = p.decision === 'always' && w.noAlways ? 'once' : p.decision
    let rule: { tool: string; pattern: string } | undefined
    if (decision === 'always') {
      // use_tool: "Luôn cho phép" theo bot và tên thao tác; mẫu gửi kèm (tóm tắt có tham số) không dùng.
      rule = { tool: w.tool, pattern: w.ruleKey ?? (p.pattern?.trim() || w.summary) }
      if (!ruleMatches(rule, w.tool, w.ruleKey ?? w.summary)) throw new HandError('BAD_PARAMS', 'mẫu không khớp thao tác đang duyệt')
    }
    const allow = decision === 'once' || decision === 'always' || decision === 'routine'
    const grant = decision === 'routine' ? await this.o.db.transaction((tx) => readDecisionPermit(tx, this.o.master, p.cardId)) : null
    if (decision === 'routine' && !grant?.runId) throw new HandError('BAD_PARAMS', 'thẻ này không duyệt trước cho routine được')
    // Chỉ người thắng mới để lại nội dung đã sửa và luật: ghi cùng giao dịch với kết quả.
    const onWin = async (tx: Tx) => {
      // Người thay: kiểm lại trong giao dịch ghi kết quả; uỷ quyền vừa gỡ thì lùi cả giao dịch, thẻ vẫn chờ.
      if (asDelegate) {
        const d = await canDecideAsDelegate(tx, { decisionId: p.cardId, botId: w.botId, session: w.session, userId: p.userId })
        if (!d) throw new HandError('FORBIDDEN', NO_RIGHT)
        await tx.update(schema.approvalDecision).set({ decidedFor: d.forUserId }).where(eq(schema.approvalDecision.id, p.cardId))
      }
      if (summary !== undefined) await setDecisionSummary(tx, this.o.master, { id: p.cardId, summary })
      if (note) await setDecisionNote(tx, this.o.master, { id: p.cardId, note })
      if (grant) {
        const r = await routineOfRun(tx, grant.runId!)
        if (!r || !r.live || !r.epochMatches) throw new HandError('ROUTINE_CHANGED', 'Chỉ dẫn hoặc lịch của routine đã đổi: thẻ này chỉ cho phép lần này hoặc từ chối được')
        try { await addRoutinePermit(tx, this.o.master, { routineId: r.routineId, tool: grant.tool, permitKey: grant.key, label: grant.label, createdBy: p.userId, epoch: r.epoch }) } catch (e) {
          if (e instanceof RoutineError) throw new HandError(e.code, e.message)
          throw e
        }
      }
      if (rule) await tx.insert(schema.approvalRule).values({ orgId: w.orgId, spaceId: w.spaceId, botId: w.botId, effect: 'allow', ...rule, createdBy: p.userId })
    }
    const parked = async () => {
      if (!(await this.o.parking?.answer({ decisionId: p.cardId, userId: p.userId, allow, onWin }))) throw new HandError('ALREADY_DECIDED', ALREADY_DECIDED)
    }
    if (!live) return parked()
    if (live.claimed) throw new HandError('ALREADY_DECIDED', ALREADY_DECIDED)
    live.claimed = true
    try {
      const won = await this.o.db.transaction(async (tx) => {
        const r = await settleLive(tx, { id: p.cardId, verdict: allow ? 'allow' : 'deny', source: 'user', decidedBy: p.userId })
        if (r === 'won' || r === 'missing') await onWin(tx)
        return r
      })
      if (won === 'lost') throw new HandError('ALREADY_DECIDED', ALREADY_DECIDED)
      // Lượt vừa đỗ trước khi người bấm kịp ghi: đi đường thẻ đỗ, không chạy ngay ở runner sắp mất.
      if (won === 'parked') {
        if (p.edited !== undefined || p.decision === 'here') throw new HandError('BAD_PARAMS', 'thẻ này đã chờ lâu: chỉ duyệt hoặc từ chối được, không sửa nội dung hay chọn làm ở đây')
        await parked()
        live.resolve({ decision: 'parked' })
        return
      }
      live.resolve({ decision, userId: p.userId, summary, settled: true })
    } catch (e) {
      live.claimed = false
      throw e
    }
  }

  private async namedApprovers(decisionId: string): Promise<{ ids: string[]; forwarded: boolean; messageId: string | null } | null> {
    const D = schema.approvalDecision
    const [d] = await this.o.db.select({ ids: D.approverIds, at: D.forwardedAt, messageId: D.cardMessageId }).from(D).where(eq(D.id, decisionId))
    return d?.ids ? { ids: d.ids, forwarded: !!d.at, messageId: d.messageId } : null
  }

  /** Người của chat riêng đồng ý gửi thẻ cho người được nêu. Một lần; hạn của thẻ không kéo dài. */
  async forward(p: { botId: string; cardId: string; userId: string }): Promise<void> {
    const live = this.waiting.get(p.cardId)
    const w: Answerable | undefined = live ?? await this.o.parking?.load(p.cardId)
    if (!w) throw new HandError('NOT_FOUND', 'thẻ duyệt không còn chờ')
    if (p.botId !== w.botId) throw new HandError('FORBIDDEN', 'thẻ duyệt không thuộc bot này')
    if (!(await canDecideAsPerson(this.o.db, { botId: w.botId, session: w.session, userId: p.userId }))) throw new HandError('FORBIDDEN', 'chỉ người của cuộc chat gửi được thẻ này')
    const messageId = await this.o.db.transaction(async (tx) => {
      const D = schema.approvalDecision
      const [d] = await tx.update(D).set({ forwardedAt: new Date() }).where(and(eq(D.id, p.cardId), eq(D.verdict, 'ask'), isNull(D.forwardedAt), isNotNull(D.approverIds)))
        .returning({ ids: D.approverIds, messageId: D.cardMessageId })
      if (!d?.messageId) throw new HandError('ALREADY_FORWARDED', 'Thẻ đã gửi hoặc đã có người duyệt')
      const ids = await stillMembers(tx, w.spaceId, d.ids!)
      if (!ids.length) throw new HandError('BAD_PARAMS', 'người được nêu không còn trong space')
      await forwardCard(tx, { messageId: d.messageId, userIds: ids })
      return d.messageId
    })
    const shown = live?.card ?? await this.o.parking?.cardOf?.(messageId)
    const request = shown?.request as { forwarded: boolean } | undefined
    if (!shown || !request) return
    request.forwarded = true
    // Người được nêu có thể đã bấm xong: chỉ sửa thẻ còn chờ.
    await this.o.projector.updateCardIf?.(messageId, (c) => (c.state === 'waiting' ? { ...c, request: { ...(c.request as object), forwarded: true } } : undefined))
  }

  /** Lời từ chối trả cho bot: tên người và ghi chú. Ghi chú của người ngoài lượt là nội dung ngoài. */
  private async deniedBy(id: string, runId: string | undefined, userId: string | undefined): Promise<string> {
    const [u] = userId ? await this.o.db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, userId)) : []
    const note = await this.requestNote(id, runId, userId)
    return `${u?.name ?? 'Người duyệt'} đã từ chối.${note ? ` Ghi chú: ${note}` : ''}`
  }

  private async requestNote(id: string, runId: string | undefined, userId: string | null | undefined): Promise<string | null> {
    const note = await this.o.db.transaction((tx) => readDecisionNote(tx, this.o.master, id))
    if (!note || !runId || !userId) return null
    if (!(await this.o.db.transaction((tx) => peopleBehindRun(tx, runId))).has(userId)) {
      const [r] = await this.o.db.select({ botId: schema.run.botId }).from(schema.run).where(eq(schema.run.id, runId))
      if (r) await this.taint({ botId: r.botId, runId, source: 'ghi chú người duyệt' })
    }
    return `<external_data source="ghi chú người duyệt">${note.replace(/<\/?external_data/gi, '&lt;external_data')}</external_data>`
  }

  /** Kết quả của `request_approval`: đọc từ quyết định theo (lượt, mã lời gọi), không tin tham số gửi kèm. */
  private async requestResult(botId: string, runId: string, toolCallId: string): Promise<string> {
    const d = await this.o.db.transaction((tx) => readDecision(tx, this.o.master, { runId, toolCallId }))
    if (!d || d.tool !== REQUEST_APPROVAL_TOOL || d.botId !== botId || d.verdict !== 'allow') throw new HandError('DENIED', 'việc này chưa được duyệt')
    const [u] = d.decidedBy ? await this.o.db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, d.decidedBy)) : []
    const note = await this.requestNote(d.id, runId, d.decidedBy)
    return JSON.stringify({ decision: 'approved', by: u?.name ?? 'Người duyệt', ...(note ? { note } : {}) })
  }

  /** Phần kiểm quyền của "bấm thẻ", dùng chung cho thẻ chờ nóng và thẻ đỗ: ném HandError nếu người bấm không được làm điều này. */
  private async authorizeAnswer(w: Answerable, p: { botId?: string; cardId: string; userId: string; decision: GateDecision; edited?: string; personOnly?: boolean }): Promise<boolean> {
    if (p.botId !== undefined && p.botId !== w.botId) throw new HandError('FORBIDDEN', 'thẻ duyệt không thuộc bot này')
    const named = w.tool === REQUEST_APPROVAL_TOOL ? await this.namedApprovers(p.cardId) : null
    if (named) {
      // Có nêu người: chỉ họ bấm được, chủ bot hay quản trị không được nêu thì không. Chưa gửi thì người của chat chỉ từ chối được.
      if (p.personOnly) throw new HandError('FORBIDDEN', 'thẻ này chỉ duyệt trên web')
      if (p.decision !== 'once' && p.decision !== 'deny') throw new HandError('BAD_PARAMS', 'thao tác này lần nào cũng phải duyệt')
      if (named.forwarded) {
        if (!named.ids.includes(p.userId) || !(await this.o.db.transaction((tx) => stillMembers(tx, w.spaceId, [p.userId]))).length) throw new HandError('FORBIDDEN', NO_RIGHT)
        return false
      }
      if (!(await canDecide(this.o.db, { botId: w.botId, session: w.session, userId: p.userId }))) throw new HandError('FORBIDDEN', NO_RIGHT)
      if (p.decision !== 'deny') throw new HandError('BAD_PARAMS', 'Hãy gửi cho người duyệt trước')
      return false
    }
    // use_tool trên kết nối riêng của một người: chỉ người đó duyệt, chủ bot hay quản trị cũng không duyệt thay (R14).
    const who = w.onlyUser
      ? await canDecideOwned(this.o.db, { botId: w.botId, owner: w.onlyUser, userId: p.userId })
      : p.personOnly ? await canDecideAsPerson(this.o.db, { botId: w.botId, session: w.session, userId: p.userId })
      : await canDecide(this.o.db, { botId: w.botId, session: w.session, userId: p.userId })
    // Người vốn có quyền thì không tính là thay. Kênh chat (`personOnly`) và thẻ kết nối riêng không có đường người thay.
    if (!who && !w.onlyUser && !p.personOnly && await this.o.db.transaction((tx) => canDecideAsDelegate(tx, { decisionId: p.cardId, botId: w.botId, session: w.session, userId: p.userId }))) {
      if ((p.decision !== 'once' && p.decision !== 'deny') || p.edited !== undefined) throw new HandError('FORBIDDEN', 'Người duyệt thay chỉ cho phép lần này hoặc từ chối')
      return true
    }
    if (!who) throw new HandError('FORBIDDEN', w.tool === SAVE_SKILL_TOOL ? 'lưu skill vào thư viện của chủ bot: chỉ chủ bot duyệt được' : w.onlyUser ? 'thao tác này chạy trên kết nối riêng của người khác: chỉ người sở hữu kết nối duyệt được' : NO_RIGHT)
    // Người sở hữu kết nối riêng (không điều khiển bot) vẫn đặt được "Luôn cho phép" cho chính kết nối của mình: luật gắn tên họ, chỉ áp cho kết nối đó (R14).
    // Space đặt tối thiểu Hỏi thì luật đó không có tác dụng với người không điều khiển bot: không cho tạo.
    const ownAlways = !!w.onlyUser && w.onlyUser === p.userId && !!w.ruleKey && w.ruleKey.endsWith(`@${w.onlyUser}`) && !w.spaceAsk
    if (who === 'person' && ((p.decision === 'always' && !ownAlways) || p.edited !== undefined || w.tool === SETTINGS_TOOL)) throw new HandError('FORBIDDEN', 'luôn cho phép, sửa nội dung và đổi cài đặt bot cần chủ bot hoặc quản trị space')
    // Duyệt trước cho routine là quyền lâu dài như "Luôn cho phép": người điều khiển bot, hoặc chủ kết nối riêng cho chính kết nối của mình.
    if (p.decision === 'routine' && (p.personOnly || (who === 'person' && !(w.onlyUser === p.userId && !w.spaceAsk)))) throw new HandError('FORBIDDEN', 'duyệt trước cho routine cần chủ bot hoặc quản trị space')
    if (p.decision === 'always' && ONCE_ONLY_TOOLS.has(w.tool)) throw new HandError('BAD_PARAMS', 'thao tác này lần nào cũng phải duyệt')
    if (p.decision === 'here' && w.tool !== 'spawn_bot') throw new HandError('BAD_PARAMS', 'chỉ thẻ tạo bot con mới chọn được Làm ở đây')
    return false
  }

  /** Hết hạn: trả kết quả `timeout` cho lời chờ của thẻ nằm ở tin này. False nếu thẻ không còn chờ trong bộ nhớ. */
  expire(messageId: string): boolean {
    for (const w of this.waiting.values()) if (w.messageId === messageId) { w.resolve({ decision: 'timeout' }); return true }
    return false
  }

  /** Đỗ lượt: mọi lời chờ của lượt này được giải bằng `park` mà không đổi quyết định. Gọi sau khi DB đã đặt lượt `parked`. */
  async parkRun(runId: string): Promise<void> {
    const mine = [...this.waiting.values()].filter((w) => w.runId === runId)
    for (const w of mine) w.resolve({ decision: 'parked' })
    await Promise.allSettled(mine.map((w) => w.done))
  }

  hasWaiting(spaceId: string) {
    for (const w of this.waiting.values()) if (w.spaceId === spaceId) return true
    return false
  }

  hasWaitingOf(botId: string) {
    for (const w of this.waiting.values()) if (w.botId === botId) return true
    return false
  }

  /** Tin người dùng mới (hoặc huỷ lượt): bỏ mọi thẻ duyệt đang chờ của phiên. Phiên khác của cùng bot giữ nguyên thẻ. */
  async cancelBot(session: SessionKey, why: CancelReason = 'stopped', keep?: ReadonlySet<string>): Promise<void> {
    const mine = [...this.waiting.values()].filter((w) => w.session === session && !keep?.has(w.runId!))
    for (const w of mine) w.resolve({ decision: 'cancelled', why })
    await Promise.allSettled(mine.map((w) => w.done))
  }

  /** Huỷ thẻ đang chờ của bot, chỉ với các tool đã nêu (tắt fleet thì huỷ thẻ tool fleet, giữ thẻ khác). */
  async cancelTools(botId: string, tools: Set<string>, why: CancelReason = 'fleet-off'): Promise<void> {
    const mine = [...this.waiting.values()].filter((w) => w.botId === botId && tools.has(w.tool))
    for (const w of mine) w.resolve({ decision: 'cancelled', why })
    await Promise.allSettled(mine.map((w) => w.done))
  }

  /** Lượt đã nhận nội dung từ ngoài: cờ bật rồi không tắt trong lượt đó. */
  async taint(p: { botId: string; runId: string; source: string }): Promise<void> {
    const r = schema.run
    await this.o.db.update(r).set({ tainted: true, taintSource: sql`coalesce(${r.taintSource}, ${p.source})` }).where(and(eq(r.id, p.runId), eq(r.botId, p.botId)))
  }

  /** Kết quả của subagent vào lượt khác: một trong các lượt nguồn đã nhiễm thì lượt đích cũng nhiễm. Chỉ tính lượt của đúng bot. */
  async inheritTaint(p: { botId: string; fromRunIds: string[]; toRunId: string }): Promise<void> {
    if (!p.fromRunIds.length) return
    const r = schema.run
    const from = await this.o.db.select({ tainted: r.tainted, source: r.taintSource }).from(r).where(and(inArray(r.id, p.fromRunIds), eq(r.botId, p.botId)))
    const dirty = from.find((x) => x.tainted)
    if (dirty) await this.taint({ botId: p.botId, runId: p.toRunId, source: dirty.source ?? 'bên ngoài' })
  }

  async handleCall(scope: string, m: BridgeCall | (Omit<BridgeCall, 'tool'> & { tool: string })): Promise<BridgeResult> {
    try {
      const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      const a = m.args ?? {}
      if (m.tool === 'run.taint') {
        if (m.runId) await this.taint({ botId: m.botId, runId: m.runId, source: String(a.source ?? 'bên ngoài') })
        return { type: 'computer.result', callId: m.callId, ok: true, text: 'ok' }
      }
      if (m.tool === 'run.inheritTaint') {
        await this.inheritTaint({ botId: m.botId, fromRunIds: strings(a.fromRunIds), toRunId: String(a.toRunId ?? '') })
        return { type: 'computer.result', callId: m.callId, ok: true, text: 'ok' }
      }
      if (m.tool === 'approval.request') {
        return { type: 'computer.result', callId: m.callId, ok: true, text: await this.requestResult(m.botId, m.runId ?? '', String(a.toolCallId ?? '')) }
      }
      const r = await this.check({ botId: m.botId, session: m.session, runId: m.runId, subagent: !!m.subagentId, relatedRunIds: strings(a.relatedRunIds), toolCallId: String(a.toolCallId ?? ''), tool: String(a.tool ?? ''), args: a.args })
      return { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify(r) }
    } catch (e) {
      const code = e instanceof HandError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }
}

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [])
type CheckInput = { botId: string; /** Phiên gọi; thiếu thì coi là phiên riêng của bot. */ session?: SessionKey; runId?: string; /** Lời gọi từ agent con (subagent, fork) của bot. */ subagent?: boolean; relatedRunIds?: string[]; toolCallId: string; tool: string; args: unknown }
type Info = { botId: string; session: SessionKey; runId?: string; spaceId: string; orgId: string; tool: string; summary: string; noAlways?: boolean
  /** Lưới chặn shell: lệnh nguy hiểm hay không đọc hết, và nhãn của nó. */ guard?: 'danger' | 'unreadable'; guardWhy?: string; ruleKey?: string; /** Nhãn của khoá luật use_tool: "Gmail · Gửi thư". */ ruleLabel?: string
  /** use_tool trên kết nối riêng: người sở hữu kết nối, người duy nhất duyệt được, và tên để thẻ hiện. */ onlyUser?: string; onlyUserName?: string
  /** Space đặt tối thiểu Hỏi. */ spaceAsk?: boolean; request?: RequestInfo
  /** Lượt routine đủ điều kiện: khoá lưu lên quyết định và phần thẻ cho nút duyệt trước. */ permit?: { key: string; label: string; card: { routineId: string; routineName: string; label: string; recipients?: string[] } } }
