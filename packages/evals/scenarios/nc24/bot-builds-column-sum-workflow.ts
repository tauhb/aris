import type { Scenario } from '../../src/types.ts'

/** Lời nhờ 7: cột theo TÊN. Bot đọc bảng và cột qua workflow_guide (section space) rồi dùng tên cột trong biến {{Bước.first.values.Tên}} và chuỗi cột của LẤY/LỌC. */
export default {
  id: 'nc24-bot-builds-column-sum-workflow',
  title: 'Nhờ dựng workflow tính tổng đơn theo khách: bot xem cột của bảng rồi viết tên cột trong biến và công thức',
  area: 'nc24', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'tổng tiền' } }, reply: { toolCall: { name: 'workflow_guide', args: { section: 'space' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'workflow_guide' }, reply: { toolCall: { name: 'save_workflow_draft', args: {
      name: 'Tổng tiền đơn của khách',
      steps: [
        { ref: 'tay', kind: 'trigger.manual', name: 'Bắt đầu', config: { fields: [{ key: 'khach', name: 'Khách', type: 'text' }] } },
        { ref: 'doc', kind: 'table.read', name: 'Đơn của khách', config: { tableId: 'Đơn hàng', filters: [{ column: 'Khách', op: 'eq', value: '{{Bắt đầu.khach}}' }] } },
        { ref: 'tinh', kind: 'data.transform', name: 'Tính tổng', config: { fields: [
          { key: 'dau', name: 'Khách đầu tiên', formula: '{{Đơn của khách.first.values.Khách}}' },
          { key: 'tong', name: 'Tổng tiền', formula: 'TỔNG(LẤY({{Đơn của khách.rows}};"Tổng"))' },
        ] } },
      ],
      edges: [{ from: 'tay', port: 'next', to: 'doc' }, { from: 'doc', port: 'found', to: 'tinh' }],
    } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'save_workflow_draft' }, reply: { text: 'Em đã dựng nháp tính tổng tiền, anh kiểm cột trên canvas rồi xuất bản nhé.' } } },
    { say: { text: 'An ơi dựng workflow tính tổng tiền các đơn của một khách trong bảng Đơn hàng', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'workflow_guide', bot: 'An' } },
    { toolCalled: { name: 'save_workflow_draft', bot: 'An' } },
    { maxToolCalls: { name: 'save_workflow_draft', max: 1 } },
  ],
} satisfies Scenario
