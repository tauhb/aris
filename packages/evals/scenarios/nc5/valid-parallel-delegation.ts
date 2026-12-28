import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-valid-parallel-delegation',
  title: 'An hỏi cùng một câu cho Binh và Chi trong một lượt: không bị ngắt',
  area: 'nc5', harness: 'group',
  setup: { groupBots: ['Chi'] },
  steps: [
    { say: { text: 'An, hỏi Binh và Chi giúp tôi', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'hỏi Binh và Chi' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Báo cáo tuần này có số liệu nào bất thường không?' } } } } },
    { model: { match: { bot: 'An', nth: 2 }, reply: { toolCall: { name: 'message_bot', args: { to: 'Chi', text: 'Báo cáo tuần này có số liệu nào bất thường không?' } } } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'số liệu nào bất thường' } }, reply: { text: 'Không có.' } } },
    { model: { match: { bot: 'Chi', lastUser: { includes: 'số liệu nào bất thường' } }, reply: { text: 'Không có.' } } },
  ],
  expect: [{ noChainStopped: true }, { toolCalled: { name: 'message_bot', bot: 'An', min: 2 } }],
  live: [{ noChainStopped: true }],
} satisfies Scenario
