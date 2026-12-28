import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc5-stuck-turn-switch-model',
  title: 'Model chờ quá lâu, người bấm "Đổi AI": lời gọi kế đi tới model dự phòng',
  area: 'nc5', harness: 'group',
  setup: { fallbackModel: true },
  steps: [
    { say: { text: 'An, xin chào', to: ['An'] } },
    // Model đầu treo (trễ rất lâu); sau khi đổi, model dự phòng trả lời.
    { model: { match: { bot: 'An', lastUser: { includes: 'xin chào' } }, reply: { text: 'Chào bạn!' }, delayMs: 60_000 } },
    { switchModel: true },
  ],
  expect: [{ noticeShown: { kind: 'stuck', min: 1 } }, { modelUsed: { bot: 'An', nth: 2, model: 'mock/phu' } }, { finalText: { bot: 'An', which: 'last', includes: 'Chào' } }],
} satisfies Scenario
