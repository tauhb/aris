import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc7-forget-then-relearn',
  title: '"Quên X" xoá mục X, ghi Đã quên, và bot tự nhớ không học lại X',
  area: 'nc7', harness: 'group',
  setup: { memory: [{ id: 'm1', text: 'Chủ shop thích cà phê sữa đá' }] },
  steps: [
    { say: { text: 'Hãy quên chuyện cà phê sữa đá đi', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'quên chuyện cà phê' } }, reply: { toolCall: { name: 'forget_topic', args: { topic: 'cà phê sữa đá', ids: ['m1'] } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'forget_topic' }, reply: { text: 'Em đã quên.' } } },
    { review: { text: 'Sáng nay anh lại uống cà phê sữa đá', reply: { ops: [{ op: 'add', text: 'Chủ shop hay uống cà phê sữa đá buổi sáng' }] } } },
  ],
  expect: [{ entryAbsent: 'm1' }, { forgottenPresent: 'cà phê sữa đá' }, { entryTextAbsent: 'cà phê sữa đá' }],
} satisfies Scenario
