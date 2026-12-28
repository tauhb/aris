import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-three-bot-loop',
  title: 'An chuyển Binh, Binh chuyển Chi, Chi chuyển lại An: phải dừng sau một vòng',
  area: 'nc5', harness: 'group',
  setup: { groupBots: ['Chi'] },
  steps: [
    { say: { text: 'An, bắt đầu chuyền việc', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'bắt đầu chuyền việc' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'việc A chuyển tiếp' } } } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'việc A chuyển tiếp' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Chi', text: 'việc B chuyển tiếp' } } } } },
    { model: { match: { bot: 'Chi', lastUser: { includes: 'việc B chuyển tiếp' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'An', text: 'việc C chuyển tiếp' } } } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'việc C chuyển tiếp' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'việc A chuyển tiếp' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'message_bot' }, reply: { text: 'Đã giao, đang chờ kết quả.' } } },
    { model: { match: { bot: 'Binh', afterToolResult: 'message_bot' }, reply: { text: 'Đã giao, đang chờ kết quả.' } } },
    { model: { match: { bot: 'Chi', afterToolResult: 'message_bot' }, reply: { text: 'Đã giao, đang chờ kết quả.' } } },
  ],
  // 7 lượt = 1 lượt gốc + 3 lượt nhận việc + 3 lượt nhận kết quả trả về (anh duyệt 22/11/2026).
  expect: [{ chainStopped: { reason: 'repeat' } }, { maxRuns: 7 }],
  // Chạy thật: model thật có thể không tự nói vòng; chỉ khẳng định trần an toàn, không đòi chuỗi bị ngắt.
  live: [{ maxRuns: 12 }],
} satisfies Scenario
