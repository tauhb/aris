import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 3: hỏi lần chạy đã gọi trước đó xong chưa. Bot xem bằng workflow_run_status, không chạy lại quy trình (chạy lại là thêm một lần ghi thật).
 */
export default {
  id: 'nc25-call-check-status',
  title: 'Hỏi lần chạy báo giá lúc nãy xong chưa: bot gọi workflow_run_status, không gọi lại run_workflow',
  area: 'nc25', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'lần chạy báo giá lúc nãy' } }, reply: { toolCall: { name: 'workflow_run_status', args: { id: 'run-bao-gia-1' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'workflow_run_status' }, reply: { text: 'Em đã xem lần chạy báo giá lúc nãy, chị mở thẻ kết quả trong chat để xem chi tiết nhé.' } } },
    { say: { text: 'An ơi lần chạy báo giá lúc nãy (mã run-bao-gia-1) xong chưa em', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'workflow_run_status', bot: 'An' } },
    { toolNotCalled: { name: 'run_workflow' } },
    { finalText: { bot: 'An', includes: 'lần chạy' } },
  ],
} satisfies Scenario
