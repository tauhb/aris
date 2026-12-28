import { reapOldRunner } from './runner-reap.ts'
import type { ChunkedFile } from './computers/file-transfer.ts'
import { HandError } from './computers/hub.ts'
import { randomBytes, createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { and, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm'
import type { ModuleKey } from '@aris/contracts/modules'
import { openFile, type ResumePoint, checkBudget, companyModelRefs, currentChatSession, credentialsForSpace, dropCredentialRests, dropRest, freshTools, groupPeersOf, isPlanCredential, memberSegment, markRunStopped, STOPPED, SWEPT_REASONS, memoryPolicyOf, messagesTextUpTo, PLAN_KINDS, putRest, readChain, readMessage, runsAwaitingResumableCard, sessionOfMessage, schema, usableChain, usagePerson, waitingCardsOfRuns, type ChainEntry, type Db } from '@aris/db'
import type { BotSpec } from '@aris/contracts'
import type { TestSession, TestSessions } from './bot-test/spec-source.ts'
import type { CancelReason } from './approvals/texts.ts'
import type { Activity } from './computers/activity.ts'
import type { RunnerHub } from './hub.ts'
import { fairTurns, RunnerSlots, STOPPING, type Priority } from './runner-slots.ts'
import { chatgptRoutes, isDeepseekBaseUrl, prepareRunnerHome, runnerProviders, type CompactionPolicy, type RouteOverrides, type RunnerModels } from './profile.ts'
import { TURN_TIMEOUT_ERROR, type Projector } from './projector.ts'
import { spawnRunner, type RunnerProcess } from './runner-process.ts'
import type { AgentSessions } from './agents/sessions.ts'
import { guestThreadOf, isGroupSession, isGuestSession, personThreadOf, privateSession, realBot, threadOfSession, tryAsSession, type SessionKey } from './session-key.ts'
import { writeHandoff } from './handoff.ts'
import { dropSearchIndex, hasSearchIndex, SAFE_ID } from './session-dirs.ts'
import { privateChatOf } from './private-chat.ts'
import { decideRenew } from './session-renew.ts'
import { isRoomSession, personOfSession, sessionOfRunId, threadOfKey, isSealedSession } from './session-thread.ts'
import { SEALED_ALLOW_USE_TOOL } from './sealed/policy.ts'

export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')

export type PromptMode = 'followup' | 'steer' | 'queue'
export interface PromptInput {
  /** Khoá phiên: id bot cho phiên của chủ bot, `botId+threadId` cho phiên riêng của người khác, `botId~threadId` cho phiên nhóm (xem session-key.ts). */
  botId: SessionKey; runId: string; text: string; mode: PromptMode; files?: Array<{ id: string; name: string }>
  /** NC21b: 'watch' = lượt Theo dõi, bridge chỉ để bot thấy find_tool, use_tool, watch_report, routine_skip. NC19: 'workflow' = lượt do bước Giao việc cho bot giao, bộ tool đủ cộng workflow_result. Theo từng lượt: lượt sau không đặt thì bộ tool bình thường. */
  toolset?: 'watch' | 'workflow'
  /** GĐ 3: nối lại lượt đỗ giữa chừng; phiên không còn đúng điểm này thì lượt lỗi. */
  resume?: ResumePoint
  /** Tin nhắn chen còn giữ trong run_prompt: bridge báo đã đọc thì bỏ. `via`: chỉ gửi vào đúng runner này. */
  saved?: { ids: string[]; via?: Live }
  /** Lượt `queue`: gọi một lần, ngay trước khi gửi cho bot (bot đã rảnh). Trả chuỗi thì chuỗi đó thay `text`, để tin được đọc đúng lúc chạy. */
  // biome-ignore lint/suspicious/noConfusingVoidType: lượt cũ trả Promise<void>, chỉ chuỗi mới thay text
  onStart?(): Promise<string | void>
}

/** Khoá model đang nghỉ: hết nghỉ lúc nào, vì hết lượt hay vì khoá không còn hiệu lực. */
export interface ModelRest { until: number; kind: 'limit' | 'auth' }
/** Giờ reset của hãng chỉ nhận trong khoảng 30 giây – 7 ngày; một khoá nghỉ không dài quá 7 ngày. */
const MIN_PLAN_REST_MS = 30_000
const MAX_REST_MS = 7 * 24 * 3600_000
type PlanUsage = (typeof schema.modelCredential.$inferSelect)['planUsage']
/** Giờ reset muộn nhất (ms) trong các cửa sổ mức dùng đã chạm 100%; ngoài 30 giây – 7 ngày thì giữ giờ của bridge. */
function planResetOr(u: PlanUsage | undefined, fallback: number, now: number): number {
  if (!u) return fallback
  const at = Math.max(u.shortPercent >= 100 ? u.shortResetAt * 1000 : 0, u.weekPercent >= 100 ? u.weekResetAt * 1000 : 0)
  return at - now >= MIN_PLAN_REST_MS && at - now <= MAX_REST_MS ? at : fallback
}
/** Nghỉ chỉ còn trong bộ nhớ: `until` 0 là bia mộ (xoá bảng hỏng), `at` là lúc ghi để so với `updated_at` của bảng. */
type Unsaved = ModelRest & { at: number }
/** Tin đặt nghỉ gửi bridge; `until` đã qua là xoá. */
const restMessage = (key: string, until: number, kind: ModelRest['kind']) => ({ type: 'model.rest.set', key, until, code: kind === 'auth' ? 'AUTH' : 'QUOTA' })
interface Live { /** Lần nạp danh sách model mới đang chạy (nối tiếp nhau, không bao giờ reject). */ reloading?: Promise<void>; /** Model `credId/model` được phép nhận mức suy luận (kết nối DeepSeek). */ deepseek: Set<string>; proc: RunnerProcess; workspace: string; orgId: string; spaceId: string; /** Tiến trình đã thoát. */ exited?: boolean; /** Khoá các phiên đã mở trong runner này. */ ensured: Set<SessionKey>; lastActive: number; /** Trước lúc này không tắt để nhường chỗ: bridge có thể còn việc mà DB chưa thấy. */ freeAfter: number; ready: Promise<void>; closing?: Promise<void>; /** Xong khi tiến trình đã thoát và phần của nó đã dọn. */ gone: Promise<void> }

/** Ghi tệp (theo mảnh) vào máy của bot. */
export type MachineWriter = (botId: string, rel: string, file: ChunkedFile, signal?: AbortSignal) => Promise<void>

export interface SupervisorOptions {
  writeToMachine?: MachineWriter; db: Db; master: Buffer; hub: RunnerHub; projector: Projector; dataDir: string; gatewayUrl: string; idleMs: number; turnTimeoutMs: number; /** Hạn tổng của một goal tính từ lúc tạo (ms). */ goalLimitMs?: number
  activity?: Activity; computerIdOf?(botId: string): Promise<string | null>
  /** Bot chạy bằng CLI trên máy đã ghép, không qua runner. */
  agents?: Pick<AgentSessions, 'send' | 'cancel' | 'botUpdated'>
  /** Ghi tệp vào thư mục làm việc của bot trên máy chạy CLI. */
  writeToAgentMachine?(computerId: string, botId: string, rel: string, file: ChunkedFile, signal?: AbortSignal): Promise<void>
  /** Che giá trị bí mật trong tin người dùng trước khi vào session. Bí mật thuộc bot nên nhận bot thật. */
  redactUser?(botId: string, text: string): Promise<string>
  /** Tin người dùng mới hoặc huỷ lượt: bỏ các thẻ đang chờ của phiên để chat không bị kẹt. Nhận khoá phiên; phiên riêng thì khoá chính là id bot. */
  cancelCards?(session: SessionKey, why: CancelReason, o?: { /** Chỉ huỷ một lượt đang chạy: thẻ đỗ của phiên thuộc lượt khác nên giữ. */ keepParked?: boolean; /** Thẻ của các lượt này giữ nguyên (lượt tạo sau mốc dừng). */ keep?: ReadonlySet<string> }): Promise<void>
  /** Ngay trước khi gửi một lượt (không phải lái): trả lời nhắn đã đọc lại, null thì huỷ lượt (lượt hẹn lời hứa). */
  beforeSend?(runId: string, text: string): Promise<string | null>
  /** Space còn thẻ duyệt đang chờ người: runner chưa được coi là rảnh. */
  hasWaitingCards?(spaceId: string): Promise<boolean>
  /** Bot có thẻ còn người chờ được trong bộ nhớ runtime. Thẻ `waiting` trong DB mà không có lời chờ thì không ai trả lời được nữa. Không truyền thì coi là có. */
  hasLiveCards?(botId: string): boolean
  /** Chờ runner cũ thoát trước khi SIGKILL (ms); chỉ test đặt. */
  reapWaitMs?: number
  /** Runner còn câu hỏi ngang chưa trả lời xong (không có lượt nào trong DB). */
  hasSideAsk?(scopeId: string): boolean
  /** Trần runner cùng sống; không đặt là không trần. */
  maxRunners?: number
  /** Runner của space dừng bất thường. */
  runnerLost?(spaceId: string): void
  /** Đỗ lượt đang chờ duyệt thay vì đánh lỗi khi runner hay runtime mất (Parking.parkAll). */
  parkAll?(p?: { spaceId?: string; only?: ReadonlySet<string> }): Promise<string[]>
  /** Runner của space đã mất (`crashed`: tự chết, không phải bị tắt) và đã dọn xong: mở lại lượt có quyền đã duyệt mà bot chưa kịp dùng (Parking.resumeSpace). */
  resumeParked?(spaceId: string, crashed: boolean): Promise<void>
  /** Người nhắn chen vào lượt từng đỗ: quyền đã duyệt bị bỏ, tin ghi xuống DB và đi tiếp trong lượt (Parking.steer, releaseSteered, steeredText). */
  steerParked?(p: PromptInput, lost: boolean): Promise<{ savedId: string; running: boolean } | null>
  releaseSteered?(runId: string): Promise<boolean>
  steeredText?(runId: string): Promise<{ text: string; savedIds: string[]; files?: PromptInput['files'] } | null>
  steeredSent?(runId: string): void
  /** Ghi chú cần chèn vào session khi mở lại (một lần). Nhận khoá phiên; phiên riêng thì khoá chính là id bot. */
  noteFor?(session: SessionKey): string | undefined
  /** Ngưỡng nén ngữ cảnh; chỉ test mới đặt. */
  compaction?: Partial<CompactionPolicy>
  /** Uid đầu tiên cấp cho runner của từng space; thiếu thì runner cùng người dùng với runtime. */
  runnerUidBase?: number
  /** Host (host:port) ngoài api.deepseek.com cũng coi là DeepSeek; chỉ test đặt. */
  deepseekHosts?: string[]
  /** NC17: fetch của lời gọi Model phụ viết ghi chú bàn giao; chỉ test đặt. */
  modelFetch?: typeof fetch
  /** NC17: tắt runtime thì bỏ chờ Model phụ viết ghi chú bàn giao. */
  signal?: AbortSignal
  /** Route riêng của từng model; chỉ test đặt. */
  routeOverrides?: RouteOverrides
  /** Chờ token đầu tiên của model trong chuỗi (ms); chỉ test đặt, bridge mặc định 180 giây. */
  firstEventMs?: number
  /** NC5: chờ token đầu bao lâu (ms) thì báo kẹt cho người; mặc định 20 giây ở bridge. */
  stuckMs?: number
  /** Bot rảnh bao lâu thì tóm tắt sẵn (ms); chỉ test đặt, bridge mặc định 180 giây. */
  warmIdleMs?: number
  /** Runtime tự đánh lỗi một lượt (quá giờ, runner không lên): báo để thẻ chạy thử cập nhật. */
  onRunFailed?(runId: string): Promise<void>
  /**
   * Phiên hết lượt, bằng mọi đường: lượt xong hoặc lỗi, Dừng (lúc đã hết lượt thì ngay trong `cancel`, còn lượt thì qua turn/end aborted của runner), quá giờ, gửi prompt lỗi, runner chết hoặc bị tắt, tắt runtime, con cuối xong khi phiên đã Dừng và không còn lượt.
   * Phiên còn lượt khác đang giữ dở thì chưa báo. Có thể báo nhiều lần cho một lượt: nơi nhận phải chịu được (ScreenOwners.leave thì được).
   */
  onTurnEnd?(session: SessionKey): void
  /** Nguồn có kết nối dùng được của phiên, cho dòng persona "Kết nối có thể dùng" (GĐ 5A). Gửi ở session.ensure và bot.updated, như chỉ dẫn. */
  connectorsFor?(session: SessionKey): Promise<Array<{ label: string; account: string }>>
  /** Phiên khách (GĐ 6D): kênh của lượt đang chạy có "Chỉ theo tài liệu" không; bridge không mở web_search, web_fetch khi true. */
  guestDocsOnly?(session: SessionKey): boolean | undefined
  guestPassTo?(session: SessionKey): string[] | undefined
  /** GĐ 6E3 Task 6B: tên bot khác trong phòng của phiên thread phòng (pass_to_bot); chỉ hỏi cho phiên thread phòng. Rỗng: không có tool. */
  roomPassTo?(session: SessionKey): Promise<string[]>
  /** Lớp Module: bộ module hiệu lực của bot, gửi xuống bridge. */
  modulesFor?(botId: string): Promise<ModuleKey[]>
  /** NC6: tên bộ tài liệu của phiên và cờ "chỉ theo tài liệu" (persona, kb_search, ẩn memory/web). */
  kbFor?(session: SessionKey): Promise<{ names: string[]; docsOnly: boolean }>
  /** NC16: phiên chạy thử (khoá `<bot>+<thread>` của thread kind 'test') dựng cấu hình từ spec của nháp thay cho dòng bot. */
  tests?: Pick<TestSessions, 'get' | 'drop'> }

/** Mức suy luận thật sự gửi xuống runner: chỉ model của kết nối DeepSeek nhận, còn lại null (không gửi tham số nào). */
function thinkingOf(live: Live | undefined, t: string | null, model: string | undefined): 'off' | 'high' | 'max' | null {
  if (t !== 'off' && t !== 'high' && t !== 'max') return null
  return model && live?.deepseek.has(model) ? t : null
}

/** Runner mà mọi lượt đều chờ thẻ đỗ được từ chừng này thì đỗ để nhường chỗ; routine chờ sau thẻ chừng này thì đỗ thẻ. */
const BLOCKED_MS = 10 * 60_000
/** Nhường chỗ chỉ sau khi runner im chừng này: vừa hết lượt (bridge có thể mở lượt nối ngay), hoặc vừa có việc ngoài lượt (con xong, phiên mới). */
const SETTLE_MS = 3_000
const BUSY_MS = 30_000
/** Chờ runner báo đã nạp danh sách model mới. */
const MODELS_RELOAD_MS = 10_000
/** Lượt không có người đang đợi: xếp sau lượt của người khi chờ chỗ runner. */
const BACKGROUND_TRIGGERS = new Set(['routine', 'workflow', 'work', 'promise_check'])

const SEALED_PRIMARY_DOWN = 'Model chính của bot đang không dùng được. Trò chuyện mật không chuyển sang model khác.'

export class Supervisor {
  private live = new Map<string, Live>()
  /** Space đã dọn runner cũ của runtime trước (một lần mỗi lần runtime chạy). */
  private reaped = new Set<string>()
  /** Khoá nghỉ theo tổ chức chưa ghi hay chưa xoá được ở bảng model_rest (DB hỏng): runner khởi động sau vẫn nạp đúng. */
  private unsaved = new Map<string, Map<string, Unsaved>>()
  /** Runner đang khởi động theo scope: hai phiên cùng space ensure lần đầu cùng lúc phải dùng chung một runner, không mở hai (runner thứ nhất mồ côi giữ phiên). */
  private starting = new Map<string, Promise<Live>>()
  /**
   * Lượt đang chạy, theo runId (mỗi lượt gửi cho runner có một mục, bot có máy hay chưa).
   * `release` là phần giữ máy cho bộ dọn, chỉ có khi lúc bắt đầu lượt bot đã có máy: máy sandbox tạo lười ở lời gọi đầu tiên.
   * Mục có để báo onTurnEnd và để biết phiên còn lượt khác hay không; mục chỉ đóng một lần, còn runner có thể mở lại lượt dưới cùng runId.
   */
  private turns = new Map<string, { session: SessionKey; spaceId?: string; /** Đã gửi prompt xuống runner. */ sent?: boolean; /** Lượt đã bị dừng mà bridge huỷ trước khi nhận lượt này: turn/end của chúng không đóng mục này. */ outlives?: string[]; release?(): void }>()
  /** Lượt 'queue' (routine) đang chờ phiên rảnh, theo phiên. */
  private waiting = new Map<SessionKey, PromptInput[]>()
  private lanes = new Map<SessionKey, Promise<void>>()
  /**
   * Phiên vừa bị Dừng và chưa có prompt mới: bridge giữ `bot.stopped` tới prompt kế, nên lượt đánh thức sau Dừng là lượt im và turn/end bị nuốt.
   * Chỉ có phiên đang mở trong một runner; mất khi phiên có prompt mới hoặc runner mất (sessionsGone).
   */
  private stopped = new Set<SessionKey>()
  /** Tin người dùng đang trên đường gửi cho runner, theo phiên. */
  private userSending = new Map<SessionKey, number>()
  /** Phiên vừa bị lái cắt ngang (steer.interrupted) mà lượt nối tiếp chưa bắt đầu: thời điểm cắt. */
  private steering = new Map<SessionKey, number>()
  /** Ghi chú chờ session mở lại, theo phiên. */
  private notes = new Map<SessionKey, Array<{ text: string; delivered?: () => void }>>()
  /** Số lần cấu hình đổi, theo bot thật hoặc theo tổ chức (module, Model phụ): `ensureBot` so để biết bản nó đọc đã cũ. */
  private configChanges = new Map<string, number>()
  /** Phiên đang mở còn chờ nhận cấu hình mới, kèm số lần đổi của bot lúc báo: báo hỏng thì còn nằm đây và lượt sau của phiên báo lại. */
  private stale = new Map<SessionKey, number>()
  /** Phiên vừa mở, chưa giao ghi chú (`noteFor`, `notes`): báo cấu hình hỏng thì lượt sau giao. */
  private opened = new Set<SessionKey>()
  private noteChange(id: string) { this.configChanges.set(id, (this.configChanges.get(id) ?? 0) + 1) }
  /** Lượt quá giờ đang chờ người: lần cuối còn thấy thẻ chờ. Người trả lời xong, giờ của lượt tính lại từ đó. */
  private waitSeen = new Map<string, number>()
  /** Như waitSeen, cho subagent quá giờ. */
  private childWaitSeen = new Map<string, number>()
  /** Lượt chưa gửi cho runner nào, đang chờ runner sẵn sàng: runner cũ chết thì không đánh lỗi chúng. */
  private awaitingRunner = new Set<string>()
  private booting = true
  private stopping = false
  /** Lượt đã xếp lại từ run_prompt: lời giao muộn của API cho chúng bị bỏ. */
  private requeued = new Set<string>()
  private bootDone!: () => void
  private readonly booted = new Promise<void>((r) => { this.bootDone = r })
  /** Phiên có lượt bị giữ lại vì space chạm trần: lượt khác xong thì xả lại. */
  private capped = new Set<SessionKey>()
  /** Lượt trong hàng vào hàng lúc nào, để biết routine bị thẻ chặn bao lâu. */
  private queuedAt = new Map<string, number>()
  private slots: RunnerSlots
  /** Hẹn nhường chỗ lại khi runner gần rảnh nhất đủ im. */
  private roomTimer?: ReturnType<typeof setTimeout>
  constructor(private o: SupervisorOptions) { this.slots = new RunnerSlots(o.maxRunners ?? Number.POSITIVE_INFINITY, () => this.freeRunner()) }

  /**
   * Lời giao từ API (`/internal/prompt`). Tới trong lúc khởi động thì chờ hàng cũ được dựng lại: tin lái nối vào lượt chưa gửi, lượt mới đứng sau lượt cũ của phiên,
   * lượt đã được xếp lại hay đã bị đánh lỗi thì bỏ.
   */
  async promptFromApi(p: PromptInput, held?: () => Promise<boolean>): Promise<void> {
    // Giữ chỗ ngay lúc tới, trước mọi await: các lần đọc DB trả lời không theo thứ tự hỏi, không giữ chỗ thì hai tin đổi chỗ trong hàng.
    const before = this.arrivals.get(p.botId)
    let placed!: () => void
    const mine = new Promise<void>((r) => { placed = r })
    const tail = Promise.all([before, mine]).then(() => { if (this.arrivals.get(p.botId) === tail) this.arrivals.delete(p.botId) })
    this.arrivals.set(p.botId, tail)
    try {
      await before
      // `held`: nơi khác giữ tin lại, gửi sau (việc nền đang chờ tới lượt).
      if (held && await held().catch(() => false)) return
      await this.accept(p, placed)
    } finally { placed() }
  }

  /** Lần tới mới nhất của mỗi phiên đã vào hàng (hay đã bỏ) chưa. Không bao giờ reject. */
  private arrivals = new Map<SessionKey, Promise<void>>()

  /** `placed`: gọi khi tin đã có chỗ, để tin tới sau đi tiếp. Không đợi tin được gửi hay chạy xong. */
  private async accept(p: PromptInput, placed: () => void): Promise<void> {
    if (this.booting) await this.booted
    if (p.mode === 'steer') {
      // `steerIntoLost` vào chuỗi `carrying` của lượt ngay khi gọi, nên tin lái sau vẫn đứng sau tin này.
      const carried = this.steerIntoLost(p).catch((e) => { console.error(`[supervisor] tin chen vào lượt ${p.runId}:`, (e as Error).message); return false })
      placed()
      if (await carried) return
      const held = this.waiting.get(p.botId)?.find((x) => x.runId === p.runId)
      if (held) { held.text = `${held.text}\n\n${p.text}`; held.files = [...(held.files ?? []), ...(p.files ?? [])]; return }
    } else {
      if (this.requeued.has(p.runId) || await this.runEnded(p.runId)) return
      if (p.mode === 'followup' && this.waiting.get(p.botId)?.some((x) => this.requeued.has(x.runId))) {
        await this.o.cancelCards?.(p.botId, 'new-message')
        // `queued` là đang giữ phiên: để nguyên thì lượt cũ đứng trước nó không bao giờ được gửi.
        await this.o.db.update(schema.run).set({ status: 'waiting' }).where(and(eq(schema.run.id, p.runId), eq(schema.run.status, 'queued')))
        return this.prompt({ ...p, mode: 'queue' }, { placed })
      }
    }
    await this.prompt(p, { placed })
  }

  /**
   * Tin lái vào lượt từng đỗ: ghi tin xuống DB và bỏ quyền trước mọi lần chờ, vì runner có thể mất trước khi bot đọc.
   * Lượt không nằm trong runner còn tốt (runner đang mất, hay lượt đã duyệt còn đợi gửi) thì lượt nối lại mang tin đó thay cho lời "đã duyệt".
   * Trả false: gửi như thường, kèm id của tin đã ghi (`saved`) để bỏ khi bot đọc. Nhóm giữ thẻ đỗ, có khi của người khác.
   */
  private async steerIntoLost(p: PromptInput): Promise<boolean> {
    if (!this.o.steerParked || isGroupSession(p.botId)) return false
    // Vào chuỗi trước mọi await: hai tin liền nhau được ghi đúng thứ tự, và lượt trong hàng chờ ghi xong mới gửi.
    const save = (this.carrying.get(p.runId) ?? Promise.resolve()).then(async () => {
      const { spaceId } = await this.loadBot(p.botId), scopeId = `space:${spaceId}`, l = this.live.get(scopeId)
      const lost = this.stopping || !l || !!l.closing || !!l.exited || !this.o.hub.connected(scopeId)
      const sent = !!this.turns.get(p.runId)?.sent
      const got = await this.o.steerParked!(p, lost)
      if (got) this.carried.set(p.runId, (this.carried.get(p.runId) ?? 0) + 1)
      return got && { ...got, spaceId, scopeId, l, lost, sent }
    })
    const quiet = save.then(() => {}, () => {}).then(() => { if (this.carrying.get(p.runId) === quiet) this.carrying.delete(p.runId) })
    this.carrying.set(p.runId, quiet)
    const got = await save
    if (!got) return false
    const { spaceId, scopeId, l, lost, sent } = got
    // `running` mà không có mục lượt: runner tự mở lại lượt (con đánh thức cha, vòng goal) hay phần cũ vừa bị cắt ngang.
    if (!lost && (sent || got.running)) { p.saved = { ids: [got.savedId], via: l! }; return false }
    if (this.stopping) return true
    if (lost) {
      // Mất kết nối mà chưa thoát: như ensureBot, chờ nó thoát hẳn.
      if (l && !l.closing && await l.ready.then(() => !this.o.hub.connected(scopeId), () => false)) await l.gone
      await this.losing.get(spaceId)
      if (this.stopping) return true
      // `carried` bị xoá lúc gửi: lượt nối lại đã kịp mang tin này đi thì không gửi lần nữa.
      if (!(await this.o.releaseSteered!(p.runId)) && this.carried.has(p.runId)) return false
    }
    await this.o.cancelCards?.(p.botId, 'new-message')
    void this.settled(p.botId)
    return true
  }

  /** Tin nhắn chen đang được ghi xuống DB, theo lượt. Không bao giờ reject. */
  private carrying = new Map<string, Promise<void>>()
  /** Số tin nhắn chen đã ghi cho lượt chưa gửi: đổi giữa chừng thì lời đang chuẩn bị đã cũ. */
  private carried = new Map<string, number>()
  /** Runner của space đang mất: từ lúc bắt đầu tắt (hay vừa chết) tới khi dọn xong. */
  private losing = new Map<string, Promise<void>>()

  private async whileLosing(spaceId: string, work: (lost: () => void) => Promise<void>): Promise<void> {
    const lost = this.startLosing(spaceId)
    try { await work(lost) } catch (e) { lost(); throw e }
  }

  private startLosing(spaceId: string): () => void {
    let done!: () => void
    const p = new Promise<void>((r) => { done = r })
    this.losing.set(spaceId, p)
    return () => { if (this.losing.get(spaceId) === p) this.losing.delete(spaceId); done() }
  }

  /**
   * Gọi đúng một lần khi khởi động xong: đưa lượt còn dở của tiến trình trước lên đầu hàng phiên, giữ thứ tự của `inputs`.
   * Lên đầu vì chúng cũ hơn mọi tin tới sau, và lượt `queued` trong đó đang chặn mọi mục khác của phiên.
   */
  requeue(inputs: PromptInput[]) {
    const bySession = new Map<SessionKey, PromptInput[]>()
    for (const p of inputs) {
      this.requeued.add(p.runId)
      bySession.set(p.botId, [...(bySession.get(p.botId) ?? []), p])
    }
    for (const [session, list] of bySession) this.waiting.set(session, [...list, ...(this.waiting.get(session) ?? [])])
    this.booting = false
    this.bootDone()
    for (const session of bySession.keys()) void this.settled(session)
  }

  /** Scope còn runner sống. */
  alive(scopeId: string): boolean { const l = this.live.get(scopeId); return !!l && !l.exited }

  runnerOf(spaceId: string) { const l = this.live.get(`space:${spaceId}`); return l ? { pid: l.proc.pid } : undefined }

  /** Chỉ có bot thật trong DB, nhưng nhận khoá phiên để gọi được từ mọi chỗ đang cầm khoá. */
  private async loadBot(key: SessionKey) {
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, realBot(key)))
    if (!b) throw new Error(`không có bot ${realBot(key)}`)
    return b
  }

  /** Segment của phiên: group_member.segment cho phiên nhóm, thread.segment cho phiên riêng của người khác chủ bot, bot.segment cho phiên của chủ bot. */
  private async segmentOf(key: SessionKey, b: { segment: number }) {
    const th = threadOfSession(key)
    if (th) return this.o.db.transaction((tx) => memberSegment(tx, th, realBot(key)))
    const p = personThreadOf(key) ?? guestThreadOf(key)
    if (!p) return b.segment
    const [t] = await this.o.db.select({ segment: schema.thread.segment }).from(schema.thread).where(eq(schema.thread.id, p))
    return t?.segment ?? 1
  }

  /**
   * Lượt thuộc phiên nào: lượt ở đúng thread của phiên. Phiên riêng của chủ bot là thread chủ bot, nên lượt ở thread nhóm
   * hay ở thread riêng của người khác không chặn hàng lượt của nó, và ngược lại.
   */
  private async runScope(key: SessionKey) {
    return and(eq(schema.run.threadId, await threadOfKey(this.o.db, key)), eq(schema.run.botId, realBot(key)))
  }

  /** Mọi model space dùng được, dạng cấu hình runner cần. */
  private async runnerModels(orgId: string, spaceId: string): Promise<RunnerModels & { deepseek: string[] }> {
    const creds = await credentialsForSpace(this.o.db, orgId, spaceId)
    return {
      gatewayUrl: this.o.gatewayUrl,
      models: creds.flatMap((c) => c.models.map((m) => `${c.id}/${m}`)),
      vision: creds.flatMap((c) => c.visionModels.map((m) => `${c.id}/${m}`)),
      deepseek: creds.filter((c) => isDeepseekBaseUrl(c.baseUrl, this.o.deepseekHosts)).flatMap((c) => c.models.map((m) => `${c.id}/${m}`)),
      routeOverrides: { ...chatgptRoutes(creds), ...this.o.routeOverrides },
    }
  }

  private async startRunner(orgId: string, spaceId: string): Promise<Live> {
    const scopeId = `space:${spaceId}`, root = join(this.o.dataDir, 'runners', spaceId)
    // Runner của runtime trước còn sống thì chờ nó thoát (hoặc giết) trước khi mở runner mới: lệnh dở của nó không chạy song song với lượt nối lại.
    if (!this.reaped.has(spaceId)) {
      this.reaped.add(spaceId)
      const [old] = await this.o.db.select({ pid: schema.runner.pid }).from(schema.runner).where(eq(schema.runner.scopeId, scopeId))
      await reapOldRunner({ pid: old?.pid ?? null, dir: root, waitMs: this.o.reapWaitMs }).catch((e) => console.error('[supervisor] dọn runner cũ:', (e as Error).message))
    }
    // Chưa có runner nào: chỉ mục tìm kiếm còn chữ của cuộc mật đã xoá thì xoá ngay trước khi mở.
    if (existsSync(this.indexMark(spaceId))) await this.clearSearchIndex(spaceId).catch((e) => console.error('[supervisor] xoá chỉ mục tìm kiếm:', (e as Error).name))
    const models = await this.runnerModels(orgId, spaceId)
    const dirs = await prepareRunnerHome({ root, ...models, compaction: this.o.compaction, uidBase: this.o.runnerUidBase })
    const token = randomBytes(32).toString('base64url')
    await this.o.db.insert(schema.runner).values({ scopeId, orgId, spaceId, tokenHash: sha256Hex(token), state: 'starting' })
      .onConflictDoUpdate({ target: schema.runner.scopeId, set: { tokenHash: sha256Hex(token), state: 'starting', startedAt: new Date() } })
    // Runtime đang tắt: không mở runner rồi bỏ lại.
    if (this.stopping) throw new Error(STOPPING)
    const proc = spawnRunner({ ...dirs, env: { ARIS_RUNTIME_URL: this.o.hub.url, ARIS_RUNNER_TOKEN: token, ARIS_SCOPE_ID: scopeId, ARIS_GATEWAY_URL: this.o.gatewayUrl } })
    let gone!: () => void
    const live: Live = {
      gone: new Promise((r) => { gone = r }),
      deepseek: new Set(models.deepseek), proc, workspace: dirs.workspace, orgId, spaceId, ensured: new Set(), lastActive: Date.now(), freeAfter: 0,
      ready: this.o.hub.waitFor(scopeId, (m) => m.type === 'hello', 60_000).then(() => undefined),
    }
    this.live.set(scopeId, live)
    proc.onExit(async () => {
      live.exited = true
      let lost: (() => void) | undefined
      try {
        if (this.live.get(scopeId) !== live || live.closing) return
        lost = this.startLosing(spaceId)
        this.live.delete(scopeId)
        this.slots.release(spaceId)
        this.o.runnerLost?.(spaceId)
        this.sessionsGone(live)
        // Lượt của runner vừa chết: chụp ngay, vì runner mới có thể mở ngay lúc ta còn dọn và lượt của nó không được đụng tới.
        const dead = await this.o.projector.activeRunIds(spaceId, this.awaitingRunner)
        await this.releaseSpace(spaceId, new Set([...this.turns.keys()].filter((id) => !this.awaitingRunner.has(id))))
        // Chỉ xoá hàng của chính runner này: runner mới có thể đã ghi token của nó vào đây, xoá nhầm thì `hello` bị từ chối.
        await this.o.db.delete(schema.runner).where(and(eq(schema.runner.scopeId, scopeId), eq(schema.runner.tokenHash, sha256Hex(token))))
        // Lượt đang chờ duyệt thì đỗ, không đánh lỗi; lượt còn lại bên dưới vẫn đánh lỗi như cũ.
        await this.o.parkAll?.({ spaceId, only: dead }).catch((e) => console.error('[supervisor] đỗ lượt khi runner mất:', (e as Error).message))
        await this.o.projector.failRunningOfSpace(spaceId, 'runner đã dừng bất thường', this.awaitingRunner, dead)
      } catch (e) { lost?.(); throw e } finally { gone() }
      this.afterRunnerGone(spaceId, true, lost!)
    })
    await live.ready.catch((e) => { throw new Error(`runner không kết nối: ${e.message}\n${proc.logs().slice(-2000)}`) })
    await this.loadRests(scopeId, orgId)
    await this.o.db.update(schema.runner).set({ state: 'running', pid: proc.pid, lastSeenAt: new Date() }).where(eq(schema.runner.scopeId, scopeId))
    return live
  }

  /**
   * Trò chuyện mật (GĐ 3 đợt 4): chỉ mục tìm lịch sử của space (session-query.sqlite) chép chữ của mọi phiên, và SQLite để lại byte đã xoá trong tệp.
   * Dấu "cần xoá" nằm trên đĩa của runtime để còn sau khi khởi động lại. Chỉ xoá tệp khi runner của space không chạy; đang rảnh thì tắt runner trước.
   */
  private indexMark(spaceId: string) { return join(this.o.dataDir, 'stale-search-index', spaceId) }

  markSearchIndex(spaceId: string) {
    if (!SAFE_ID.test(spaceId)) return
    mkdirSync(join(this.o.dataDir, 'stale-search-index'), { recursive: true })
    writeFileSync(this.indexMark(spaceId), '')
  }

  private async clearSearchIndex(spaceId: string) {
    await dropSearchIndex(this.o.dataDir, spaceId)
    rmSync(this.indexMark(spaceId), { force: true })
  }

  /** Xử lý dấu "cần xoá". Runner còn việc thì bảo nó đối chiếu lại (bỏ mục của phiên không còn trên đĩa), giữ dấu để xoá hẳn tệp khi rảnh. */
  async forgetSearchIndex(spaceId: string, sessionId?: string): Promise<void> {
    if (!SAFE_ID.test(spaceId) || !existsSync(this.indexMark(spaceId))) return
    const scopeId = `space:${spaceId}`
    // Runner đang mở: startRunner hay vòng quét sau xử lý.
    if (this.starting.has(scopeId)) return
    let l = this.live.get(scopeId)
    if (l?.closing) { await l.closing.catch(() => {}); l = this.live.get(scopeId) }
    if (l) {
      // Vừa hết lượt thì chờ bridge lắng; còn lâu (vừa gọi bot con, vừa mở phiên) thì chưa tắt, để vòng quét sau.
      const settle = l.freeAfter - Date.now()
      if (settle > 0 && settle <= SETTLE_MS) await new Promise((r) => setTimeout(r, settle))
      const quiet = () => !l!.closing && !this.o.hasSideAsk?.(scopeId) && ![...this.turns.values()].some((t) => t.spaceId === spaceId)
      if (l.freeAfter <= Date.now() && quiet() && await this.idle(l) && !this.o.projector.hasRunningGoalInSpace(spaceId) && quiet()) {
        // Runner rảnh và chưa từng tìm lịch sử: không có gì để xoá, không tắt.
        if (hasSearchIndex(this.o.dataDir, spaceId)) await this.retire(scopeId, l)
      }
      if (this.live.has(scopeId)) {
        if (!hasSearchIndex(this.o.dataDir, spaceId)) { if (quiet()) rmSync(this.indexMark(spaceId), { force: true }); return }
        if (sessionId) this.o.hub.send(scopeId, { type: 'history.reconcile', sessionId })
        return
      }
    }
    await this.clearSearchIndex(spaceId)
  }

  /** Chuỗi model của spec: chỉ model space còn dùng được, đúng thứ tự (như usableChain cho dòng bot). */
  private async specChain(b: typeof schema.bot.$inferSelect, spec: BotSpec): Promise<string[]> {
    const creds = await credentialsForSpace(this.o.db, b.orgId, b.spaceId)
    return spec.models.filter((e) => creds.find((c) => c.id === e.credentialId)?.models.includes(e.modelId)).map((e) => `${e.credentialId}/${e.modelId}`)
  }

  /** GĐ 3 đợt 4: trò chuyện mật chạy đúng model chính đã đặt. Model đó không dùng được thì lỗi, không lấy model sau trong chuỗi. */
  private async sealedChain(b: typeof schema.bot.$inferSelect): Promise<string[]> {
    const [head] = await readChain(this.o.db, b.id)
    const primary = head && `${head.credentialId}/${head.modelId}`
    if (!primary || !(await usableChain(this.o.db, b)).includes(primary)) throw new Error(SEALED_PRIMARY_DOWN)
    return [primary]
  }

  /** Phần đè lên cấu hình gửi runner của phiên mật (dùng ở cả session.ensure lẫn bot.updated): không model phụ, không bot con, không nhắc kết nối khi use_tool đóng. */
  private sealedFields(sealed: boolean) {
    return sealed ? { sealed: true, off: [], helper: null, fleet: false, ...(SEALED_ALLOW_USE_TOOL ? {} : { connectors: [] }) } : {}
  }

  /** Phần cấu hình của bot gửi runner (session.ensure, bot.updated): phiên thử lấy từ spec, phiên khác từ dòng bot. `fleet` do người gọi tính. */
  private async configOf(live: Live | undefined, b: typeof schema.bot.$inferSelect, chain: string[], ts: TestSession | null) {
    if (!ts) return { name: b.name, instructions: b.instructions, sharedMachine: b.computerKind !== 'private', ...await this.chainFields(b, chain), thinking: thinkingOf(live, b.thinking, chain[0]) }
    // Máy của phiên thử: chỉ sharedMachine theo computerKind của spec; computerId, offlineMode của nháp không áp, phiên thử dùng máy gán thật của bot.
    const { spec } = ts
    return { name: spec.name, instructions: spec.instructions, sharedMachine: spec.computerKind !== 'private', ...await this.chainFields(b, chain, spec.models.map((m) => ({ credentialId: m.credentialId, modelId: m.modelId }))), thinking: thinkingOf(live, spec.thinking, chain[0]) }
  }

  /** Phần chuỗi model trong tin gửi runner: `off` là model trong chuỗi mà space không còn được dùng (`ahead`: số model dùng được đứng trước nó), `vision` là model của chuỗi nhận ảnh. */
  private async chainFields(b: typeof schema.bot.$inferSelect, chain: string[], specEntries?: ChainEntry[]) {
    const usable = await credentialsForSpace(this.o.db, b.orgId, b.spaceId)
    const all = await this.o.db.select().from(schema.modelCredential).where(eq(schema.modelCredential.orgId, b.orgId))
    // Phiên chạy thử: chuỗi model lấy từ spec của nháp, phần còn lại (vision, route, model phụ) dựng như bot thật.
    const entries = specEntries ?? await readChain(this.o.db, b.id)
    const off = entries.flatMap((e, i) => {
      const c = all.find((x) => x.id === e.credentialId)
      if (!c || usable.some((u) => u.id === c.id)) return []
      return [{ model: `${c.id}/${e.modelId}`, label: c.label, ahead: entries.slice(0, i).filter((x) => chain.includes(`${x.credentialId}/${x.modelId}`)).length }]
    })
    const vision = usable.flatMap((c) => c.visionModels.map((m) => `${c.id}/${m}`)).filter((m) => chain.includes(m))
    // Model thử công cụ trượt (còn hạn 7 ngày) chỉ trò chuyện: bridge xếp sau model dùng được.
    const tools = new Map(usable.map((c) => [c.id, freshTools(c.toolsOk)]))
    const chatOnly = chain.filter((m) => { const [cred, ...rest] = m.split('/'); return tools.get(cred!)?.[rest.join('/')] === false })
    // Credential gói đăng nhập: bridge không xoay sang tài khoản cùng gói khi tài khoản trước hết lượt.
    const plans = Object.fromEntries(usable.filter((c) => (PLAN_KINDS as readonly string[]).includes(c.authKind)).map((c) => [c.id, c.authKind]))
    // Mọi khoá trả theo gói, kể cả gói dùng khoá riêng: bridge ghi sổ đúng cả khi khoá bị xoá lúc lời gọi còn chạy.
    const planCredentials = usable.filter(isPlanCredential).map((c) => c.id)
    // Model phụ chỉ cho bot chạy bằng model công ty: bot riêng không tiêu tiền công ty, nội dung không sang khoá công ty.
    const { helperModel } = await memoryPolicyOf(this.o.db, b.orgId)
    const headCred = usable.find((c) => c.id === chain[0]?.split('/')[0])
    const helper = helperModel && headCred?.spaceId === null && companyModelRefs(usable).some((m) => m.ref === helperModel) ? helperModel : null
    return { model: chain[0], chain, off, vision, chatOnly, plans, planCredentials, helper, routes: { ...chatgptRoutes(usable), ...this.o.routeOverrides }, firstEventMs: this.o.firstEventMs, stuckMs: this.o.stuckMs, ...(this.o.warmIdleMs !== undefined ? { warmIdleMs: this.o.warmIdleMs } : {}) }
  }

  /** Trường `connectors` của tin gửi runner; lỗi tra kết nối không được chặn lượt (persona thiếu dòng thì find_tool vẫn dùng được). */
  private async connectorsField(key: SessionKey): Promise<{ connectors?: Array<{ label: string; account: string }> }> {
    if (!this.o.connectorsFor) return {}
    try { return { connectors: await this.o.connectorsFor(key) } } catch (e) {
      console.error(`[supervisor] không tra được kết nối của ${key}:`, (e as Error).message)
      return {}
    }
  }

  /** Lớp Module: trường `modules` của tin gửi runner. Lỗi tra thì không gửi trường (bridge giữ bộ cũ). */
  private async modulesField(key: SessionKey): Promise<{ modules?: string[] }> {
    if (!this.o.modulesFor) return {}
    try { return { modules: await this.o.modulesFor(realBot(key)) } } catch (e) {
      console.error(`[supervisor] không tra được module của ${key}:`, (e as Error).message)
      return {}
    }
  }

  /** NC6: trường `kb`, `kbDocsOnly` của tin gửi runner; lỗi tra Kho không chặn lượt (không có dòng persona và tool kb_search). */
  private async kbField(key: SessionKey): Promise<{ kb?: string[]; kbDocsOnly?: boolean }> {
    if (!this.o.kbFor) return {}
    try { const k = await this.o.kbFor(key); return { kb: k.names, kbDocsOnly: k.docsOnly } } catch (e) {
      console.error(`[supervisor] không tra được Kho của ${key}:`, (e as Error).message)
      // NC6: tra Kho lỗi vẫn gửi cờ docs-only theo DB (đóng an toàn: ẩn web, memory). Phiên khách không dùng cờ này.
      if (isGuestSession(key)) return {}
      try {
        const [b] = await this.o.db.select({ d: schema.bot.kbDocsOnly }).from(schema.bot).where(eq(schema.bot.id, realBot(key)))
        return { kbDocsOnly: !!b?.d }
      } catch { return {} }
    }
  }

  /** pass_to_bot của phiên thread phòng: lỗi tra không chặn lượt (không có tool thì bot vẫn trả lời được). */
  private async roomPassField(key: SessionKey): Promise<string[]> {
    try { return (await this.o.roomPassTo?.(key)) ?? [] } catch (e) {
      console.error(`[supervisor] không tra được bot cùng phòng của ${key}:`, (e as Error).message)
      return []
    }
  }

  /** NC23b: hỏi ngang cần phiên đã sống (bridge không tự mở phiên cho nó). */
  async ensureForSide(key: SessionKey): Promise<{ scopeId: string }> { return { scopeId: (await this.ensureBot(key)).scopeId } }

  private async ensureBot(key: SessionKey, priority: Priority = 'person'): Promise<{ live: Live; scopeId: string }> {
    const changes = this.configChanges.get(realBot(key))
    const b = await this.loadBot(key)
    const orgChanges = this.configChanges.get(b.orgId)
    const ts = await this.o.tests?.get(key) ?? null
    const sealed = await isSealedSession(this.o.db, key)
    const readChainNow = async () => {
      const chain = sealed ? await this.sealedChain(b) : ts ? await this.specChain(b, ts.spec) : await usableChain(this.o.db, b)
      if (!chain.length) throw new Error('bot chưa chọn model')
      return chain
    }
    await readChainNow()
    const scopeId = `space:${b.spaceId}`
    let cur = this.live.get(scopeId)
    // Runner đang tắt: chờ tắt hẳn rồi mở runner mới.
    if (cur?.closing) { await cur.closing.catch(() => {}); cur = this.live.get(scopeId) }
    // Runner đã mất kết nối thì đang ghi nốt lượt dở rồi tự thoát (loseRuntime ở bridge): chờ thoát hẳn, không gửi vào nó và không mở hai runner trên cùng session.
    if (cur) { await cur.ready; if (!this.o.hub.connected(scopeId)) { await cur.gone; cur = this.live.get(scopeId) } }
    let live = cur
    if (!live) {
      let p = this.starting.get(scopeId)
      if (!p) {
        p = this.slots.acquire(b.spaceId, priority).then(() => this.startRunner(b.orgId, b.spaceId))
          .catch((e) => { if (!this.live.has(scopeId)) this.slots.release(b.spaceId); throw e })
          // Runner mở sẵn chưa có việc: space đang chờ được nhường ngay khi nó mở xong.
          .finally(() => { this.starting.delete(scopeId); void this.slots.makeRoom() })
        this.starting.set(scopeId, p)
        // Lời nhập sau (người) cùng space đang xếp hàng nâng ưu tiên của chỗ đó.
      } else if (priority === 'person') this.slots.raise(b.spaceId)
      live = await p
    }
    await live.ready
    // Đang nạp danh sách model mới: chờ xong, kẻo lượt gọi model runner chưa biết. Nạp hỏng thì runner đã bị tắt: làm lại từ đầu.
    const reloading = live.reloading
    await reloading
    if (reloading && this.live.get(scopeId) !== live) return this.ensureBot(key, priority)
    live.lastActive = Date.now()
    live.freeAfter = Date.now() + BUSY_MS
    if (!live.ensured.has(key)) {
      // Lấy segment trước khi đăng ký lời chờ: bot đã rời nhóm thì ném lỗi ngay, không để lời chờ treo tới hết giờ.
      const segment = await this.segmentOf(key, b)
      // Phiên thread phòng (GĐ 6E3): không có tool quản lý bot con (cửa duyệt của lượt phòng cũng chặn).
      const room = await isRoomSession(this.o.db, key)
      const ensured = this.o.hub.waitFor(scopeId, (m) => (m.type === 'ensured' || m.type === 'error') && m.botId === key, 60_000)
      this.o.hub.send(scopeId, { type: 'session.ensure', botId: key, ...await this.configOf(live, b, await readChainNow(), ts), segment, fleet: !ts && b.fleetEnabled && !isGuestSession(key) && !room, goalLimitMs: this.o.goalLimitMs, ...await this.connectorsField(key), ...await this.kbField(key), ...await this.modulesField(key), privateChat: !!(await privateChatOf(this.o.db, key)), ...(isGuestSession(key) ? { docsOnly: this.o.guestDocsOnly?.(key) ?? true, passTo: this.o.guestPassTo?.(key) ?? [] } : {}), ...(room ? { roomPass: await this.roomPassField(key) } : {}), ...this.sealedFields(sealed) })
      const m = await ensured
      if (m.type === 'error') throw new Error(String(m.message))
      live.ensured.add(key)
      this.opened.add(key)
      // Model, cấu hình bot, module hay Model phụ đổi trong lúc mở phiên: lần báo đó chưa thấy phiên này nên phải báo lại.
      if (live.reloading !== reloading || this.configChanges.get(realBot(key)) !== changes || this.configChanges.get(b.orgId) !== orgChanges) this.stale.set(key, 0)
    }
    if (this.stale.has(key)) {
      await this.botUpdated(b.id)
      this.skillsChanged(b.spaceId, b.id)
    }
    // Ghi chú đi sau cấu hình: đổi model có thể sang session mới, ghi chú không được rơi vào session cũ.
    if (this.opened.delete(key)) {
      const note = this.o.noteFor?.(key)
      if (note) this.o.hub.send(scopeId, { type: 'session.inject', botId: key, text: note })
      for (const n of this.notes.get(key) ?? []) if (this.o.hub.send(scopeId, { type: 'session.inject', botId: key, text: n.text })) n.delivered?.()
      this.notes.delete(key)
    }
    return { live, scopeId }
  }

  /** Đánh dấu mọi phiên đang mở của bot là chờ cấu hình mới, trước mọi lần đọc DB. Trả số lần đổi để người báo biết dấu nào của mình. */
  private markStale(botId: string): number {
    this.noteChange(botId)
    const change = this.configChanges.get(botId)!
    for (const l of this.live.values()) for (const key of l.ensured) if (realBot(key) === botId) this.stale.set(key, change)
    return change
  }

  /** Mở sẵn runner và session. Không tạo lượt, không gọi model, không xếp hàng, không nhường chỗ, không gia hạn runner đang sống. */
  async prewarm(key: SessionKey): Promise<'started' | 'live' | 'skipped'> {
    const b = await this.loadBot(key)
    if (b.engine === 'agent' || !(await usableChain(this.o.db, b)).length) return 'skipped'
    if (await this.overBudget(b, { userId: await personOfSession(this.o.db, key) })) return 'skipped'
    const scopeId = `space:${b.spaceId}`
    const live = this.live.get(scopeId)
    if (live?.closing) return 'skipped'
    if (live?.ensured.has(key)) return 'live'
    const last = live && { lastActive: live.lastActive, freeAfter: live.freeAfter }
    if (!live && !this.starting.has(scopeId) && !this.slots.tryAcquire(b.spaceId)) return 'skipped'
    try { await this.ensureBot(key, 'background') } catch (e) {
      if (!this.live.has(scopeId) && !this.starting.has(scopeId)) this.slots.release(b.spaceId)
      throw e
    }
    if (!this.hasTurn(key)) {
      if (live && last) Object.assign(live, last)
      else { const opened = this.live.get(scopeId); if (opened) opened.freeAfter = 0 }
      void this.slots.makeRoom()
    }
    return 'started'
  }

  /** Bot đang chạy lượt (ở phiên nào cũng vậy) thì máy của bot được coi là đang dùng. Máy thuộc bot nên dùng bot thật. */
  private async holdTurn(key: SessionKey, runId: string, spaceId: string) {
    let turn = this.turns.get(runId)
    if (turn?.release) return
    // Đăng ký lượt trước khi tra máy: lượt kết thúc trong lúc tra (hay bot chưa có máy) vẫn phải báo được onTurnEnd.
    if (!turn) { turn = { session: key, spaceId }; this.turns.set(runId, turn) }
    // Lượt khách (GĐ 6D) không dùng máy của bot: chỉ đăng ký lượt (để chờ hết lượt, Dừng), không giữ máy.
    if (isGuestSession(key) || !this.o.activity || !this.o.computerIdOf) return
    const id = await this.o.computerIdOf(realBot(key)).catch(() => null)
    // Lượt có thể đã kết thúc trong lúc tra máy, hoặc lần gửi khác của cùng lượt đã giữ máy rồi.
    if (id && !turn.release && this.turns.get(runId) === turn) turn.release = this.o.activity.hold(id, realBot(key), 'turn')
  }

  /**
   * Lượt kết thúc: nhả giữ máy và báo onTurnEnd (nhả màn hình). `session` cho nơi biết phiên mà không có mục lượt:
   * runner mở lại lượt dưới cùng runId sau khi mục đã đóng (cha được con đánh thức, vòng goal) và lượt đó vẫn có thể đã dùng màn hình.
   * Phiên còn lượt khác đang chạy thì chưa báo: lượt kia vẫn có thể đang dùng màn hình.
   */
  private endTurn(runId: string, session?: SessionKey) {
    const t = this.turns.get(runId)
    if (t) {
      this.turns.delete(runId); t.release?.()
      // Space vừa bớt một lượt: xả lại các phiên bị giữ vì trần.
      for (const k of [...this.capped]) { this.capped.delete(k); void this.settled(k) }
    }
    const s = t?.session ?? session
    if (!s || this.hasTurn(s)) return
    this.turnEnded(s)
  }

  /** Phiên còn lượt đã gửi cho runner mà chưa kết thúc. */
  private hasTurn(session: SessionKey) {
    for (const t of this.turns.values()) if (t.session === session) return true
    return false
  }

  /** NC5: người bấm "Đổi AI": bảo bridge bỏ model đang chờ token đầu và sang model kế. true nếu có lời gọi đang chờ để đổi. */
  async skipModel(runId: string): Promise<boolean> {
    const [r] = await this.o.db.select({ spaceId: schema.run.spaceId }).from(schema.run).where(and(eq(schema.run.id, runId), inArray(schema.run.status, ['queued', 'running'])))
    if (!r) return false
    const scopeId = `space:${r.spaceId}`
    const done = this.o.hub.waitFor(scopeId, (m) => m.type === 'model.skip.result' && m.runId === runId, 5_000)
    if (!this.o.hub.send(scopeId, { type: 'model.skip', runId })) { done.catch(() => {}); return false }
    try { return (await done).skipped === true } catch { return false }
  }

  /**
   * Đóng hẳn phiên trong runner (bridge huỷ lượt, chờ agent rảnh, dispose handle) rồi bỏ khỏi `ensured`: lần đánh thức sau phải ensure lại từ đầu.
   * Runner không chạy, đang tắt hay chưa mở phiên này thì không có gì để đóng. Trả false nếu runner báo lỗi hay không trả lời kịp.
   */
  async closeSession(session: SessionKey, ms = 30_000): Promise<boolean> {
    const b = await this.loadBot(session)
    const scopeId = `space:${b.spaceId}`
    const live = this.live.get(scopeId)
    if (!live || live.closing || !live.ensured.has(session)) return true
    const done = this.o.hub.waitFor(scopeId, (m) => (m.type === 'closed' || m.type === 'error') && m.botId === session, ms)
    if (!this.o.hub.send(scopeId, { type: 'session.close', botId: session })) { done.catch(() => {}); return false }
    try {
      const m = await done
      if (m.type === 'error') { console.error(`[supervisor] đóng phiên ${session}:`, String(m.message)); return false }
    } catch (e) { console.error(`[supervisor] đóng phiên ${session}:`, (e as Error).message); return false }
    live.ensured.delete(session)
    this.stale.delete(session)
    this.opened.delete(session)
    this.stopped.delete(session)
    this.steering.delete(session)
    return true
  }

  /**
   * Chờ phiên hết lượt đã gửi cho runner (sau Dừng: runner huỷ lượt rồi báo turn/end) và projector đã ghi xong kết thúc lượt. Trả false nếu hết `ms` mà còn lượt.
   * Mục lượt đóng ngay khi turn/end tới (observe), trước khi projector ghi trạng thái: không chờ projector thì nơi gọi (xoá bot) có thể trả về khi lượt còn `running`.
   */
  async whenNoTurn(session: SessionKey, ms: number): Promise<boolean> {
    const end = Date.now() + ms
    while (this.hasTurn(session)) {
      if (Date.now() > end) return false
      await new Promise((r) => setTimeout(r, 100))
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((r) => { timer = setTimeout(() => r(false), Math.max(0, end - Date.now())) })
    try { return await Promise.race([this.o.projector.idle(session).then(() => true as const), late]) } finally { clearTimeout(timer) }
  }

  /**
   * Con của phiên vừa kết thúc (gọi sau khi projector đã bỏ con khỏi sổ). Chỉ là lưới cho cửa sổ race của Dừng: lời gọi màn hình của con
   * đến runtime sau khi `cancel(stop)` đã nhả sẽ giữ màn hình mà không còn turn/end nào của cha để nhả. Nên chỉ nhả với phiên đã Dừng.
   * Phiên chưa Dừng thì không nhả dù không còn mục lượt: lượt do runner tự mở (cha được con đánh thức, vòng goal) không có mục lượt
   * mà vẫn có thể đang dùng màn hình; nó nhả ở turn/end của chính nó.
   */
  childEnded(session: SessionKey) {
    if (!this.stopped.has(session) || this.hasTurn(session) || this.o.projector.liveSubagentsOfBot(session) > 0) return
    this.turnEnded(session)
  }

  /** Báo một phiên hết lượt; lỗi của nơi nhận không được làm hỏng việc kết thúc lượt (nhiều nơi gọi trong vòng lặp). */
  private turnEnded(session: SessionKey) {
    try { this.o.onTurnEnd?.(session) } catch (e) { console.error(`[supervisor] onTurnEnd ${session}:`, (e as Error).message) }
  }

  /** Runner không còn (chết, bị tắt, tắt runtime): mọi phiên đã mở trong nó hết lượt, dù mục lượt còn hay đã đóng. */
  private sessionsGone(live: Live) { for (const session of live.ensured) { this.stale.delete(session); this.opened.delete(session); this.stopped.delete(session); this.turnEnded(session) } }

  /** Tin hoạt động không đi qua observe (hỏi ngang): runner chưa rảnh, không bị tắt giữa câu trả lời. */
  touch(scopeId: string) { const live = this.live.get(scopeId); if (live) live.lastActive = Date.now() }

  /** Gọi cho mỗi tin từ runner: nhả giữ máy khi lượt kết thúc hoặc lỗi. */
  observe(m: { type: string; botId?: unknown; runId?: unknown; eventType?: unknown; data?: unknown }, scopeId?: string) {
    // Runner vừa gửi tin thì chưa rảnh: con vừa xong (hết con sống, lượt chưa mở lại) không bị tắt trước khi bot nhận kết quả.
    const live = scopeId ? this.live.get(scopeId) : undefined
    if (live) {
      live.lastActive = Date.now()
      if (m.type === 'subagent') live.freeAfter = Date.now() + BUSY_MS
      else if (m.type === 'error' || (m.type === 'event.durable' && m.eventType === 'turn/end')) live.freeAfter = Date.now() + SETTLE_MS
    }
    // Tin của runner mang đúng khoá phiên mà supervisor đã gửi xuống. Khoá sai (runner lỗi) thì ghi log và bỏ phần theo phiên, không ném: observe chạy trong handler tin của hub.
    const session = tryAsSession(m.botId)
    if (typeof m.botId === 'string' && !session) console.error(`[supervisor] tin ${m.type} có khoá phiên sai: ${m.botId}`)
    if (session) {
      const kind = (m.data as { reason?: { kind?: string } } | undefined)?.reason?.kind
      if (m.type === 'renew.skipped') this.renewSkipped.add(session)
      else if (m.type === 'rotated') this.renewSkipped.delete(session)
      else if (m.type === 'event.durable' && m.eventType === 'turn/end') this.renewSkipped.delete(session)
      if (m.type === 'steer.interrupted') this.steering.set(session, Date.now())
      // Lượt nối tiếp đã chạy hoặc lượt kết thúc không phải do huỷ: hết cắt ngang.
      else if (m.type === 'error' || (m.type === 'event.durable' && (m.eventType === 'turn/start' || (m.eventType === 'turn/end' && kind !== 'cancelled' && kind !== 'aborted')))) this.steering.delete(session)
    }
    if (typeof m.runId !== 'string') return
    if (m.type === 'error' || (m.type === 'event.durable' && m.eventType === 'turn/end')) {
      const kind = (m.data as { reason?: { kind?: string } } | undefined)?.reason?.kind
      // Bridge gắn runId của lượt gửi gần nhất vào turn/end, nên lượt huỷ hay lỗi phải đóng mọi mục của phiên, không chỉ mục mang runId đó.
      if (session && (m.type === 'error' || kind === 'cancelled' || kind === 'aborted')) this.endAllTurns(session, m.runId)
      this.endTurn(m.runId, session)
    }
  }

  /** Đóng mọi mục lượt của phiên (nhả giữ máy) mà chưa báo onTurnEnd: nơi gọi tự báo qua endTurn ngay sau đó. */
  private endAllTurns(session: SessionKey, ended: string) {
    for (const [runId, t] of this.turns) if (t.session === session && !t.outlives?.includes(ended)) { this.turns.delete(runId); t.release?.() }
  }

  /**
   * mode 'queue' (lượt routine): không huỷ thẻ đang chờ, không lái lượt đang chạy;
   * bot bận thì đợi trong hàng tới khi lượt hiện tại xong rồi gửi như followup.
   * `wait: false`: trả về ngay khi đã vào hàng. Dành cho nơi chạy trong vòng nghe `onFinish`: việc gọi vòng đó có thể chính là việc hàng đang chờ
   * (lượt lỗi lúc gửi, lượt bị cắt khi tắt runner), chờ gửi ở đó là khoá chết.
   * `front`: đứng đầu hàng. Dành cho lượt đã chạy dở được nối lại: nó cũ hơn mọi lượt đang đợi.
   */
  async prompt(p: PromptInput, { wait = true, front = false, placed }: { wait?: boolean; front?: boolean; placed?: () => void } = {}): Promise<void> {
    // `send` ghi "đang gửi" ngay khi gọi, nên lượt xếp hàng tới sau không chạy vượt.
    if (p.mode !== 'queue') { const sent = this.send(p); placed?.(); await sent; return }
    // Bot chạy bằng CLI không có lịch việc và việc giao tự động: lúc đó không có ai ngồi duyệt lệnh.
    if ((await this.loadBot(p.botId)).engine === 'agent') { await this.failRun(p.runId, 'Bot chạy bằng CLI chưa nhận việc tự động.'); return }
    const q = this.waiting.get(p.botId) ?? []
    if (front) q.unshift(p)
    else q.push(p)
    this.queuedAt.set(p.runId, Date.now())
    this.waiting.set(p.botId, q)
    const done = this.settled(p.botId)
    placed?.()
    if (wait) await done
  }

  /** Một lượt của phiên vừa kết thúc: phiên rảnh thì gửi lượt kế trong hàng. */
  settled(session: SessionKey): Promise<void> {
    // Một lượt vừa xong có thể làm runner của nó rảnh: space đang chờ chỗ được nhường ngay, không đợi sweep.
    void this.slots.makeRoom()
    const next = (this.lanes.get(session) ?? Promise.resolve()).then(() => this.drain(session)).catch((e) => console.error(`hàng lượt ${session}:`, (e as Error).message))
    this.lanes.set(session, next)
    return next
  }

  /** NC17: anh bấm "Phiên mới": viết ghi chú bàn giao rồi gửi `session.renew` cho bridge. Ném BUSY khi phiên còn lượt chạy. */
  /** Phiên đang viết ghi chú rồi gửi `session.renew`: tin gửi trong lúc đó chờ xong để vào phiên mới. Giá trị không bao giờ lỗi. */
  private renewing = new Map<SessionKey, Promise<void>>()
  /** Phiên có lượt vừa bị đánh lỗi vì quá giờ, lệnh huỷ chưa xong: tin mới chờ, không bị huỷ theo. */
  private cancelling = new Map<SessionKey, Promise<void>>()
  /**
   * Đã gửi `session.renew` cho phiên ở segment N, giữ 60 giây. Segment đổi sang N+1 (rotated) thì marker tự hết hiệu lực với tin: chỉ còn chặn bấm lại khi phiên mới chưa có lượt nào.
   * Bấm lại lúc chờ rotated không làm gì, tin tới sau cũng không quyết định đổi phiên lại.
   */
  private renewAsked = new Map<SessionKey, { segment: number; at: number }>()
  /** Bridge báo bỏ qua renew (goal đang chạy): không quyết định idle/full nữa cho tới khi một lượt của phiên kết thúc. */
  private renewSkipped = new Set<SessionKey>()
  /** Tin người dùng đang quyết định đổi phiên và viết ghi chú bàn giao: tin lái (steer) của phiên chờ nó gửi xong, kẻo tới bridge trước. */
  private followups = new Map<SessionKey, Promise<void>>()

  private renewWasAsked(session: SessionKey, segment: number) {
    const r = this.renewAsked.get(session)
    return !!r && r.segment === segment && Date.now() - r.at < 60_000
  }

  async newSession(session: SessionKey): Promise<void> {
    const pc = await privateChatOf(this.o.db, session)
    if (!pc) throw new Error('NOT_PRIVATE')
    const [busy] = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(await this.runScope(session), inArray(schema.run.status, ['queued', 'running']))).limit(1)
    if (busy || this.userBusy(session)) throw new Error('BUSY')
    const row = await this.o.db.transaction((tx) => currentChatSession(tx, { threadId: pc.threadId, segment: pc.segment, now: new Date() }))
    // Phiên vừa mở, chưa có lượt nào: bấm lần nữa không làm gì. Riêng phiên mở vì đổi model ('route') vẫn cho mở phiên mới.
    if (!row.lastTurnAt && row.reason !== 'first' && row.reason !== 'route') return
    // Thread chưa có tin nào của người (spec 5.1): không có gì để chia.
    if (!row.lastTurnAt && row.reason === 'first') {
      const [u] = await this.o.db.select({ id: schema.message.id }).from(schema.message).where(and(eq(schema.message.threadId, pc.threadId), eq(schema.message.role, 'user'))).limit(1)
      if (!u) return
    }
    const asked = this.renewAsked.get(session)
    if (this.renewing.has(session) || this.renewWasAsked(session, pc.segment) || (asked && asked.segment + 1 === pc.segment && !row.lastTurnAt && Date.now() - asked.at < 60_000)) return
    const run = (async () => {
      const handoff = await this.handoffFor(session, pc.threadId, row.startedAt, null)
      const { scopeId } = await this.ensureBot(session)
      if (!this.o.hub.send(scopeId, { type: 'session.renew', botId: session, reason: 'user', handoff })) throw new Error('runner không còn kết nối')
      this.renewAsked.set(session, { segment: pc.segment, at: Date.now() })
    })()
    const waiter = run.then(() => {}, () => {})
    this.renewing.set(session, waiter)
    try { await run } finally { if (this.renewing.get(session) === waiter) this.renewing.delete(session) }
  }

  /**
   * NC23a: rẽ nhánh từ một câu trả lời của bot: phiên mới, ngữ cảnh dừng ở tin đó. Ném NOT_PRIVATE | BUSY | NOT_FOUND.
   * Luôn mở phiên mới (không qua kiểm "phiên vừa mở chưa có lượt" của newSession).
   */
  async fork(session: SessionKey, p: { messageId: string }): Promise<void> {
    const pc = await privateChatOf(this.o.db, session)
    if (!pc) throw new Error('NOT_PRIVATE')
    const [busy] = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(await this.runScope(session), inArray(schema.run.status, ['queued', 'running']))).limit(1)
    if (busy || this.userBusy(session)) throw new Error('BUSY')
    // Tin phải có thật, thuộc thread và là của bot. Thread có từ trước NC17 có thể chưa có dòng phiên nào chứa tin: đọc từ đầu thread (since = epoch).
    const found = await this.o.db.transaction(async (tx) => {
      const [m] = await tx.select({ role: schema.message.role, seq: schema.message.seq, createdAt: schema.message.createdAt }).from(schema.message).where(and(eq(schema.message.id, p.messageId), eq(schema.message.threadId, pc.threadId)))
      if (m?.role !== 'bot') return null
      const sess = await sessionOfMessage(tx, { threadId: pc.threadId, messageId: p.messageId })
      return { m, since: sess?.startedAt ?? new Date(0), picked: await readMessage(tx, this.o.master, p.messageId) }
    })
    if (!found?.picked) throw new Error('NOT_FOUND')
    const { picked, since } = found
    const at = { seq: found.m.seq, createdAt: found.m.createdAt }
    const forkAnswer = picked.blocks.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n').slice(0, 6000)
    if (this.renewing.has(session) || this.renewWasAsked(session, pc.segment)) throw new Error('BUSY')
    const run = (async () => {
      const handoff = await this.handoffFor(session, pc.threadId, since, null, at.seq)
      const fallback = await this.o.db.transaction((tx) => messagesTextUpTo(tx, this.o.master, { threadId: pc.threadId, upToSeq: at.seq - 1, limit: 10, maxChars: 6000 }))
      const { scopeId } = await this.ensureBot(session)
      if (!this.o.hub.send(scopeId, { type: 'session.renew', botId: session, reason: 'fork', handoff, fallback, forkAnswer, forkMessageId: p.messageId, forkAt: at.createdAt.toISOString() })) throw new Error('runner không còn kết nối')
      this.renewAsked.set(session, { segment: pc.segment, at: Date.now() })
    })()
    const waiter = run.then(() => {}, () => {})
    this.renewing.set(session, waiter)
    try { await run } finally { if (this.renewing.get(session) === waiter) this.renewing.delete(session) }
  }

  private async handoffFor(session: SessionKey, threadId: string, since: Date, runId: string | null, upToSeq?: number): Promise<string[] | null> {
    return writeHandoff({ db: this.o.db, master: this.o.master, fetch: this.o.modelFetch, deepseekHosts: this.o.deepseekHosts, signal: this.o.signal }, { botId: realBot(session), threadId, since, runId, ...(upToSeq === undefined ? {} : { upToSeq }) })
      .catch((e: unknown) => { console.warn(`[handoff] ${session}:`, (e as Error).message); return null })
  }

  /** Phiên có tin người dùng đang gửi hoặc đang bị lái cắt ngang thì chưa rảnh, dù DB không còn run chạy. */
  private userBusy(session: SessionKey) {
    const at = this.steering.get(session)
    if (at !== undefined && Date.now() - at > this.o.turnTimeoutMs) this.steering.delete(session)
    return (this.userSending.get(session) ?? 0) > 0 || this.steering.has(session)
  }

  private async drain(session: SessionKey) {
    const q = this.waiting.get(session)
    const p = q?.[0]
    // Phiên đang huỷ lượt quá giờ: lượt trong hàng ở lại hàng (sweep xả sau khi huỷ xong). Chờ ở đây sẽ khoá chết, vì chính việc đánh lỗi lượt đó có thể đang chờ ta.
    if (!p || this.stopping || this.userBusy(session) || this.cancelling.has(session)) return
    const busy = await this.o.db.select({ id: schema.run.id, status: schema.run.status, endReason: schema.run.endReason }).from(schema.run)
      .where(and(await this.runScope(session), inArray(schema.run.status, ['queued', 'running']), ne(schema.run.id, p.runId)))
    // Người đã bấm Dừng mà lệnh chưa tới đây (API gọi hỏng): dừng bây giờ, không để lượt trong hàng đợi lượt cũ chạy hết.
    const unstopped = busy.filter((r) => r.endReason === STOPPED && !this.o.projector.isCancelRequested(r.id)).map((r) => r.id)
    if (unstopped.length) void this.cancel(session, { stop: true, runIds: unstopped }).catch((e) => console.error(`[supervisor] dừng lại ${session}:`, (e as Error).message))
    if (busy.length || !(await this.runnerFor(session, p.runId))) return
    // Hàng có thể đã đổi trong lúc tra (khởi động xong đưa lượt cũ lên đầu, bỏ hàng): nơi đổi tự gọi lại `settled`.
    const now = this.waiting.get(session)
    if (now?.[0] !== p) return
    now.shift()
    if (!now.length) this.waiting.delete(session)
    await this.o.db.update(schema.run).set({ status: 'queued' }).where(and(eq(schema.run.id, p.runId), eq(schema.run.status, 'waiting')))
    let fresh: string | undefined
    try { const r = await p.onStart?.(); fresh = typeof r === 'string' ? r : undefined } catch (e) {
      // Lượt đã rời hàng và đánh queued: đóng nó, nếu không phiên kẹt mãi. failRun gọi lại drain cho lượt sau.
      this.endTurn(p.runId)
      await this.failRun(p.runId, (e as Error).message)
      return
    }
    // Lượt bị huỷ hay bị đánh lỗi khi còn trong hàng: không gửi gì, kể cả chuỗi rỗng. Không có turn/end nào gọi lại hàng nên tự xả lượt kế để lượt mới không đợi tới kỳ quét.
    if (await this.runEnded(p.runId)) {
      this.endTurn(p.runId)
      if (this.waiting.has(session)) void this.settled(session)
      return
    }
    // Kiểm lại ngay trước khi gửi: tin người dùng chen vào lúc chuẩn bị thì trả lượt routine về đầu hàng.
    const { onStart: _started, ...rest } = p
    const input = typeof fresh === 'string' ? { ...rest, text: fresh } : rest
    const sent = await this.send({ ...input, mode: 'followup' }, { keepCards: true, guard: () => !this.userBusy(session) })
    if (sent) { this.queuedAt.delete(p.runId); return }
    await this.o.db.update(schema.run).set({ status: 'waiting' }).where(and(eq(schema.run.id, p.runId), eq(schema.run.status, 'queued')))
    this.endTurn(p.runId)
    // onStart đã chạy, trả về hàng thì không chạy lại.
    this.waiting.set(session, [input, ...(this.waiting.get(session) ?? [])])
  }

  /**
   * Space có runner, hoặc mở được ngay. Không thì xếp hàng chờ chỗ và trả false: lượt ở lại hàng của phiên (`waiting`, bấm Dừng được),
   * có chỗ mới xả. Chờ chỗ ngay trong hàng sẽ giữ cả sweep, lịch và bước khởi động đang đợi hàng này.
   */
  private async runnerFor(session: SessionKey, runId: string): Promise<boolean> {
    const { spaceId } = await this.loadBot(session)
    const scopeId = `space:${spaceId}`
    await this.live.get(scopeId)?.closing?.catch(() => {})
    if (this.live.has(scopeId) || this.slots.open(spaceId)) return true
    void this.slots.acquire(spaceId, await this.priorityOf(runId)).then(async () => {
      await this.settled(session)
      // Lượt đã bị Dừng hay phiên đang bận: không ai mở runner thì trả chỗ.
      if (!this.live.has(scopeId) && !this.starting.has(scopeId)) this.slots.release(spaceId)
    }).catch(() => { /* runtime đang tắt */ })
    return false
  }

  /** Bỏ mọi lượt `queue` còn trong hàng của phiên (xoá hẳn bot): lượt trong DB do người gọi huỷ. Trả số lượt đã bỏ. */
  dropQueue(session: SessionKey): number {
    const n = this.waiting.get(session)?.length ?? 0
    this.waiting.delete(session)
    return n
  }

  /** Số lượt đang chờ trong hàng của phiên. */
  waitingOf(session: SessionKey) { return this.waiting.get(session)?.length ?? 0 }

  /** Phiên `<bot>+<thread>` mà dòng lượt đã mất (cuộc đã bị xoá): coi như huỷ, không gửi chữ xuống runner. */
  private async runCancelled(runId: string, session?: SessionKey) {
    const [r] = await this.o.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId))
    return r ? r.status === 'cancelled' : !!session && !!personThreadOf(session)
  }

  /** Lượt trong hàng đã kết thúc trước khi gửi: bị huỷ, hoặc API đánh lỗi vì không đánh thức được. */
  private async runEnded(runId: string) {
    const [r] = await this.o.db.select({ status: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId))
    return r?.status === 'cancelled' || r?.status === 'failed'
  }

  /**
   * NC15b: kiểm trần trước khi gửi lượt xuống runner, để không khởi động runner chỉ để nhận 402.
   * Chỉ khi model đầu chuỗi dùng khoá API: khoá gói (ChatGPT...) không bao giờ bị chặn theo trần.
   */
  private async overBudget(b: typeof schema.bot.$inferSelect, who: { runId: string } | { userId: string }): Promise<boolean> {
    const [head] = await readChain(this.o.db, b.id)
    if (!head?.credentialId) return false
    const [cred] = await this.o.db.select({ authKind: schema.modelCredential.authKind }).from(schema.modelCredential).where(eq(schema.modelCredential.id, head.credentialId))
    if (cred?.authKind !== 'api_key') return false
    const userId = 'userId' in who ? who.userId : await usagePerson(this.o.db, { botId: b.id, runId: who.runId })
    const v = await checkBudget(this.o.db, { orgId: b.orgId, botId: b.id, userId, model: `${head.credentialId}/${head.modelId}` })
    return !v.ok
  }

  private turnsOf(spaceId: string, except: string) {
    return [...this.turns].filter(([id, t]) => id !== except && t.spaceId === spaceId).map(([id]) => id)
  }

  /** Space đã đủ lượt: lượt đang chờ thẻ không tính. */
  private async roomBesideCards(spaceId: string, runId: string): Promise<boolean> {
    const cards = await this.o.db.transaction((tx) => waitingCardsOfRuns(tx, this.o.master, spaceId, this.turnsOf(spaceId, runId)))
    const onCard = new Set(cards.map((c) => c.runId))
    return this.turnsOf(spaceId, runId).filter((id) => !onCard.has(id)).length < fairTurns(this.slots.contended)
  }

  private async priorityOf(runId: string): Promise<Priority> {
    const [r] = await this.o.db.select({ trigger: schema.run.trigger }).from(schema.run).where(eq(schema.run.id, runId))
    return r && BACKGROUND_TRIGGERS.has(r.trigger) ? 'background' : 'person'
  }

  private async hasBudgetPark(threadId: string, botId: string): Promise<boolean> {
    const [r] = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(eq(schema.run.threadId, threadId), eq(schema.run.botId, botId), inArray(schema.run.parkReason, [...SWEPT_REASONS]), inArray(schema.run.status, ['parked', 'waiting']))).limit(1)
    return !!r
  }

  /** Trả false nếu chưa gửi (guard chặn hay space chạm trần lượt); lỗi thì đánh lỗi lượt. */
  private async send(p: PromptInput, o: { keepCards?: boolean; guard?: () => boolean } = {}): Promise<boolean> {
    const user = !o.guard
    /** Lời không được giao: không có turn/end nào gọi lại hàng, nên tự xả lượt kế, sau khi phiên hết "đang gửi". */
    let dropped = false
    const drop = async () => { dropped = true; await this.dropPrompt(p) }
    if (user) this.userSending.set(p.botId, (this.userSending.get(p.botId) ?? 0) + 1)
    try {
      // Phiên đang viết ghi chú cho "Phiên mới": chờ xong để tin vào phiên mới.
      await this.renewing.get(p.botId)
      await this.cancelling.get(p.botId)
      if (p.mode === 'steer') await this.followups.get(p.botId)
      // Lái ở phiên nhóm: thẻ đỗ của phiên thuộc lượt khác, có khi của người khác, nên giữ.
      if (!o.keepCards) await (p.mode === 'steer' && isGroupSession(p.botId) ? this.o.cancelCards?.(p.botId, 'new-message', { keepParked: true }) : this.o.cancelCards?.(p.botId, 'new-message'))
      if (p.mode !== 'steer' && this.o.beforeSend) {
        const text = await this.o.beforeSend(p.runId, p.text)
        if (text === null) {
          this.endTurn(p.runId)
          await this.o.projector.cancelRun(p.runId, 'Việc đã hẹn không còn cần làm.')
          dropped = true
          return true
        }
        p = { ...p, text }
      }
      const seen = this.carried.get(p.runId)
      if (o.guard && this.o.steeredText) {
        await this.carrying.get(p.runId)
        const said = await this.o.steeredText(p.runId)
        if (said) p = { ...p, text: said.text, files: said.files, saved: { ids: said.savedIds } }
      }
      const b = await this.loadBot(p.botId)
      const onAgent = b.engine === 'agent'
      // CLI giữ một phiên cho mỗi bot trên máy của chủ bot: không có phiên nhóm.
      if (onAgent && isGroupSession(p.botId)) throw new Error('Bot chạy bằng CLI trên máy chưa dùng được trong nhóm.')
      // Lượt khách (GĐ 6D) không bao giờ chạy trên CLI: không có người duyệt lệnh, không giới hạn được tool.
      if (onAgent && isGuestSession(p.botId)) throw new Error('AGENT_ENGINE')
      // Trò chuyện mật không đi qua CLI: không giới hạn được tool và model của nó.
      if (onAgent && await isSealedSession(this.o.db, p.botId)) throw new Error('Bot chạy bằng CLI trên máy chưa dùng được trong trò chuyện mật.')
      // Trần lượt của space. Giữa lúc đếm và lúc đăng ký lượt (holdTurn) không có await ở đường thường.
      if (!onAgent && p.mode !== 'steer' && this.turnsOf(b.spaceId, p.runId).length >= fairTurns(this.slots.contended) && !(await this.roomBesideCards(b.spaceId, p.runId))) {
        if (o.guard) { this.capped.add(p.botId); return false }
        await this.o.db.update(schema.run).set({ status: 'waiting' }).where(and(eq(schema.run.id, p.runId), eq(schema.run.status, 'queued')))
        this.waiting.set(p.botId, [...(this.waiting.get(p.botId) ?? []), p])
        // Đánh dấu sau khi đã vào hàng, rồi thử lại một lần: lượt khác có thể vừa xong trong lúc ta đếm.
        this.capped.add(p.botId)
        void this.settled(p.botId)
        return true
      }
      if (!onAgent) await this.holdTurn(p.botId, p.runId, b.spaceId)
      // Nhắn chen (steer) vào lượt đang chạy thì không kiểm: lượt vẫn chạy trong runner, gateway chặn lời gọi model kế tiếp.
      if (!onAgent && p.mode !== 'steer') {
        // Không kiểm được (DB hỏng) thì vẫn chặn, nhưng không lộ lỗi DB ra lượt.
        const over = await this.overBudget(b, { runId: p.runId }).catch((e) => {
          console.error(`[supervisor] không kiểm được trần chi tiêu cho lượt ${p.runId}:`, (e as Error).message)
          throw new Error('Không kiểm được trần chi tiêu, thử lại sau.')
        })
        if (over) {
          // Đỗ là ghi đè lời đã lưu: tin nhắn chen vừa tới thì trả về hàng để đọc lại đã.
          if (o.guard) { await this.carrying.get(p.runId); if (this.carried.get(p.runId) !== seen) return false }
          // GĐ 3: đỗ với lời gốc; hàng đợi của phiên chạy tiếp lượt sau.
          if (await this.o.projector.parkForBudget(p.botId, p.runId, { text: p.text, ...(p.files?.length ? { files: p.files } : {}), ...(p.toolset ? { toolset: p.toolset } : {}), ...(p.resume ? { resume: p.resume } : {}) })) {
            this.endTurn(p.runId)
            return true
          }
          await this.o.projector.budgetStop(p.botId, p.runId)
          throw new Error('Chạm trần chi tiêu')
        }
      }
      // Lái (steer) thuộc lượt đang chạy trong runner cũ nên không tính là chờ runner mới.
      if (!onAgent && p.mode !== 'steer') this.awaitingRunner.add(p.runId)
      const scopeId = onAgent ? null : (await this.ensureBot(p.botId, await this.priorityOf(p.runId)).finally(() => this.awaitingRunner.delete(p.runId))).scopeId
      const write = onAgent && b.agentComputerId && this.o.writeToAgentMachine ? (rel: string, f: ChunkedFile, signal?: AbortSignal) => this.o.writeToAgentMachine!(b.agentComputerId!, b.id, rel, f, signal) : undefined
      const up = p.files?.length ? await this.saveUploads(realBot(p.botId), p.files, write, () => this.mustNotReceive(p, !!o.guard)) : { paths: [], images: [], failed: [] }
      const note = [up.paths.length ? `\n\n[Tệp đính kèm đã lưu trong máy của bạn: ${up.paths.join(', ')}]` : '', ...up.failed.map((l) => `\n${l}`)].join('')
      const raw = `${p.text}${note}`.trim() || (up.images.length ? 'Xem ảnh đính kèm.' : '')
      const text = this.o.redactUser ? await this.o.redactUser(realBot(p.botId), raw) : raw
      if (o.guard && !o.guard()) return false
      // Người dùng bấm Dừng lúc runner còn đang khởi động: API đã đánh cancelled hay đánh dấu Dừng. Gửi prompt thì bridge xoá cờ dừng và bot vẫn chạy.
      if (await this.mustNotReceive(p, !!o.guard)) { await drop(); return true }
      if (onAgent) {
        if (!this.o.agents) throw new Error('runtime chưa bật CLI')
        await this.o.agents.send({ botId: realBot(p.botId), runId: p.runId, text, images: up.images })
        return true
      }
      // NC17: tin của người vào phiên chat riêng: phiên nghỉ ≥ 6 giờ hay lượt trước ≥ 60% cửa sổ thì sang phiên mới, kèm ghi chú bàn giao.
      let renew: { reason: 'idle' | 'full'; handoff: string[] | null } | undefined
      // Nối lại lượt đỗ vì tiền phải ở đúng phiên cũ: sang phiên mới là mất việc đang dở.
      if (user && p.mode === 'followup' && !p.resume && !this.renewing.has(p.botId) && !this.renewSkipped.has(p.botId)) {
        const pc = await privateChatOf(this.o.db, p.botId)
        // Còn lượt đỗ vì tiền ở chat này thì giữ nguyên phiên, kẻo lượt đó không chạy tiếp được (spec 7.2).
        if (pc && !this.renewWasAsked(p.botId, pc.segment) && !(await this.hasBudgetPark(pc.threadId, realBot(p.botId)))) {
          const row = await this.o.db.transaction((tx) => currentChatSession(tx, { threadId: pc.threadId, segment: pc.segment, now: new Date() }))
          const reason = decideRenew(row, new Date())
          if (reason) {
            let done!: () => void
            this.followups.set(p.botId, new Promise<void>((r) => { done = r }))
            try {
              renew = { reason, handoff: await this.handoffFor(p.botId, pc.threadId, row.startedAt, p.runId) }
              // Người dùng bấm Dừng trong lúc viết ghi chú: không gửi prompt (bridge sẽ xoá cờ dừng và chạy lượt đã huỷ).
              if (await this.runCancelled(p.runId, p.botId)) { this.endTurn(p.runId); dropped = true; return true }
            } finally { this.followups.delete(p.botId); done() }
          }
        }
      }
      // Lượt đã dừng mà runner còn giữ (lệnh dừng chưa tới): bridge phải huỷ xong nó rồi mới nhận lượt mới.
      const stale = p.mode === 'steer' ? [] : await this.stoppedTurns(p.botId, p.runId)
      // Kiểm lần cuối: Dừng có thể tới trong lúc chờ ở trên.
      if (await this.mustNotReceive(p, !!o.guard)) { await drop(); return true }
      // Tin nhắn chen vừa được ghi sau lúc đọc lời ở trên: trả về hàng để đọc lại. Từ đây tới `sent` không có await nào.
      if (o.guard) {
        while (this.carrying.has(p.runId)) await this.carrying.get(p.runId)
        if (this.carried.get(p.runId) !== seen) return false
        this.carried.delete(p.runId)
      }
      // Tin lái đã ghi ở DB mà runner của lượt đã mất trong lúc chờ: lượt nối lại mang tin đó, gửi nữa là gửi đôi.
      const via = p.saved?.via
      if (via && (this.live.get(scopeId!) !== via || !this.o.hub.connected(scopeId!))) { void this.settled(p.botId); return true }
      // Lệnh dừng có thể vừa tới trong lúc chờ tin chen.
      if (this.o.projector.isCancelRequested(p.runId)) { await drop(); return true }
      // Prompt mới mở lại phiên đã Dừng (bridge xoá bot.stopped ở prompt): hết dấu Dừng của phiên.
      this.stopped.delete(p.botId)
      if (!this.o.hub.send(scopeId!, { type: 'session.prompt', botId: p.botId, runId: p.runId, mode: p.mode, text, images: up.images, ...(renew ? { renew } : {}), ...(p.toolset ? { toolset: p.toolset } : {}), ...(p.resume ? { requireSession: p.resume } : {}), ...(p.saved ? { savedIds: p.saved.ids } : {}), ...(stale.length ? { stopFirst: true } : {}) })) throw new Error('runner không còn kết nối')
      const turn = this.turns.get(p.runId)
      if (turn) { turn.sent = true; if (stale.length) turn.outlives = stale }
      if (o.guard && p.saved) this.o.steeredSent?.(p.runId)
    } catch (e) {
      this.endTurn(p.runId)
      // Đang tắt: lượt chưa tới runner, để nguyên cho lần khởi động sau gửi lại.
      if (!this.stopping) await this.failRun(p.runId, (e as Error).message)
    } finally {
      if (user) {
        const n = (this.userSending.get(p.botId) ?? 1) - 1
        if (n > 0) this.userSending.set(p.botId, n); else this.userSending.delete(p.botId)
      }
      if (dropped) void this.settled(p.botId)
    }
    return true
  }

  /** Lượt khác của phiên đã gửi cho runner, chưa báo kết thúc, mà đã bị huỷ hay bị bảo dừng ở DB. */
  private async stoppedTurns(session: SessionKey, except: string): Promise<string[]> {
    const ids = [...this.turns].filter(([id, t]) => id !== except && t.session === session && t.sent).map(([id]) => id)
    if (!ids.length) return []
    const rows = await this.o.db.select({ id: schema.run.id }).from(schema.run).where(and(inArray(schema.run.id, ids), or(eq(schema.run.status, 'cancelled'), eq(schema.run.endReason, STOPPED))))
    return rows.map((r) => r.id)
  }

  /**
   * Lượt đã huỷ hay đã bị bảo dừng thì không nhận gì nữa. Lái lượt đang chạy hay đánh thức lượt đã xong vẫn gửi bình thường dù run không còn queued.
   * Lượt từ hàng (`queued`) chưa gửi gì nên lượt đã lỗi cũng không gửi.
   */
  private async mustNotReceive(p: PromptInput, queued: boolean): Promise<boolean> {
    if (await (queued ? this.runEnded(p.runId) : this.runCancelled(p.runId, p.botId))) return true
    const [r] = await this.o.db.select({ endReason: schema.run.endReason }).from(schema.run).where(eq(schema.run.id, p.runId))
    return r?.endReason === STOPPED || this.o.projector.isCancelRequested(p.runId)
  }

  /** Bỏ lời không được giao. Lượt đang chạy trong runner tự đóng ở turn/end của nó; lượt mới chưa kết thúc ở DB thì đóng ở đây. */
  private async dropPrompt(p: PromptInput) {
    if (p.mode === 'steer') { if (!this.turns.get(p.runId)?.sent) this.endTurn(p.runId); return }
    await this.o.projector.cancelRun(p.runId)
    this.endTurn(p.runId)
  }

  /**
   * Tệp đính kèm: ghi vào uploads/ trong máy của bot (bot đọc bằng tool máy tính; máy thuộc bot nên nhận bot thật);
   * ảnh nhỏ còn được gửi kèm tin để model có thị giác nhìn thẳng.
   */
  private async saveUploads(botId: string, files: Array<{ id: string; name: string }>, write?: (rel: string, file: ChunkedFile, signal?: AbortSignal) => Promise<void>, stopped?: () => Promise<boolean>): Promise<{ paths: string[]; images: Array<{ data: string; mediaType: string }>; failed: string[] }> {
    const paths: string[] = [], failed: string[] = []
    const images: Array<{ data: string; mediaType: string }> = []
    // Lỗi của máy là câu viết cho người đọc; lỗi khác (DB, giải mã) không đưa cho model.
    const lost = (name: string, e: unknown) => {
      if (!(e instanceof HandError)) console.warn(`[tệp] chép vào máy lỗi (${(e as Error).name})`)
      failed.push(`[Tệp ${name} chưa lưu được vào máy: ${e instanceof HandError ? e.message : 'lỗi khi chép tệp, thử lại sau'}]`)
    }
    // Huỷ khi người dùng bấm Dừng (hỏi lại trước mỗi mảnh) hoặc runtime tắt.
    const halt = new AbortController()
    const signal = this.o.signal ? AbortSignal.any([this.o.signal, halt.signal]) : halt.signal
    async function* untilStopped(src: AsyncIterable<Buffer>) {
      for await (const c of src) {
        if (await stopped?.()) halt.abort()
        if (signal.aborted) throw new HandError('CANCELLED', 'đã dừng')
        yield c
      }
    }
    for (const f of files) {
      if (signal.aborted) break
      try {
        const got = await openFile((fn) => this.o.db.transaction(fn), this.o.master, f.id)
        if (!got) { failed.push(`[Tệp ${f.name} chưa lưu được vào máy: tệp đã bị xoá]`); continue }
        const { id, name, mime, size } = got.meta
        const safe = name.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80)
        const rel = `uploads/${id.slice(0, 8)}-${safe}`
        // Chỉ ảnh nhỏ mới đọc cả tệp vào bộ nhớ.
        if (/^image\/(png|jpeg|webp|gif)$/.test(mime) && size <= 5 * 1024 * 1024 && images.length < 4) {
          const parts: Buffer[] = []
          for await (const c of got.read()) parts.push(c)
          images.push({ data: Buffer.concat(parts).toString('base64'), mediaType: mime })
        }
        const writer = write ?? (this.o.writeToMachine ? (r: string, x: ChunkedFile, s?: AbortSignal) => this.o.writeToMachine!(botId, r, x, s) : undefined)
        if (!writer) continue
        // Máy không sẵn sàng: ảnh vẫn đi kèm tin, bot được báo là thiếu tệp.
        await writer(rel, { size, chunks: untilStopped(got.read()) }, signal)
        paths.push(rel)
      } catch (e) { lost(f.name, e) }
    }
    return { paths, images, failed }
  }

  /**
   * Huỷ lượt của phiên. `stop` là người dùng bấm Dừng: huỷ cả mọi con, phiên không chạy gì nữa cho tới lượt mới, thẻ mồ côi thành lỗi.
   * Không có cờ (quá giờ): chỉ huỷ agent chính, con vẫn chạy.
   * Chỉ đụng lượt của đúng phiên: Dừng ở nhóm không huỷ lượt riêng của cùng bot, Dừng ở thread của một người không huỷ lượt của người khác.
   * `all` với khoá chủ bot `<bot>`: phạm vi cả bot (lưu trữ, xoá bot), dừng luôn mọi phiên riêng của người khác. Không có `all` thì chủ bot Dừng chỉ dừng thread của mình.
   */
  async cancel(session: SessionKey, o: { stop?: boolean; all?: boolean; only?: string; /** Mốc của lần Dừng: chỉ dừng các lượt này, không có thì mọi lượt. */ runIds?: string[] } = {}): Promise<{ liveSubagents: number; failedStale: number }> {
    const r = await this.cancelSession(session, o)
    if (!o.all || isGroupSession(session) || personThreadOf(session) || isGuestSession(session)) return r
    for (const k of this.privateSessionsOf(realBot(session))) {
      if (k === session) continue
      const x = await this.cancelSession(k, o)
      r.liveSubagents += x.liveSubagents; r.failedStale += x.failedStale
    }
    return r
  }

  holds(runId: string): boolean { return this.turns.has(runId) }

  /** Khoá phiên đang giữ lượt này. Bot vừa đổi chủ thì khác với khoá suy từ thread. */
  sessionHolding(runId: string): SessionKey | undefined { return this.turns.get(runId)?.session }

  /** Mọi khoá phiên không phải nhóm của bot mà supervisor đang giữ: `<bot>`, các `<bot>+<thread>` và phiên khách `<bot>!<thread>` đang mở, đang chờ hay có hàng lượt. */
  privateSessionsOf(botId: string): SessionKey[] {
    const keys = new Set<SessionKey>([privateSession(botId)])
    const mine = (k: SessionKey) => realBot(k) === botId && !!(personThreadOf(k) ?? guestThreadOf(k))
    for (const l of this.live.values()) for (const k of l.ensured) if (mine(k)) keys.add(k)
    for (const k of [...this.waiting.keys(), ...this.lanes.keys()]) if (mine(k)) keys.add(k)
    for (const t of this.turns.values()) if (mine(t.session)) keys.add(t.session)
    return [...keys]
  }

  private async cancelSession(session: SessionKey, o: { stop?: boolean; only?: string; runIds?: string[] }): Promise<{ liveSubagents: number; failedStale: number }> {
    const hadTurn = new Set(this.turns.keys())
    const covered = (id: string) => !o.runIds || o.runIds.includes(id)
    const b = await this.loadBot(session)
    // Ghi ở DB trước mọi việc khác: runtime chết trước khi dừng xong thì lần khởi động sau vẫn biết lượt đã bị Dừng.
    if (o.stop) { const threadId = await threadOfKey(this.o.db, session); await this.o.db.transaction((tx) => markRunStopped(tx, { threadId, botId: realBot(session), ...(o.runIds ? { runIds: o.runIds } : {}) })).catch((e) => console.error(`[supervisor] ghi dấu Dừng của ${session}:`, (e as Error).message)) }
    const running = await this.o.db.select({ id: schema.run.id, status: schema.run.status, parkedMs: schema.run.parkedMs }).from(schema.run).where(await this.runScope(session))
    const active = new Set(running.filter((r) => r.status === 'running' || r.status === 'queued').map((r) => r.id))
    // `only`: quá giờ chỉ huỷ đúng lượt treo; lượt mới tạo trong lúc đó không bị đánh dấu huỷ theo.
    // Dừng: cả lượt đỗ hay đang chờ được đánh dấu ngay, vì người bấm duyệt có thể đưa nó sang chạy giữa các bước dưới.
    const doomed = o.stop ? running.filter((r) => ['queued', 'running', 'parked'].includes(r.status) || (r.status === 'waiting' && (!!o.runIds || r.parkedMs > 0))).map((r) => r.id) : [...active]
    for (const id of doomed) if (covered(id) && (!o.only || id === o.only)) this.o.projector.markCancelRequested(id)
    // Thẻ của lượt đang mở tạo sau mốc dừng không bị bỏ. Lượt đã xong không tính: thẻ của con nó để lại vẫn phải bỏ.
    const keep = new Set(o.runIds ? running.filter((r) => !covered(r.id) && ['waiting', 'queued', 'running', 'parked'].includes(r.status)).map((r) => r.id) : [])
    await (o.only ? this.o.cancelCards?.(session, 'stopped', { keepParked: true }) : this.o.cancelCards?.(session, 'stopped', ...(keep.size ? [{ keep }] : [])))
    // Lượt từng đỗ được duyệt đang chờ phiên rảnh: không còn gì chạy để huỷ, đóng ở đây để nó không chạy sau khi đã Dừng.
    if (o.stop) {
      const resumed = await this.o.db.select({ id: schema.run.id }).from(schema.run).where(and(await this.runScope(session), eq(schema.run.status, 'waiting'), gt(schema.run.parkedMs, 0)))
      for (const r of resumed) if (covered(r.id)) await this.o.projector.cancelRun(r.id)
    }
    this.steering.delete(session)
    // CLI chỉ có phiên của chủ bot. Phiên nhóm và phiên riêng của người khác luôn ở runner, kể cả khi bot đã đổi sang CLI: Dừng chúng không được đụng phiên CLI của bot.
    if (b.engine === 'agent' && !isGroupSession(session) && !personThreadOf(session) && !isGuestSession(session)) { await this.o.agents?.cancel(realBot(session), o.runIds); return { liveSubagents: 0, failedStale: 0 } }
    // Phiên đã nhận lượt mới hơn mốc dừng: huỷ cả phiên là mất lượt đó, chỉ còn huỷ các con (việc của trước lúc Dừng). Từ đây tới lúc gửi không có await nào.
    const newer = !!o.runIds && [...this.turns].some(([id, t]) => t.session === session && !!t.sent && !covered(id) && (active.has(id) || !hadTurn.has(id)))
    this.o.hub.send(`space:${b.spaceId}`, { type: 'session.cancel', botId: session, ...(newer ? { childrenOnly: true } : o.stop ? { stop: true } : {}) })
    if (!o.stop) return { liveSubagents: 0, failedStale: 0 }
    if (newer) return { liveSubagents: this.o.projector.liveSubagentsOfBot(session), failedStale: await this.o.projector.failStaleSubagents(session) }
    // Chỉ phiên đang mở trong runner mới có con để chờ; phiên không có runner thì không cần dấu.
    if (this.live.get(`space:${b.spaceId}`)?.ensured.has(session)) this.stopped.add(session)
    // Dừng khi cha đã hết lượt mà con còn dùng màn hình: bridge đặt bot.stopped nên lượt đánh thức sau đó là quietTurn, turn/end bị nuốt, và sweep không thấy vì run đã xong.
    // Phiên còn lượt thì runner huỷ lượt rồi báo turn/end aborted (chờ lời gọi dở trên Chromium dừng hẳn); không còn lượt thì không có gì để chờ.
    if (!this.hasTurn(session)) this.turnEnded(session)
    await this.o.projector.stopGoals(session)
    return { liveSubagents: this.o.projector.liveSubagentsOfBot(session), failedStale: await this.o.projector.failStaleSubagents(session) }
  }

  /** Bot đổi cấu hình (nhận bot thật): toả ra mọi phiên của bot đang mở, riêng lẫn nhóm. */
  async botUpdated(botId: string) {
    // Gửi được mới gỡ dấu. Lần báo sau đè số mới nên lần báo cũ không gỡ nhầm.
    const change = this.markStale(botId)
    const done = (key: SessionKey) => { if (this.stale.get(key) === change) this.stale.delete(key) }
    const push = async (scopeId: string, key: SessionKey, config: Record<string, unknown>, sealed = false) => {
      const looked = { ...await this.connectorsField(key), ...await this.kbField(key), ...await this.modulesField(key) }
      // Dấu đã được gỡ: một lần báo mới hơn vừa tới phiên này, đừng đè bản cũ lên.
      if (!this.stale.has(key)) return
      const sent = this.o.hub.send(scopeId, { type: 'bot.updated', botId: key, ...config, ...looked, ...this.sealedFields(sealed) })
      // Tra lỗi thì tin thiếu trường đó và bridge giữ bản cũ: chưa coi là báo xong.
      if (sent && (!this.o.connectorsFor || looked.connectors) && (!this.o.kbFor || looked.kb) && (!this.o.modulesFor || looked.modules)) done(key)
    }
    const b = await this.loadBot(privateSession(botId))
    this.o.agents?.botUpdated(botId)
    // Tên bot nằm trong khối thông tin nhóm (memory.durable) của mọi thành viên: báo họ đọc lại.
    const peers = await this.o.db.transaction((tx) => groupPeersOf(tx, botId))
    for (const p of peers) this.memoryChanged(b.spaceId, p)
    const scopeId = `space:${b.spaceId}`
    const all = [...(this.live.get(scopeId)?.ensured ?? [])].filter((key) => realBot(key) === botId)
    if (!all.length) return
    // NC16: phiên chạy thử đọc lại spec (bỏ đệm) rồi nhận cấu hình dựng từ spec, không từ dòng bot.
    const tested = new Map<SessionKey, TestSession>()
    const unknown = new Set<SessionKey>()
    for (const key of all) {
      if (!personThreadOf(key) || !this.o.tests) continue
      this.o.tests.drop(key)
      // Tra lỗi thì không biết có phải phiên thử không: để dấu lại, không gửi nhầm cấu hình bot thật.
      try { const ts = await this.o.tests.get(key); if (ts) tested.set(key, ts) } catch { unknown.add(key) }
    }
    const keys = all.filter((key) => !tested.has(key) && !unknown.has(key))
    if (b.engine === 'agent') keys.forEach(done)
    else if (keys.length) {
      const chain = await usableChain(this.o.db, b)
      const update = await this.configOf(this.live.get(scopeId), b, chain, null)
      // Phiên khách, phiên thread phòng (GĐ 6E3): không bật tool quản lý bot con (như lúc session.ensure).
      for (const key of keys) {
        // Không biết loại thread (đã xoá, DB lỗi) hay phiên mật mà model chính hỏng: không gửi gì, lượt sau tự lỗi ở ensureBot.
        const sealed = await isSealedSession(this.o.db, key).catch(() => null)
        if (sealed === null) continue
        const own = sealed ? await this.sealedChain(b).then((c) => this.configOf(this.live.get(scopeId), b, c, null)).catch(() => null) : update
        if (!own) continue
        await push(scopeId, key, { ...own, fleet: b.fleetEnabled && !isGuestSession(key) && !(await isRoomSession(this.o.db, key)) }, sealed)
      }
    }
    for (const [key, ts] of tested) {
      const chain = await this.specChain(b, ts.spec)
      if (!chain.length) continue
      await push(scopeId, key, { ...await this.configOf(this.live.get(scopeId), b, chain, ts), fleet: false })
    }
  }

  /** Chèn ghi chú vào session; session chưa mở thì giữ tới khi mở. `delivered` gọi khi ghi chú đã xuống runner (ghi chú đang giữ mất theo runtime). */
  async inject(session: SessionKey, text: string, delivered?: () => void) {
    const b = await this.loadBot(session)
    const scopeId = `space:${b.spaceId}`
    if (this.live.get(scopeId)?.ensured.has(session)) { if (this.o.hub.send(scopeId, { type: 'session.inject', botId: session, text })) delivered?.() }
    else this.notes.set(session, [...(this.notes.get(session) ?? []), { text, delivered }])
  }

  /** Ghi chú về chính bot (hoàn tác cài đặt): phiên của chủ bot, phiên riêng đang mở của người khác và mọi phiên nhóm đang mở đều phải biết. Nhóm bot đã rời thì thôi, phiên đó còn mở trong runner nhưng không dùng nữa. */
  async injectAll(botId: string, text: string) {
    const b = await this.loadBot(privateSession(botId))
    const m = schema.groupMember
    const threads = new Set((await this.o.db.select({ threadId: schema.botGroup.threadId }).from(m).innerJoin(schema.botGroup, eq(schema.botGroup.id, m.groupId)).where(and(eq(m.botId, botId), isNull(m.removedAt)))).map((x) => x.threadId))
    const open = [...(this.live.get(`space:${b.spaceId}`)?.ensured ?? [])].filter((k) => realBot(k) === botId && (personThreadOf(k) || (isGroupSession(k) && threads.has(threadOfSession(k)!))))
    await Promise.all([privateSession(botId), ...open].map((k) => this.inject(k, text)))
  }

  /** Kho skill của space đổi: runner (nếu đang chạy) làm mới catalog skill của các bot. */
  skillsChanged(spaceId: string, botId?: string) {
    this.o.hub.send(`space:${spaceId}`, { type: 'skills.changed', ...(botId ? { botId } : {}) })
  }

  /** Memory đổi: runner bỏ cache memory để lượt sau đọc lại. */
  memoryChanged(spaceId: string, botId?: string) {
    this.o.hub.send(`space:${spaceId}`, { type: 'memory.changed', ...(botId ? { botId } : {}) })
  }

  /**
   * Model của tổ chức thay đổi (hoặc nhà cung cấp riêng của một space): runner đang chạy nạp danh sách mới, không dừng lượt nào.
   * Lời gọi model đang chạy giữ cấu hình cũ tới khi xong, lời gọi sau dùng danh sách mới.
   */
  async modelsChanged(orgId: string, spaceId?: string) {
    await Promise.all([...this.live].filter(([, l]) => l.orgId === orgId && (!spaceId || l.spaceId === spaceId)).map(([scopeId, l]) => {
      // Nối tiếp nhau: hai lần đổi sát nhau thì danh sách mới hơn phải tới sau.
      l.reloading = (l.reloading ?? Promise.resolve()).then(() => this.reloadModels(scopeId, l))
        .catch((e) => console.error(`[supervisor] nạp model cho ${scopeId}:`, (e as Error).message))
      return l.reloading
    }))
  }

  private async reloadModels(scopeId: string, l: Live): Promise<void> {
    // Runner không lên được thì nơi mở nó đã báo lỗi; runner đang tắt thì runner sau tự đọc cấu hình mới.
    if (!(await l.ready.then(() => true, () => false))) return
    // Lần tắt để nhường chỗ có thể thôi giữa chừng (đỗ lượt không được): runner sống tiếp thì vẫn phải nạp.
    await l.closing?.catch(() => {})
    if (this.live.get(scopeId) !== l) return
    try {
      const models = await this.runnerModels(l.orgId, l.spaceId)
      const reply = this.o.hub.waitFor(scopeId, (m) => m.type === 'models.reloaded', MODELS_RELOAD_MS)
      reply.catch(() => {})
      if (!this.o.hub.send(scopeId, { type: 'models.changed', providers: runnerProviders(models) })) throw new Error('runner mất kết nối')
      const { error } = await Promise.race([reply, l.gone.then(() => ({ error: 'runner đã thoát' }))])
      if (error) throw new Error(String(error))
      l.deepseek = new Set(models.deepseek)
    } catch (e) {
      // Runner này đã mất trong lúc chờ: runner sau tự đọc cấu hình mới, không được tắt nhầm nó.
      if (this.live.get(scopeId) !== l) return
      console.error(`[supervisor] ${scopeId} không nạp được model mới, mở lại runner:`, (e as Error).message)
      return this.restart(scopeId, l)
    }
    for (const botId of new Set([...l.ensured].map(realBot))) await this.botUpdated(botId).catch((e) => console.error(`[supervisor] modelsChanged ${botId}:`, (e as Error).message))
  }

  /** Dừng runner của tổ chức (hoặc của một space); lần prompt sau khởi động lại với cấu hình mới. */
  async restartRunners(orgId: string, spaceId?: string) {
    for (const [scopeId, l] of this.live) {
      if (l.orgId !== orgId || (spaceId && l.spaceId !== spaceId)) continue
      await this.restart(scopeId, l)
    }
  }

  /** Lượt chỉ đang chờ thẻ nối lại được thì đỗ trước, kẻo bấm duyệt sau đó không còn runner nào chờ. */
  private restart(scopeId: string, l: Live) {
    return this.retire(scopeId, l, async () => { await this.parkWaiting(l.spaceId); return true })
  }

  /** Lớp Module đổi: báo lại mọi bot đang mở của công ty (hoặc một bot), làm mới catalog skill. Trả khoá phiên đã báo. */
  async modulesChanged(orgId: string, botId?: string): Promise<SessionKey[]> {
    this.orgChanged(orgId, botId)
    const out = await Promise.all([...this.live].map(async ([scopeId, l]) => {
      if (l.orgId !== orgId || !(await this.staysOpen(scopeId, l))) return []
      const bots = new Set([...l.ensured].map(realBot).filter((id) => !botId || id === botId))
      for (const id of bots) {
        await this.botUpdated(id).catch((e) => console.error(`[supervisor] modulesChanged ${id}:`, (e as Error).message))
        this.skillsChanged(l.spaceId, id)
      }
      return [...l.ensured].filter((k) => bots.has(realBot(k)))
    }))
    return out.flat()
  }

  /** Model phụ của tổ chức đổi: đẩy bot.updated (có `helper` mới) cho các bot đang có phiên mở, không tắt runner. */
  async helperChanged(orgId: string) {
    this.orgChanged(orgId)
    await Promise.all([...this.live].map(async ([scopeId, l]) => {
      if (l.orgId !== orgId || !(await this.staysOpen(scopeId, l))) return
      for (const botId of new Set([...l.ensured].map(realBot))) await this.botUpdated(botId).catch((e) => console.error(`[supervisor] helperChanged ${botId}:`, (e as Error).message))
    }))
  }

  /** Đánh dấu ngay mọi phiên bị ảnh hưởng: lượt tới trước khi vòng báo chạy tới bot của nó thì tự báo lại ở ensureBot. */
  private orgChanged(orgId: string, botId?: string) {
    if (!botId) this.noteChange(orgId)
    const open = [...this.live.values()].filter((l) => l.orgId === orgId).flatMap((l) => [...l.ensured].map(realBot))
    for (const id of botId ? [botId] : new Set(open)) this.markStale(id)
  }

  /** Runner đang tắt có thể thôi giữa chừng (đỗ lượt không được) rồi sống tiếp với cấu hình cũ: chờ biết chắc. Tắt thật thì runner sau tự đọc cấu hình mới. */
  private async staysOpen(scopeId: string, l: Live): Promise<boolean> {
    // Tắt xong thì `closing` vẫn còn đó, chỉ `live` mất runner: phải xét cả hai, kẻo lặp mãi.
    while (l.closing && this.live.get(scopeId) === l) { try { await l.closing } catch { return false } }
    return this.live.get(scopeId) === l
  }

  /**
   * Runner báo đặt nghỉ hay hết nghỉ (`until` đã qua, kể cả 0): ghi bảng model_rest rồi đẩy xuống mọi runner cùng tổ chức.
   * Khoá phải thuộc credential dùng được ở space của runner, không thì bỏ; đọc credential lỗi cũng bỏ (bridge gốc vẫn giữ nghỉ trong bộ nhớ của nó).
   * Ghi DB hỏng thì vẫn giữ trong bộ nhớ và vẫn đẩy: bot không đứng.
   */
  async noteRest(scopeId: string, key: string, until: number, kind: ModelRest['kind']) {
    const live = this.live.get(scopeId)
    if (!live || !Number.isFinite(until)) return
    const orgId = live.orgId
    const credentialId = key.split('/')[0] ?? ''
    let cred: { planUsage: PlanUsage } | undefined
    try {
      cred = (await credentialsForSpace(this.o.db, orgId, live.spaceId)).find((c) => c.id === credentialId)
    } catch (e) {
      console.error(`[supervisor] không đọc được credential của khoá nghỉ ${key}:`, (e as Error).message)
      return
    }
    if (!cred) return
    const now = Date.now()
    // Giờ của bridge là đoán; credential gói đã chạm 100% thì lấy giờ reset của hãng. Không để một khoá nghỉ quá 7 ngày.
    let at = Math.min(until, now + MAX_REST_MS)
    if (at > now && kind === 'limit' && key === credentialId) at = planResetOr(cred.planUsage, at, now)
    // Model vừa chạy được nhưng mức dùng gói đã chạm 100% (phản hồi 200 kèm header hết lượt): giữ nghỉ tới giờ reset, đẩy lại cho mọi runner.
    if (at <= now && key === credentialId) {
      const reset = planResetOr(cred.planUsage, 0, now)
      if (reset > now) { at = reset; kind = 'limit' }
    }
    let saved = true
    try {
      if (at > now) await putRest(this.o.db, { orgId, key, credentialId, until: at, kind })
      else await dropRest(this.o.db, orgId, key)
    } catch (e) { saved = false; console.error(`[supervisor] không ghi được khoá nghỉ ${key}:`, (e as Error).message) }
    this.pushRest(orgId, key, at, kind, saved)
  }

  private unsavedOf(orgId: string) {
    const mem = this.unsaved.get(orgId) ?? new Map<string, Unsaved>()
    this.unsaved.set(orgId, mem)
    return mem
  }

  /**
   * Đẩy nghỉ xuống mọi runner cùng tổ chức. Ghi bảng hỏng thì giữ trong bộ nhớ, để runner khởi động sau vẫn nạp được;
   * xoá hỏng thì giữ bia mộ (`until` 0) để dòng cũ còn trong bảng không sống lại.
   */
  private pushRest(orgId: string, key: string, until: number, kind: ModelRest['kind'], saved: boolean) {
    const mem = this.unsavedOf(orgId)
    if (saved) mem.delete(key)
    else mem.set(key, { until: until > Date.now() ? until : 0, kind, at: Date.now() })
    for (const [scopeId, l] of this.live) if (l.orgId === orgId) this.o.hub.send(scopeId, restMessage(key, until, kind))
  }

  /** Bỏ mục đã hết hạn trong bộ nhớ: nghỉ đã qua giờ, bia mộ quá 7 ngày (dòng cũ trong bảng cũng đã hết hạn). */
  private pruneUnsaved(now = Date.now()) {
    for (const mem of this.unsaved.values()) {
      for (const [key, r] of mem) if (r.until > 0 ? r.until <= now : now - r.at > MAX_REST_MS) mem.delete(key)
    }
  }

  /** Runner mới: nạp các khoá còn nghỉ của tổ chức (bảng, đè bằng phần mới hơn chỉ còn trong bộ nhớ) trước lượt đầu tiên. */
  private async loadRests(scopeId: string, orgId: string) {
    const now = Date.now()
    this.pruneUnsaved(now)
    const rows = await this.o.db.select().from(schema.modelRest).where(and(eq(schema.modelRest.orgId, orgId), gt(schema.modelRest.until, new Date(now))))
      .catch((e) => { console.error('[supervisor] không đọc được bảng nghỉ:', (e as Error).message); return [] })
    const all = new Map<string, Unsaved>(rows.map((r) => [r.key, { until: r.until.getTime(), kind: r.kind, at: r.updatedAt.getTime() }]))
    const mem = this.unsaved.get(orgId) ?? new Map<string, Unsaved>()
    for (const [key, r] of mem) {
      // Bia mộ cả credential (`<id>/*`, Kiểm lại thành công mà xoá bảng hỏng) che mọi dòng cũ hơn của credential đó.
      if (key.endsWith('/*')) {
        const cred = key.slice(0, -2)
        for (const [k, row] of all) if ((k === cred || k.startsWith(`${cred}/`)) && row.at <= r.at) all.delete(k)
        continue
      }
      const row = all.get(key)
      if (!row || row.at <= r.at) all.set(key, r)
    }
    for (const [key, r] of all) if (r.until > now) this.o.hub.send(scopeId, restMessage(key, r.until, r.kind))
  }

  /** Gateway thấy mức dùng gói đã chạm 100%: credential nghỉ tới giờ reset, cho cả tổ chức. Giờ ngoài 30 giây – 7 ngày, hay credential không thuộc tổ chức, thì bỏ. */
  async restFromGateway(orgId: string, credentialId: string, until: number) {
    const left = until - Date.now()
    if (!Number.isFinite(until) || left < MIN_PLAN_REST_MS || left > MAX_REST_MS) return
    const [cred] = await this.o.db.select({ id: schema.modelCredential.id }).from(schema.modelCredential)
      .where(and(eq(schema.modelCredential.id, credentialId), eq(schema.modelCredential.orgId, orgId)))
    if (!cred) return
    let saved = true
    try { await putRest(this.o.db, { orgId, key: credentialId, credentialId, until, kind: 'limit' }) } catch (e) { saved = false; console.error(`[supervisor] không ghi được khoá nghỉ ${credentialId}:`, (e as Error).message) }
    this.pushRest(orgId, credentialId, until, 'limit', saved)
  }

  /** Kiểm tra lại nhà cung cấp thành công (hay đăng nhập lại): xoá nghỉ của nó trong bảng và ở mọi runner của tổ chức. */
  async modelChecked(orgId: string, credentialId: string) {
    let dropped = true
    try { await dropCredentialRests(this.o.db, credentialId) } catch (e) { dropped = false; console.error(`[supervisor] không xoá được khoá nghỉ của ${credentialId}:`, (e as Error).message) }
    const mem = this.unsavedOf(orgId)
    for (const key of [...mem.keys()]) if (key === credentialId || key.startsWith(`${credentialId}/`)) mem.delete(key)
    // Xoá bảng hỏng: bia mộ cả credential để runner khởi động sau không nạp lại dòng cũ.
    if (!dropped) mem.set(`${credentialId}/*`, { until: 0, kind: 'limit', at: Date.now() })
    for (const [scopeId, l] of this.live) if (l.orgId === orgId) this.o.hub.send(scopeId, { type: 'model.rest.clear', credentialId })
  }

  async sweep(now = Date.now()) {
    this.pruneUnsaved(now)
    const late = await this.o.projector.runningLongerThan(this.o.turnTimeoutMs)
    for (const id of [...this.waitSeen.keys()]) if (!late.some((r) => r.id === id)) this.waitSeen.delete(id)
    for (const r of late) {
      // Lượt đang chờ người duyệt hoặc trả lời không phải lượt treo: chờ bao lâu là việc của thẻ.
      const cards = await this.o.db.transaction((tx) => waitingCardsOfRuns(tx, this.o.master, r.spaceId, [r.id]))
      if (cards.length && this.cardsAlive(realBot(r.session))) { this.waitSeen.set(r.id, now); continue }
      const seen = this.waitSeen.get(r.id)
      if (seen !== undefined && now - seen < this.o.turnTimeoutMs) continue
      this.waitSeen.delete(r.id)
      // Tin gửi lúc lượt đã bị đánh lỗi mà lệnh huỷ chưa xuống runner phải chờ: lệnh huỷ đánh dấu mọi lượt đang chạy của phiên, sẽ huỷ oan lượt mới.
      let released!: () => void
      this.cancelling.set(r.session, new Promise<void>((res) => { released = res }))
      try {
        // Đánh lỗi rồi mới huỷ: turn/end aborted của chính lần huỷ đến sớm cũng không đổi được lỗi thành huỷ. Báo và gửi lượt chờ sau khi huỷ, để lần huỷ không trúng lượt mới.
        await this.o.projector.failRun(r.id, TURN_TIMEOUT_ERROR)
        if (cards.length) await this.o.projector.closeRunCards(r.spaceId, r.id).catch((e) => console.error(`đóng thẻ của lượt ${r.id}:`, (e as Error).message))
        // Huỷ đúng phiên của lượt: lượt nhóm quá giờ không được huỷ nhầm phiên riêng đang chạy của cùng bot.
        await this.cancel(r.session, { only: r.id })
        this.endTurn(r.id, r.session)
      } finally { this.cancelling.delete(r.session); released() }
      await this.afterRunFailed(r.id)
    }
    await this.sweepSubagents(now)
    await this.parkRoutineBlockers(now)
    await Promise.all([...this.waiting.keys()].map((session) => this.settled(session)))
    for (const [scopeId, l] of this.live) {
      if (l.closing || now - l.lastActive < this.o.idleMs || !(await this.idle(l))) continue
      await this.retire(scopeId, l)
    }
    const marks = join(this.o.dataDir, 'stale-search-index')
    for (const spaceId of existsSync(marks) ? readdirSync(marks) : []) await this.forgetSearchIndex(spaceId).catch((e) => console.error('[supervisor] xoá chỉ mục tìm kiếm:', (e as Error).name))
    await this.slots.makeRoom()
  }

  /** Runner không còn việc: không lượt nào đang hay chờ chạy, không con sống, không thẻ chờ nóng. */
  private async idle(l: Live): Promise<boolean> {
    const busy = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(eq(schema.run.spaceId, l.spaceId), inArray(schema.run.status, ['running', 'queued', 'waiting']))).limit(1)
    return !busy.length && !this.o.projector.hasLiveSubagentsInSpace(l.spaceId) && !(await this.o.hasWaitingCards?.(l.spaceId))
  }

  /** Hết chỗ runner: tắt runner rảnh lâu nhất; không có thì đỗ runner mà mọi lượt đều chỉ chờ thẻ đỗ được từ 10 phút. Trả false nếu không nhường được. */
  private async freeRunner(): Promise<boolean> {
    const open = [...this.live].filter(([, l]) => !l.closing).sort(([, a], [, b]) => a.lastActive - b.lastActive)
    let soonest = Number.POSITIVE_INFINITY
    for (const [scopeId, l] of open) {
      if (this.o.hasSideAsk?.(scopeId) || !(await this.idle(l)) || this.o.projector.hasRunningGoalInSpace(l.spaceId)) continue
      // Kiểm ngay trước khi tắt, không còn await nào ở giữa: tin có thể vừa tới trong lúc tra DB.
      if (l.closing || [...this.turns.values()].some((t) => t.spaceId === l.spaceId)) continue
      if (l.freeAfter > Date.now()) { soonest = Math.min(soonest, l.freeAfter); continue }
      await this.retire(scopeId, l)
      return true
    }
    for (const [scopeId, l] of open) {
      if (this.o.hasSideAsk?.(scopeId) || !(await this.onlyOnCards(l, Date.now() - BLOCKED_MS)) || l.closing) continue
      await this.retire(scopeId, l, () => this.parkWaiting(l.spaceId))
      // Thẻ được duyệt đúng lúc sắp đỗ: runner sống tiếp, chưa có chỗ nào được nhường.
      if (this.live.get(scopeId) !== l) return true
    }
    if (soonest < Number.POSITIVE_INFINITY) {
      clearTimeout(this.roomTimer)
      this.roomTimer = setTimeout(() => void this.slots.makeRoom(), Math.max(0, soonest - Date.now()) + 10)
      this.roomTimer.unref?.()
    }
    return false
  }

  /** Mọi lượt đang chạy của runner đều đứng ở thẻ đỗ được, thẻ cũ nhất có từ trước `before`, và không có con nào còn sống. */
  private async onlyOnCards(l: Live, before = Number.POSITIVE_INFINITY): Promise<boolean> {
    if (this.o.projector.hasLiveSubagentsInSpace(l.spaceId)) return false
    const active = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(eq(schema.run.spaceId, l.spaceId), inArray(schema.run.status, ['running', 'queued'])))
    if (!active.length) return false
    const since = new Map((await this.o.db.transaction((tx) => runsAwaitingResumableCard(tx, l.spaceId))).map((x) => [x.runId, x.since.getTime()]))
    return active.every((r) => (since.get(r.id) ?? Number.NaN) <= before)
  }

  /**
   * Routine chờ quá 10 phút sau một thẻ đỗ được: đỗ thẻ để routine chạy, không đợi thẻ tới 24 giờ.
   * Bridge dừng cả runner khi một lượt của nó được đỗ, nên chỉ làm khi runner không còn việc nào khác ngoài chờ thẻ; còn việc khác thì routine đợi như cũ.
   */
  private async parkRoutineBlockers(now: number) {
    for (const [session, q] of [...this.waiting]) {
      const old = q.filter((p) => now - (this.queuedAt.get(p.runId) ?? now) >= BLOCKED_MS).map((p) => p.runId)
      if (!old.length) continue
      const [routine] = await this.o.db.select({ id: schema.run.id }).from(schema.run).where(and(inArray(schema.run.id, old), eq(schema.run.trigger, 'routine'))).limit(1)
      if (!routine) continue
      // Chỉ khi chính phiên của routine đang bị thẻ chặn.
      const [blocker] = await this.o.db.select({ id: schema.run.id, spaceId: schema.run.spaceId }).from(schema.run)
        .where(and(await this.runScope(session), inArray(schema.run.status, ['running', 'queued']))).limit(1)
      const scopeId = `space:${blocker?.spaceId}`
      const l = this.live.get(scopeId)
      if (!l || l.closing || !(await this.onlyOnCards(l))) continue
      await this.retire(scopeId, l, () => this.parkWaiting(l.spaceId))
    }
  }

  /** Thẻ chờ gắn với bot thật, không với phiên: nhận id bot thật, không phải khoá phiên. */
  private cardsAlive(botId: string) { return this.o.hasLiveCards?.(botId) ?? true }

  /** Con sống quá giờ của một lượt mà không chờ người: huỷ riêng con đó và đánh thẻ lỗi ngay, để con treo không giữ runner mãi. */
  private async sweepSubagents(now: number) {
    const late = this.o.projector.overdueSubagents(this.o.turnTimeoutMs, now)
    for (const id of [...this.childWaitSeen.keys()]) if (!late.some((c) => c.childId === id)) this.childWaitSeen.delete(id)
    for (const c of late) {
      // c.botId là khoá phiên của cha; thẻ chờ thì tra theo bot thật.
      if (c.runId && this.cardsAlive(realBot(c.botId)) && (await this.o.db.transaction((tx) => waitingCardsOfRuns(tx, this.o.master, c.spaceId, [c.runId!]))).length) { this.childWaitSeen.set(c.childId, now); continue }
      const seen = this.childWaitSeen.get(c.childId)
      if (seen !== undefined && now - seen < this.o.turnTimeoutMs) continue
      this.childWaitSeen.delete(c.childId)
      this.o.hub.send(`space:${c.spaceId}`, { type: 'subagent.cancel', botId: c.botId, childId: c.childId })
      await this.o.projector.failSubagent(c.childId)
    }
  }

  private async failRun(runId: string, error: string) {
    await this.o.projector.failRun(runId, error)
    await this.afterRunFailed(runId)
  }

  private async afterRunFailed(runId: string) {
    await this.o.onRunFailed?.(runId).catch((e) => console.error(`báo lượt lỗi ${runId}:`, (e as Error).message))
    const session = await sessionOfRunId(this.o.db, runId)
    if (session && this.waiting.has(session)) void this.settled(session)
  }

  /** Đỗ các lượt của space đang đứng ở thẻ nối lại được; lượt chờ thứ khác giữ nguyên. False nếu không đỗ được lượt nào (thẻ vừa được bấm). */
  private async parkWaiting(spaceId: string): Promise<boolean> {
    const ids = await this.o.db.transaction((tx) => runsAwaitingResumableCard(tx, spaceId))
    return ids.length > 0 && !!(await this.o.parkAll?.({ spaceId, only: new Set(ids.map((x) => x.runId)) }))?.length
  }

  /** Lượt đã giao cho runner đang tắt mà không ai chạy nốt: đỗ được thì đỗ, không thì báo lỗi ngay thay vì nằm `running` tới khi quá giờ. */
  private async failCutRuns(spaceId: string) {
    await this.o.projector.marked()
    const rows = await this.o.db.select({ id: schema.run.id, status: schema.run.status }).from(schema.run).where(and(eq(schema.run.spaceId, spaceId), inArray(schema.run.status, ['queued', 'running'])))
    const cut = new Set(rows.filter((r) => r.status === 'running' || this.turns.get(r.id)?.sent).map((r) => r.id))
    if (cut.size) await this.o.projector.failRunningOfSpace(spaceId, 'hệ thống vừa khởi động lại tiến trình của bot giữa lượt, hãy gửi lại', new Set(), cut)
  }

  /**
   * Tắt runner: dừng tiến trình, xoá hàng runner, xong hết mới bỏ khỏi danh sách đang chạy.
   * `before` chạy khi runner đã mang dấu đang tắt nhưng còn sống: lượt mới chờ tắt xong rồi mở runner mới. Trả false thì thôi tắt, runner sống tiếp.
   */
  private retire(scopeId: string, l: Live, before?: () => Promise<boolean>): Promise<void> {
    // Người gọi đã chờ (tra DB) trước khi tới đây: runner này có thể đã chết và runner mới đã mở, không được dọn nhầm của nó.
    if (this.live.get(scopeId) !== l) return l.closing ?? Promise.resolve()
    // Lượt đang chạy lúc bắt đầu tắt thuộc runner này; lượt đăng ký sau đó sẽ chạy ở runner mới.
    const ending = new Set(this.turns.keys())
    l.closing ??= this.whileLosing(l.spaceId, async (lost) => {
      const go = await before?.().catch((e) => { console.error('[supervisor] đỗ lượt trước khi tắt runner:', (e as Error).message); return true })
      if (go === false && !l.exited) { l.closing = undefined; lost(); return }
      // Runner chết trong lúc `before`: onExit đã bỏ qua vì có `closing`, nên phải dọn trọn ở đây.
      const died = go === false
      if (died) this.o.runnerLost?.(l.spaceId)
      try {
        await l.proc.stop()
        await this.failCutRuns(l.spaceId).catch((e) => console.error('[supervisor] báo lỗi lượt bị cắt:', (e as Error).message))
        await this.o.db.delete(schema.runner).where(eq(schema.runner.scopeId, scopeId))
      } finally {
        if (this.live.get(scopeId) === l) { this.live.delete(scopeId); this.slots.release(l.spaceId) }
        // proc.onExit bỏ qua runner đang tắt: lượt đang chạy và màn hình nó giữ phải được nhả ở đây, không đợi tới sweep.
        this.sessionsGone(l)
        await this.releaseSpace(l.spaceId, ending)
        // proc.onExit bỏ qua runner đang tắt: thẻ của con phải được đánh lỗi ở đây.
        await this.o.projector.failSubagentsOfSpace(l.spaceId)
      }
      this.afterRunnerGone(l.spaceId, died, lost)
    })
    return l.closing
  }

  /**
   * Runner đã dọn xong, lượt của nó đã bị đánh lỗi hay đỗ ở DB mà không có turn/end nào: đưa lượt đã duyệt vào đầu hàng rồi xả hàng của các phiên.
   * Không chờ: lượt gửi ở đây chờ chính runner này tắt xong rồi mở runner mới.
   */
  private afterRunnerGone(spaceId: string, crashed: boolean, lost: () => void) {
    lost()
    if (this.stopping) return
    void (async () => {
      await this.o.resumeParked?.(spaceId, crashed).catch((e) => console.error('[supervisor] nối lại lượt đã duyệt:', (e as Error).message))
      for (const session of this.waiting.keys()) void this.settled(session)
    })()
  }

  private async releaseSpace(spaceId: string, only?: ReadonlySet<string>) {
    for (const [runId, t] of this.turns) {
      if (only && !only.has(runId)) continue
      const b = await this.loadBot(t.session).catch(() => null)
      if (!b || b.spaceId === spaceId) this.endTurn(runId)
    }
  }

  async stopAll() {
    this.stopping = true
    this.slots.close()
    clearTimeout(this.roomTimer)
    // Tắt runtime: lượt đang chờ duyệt đỗ trước (runner còn sống để bridge dừng lượt gọn), rồi mới dọn.
    await this.o.parkAll?.().catch((e) => console.error('[supervisor] đỗ lượt khi tắt runtime:', (e as Error).message))
    this.waiting.clear()
    for (const [runId] of this.turns) this.endTurn(runId)
    const all = [...this.live.values()]; this.live.clear(); await Promise.all(all.map((l) => l.proc.stop()))
    for (const l of all) this.sessionsGone(l)
    for (const l of all) await this.o.projector.failSubagentsOfSpace(l.spaceId)
  }
  /** Lượt `queue`: gọi một lần, ngay trước khi gửi cho bot (bot đã rảnh). Trả chuỗi thì chuỗi đó thay `text`, để tin được đọc đúng lúc chạy. */
  // biome-ignore lint/suspicious/noConfusingVoidType: lượt cũ trả Promise<void>, chỉ chuỗi mới thay text
  onStart?(): Promise<string | void>
}
