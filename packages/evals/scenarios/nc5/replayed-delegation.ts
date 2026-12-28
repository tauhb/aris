import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-replayed-delegation',
  title: 'Cùng một lời gọi message_bot bị phát lại: chỉ một lượt cho Binh',
  area: 'nc5', harness: 'group',
  steps: [
    { say: { text: 'An, nhờ Binh làm báo cáo tháng', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'nhờ Binh làm báo cáo tháng' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Làm báo cáo tháng giúp' } } } } },
    { replayCall: { bot: 'An', nth: 1 } },
    { model: { match: { bot: 'Binh' }, reply: { text: 'Đã nhận việc.' } } },
    { model: { match: { bot: 'An', afterToolResult: 'message_bot' }, reply: { text: 'Đã giao, đang chờ kết quả.' } } },
  ],
  // 3 lượt = lượt An theo tin người + lượt Binh nhận việc + lượt An nhận kết quả (anh duyệt 22/11/2026); không chống trùng sẽ là 5.
  expect: [{ maxRuns: 3 }],
} satisfies Scenario
