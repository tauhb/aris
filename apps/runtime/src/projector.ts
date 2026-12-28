import { randomUUID } from 'node:crypto'
import { and, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm'
import { ISSUE_WORK_LIMITS } from '@aris/contracts/issues'
import { DEFAULT_CONTEXT_WINDOW, isGuestSilent, KEY_PATTERNS, KEY_PREFIX_STRINGS, keyLeftBoundary, redactKeys, type CitationsCard, type SessionDividerCard } from '@aris/contracts'
import type { Redactor } from './secrets/redact.ts'
import type { RepeatGuard } from './approvals/repeat-guard.ts'
import { EXTERNAL_DENIED, UNKNOWN_AFTER_APPROVAL } from './approvals/texts.ts'
import { removeGroupSession } from './session-dirs.ts'
import { asSession, groupSession, guestThreadOf, isGuestSession, isGroupSession, personThreadOf, realBot, threadOfSession, type SessionKey } from './session-key.ts'
import { runSessionCols, sessionOfThread, threadOfKey } from './session-thread.ts'
import { recordUsage, type UsageKind } from './usage.ts'
import type { PromptInput } from './supervisor.ts'
import { appendEvent, appendMessage, botThreadOf, checkBudget, hasHotApproval, limitsFor, usagePerson, firstSentence, noteTurn, openChatSession, parkRun, dropRunPrompts, pendingRunPrompts, pruneRunPrompts, readMessage, runFailureText, runningGoalCards, runningSubagentCards, runUserTexts, runUserFiles, schema, setMemberSegment, setRunTitle, STOPPED, steered, dropReadPrompts, TURN_LIMIT_MARK, updateMessageBlocks, waitingCardsOfEndedRuns, waitingCardsOfRuns, wakeTextOfRun, type Db, type MessageBlock, type ProductEvent, releaseHold, parkRunForBudget, parkRunForOutage, sweptPark, notifyBudgetBlocked, type StoredPrompt, type ResumePoint, NO_OUTAGE } from '@aris/db'
import { BUDGET_RESUME_TEXT, budgetTrigger, OUTAGE_EXPIRED_NOTE, OUTAGE_RESUME_TEXT, parksForBudget, parksForOutage, CHILD_WAKE_MS, type OutageState } from './budget-parks.ts'
import { privateChatOf } from './private-chat.ts'
import { silenceBlock } from './bots/group-pass.ts'

export type BridgeMessage = { type: string; botId?: string; runId?: string; [k: string]: unknown }

interface Pending { session: SessionKey; text: string; timer?: NodeJS.Timeout }
/** Bộ che của lượt dùng lại tối đa chừng này dù phiên bản không đổi. */
const RUN_REDACTOR_MS = 5_000
/** Khoá bot Telegram đã có tiền tố, hoặc đang viết dở tới cuối chữ (chỉ có số, `:`, `:A`). */
const TELEGRAM_START = /\d{8,10}:AA|\d{1,10}(?::A?)?$/y
const PEM_BEGIN = '-----BEGIN '
const PEM_END = /-----END [A-Z ]{0,40}PRIVATE KEY-----/
/** Ở vị trí `i` có thể là đầu một khoá: đủ tiền tố, hoặc chữ dừng giữa tiền tố. */
function mayStartKey(text: string, i: number): boolean {
  const rest = text.length - i
  // Tiền tố của mọi mẫu trong KEY_PATTERNS, trừ Telegram (xem TELEGRAM_START).
  if (KEY_PREFIX_STRINGS.some((p) => text.startsWith(p, i) || (rest < p.length && p.startsWith(text.slice(i))))) return true
  TELEGRAM_START.lastIndex = i
  return TELEGRAM_START.test(text)
}
/**
 * Vị trí bắt đầu phần chữ đang stream phải giữ lại tới lần ghi sau. Khoá bị cắt đôi giữa hai lần ghi thì không mẫu nào khớp nên lọt (review Task 4, I1).
 * - Khối PEM có `-----BEGIN ` mà chưa có dòng END đầy đủ: giữ từ BEGIN.
 * - Chữ dừng giữa `-----BEGIN `: giữ từ dấu `-` đầu.
 * - Từ cuối (chưa có khoảng trắng phía sau): giữ từ chỗ sớm nhất một khoá có thể bắt đầu theo ranh trái của mẫu (đầu từ, sau ký tự không thuộc khoá, sau `\n` của JSON),
 *   mà ở đó có tiền tố khoá hoặc chữ dừng giữa tiền tố. Giữ cả từ, dài bao nhiêu cũng giữ (JWT dài), tới khi có khoảng trắng hay hết lượt.
 * - Chỗ khác của từ cuối không thể là đầu khoá (ranh trái của mẫu chặn), và chữ chỉ dài thêm ở cuối, nên cắt ở đó không bao giờ rơi giữa một khoá.
 */
export function carryStart(text: string, before = ''): number {
  // Xét trên chữ đã ghi ngay trước (ranh trái) nối với phần đang chờ; chỉ được giữ trong phần đang chờ.
  const s = before + text, o = before.length
  let at = s.length
  for (let b = s.indexOf(PEM_BEGIN, o); b !== -1; b = s.indexOf(PEM_BEGIN, b + 1)) {
    if (!PEM_END.test(s.slice(b))) { at = b; break }
  }
  // Mẫu PEM không có ranh trái: chữ dừng giữa `-----BEGIN ` (kể cả liền sau chữ khác, như `ab-----BEG`) thì giữ từ đó (review Task 4, I1b).
  for (let k = Math.min(PEM_BEGIN.length - 1, text.length); k > 0; k--) {
    if (s.endsWith(PEM_BEGIN.slice(0, k))) { at = Math.min(at, s.length - k); break }
  }
  // Chữ dừng ở `\`: chữ sau có thể là `n` của `\n` rồi tới khoá; cắt giữa `\` và `n` thì phần sau mất ranh trái.
  if (text.endsWith('\\')) at = Math.min(at, s.length - 1)
  for (let i = Math.max(s.search(/\S*$/), o); i < at; i++) {
    // Cùng ranh trái với KEY_PATTERNS, kể cả vị trí sau dãy thoát JSON `\n` (review Task 4, I1a).
    if (!keyLeftBoundary(s, i)) continue
    if (mayStartKey(s, i)) { at = i; break }
  }
  // Lưới cuối: điểm cắt không nằm trong một khoá đã khớp đủ (vd `-----` cuối khối PEM vừa xong trông như đầu một BEGIN mới).
  return pullOutOfKeys(keyIntervals(s), at, o) - o
}

/** Mọi lần khớp KEY_PATTERNS trong `s`, tính một lần (review Task 4, N1: không quét lại mỗi vòng lưới). */
function keyIntervals(s: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const { re } of KEY_PATTERNS) for (const m of s.matchAll(re)) out.push([m.index, m.index + m[0].length])
  return out
}
/** Lùi điểm cắt ra khỏi mọi khoá chứa nó (lặp tới khi đứng yên), không lùi quá `min`. */
function pullOutOfKeys(keys: Array<[number, number]>, at: number, min: number): number {
  for (let moved = true; moved && at > min;) {
    moved = false
    for (const [a, b] of keys) if (a < at && b > at) { at = Math.max(min, a); moved = true }
  }
  return at
}

/**
 * Điểm cắt của chữ đang stream khi có bộ che giá trị bí mật (review Task 4, vòng 3–4). Bản cuối che giá trị trước rồi mới dò khoá trên chữ đã che,
 * nên khoá được dò trên đúng bản đó (`…[bí mật: x]ghp_…` là khoá), còn giá trị được giữ trên chữ gốc (không cắt đôi một lần xuất hiện, giữ phần đầu dở).
 * `before`: hai ký tự cuối đã ghi, của bản đã che giá trị. Trả vị trí trong `text` (chữ gốc).
 */
export function streamCut(text: string, before: string, r?: Redactor): number {
  if (!r?.regions || !r.holdFrom) return carryStart(text, before)
  // Bản đã che giá trị và bảng đổi vị trí: vùng [s, e) của chữ gốc thành [vs, ve) của bản che.
  const regs = r.regions(text)
  const map: Array<{ s: number; e: number; vs: number; ve: number }> = []
  let v = '', last = 0
  for (const g of regs) { v += text.slice(last, g.s); const vs = v.length; v += g.text; map.push({ s: g.s, e: g.e, vs, ve: v.length }); last = g.e }
  v += text.slice(last)
  /** Vị trí trong bản che → chữ gốc; rơi trong chỗ thay thì về đầu vùng. */
  const toRaw = (x: number) => { let d = 0; for (const m of map) { if (x < m.vs) break; if (x < m.ve) return m.s; d = m.e - m.ve } return x + d }
  const toView = (x: number) => { let d = 0; for (const m of map) { if (x < m.s) break; if (x < m.e) return m.vs; d = m.ve - m.e } return x + d }
  const o = before.length, keys = keyIntervals(before + v)
  let at = Math.min(r.holdFrom(text), toRaw(carryStart(v, before)))
  for (let moved = true; moved && at > 0;) {
    moved = false
    const k = toRaw(pullOutOfKeys(keys, toView(at) + o, o) - o)
    if (k < at) { at = k; moved = true }
    const h = r.holdFrom(text, at)
    if (h < at) { at = h; moved = true }
  }
  return at
}
export type RunEnd = 'completed' | 'cancelled' | 'failed'
/** Lượt giữ tin trả lời tới cuối lượt (routine 'when_new') hoặc đã gọi routine_skip, pass. `trailing`: bước đang viết bắt đầu lúc lượt còn skip. */
interface Held { hold: boolean; skipped: boolean; texts: string[]; trailing?: boolean }

const ENDED = ['completed', 'cancelled', 'failed']
/** Supervisor đánh lỗi lượt treo bằng câu này; bộ chạy việc nền đọc lại để ghi "chưa xong". */
export const TURN_TIMEOUT_ERROR = 'quá thời gian cho một lượt'

/** Trạng thái kết thúc của thẻ mồ côi, theo chữ mỗi loại thẻ có sẵn trên web. */
const ORPHAN_STATE: Record<string, string> = { ask: 'stale', 'secret-request': 'stale', connect: 'stale', need: 'timeout', 'app-public': 'expired' }

/** Trạng thái của thẻ mục tiêu; 'timeout' là hết hạn tổng của goal (60 phút từ lúc tạo). */
const GOAL_STATES = new Set(['running', 'done', 'blocked', 'stopped', 'exhausted', 'timeout'])

/**
 * Tin từ runner mang khoá phiên (`SessionKey`): id bot cho phiên riêng, `botId~threadId` cho phiên nhóm.
 * Chỗ nào cần thread thì lấy từ lượt (`botCtx`); chỗ cần bot thật (usage, che bí mật) phải qua `realBot`.
 */
export class Projector {
  private queues = new Map<string, Promise<void>>()
  /** Các lần ghi lượt sang `running` đang dở. */
  private marking = new Set<Promise<void>>()
  /** Lượt có turn/start đã nhận mà chưa xử lý xong (hoặc xử lý hỏng): true là ghi xong. */
  private starting = new Map<string, Promise<boolean>>()
  private pending = new Map<string, Pending>()
  private cancelRequested = new Set<string>()
  /** Lượt bị lái cắt ngang: turn/end huỷ của phần bị cắt chưa phải kết thúc thật, lượt nối tiếp còn chạy. */
  private steered = new Set<string>()
  private held = new Map<string, Held>()
  /** Số lần lượt được nói lại (`unskipRun`), kể cả khi chưa pass. Xoá khi lượt xong. */
  private unskips = new Map<string, number>()
  private finishListeners: Array<(runId: string, status: RunEnd, error?: string) => Promise<void>> = []
  private ctxCache = new Map<string, { threadId: string; orgId: string; spaceId: string }>()
  /** Thẻ "mọi model đều lỗi" đang hoãn: lượt đỗ được thì bỏ. */
  private failedCards = new Map<string, Record<string, unknown>>()
  /** Lượt đã có trả lời thật từ model. */
  private answered = new Set<string>()
  private flushMs: number
  private redact?: (botId: string, text: string) => Promise<string>
  private botRedactor: (botId: string) => Promise<Redactor>
  /** Bộ che của lượt cho phần chữ đang stream: lấy một lần mỗi lượt, không hỏi lại mỗi nhịp ghi. Bỏ khi lượt xong. */
  private runRedactors = new Map<string, { version: string; at: number; r: Promise<Redactor> }>()
  private botRedactorVersion: () => string
  private streamTail = new Map<string, string>()
  private dataDir?: string
  private repeat?: RepeatGuard
  /** NC6: soát số trích dẫn của tin bot theo lượt (CitationBook.finalize): giữ số khớp đoạn đã tìm, xoá số bịa, trả thẻ nguồn. */
  private cite?: (runId: string, text: string) => { text: string; card: CitationsCard | null }

  /**
   * Không có `redact` thì không ghi tiêu đề lượt: tiêu đề chỉ được lưu sau khi đã che bí mật.
   * `redact` che chữ người dùng gõ (giá trị đã lưu); `botRedactor` che chữ bot viết trước khi lưu (giá trị đã lưu cộng khoá theo tiền tố, NC3 phần D).
   */
  constructor(private db: Db, private master: Buffer, opts: { flushMs?: number; redact?: (botId: string, text: string) => Promise<string>; botRedactor?: (botId: string) => Promise<Redactor>; /** Phiên bản bộ che (Redactors.version): đổi khi bí mật lưu hay bí mật tạm đổi, projector lấy lại bộ che của lượt. */ botRedactorVersion?: () => string; /** Có thì phiên nhóm xoay session xoá segment cũ hơn segment ngay trước. */ dataDir?: string; /** NC6: soát số trích dẫn và dựng thẻ nguồn cho tin bot của lượt. */ cite?(runId: string, text: string): { text: string; card: CitationsCard | null } } = {}) {
    this.flushMs = opts.flushMs ?? 120
    this.redact = opts.redact
    this.botRedactor = opts.botRedactor ?? (async () => redactKeys)
    this.botRedactorVersion = opts.botRedactorVersion ?? (() => '')
    this.dataDir = opts.dataDir
    this.cite = opts.cite
  }

  /** Che chữ bot viết trước khi lưu (giá trị đã lưu cộng khoá theo tiền tố). */
  private async redactBot(botId: string, text: string) { return (await this.botRedactor(botId))(text) }

  /** `lost`: runner gửi tin đã mất chưa, hỏi lúc xử lý (tin có thể nằm chờ trong hàng lâu hơn runner sống). */
  handle(msg: BridgeMessage, lost: () => boolean = () => false): Promise<void> {
    const key = msg.botId ?? '_'
    const done = (this.queues.get(key) ?? Promise.resolve()).then(() => this.process(msg, lost))
    const next = done.catch((e) => { console.error('[projector]', e) })
    this.queues.set(key, next)
    const { runId } = msg
    if (runId && msg.type === 'event.durable' && msg.eventType === 'turn/start') {
      const recorded: Promise<boolean> = done.then(() => { if (this.starting.get(runId) === recorded) this.starting.delete(runId); return true }, () => false)
      this.starting.set(runId, recorded)
    }
    return next
  }

  /**
   * Thao tác của lượt chỉ được chạy sau khi lượt đã ghi là đang chạy: còn `queued` kèm lời đã lưu mà runtime chết thì mở lại sẽ gửi lại, thao tác chạy hai lần.
   * undefined: không phải chờ. false: lượt vẫn `queued`. Chỉ chờ turn/start của đúng lượt, không chờ cả hàng của phiên.
   */
  startRecorded(runId: string): Promise<boolean> | undefined {
    return this.starting.get(runId)?.then(async (ok) => {
      if (ok) return true
      // Ghi hỏng: hỏi lại sổ, lỗi có thể xảy ra sau khi đã ghi, hoặc tin sau đã ghi bù.
      const [r] = await this.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId))
      if (r?.status === 'queued') return false
      this.starting.delete(runId)
      return true
    })
  }

  /**
   * Chờ projector xử lý xong mọi tin đã nhận của phiên. Supervisor đóng mục lượt ngay lúc turn/end tới, còn trạng thái lượt chỉ được ghi khi projector
   * tới lượt tin đó, sau các tin trước nó trong hàng của phiên (dòng sổ usage ước tính của lời gọi bị cắt: NC15b).
   */
  idle(session: SessionKey): Promise<void> { return this.queues.get(session) ?? Promise.resolve() }

  markCancelRequested(runId: string) { this.cancelRequested.add(runId) }
  isCancelRequested(runId: string) { return this.cancelRequested.has(runId) }

  /** Giữ tin trả lời của lượt tới khi lượt xong; bị skip thì bỏ. */
  holdText(runId: string) {
    // Gọi lại cho cùng lượt (nối lại lượt đỗ) không được bỏ chữ đang giữ hay dấu skip.
    const h = this.held.get(runId)
    if (h) h.hold = true
    else this.held.set(runId, { hold: true, skipped: false, texts: [] })
  }

  /** routine_skip: bỏ mọi tin trả lời còn lại của lượt. */
  skipRun(runId: string) {
    const h = this.held.get(runId) ?? { hold: false, skipped: false, texts: [] }
    h.skipped = true; h.texts = []
    this.held.set(runId, h)
  }

  /** Lượt đã pass mà có người nhắn tiếp vào: phải trả lời được, không thì tin của họ mất. Bước đang viết dở vẫn bị bỏ (`trailing`). */
  unskipRun(runId: string) {
    this.unskips.set(runId, this.unskipCount(runId) + 1)
    // Tin lái tới lượt vừa kết thúc thì không còn finish nào dọn.
    if (this.unskips.size > 1000) this.unskips.delete(this.unskips.keys().next().value!)
    const h = this.held.get(runId)
    if (h) h.skipped = false
  }

  /** Lấy lúc bắt đầu xét pass, đưa lại cho `passRun`. Cờ `may_pass` không đủ: chính người hỏi nhắn thêm mà không @ thì cờ vẫn bật. */
  unskipCount(runId: string) { return this.unskips.get(runId) ?? 0 }

  /** Pass, trừ khi có tin lái vào từ lúc lấy `count`: tin đó phải được trả lời. Kiểm và skip liền nhau, không có await xen giữa. */
  passRun(runId: string, count: number): boolean {
    if (this.unskipCount(runId) !== count) return false
    this.skipRun(runId)
    return true
  }

  /** Chữ của bước đang viết bị bỏ: lượt đã skip, hoặc bước đó bắt đầu trước khi lượt được nói lại. */
  private muted(runId: string) { const h = this.held.get(runId); return !!h && (h.skipped || !!h.trailing) }

  /** Như `muted`, ở cuối bước: bước sau không còn bị bỏ vì `trailing`. */
  private endStep(runId: string) {
    const muted = this.muted(runId), h = this.held.get(runId)
    if (h) h.trailing = false
    return muted
  }

  /** Lượt nhóm còn quyền pass: chữ chưa được lộ ra nhóm. Đọc DB mỗi lần vì tin gọi đích danh có thể vừa tắt quyền. */
  private async canStillPass(session: SessionKey, runId: string): Promise<boolean> {
    if (!isGroupSession(session)) return false
    const [r] = await this.db.select({ mayPass: schema.run.mayPass }).from(schema.run).where(eq(schema.run.id, runId))
    return !!r?.mayPass
  }

  /** Nghe lượt kết thúc (đã ghi trạng thái run). */
  onFinish(fn: (runId: string, status: RunEnd, error?: string) => Promise<void>) { this.finishListeners.push(fn) }

  private parkListeners: Array<(runId: string) => void> = []
  /** Nghe lượt vừa đỗ (chờ duyệt hay chờ ngân sách): chỗ chạy của nó trống ra. */
  onPark(fn: (runId: string) => void) { this.parkListeners.push(fn) }

  private cardListeners: Array<(runId: string) => void> = []
  /** Nghe thẻ chờ người vừa mở: lượt đó không còn chiếm chỗ của việc nền. */
  onCard(fn: (runId: string) => void) { this.cardListeners.push(fn) }

  /** Tin hệ thống (thẻ routine, báo routine tự tắt). */
  async postSystem(botId: string, runId: string | undefined, blocks: MessageBlock[]): Promise<string> {
    const c = await this.botCtx(botId, runId)
    const m = await this.db.transaction((tx) => appendMessage(tx, this.master, { threadId: c.threadId, role: 'system', blocks, runId }))
    await this.emit(c.threadId, { type: 'thread.message.created', message: m }, runId)
    return m.id
  }

  private readonly budgetParkListeners: Array<(runId: string) => Promise<void>> = []
  onBudgetParked(fn: (runId: string) => Promise<void>) { this.budgetParkListeners.push(fn) }

  /** Lượt vừa bị 402 mà chưa kết thúc: chờ turn/end để đỗ, hay đăng thẻ để biết khi lượt kết thúc đường khác. */
  private readonly budgetStops = new Map<string, ResumePoint | undefined>()

  /**
   * NC15b: lượt chạm trần. Lượt đỗ được (GĐ 3): chỉ ghi nhớ, vì bridge còn đang chạy.
   * Lượt khách, thử, theo dõi: ghi run.end_reason và đăng thẻ ngay, lượt kết thúc bằng lỗi như thường.
   */
  async budgetStop(session: SessionKey, runId: string, resume?: ResumePoint) {
    const trigger = await budgetTrigger(this.db, runId)
    if (trigger && parksForBudget({ trigger })) { this.budgetStops.set(runId, resume); return }
    await this.budgetNotice(session, runId)
  }

  /** Một lượt chỉ một thẻ (đặt end_reason atomic): subagent cùng lượt chạm trần thì bỏ qua. */
  private async budgetNotice(session: SessionKey, runId: string, endReason = true) {
    if (endReason) {
      const marked = await this.db.update(schema.run).set({ endReason: 'budget_exceeded' })
        .where(and(eq(schema.run.id, runId), sql`${schema.run.endReason} is distinct from 'budget_exceeded'`)).returning({ id: schema.run.id })
      if (!marked.length) return
    }
    await this.postSystem(session, runId, [{ type: 'card', card: await this.budgetFigures(session, runId) }])
  }

  /** Số liệu kiểm lại lúc này (không tin chữ trong thông báo lỗi). Không còn trần nào bị vượt: `figures: false`, web không kèm số. */
  private async budgetFigures(session: SessionKey, runId: string, needUsd = 0) {
    const c = await this.botCtx(session, runId)
    const botId = realBot(session)
    const userId = await usagePerson(this.db, { botId, runId })
    const v = await checkBudget(this.db, { orgId: c.orgId, botId, userId, model: '', ...(needUsd > 0 ? { needUsd } : {}) }).catch(() => null)
    return v && !v.ok
      ? { kind: 'budget_stop', scope: v.scope, scopeId: v.scopeId, name: v.name, spentUsd: v.spentUsd, limitUsd: v.limitUsd, resetsAt: v.resetsAt }
      : { kind: 'budget_stop', figures: false, scope: 'org', scopeId: c.orgId, name: '', spentUsd: 0, limitUsd: 0, resetsAt: '' }
  }

  /**
   * GĐ 3: đỗ lượt hết ngân sách cùng lời sẽ gửi tiếp và thẻ chờ, trong một giao dịch.
   * false: lượt không đỗ được hay đỗ hỏng; nơi gọi kết thúc lượt như cũ.
   */
  async parkForBudget(session: SessionKey, runId: string, prompt: StoredPrompt): Promise<boolean> {
    try {
      const trigger = await budgetTrigger(this.db, runId)
      if (!trigger || !parksForBudget({ trigger })) return false
      await this.flush(runId)
      const [r] = await this.db.select({ need: schema.run.budgetNeedUsd }).from(schema.run).where(eq(schema.run.id, runId))
      const needUsd = Number(r?.need ?? 0)
      const figures = await this.budgetFigures(session, runId, needUsd)
      const { threadId } = await this.botCtx(session, runId)
      let stopped = false
      const parked = await this.db.transaction(async (tx) => {
        const x = await parkRunForBudget(tx, this.master, { runId, prompt })
        stopped = !!x.stopped
        if (!x.parked) return false
        const card = { ...figures, id: randomUUID(), state: 'waiting', botId: realBot(session), needUsd, expiresAt: x.expiresAt.toISOString() }
        const m = await appendMessage(tx, this.master, { threadId, role: 'system', blocks: [{ type: 'card', card }], runId })
        await appendEvent(tx, this.master, { threadId, event: { type: 'thread.message.created', message: m }, runId })
        if ('scopeId' in figures && figures.figures !== false) {
          const { orgId } = await this.botCtx(session, runId)
          await notifyBudgetBlocked(tx, { orgId, scope: figures.scope as 'org' | 'department' | 'user' | 'bot', scopeId: figures.scopeId })
        }
        return true
      })
      if (parked) for (const fn of this.parkListeners) fn(runId)
      // Dừng bấm trong lúc đang đỗ: bot đã rảnh nên không còn sự kiện nào đóng lượt, đóng ở đây.
      if (parked && (this.cancelRequested.delete(runId) || stopped)) {
        this.budgetStops.delete(runId)
        await this.db.update(schema.run).set({ status: 'cancelled', parkedSince: null }).where(and(eq(schema.run.id, runId), eq(schema.run.status, 'parked'), eq(schema.run.parkReason, 'budget')))
        await this.closeBudgetCards(runId, 'cancelled')
        await this.endParked(runId, 'Đã huỷ việc đang chờ ngân sách.')
        return true
      }
      if (parked) {
        this.budgetStops.delete(runId)
        await this.closeOutageCard(runId, 'moved', { forget: true })
        this.forgetTurn(runId)
        for (const fn of this.budgetParkListeners) await fn(runId).catch((e) => console.error('[budget] sau khi đỗ:', (e as Error).message))
      }
      return parked
    } catch (e) {
      console.error('[budget] không đỗ được lượt:', (e as Error).message)
      return false
    }
  }

  /**
   * Mọi model lỗi tạm thời: đỗ lượt để vòng quét chạy lại, kèm một dòng trạng thái trong chat (dùng lại tin cũ ở lần đỗ sau).
   * false: lượt không đỗ được; 'expired': đã quá hạn 24 giờ.
   */
  private async parkForOutage(session: SessionKey, runId: string, at: { resume?: ResumePoint; notBefore?: number }): Promise<boolean | 'expired'> {
    try {
      const trigger = await budgetTrigger(this.db, runId)
      if (!trigger || !parksForOutage({ trigger })) return false
      await this.flush(runId)
      const [r] = await this.db.select({ tools: schema.run.toolCount }).from(schema.run).where(eq(schema.run.id, runId))
      // Đã chạy công cụ: chỉ nối đúng phiên cũ, kẻo chạy lại thao tác. Chưa chạy gì: nhắc lại yêu cầu, đổi model sang phiên mới vẫn làm được.
      const asked = r?.tools ? [] : (await this.db.transaction((tx) => runUserTexts(tx, this.master, runId))).filter((x) => x.trim())
      const files = r?.tools ? [] : await this.db.transaction((tx) => runUserFiles(tx, this.master, runId))
      const prompt: StoredPrompt = {
        text: [OUTAGE_RESUME_TEXT, ...(asked.length ? [`Yêu cầu đang làm:\n${asked.join('\n\n')}`] : [])].join('\n\n'),
        ...(r?.tools && at.resume ? { resume: at.resume } : {}),
        ...(files.length ? { files } : {}),
      }
      const { threadId } = await this.botCtx(session, runId)
      let stopped = false, expired = false
      const parked = await this.db.transaction(async (tx) => {
        const x = await parkRunForOutage(tx, this.master, { runId, prompt, ...(at.notBefore ? { notBefore: new Date(at.notBefore) } : {}) })
        stopped = !!x.stopped
        expired = !!x.expired
        if (!x.parked) return false
        const card = { kind: 'model_outage', id: randomUUID(), state: 'waiting', botId: realBot(session), retryAt: x.retryAt.toISOString(), expiresAt: x.expiresAt.toISOString(), ...(r?.tools ? { toolsRan: true } : {}) }
        if (x.cardId) {
          const { threadId: at, ...message } = await updateMessageBlocks(tx, this.master, { messageId: x.cardId, blocks: [{ type: 'card', card }] })
          await appendEvent(tx, this.master, { threadId: at, event: { type: 'thread.message.updated', message }, runId })
        } else {
          const m = await appendMessage(tx, this.master, { threadId, role: 'system', blocks: [{ type: 'card', card }], runId })
          await tx.update(schema.run).set({ outageCardId: m.id }).where(eq(schema.run.id, runId))
          await appendEvent(tx, this.master, { threadId, event: { type: 'thread.message.created', message: m }, runId })
        }
        return true
      })
      if (expired) { await this.closeOutageCard(runId, 'expired'); return 'expired' }
      if (!parked) return false
      this.forgetTurn(runId)
      for (const fn of this.parkListeners) fn(runId)
      // Dừng bấm trong lúc đang đỗ: như đỗ vì ngân sách.
      if (this.cancelRequested.delete(runId) || stopped) {
        await this.db.update(schema.run).set({ status: 'cancelled', parkedSince: null }).where(and(eq(schema.run.id, runId), eq(schema.run.status, 'parked'), eq(schema.run.parkReason, 'model_outage')))
        await this.closeOutageCard(runId, 'cancelled')
        await this.endParked(runId, 'Đã dừng việc đang chờ AI.')
        return true
      }
      for (const fn of this.budgetParkListeners) await fn(runId).catch((e) => console.error('[outage] sau khi đỗ:', (e as Error).message))
      return true
    } catch (e) {
      console.error('[outage] không đỗ được lượt:', (e as Error).message)
      return false
    }
  }

  /**
   * Đổi dòng trạng thái gián đoạn còn mở (đang chờ hay đang thử lại). 'resumed' chỉ khi model đã trả lời hay lượt xong.
   * `forget`: lượt không còn dùng lại tin này.
   */
  async closeOutageCard(runId: string, state: OutageState, o: { decidedBy?: string; retryAt?: Date; forget?: boolean } = {}) {
    const [r] = await this.db.select({ id: schema.run.outageCardId }).from(schema.run).where(eq(schema.run.id, runId))
    if (!r?.id) return
    const extra = { ...(o.decidedBy ? { decidedBy: o.decidedBy } : {}), ...(o.retryAt ? { retryAt: o.retryAt.toISOString() } : {}) }
    await this.updateCardIf(r.id, (c) => ((c.state === 'waiting' || c.state === 'retrying') && c.state !== state ? { ...c, state, ...extra } : undefined))
    if (o.forget) await this.db.update(schema.run).set({ outageCardId: null }).where(eq(schema.run.id, runId))
  }

  /** Model trả lời được: đợt gián đoạn của lượt đã qua. Lần sau đếm lại từ đầu, kèm dòng trạng thái mới. */
  private async modelAnswered(runId: string) {
    this.answered.add(runId)
    const [r] = await this.db.select({ since: schema.run.outageSince }).from(schema.run).where(eq(schema.run.id, runId))
    if (!r?.since) return
    await this.closeOutageCard(runId, 'resumed', { forget: true })
    await this.db.update(schema.run).set(NO_OUTAGE).where(eq(schema.run.id, runId))
  }

  /**
   * Con xong đánh thức cha trong lúc lượt đang đỗ chờ model: nhận lại lượt, không để vòng quét gửi việc đó lần nữa.
   * Khoá dòng nên vòng quét và đường này không cùng nhận.
   */
  private async reclaimOutage(session: SessionKey, runId: string): Promise<boolean> {
    const now = new Date()
    const won = await this.db.transaction(async (tx) => {
      const [r] = await tx.select({ status: schema.run.status, reason: schema.run.parkReason, end: schema.run.endReason }).from(schema.run).where(eq(schema.run.id, runId)).for('update')
      if (!r || r.reason !== 'model_outage' || r.end === STOPPED || (r.status !== 'parked' && r.status !== 'waiting')) return false
      await tx.update(schema.run).set({ status: 'running', startedAt: now, parkReason: null, parkedSince: null,
        parkedMs: sql`${schema.run.parkedMs} + GREATEST(0, COALESCE(EXTRACT(EPOCH FROM (${now.toISOString()}::timestamptz - ${schema.run.parkedSince})) * 1000, 0))::bigint` }).where(eq(schema.run.id, runId))
      await dropRunPrompts(tx, runId)
      return true
    })
    if (!won) return false
    await this.closeOutageCard(runId, 'retrying')
    const { threadId } = await this.botCtx(session, runId)
    await this.emit(threadId, { type: 'run.started', runId, botId: realBot(session) }, runId)
    return true
  }

  /** Bỏ trạng thái trong bộ nhớ của lượt vừa đỗ. */
  private forgetTurn(runId: string) {
    this.failedCards.delete(runId); this.answered.delete(runId)
  }

  /** Lượt kết thúc: thẻ chờ ngân sách còn mở đóng theo. */
  async closeBudgetCards(runId: string, state: 'resumed' | 'cancelled' | 'expired', decidedBy?: string) {
    const rows = await this.db.select({ id: schema.waitingCard.messageId }).from(schema.waitingCard)
      .where(and(eq(schema.waitingCard.runId, runId), eq(schema.waitingCard.kind, 'budget_stop'), isNull(schema.waitingCard.closedAt)))
    for (const r of rows) await this.updateCardIf(r.id, (c) => (c.state === 'waiting' ? { ...c, state, ...(decidedBy ? { decidedBy } : {}), doneAt: new Date().toISOString() } : undefined))
  }

  /** Tin chữ của bot do tool đăng (message_bot trong nhóm). Phải có runId: groupInherit bỏ qua tin bot không có lượt. */
  postBotText(session: SessionKey, runId: string, text: string) { return this.botText(session, runId, text) }

  /** NC6: khối của tin chữ bot (đã che). Số trích dẫn khớp đoạn kb_search của lượt thì giữ và gắn thẻ nguồn ngay sau chữ; số bịa bị xoá. */
  private botBlocks(runId: string | undefined, safe: string): MessageBlock[] {
    // Cố ý: citeAndMark ghi answer_cited (không await, lỗi chỉ cảnh báo) TRƯỚC khi lưu tin, để việc ghi sổ Kho không bao giờ chặn hay làm hỏng tin bot.
    const cited = runId && this.cite ? this.cite(runId, safe) : { text: safe, card: null }
    return [{ type: 'text', text: cited.text }, ...(cited.card ? [{ type: 'card' as const, card: cited.card as unknown as Record<string, unknown> }] : [])]
  }

  /** Ghi tin chữ của bot, trừ khi lượt đang giữ hoặc đã skip. */
  private async botText(session: SessionKey, runId: string | undefined, text: string) {
    const h = runId ? this.held.get(runId) : undefined
    if (h?.skipped) return
    if (h?.hold) { h.texts.push(text); return }
    const c = await this.botCtx(session, runId)
    const safe = await this.redactBot(realBot(session), text)
    const m = await this.db.transaction((tx) => appendMessage(tx, this.master, { threadId: c.threadId, role: 'bot', blocks: this.botBlocks(runId, safe), runId }))
    await this.emit(c.threadId, { type: 'thread.message.created', message: m }, runId)
  }

  async flushAll() {
    await Promise.all([...this.queues.values()])
    for (const runId of [...this.pending.keys()]) await this.flush(runId)
  }

  /**
   * Thread của một tin. Có lượt thì lấy thread từ chính lượt, để lỡ nhầm khoá cũng không đăng sai chỗ.
   * Không có lượt: thread theo khoá phiên (nhóm, riêng của người khác), khoá `<bot>` là thread của chủ bot.
   * Thread của lượt chỉ nhớ khi lượt còn chạy (finish xoá khi lượt xong), nếu không Map phình theo số lượt.
   */
  private async botCtx(key: string, runId?: string) {
    const session = asSession(key)
    const hit = this.ctxCache.get(runId ? `run:${runId}` : session)
    if (hit) return hit
    const [r] = runId ? await this.db.select({ threadId: schema.run.threadId, status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId)) : []
    const threadId = r?.threadId ?? await threadOfKey(this.db, session)
    const [th] = await this.db.select().from(schema.thread).where(eq(schema.thread.id, threadId))
    if (!th) throw new Error(`không có thread cho ${key}`)
    const v = { threadId: th.id, orgId: th.orgId, spaceId: th.spaceId }
    if (!r) this.ctxCache.set(session, v)
    else if (!ENDED.includes(r.status)) this.ctxCache.set(`run:${runId}`, v)
    return v
  }

  private emit(threadId: string, event: ProductEvent, runId?: string) {
    return this.db.transaction((tx) => appendEvent(tx, this.master, { threadId, event, runId }))
  }

  private async markRunning(...p: Parameters<Projector['writeRunning']>) {
    const w = this.writeRunning(...p)
    this.marking.add(w)
    try { await w } finally { this.marking.delete(w) }
  }

  private async writeRunning(runId: string, session: SessionKey, firstResponse: boolean, reopenFailed: boolean, lost: () => boolean) {
    // Runner đã mất thì không ai kết thúc lượt nữa: tin tới muộn của nó không được mở lại lượt đã kết thúc, kẻo lượt treo ở `running`.
    const reopen = !lost()
    if (reopenFailed) {
      this.childEndedAt.delete(runId)
      if (reopen && await this.reclaimOutage(session, runId)) return
    }
    const [r] = await this.db.select().from(schema.run).where(eq(schema.run.id, runId))
    if (!r) return
    const now = new Date()
    const patch: Partial<typeof schema.run.$inferInsert> = {}
    // Lượt đã chạy lại: hết lý do đỗ (giữ hạn `park_expires_at` cho lần đỗ sau).
    if (r.status === 'queued') { patch.status = 'running'; patch.startedAt = r.startedAt ?? now; patch.parkReason = null }
    // Mở lại lượt đã xong (con nhắn về): giờ của lượt tính lại, nếu không sweep coi là quá giờ ngay. Thời lượng của lượt chỉ còn tính phần mở lại.
    // Lượt đã pass mở lại thì chưa còn là im lặng (tải trang giữa chừng, groupFloor); pass lại thì finish ghi skipped.
    if (reopen && r.status === 'completed') { patch.status = 'running'; patch.startedAt = now; patch.endedAt = null; patch.skipped = false }
    // Lượt bị đánh lỗi (quá giờ) mà con vẫn chạy: con xong đánh thức cha thành một lượt mới trong cùng run. Mở lại để lượt đó có giờ của sweep và nút Dừng, giữ nguyên lỗi (lúc kết thúc vẫn là failed).
    // Chỉ turn/start mới mở lại: chunk muộn của lượt vừa bị huỷ không được làm run sống lại.
    if (reopen && reopenFailed && r.status === 'failed') { patch.status = 'running'; patch.startedAt = now; patch.endedAt = null }
    if (firstResponse && !r.firstResponseAt) patch.firstResponseAt = now
    if (Object.keys(patch).length) {
      // Trạng thái vừa đổi sau lần đọc ở trên (bước dọn đánh lỗi, người huỷ): bản đổi đó thắng.
      const hit = await this.db.transaction(async (tx) => {
        const rows = await tx.update(schema.run).set(patch).where(and(eq(schema.run.id, runId), eq(schema.run.status, r.status))).returning({ id: schema.run.id })
        // Bỏ lời đã lưu cùng giao dịch: chết giữa chừng thì lời còn nguyên để gửi lại. Lượt từng đỗ chờ duyệt: lời nằm lại tới khi bot đọc (`prompt.read`).
        // `steered` đọc park_reason mà lệnh trên vừa xoá, nên lượt đỗ vì tiền xét theo dòng đọc trước.
        if (rows.length && r.status === 'queued' && (sweptPark(r.parkReason) || !(await steered(tx, runId)))) await dropRunPrompts(tx, runId)
        return rows.length > 0
      })
      if (!hit) return
    }
    if (r.status === 'queued' && r.parkReason === 'budget') await this.closeBudgetCards(runId, 'resumed')
    if (r.status === 'queued' && r.parkReason === 'model_outage') await this.closeOutageCard(runId, 'retrying')
    if (patch.status === 'running' && !r.title) await this.setTitle(runId, session)
    // Cả lúc mở lại: web đã xoá lượt khỏi chỗ đang chạy khi nhận run.completed hoặc run.failed, lượt mở lại mà chờ thẻ ngay thì không có chunk nào để hiện lại nút Dừng.
    if (patch.status === 'running') {
      const { threadId } = await this.botCtx(session, runId)
      await this.emit(threadId, { type: 'run.started', runId, botId: realBot(session) }, runId)
    }
  }

  /** NC5: nối bộ đếm lệnh lặp lỗi (dựng ở index.ts cùng Gate). */
  setRepeatGuard(g: RepeatGuard) { this.repeat = g }

  /** Tool bị từ chối (người, luật, hết giờ) không phải lỗi tool dù dsh trả isError. */
  private async deniedCall(runId: string, result: { toolCallId?: unknown; content?: unknown }) {
    // Thẻ duyệt máy ngoài (2E) nằm sau cửa duyệt nên không có trong approval_decision, chỉ thấy qua lời trả của tool.
    const texts = Array.isArray(result.content) ? result.content.map((b: { text?: unknown }) => b?.text) : [result.content]
    if (texts.some((t) => typeof t === 'string' && Object.values(EXTERNAL_DENIED).some((d) => t.includes(`[DENIED] ${d}`)))) return true
    const toolCallId = result.toolCallId
    if (typeof toolCallId !== 'string') return false
    const [d] = await this.db.select({ verdict: schema.approvalDecision.verdict }).from(schema.approvalDecision)
      .where(and(eq(schema.approvalDecision.runId, runId), eq(schema.approvalDecision.toolCallId, toolCallId)))
    return d?.verdict === 'deny'
  }

  /** Tên routine, hoặc câu đầu của tin người dùng (ở nhóm: tin đã đánh thức lượt); lỗi thì bỏ qua để không làm hỏng lượt. */
  private async setTitle(runId: string, session: SessionKey) {
    if (!this.redact) return
    try {
      const [rt] = await this.db.select({ name: schema.routine.name }).from(schema.routineRun)
        .innerJoin(schema.routine, eq(schema.routine.id, schema.routineRun.routineId)).where(eq(schema.routineRun.runId, runId))
      // Tin người ở nhóm chỉ mang run_id của lượt đầu nó đánh thức: các lượt khác lấy tin đã đánh thức chúng.
      const raw = rt?.name
        ?? (await this.db.transaction((tx) => runUserTexts(tx, this.master, runId))).find((x) => x.trim())
        ?? (isGroupSession(session) ? await this.db.transaction((tx) => wakeTextOfRun(tx, this.master, runId)) : null)
      // Che trước khi cắt câu: cắt trước thì mảnh giá trị không còn khớp để che.
      const title = raw ? firstSentence(await this.redact(realBot(session), raw)) : null
      if (title) await this.db.transaction((tx) => setRunTitle(tx, this.master, { runId, title }))
    } catch (e) {
      console.error('[projector] tiêu đề lượt:', (e as Error).message)
    }
  }

  /**
   * Ghi phần chữ đang viết dở (đã che). Lần ghi theo nhịp (`final` = false) giữ lại từ cuối chưa có khoảng trắng phía sau:
   * khoá bị cắt đôi giữa hai lần ghi thì không mẫu nào khớp. Lần ghi cuối (trước tin trả lời, khi lượt xong) ghi hết.
   */
  private async flush(runId: string, final = true) {
    const p = this.pending.get(runId)
    if (!p) return
    clearTimeout(p.timer)
    this.pending.delete(runId)
    let text = p.text
    // Hai ký tự cuối đã ghi của đoạn đang viết: ranh trái của khoá ở đầu phần này (`tokenghp_…` không phải khoá, `\nghp_…` là khoá).
    const ctx = this.streamTail.get(runId) ?? ''
    const redact = await this.runRedactor(runId, p.session)
    if (!final) {
      const at = streamCut(text, ctx, redact)
      const keep = text.slice(at)
      text = text.slice(0, at)
      if (keep) this.pending.set(runId, { session: p.session, text: keep })
    }
    // Lần ghi cuối đóng đoạn (tin trả lời tới ngay sau): đoạn sau bắt đầu lại từ đầu chữ.
    if (final) this.streamTail.delete(runId)
    else if (text) {
      // Ranh trái lấy từ bản đã che giá trị, như lúc che cả tin (review Task 4, N2).
      this.streamTail.set(runId, (ctx + (redact.values ? redact.values(text) : text)).slice(-2))
      if (this.streamTail.size > 1000) this.streamTail.delete(this.streamTail.keys().next().value!)
    }
    if (!text || this.muted(runId) || await this.canStillPass(p.session, runId)) return
    const { threadId } = await this.botCtx(p.session, runId)
    // Che kèm hai ký tự đã ghi trước đó làm ranh trái, để khoá ở đầu phần này được xét đúng như lúc che cả tin.
    const delta = redact(text, ctx)
    await this.emit(threadId, { type: 'thread.progress', runId, delta }, runId)
  }

  /**
   * Bộ che của lượt cho phần chữ đang stream: không hỏi DB mỗi nhịp ghi, nhưng lấy lại khi phiên bản bộ che đổi (bí mật tạm của request_secret,
   * mã TOTP, bí mật vừa lưu: review Task 4, I1c) và sau RUN_REDACTOR_MS (bí mật lưu từ tiến trình khác không qua invalidate).
   */
  private runRedactor(runId: string, session: SessionKey): Promise<Redactor> {
    const version = this.botRedactorVersion(), now = Date.now()
    const hit = this.runRedactors.get(runId)
    if (hit && hit.version === version && now - hit.at < RUN_REDACTOR_MS) return hit.r
    const r = this.botRedactor(realBot(session))
    this.runRedactors.set(runId, { version, at: now, r })
    r.catch(() => { if (this.runRedactors.get(runId)?.r === r) this.runRedactors.delete(runId) })
    // Lượt kết thúc không qua finish (turn/end muộn của lượt đã dừng) cũng không để Map phình mãi.
    if (this.runRedactors.size > 1000) this.runRedactors.delete(this.runRedactors.keys().next().value!)
    return r
  }

  private async finish(runId: string, session: SessionKey, status: RunEnd, error?: string) {
    // NC21b: lượt Theo dõi (có trần lượt model) chạm trần là kết thúc bình thường: coi như xong, lặng lẽ (không run.failed, không "Bot gặp lỗi").
    // Việc nền (GĐ 4) chạm trần cũng là xong, nhưng vẫn đăng chữ đang giữ và giữ dấu trong run.error để bộ chạy ghi "chưa xong".
    let capped = false
    if (status === 'failed' && error?.includes(TURN_LIMIT_MARK)) {
      const [c] = await this.db.select({ max: schema.run.maxModelCalls, trigger: schema.run.trigger }).from(schema.run).where(eq(schema.run.id, runId))
      if (c?.max != null) {
        status = 'completed'
        if (c.trigger !== 'work') { error = undefined; capped = true }
      }
    }
    await this.flush(runId)
    // Lượt chạm trần mà không đỗ: thẻ để biết; chỉ ghi lý do khi lượt kết thúc vì tiền.
    if (this.budgetStops.delete(runId)) await this.budgetNotice(session, runId, status === 'failed').catch((e) => console.error('[budget] thẻ chạm trần:', (e as Error).message))
    await this.closeBudgetCards(runId, status === 'completed' ? 'resumed' : 'cancelled').catch((e) => console.error('[budget] đóng thẻ chờ:', (e as Error).message))
    await this.closeOutageCard(runId, status === 'cancelled' ? 'cancelled' : status === 'completed' ? 'resumed' : 'failed', { forget: true }).catch((e) => console.error('[outage] đóng dòng trạng thái:', (e as Error).message))
    const real = status === 'completed' && this.answered.has(runId)
    // Lượt hỏng hẳn mà không đỗ được: giờ mới đăng thẻ "mọi model đều lỗi" đã hoãn.
    const failedCard = this.failedCards.get(runId)
    this.forgetTurn(runId)
    this.childEndedAt.delete(runId)
    if (failedCard && status === 'failed') await this.postSystem(session, runId, [{ type: 'card', card: failedCard }])
    this.runRedactors.delete(runId)
    this.streamTail.delete(runId)
    const h = this.held.get(runId)
    this.held.delete(runId)
    this.unskips.delete(runId)
    if (h && !h.skipped && !capped) for (const text of h.texts) await this.botText(session, runId, text)
    const skipped = status === 'completed' && (!!h?.skipped || capped)
    await this.holdDoneNotice(runId, session, status)
    const { threadId } = await this.botCtx(session, runId)
    // NC15b: chi phí của lượt, tính và phát trước khi ghi trạng thái kết thúc (relay kênh xong lượt là thôi đọc; ai thấy lượt
    // đã xong trong sổ là thấy luôn sự kiện kết thúc ngay sau, không bị phần chi phí chen giữa).
    // Phần chi phí lỗi (đọc sổ, ghi run.cost, phát sự kiện) chỉ ghi log: không được chặn sự kiện kết thúc lượt.
    try {
      const cost = await this.runCost(session, runId)
      if (cost) {
        await this.db.update(schema.run).set({ cost }).where(eq(schema.run.id, runId))
        await this.emit(threadId, { type: 'run.cost', runId, cost }, runId)
      }
    } catch (e) { console.error('[projector] chi phí lượt:', (e as Error).message) }
    const [done] = await this.db.update(schema.run).set({ status, skipped, endedAt: new Date(), error: error ? { message: error } : null, ...NO_OUTAGE }).where(eq(schema.run.id, runId)).returning({ botId: schema.run.botId })
    await dropRunPrompts(this.db, runId)
    // Bot này vừa gọi được model thật: lượt của nó đang chờ model thử lại ngay ở vòng quét tới.
    if (real && done) await this.db.update(schema.run).set({ outageRetryAt: new Date() }).where(and(eq(schema.run.botId, done.botId), eq(schema.run.status, 'parked'), eq(schema.run.parkReason, 'model_outage')))
    // NC17: mốc lượt cuối của phiên chat riêng, đúng cả khi lượt không gọi model. Lỗi ghi không chặn kết thúc lượt.
    try {
      const pc = await privateChatOf(this.db, session)
      if (pc) await this.db.transaction((tx) => noteTurn(tx, { threadId: pc.threadId, segment: pc.segment, now: new Date() }))
    } catch (e) { console.error('[projector] mốc lượt của phiên:', (e as Error).message) }
    // Lượt kết thúc mà chưa từng chạy (runner không lên, quá giờ).
    const [r] = await this.db.select({ title: schema.run.title, quiet: schema.run.quiet }).from(schema.run).where(eq(schema.run.id, runId))
    if (r && !r.title) await this.setTitle(runId, session)
    this.cancelRequested.delete(runId)
    this.repeat?.end(runId)
    this.ctxCache.delete(`run:${runId}`)
    const event: ProductEvent = status === 'failed' ? { type: 'run.failed', runId, error: error ?? 'lỗi không rõ' }
      : status === 'completed' ? { type: 'run.completed', runId, ...(skipped ? { skipped: true as const } : {}), ...(r?.quiet ? { quiet: true as const } : {}) } : { type: 'run.cancelled', runId }
    await this.emit(threadId, event, runId)
    // Lượt hỏng hoặc bị huỷ (quá giờ, Dừng): goal chạy trong lượt đó không còn ai chạy tiếp, thẻ không được quay mãi.
    if (status !== 'completed') await this.stopGoalsOfRun(runId)
    for (const fn of this.finishListeners) await fn(runId, status, error).catch((e) => console.error('[projector] sau lượt:', (e as Error).message))
  }

  /** Lượt vừa đỗ giữa chừng: chữ đang giữ ra chat, bỏ trạng thái trong bộ nhớ. */
  private async afterPark(session: SessionKey, runId: string) {
    const h = this.held.get(runId)
    this.held.delete(runId)
    if (h && !h.skipped) for (const text of h.texts) await this.botText(session, runId, text)
    this.runRedactors.delete(runId); this.streamTail.delete(runId); this.unskips.delete(runId)
    this.repeat?.end(runId); this.ctxCache.delete(`run:${runId}`)
  }

  /** NC15b: tiền và token của lượt từ sổ usage_record; show theo bot.cost_report, lượt khách không bao giờ hiện. Lượt chưa có dòng sổ nào: null. */
  private async runCost(session: SessionKey, runId: string) {
    const u = schema.usageRecord
    const [s] = await this.db.select({
      usd: sql<number>`coalesce(sum(${u.costUsd}), 0)`.mapWith(Number),
      tokens: sql<number>`coalesce(sum(${u.inputTokens} + ${u.outputTokens} + ${u.cacheReadTokens} + ${u.cacheWriteTokens}), 0)`.mapWith(Number),
      estimated: sql<boolean>`coalesce(bool_or(${u.estimated}), false)`,
      unpriced: sql<boolean>`coalesce(bool_or(not ${u.priced}), false)`,
      n: sql<number>`count(*)`.mapWith(Number),
    }).from(u).where(eq(u.runId, runId))
    if (!s || !s.n) return null
    const botId = realBot(session)
    const [b] = await this.db.select({ orgId: schema.bot.orgId, mode: schema.bot.costReport }).from(schema.bot).where(eq(schema.bot.id, botId))
    const userId = await usagePerson(this.db, { botId, runId })
    const limits = b && userId ? await limitsFor(this.db, { orgId: b.orgId, userId, botIds: [botId] }) : []
    const share = limits.length ? Math.max(...limits.map((l) => l.share)) : null
    const show = !isGuestSession(session) && (b?.mode === 'always' || (b?.mode === 'near_limit' && share != null && share >= 0.8))
    return { usd: Math.round(s.usd * 1e6) / 1e6, tokens: s.tokens, estimated: !!s.estimated, unpriced: !!s.unpriced, share, show }
  }

  /** Bot gửi tệp vào chat (tool attach_file): một tin bot chỉ có khối file. */
  async attachFile(botId: string, runId: string | undefined, f: { fileId: string; name: string; mime: string; size: number }) {
    const c = await this.botCtx(botId, runId)
    const m = await this.db.transaction((tx) => appendMessage(tx, this.master, { threadId: c.threadId, role: 'bot', blocks: [{ type: 'file', ...f }], runId }))
    await this.emit(c.threadId, { type: 'thread.message.created', message: m }, runId)
  }

  /** Bot nhắn giữa lượt (message_user): đi qua hàng đợi của bot để đúng thứ tự với câu trả lời đang ghi. */
  postText(botId: string, runId: string | undefined, text: string): Promise<void> {
    return this.handle({ type: 'bot.text', botId, runId, text })
  }

  /** Bot gửi thẻ (ví dụ "Cần bạn"); trả id tin để cập nhật trạng thái thẻ về sau. */
  /** `threadId`: đăng vào thread khác thread của lượt (thẻ Nối vào thread riêng của người của lượt nhóm); thẻ vẫn gắn với lượt. */
  /** `messageId`: id tin cho trước (thẻ memory_saved dùng id tin làm id thẻ). */
  async postCard(botId: string, runId: string | undefined, card: Record<string, unknown>, threadId?: string, messageId?: string): Promise<string> {
    const target = threadId ?? (await this.botCtx(botId, runId)).threadId
    const m = await this.db.transaction((tx) => appendMessage(tx, this.master, { threadId: target, role: 'bot', blocks: [{ type: 'card', card }], runId, ...(messageId ? { id: messageId } : {}) }))
    await this.emit(target, { type: 'thread.message.created', message: m }, runId)
    if (runId && card.state === 'waiting') for (const fn of this.cardListeners) fn(runId)
    return m.id
  }

  /** Memory đổi: báo web qua thread riêng của (bot, người) nếu đã có (scope bot) hoặc mọi thread trong space (shared). */
  async memoryRevised(e: { spaceId: string; scope: 'bot' | 'shared'; botId?: string; userId?: string; revision: number }) {
    const ids = e.scope === 'bot' && e.botId
      ? (e.userId ? [await this.db.transaction((tx) => botThreadOf(tx, { botId: e.botId!, userId: e.userId! }))].flatMap((t) => (t ? [t.id] : [])) : [])
      : (await this.db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.spaceId, e.spaceId))).map((t) => t.id)
    const event: ProductEvent = { type: 'memory.revised', spaceId: e.spaceId, scope: e.scope, ...(e.scope === 'bot' ? { botId: e.botId } : {}), revision: e.revision }
    for (const id of ids) await this.emit(id, event)
  }

  /** Việc đang làm là của bot (không tách theo người): báo mọi thread riêng của bot. */
  async openWorkChanged(botId: string) {
    const bot = realBot(asSession(botId))
    const rows = await this.db.select({ id: schema.thread.id }).from(schema.thread).where(and(eq(schema.thread.botId, bot), eq(schema.thread.kind, 'bot')))
    for (const th of rows) await this.emit(th.id, { type: 'open_work.changed', botId: bot })
  }

  /** NC23a: nối một block thẻ vào cuối blocks của tin (đọc, nối, ghi trong một giao dịch có khoá theo tin; tin đã có thẻ cùng `kind` thì bỏ qua), phát thread.message.updated. */
  /** Nối thẻ vào cuối blocks của tin. `uniqueKind`: bỏ qua nếu tin đã có thẻ cùng loại. Trả true nếu đã gắn. */
  async appendCard(messageId: string, card: Record<string, unknown>, opts: { uniqueKind?: boolean } = {}): Promise<boolean> {
    const m = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'card:' + messageId}))`)
      const cur = await readMessage(tx, this.master, messageId)
      if (!cur || (opts.uniqueKind && cur.blocks.some((b) => b.type === 'card' && b.card.kind === card.kind))) return undefined
      return updateMessageBlocks(tx, this.master, { messageId, blocks: [...cur.blocks, { type: 'card', card }] })
    })
    if (!m) return false
    const { threadId, ...message } = m
    await this.emit(threadId, { type: 'thread.message.updated', message }, m.runId ?? undefined)
    return true
  }

  async updateCard(messageId: string, card: Record<string, unknown>) {
    const m = await this.db.transaction((tx) => updateMessageBlocks(tx, this.master, { messageId, blocks: [{ type: 'card', card }] }))
    const { threadId, ...message } = m
    await this.emit(threadId, { type: 'thread.message.updated', message }, m.runId ?? undefined)
  }

  /**
   * Đổi thẻ nguyên tử và ngắn: khoá advisory theo tin + đọc thẻ + ghi trong MỘT giao dịch (một kết nối, không cần kết nối khác trong lúc giữ).
   * `next` nhận thẻ hiện tại, trả thẻ mới, hoặc undefined để bỏ qua (đã có người xử lý). Phát sự kiện sau khi commit. Trả true nếu lần này thắng.
   */
  async updateCardIf(messageId: string, next: (card: Record<string, unknown>) => Record<string, unknown> | undefined): Promise<boolean> {
    const m = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'card:' + messageId}))`)
      const cur = await readMessage(tx, this.master, messageId)
      const block = cur?.blocks.find((x) => x.type === 'card')
      const card = block?.type === 'card' ? block.card as unknown as Record<string, unknown> : undefined
      const to = card && next(card)
      return to ? updateMessageBlocks(tx, this.master, { messageId, blocks: [{ type: 'card', card: to }] }) : undefined
    })
    if (!m) return false
    const { threadId, ...message } = m
    await this.emit(threadId, { type: 'thread.message.updated', message }, m.runId ?? undefined)
    return true
  }

  /** Lượt đọc từ DB, kèm thread và chủ bot để dựng đúng khoá phiên (lượt nhóm, lượt ở thread riêng của người khác chủ bot). */
  private runRows() {
    return this.db.select({ id: schema.run.id, status: schema.run.status, endReason: schema.run.endReason, spaceId: schema.run.spaceId, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId))
  }

  async failRun(runId: string, error: string) {
    const [r] = await this.runRows().where(eq(schema.run.id, runId))
    if (r && !ENDED.includes(r.status)) await this.finish(runId, sessionOfThread(r), 'failed', error)
  }

  /** Lượt đỗ mà mọi thẻ đều không được duyệt (DB đã đặt `cancelled`): kết thúc cho đủ sự kiện, kết quả việc giao và dọn goal. Chỉ người thắng `advanceParkedRun` gọi. */
  async endParked(runId: string, note?: string) {
    const [r] = await this.runRows().where(eq(schema.run.id, runId))
    if (r) await this.finish(runId, sessionOfThread(r), 'cancelled', note)
  }

  /** Lượt chưa kết thúc và chưa chạy (còn trong hàng) bị huỷ từ ngoài (workflow): kết thúc 'cancelled' kèm lý do. */
  async cancelRun(runId: string, note?: string) {
    const [r] = await this.runRows().where(eq(schema.run.id, runId))
    if (r && !ENDED.includes(r.status)) await this.finish(runId, sessionOfThread(r), 'cancelled', note)
  }

  /** Runner của space không còn (dừng bất thường, bị retire, tắt runtime): lượt đang chạy thành lỗi. */
  /** `awaiting`: lượt queued chưa gửi cho runner vừa chết, để nguyên cho runner mới. */
  async failRunningOfSpace(spaceId: string, error: string, awaiting: ReadonlySet<string> = new Set(), only?: ReadonlySet<string>) {
    await this.failSubagentsOfSpace(spaceId)
    const rows = await this.runRows().where(and(eq(schema.run.spaceId, spaceId), inArray(schema.run.status, ['queued', 'running'])))
    for (const r of rows) {
      if ((r.status === 'queued' && awaiting.has(r.id)) || (only && !only.has(r.id))) continue
      if (await this.tryPark(r.id, spaceId)) continue
      await this.finishCut(r, error)
    }
  }

  /** Lượt bị cắt mà không đỗ: người đã bấm Dừng thì là đã huỷ, còn lại là lỗi. Dấu ở DB còn cả khi runtime chết trước lúc dừng xong. */
  private async finishCut(r: { id: string; endReason: string | null } & Parameters<typeof sessionOfThread>[0], error: string) {
    if (this.cancelRequested.has(r.id) || r.endReason === STOPPED) await this.finish(r.id, sessionOfThread(r), 'cancelled')
    else await this.finish(r.id, sessionOfThread(r), 'failed', await this.lostError(r.id, error))
  }

  /** Chờ các lần ghi `running` bắt đầu trước lúc này. Chỉ chờ DB, không chờ cả hàng của phiên: hàng có thể đang chờ chính runner tắt xong. */
  async marked(): Promise<void> { await Promise.allSettled([...this.marking]) }

  /** Lượt đang chạy của space (trừ lượt xếp hàng chờ runner mới): chụp lúc runner chết để chỉ xử lý lượt của runner đó, không đụng lượt mở sau trên runner mới. */
  async activeRunIds(spaceId: string, awaiting: ReadonlySet<string> = new Set()): Promise<Set<string>> {
    await this.marked()
    const rows = await this.runRows().where(and(eq(schema.run.spaceId, spaceId), inArray(schema.run.status, ['queued', 'running'])))
    return new Set(rows.filter((r) => r.status !== 'queued' || !awaiting.has(r.id)).map((r) => r.id))
  }

  /** Lượt có thao tác duyệt nóng chưa rõ đã chạy xong chưa: lỗi nói rõ điều đó thay vì câu chung. */
  private async lostError(runId: string, error: string): Promise<string> {
    return (await this.db.transaction((tx) => hasHotApproval(tx, runId)).catch(() => false)) ? UNKNOWN_AFTER_APPROVAL : error
  }

  /**
   * Lượt đang chờ duyệt mà runner hay runtime mất: đỗ lượt (DB đặt `parked`), thẻ vẫn chờ người và được đánh dấu `parked`. True nếu đã đỗ.
   * Không có thẻ nối lại được thì không đụng gì: nơi gọi đánh lỗi như cũ. Lượt đã bấm Dừng cũng không đỗ, kẻo quyền đã duyệt làm nó tự chạy lại.
   */
  async tryPark(runId: string, spaceId: string): Promise<boolean> {
    if (this.cancelRequested.has(runId)) return false
    const ok = await this.db.transaction((tx) => parkRun(tx, { runId }))
    if (!ok) return false
    await this.flush(runId)
    await this.closeOutageCard(runId, 'moved', { forget: true })
    this.runRedactors.delete(runId)
    this.streamTail.delete(runId)
    this.cancelRequested.delete(runId)
    for (const c of await this.db.transaction((tx) => waitingCardsOfRuns(tx, this.master, spaceId, [runId]))) {
      if (c.kind !== 'tool-approval') continue
      // Có điều kiện: người có thể bấm ngay khi lượt vừa đỗ, kết quả đó không được bị ghi đè.
      await this.updateCardIf(c.messageId, (card) => (card.state === 'waiting' ? { ...card, parked: true } : undefined))
    }
    for (const fn of this.parkListeners) fn(runId)
    return true
  }

  /**
   * Runtime vừa khởi động: runner của runtime cũ không còn nên lượt `running` không bao giờ báo xong, và thẻ của chúng không ai trả lời được.
   * Không đụng `queued`: lượt do bot giao và routine có đường nối lại riêng. Trả các phiên vừa rảnh (khoá phiên, để hàng lượt đúng phiên được xả).
   */
  async failRunningAfterRestart(error: string): Promise<SessionKey[]> {
    const rows = await this.runRows().where(eq(schema.run.status, 'running'))
    const freed = new Set<SessionKey>()
    for (const r of rows) {
      try {
        const session = sessionOfThread(r)
        freed.add(session)
        if (await this.tryPark(r.id, r.spaceId)) continue
        await this.finishCut(r, error)
      } catch (e) { console.error(`[projector] đánh lỗi lượt ${r.id}:`, (e as Error).message) }
    }
    return [...freed]
  }

  /**
   * Runtime vừa khởi động: lượt của người chưa bắt đầu (`waiting`, `queued`) chỉ nằm trong hàng bộ nhớ đã mất. Trả lại lời nhắn đã lưu (run_prompt) để
   * supervisor gửi lại đúng thứ tự. Không còn lời nhắn, hoặc bot chạy CLI (tiến trình trên máy có thể đã nhận lượt): đánh lỗi kèm `run.failed` để web hiện lỗi
   * và relay kênh đóng dòng channel_member_run.
   */
  async takeUserRunsAfterRestart(error: string, bootAt: Date): Promise<PromptInput[]> {
    await pruneRunPrompts(this.db)
    const out: PromptInput[] = []
    for (const r of await this.db.transaction((tx) => pendingRunPrompts(tx, this.master, bootAt))) {
      try {
        const [x] = await this.runRows().where(eq(schema.run.id, r.runId))
        if (!x) continue
        const [b] = await this.db.select({ engine: schema.bot.engine }).from(schema.bot).where(eq(schema.bot.id, r.botId))
        if (!r.prompts.length || b?.engine === 'agent') { await this.finish(r.runId, sessionOfThread(x), 'failed', error); continue }
        out.push({ botId: sessionOfThread(x), runId: r.runId, mode: 'queue', text: r.prompts.map((p) => p.text).join('\n\n'), files: r.prompts.flatMap((p) => p.files ?? []) })
      } catch (e) { console.error(`[projector] lượt chờ ${r.runId}:`, (e as Error).message) }
    }
    return out
  }

  /** Runner chết thì subagent đang chạy không bao giờ báo xong: đánh dấu thẻ của chúng là lỗi. */
  async failSubagentsOfSpace(spaceId: string) {
    for (const [childId, s] of [...this.subagents]) if (s.spaceId === spaceId) await this.failSubagent(childId)
    // Runner chết thì goal của nó cũng không chạy nữa.
    for (const [goalId, g] of [...this.goals]) if (g.spaceId === spaceId && g.state === 'running') await this.settleGoal(goalId, 'stopped')
  }

  /** Đổi thẻ của con thành lỗi và thôi theo dõi; tin end đến sau bị bỏ qua. */
  async failSubagent(childId: string) {
    const s = this.subagents.get(childId)
    if (!s) return
    this.subagents.delete(childId)
    await this.updateCard(s.messageId, { kind: 'subagent', childId, task: s.task, state: 'failed', ...this.workflowOf(s) }).catch((e) => console.error('[projector] thẻ subagent:', (e as Error).message))
  }

  hasLiveSubagentsInSpace(spaceId: string) {
    for (const s of this.subagents.values()) if (s.spaceId === spaceId) return true
    return false
  }

  /** Goal đang chạy: giữa hai vòng không có lượt nào `running` nhưng runner vẫn còn việc. */
  hasRunningGoalInSpace(spaceId: string) { return [...this.goals.values()].some((g) => g.spaceId === spaceId && g.state === 'running') }

  /** Lượt còn goal đang chạy: bot sẽ tự làm tiếp. */
  hasRunningGoal(runId: string) { return [...this.goals.values()].some((g) => g.runId === runId && g.state === 'running') }

  /** Thẻ con của workflow mang thêm id và tên workflow để web gộp lại. */
  private workflowOf = (s: { workflowId?: string; workflowName?: string }) => (s.workflowId ? { workflowId: s.workflowId, workflowName: s.workflowName } : {})

  /** Con đã chạy lâu hơn ms. `botId` là khoá phiên của cha (phiên nhóm hay riêng), không phải bot thật: nơi cần bot thật phải qua `realBot`. */
  overdueSubagents(ms: number, now = Date.now()) {
    return [...this.subagents].filter(([, s]) => now - s.startedAt >= ms).map(([childId, s]) => ({ childId, botId: s.botId, spaceId: s.spaceId, runId: s.runId }))
  }

  /** Lượt đang chạy quá ms. `botId` là bot thật, `session` là phiên của lượt (lượt nhóm không phải phiên riêng của bot). */
  async runningLongerThan(ms: number) {
    const rows = await this.db.select({ id: schema.run.id, spaceId: schema.run.spaceId, trigger: schema.run.trigger, startedAt: schema.run.startedAt, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId))
      .where(and(eq(schema.run.status, 'running'), lt(schema.run.startedAt, new Date(Date.now() - Math.min(ms, ISSUE_WORK_LIMITS.turnMs)))))
    const late: typeof rows = []
    for (const r of rows) {
      const age = Date.now() - r.startedAt!.getTime()
      // Việc nền có hạn riêng, không tính thời gian chờ người duyệt hay trả lời.
      if (r.trigger === 'work' ? age - await this.cardWaitMs(r.id, r.startedAt!) > ISSUE_WORK_LIMITS.turnMs : age > ms) late.push(r)
    }
    return late.map((r) => ({ id: r.id, botId: r.botId, session: sessionOfThread(r), spaceId: r.spaceId }))
  }

  /** Tổng thời gian thẻ của lượt mở từ `since`. Hai thẻ cùng lúc thì tính hai lần (lượt được chạy lâu hơn một chút). */
  private async cardWaitMs(runId: string, since: Date): Promise<number> {
    const c = schema.waitingCard
    const cards = await this.db.select({ from: c.createdAt, to: c.closedAt }).from(c).where(and(eq(c.runId, runId), gte(c.createdAt, since)))
    return cards.reduce((n, x) => n + (x.to?.getTime() ?? Date.now()) - x.from.getTime(), 0)
  }

  /** Thẻ subagent đang theo dõi: childId → tin chứa thẻ. Mất khi runtime khởi động lại (khi đó bỏ qua tin end). */
  private subagents = new Map<string, { botId: SessionKey; spaceId: string; runId: string | undefined; messageId: string; task: string; startedAt: number; workflowId?: string; workflowName?: string }>()

  /** Lượt vừa có con báo xong: cha sắp được đánh thức trong cùng run, chưa ai khác được chạy lại lượt đó. */
  private childEndedAt = new Map<string, number>()

  /** Con còn chạy, hay vừa xong mà lượt đánh thức của cha chưa tới. */
  childrenBusy(runId: string, now = Date.now()) {
    return this.hasLiveSubagents(runId) || now - (this.childEndedAt.get(runId) ?? 0) < CHILD_WAKE_MS
  }

  /** Lượt còn subagent đang chạy: lượt sẽ mở lại khi con xong, nên kết thúc lần này chưa phải câu trả lời cuối. */
  hasLiveSubagents(runId: string) {
    for (const s of this.subagents.values()) if (s.runId === runId) return true
    return false
  }

  /** Số con đang chạy của một phiên (con của phiên nhóm không tính vào phiên riêng của cùng bot). */
  liveSubagentsOfBot(session: SessionKey) {
    let n = 0
    for (const s of this.subagents.values()) if (s.botId === session) n++
    return n
  }

  /** Thẻ running trong DB mà không có con nào đang theo dõi (runtime đã khởi động lại): không bao giờ báo xong nữa nên đổi thành lỗi. Đi qua hàng của bot để không đụng thẻ vừa đăng. */
  failStaleSubagents(session: SessionKey): Promise<number> {
    return new Promise((resolve) => { void this.handle({ type: 'subagent.stale', botId: session, done: resolve }) })
  }

  /** Runtime vừa khởi động: bản đồ con đang rỗng nên tin end của runner cũ không còn được xử lý, thẻ running ở mọi luồng đều đã mồ côi. Quét cả thread riêng của bot lẫn thread nhóm. */
  async failStaleSubagentsOfAllBots(): Promise<number> {
    const threads = await this.db.select({ botId: schema.thread.botId, threadId: schema.thread.id, threadUserId: schema.thread.userId, threadKind: schema.thread.kind, ownerId: schema.bot.ownerId }).from(schema.thread)
      .innerJoin(schema.bot, eq(schema.bot.id, schema.thread.botId)).where(inArray(schema.thread.kind, ['bot', 'room', 'work']))
    const members = await this.db.select({ botId: schema.groupMember.botId, threadId: schema.botGroup.threadId }).from(schema.groupMember)
      .innerJoin(schema.botGroup, eq(schema.botGroup.id, schema.groupMember.groupId))
    let n = 0
    for (const t of threads) if (t.botId) n += await this.failStaleSubagents(sessionOfThread({ ...t, botId: t.botId }))
    for (const m of members) n += await this.failStaleSubagents(groupSession(m.botId, m.threadId))
    return n
  }

  /**
   * Runtime vừa khởi động: mọi lời chờ thẻ nằm trong bộ nhớ đã mất, thẻ còn waiting của lượt đã kết thúc không ai trả lời được nữa.
   * Không đóng thì sidebar báo bot đang chờ mãi. Gọi sau failRunningAfterRestart để phủ cả lượt vừa bị đánh lỗi.
   */
  async closeOrphanCards(): Promise<number> {
    const threads = await this.db.select({ id: schema.thread.id, spaceId: schema.thread.spaceId }).from(schema.thread)
    let n = 0
    for (const t of threads) {
      for (const r of await this.db.transaction((tx) => waitingCardsOfEndedRuns(tx, this.master, t.spaceId, t.id))) {
        // Người đã quyết định trên thẻ đỗ mà thẻ chưa kịp đổi (hay đang đổi): thẻ theo quyết định đó, không thành "đã huỷ".
        const d = schema.approvalDecision
        const [got] = await this.db.select({ verdict: d.verdict, source: d.source, decidedBy: d.decidedBy }).from(d).where(and(eq(d.cardMessageId, r.messageId), isNotNull(d.parkedAt), inArray(d.source, ['user', 'timeout']), ne(d.verdict, 'ask')))
        const to = got ? { state: got.source === 'timeout' ? 'timeout' : got.verdict === 'allow' ? 'allowed' : 'denied', parked: false, ...(got.decidedBy ? { decidedBy: got.decidedBy } : {}) }
          : { state: ORPHAN_STATE[String(r.card.kind)] ?? 'cancelled', cancelReason: 'restart' }
        if (await this.updateCardIf(r.messageId, (c) => (c.state === 'waiting' ? { ...c, ...to, doneAt: new Date().toISOString() } : undefined))) n++
      }
    }
    return n
  }

  /** Đóng thẻ còn waiting của một lượt mà không còn ai chờ được (sweep thấy lượt quá giờ có thẻ mồ côi). */
  async closeRunCards(spaceId: string, runId: string): Promise<void> {
    const cards = await this.db.transaction((tx) => waitingCardsOfRuns(tx, this.master, spaceId, [runId]))
    for (const c of cards) await this.closeCard(c.messageId)
  }

  /** Đóng thẻ còn chờ của một tin (như thẻ mồ côi). Thẻ đã có kết quả thì không đụng. */
  async closeCard(messageId: string): Promise<void> {
    const m = await this.db.transaction((tx) => readMessage(tx, this.master, messageId))
    const block = m?.blocks.find((b) => b.type === 'card' && b.card.state === 'waiting')
    if (block?.type === 'card') await this.updateCard(messageId, { ...block.card, state: ORPHAN_STATE[String(block.card.kind)] ?? 'cancelled', cancelReason: 'restart', doneAt: new Date().toISOString() })
  }

  private async failStale(session: SessionKey) {
    const c = await this.botCtx(session)
    const running = await this.db.transaction((tx) => runningSubagentCards(tx, this.master, c.spaceId, c.threadId))
    let n = 0
    for (const r of running) {
      if (this.subagents.has(String(r.card.childId))) continue
      await this.updateCard(r.messageId, { ...r.card, state: 'failed' })
      n++
    }
    // Goal sau khi runtime khởi động lại: dsh tắt quyền chạy vòng nên không vòng nào đến nữa, thẻ thành "đã dừng".
    for (const r of await this.db.transaction((tx) => runningGoalCards(tx, this.master, c.spaceId, c.threadId))) {
      if (this.goals.get(String(r.card.goalId))?.state === 'running') continue
      await this.updateCard(r.messageId, { ...r.card, state: 'stopped' })
      n++
    }
    return n
  }

  /** Thẻ mục tiêu đang theo dõi: goalId → tin chứa thẻ. Giữ cả goal đã dừng hay bị chặn (có thể được nối lại); goal xong thì bỏ. Mất khi runtime khởi động lại. */
  private goals = new Map<string, { botId: SessionKey; spaceId: string; runId: string | undefined; messageId: string; objective: string; round: number; maxRounds: number; state: string; blockedReason?: string }>()

  private goalCardOf(goalId: string, g: { objective: string; round: number; maxRounds: number; state: string; blockedReason?: string }) {
    return { kind: 'goal', goalId, objective: g.objective, round: g.round, maxRounds: g.maxRounds, state: g.state, ...(g.state === 'blocked' && g.blockedReason ? { blockedReason: g.blockedReason } : {}) }
  }

  /** Lượt xong trong lúc goal của phiên còn chạy, chưa báo "đã xong": runId → khoá phiên. */
  private goalQuiet = new Map<string, SessionKey>()

  /** Mỗi vòng goal kết thúc một lượt dsh, lượt đó xong chưa phải việc đã xong: giữ im (quiet) tới khi goal kết thúc. Lượt vốn đã im thì không đụng. */
  private async holdDoneNotice(runId: string, session: SessionKey, status: RunEnd) {
    const r = schema.run
    if (status === 'completed' && [...this.goals.values()].some((g) => g.botId === session && g.state === 'running')) {
      const held = await this.db.update(r).set({ quiet: true }).where(and(eq(r.id, runId), eq(r.quiet, false))).returning({ id: r.id })
      if (held.length) this.goalQuiet.set(runId, session)
    } else if (this.goalQuiet.delete(runId)) await this.db.update(r).set({ quiet: false }).where(eq(r.id, runId))
  }

  /** Goal vừa tới trạng thái cuối: các lượt đang giữ im hết lý do. Lượt đã xong thì báo lúc này, trừ khi người dùng tự bấm Dừng hay goal không còn ai chạy. */
  private async releaseDoneNotice(session: SessionKey, state: string) {
    if ([...this.goals.values()].some((g) => g.botId === session && g.state === 'running')) return
    const r = schema.run
    for (const [runId, owner] of [...this.goalQuiet]) {
      if (owner !== session) continue
      this.goalQuiet.delete(runId)
      const [row] = await this.db.update(r).set({ quiet: false }).where(eq(r.id, runId)).returning({ status: r.status })
      if (row?.status === 'completed' && state !== 'stopped') await this.emit((await this.botCtx(session, runId)).threadId, { type: 'run.completed', runId }, runId)
    }
  }

  /** Đổi trạng thái thẻ mục tiêu đang theo dõi tại chỗ. Thẻ ở trạng thái cuối (mọi trạng thái khác running) không đổi nữa. Goal xong thì thôi theo dõi. */
  private async settleGoal(goalId: string, state: string, patch: { round?: number; maxRounds?: number; objective?: string; blockedReason?: string; runId?: string } = {}) {
    const g = this.goals.get(goalId)
    if (g?.state !== 'running') return
    const next = { ...g, state, ...(patch.round !== undefined ? { round: patch.round } : {}), ...(patch.maxRounds !== undefined ? { maxRounds: patch.maxRounds } : {}), ...(patch.objective ? { objective: patch.objective } : {}), ...(patch.blockedReason !== undefined ? { blockedReason: patch.blockedReason } : {}), runId: patch.runId ?? g.runId }
    const same = next.state === g.state && next.round === g.round && next.maxRounds === g.maxRounds && next.objective === g.objective && next.blockedReason === g.blockedReason
    if (state === 'done') this.goals.delete(goalId); else this.goals.set(goalId, next)
    if (!same) await this.updateCard(g.messageId, this.goalCardOf(goalId, next)).catch((e) => console.error('[projector] thẻ mục tiêu:', (e as Error).message))
    if (state !== 'running') await this.releaseDoneNotice(g.botId, state).catch((e) => console.error('[projector] báo xong sau goal:', (e as Error).message))
  }

  /** Người dùng bấm Dừng: mọi goal đang chạy của phiên thành "đã dừng". Đi qua hàng của phiên để không lẫn với tin goal đang tới. */
  stopGoals(session: SessionKey): Promise<void> {
    return this.handle({ type: 'goal.stop', botId: session })
  }

  /** Lượt hỏng hoặc bị huỷ: goal đang chạy trong lượt đó thành "đã dừng". */
  private async stopGoalsOfRun(runId: string) {
    for (const [goalId, g] of [...this.goals]) if (g.runId === runId && g.state === 'running') await this.settleGoal(goalId, 'stopped')
  }

  /** Thẻ mục tiêu: start đăng thẻ, update đổi tại chỗ theo goalId (không theo lượt) nên vẫn đúng khi lượt hiện tại đã đổi, hay session đã xoay. */
  private async goalCard(session: SessionKey, runId: string | undefined, msg: BridgeMessage, lost: () => boolean) {
    if (typeof msg.goalId !== 'string' || !msg.goalId) return
    const goalId = msg.goalId
    const objective = typeof msg.objective === 'string' ? msg.objective : ''
    const round = Math.max(0, Number(msg.round) || 0), maxRounds = Math.max(1, Number(msg.maxRounds) || 1)
    // Trạng thái lạ (bridge mới hơn runtime) coi như đang chạy: thẻ không bao giờ mang một trạng thái web không vẽ được.
    const state = typeof msg.state === 'string' && GOAL_STATES.has(msg.state) ? msg.state : 'running'
    const blockedReason = typeof msg.blockedReason === 'string' ? msg.blockedReason : undefined
    if (msg.phase === 'start' && !this.goals.has(goalId)) {
      const g = { botId: session, spaceId: (await this.botCtx(session, runId)).spaceId, runId, messageId: '', objective, round, maxRounds, state, ...(blockedReason ? { blockedReason } : {}) }
      g.messageId = await this.postCard(session, runId, this.goalCardOf(goalId, g))
      this.goals.set(goalId, g)
      if (state === 'done') this.goals.delete(goalId)
      // Runner đã mất: bước dọn goal của nó có thể đã qua trước tin này.
      else if (state === 'running' && lost()) await this.settleGoal(goalId, 'stopped')
      return
    }
    await this.settleGoal(goalId, state, { round, maxRounds, ...(objective ? { objective } : {}), ...(blockedReason !== undefined ? { blockedReason } : {}), ...(runId ? { runId } : {}) })
  }

  /** Thẻ theo dõi subagent: start đăng thẻ running, end đổi thành done/failed. Dùng messageId nên vẫn đúng khi lượt của cha đã xong. */
  private async subagentCard(session: SessionKey, runId: string | undefined, msg: BridgeMessage) {
    if (typeof msg.childId !== 'string' || !msg.childId) return
    const childId = msg.childId
    if (msg.phase === 'start') {
      const task = String(msg.task ?? '')
      const workflow = typeof msg.workflowId === 'string' ? { workflowId: msg.workflowId, workflowName: String(msg.workflowName ?? '') } : {}
      const messageId = await this.postCard(session, runId, { kind: 'subagent', childId, task, state: 'running', ...workflow })
      const { spaceId } = await this.botCtx(session, runId)
      this.subagents.set(childId, { botId: session, spaceId, runId, messageId, task, startedAt: Date.now(), ...workflow })
      return
    }
    const s = this.subagents.get(childId)
    if (!s) return
    // Con báo xong có khi tới sau khi lượt đánh thức của cha đã mở: lúc đó không còn gì phải chờ.
    if (s.runId) {
      const [r] = await this.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, s.runId))
      if (r && r.status !== 'running') this.childEndedAt.set(s.runId, Date.now())
    }
    this.subagents.delete(childId)
    const summary = typeof msg.summary === 'string' ? msg.summary.slice(0, 2000) : ''
    await this.updateCard(s.messageId, { kind: 'subagent', childId, task: s.task, state: msg.failed ? 'failed' : 'done', ...(summary ? { summary } : {}), ...this.workflowOf(s) })
  }

  private async process(msg: BridgeMessage, lost: () => boolean) {
    const { runId } = msg
    // Tin của runner mang đúng khoá phiên mà supervisor đã gửi xuống.
    const session = typeof msg.botId === 'string' ? asSession(msg.botId) : undefined
    if (msg.type === 'rotated' && session) {
      // Phiên nhóm xoay session ghi vào thành viên nhóm; phiên riêng của người khác chủ bot ghi vào thread của người đó; bot.segment là của phiên chủ bot.
      // Phiên riêng không xoá segment cũ (giữ như phiên của chủ bot).
      const thread = threadOfSession(session)
      // Phiên khách (GĐ 6D) cũng ghi segment vào thread hệ thống của nó, không được ghi đè bot.segment của chủ bot.
      const person = personThreadOf(session) ?? guestThreadOf(session)
      if (thread) {
        await this.db.transaction((tx) => setMemberSegment(tx, thread, realBot(session), Number(msg.segment)))
        // Giữ segment hiện tại và ngay trước (dsh có thể còn đọc lại); cũ hơn thì không ai mở nữa.
        if (this.dataDir) removeGroupSession(this.dataDir, realBot(session), thread, Number(msg.segment) - 1)
      } else if (person) await this.db.update(schema.thread).set({ segment: Number(msg.segment) }).where(eq(schema.thread.id, person))
      else await this.db.update(schema.bot).set({ segment: Number(msg.segment) }).where(eq(schema.bot.id, realBot(session)))
      // NC17: phiên chat riêng có dòng chat_session và vạch chia trong thread (đọc segment mới sau khi đã ghi ở trên).
      const pc = await privateChatOf(this.db, session)
      if (pc) {
        const reason = (['user', 'idle', 'full', 'fork'].includes(String(msg.reason)) ? msg.reason : 'route') as 'user' | 'idle' | 'full' | 'route' | 'fork'
        const forkMessageId = reason === 'fork' && typeof msg.forkMessageId === 'string' ? msg.forkMessageId : null
        const startedAt = typeof msg.startedAt === 'string' && !Number.isNaN(Date.parse(msg.startedAt)) ? new Date(msg.startedAt) : new Date()
        const handoffSource = msg.handoffSource === 'helper' || msg.handoffSource === 'fallback' ? msg.handoffSource : null
        await this.db.transaction((tx) => openChatSession(tx, { threadId: pc.threadId, segment: Number(msg.segment), reason, handoffSource, now: startedAt, forkMessageId }))
        const card: SessionDividerCard = { kind: 'session_divider', reason, segment: Number(msg.segment), startedAt: startedAt.toISOString(),
          ...(Array.isArray(msg.handoff) ? { handoff: (msg.handoff as unknown[]).map(String).slice(0, 8) } : {}), ...(handoffSource ? { handoffSource } : {}),
          ...(forkMessageId ? { forkFrom: { messageId: forkMessageId, at: typeof msg.forkAt === 'string' ? msg.forkAt : startedAt.toISOString() } } : {}) }
        await this.postSystem(session, undefined, [{ type: 'card', card: card as unknown as Record<string, unknown> }])
      }
      return
    }
    if (msg.type === 'renew.skipped') { console.info(`[renew] bỏ qua ${String(msg.botId)}: ${String(msg.reason)}`); return }
    if (msg.type === 'usage' && session) {
      const c = await this.botCtx(session, runId)
      const u = (msg.usage ?? {}) as Record<string, number | undefined>
      await recordUsage(this.db, {
        orgId: c.orgId, spaceId: c.spaceId, botId: realBot(session), runId, kind: msg.kind as UsageKind, model: String(msg.model ?? 'unknown'),
        // Hỏi ngang: người hỏi do bridge mang theo, không lần theo run.
        ...(msg.kind === 'side' && typeof msg.userId === 'string' && msg.userId ? { userId: msg.userId } : {}),
        inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, cacheReadTokens: u.cacheReadTokens ?? 0, cacheWriteTokens: u.cacheWriteTokens ?? 0,
        ...(msg.billing === 'plan' ? { billing: 'plan' as const } : {}),
        ...(msg.estimated === true ? { estimated: true } : {}),
        ...(typeof msg.callId === 'string' ? { callId: msg.callId } : {}),
      })
      // NC17: số đo ngữ cảnh của lượt chính, để quyết định đổi phiên ở tin sau.
      if (msg.kind === 'turn' && typeof msg.contextTokens === 'number') {
        const pc = await privateChatOf(this.db, session)
        if (pc) await this.db.transaction((tx) => noteTurn(tx, { threadId: pc.threadId, segment: pc.segment, now: new Date(), inputTokens: msg.contextTokens as number, contextWindow: Number(msg.contextWindow) || DEFAULT_CONTEXT_WINDOW }))
      }
      return
    }
    // Lời gọi model kết thúc mà không có usage: trả chỗ gateway đang giữ. Phải khớp công ty và lượt.
    if (msg.type === 'budget.release' && session && typeof msg.callId === 'string') {
      const c = await this.botCtx(session, runId)
      await releaseHold(this.db, { callId: msg.callId, orgId: c.orgId, runId: runId ?? null })
      return
    }
    // Lời giữa lượt và việc đã làm của bot chạy bằng Codex: một dòng hoạt động, không vào câu trả lời.
    if (msg.type === 'agent.step' && session) {
      if (runId) await this.flush(runId)
      const text = String(msg.text ?? '')
      await this.postCard(session, runId, { kind: 'agent_step', label: await this.redactBot(realBot(session), text) })
      return
    }
    // NC5: kết quả tool của subagent (không lên chat): chỉ để RepeatGuard đếm lỗi liên tiếp. Không đụng hadToolError của lượt chính.
    if (msg.type === 'tool.outcome' && runId) {
      if (typeof msg.toolCallId === 'string') this.repeat?.result(runId, msg.toolCallId, msg.isError === true ? 'error' : 'ok', msg.content)
      return
    }
    // NC5: model chưa ra token sau stuckMs: một sự kiện bền để web hiện dòng "AI chưa phản hồi" và nút Đổi AI.
    if (msg.type === 'model.stuck' && session && runId) {
      const { threadId } = await this.botCtx(session, runId)
      await this.emit(threadId, { type: 'run.model_stuck', runId, model: String(msg.model ?? ''), canSwitch: msg.canSwitch === true }, runId)
      return
    }
    // Runner chuyển model hoặc hết chuỗi: ghi tin hệ thống trong thread. Chữ đang chờ ghi ra trước để thẻ nằm đúng chỗ.
    // model.return: lượt chính chạy lại bằng model đầu sau khi lượt trước phải dùng dự phòng vì hết lượt hay khoá hỏng.
    if ((msg.type === 'model.switch' || msg.type === 'model.failed' || msg.type === 'model.return') && session) {
      if (runId) await this.flush(runId)
      const card = msg.type === 'model.switch' ? { kind: 'model_switch', to: msg.to, causes: msg.causes, noImage: !!msg.noImage }
        : msg.type === 'model.return' ? { kind: 'model_return', to: msg.to }
        : { kind: 'model_failed', failures: msg.failures }
      // Lỗi tạm thời thì lượt sẽ đỗ và dòng trạng thái nói thay: giữ thẻ lại, chỉ đăng khi lượt hỏng hẳn.
      if (msg.type === 'model.failed' && msg.transient === true && runId) { this.failedCards.set(runId, card); return }
      await this.postSystem(session, runId, [{ type: 'card', card }])
      return
    }
    // NC15b: gateway trả 402 ngân sách: ghi lý do dừng và đăng thẻ. Lượt kết thúc bằng lỗi dsh như thường (failRun).
    if (msg.type === 'budget.stop' && session && runId) {
      await this.flush(runId)
      await this.budgetStop(session, runId, msg.resume as ResumePoint | undefined)
      return
    }
    if (msg.type === 'error') {
      if (runId) await this.failRun(runId, String(msg.message))
      return
    }
    if (msg.type === 'bot.text' && session) {
      if (runId) await this.flush(runId)
      await this.botText(session, runId, String(msg.text))
      return
    }
    if (msg.type === 'subagent' && session) return this.subagentCard(session, runId, msg)
    if (msg.type === 'goal' && session) return this.goalCard(session, runId, msg, lost)
    if (msg.type === 'goal.stop' && session) {
      for (const [goalId, g] of [...this.goals]) if (g.botId === session && g.state === 'running') await this.settleGoal(goalId, 'stopped')
      return
    }
    if (msg.type === 'subagent.stale' && session) {
      const done = msg.done as (n: number) => void
      try { done(await this.failStale(session)) } catch (e) { console.error('[projector] thẻ subagent mồ côi:', (e as Error).message); done(0) }
      return
    }
    if (!session || !runId) return

    if (msg.type === 'stream.chunk') {
      await this.markRunning(runId, session, true, false, lost)
      const p: Pending = this.pending.get(runId) ?? { session, text: '' }
      p.timer ??= setTimeout(() => { void this.handle({ type: '__flush', botId: session, runId }) }, this.flushMs)
      p.text += String(msg.text ?? '')
      const h = this.held.get(runId)
      if (h?.skipped) h.trailing = true
      this.pending.set(runId, p)
      return
    }
    if (msg.type === 'steer.interrupted') {
      this.steered.add(runId)
      await this.flush(runId)
      const partial = String(msg.partial ?? '').trim()
      if (this.endStep(runId) || !partial || await this.canStillPass(session, runId)) return
      const c = await this.botCtx(session, runId)
      const safe = await this.redactBot(realBot(session), partial)
      const m = await this.db.transaction((tx) => appendMessage(tx, this.master, { threadId: c.threadId, role: 'bot', blocks: this.botBlocks(runId, safe), runId }))
      await this.emit(c.threadId, { type: 'thread.message.created', message: m }, runId)
      return
    }
    if (msg.type === 'prompt.read') return dropReadPrompts(this.db, runId, (msg.savedIds as string[]) ?? [])
    if (msg.type === '__flush') return this.flush(runId, false)
    if (msg.type !== 'event.durable') return

    const data = (msg.data ?? {}) as Record<string, any>
    switch (msg.eventType) {
      case 'turn/start':
        await this.markRunning(runId, session, false, true, lost)
        return
      case 'assistant/message': {
        const unskips = this.unskipCount(runId)
        await this.flush(runId)
        const content = (data.message?.content ?? []) as any[]
        const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('')
        if (!data.interrupted && (text || content.some((b) => b.type === 'tool-call'))) await this.modelAnswered(runId)
        if (this.endStep(runId) || !text) return
        // Viết "[im lặng]" thay cho pass: chữ đó không bao giờ ra nhóm, còn lượt chỉ tính là im lặng khi pass được.
        // `unseenSteer`: có tin vừa tới mà bước này chưa thấy, bước sau trả lời tin đó.
        if (isGroupSession(session) && isGuestSilent(text)) {
          // Còn gọi tool thì bot chưa xong việc: kết quả sau tool vẫn đăng được.
          if (data.interrupted || data.unseenSteer || content.some((b) => b.type === 'tool-call')) return
          if (await silenceBlock(this.db, runId)) return
          if (await this.canStillPass(session, runId)) this.passRun(runId, unskips)
          // Gọi đích danh mà không có câu trả lời nào: người hỏi phải biết, không để lượt xong trong im lặng.
          else await this.postSystem(session, runId, [{ type: 'text', text: 'Bot chưa có câu trả lời. Bạn nhắn lại rõ hơn nhé.' }])
          return
        }
        if (await this.canStillPass(session, runId)) {
          // Bước bị cắt giữa chừng (Dừng, quá giờ): chưa biết bot có pass không nên bỏ chữ dở, sự kiện kết thúc lượt vẫn báo.
          // Runtime nhận lời gọi pass sau tin này: bỏ chữ đi kèm, quyền pass giữ nguyên cho lời gọi đó.
          if (data.interrupted || content.some((b) => b.type === 'tool-call' && b.name === 'pass')) return
          await this.db.update(schema.run).set({ mayPass: false }).where(eq(schema.run.id, runId))
        }
        await this.botText(session, runId, text)
        return
      }
      case 'tool/call':
        await this.db.update(schema.run).set({ toolCount: sql`${schema.run.toolCount} + 1` }).where(eq(schema.run.id, runId))
        return
      case 'tool/result': {
        // Chỉ tính tool cuối: bot gặp lỗi rồi tự sửa được thì lượt không có lỗi.
        const denied = await this.deniedCall(runId, data.message)
        const isError = data.message?.isError === true
        await this.db.update(schema.run).set({ hadToolError: isError && !denied }).where(eq(schema.run.id, runId))
        // NC5: báo kết quả cho RepeatGuard để đếm lỗi liên tiếp của cùng một lời gọi.
        // Shell thoát mã khác 0 vẫn trả isError=false: RepeatGuard tự xét dòng "exit N" của nội dung, chỉ với tool shell; hadToolError giữ nguyên nghĩa cũ.
        if (typeof data.message?.toolCallId === 'string') this.repeat?.result(runId, data.message.toolCallId, denied ? 'denied' : isError ? 'error' : 'ok', data.message?.content)
        return
      }
      case 'turn/end': {
        const kind = data.reason?.kind
        // Đã dừng là dừng: lượt dsh kết thúc muộn hơn (con nhắn về đánh thức cha) không đổi được kết quả. Trừ phần bị lái cắt ngang: lượt nối tiếp mới là kết quả thật.
        const [cur] = await this.db.select({ status: schema.run.status, error: schema.run.error }).from(schema.run).where(eq(schema.run.id, runId))
        // Lượt đã đỗ chờ người duyệt: turn/end là lượt bị cắt vì mất runtime, không phải kết quả. Lượt tiếp nối nối lại cùng run.
        if (cur?.status === 'parked') { await this.flush(runId); this.runRedactors.delete(runId); this.streamTail.delete(runId); this.unskips.delete(runId); this.cancelRequested.delete(runId); return }
        // Tương tự lượt quá giờ đã đánh lỗi: turn/end do chính lần huỷ đó sinh ra không đổi lỗi thành huỷ.
        if (this.cancelRequested.has(runId)) this.steered.delete(runId)
        if ((cur?.status === 'cancelled' && !this.steered.has(runId)) || (cur?.status === 'failed' && (kind === 'aborted' || kind === 'cancelled'))) { await this.flush(runId); this.runRedactors.delete(runId); this.streamTail.delete(runId); this.unskips.delete(runId); this.cancelRequested.delete(runId); return }
        // Lượt đã đánh lỗi mà không có lượt mới mở lại: turn/end completed muộn không xoá lỗi hay phát run.completed sau run.failed.
        if (cur?.status === 'failed' && kind === 'completed') { await this.flush(runId); this.runRedactors.delete(runId); this.streamTail.delete(runId); this.unskips.delete(runId); this.cancelRequested.delete(runId); return }
        const cancelled = this.cancelRequested.has(runId) || kind === 'cancelled' || kind === 'aborted'
        if (!cancelled) this.steered.delete(runId)
        if (kind === 'completed' && !this.cancelRequested.has(runId)) {
          // Đang chạy mà còn lỗi: lượt đánh thức của run đã bị đánh lỗi, kết quả của run vẫn là lỗi đó (error chỉ được ghi lúc kết thúc nên không có nguồn nào khác).
          const prior = cur?.status === 'running' ? (cur.error as { message?: string } | null)?.message : undefined
          return prior ? this.finish(runId, session, 'failed', prior) : this.finish(runId, session, 'completed')
        }
        if (cancelled) return this.finish(runId, session, 'cancelled')
        // Cả hai dấu: gateway đã báo 402 (budget.stop) và lượt chính chết vì đúng lỗi đó.
        if (this.budgetStops.has(runId) && JSON.stringify(data.reason ?? {}).includes('BUDGET_EXCEEDED')) {
          const trigger = await budgetTrigger(this.db, runId)
          const resume = this.budgetStops.get(runId)
          if (await this.parkForBudget(session, runId, { text: BUDGET_RESUME_TEXT, ...(resume ? { resume } : {}), ...(trigger === 'workflow' ? { toolset: 'workflow' as const } : {}) })) return this.afterPark(session, runId)
        }
        // Bridge kết luận lượt chết vì model gián đoạn.
        if (msg.outage) {
          const parked = await this.parkForOutage(session, runId, msg.outage as { resume?: ResumePoint; notBefore?: number })
          if (parked === 'expired') return this.finish(runId, session, 'failed', OUTAGE_EXPIRED_NOTE)
          if (parked) return this.afterPark(session, runId)
        }
        return this.finish(runId, session, 'failed', runFailureText(data.reason))
      }
    }
  }
}
