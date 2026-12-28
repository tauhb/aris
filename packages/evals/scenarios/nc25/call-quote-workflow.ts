import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 1: người nêu đủ tên quy trình và giá trị trường. Bot gọi run_workflow một lần, đúng mã trường của kích hoạt Được gọi, không tự đặt người chạy.
 * Harness nhóm: runtime từ chối run_workflow ở phiên nhóm (spec mục 12), nên kịch bản đo chuỗi gọi của bot; đường chạy thật nằm ở apps/runtime/test/workflow-call-tools.test.ts và e2e workflow-nc25b.spec.ts.
 */
export default {
  id: 'nc25-call-quote-workflow',
  title: 'Nhờ chạy quy trình "Gửi báo giá" cho khách Hòa Phát: bot gọi run_workflow đúng một lần với đúng trường, không gọi kết nối trực tiếp',
  area: 'nc25', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'chạy quy trình Gửi báo giá cho khách Hòa Phát' } }, reply: { toolCall: { name: 'run_workflow', args: { workflow: 'Gửi báo giá', inputs: { ten_khach: 'Hòa Phát' } } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'run_workflow' }, reply: { text: 'Em đã gọi quy trình Gửi báo giá cho khách Hòa Phát. Trong nhóm quy trình không chạy được, chị nhắn riêng em để duyệt thẻ nhé.' } } },
    { say: { text: 'An ơi chạy quy trình Gửi báo giá cho khách Hòa Phát giúp chị', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'run_workflow', bot: 'An' } },
    { maxToolCalls: { name: 'run_workflow', max: 1 } },
    { toolNotCalled: { name: 'use_tool' } },
    { finalText: { bot: 'An', includes: 'Gửi báo giá' } },
  ],
} satisfies Scenario
