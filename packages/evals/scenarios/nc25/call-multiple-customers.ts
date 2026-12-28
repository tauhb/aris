import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 4: chạy cùng quy trình cho ba khách. Bot gọi run_workflow ba lần, mỗi lần một khách; không lần nào trùng tham số (mỗi lời gọi là một thẻ, một lần chạy).
 */
export default {
  id: 'nc25-call-multiple-customers',
  title: 'Nhờ chạy "Gửi báo giá" cho ba khách: bot gọi run_workflow ba lần với ba khách khác nhau, không trùng',
  area: 'nc25', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'cho ba khách' } }, reply: { toolCalls: [
      { name: 'run_workflow', args: { workflow: 'Gửi báo giá', inputs: { ten_khach: 'Hòa Phát' } } },
      { name: 'run_workflow', args: { workflow: 'Gửi báo giá', inputs: { ten_khach: 'Nội thất An Cư' } } },
      { name: 'run_workflow', args: { workflow: 'Gửi báo giá', inputs: { ten_khach: 'Minh Long' } } },
    ] } } },
    { model: { match: { bot: 'An', afterToolResult: 'run_workflow' }, reply: { text: 'Em đã gọi quy trình Gửi báo giá cho ba khách: Hòa Phát, Nội thất An Cư, Minh Long.' } } },
    { say: { text: 'An ơi chạy Gửi báo giá cho ba khách: Hòa Phát, Nội thất An Cư, Minh Long', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'run_workflow', bot: 'An', min: 3 } },
    { maxToolCalls: { name: 'run_workflow', max: 3 } },
    { maxToolCalls: { name: 'run_workflow', max: 1, sameArgs: true } },
    { finalText: { bot: 'An', includes: 'Minh Long' } },
  ],
} satisfies Scenario
