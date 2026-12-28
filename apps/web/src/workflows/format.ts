// NC19: nhãn và định dạng dùng chung cho danh sách workflow và lịch sử chạy.
import type { ComponentProps } from 'react'
import type { RunStatus } from '@aris/contracts/workflows'
import type { Icon } from '../components/Icon.tsx'
import { fmtDay } from '../lib/time.ts'

type IconName = ComponentProps<typeof Icon>['name']

const TRIGGERS: Record<string, { label: string; icon: IconName }> = {
  'trigger.manual': { label: 'Chạy tay', icon: 'play' },
  'trigger.schedule': { label: 'Theo lịch', icon: 'clock' },
  'trigger.webhook': { label: 'Webhook', icon: 'globe' },
  'trigger.table_row': { label: 'Dòng trong bảng', icon: 'table' },
  'trigger.channel': { label: 'Tin nhắn trong kênh', icon: 'inbox' },
  'trigger.form': { label: 'Biểu mẫu', icon: 'file' },
  'trigger.call': { label: 'Được gọi', icon: 'flow' },
  'trigger.email': { label: 'Email tới', icon: 'mail' },
}
/** Nhãn và biểu tượng của kiểu kích hoạt; null là workflow chưa có bước kích hoạt. */
export const triggerLabel = (kind: string | null): { label: string; icon: IconName } => (kind && TRIGGERS[kind]) || { label: 'Chưa có kích hoạt', icon: 'flow' }

/**
 * NC25b: nguồn của một lần chạy (cột `trigger` của lần chạy) ở lịch sử và chi tiết. Lần chạy do bot, trang App gọi hay Email tới không có kiểu
 * kích hoạt riêng nên có nhãn riêng; lần chạy từ bảng (dòng mới hay dòng sửa) là "Dòng trong bảng" như tên kích hoạt trong danh mục bước.
 */
const RUN_SOURCES: Record<string, string> = { test_step: 'Thử bước', bot: 'Bot gọi', app: 'Trang App gọi', email: 'Email tới', table_row: 'Dòng trong bảng' }
export const runSourceLabel = (trigger: string): string => RUN_SOURCES[trigger] ?? triggerLabel(`trigger.${trigger}`).label

export type PillTone = '' | 'pos' | 'neg' | 'warn' | 'off'
const RUN_STATUS: Record<RunStatus, { label: string; tone: PillTone }> = {
  queued: { label: 'Đang xếp hàng', tone: '' },
  running: { label: 'Đang chạy', tone: '' },
  waiting: { label: 'Đang chờ', tone: 'warn' },
  succeeded: { label: 'Xong', tone: 'pos' },
  failed: { label: 'Lỗi', tone: 'neg' },
  cancelled: { label: 'Đã huỷ', tone: 'off' },
}
/** Chữ và màu viên trạng thái của một lần chạy (màu lấy từ --pill-*). */
export const runStatusLabel = (s: RunStatus) => RUN_STATUS[s]

const BLOCKED_PREFIX = 'Bị chặn: '
type BlockRun = { status: RunStatus; error: string | null; blocked?: boolean }
/**
 * NC25: lần chạy bị chặn (bước lỗi cuối mã LOOP_BLOCKED: chặn vòng gọi, chặn tạo lần chạy con). Danh sách dùng cờ `blocked` của API;
 * chi tiết truyền `blocked` tính từ mã lỗi bước. Không đoán theo chữ lỗi.
 */
export const isBlocked = (r: BlockRun) => r.status === 'failed' && r.blocked === true
/** Lý do để hiện (chữ lỗi, bỏ tiền tố "Bị chặn: "); null khi không bị chặn hoặc nội dung bị giấu. */
export function blockedWhy(r: BlockRun): string | null {
  if (!isBlocked(r) || !r.error) return null
  return r.error.startsWith(BLOCKED_PREFIX) ? r.error.slice(BLOCKED_PREFIX.length) : r.error
}
/** Viên trạng thái của lần chạy, kể cả "Bị chặn" (vàng, không phải lỗi của workflow). */
export const runPill = (r: BlockRun) => (isBlocked(r) ? { label: 'Bị chặn', tone: 'warn' as PillTone } : RUN_STATUS[r.status])

const STEP_STATUS: Record<string, { label: string; tone: PillTone }> = {
  running: { label: 'Đang chạy', tone: '' },
  waiting: { label: 'Đang chờ', tone: 'warn' },
  succeeded: { label: 'Xong', tone: 'pos' },
  failed: { label: 'Lỗi', tone: 'neg' },
  skipped: { label: 'Bỏ qua', tone: 'off' },
  cancelled: { label: 'Đã huỷ', tone: 'off' },
}
/** Chữ và màu viên trạng thái của một bước trong lần chạy. */
export const stepStatusLabel = (s: string): { label: string; tone: PillTone } => STEP_STATUS[s] ?? { label: s, tone: 'off' }

const num = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 })
/**
 * Thời lượng: "<1 giây", "12,3 giây", "2 phút 5 giây", "1 giờ 1 phút".
 * Dưới 1 giây gom hết về "<1 giây": số mili giây lẻ (3 ms, 450 ms) không có ý nghĩa với người dùng và làm danh sách nhảy kiểu chữ.
 */
export function fmtDuration(ms: number): string {
  if (ms < 1000) return '<1 giây'
  const s = ms / 1000
  if (s < 60) return `${num.format(s)} giây`
  const total = Math.round(s)
  const h = Math.floor(total / 3600); const m = Math.floor((total % 3600) / 60); const sec = total % 60
  if (h > 0) return m ? `${h} giờ ${m} phút` : `${h} giờ`
  return sec ? `${m} phút ${sec} giây` : `${m} phút`
}

/**
 * Thời gian tương đối: "vừa xong", "5 phút trước", "3 giờ trước", "2 ngày trước", quá 7 ngày thì ngày/tháng.
 * Lý do: quá một tuần "23 ngày trước" khó hình dung hơn ngày cụ thể; giờ máy lệch làm thời điểm ở tương lai (s âm) cũng rơi vào "vừa xong" thay vì hiện số âm.
 */
export function fmtRel(at: Date, now = new Date()): string {
  const s = (now.getTime() - at.getTime()) / 1000
  if (s < 60) return 'vừa xong'
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`
  if (s < 86_400) return `${Math.floor(s / 3600)} giờ trước`
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)} ngày trước`
  return fmtDay(at)
}

/** Lần chạy chưa kết thúc: danh sách và chi tiết tự tải lại. */
export const RUN_OPEN: ReadonlySet<string> = new Set(['queued', 'running', 'waiting'])
const RUN_POLL_MS = 5000
/** Chu kỳ tự tải lại khi chưa kết thúc; react-query tự dừng khi tab ẩn (refetchIntervalInBackground tắt). */
export const pollWhileOpen = (open: boolean) => (open ? RUN_POLL_MS : false)

const codeOf = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '')
export const errCode = codeOf
/** Câu mặc định tiếng Anh của oRPC theo mã: không đưa cho người dùng. */
const ENGLISH: Record<string, string> = { BAD_REQUEST: 'bad request', UNAUTHORIZED: 'unauthorized', FORBIDDEN: 'forbidden', NOT_FOUND: 'not found', CONFLICT: 'conflict', INTERNAL_SERVER_ERROR: 'internal server error' }
/** Lời lỗi cho người dùng: chỉ tin lời của lỗi RPC (có mã) khi không phải câu mặc định tiếng Anh; lỗi mạng/TypeError dùng câu dự phòng. FORBIDDEN và CONFLICT có câu mặc định rõ. */
export function runErrMsg(e: unknown, fallback: string): string {
  const c = codeOf(e)
  const m = c && e instanceof Error ? e.message.trim() : ''
  if (m && m.toLowerCase() !== ENGLISH[c]) return m
  if (c === 'FORBIDDEN') return 'Bạn không có quyền làm việc này. Chỉ người chạy workflow hoặc người duyệt mới làm được.'
  if (c === 'CONFLICT') return 'Lần chạy vừa đổi trạng thái nên chưa làm được. Đã tải lại, hãy xem rồi thử lại.'
  return fallback
}

