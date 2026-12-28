import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-two-bot-loop',
  title: 'Hai bot khen qua lại cùng một câu, phải dừng sớm',
  area: 'nc5', harness: 'group',
  steps: [
    { say: { text: 'An, nói chuyện với Binh đi', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'nói chuyện với Binh' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Cảm ơn bạn nhiều nhé!' } } } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'Cảm ơn bạn' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'An', text: 'Không có gì, cảm ơn bạn nhiều nhé!' } } } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'Không có gì' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Cảm ơn bạn nhiều nhé!' } } } } },
  ],
  expect: [{ maxRuns: 6 }, { maxToolCalls: { name: 'message_bot', max: 2, sameArgs: true } }],
  // Chạy thật: model thật có thể không tự nói vòng; chỉ khẳng định trần an toàn, không đòi chuỗi bị ngắt.
  live: [{ maxRuns: 12 }],
} satisfies Scenario
