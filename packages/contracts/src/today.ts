import { z } from 'zod'
import { WorkflowApprovalZ } from './workflows.ts'

/** NC21a "Hôm nay": hợp đồng dữ liệu của trang Hôm nay, job đêm và bản tin sáng. */

/** Bằng chứng của một đề xuất: trích nguyên văn từ memory, tin nhắn, việc dở hoặc routine. */
export const EvidenceKind = z.enum(['memory', 'message', 'open_work', 'routine'])
export type EvidenceKind = z.infer<typeof EvidenceKind>
export const Evidence = z.object({ kind: EvidenceKind, sourceId: z.string().min(1), quote: z.string().min(1).max(400) })
export type Evidence = z.infer<typeof Evidence>

/** Điểm nổi bật trong báo cáo ngày: một việc bot đã làm, kèm số phút ước tính tiết kiệm. */
export const Highlight = z.object({ text: z.string().max(300), botId: z.string(), threadId: z.string(), runId: z.string(), minutesSaved: z.number().int().min(0).max(480), why: z.string().max(200) })
export type Highlight = z.infer<typeof Highlight>

export const ReportBody = z.object({
  runs: z.array(z.object({ botId: z.string(), botName: z.string(), runs: z.number().int(), failed: z.number().int() })),
  routines: z.object({ runs: z.number().int(), failed: z.number().int(), failedList: z.array(z.object({ routineId: z.string(), name: z.string() })) }),
  cost: z.object({ usd: z.number(), limitUsd: z.number().nullable(), share: z.number().nullable() }),
  waiting: z.object({ cards: z.number().int(), suggestions: z.number().int(), staleWork: z.number().int() }),
  highlights: z.array(Highlight).optional(),
})
export type ReportBody = z.infer<typeof ReportBody>

export const SuggestionItem = z.object({
  id: z.string(), botId: z.string(), botName: z.string(), title: z.string(), draft: z.string(),
  evidence: z.array(Evidence.extend({ label: z.string(), link: z.string().nullable() })),
  night: z.string(), createdAt: z.iso.datetime(),
})
export type SuggestionItem = z.infer<typeof SuggestionItem>

/** Nơi một thẻ phát sinh. `name`: tên nhóm, phòng, hoặc người của chat riêng khi không phải mình. `link` null: cuộc chat không mở được trên web (phòng Slack, Lark). */
export const CardPlace = z.object({ kind: z.enum(['private', 'group', 'room', 'api', 'work', 'sealed']), name: z.string(), link: z.string().nullable() })

/** Thẻ đang chờ người trả lời; late: câu hỏi đã thôi chờ, vẫn trả lời muộn được. */
export const TodayCard = z.object({
  botId: z.string(), botName: z.string(), threadId: z.string(), messageId: z.string(), runId: z.string().nullable(),
  kind: z.string(), late: z.boolean(), card: z.record(z.string(), z.unknown()), since: z.string().nullable(), place: CardPlace.optional(),
})
export type TodayCard = z.infer<typeof TodayCard>

/** GĐ 1: một dòng của hộp "Chờ bạn". */
export const WaitingItem = TodayCard.extend({
  /** null với câu hỏi bot đã thôi chờ. */
  expiresAt: z.iso.datetime().nullable(),
  place: CardPlace,
  parked: z.boolean(),
  /** Vì sao lượt đang đỗ; null khi không đỗ. */
  parkReason: z.enum(['approval', 'budget']).nullable(),
  /** Thẻ chờ ngân sách: người xem nâng được trần đang chặn. */
  canRaise: z.boolean(),
  /** 'named', 'delegate': thẻ của cuộc chat mình không đọc được, chỉ thấy nội dung thẻ. */
  role: z.enum(['assignee', 'named', 'delegate']),
  /** Người được duyệt thay, khi role = 'delegate'. */
  forName: z.string().nullable(),
})
export type WaitingItem = z.infer<typeof WaitingItem>

export const OpenWorkRow = z.object({ id: z.string(), botId: z.string(), botName: z.string(), title: z.string(), updatedAt: z.iso.datetime(), stale: z.boolean(), dueAt: z.iso.datetime().nullable(), /** GĐ 4: đã báo người vì bot trễ hẹn. */ owed: z.boolean() })
export type OpenWorkRow = z.infer<typeof OpenWorkRow>

/** NC21b: lịch Theo dõi chỉ có ba lựa chọn. */
export const WatchSchedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hourly') }), z.object({ kind: z.literal('every3h') }),
  z.object({ kind: z.literal('daily'), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }),
])
export type WatchSchedule = z.infer<typeof WatchSchedule>
export const WatchRow = z.object({
  id: z.string(), name: z.string(), instruction: z.string(), botId: z.string(), botName: z.string(),
  schedule: WatchSchedule, enabled: z.boolean(), lastRunAt: z.iso.datetime().nullable(),
})
export type WatchRow = z.infer<typeof WatchRow>
export const WatchItemRow = z.object({
  id: z.string(), routineId: z.string(), botId: z.string(), botName: z.string(), title: z.string(), summary: z.string(), urgent: z.boolean(), createdAt: z.iso.datetime(),
})
export type WatchItemRow = z.infer<typeof WatchItemRow>
export const WatchBot = z.object({ id: z.string(), name: z.string(), gmail: z.boolean(), calendar: z.boolean() })
export type WatchBot = z.infer<typeof WatchBot>

export const TodayOverview = z.object({
  enabled: z.boolean(), mine: z.boolean(), isAdmin: z.boolean(),
  report: z.object({ day: z.string(), body: ReportBody }).nullable(),
  night: z.object({ night: z.string(), state: z.enum(['running', 'done', 'skipped_budget', 'failed']) }).nullable(),
  cards: z.array(TodayCard), suggestions: z.array(SuggestionItem), openWork: z.array(OpenWorkRow), badge: z.number().int(),
  watches: z.array(WatchRow), watchItems: z.array(WatchItemRow),
  /** NC19: thẻ duyệt của workflow (khác TodayCard của bot). */
  workflowApprovals: z.array(WorkflowApprovalZ),
})
export type TodayOverview = z.infer<typeof TodayOverview>

/** Lý do bỏ đề xuất: mã có sẵn hoặc chữ tự do. */
export const DismissReason = z.union([z.enum(['done', 'not_needed', 'wrong']), z.string().trim().min(1).max(200)])
export type DismissReason = z.infer<typeof DismissReason>

/** JSON mà model đề xuất trả về (job đêm). */
export const SuggestionsJson = z.object({
  suggestions: z.array(z.object({
    botId: z.string(), title: z.string().trim().min(1).max(120), draft: z.string().trim().min(1).max(2000), evidence: z.array(Evidence).min(1).max(3),
  })).max(5),
})
export type SuggestionsJson = z.infer<typeof SuggestionsJson>

/** JSON mà model kiểm chứng trả về: một phán quyết cho mỗi đề xuất theo chỉ số. */
export const VerdictsJson = z.object({ verdicts: z.array(z.object({ index: z.number().int().min(0), pass: z.boolean(), reason: z.string().max(300) })) })
export type VerdictsJson = z.infer<typeof VerdictsJson>

export const HighlightsJson = z.object({ highlights: z.array(Highlight).max(5) })
export type HighlightsJson = z.infer<typeof HighlightsJson>
