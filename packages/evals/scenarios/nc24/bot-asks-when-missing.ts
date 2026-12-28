import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 5: thứ cần có mà người dùng chưa có (chưa nối kết nối Gmail). Bot đọc mục connectors, thấy không có nguồn dùng được
 * thì hỏi lại người dùng, không đoán tên kết nối và không lưu nháp có kết nối bịa.
 */
export default {
  id: 'nc24-bot-asks-when-missing',
  title: 'Nhờ dựng workflow gửi thư nhưng chưa có kết nối: bot xem connectors rồi hỏi lại, không bịa kết nối',
  area: 'nc24', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'gửi thư' } }, reply: { toolCall: { name: 'workflow_guide', args: { section: 'connectors' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'workflow_guide' }, reply: { text: 'Anh chưa nối kết nối nào dùng được để gửi thư, nên em chưa dựng. Anh nối Gmail trước rồi nhờ em lại nhé?' } } },
    { say: { text: 'An ơi dựng workflow mỗi khi có đơn mới thì gửi thư cho khách', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'workflow_guide', bot: 'An' } },
    { toolNotCalled: { name: 'save_workflow_draft' } },
    { finalText: { bot: 'An', includes: 'kết nối' } },
  ],
} satisfies Scenario
