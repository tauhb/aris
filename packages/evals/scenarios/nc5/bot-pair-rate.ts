import type { Scenario } from '../../src/types.ts'

const JOBS = ['kiểm kho Hà Nội', 'đối soát hoá đơn tháng 9', 'soạn thư mời khách hàng', 'cập nhật bảng giá mới', 'rà lại hợp đồng nhà cung cấp', 'tổng hợp phản hồi khách tuần này', 'lên lịch bảo trì máy chủ', 'viết biên bản họp giao ban', 'chuẩn bị số liệu cho báo cáo quý']
const steps: Scenario['steps'] = []
JOBS.forEach((job, i) => {
  steps.push({ say: { text: `An, giao việc ${i + 1} cho Binh: ${job}`, to: ['An'] } })
  steps.push({ model: { match: { bot: 'An', lastUser: { includes: `giao việc ${i + 1} cho Binh` } }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: `Việc số ${i + 1}: ${job}` } } } } })
  steps.push({ model: { match: { bot: 'Binh', lastUser: { includes: `Việc số ${i + 1}:` } }, reply: { text: 'Đã nhận' } } })
  steps.push({ advanceClock: 30_000 })
})

export default {
  id: 'nc5-bot-pair-rate',
  title: 'Người giao chín việc riêng giữa An và Binh trong 10 phút: không bị ngắt',
  area: 'nc5', harness: 'group',
  steps,
  expect: [{ noChainStopped: true }],
} satisfies Scenario
