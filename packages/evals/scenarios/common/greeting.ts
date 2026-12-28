import type { Scenario } from '../../src/types.ts'

export default {
  id: 'common-greeting',
  title: 'Bot trả lời một câu chào trong một lượt',
  area: 'common', harness: 'group',
  steps: [
    { say: { text: 'chào An', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'chào An' } }, reply: { text: 'Chào anh, em là An.' } } },
  ],
  expect: [{ maxRuns: 2 }, { finalText: { bot: 'An', includes: 'Chào anh' } }],
} satisfies Scenario
