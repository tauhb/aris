import { checkPhrases } from '@aris/contracts'
import { memoryPolicyOf, type schema, type TestCaseView } from '@aris/db'
import { askModel, candidates, type ReviewDeps } from '../memory-review/review.ts'

type BotRow = typeof schema.bot.$inferSelect
export type AskDeps = Pick<ReviewDeps, 'db' | 'master' | 'fetch' | 'timeoutMs' | 'deepseekHosts' | 'signal'>

const PROMPT = 'Chấm câu trả lời của một trợ lý theo tiêu chí. Chỉ trả JSON {"pass": true|false, "reason": "<một câu tiếng Việt>"}.'

const parse = (t: string): { pass: boolean; reason: string } | null => {
  try {
    const j = JSON.parse(t)
    return j && typeof j.pass === 'boolean' ? { pass: j.pass, reason: String(j.reason ?? '') } : null
  } catch { return null }
}

/**
 * Chấm một câu trả lời: cụm chữ trước (chắc chắn), rồi tiêu chí bằng Model phụ của công ty. Thiếu Model phụ hoặc gọi hỏng thì `passed` là null
 * (chưa chấm được), trừ khi cụm chữ đã trượt thì vẫn là false.
 */
export async function grade(d: AskDeps, bot: BotRow, c: Pick<TestCaseView, 'message' | 'mustInclude' | 'mustExclude' | 'rubric'>, reply: string, runId: string | null = null): Promise<{ passed: boolean | null; reasons: string[] }> {
  const reasons = checkPhrases(reply, c)
  if (!c.rubric) return { passed: reasons.length === 0, reasons }
  const unknown = (why: string) => ({ passed: reasons.length ? false : null, reasons: [...reasons, `Chưa chấm được: ${why}`] })
  const { helperModel } = await memoryPolicyOf(d.db, bot.orgId)
  if (!helperModel) return unknown('chưa đặt Model phụ')
  // Chỉ Model phụ: không rơi sang chuỗi model của bot (chấm bằng model khác thì kết quả không so được giữa các lần).
  const cands = (await candidates(d.db, bot)).filter((x) => x.ref === helperModel)
  if (!cands.length) return unknown('Model phụ không dùng được')
  const r = await askModel(d, bot, runId, cands, [
    { role: 'system', content: PROMPT },
    { role: 'user', content: `Tiêu chí:\n${c.rubric}\n\nTin của khách:\n${c.message}\n\nCâu trả lời:\n${reply}` },
  ], { kind: 'bot_test_grade', parse })
  if ('why' in r) return unknown(r.why)
  return { passed: reasons.length === 0 && r.value.pass, reasons: r.value.pass ? reasons : [...reasons, r.value.reason || 'Không đạt tiêu chí'] }
}
