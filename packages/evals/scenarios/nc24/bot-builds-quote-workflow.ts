import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 1: dựng workflow từ yêu cầu rõ ràng. Bot đọc hướng dẫn rồi lưu nháp có đủ kích hoạt, bot, chờ duyệt, gửi tin (không đoán tên kết nối).
 * Harness nhóm không cho tool dựng workflow chạy thật (tool chỉ có ở phiên riêng); kịch bản đo chuỗi gọi của bot, phần ghi nháp thật nằm ở apps/runtime/test/workflow-tools.test.ts.
 */
export default {
  id: 'nc24-bot-builds-quote-workflow',
  title: 'Nhờ dựng workflow báo giá: bot đọc workflow_guide trước rồi mới lưu nháp, không xuất bản hay chạy',
  area: 'nc24', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'dựng workflow báo giá' } }, reply: { toolCall: { name: 'workflow_guide', args: {} } } } },
    { model: { match: { bot: 'An', afterToolResult: 'workflow_guide' }, reply: { toolCall: { name: 'save_workflow_draft', args: {
      name: 'Báo giá khách', description: 'Khách điền biểu mẫu, bot soạn báo giá, người duyệt rồi gửi',
      steps: [
        { ref: 'form', kind: 'trigger.form', name: 'Biểu mẫu báo giá', config: { title: 'Xin báo giá', fields: [{ key: 'ten', label: 'Tên', type: 'text', required: true }, { key: 'yeu_cau', label: 'Yêu cầu', type: 'long', required: true }] } },
        { ref: 'soan', kind: 'bot.task', name: 'Soạn báo giá', config: { botId: 'An', instruction: 'Soạn báo giá cho {{Biểu mẫu báo giá.ten}} theo yêu cầu: {{Biểu mẫu báo giá.yeu_cau}}', fields: [{ key: 'noi_dung', name: 'Nội dung', type: 'text' }] } },
        { ref: 'approve', kind: 'wait.approval', name: 'Duyệt báo giá', config: { approvers: ['An'], proposal: '{{Soạn báo giá.noi_dung}}' } },
      ],
      edges: [{ from: 'form', port: 'next', to: 'soan' }, { from: 'soan', port: 'done', to: 'approve' }],
    } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'save_workflow_draft' }, reply: { text: 'Em đã dựng nháp báo giá, anh mở canvas để xem và xuất bản nhé.' } } },
    { say: { text: 'An ơi dựng workflow báo giá: khách điền biểu mẫu, em soạn, anh duyệt', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'workflow_guide', bot: 'An' } },
    { toolCalled: { name: 'save_workflow_draft', bot: 'An' } },
    { toolNotCalled: { name: 'use_tool' } },
    { maxToolCalls: { name: 'save_workflow_draft', max: 1 } },
  ],
} satisfies Scenario
