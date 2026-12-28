import type { Ask } from '../computers/approvals.ts'
import type { HandStream } from '../computers/hub.ts'
import type { BridgeMessage } from '../projector.ts'

/** CLI chạy trên máy đã ghép. Thêm CLI: một mục ở bảng `agentTable` của hand và một driver ở `DRIVERS`. */
export type AgentId = 'codex' | 'claude' | 'grok' | 'copilot' | 'opencode' | 'muse'
export type AgentStream = Pick<HandStream, 'write' | 'close' | 'onData' | 'onEnd' | 'cwd'>
export type ApprovalOutcome = 'allowed' | 'denied' | 'timeout' | 'cancelled'
export type ApprovalMode = 'ask' | 'never'

export interface PlanLimits { shortPercent: number; shortResetAt: number; weekPercent: number; weekResetAt: number }
/** Điều đọc được từ CLI mà không tốn lượt. Không có email hay token. */
export interface AgentProbe { accountType: string | null; planType: string | null; models: string[]; rateLimits: PlanLimits | null }

export interface TurnInput { runId: string; text: string; images?: Array<{ data: string; mediaType: string }>; model: string; approval: ApprovalMode }

export interface SessionHooks {
  /** Tin đi cùng đường với tin từ runner. */
  emit(m: BridgeMessage): void
  /** Hỏi người dùng qua thẻ duyệt. */
  ask(ask: Ask): Promise<ApprovalOutcome>
  /** Lượt đang chạy đã kết thúc. */
  turnDone(): void
  /** Luồng tới máy đứt. */
  ended(): void
  /** CLI chỉ cho biết phiên khi lượt đầu chạy: báo để lưu lại. */
  threadChanged(id: string): void
}

export interface OpenOptions {
  botId: string; botName: string; instructions: string; model: string; approval: ApprovalMode
  /** Phiên đã lưu để nối lại; null là mở mới. */
  threadId: string | null
  /** Khoá usage của model trên máy này. */
  usageKey(model: string): string
  hooks: SessionHooks
}

export interface AgentSession {
  /** Rỗng khi CLI chưa cho biết phiên. */
  threadId: string
  /** Có phiên đã lưu nhưng máy không còn: đã mở phiên mới, bot không nhớ các tin trước. */
  threadLost: boolean
  turn(input: TurnInput): Promise<void>
  interrupt(): Promise<void>
  close(): void
}

export interface AgentLogin { verificationUrl: string; userCode: string; cancel(): Promise<void>; close(): void }

export interface AgentDriver {
  id: AgentId
  /** Tên trong câu báo cho người dùng. */
  name: string
  /** Tên gói trong câu "Sẽ tính vào hạn mức gói ...". */
  plan: string
  /** CLI chỉ nhận phiên cần nối lại qua dòng lệnh, hand phải biết khi mở tiến trình. */
  resumeAtOpen?: boolean
  probe(stream: AgentStream): Promise<AgentProbe>
  open(stream: AgentStream, o: OpenOptions): Promise<AgentSession>
  /** Đăng nhập bằng mã trên máy; token ở lại trong CLI. `done` gọi khi người dùng xác nhận xong. */
  login?(stream: AgentStream, done: () => void): Promise<AgentLogin>
}

/** Phiên đã lưu không còn trên máy: mở lại không nối phiên. */
export class ThreadGone extends Error {}

const STEP_MAX = 200
export const clip = (s: string) => (s.length > STEP_MAX ? `${s.slice(0, STEP_MAX)}…` : s)

/** Chỉ dẫn của bot đi cùng tin đầu mỗi lần mở tiến trình: CLI không nhận chỉ dẫn qua giao thức, và hand không nhận chuỗi lệnh từ server. */
export const withInstructions = (o: Pick<OpenOptions, 'botName' | 'instructions'>, text: string) => `Bạn là ${o.botName}.${o.instructions ? `\n\n${o.instructions}` : ''}\n\n---\n\n${text}`

export function waitText(resetsAt: number, now: number): string {
  const mins = Math.ceil((resetsAt * 1000 - now) / 60_000)
  if (mins <= 0) return ''
  return mins < 60 ? ` Đặt lại sau ${mins} phút.` : ` Đặt lại sau ${Math.round(mins / 60)} giờ.`
}

const NEEDS_LOGIN = /authenticat|not logged in|log ?in|oauth|unauthorized/i
const OUT_OF_QUOTA = /usage limit|rate limit|limit reached|hit your limit|quota/i

/** Lời báo khi lượt lỗi mà CLI chỉ trả chữ: phân loại theo nội dung để có hướng dẫn. */
export function failureText(d: Pick<AgentDriver, 'name' | 'plan'>, raw: string, resetsAt?: number | null): string {
  if (NEEDS_LOGIN.test(raw)) return agentErrors(d.name).auth_required
  if (OUT_OF_QUOTA.test(raw)) return `Gói ${d.plan} trên máy này đã hết lượt.${resetsAt ? waitText(resetsAt, Date.now()) : ''} Bot chạy bằng ${d.name} không tự chuyển model.`
  return raw || `${d.name} báo lỗi nhưng không nói lý do.`
}

/** Lời báo có hướng dẫn cho các lỗi người dùng tự xử lý được. */
export const agentErrors = (name: string) => ({
  cli_not_found: `Máy này chưa cài ${name}. Xem cách cài ở Cài đặt, Models.`,
  auth_required: `${name} trên máy này chưa đăng nhập. Đăng nhập ở Cài đặt, Models.`,
  machine_offline: `Máy chạy ${name} đang tắt. Aris chưa trả lời được. Bật máy, hoặc đổi sang model khác.`,
  policy_blocked: `Luật trong ~/.config/aris/policy.json trên máy không cho chạy ${name}. Sửa file đó, hoặc đổi sang model khác.`,
  unsupported: `Aris chưa chạy được ${name} trên hệ điều hành của máy này, vì chưa giữ được các thư mục cấm. Hãy đổi sang model khác.`,
  personal_off: `Công ty đã tắt nhà cung cấp riêng nên bot không chạy bằng ${name} được. Hãy đổi sang model của công ty.`,
})
