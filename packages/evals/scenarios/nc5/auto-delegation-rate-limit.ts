import type { Scenario } from '../../src/types.ts'

const JOBS = ['kiểm kho Hà Nội', 'đối soát hoá đơn tháng 9', 'soạn thư mời khách hàng', 'cập nhật bảng giá mới', 'rà lại hợp đồng nhà cung cấp', 'tổng hợp phản hồi khách tuần này', 'lên lịch bảo trì máy chủ', 'viết biên bản họp giao ban', 'chuẩn bị số liệu cho báo cáo quý']
const steps: Scenario['steps'] = []
JOBS.forEach((job, i) => {
  steps.push({ wake: { bot: 'An', text: `An, giao việc ${i + 1} cho Binh: ${job}` } })
  steps.push({ model: { match: { bot: 'An', lastUser: { includes: `giao việc ${i + 1} cho Binh` } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: `Việc số ${i + 1}: ${job}` } } } } })
  steps.push({ model: { match: { bot: 'Binh', lastUser: { includes: `Việc số ${i + 1}:` } }, reply: { text: 'Đã nhận' } } })
  steps.push({ advanceClock: 30_000 })
})

export default {
  id: 'nc5-auto-delegation-rate-limit',
  title: 'Chín việc giao tự động (không có người) giữa An và Binh trong 10 phút: lần thứ chín bị ngắt vì quá dày',
  area: 'nc5', harness: 'group',
  steps,
  expect: [{ chainStopped: { reason: 'rate' } }],
} satisfies Scenario
