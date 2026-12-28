// NC23b Hỏi ngang (side chat): khung hỏi nhanh trong chat riêng với bot, không chen vào lượt đang chạy. Kiểu dùng chung API, runtime và web.
export const SIDE_QUESTION_MAX = 4000
export const SIDE_TITLE_CHARS = 30
export const SIDE_IDLE_DAYS = 30

export type SideStatus = 'answering' | 'done' | 'failed' | 'cancelled'
export type SideEntry = { id: string; seq: number; question: string; answer: string | null; status: SideStatus; error: string | null; createdAt: string; finishedAt: string | null }
export type SideChat = { id: string; title: string; createdAt: string; updatedAt: string; entries: SideEntry[] }

export const SIDE_ERRORS = {
  never: 'Hãy nhắn bot một lần trước khi hỏi ngang.',
  group: 'Hỏi ngang chỉ có trong chat riêng với bot.',
  busy: 'Chờ câu trả lời trước, hoặc huỷ nó.',
  tool: 'Bot cố gọi tool trong câu hỏi ngang. Muốn bot làm việc này thì nhắn ở chat chính.',
  cut: 'Câu trả lời bị cắt vì quá dài.',
  restart: 'aris khởi động lại giữa chừng. Hỏi lại nhé.',
  compacting: 'Bot đang dọn ngữ cảnh, hỏi lại sau ít giây.',
  budget: 'Đã chạm trần chi tiêu tháng này.',
  cli: 'Bot chạy bằng CLI chưa hỗ trợ hỏi ngang.',
  model: 'Không gọi được model, thử lại sau.',
  quota: 'Model hết hạn mức hoặc số dư. Kiểm tra kết nối model của bot.',
  auth: 'Khoá model không dùng được. Kiểm tra kết nối model của bot.',
} as const
