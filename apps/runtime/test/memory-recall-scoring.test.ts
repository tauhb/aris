import { describe, expect, it } from 'vitest'
import { compareRecall, loadRecallSet } from './helpers/memory-recall.ts'

// Mức đã đo trên tập chấm khoá, chủ dự án chấp nhận ngày 26/12/2026; tụt thêm thì đỏ.
// Câu không liên quan trả rỗng giảm 20/20 -> 15/20, đổi lấy câu có đáp án tìm đúng 0/40 -> 24/40: bot chủ động gọi
// recall_memory nên thừa vài dòng ít hại hơn không tìm ra. Mốc cũ đo bằng nguyên câu hỏi của người (không phải từ khoá
// bot viết lại), nên cách cũ gần như luôn trả rỗng: 20/20 và 0/40 không phản ánh mức dùng thật của nó.
const ACCEPTED = { answeredHit: 24, answeredTop8: 24, unrelatedEmpty: 15 }

describe('tập chấm: recall_memory trước và sau', () => {
  it('không tụt dưới mức đã chấp nhận', () => {
    const { after } = compareRecall(loadRecallSet('scoring'))
    expect(after.answered.hit).toBeGreaterThanOrEqual(ACCEPTED.answeredHit)
    expect(after.answered.top8).toBeGreaterThanOrEqual(ACCEPTED.answeredTop8)
    expect(after.unrelated.empty).toBeGreaterThanOrEqual(ACCEPTED.unrelatedEmpty)
  })
})
