// NC17 Phiên tách: phiên là một segment dsh của thread chat riêng; bot vẫn là một (memory, máy, routine, lịch sử dùng chung).
export const SESSION_IDLE_MS = 6 * 3_600_000
export const SESSION_FULL_RATIO = 0.6
export const GAUGE_FULL_RATIO = 0.85
export const REMIND_EVERY = 30
export const CORE_MEMORY_FROM = 8 * 1024
export const CORE_RECENT_DAYS = 14
export const HANDOFF_MAX_LINES = 8
export const HANDOFF_TIMEOUT_MS = 20_000
export const HANDOFF_INPUT_CHARS = 24_000
export const REMIND_INSTRUCTIONS_CHARS = 2_000
export const DEFAULT_CONTEXT_WINDOW = 131072

export type SessionReason = 'first' | 'user' | 'idle' | 'full' | 'route' | 'fork'
export interface ContextGauge { usedTokens: number; window: number; sessionStartedAt: string; level: 'ok' | 'warn' | 'full' }
export interface SessionDividerCard {
  kind: 'session_divider'; reason: Exclude<SessionReason, 'first'>; segment: number; startedAt: string
  handoff?: string[]; handoffSource?: 'helper' | 'fallback'
  /** NC23a: phiên rẽ từ tin này (có khi reason 'fork'). */
  forkFrom?: { messageId: string; at: string }
}

export const SESSION_REASON_TEXT: Record<Exclude<SessionReason, 'first'>, string> = {
  user: 'anh bấm Phiên mới', idle: 'nghỉ hơn 6 giờ', full: 'ngữ cảnh gần đầy', route: 'đổi model', fork: 'rẽ nhánh từ một câu trả lời',
}

export function gaugeLevel(used: number, window: number): ContextGauge['level'] {
  const r = window > 0 ? used / window : 0
  return r >= GAUGE_FULL_RATIO ? 'full' : r >= SESSION_FULL_RATIO ? 'warn' : 'ok'
}

export function gaugeOf(row: { lastInputTokens: number | null; contextWindow: number | null; startedAt: Date | string }): ContextGauge | null {
  if (row.lastInputTokens == null || !row.contextWindow) return null
  const sessionStartedAt = typeof row.startedAt === 'string' ? row.startedAt : row.startedAt.toISOString()
  return { usedTokens: row.lastInputTokens, window: row.contextWindow, sessionStartedAt, level: gaugeLevel(row.lastInputTokens, row.contextWindow) }
}

/** 82000 → "82k", 900 → "0,9k" (dấu phẩy thập phân kiểu Việt). */
export function fmtK(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  return `${(Math.round(n / 100) / 10).toString().replace('.', ',')}k`
}
