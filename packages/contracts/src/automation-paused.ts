/** N1: sau khôi phục, routine, webhook và kênh ngoài đứng yên (ARIS_AUTOMATION_PAUSED=1) tới `arisctl resume`: máy cũ và máy mới không cùng gửi. */
export const automationPaused = (src: Record<string, string | undefined> = process.env): boolean => src.ARIS_AUTOMATION_PAUSED === '1'

/** `until`: lúc resume (ms), phân biệt các lần khôi phục. */
export type MailHold = ((receivedAt: Date | null | undefined) => boolean) & { until: number }

/**
 * N1: thư email đến trước `arisctl resume` (ARIS_MAIL_HOLD_BEFORE) mà máy này chưa đọc thì không được tự trả lời: máy cũ có thể đã trả lời.
 * Không có mốc dưới: thư đã xử lý trước lúc sao lưu không bị đọc lại. Trả null khi máy chưa từng khôi phục. Thư không rõ giờ đến thì giữ.
 */
export const mailHold = (src: Record<string, string | undefined> = process.env): MailHold | null => {
  const before = Date.parse(src.ARIS_MAIL_HOLD_BEFORE ?? '')
  if (Number.isNaN(before)) return null
  return Object.assign((at: Date | null | undefined) => !at || at.getTime() < before, { until: before })
}
