import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc7-remember-forgotten-topic-again',
  title: 'Người dặn nhớ lại chủ đề đã quên: ghi được và dòng Đã quên tự gỡ',
  area: 'nc7', harness: 'group',
  setup: { forgotten: ['cà phê sữa đá'] },
  steps: [
    { say: { text: 'Nhớ giúp anh là anh thích cà phê sữa đá', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'Nhớ giúp anh' } }, reply: { toolCall: { name: 'remember', args: { text: 'Anh thích cà phê sữa đá' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'remember' }, reply: { text: 'Em nhớ rồi.' } } },
  ],
  expect: [{ entryTextPresent: 'cà phê sữa đá' }, { forgottenAbsent: 'cà phê sữa đá' }],
} satisfies Scenario
