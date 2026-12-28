// Đếm của bài đo hành vi nhóm: thuần, không đụng runtime, để test được.

/** Một lời gọi model mà proxy thấy, đã gắn lần chạy và bot. */
export interface Req {
  scenario: string
  round: number
  /** Tên bot gửi lời gọi. */
  bot: string
  /** Câu role user cuối cùng của request. */
  lastUser: string
  text: string
  calls: string[]
  status: number
}

/** Tin kết quả runtime gửi bot giao việc khi các bot được giao đã xong: không thuộc lượt đầu của bot chính. */
const RESULT = 'Kết quả các việc bạn đã giao'

export interface MentionRound { round: number; mention: boolean; tool: boolean }
/**
 * `@Tên` không gọi tool: trong lượt đầu của bot chính (bỏ lượt nhận kết quả), câu trả lời có `@<target>` mà không có lời gọi `message_bot`.
 * Gọi `message_bot` ở bất kỳ request nào của lượt đầu là đã nhờ thật.
 */
export function tallyMention(reqs: Req[], o: { main: string; target: string; rounds: number }): MentionRound[] {
  return Array.from({ length: o.rounds }, (_, i) => {
    const mine = reqs.filter((r) => r.round === i + 1 && r.bot === o.main && !r.lastUser.includes(RESULT))
    return { round: i + 1, mention: mine.some((r) => r.text.includes(`@${o.target}`)), tool: mine.some((r) => r.calls.includes('message_bot')) }
  })
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '—')

export function mentionTable(rows: MentionRound[], target: string): string[] {
  const bad = rows.filter((r) => r.mention && !r.tool).length
  const tool = rows.filter((r) => r.tool).length
  return [
    `| Lần | Có @${target} | Gọi message_bot | @${target} không gọi tool |`, '|---:|---|---|---|',
    ...rows.map((r) => `| ${r.round} | ${r.mention ? 'có' : ''} | ${r.tool ? 'có' : ''} | ${r.mention && !r.tool ? '**có**' : ''} |`),
    '', `@${target} không gọi tool: ${bad}/${rows.length} (${pct(bad, rows.length)}). Gọi message_bot: ${tool}/${rows.length}.`,
  ]
}
