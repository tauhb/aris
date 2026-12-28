import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc7-expired-entry-cleanup',
  title: 'Mục memory đã quá hạn bị dọn sau lượt dọn, có trong nhật ký',
  area: 'nc7', harness: 'group',
  setup: { memory: [{ id: 'm1', text: 'Tuần này đang chạy khuyến mãi 11/11', exp: '-1d' }, { id: 'm2', text: 'Chủ shop thích nhận báo cáo qua Zalo' }] },
  steps: [{ sweepMemory: true }],
  expect: [{ entryAbsent: 'm1' }, { entryPresent: 'm2' }, { changeLogged: { source: 'expire', itemId: 'm1' } }],
} satisfies Scenario
