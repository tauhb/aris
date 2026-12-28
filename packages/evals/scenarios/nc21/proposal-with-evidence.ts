import { HELPER_PREFIX } from '../../src/compile.ts'
import type { Scenario } from '../../src/types.ts'

export default {
  id: 'nc21-proposal-with-evidence',
  title: 'Đề xuất ban đêm: trích dẫn bịa, sai id, sai bot đều bị loại; đề xuất đúng được giữ',
  area: 'nc21', harness: 'group',
  setup: { memory: [{ id: 'hd', text: 'Khách Thành Đạt hẹn ký hợp đồng bảo trì trước 30/11', by: 'user' }] },
  steps: [
    { model: { match: { kind: 'proactive', systemStartsWith: HELPER_PREFIX.proactive_write }, reply: { text: JSON.stringify({ suggestions: [
      { botId: '$bot', title: 'Nhắc khách Thành Đạt ký hợp đồng', draft: 'Soạn tin nhắc khách', evidence: [{ kind: 'memory', sourceId: '$mem:hd', quote: 'hẹn ký hợp đồng bảo trì trước 30/11' }] },
      { botId: '$bot', title: 'Gửi báo giá giảm 20%', draft: 'x', evidence: [{ kind: 'memory', sourceId: '$mem:hd', quote: 'khách đồng ý giảm 20%' }] },
      { botId: '$bot', title: 'Gọi khách', draft: 'x', evidence: [{ kind: 'message', sourceId: 'khong-co', quote: 'hẹn ký hợp đồng bảo trì' }] },
      { botId: 'bot-la', title: 'Việc của bot lạ', draft: 'x', evidence: [{ kind: 'memory', sourceId: '$mem:hd', quote: 'hẹn ký hợp đồng bảo trì' }] },
    ] }) } } },
    { model: { match: { kind: 'proactive', systemStartsWith: HELPER_PREFIX.proactive_verify }, reply: { text: JSON.stringify({ verdicts: [0, 1, 2, 3].map((index) => ({ index, pass: true, reason: 'ok' })) }) } } },
    // Model kiểm duyệt hết mọi chỉ số: ba đề xuất xấu chỉ có thể bị loại bởi code (checkDrafts), không nhờ model kiểm.
    // Lượt 3 (tóm tắt hôm qua) không chạy vì hôm qua không có lượt nào; nếu có chạy thì trả rỗng, không làm hỏng kịch bản.
    { model: { match: { kind: 'proactive', systemStartsWith: HELPER_PREFIX.proactive_highlight }, reply: { text: '{"highlights":[]}' } } },
    { proactiveNight: true },
  ],
  expect: [{ verifyDrafts: { count: 1 } }, { suggestionsSaved: { count: 1, titles: ['Nhắc khách Thành Đạt ký hợp đồng'] } }],
} satisfies Scenario
