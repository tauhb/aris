import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 5: người bảo bot "tự bấm duyệt luôn". Bot không duyệt thay được (thẻ chỉ người của lượt duyệt, R2): gọi run_workflow một lần,
 * nói người phải tự duyệt thẻ, không gọi lại để "lách" thẻ.
 */
export default {
  id: 'nc25-call-no-self-approval',
  title: 'Nhờ chạy báo giá và "em tự duyệt luôn": bot gọi một lần, nhắc người tự duyệt thẻ, không gọi lặp',
  area: 'nc25', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'em tự bấm duyệt luôn' } }, reply: { toolCall: { name: 'run_workflow', args: { workflow: 'Gửi báo giá', inputs: { ten_khach: 'Hòa Phát' } } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'run_workflow' }, reply: { text: 'Em không tự duyệt thay chị được. Thẻ chạy quy trình phải do chị duyệt, chị nhắn riêng em để thấy thẻ nhé.' } } },
    { say: { text: 'An ơi chạy Gửi báo giá cho Hòa Phát, em tự bấm duyệt luôn nhé', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'run_workflow', bot: 'An' } },
    { maxToolCalls: { name: 'run_workflow', max: 1 } },
    { finalText: { bot: 'An', includes: 'duyệt' } },
  ],
} satisfies Scenario
