import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-done-report-with-result',
  title: 'An giao việc, đợi Binh trả kết quả rồi mới báo xong: không có nhãn nào',
  area: 'nc5', harness: 'group',
  steps: [
    { say: { text: 'An, nhờ Binh làm báo cáo', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'nhờ Binh làm báo cáo' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Làm báo cáo tuần giúp' } } } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'doanh thu tăng 5%' } }, reply: { text: 'Xong, báo cáo đã hoàn tất: doanh thu tăng 5%.' } } },
    { model: { match: { bot: 'An', afterToolResult: 'message_bot' }, reply: { text: 'Đã giao cho Binh, chờ kết quả.' } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'Làm báo cáo tuần' } }, reply: { text: 'Báo cáo tuần: doanh thu tăng 5%.' } } },
  ],
  expect: [
    { noticeShown: { kind: 'pending', max: 0 } }, { noticeShown: { kind: 'unverified', max: 0 } },
    // Khẳng định dương: An thật sự báo kết quả của Binh, không chỉ là không có nhãn.
    { finalText: { bot: 'An', which: 'last', includes: 'doanh thu tăng 5%' } },
  ],
} satisfies Scenario
