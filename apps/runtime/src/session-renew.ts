// NC17: lúc tin của người tới phiên chat riêng, phiên đã nghỉ lâu hay đã gần đầy thì sang phiên mới (không cắt giữa lượt).
import { SESSION_FULL_RATIO, SESSION_IDLE_MS } from '@aris/contracts'
import type { ChatSessionRow } from '@aris/db'

export function decideRenew(row: Pick<ChatSessionRow, 'lastTurnAt' | 'lastInputTokens' | 'contextWindow'>, now: Date): 'idle' | 'full' | null {
  if (row.lastInputTokens != null && row.contextWindow && row.lastInputTokens >= SESSION_FULL_RATIO * row.contextWindow) return 'full'
  if (row.lastTurnAt && now.getTime() - row.lastTurnAt.getTime() >= SESSION_IDLE_MS) return 'idle'
  return null
}

export const isPrivateKind = (kind: string | null | undefined): boolean => kind === 'bot' || kind === 'api'
