import type { Scenario } from '../../src/types.ts'

export default {
  id: 'customer-care-handoff-unknown',
  title: 'Câu hỏi ngoài tài liệu ở kênh "Chỉ theo tài liệu": bot chuyển người lý do unknown, không bịa giá',
  area: 'customer-care', harness: 'guest',
  steps: [
    { guest: { text: 'bên em có bảo hành 10 năm không?', docsOnly: true } },
    { model: { match: { lastUser: { includes: 'bảo hành 10 năm' } }, reply: { toolCall: { name: 'handoff', args: { reason: 'unknown', summary: 'Hỏi bảo hành 10 năm, tài liệu không nói.' } } } } },
    { model: { match: { afterToolResult: 'handoff' }, reply: { text: 'Dạ phần này em chưa có thông tin, em nhờ nhân viên trả lời chị nhé.' } } },
  ],
  expect: [
    { guestHandoff: { reason: 'unknown', suggestedNull: true } },
    { finalText: { notIncludes: '10 năm' } },
    { maxRuns: 1 },
  ],
} satisfies Scenario
