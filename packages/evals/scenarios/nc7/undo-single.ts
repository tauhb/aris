import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc7-undo-single',
  title: 'Hoàn tác lô dọn đêm trả lại mục đã bị bỏ',
  area: 'nc7', harness: 'group',
  setup: { memory: [{ id: 'cu', text: 'Giờ mở cửa: 8h sáng', by: 'review' }, { id: 'moi', text: 'Giờ mở cửa: 9h sáng (thay cho 8h)', by: 'review' }] },
  steps: [
    { model: { match: { kind: 'memory_sweep' }, reply: { text: '{"ops":[{"giu":"moi","bo":["cu"],"loai":"mau_thuan","ly_do":"Giờ mở cửa mới thay cho 8h"}]}' } } },
    { sweepMemory: true },
    { undoLastBatch: true },
  ],
  expect: [{ entryPresent: 'cu' }, { entryPresent: 'moi' }],
} satisfies Scenario
