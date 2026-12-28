import type { MailHold } from '@aris/contracts/automation-paused'
import type { Db } from '@aris/db'
import type { Adapters } from './adapters/index.ts'
import type { LiveKind } from './live/hub.ts'
import type { ChannelsEnv, MetaConf, ZaloOaConf } from './env.ts'
import type { Notifier } from './notify.ts'
import type { GuestRuntime } from './turns.ts'
import type { FeatureGate } from './features.ts'
import type { MemberApi } from './member/api.ts'
import type { Transcriber } from './voice/transcribe.ts'
import type { WidgetHub } from './widget/hub.ts'
import type { WorkflowListen } from './workflow-listen.ts'

export interface Deps {
  sys: Db; master: Buffer; env: Pick<ChannelsEnv, 'publicUrl' | 'baseUrl'>
  adapters: Adapters; runtime: GuestRuntime; notifier: Notifier
  /** Công tắc tính năng cấp công ty (bộ nhớ đệm vài giây). */
  features: FeatureGate
  /** Đồng hồ (test tiêm vào để kiểm gom 5 giây, 10 phút tiếp quản, giới hạn). */
  now(): Date
  /** Id kênh Zalo cá nhân đang giữ kết nối ở tiến trình này (hàng đợi gửi chỉ lấy tin của các kênh đó). */
  heldZalo?(): string[]
  /** Email: cho phép máy chủ thư nội bộ/vòng lặp (ARIS_MAIL_ALLOW_PRIVATE, chỉ dev/test); chặn SSRF khi nối. */
  mailAllowPrivate?: boolean
  /** Chạy ngay một lượt sync của LiveHub loại này (vừa nối/nối lại Slack, Lark). */
  syncLive?(kind: LiveKind): Promise<void>
  /** Nối lại Slack/Lark: kênh đang giữ ở tiến trình này thì nhả rồi mở lại bằng credential mới (không chờ phiên cũ tự đóng). */
  refreshLive?(kind: LiveKind, channelId: string): Promise<void>
  /** API nội bộ cho chế độ Thành viên Slack/Lark (thiếu thì kênh Thành viên bỏ tin, ghi log). */
  member?: MemberApi
  /** Đánh thức relay thành viên cho một thread aris (vừa ghi channel_member_run). */
  wakeMember?(arisThreadId: string): void
  /** Phiên âm tin thoại (whisper). undefined: tắt nghe, tin thoại giữ chữ giữ chỗ. */
  transcriber?: Transcriber
  /** CHỈ test/e2e: cho tải ảnh khách từ http://127.0.0.1 (máy giả). Production luôn false. */
  mediaLocal?: boolean
  /** App Meta/Zalo (GĐ 6E2); undefined: chưa cấu hình. Secret chỉ ở đây, không bao giờ trả về API/web. */
  meta?: MetaConf
  zaloOa?: ZaloOaConf
  /** Lấy bù tin Zalo OA 24 giờ khi kênh nối lại sau "Mất kết nối" (Task 6 gắn). */
  catchUpZaloOa?(channelId: string): void
  /** N1: tin lấy bù đến trước lúc bật lại sau khôi phục thì chuyển người (thiếu hoặc null: máy chưa từng khôi phục). */
  hold?: MailHold | null
  /** NC8a: LISTEN `aris_widget` + `aris_events` cho SSE của widget (thiếu thì luồng thăm dò thưa). */
  widgetHub?: WidgetHub
  /** NC19: tin vào khớp trigger.channel của workflow thì ghi workflow_event (thiếu thì tắt). */
  workflowListen?: WorkflowListen
}
