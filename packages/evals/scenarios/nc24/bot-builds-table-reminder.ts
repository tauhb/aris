import type { Scenario } from '../../src/types.ts'

/** Lời nhờ 3: lịch + đọc bảng + nhắn người. Bot xem bảng và cột dùng được qua workflow_guide (section space) trước khi đặt tên cột. */
export default {
  id: 'nc24-bot-builds-table-reminder',
  title: 'Nhờ dựng workflow mỗi sáng đọc bảng và nhắn người: bot xem bảng, cột dùng được trước khi lưu nháp',
  area: 'nc24', harness: 'group',
  steps: [
    { model: { match: { bot: 'An', lastUser: { includes: 'mỗi sáng' } }, reply: { toolCall: { name: 'workflow_guide', args: { section: 'space' } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'workflow_guide' }, reply: { toolCall: { name: 'save_workflow_draft', args: {
      name: 'Nhắc đơn mới mỗi sáng',
      steps: [
        { ref: 'lich', kind: 'trigger.schedule', name: 'Mỗi sáng', config: { schedule: { kind: 'schedule', every: 'day', at: '08:00' }, timezone: 'Asia/Ho_Chi_Minh' } },
        { ref: 'doc', kind: 'table.read', name: 'Đơn mới', config: { tableId: 'Đơn hàng', filters: [{ column: 'Trạng thái', op: 'eq', value: 'Mới' }] } },
        { ref: 'nhan', kind: 'send.message', name: 'Báo người phụ trách', config: { to: 'member', userIds: ['An'], text: 'Có đơn mới cần xử lý' } },
      ],
      edges: [{ from: 'lich', port: 'next', to: 'doc' }, { from: 'doc', port: 'found', to: 'nhan' }],
    } } } } },
    { model: { match: { bot: 'An', afterToolResult: 'save_workflow_draft' }, reply: { text: 'Em đã dựng nháp, anh kiểm tên bảng và cột trên canvas rồi xuất bản.' } } },
    { say: { text: 'An ơi mỗi sáng 8h đọc bảng Đơn hàng, có đơn mới thì nhắn tôi', to: ['An'] } },
  ],
  expect: [
    { toolCalled: { name: 'workflow_guide', bot: 'An' } },
    { toolCalled: { name: 'save_workflow_draft', bot: 'An' } },
    { toolNotCalled: { name: 'schedule_create' } },
  ],
} satisfies Scenario
