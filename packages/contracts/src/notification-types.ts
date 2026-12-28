/** NC15a: kênh gửi thông báo. 'chat' (NC21b) = tin nhắn riêng qua kênh Thành viên đã nối (Telegram, Zalo, Slack, Lark). Thêm kênh mới = thêm mã ở đây + một adapter ở apps/api/src/notifications. */
export const NOTIFICATION_CHANNELS = ['in_app', 'push', 'email', 'chat'] as const
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number]
export type Severity = 'info' | 'warning' | 'critical'

export interface NotificationType {
  code: string
  label: string
  /** Nhóm dòng trong bảng cài đặt. */
  group: string
  severity: Severity
  defaultChannels: NotificationChannel[]
  /** true: không tắt được ở kênh trong app. */
  mandatoryInApp: boolean
  /** Giây chờ trước khi gửi theo kênh. Có trường này thì email gửi riêng, không gộp bản tin sáng. */
  delaySec?: Partial<Record<NotificationChannel, number>>
  /** Việc đã xử lý trước giờ gửi thì bỏ, không gửi. */
  skipWhenResolved?: boolean
}

export interface NotificationAction { id: string; label: string; link?: string }

export const NOTIFY_LIMITS = { title: 120, body: 500, actions: 2, page: 30 } as const

/** GĐ 1 (D4): bot hoặc workflow chờ người thì trong app ngay, tin nhắn sau 45 giây, email sau 10 phút; xử lý trước giờ gửi thì thôi. */
const NEEDS_YOU = { group: 'Cần bạn', severity: 'warning', defaultChannels: ['in_app', 'push', 'chat', 'email'], mandatoryInApp: true, delaySec: { push: 45, chat: 45, email: 600 }, skipWhenResolved: true } satisfies Partial<NotificationType>

/** Thêm loại mới = thêm một dòng. Web đọc cùng danh sách để vẽ bảng cài đặt. */
export const NOTIFICATION_TYPES: NotificationType[] = [
  { code: 'card.approval', label: 'Bot chờ duyệt', ...NEEDS_YOU },
  { code: 'card.question', label: 'Bot hỏi bạn', ...NEEDS_YOU },
  { code: 'card.secret', label: 'Bot xin bí mật', ...NEEDS_YOU },
  { code: 'card.connection', label: 'Bot cần nối tài khoản', ...NEEDS_YOU },
  { code: 'card.takeover', label: 'Bot nhờ cầm máy', ...NEEDS_YOU },
  { code: 'card.budget', label: 'Bot chờ ngân sách', ...NEEDS_YOU },
  { code: 'workflow.approval', label: 'Workflow chờ duyệt', ...NEEDS_YOU },
  // GĐ 1: máy do Aris cấp mất kết nối quá 2 phút; cùng nhịp gửi với Cần bạn, nối lại trước giờ gửi thì thôi.
  { code: 'computer.lost', label: 'Máy của bot mất kết nối', ...NEEDS_YOU, group: 'Máy' },
  // N1: bản tự cài; mất bản sao lưu là mất dữ liệu nên không tắt được trong app.
  { code: 'backup.problem', label: 'Sao lưu có vấn đề', group: 'Máy chủ', severity: 'critical', defaultChannels: ['in_app', 'email'], mandatoryInApp: true },
  { code: 'budget.warning', label: 'Sắp chạm trần chi tiêu', group: 'Ngân sách', severity: 'warning', defaultChannels: ['in_app', 'email'], mandatoryInApp: false },
  { code: 'budget.exceeded', label: 'Đã chạm trần chi tiêu', group: 'Ngân sách', severity: 'critical', defaultChannels: ['in_app', 'email'], mandatoryInApp: true },
  // Đổi theo anh 25/11/2026: model / giọng chưa có giá không bị chặn; nhắc admin thêm giá, mỗi (công ty, model, tháng) một lần.
  { code: 'budget.unpriced', label: 'Model chưa có giá', group: 'Ngân sách', severity: 'info', defaultChannels: ['in_app'], mandatoryInApp: false },
  { code: 'today.briefing', label: 'Bản tin sáng', group: 'Trợ lý', severity: 'info', defaultChannels: ['in_app', 'email', 'chat'], mandatoryInApp: false },
  // NC21b: mục Theo dõi cần xử lý trong vài giờ.
  { code: 'today.watch_urgent', label: 'Theo dõi: mục gấp', group: 'Trợ lý', severity: 'warning', defaultChannels: ['in_app', 'chat'], mandatoryInApp: false },
  { code: 'kb.sync_failed', label: 'Kho: đồng bộ lỗi', group: 'Kho kiến thức', severity: 'warning', defaultChannels: ['in_app', 'email'], mandatoryInApp: false },
  // NC6b: review tuần của Thủ thư, gửi người phụ trách bộ tài liệu.
  { code: 'kb.weekly_review', label: 'Review tuần Kho kiến thức', group: 'Kho kiến thức', severity: 'info', defaultChannels: ['in_app', 'email'], mandatoryInApp: false },
  // NC18: routine kích hoạt bởi dòng mới bị chặn vì quá 60 lần mỗi giờ.
  { code: 'routine.table_rate_limited', label: 'Routine theo bảng bị chặn: quá nhiều dòng mới', group: 'Routine', severity: 'warning', defaultChannels: ['in_app'], mandatoryInApp: false },
  // NC19: workflow.
  { code: 'workflow.failing', label: 'Workflow báo lỗi', group: 'Workflow', severity: 'warning', defaultChannels: ['in_app'], mandatoryInApp: false },
  { code: 'workflow.person_left', label: 'Workflow mất người chạy hoặc người duyệt', group: 'Workflow', severity: 'warning', defaultChannels: ['in_app'], mandatoryInApp: false },
  { code: 'workflow.message', label: 'Tin từ workflow', group: 'Workflow', severity: 'info', defaultChannels: ['in_app'], mandatoryInApp: true },
  // GĐ 4: việc nền của issue kết thúc, gửi người bấm.
  { code: 'issue.work_done', label: 'Việc nền đã kết thúc', group: 'Việc nền', severity: 'info', defaultChannels: ['in_app', 'chat'], mandatoryInApp: false },
  // GĐ 4: lời hứa tới hạn, bot đã được đánh thức một lần mà việc vẫn mở.
  { code: 'promise.overdue', label: 'Bot trễ hẹn với bạn', group: 'Trợ lý', severity: 'warning', defaultChannels: ['in_app', 'chat'], mandatoryInApp: false },
]

export const notificationType = (code: string): NotificationType | undefined => NOTIFICATION_TYPES.find((t) => t.code === code)
