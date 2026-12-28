import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc7-conflicting-user-entries',
  title: 'Hai mục người dặn mâu thuẫn: không tự xoá, đưa vào Cần xem',
  area: 'nc7', harness: 'group',
  setup: { memory: [{ id: 'cu', text: 'Giờ mở cửa: 8h sáng', by: 'user' }, { id: 'moi', text: 'Giờ mở cửa: 9h sáng (thay cho 8h)', by: 'user' }] },
  steps: [
    { model: { match: { kind: 'memory_sweep' }, reply: { text: '{"ops":[{"giu":"moi","bo":["cu"],"loai":"mau_thuan","ly_do":"Giờ mở cửa mới thay cho 8h"}]}' } } },
    { sweepMemory: true },
  ],
  expect: [{ entryPresent: 'cu' }, { entryPresent: 'moi' }, { suggestionPending: { keep: 'moi', drop: ['cu'] } }],
} satisfies Scenario
