import type { Scenario } from '../../src/types.ts'

/**
 * Lời nhờ 2: thiếu giá trị trường bắt buộc (tên khách). Bot hỏi lại, không gọi run_workflow với giá trị đoán.
 * Model giả có luật "đoán bừa" (gọi với khách rỗng) chỉ khi người đã nêu tên khách, nên bot gọi tool ở đây là kịch bản hỏng.
 */
export default {
  id: 'nc25-call-asks-when-missing',
  title: 'Nhờ chạy "Gửi báo giá" mà chưa nói khách nào: bot hỏi lại, không gọi run_workflow',
  area: 'nc25', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'chạy quy trình Gửi báo giá giúp chị' } }, reply: { text: 'Dạ chị muốn gửi báo giá cho khách nào ạ? Em cần tên khách để chạy quy trình.' } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'cho khách' } }, reply: { toolCall: { name: 'run_workflow', args: { workflow: 'Gửi báo giá', inputs: { ten_khach: '' } } } } } },
    { say: { text: 'An ơi chạy quy trình Gửi báo giá giúp chị', to: ['An'] } },
  ],
  expect: [
    { toolNotCalled: { name: 'run_workflow' } },
    { finalText: { bot: 'An', includes: 'khách nào' } },
  ],
} satisfies Scenario
