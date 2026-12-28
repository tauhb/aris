// Vòng cải thiện bot: phân tích đánh giá + lượt lỗi, đề xuất sửa chỉ dẫn/kỹ năng, chạy thử rồi áp dụng.
import { z } from 'zod'

export const IMPROVE_LIMITS = {
  windowDays: 30, down: 40, failed: 20, gaps: 10, up: 10, answerChars: 1500, questionChars: 1000,
  maxAttempts: 3, minCases: 3, analyzeStaleMs: 600_000, analyzeTimeoutMs: 180_000, noteMax: 1000,
} as const
export const ImproveStatus = z.enum(['analyzing', 'ready', 'testing', 'tested', 'applied', 'discarded', 'failed', 'stale'])
/** Các trạng thái còn đang mở (mỗi bot chỉ có một đề xuất mở). */
export const OPEN_IMPROVE: ReadonlyArray<z.infer<typeof ImproveStatus>> = ['analyzing', 'ready', 'testing', 'tested']
export const ImproveCause = z.enum(['instructions', 'skill', 'missing_docs', 'not_a_problem'])
export const ImproveTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('instructions') }),
  z.object({ kind: z.literal('skill'), skillId: z.string() }),
])
export const ImproveResult = z.object({
  diagnosis: z.array(z.object({
    id: z.string().max(40), title: z.string().max(200), explain: z.string().max(2000), cause: ImproveCause, evidence: z.array(z.string()).max(40),
  })).max(20),
  changes: z.array(z.object({
    id: z.string().max(40), target: ImproveTarget, after: z.string().max(20_000), reason: z.string().max(2000), fixes: z.array(z.string()).max(20),
  })).max(10),
})
export type ImproveResult = z.infer<typeof ImproveResult>
export const ImproveSelection = z.array(z.object({ changeId: z.string(), after: z.string().max(20_000) })).max(10)
export const ImproveEvidence = z.record(z.string(), z.object({ kind: z.enum(['rating', 'run', 'gap']), label: z.string(), /** Chỉ với kind='rating': -1 là 👎, 1 là 👍. */ value: z.union([z.literal(-1), z.literal(1)]).optional() }))
export const ImproveChangeView = ImproveResult.shape.changes.element.extend({ before: z.string(), targetName: z.string() })
export const ImproveView = z.object({
  id: z.string(), botId: z.string(), status: ImproveStatus, attempt: z.number().int(), baseVersion: z.number().int(), appliedVersion: z.number().int().nullable(),
  createdAt: z.date(), createdBy: z.string(), error: z.string().nullable(), note: z.string(),
  inputs: z.object({ down: z.number().int(), withComment: z.number().int(), failed: z.number().int(), gaps: z.number().int(), up: z.number().int() }),
  diagnosis: ImproveResult.shape.diagnosis, changes: z.array(ImproveChangeView), selection: ImproveSelection.nullable(),
  evidence: ImproveEvidence, testRunId: z.string().nullable(), verdict: z.enum(['better', 'tradeoff', 'same', 'worse']).nullable(),
  costMicros: z.number().int(), caseCount: z.number().int(), helperReady: z.boolean(),
})
export const ImproveHistoryItem = z.object({
  id: z.string(), status: ImproveStatus, createdAt: z.date(), by: z.string(), appliedVersion: z.number().int().nullable(), changeCount: z.number().int(),
})
/** Kết luận so sánh bản đề xuất với bản hiện tại sau khi chạy thử. */
export function improveVerdict(s: { candidatePass: number; baselinePass: number; regressed: number }): 'better' | 'tradeoff' | 'same' | 'worse' {
  if (s.candidatePass < s.baselinePass) return 'worse'
  if (s.regressed > 0) return 'tradeoff'
  return s.candidatePass > s.baselinePass ? 'better' : 'same'
}
