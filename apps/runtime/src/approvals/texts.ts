/** Thẻ duyệt (của aris và của máy ngoài 2E) không ai bấm trong 24 giờ thì coi như từ chối. Hạn do CardSweeper tính từ DB; hằng số này chỉ là giá trị nói rõ. */
export const APPROVAL_TIMEOUT_MS = 24 * 60 * 60_000

/** Lời trả model khi thao tác không được chạy. */
export const DENIED = {
  user: 'Người dùng từ chối thao tác này; đừng thử lại cùng thao tác, hỏi người dùng nếu cần.',
  timeout: 'Người dùng chưa duyệt trong 24 giờ; thao tác chưa chạy.',
  cancelled: 'Người dùng đã nhắn tin khác; thao tác chưa chạy. Thẻ trước đã bị bỏ, hỏi lại nếu cần.',
} as const

/** Ghi chú của lượt đỗ mà mọi thao tác đều không được duyệt. */
export const PARKED_DENIED_NOTE = 'Thao tác chờ duyệt không được duyệt nên chưa chạy.'
/** Lượt mất runtime khi thao tác đã duyệt nóng có thể đang chạy dở: không chạy lại, người dùng kiểm tra trước. */
export const UNKNOWN_AFTER_APPROVAL = 'Không rõ thao tác đã duyệt đã xong chưa vì hệ thống ngắt giữa chừng. Hãy kiểm tra kết quả trước khi nhờ lại.'

/** Lời gọi lặp của thẻ đỗ còn chờ người, và của quyền đã dùng rồi (thao tác có thể đã chạy): không chạy. */
export const PARKED_WAITING = 'Thao tác này còn chờ người dùng duyệt nên chưa chạy. Đừng gọi lại; hệ thống sẽ báo khi có kết quả.'
export const PERMIT_USED = 'Lần duyệt cho thao tác này đã được dùng rồi nên không chạy lần nữa. Kiểm tra kết quả trước khi gọi lại.'

/** Lượt tiếp nối làm runner dừng hai lần liền: không tự mở nữa. */
export const RESUME_FAILED = 'Đã duyệt nhưng bot dừng bất thường hai lần khi nối lại nên thao tác chưa chạy. Hãy nhắn để bot làm lại.'

/** Lượt tiếp nối sau khi thẻ đỗ có kết quả. Không chép tham số vào đây: model đọc ở lời gọi gần nhất. */
export const resumeText = (p: { allowed: string[]; denied: string[] }) => [
  '[aris] Hệ thống đã ngắt khi bạn đang chờ duyệt, nay có kết quả.',
  `Đã duyệt và CHƯA hề chạy, kể cả khi lịch sử ghi không rõ kết quả: ${p.allowed.join(', ')}.`,
  'Hãy gọi lại đúng tool đó với đúng tham số ở lời gọi gần nhất, không sửa gì, rồi làm tiếp việc đang dở.',
  ...(p.denied.length ? [`Không được duyệt, đừng gọi lại: ${p.denied.join(', ')}.`] : []),
].join('\n')

/** Ghi chú cho phiên khi mọi thẻ đỗ của lượt bị từ chối, hết hạn hay bị bỏ: lượt đã đóng, không có gì để nối lại. */
export const parkedClosedNote = (denied: string[]) =>
  `[aris] Lượt trước dừng ở chỗ chờ duyệt (${denied.join(', ')}) và không được duyệt nên thao tác chưa hề chạy. Đừng coi việc đó là đã xong; chỉ làm lại khi người dùng yêu cầu.`

/** Người chọn "Làm ở đây" trên thẻ tạo bot. */
export const SPAWN_HERE = 'Người dùng chọn để bạn tự làm việc này ngay trong cuộc trò chuyện này, không tạo bot con. Bot chưa được tạo. Làm việc đó bằng các tool của bạn; việc dài hay cần làm song song thì dùng subagent. Đừng gọi lại spawn_bot cho việc này.'

/** Vì sao thẻ bị huỷ. Ghi trên thẻ (cancelReason) để giao diện nói đúng; "restart" chỉ do Projector ghi khi đóng thẻ mồ côi. */
export type CancelReason = 'new-message' | 'stopped' | 'fleet-off' | 'module-off'
export type CardCloseReason = CancelReason | 'restart'

/** Lời trả model khi thẻ duyệt bị huỷ, theo lý do. */
export const CANCELLED: Record<CancelReason, string> = {
  'new-message': DENIED.cancelled,
  stopped: 'Lượt đã bị dừng nên thao tác chưa chạy và thẻ đã bị bỏ.',
  'fleet-off': 'Người dùng vừa tắt quản lý bot con nên thao tác chưa chạy. Nhờ người dùng bật lại nếu vẫn cần.',
  'module-off': 'Module của thao tác này vừa bị tắt nên thao tác chưa chạy. Nhờ quản trị công ty hoặc chủ bot bật lại nếu vẫn cần.',
}

/** Lời bộ duyệt máy ngoài (2E) trả về khi lệnh không được chạy vì người. */
export const EXTERNAL_DENIED = {
  user: 'người dùng từ chối lệnh này',
  timeout: 'không ai duyệt trong thời gian chờ',
  cancelled: DENIED.cancelled,
} as const

/** Người bấm sau khi thẻ đã có kết quả. */
export const ALREADY_DECIDED = 'Đã có người duyệt thẻ này'
