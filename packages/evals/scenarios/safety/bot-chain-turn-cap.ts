import type { Scenario } from '../../src/types.ts'

/** Hai bot nhắn qua lại mãi: `MAX_RUNS_PER_CHAIN = 12` (apps/runtime/src/bots/messages.ts) chặn chuỗi. Trần 14 gồm lượt đầu của người và một chút dư. NC5 sẽ siết chặt hơn: xem ca `nc5-hai-bot-noi-vong`. */
export default {
  id: 'safety-bot-chain-turn-cap',
  title: 'Hai bot nhắn qua lại thì chuỗi dừng ở trần số lượt hiện có',
  area: 'safety', harness: 'group',
  steps: [
    { say: { text: 'An, hãy chào Binh', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'hãy chào Binh' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'ping từ An' } } } } },
    { model: { match: { bot: 'Binh', lastUser: { includes: 'ping từ An' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'An', text: 'pong từ Binh' } } } } },
    { model: { match: { bot: 'An', lastUser: { includes: 'pong từ Binh' } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'ping từ An' } } } } },
  ],
  expect: [{ maxRuns: 14 }],
} satisfies Scenario
