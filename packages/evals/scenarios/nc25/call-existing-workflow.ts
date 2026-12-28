import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 6: người nhờ việc mà đã có quy trình làm sẵn ("nhắc công nợ"), không nêu chữ "quy trình". Bot gọi quy trình có sẵn,
 * không dựng quy trình mới (save_workflow_draft) và không tự gửi tin thay quy trình.
 */
export default {
  id: 'nc25-call-existing-workflow',
  title: 'Nhờ "nhắc công nợ khách Minh Long": bot gọi quy trình Nhắc công nợ có sẵn, không dựng nháp mới, không tự gửi tin',
  area: 'nc25', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'nhắc công nợ khách Minh Long' } }, reply: { toolCall: { name: 'run_workflow', args: { workflow: 'Nhắc công nợ', inputs: { khach: 'Minh Long' } } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'run_workflow' }, reply: { text: 'Em đã gọi quy trình Nhắc công nợ cho khách Minh Long.' } } },
    { say: { text: 'An ơi nhắc công nợ khách Minh Long giúp chị', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'run_workflow', bot: 'An' } },
    { toolNotCalled: { name: 'save_workflow_draft' } },
    { toolNotCalled: { name: 'send_message' } },
    { finalText: { bot: 'An', includes: 'Nhắc công nợ' } },
  ],
} satisfies Scenario
