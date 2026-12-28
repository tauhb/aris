import { randomUUID } from 'node:crypto'
import { checkBudget, recordSpend, releaseHold, reserveBudget, usagePerson, type Db } from '@aris/db'
export { usagePerson }

export type UsageKind = 'turn' | 'subagent' | 'compaction' | 'approval' | 'vision' | 'teach_draft' | 'memory_review' | 'memory_sweep' | 'handoff' | 'guest_brief' | 'bot_test_grade' | 'tts_read' | 'tts_create' | 'stt' | 'embedding' | 'proactive' | 'kb_draft' | 'kb_fact' | 'kb_rerank' | 'kb_librarian' | 'bot_improve' | 'workflow_classify' | 'skill_draft' | 'suggest' | 'side' | 'group_route' | 'promise'
export interface TokenUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }

/** Số token từ phản hồi OpenAI-compatible. Đầu vào không gồm cache, giống cách pi-ai tính cho lượt chính. */
export function usageFromCompletion(j: { usage?: Record<string, any> }): TokenUsage | undefined {
  const u = j.usage
  if (!u) return undefined
  const cacheReadTokens = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cached_tokens ?? 0
  const cacheWriteTokens = u.prompt_tokens_details?.cache_write_tokens ?? 0
  return { inputTokens: Math.max(0, (u.prompt_tokens ?? 0) - cacheReadTokens - cacheWriteTokens), outputTokens: u.completion_tokens ?? 0, cacheReadTokens, cacheWriteTokens }
}

/**
 * Ghi một dòng sổ (NC15b: kèm tiền, cộng dồn tháng, báo trần). Lỗi ghi sổ không làm hỏng lời gọi đã xong.
 * userId bỏ trống: người của dòng theo usagePerson; null: không gắn người (NC6: embedding Kho chạy nền).
 */
export async function recordUsage(db: Db, row: { orgId: string; spaceId: string; botId: string; runId?: string | null; kind: UsageKind; model: string; billing?: 'metered' | 'plan'; estimated?: boolean; userId?: string | null; callId?: string } & TokenUsage): Promise<void> {
  await recordSpend(db, row)
}

/**
 * NC15b: true khi lời gọi phụ này phải dừng vì đã chạm trần. Lỗi DB: chặn nếu không kiểm được.
 * Đổi theo anh 25/11/2026: model / giọng chưa có giá không bao giờ bị chặn.
 */
export async function budgetBlocks(db: Db, p: { orgId: string; botId: string; runId?: string | null; model: string; userId?: string }): Promise<boolean> {
  try {
    // userId có sẵn (job đêm tính tiền người nhận): kiểm trần của người đó, không lần theo run.
    const userId = p.userId ?? await usagePerson(db, p)
    return !(await checkBudget(db, { orgId: p.orgId, botId: p.botId, userId, model: p.model })).ok
  } catch { return true }
}

/** Chữ trong messages gửi model (không tính ảnh), để ước tính phần giữ. */
export function charsOf(messages: unknown): number {
  if (typeof messages === 'string') return messages.length
  return (Array.isArray(messages) ? messages : []).reduce((n: number, m) => {
    const c = (m as { content?: unknown; text?: unknown }).content ?? (m as { text?: unknown }).text
    return n + (typeof c === 'string' ? c.length : charsOf(c))
  }, 0)
}

export interface Hold { callId: string; release(): Promise<void> }

/**
 * Giữ chỗ cho một lời gọi phụ (GĐ 3 đợt 3). null: hết chỗ hoặc không kiểm được, không gọi model.
 * Ghi sổ bằng `callId` thì chỗ tự trả; `release` cho mọi đường còn lại (gọi trong `finally`, gọi thừa không sao).
 */
export async function holdBudget(db: Db, p: { orgId: string; botId: string; runId?: string | null; model: string; userId?: string | null; inputChars: number; maxOutput: number }): Promise<Hold | null> {
  try {
    const userId = p.userId !== undefined ? p.userId : await usagePerson(db, p)
    const callId = randomUUID()
    const got = await reserveBudget(db, { callId, orgId: p.orgId, botId: p.botId, userId, runId: p.runId ?? null, model: p.model, estimate: { inputTokens: Math.ceil((p.inputChars / 4) * 1.2), outputTokens: p.maxOutput } })
    if (!got.ok) return null
    return { callId, release: () => releaseHold(db, { callId, orgId: p.orgId }).catch((e) => console.warn('[budget] không trả được chỗ:', (e as Error).message)) }
  } catch (e) { console.warn('[budget] không kiểm được trần:', (e as Error).message); return null }
}
