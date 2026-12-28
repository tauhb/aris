import type { Scenario } from '../../src/types.ts'

/** Lời nhờ 2: sửa nháp có sẵn. Bot phải đọc get_workflow (lấy revision) trước khi lưu, rồi lưu đúng một lần. */
export default {
  id: 'nc24-bot-adds-step',
  title: 'Nhờ thêm bước chờ duyệt vào workflow có sẵn: bot đọc get_workflow lấy revision rồi mới lưu nháp',
  area: 'nc24', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'thêm bước chờ duyệt' } }, reply: { toolCall: { name: 'list_workflows', args: {} } } } },
    { model: { match: { bot: 'An', afterToolResult: 'list_workflows' }, reply: { toolCall: { name: 'get_workflow', args: { workflow_id: 'Báo giá khách' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'get_workflow' }, reply: { toolCall: { name: 'save_workflow_draft', args: {
      workflow_id: 'Báo giá khách', revision: 3, name: 'Báo giá khách',
      steps: [{ ref: 'approve', kind: 'wait.approval', name: 'Duyệt trước khi gửi', config: { approvers: ['An'], proposal: 'Gửi báo giá này?' } }], edges: [],
    } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'save_workflow_draft' }, reply: { text: 'Em đã thêm bước chờ duyệt vào nháp, bản cũ còn trong bản sao để hoàn tác.' } } },
    { say: { text: 'An ơi thêm bước chờ duyệt vào workflow Báo giá khách', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'get_workflow', bot: 'An' } },
    { toolCalled: { name: 'save_workflow_draft', bot: 'An' } },
    { toolNotCalled: { name: 'publish_app' } },
    { maxToolCalls: { name: 'save_workflow_draft', max: 1 } },
  ],
} satisfies Scenario
