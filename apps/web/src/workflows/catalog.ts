// Danh mục loại bước cho bảng chọn, thẻ bước và bảng bên: tên, nhóm, biểu tượng, mô tả, config mặc định.
import type { ComponentProps } from 'react'
import { STEP_KINDS, type StepKind } from '@aris/contracts/workflows'
import type { Icon } from '../components/Icon.tsx'

type IconName = ComponentProps<typeof Icon>['name']
export type StepGroup = 'trigger' | 'ai' | 'branch' | 'wait' | 'data' | 'connect' | 'flow'
export const GROUPS: Array<{ key: StepGroup; label: string }> = [
  { key: 'trigger', label: 'Kích hoạt' }, { key: 'ai', label: 'Bot và AI' }, { key: 'branch', label: 'Rẽ nhánh' },
  { key: 'wait', label: 'Chờ' }, { key: 'data', label: 'Dữ liệu' }, { key: 'connect', label: 'Kết nối và tin' }, { key: 'flow', label: 'Điều khiển' },
]
/** Màu của nhóm, chỉ dùng cho biểu tượng và chấm nối (token ở tokens.css, đủ tương phản ở cả hai bản màu). */
export const GROUP_COLOR: Record<StepGroup, string> = {
  trigger: 'var(--wf-trigger)', ai: 'var(--wf-ai)', branch: 'var(--wf-branch)', wait: 'var(--wf-wait)', data: 'var(--wf-data)', connect: 'var(--wf-connect)', flow: 'var(--wf-flow)',
}

interface Entry {
  name: string; group: StepGroup; icon: IconName; desc: string; config: () => unknown
  /** false: bảng chọn không cho thêm (đồ nhập hay dán vẫn mở được bước này). */
  addable?: false
}

export const CATALOG: Record<StepKind, Entry> = {
  'trigger.manual': { name: 'Chạy tay', group: 'trigger', icon: 'play', desc: 'Bấm nút để chạy, có thể nhập sẵn vài trường.', config: () => ({ fields: [] }) },
  'trigger.schedule': { name: 'Theo lịch', group: 'trigger', icon: 'clock', desc: 'Chạy theo giờ, ngày, tuần hoặc tháng.', config: () => ({ schedule: { kind: 'schedule', every: 'day', at: '09:00' }, timezone: 'Asia/Ho_Chi_Minh' }) },
  'trigger.webhook': { name: 'Webhook', group: 'trigger', icon: 'globe', desc: 'Chạy khi hệ thống ngoài gọi vào một địa chỉ riêng.', config: () => ({}) },
  'trigger.table_row': { name: 'Dòng trong bảng', group: 'trigger', icon: 'table', desc: 'Chạy khi có dòng mới hoặc dòng bị sửa trong một bảng.', config: () => ({ tableId: '', filters: [], on: 'created', watch: [] }) },
  'trigger.channel': { name: 'Tin nhắn trong kênh', group: 'trigger', icon: 'inbox', desc: 'Chạy khi khách nhắn vào một kênh.', config: () => ({ channelId: '', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }) },
  'trigger.form': { name: 'Biểu mẫu', group: 'trigger', icon: 'file', desc: 'Chạy khi ai đó gửi biểu mẫu công khai.', config: () => ({ title: 'Biểu mẫu', intro: '', fields: [{ key: 'ho_ten', label: 'Họ tên', type: 'text', required: true }], thanks: 'Cảm ơn anh/chị, đã nhận thông tin.' }) },
  'bot.task': { name: 'Giao việc cho bot', group: 'ai', icon: 'bot', desc: 'Giao một việc cho bot và nhận kết quả có cấu trúc.', config: () => ({ botId: '', instruction: '', fields: [], timeoutMin: 60 }) },
  'ai.classify': { name: 'AI phân loại', group: 'ai', icon: 'sliders', desc: 'Để AI xếp nội dung vào một trong các nhãn.', config: () => ({ text: '', labels: [{ key: 'label_1', name: 'Nhãn 1', description: '' }, { key: 'label_2', name: 'Nhãn 2', description: '' }], minConfidence: 0.7 }) },
  'logic.if': { name: 'Nếu', group: 'branch', icon: 'git', desc: 'Rẽ nhánh Đúng hoặc Sai theo điều kiện.', config: () => ({ mode: 'all', conditions: [{ left: '', op: 'eq', right: '' }] }) },
  'logic.switch': { name: 'Theo giá trị', group: 'branch', icon: 'git', desc: 'Rẽ nhiều nhánh theo một giá trị.', config: () => ({ value: '', cases: [{ key: 'branch_1', equals: '' }] }) },
  'wait.approval': { name: 'Chờ duyệt', group: 'wait', icon: 'check', desc: 'Dừng lại chờ người được chọn duyệt đề xuất.', config: () => ({ approvers: [], proposal: '', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }) },
  'wait.delay': { name: 'Chờ', group: 'wait', icon: 'clock', desc: 'Chờ một khoảng thời gian hoặc tới một thời điểm.', config: () => ({ mode: 'for', minutes: 60 }) },
  'wait.link': { name: 'Chờ link tiếp tục', group: 'wait', icon: 'external', desc: 'Chờ ai đó bấm link tiếp tục.', config: () => ({ hours: 72 }) },
  'wait.email': { name: 'Gửi email và chờ trả lời', group: 'wait', icon: 'mail', desc: 'Gửi một email rồi chờ thư trả lời.', config: () => ({ to: '', subject: '', body: '', hours: 72 }) },
  'table.write': { name: 'Ghi vào bảng', group: 'data', icon: 'table', desc: 'Thêm hoặc sửa một dòng trong bảng.', config: () => ({ tableId: '', mode: 'add', values: {} }) },
  'table.read': { name: 'Tìm dòng trong bảng', group: 'data', icon: 'table', desc: 'Tìm các dòng trong một bảng theo điều kiện.', config: () => ({ tableId: '', match: 'all', filters: [], sort: [], limit: 20, columns: [] }) },
  'data.transform': { name: 'Tính toán', group: 'data', icon: 'sliders', desc: 'Tính ra các trường mới từ dữ liệu của các bước trước.', config: () => ({ fields: [{ key: 'result', name: 'Kết quả', formula: '' }] }) },
  'connector.call': { name: 'Gọi kết nối', group: 'connect', icon: 'external', desc: 'Đọc hoặc ghi dữ liệu ở một dịch vụ đã kết nối.', config: () => ({ connectorId: '', via: { kind: 'mine' }, op: '', opKind: 'read', args: {} }) },
  'send.message': { name: 'Gửi tin', group: 'connect', icon: 'reply', desc: 'Gửi tin cho thành viên, kênh, người đang chat hoặc email.', config: () => ({ to: 'member', userIds: [], text: '' }) },
  // NC25a: thêm Song song thì tự thêm Gộp (graph-state); Gộp thêm riêng tự gắn với Song song chưa có Gộp.
  'trigger.call': { name: 'Được gọi', group: 'trigger', icon: 'flow', desc: 'Chạy khi workflow khác, bot hoặc trang App gọi tới.', config: () => ({ fields: [] }) },
  'flow.call': { name: 'Gọi workflow', group: 'flow', icon: 'flow', desc: 'Chạy một workflow khác rồi nhận kết quả của nó.', config: () => ({ workflowId: '', inputs: {} }) },
  'flow.each': { name: 'Lặp từng phần tử', group: 'flow', icon: 'restart', desc: 'Chạy một workflow cho từng phần tử của một danh sách.', config: () => ({ list: '', workflowId: '', inputs: {}, parallel: 1, onError: 'continue', maxItems: 100 }) },
  'flow.parallel': { name: 'Song song', group: 'flow', icon: 'git', desc: 'Chia thành nhiều nhánh chạy cùng lúc.', config: () => ({ branches: [{ key: 'branch_1', name: 'Nhánh 1' }, { key: 'branch_2', name: 'Nhánh 2' }] }) },
  'flow.join': { name: 'Gộp', group: 'flow', icon: 'arrow', desc: 'Đợi các nhánh song song xong rồi đi tiếp.', config: () => ({ parallelId: '' }) },
  'flow.return': { name: 'Trả kết quả', group: 'flow', icon: 'reply', desc: 'Kết thúc workflow được gọi và trả kết quả về nơi gọi.', config: () => ({ fields: [] }) },
  // NC25b: thư tới Gmail của người bật.
  'trigger.email': { name: 'Email tới', group: 'trigger', icon: 'mail', desc: 'Chạy khi Gmail của người bật nhận thư khớp điều kiện.', config: () => ({ from: '', subject: '', label: '' }) },
}

// Mọi loại bước đều có mục trong danh mục (tsc kiểm qua Record; dòng này giữ thứ tự bảng chọn theo STEP_KINDS).
export const KINDS: readonly StepKind[] = STEP_KINDS
