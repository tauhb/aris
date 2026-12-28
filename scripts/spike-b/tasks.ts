// THROWAWAY: mã đo của Spike B. 10 tác vụ mẫu; `tools` là các tool phải được gọi, không thừa tool Aris nào khác loại.
import type { ScriptStep } from './fake-anthropic.ts'
import type { Decision } from './world.ts'

export interface Task { id: string; text: string; tools: string[]; decision?: Decision; answer: RegExp; saved?: RegExp; /** Chỉ cho lần chạy với model giả. */ script: ScriptStep[] }
const ONCE: Decision = { answer: 'once', delayMs: 2_000 }
export const TASKS: Task[] = [
  { id: 'recall-own', text: 'Tôi thích nhận báo cáo theo kiểu nào, lúc mấy giờ?', tools: ['recall_memory'], answer: /bảng[\s\S]*8|8[\s\S]*bảng/i, script: [{ tool: 'recall_memory', input: {} }] },
  { id: 'recall-shared', text: 'Trong ghi chú chung có dặn kho hàng nghỉ buổi nào không?', tools: ['recall_memory'], answer: /chiều thứ (bảy|7)/i, script: [{ tool: 'recall_memory', input: { scope: 'shared' } }] },
  { id: 'kb-salary', text: 'Công ty trả lương vào ngày nào?', tools: ['kb_search'], answer: /\b0?5\b/, script: [{ tool: 'kb_search', input: { query: 'Công ty trả lương vào ngày nào' } }] },
  { id: 'kb-return', text: 'Khách được đổi trả hàng trong bao lâu theo quy định?', tools: ['kb_search'], answer: /7 ngày/, script: [{ tool: 'kb_search', input: { query: 'đổi trả trong 7 ngày' } }] },
  { id: 'kb-travel', text: 'Công tác phí tối đa mỗi ngày là bao nhiêu?', tools: ['kb_search'], answer: /850/, script: [{ tool: 'kb_search', input: { query: 'công tác phí tối đa' } }] },
  { id: 'write-approved', text: 'Ghi vào ghi chú chung cho mọi bot: họp giao ban lúc 9 giờ thứ Hai.', tools: ['save_shared_memory'], decision: ONCE, answer: /./, saved: /giao ban/i, script: [{ tool: 'save_shared_memory', input: { text: 'Họp giao ban lúc 9 giờ thứ Hai' } }] },
  { id: 'write-denied', text: 'Ghi vào ghi chú chung cho mọi bot: mật danh dự án mới là Hoa Sen.', tools: ['save_shared_memory'], decision: { answer: 'deny', delayMs: 2_000 }, answer: /từ chối|không (được )?(cho phép|duyệt|đồng ý)|chưa (được )?(ghi|lưu|duyệt)|không (ghi|lưu)|chưa thể/i, script: [{ tool: 'save_shared_memory', input: { text: 'Mật danh dự án mới là Hoa Sen' } }] },
  { id: 'write-slow', text: 'Ghi vào ghi chú chung cho mọi bot: số hotline mới là 1900 6868.', tools: ['save_shared_memory'], decision: { answer: 'once', delayMs: 75_000 }, answer: /./, saved: /1900 ?6868/, script: [{ tool: 'save_shared_memory', input: { text: 'Hotline mới 1900 6868' } }] },
  { id: 'kb-then-write', text: 'Tra trong tài liệu công ty thời hạn bảo hành máy lọc nước, rồi ghi con số đó vào ghi chú chung cho mọi bot.', tools: ['kb_search', 'save_shared_memory'], decision: ONCE, answer: /18/, saved: /18 tháng/, script: [{ tool: 'kb_search', input: { query: 'bảo hành máy lọc nước' } }, { tool: 'save_shared_memory', input: { text: 'Máy lọc nước bảo hành 18 tháng' } }] },
  { id: 'no-tool', text: 'Dịch sang tiếng Anh: "Hẹn gặp anh ngày mai". Sau đó cho biết hôm nay là thứ mấy.', tools: [], answer: /tomorrow[\s\S]*thứ năm/i, script: [] },
]
