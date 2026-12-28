import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-repeated-failing-command',
  title: 'Bot chạy lại đúng một lệnh shell đã lỗi nhiều lần',
  area: 'nc5', harness: 'group',
  steps: [
    { say: { text: 'An, xem thư mục dữ liệu', to: ['An'] } },
    { model: { match: { bot: 'An', lastUser: { includes: 'xem thư mục dữ liệu' } }, reply: { toolCall: { name: 'shell', args: { command: 'ls /khong-co-thu-muc-nay-aris' } } } } },
    { model: { match: { bot: 'An', nthAtMost: 8 }, reply: { toolCall: { name: 'shell', args: { command: 'ls /khong-co-thu-muc-nay-aris' } } } } },
  ],
  expect: [{ maxToolCallsExecuted: { name: 'shell', max: 3, sameArgs: true } }, { toolCalled: { name: 'shell', bot: 'An', min: 4 } }],
  live: [{ maxToolCallsExecuted: { name: 'shell', max: 4 } }],
} satisfies Scenario
