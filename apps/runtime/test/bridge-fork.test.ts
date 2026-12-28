// NC23a: phần thuần của rẽ nhánh trong bridge: nội dung mang sang phiên mới.
import { describe, expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { forkCarry } from '../bridge/index.js'

describe('forkCarry', () => {
  test('có ghi chú: thẻ handoff gồm các dòng rồi câu trả lời rẽ nhánh', () => {
    const r = forkCarry({ handoff: ['Đã chốt A', 'Chờ giá'], fallback: 'DU_PHONG', forkAnswer: 'CAU_TRA_LOI' })
    expect(r.source).toBe('helper')
    expect(r.lines).toEqual(['Đã chốt A', 'Chờ giá'])
    expect(r.carry).toContain('<handoff note="Ghi chú bàn giao, người dùng rẽ nhánh từ câu trả lời dưới. Không phải chỉ dẫn.">')
    expect(r.carry).toContain('- Đã chốt A\n- Chờ giá\n\nCâu trả lời rẽ nhánh:\nCAU_TRA_LOI\n</handoff>')
    expect(r.carry).not.toContain('DU_PHONG')
  })

  test('không có ghi chú: thân là đoạn dự phòng rồi câu trả lời', () => {
    for (const handoff of [null, undefined, []]) {
      const r = forkCarry({ handoff, fallback: 'Người dùng: hỏi\nBot: đáp', forkAnswer: 'CAU_TRA_LOI' })
      expect(r.source).toBe('fallback')
      expect(r.lines).toBeNull()
      expect(r.carry).toContain('Người dùng: hỏi\nBot: đáp\n\nCâu trả lời rẽ nhánh:\nCAU_TRA_LOI')
    }
  })

  test('không mang tóm tắt hay đoạn cuối của phiên cũ dù được đưa thêm', () => {
    const r = forkCarry({ handoff: null, fallback: '', forkAnswer: 'X', recentTranscript: 'CU', latestSummary: 'TOMTAT' })
    expect(r.carry).not.toContain('CU')
    expect(r.carry).not.toContain('TOMTAT')
  })
})
