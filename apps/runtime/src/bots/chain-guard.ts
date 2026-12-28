/** Chống nói vòng giữa các bot (NC5, cơ chế A): hằng số ngưỡng và độ giống nội dung. Hàm thuần, không đụng DB. */

/** Tin giao giống ≥ chừng này với tin đã gửi trong chuỗi thì coi là lặp. */
export const REPEAT_SIMILARITY = 0.9
/**
 * Một bot nhận việc (ask/handoff) tối đa chừng này đợt trong một chuỗi. Đợt = một lượt gửi khác nhau giao việc cho bot đó; nhiều lời giao cùng một lượt
 * (chia việc song song) tính một đợt, trần MAX_SENDS_PER_RUN đã chặn phần đó. Lượt đang gửi không tính. Ngưỡng chủ yếu áp cho bot cha giao lại cho cùng
 * một bot con (4 = giao lần đầu + 3 lần giao lại, hợp lời dặn CHECK_RESULT). Anh nâng từ 3 lên 4 ngày 22/11/2026. Trần 12 lượt cả chuỗi giữ nguyên.
 */
export const MAX_VISITS_PER_BOT = 4
/** Một cặp bot (không phân biệt chiều) tối đa chừng này lần giao trong PAIR_WINDOW_MS, xuyên các chuỗi. */
export const MAX_PAIR_SENDS = 8
export const PAIR_WINDOW_MS = 10 * 60_000
/** Lượt gốc có trigger này là do người trong tổ chức khởi: luật tần suất cặp (MAX_PAIR_SENDS) bỏ qua chuỗi đó. Không gồm `channel` (khách ngoài, không phải người trong tổ chức). */
export const HUMAN_TRIGGERS: readonly string[] = ['user']

/** Lý do ngắt thêm ở NC5; 'hop' | 'runs' | 'wakes' | 'wakes_other' là của trần cũ. */
export type LoopReason = 'repeat' | 'cycle' | 'rate' | 'breaker'

/** Chữ thường theo `vi`, bỏ dấu câu, gộp khoảng trắng; giữ nguyên dấu tiếng Việt. */
export const normalize = (t: string) => t.toLocaleLowerCase('vi').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
const words = (t: string) => normalize(t).split(' ').filter(Boolean)

function bigrams(w: string[]): Set<string> {
  const s = new Set<string>()
  for (let i = 0; i < w.length - 1; i++) s.add(`${w[i]} ${w[i + 1]}`)
  return s
}

/** Hệ số Jaccard trên các cặp từ liền nhau. Tin dưới 3 từ (một trong hai) so khớp tuyệt đối sau chuẩn hoá. */
export function similarity(a: string, b: string): number {
  const wa = words(a), wb = words(b)
  if (!wa.length && !wb.length) return 1
  if (wa.length < 3 || wb.length < 3) return wa.join(' ') === wb.join(' ') ? 1 : 0
  const A = bigrams(wa), B = bigrams(wb)
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return inter / (A.size + B.size - inter)
}

export const isRepeat = (text: string, previous: string[], min = REPEAT_SIMILARITY) => previous.some((p) => similarity(text, p) >= min)
