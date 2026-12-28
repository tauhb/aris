import { fmtDay } from '../lib/time.ts'
import type { Rpc } from '../lib/rpc.ts'
import { fmtDayLine, fmtHm } from '../lib/time.ts'

/** Một bộ tài liệu như kb.list trả (KbCollectionV). */
export type KbCollection = Awaited<ReturnType<Rpc['kb']['list']>>[number]
/** Một đoạn tìm được như kb.trySearch trả (KbHitV). */
export type KbHit = Awaited<ReturnType<Rpc['kb']['trySearch']>>['hits'][number]

export const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
/** Một nguồn trong bộ như kb.sources trả (KbSourceV). */
export type KbSource = Awaited<ReturnType<Rpc['kb']['sources']>>[number]

/** Một đồng bộ định kỳ như kb.syncs.list trả (KbSyncV). */
export type KbSync = Awaited<ReturnType<Rpc['kb']['syncs']['list']>>[number]

/** Loại nguồn hiện trong bảng: theo kiểu nguồn, tệp thì theo mime. */
export function kindLabel(s: Pick<KbSource, 'kind' | 'mime'>): string {
  if (s.kind === 'url') return 'Trang web'
  if (s.kind === 'note') return 'Soạn tay'
  if (s.kind === 'page') return 'Trang wiki'
  const m = s.mime ?? ''
  if (m === 'application/pdf') return 'PDF'
  if (m.includes('wordprocessingml') || m === 'application/msword') return 'Word'
  if (m.includes('spreadsheetml') || m === 'application/vnd.ms-excel') return 'Bảng tính'
  if (m.includes('presentationml') || m === 'application/vnd.ms-powerpoint') return 'Trình chiếu'
  if (m === 'text/csv') return 'CSV'
  return 'Văn bản'
}

/** Nguồn còn đang chờ hoặc đang xử lý: trang hỏi lại mỗi 5 giây. */
export const isBusy = (s: Pick<KbSource, 'status'>) => s.status === 'pending' || s.status === 'processing'

/** Chữ và lớp màu của pill trạng thái nguồn (bản vẽ "Trạng thái"): Đang xử lý màu nhấn, Xong xanh, Xong chỉ từ khoá vàng, Lỗi đỏ. */
export const STATUS: Record<KbSource['status'], { text: string; cls: string }> = {
  pending: { text: 'Đang xử lý', cls: 'acc' }, processing: { text: 'Đang xử lý', cls: 'acc' },
  ready: { text: 'Xong', cls: 'pos' }, ready_lexical: { text: 'Xong, chỉ từ khoá', cls: 'warn' }, error: { text: 'Lỗi', cls: 'neg' },
}
/** Cỡ tệp kiểu Việt: "4,2 MB", "820 KB". */
export const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/** Mốc "2 giờ trước", "Hôm qua", "3 ngày trước", hoặc ngày/tháng khi đã lâu. */
export function gapAgo(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const min = Math.floor((now.getTime() - at.getTime()) / 60_000)
  if (min < 1) return 'vừa xong'
  if (min < 60) return `${min} phút trước`
  if (at.toDateString() === now.toDateString()) return `${Math.floor(min / 60)} giờ trước`
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) / 86_400_000)
  if (days === 1) return 'Hôm qua'
  if (days < 7) return `${days} ngày trước`
  return fmtDay(at)
}

/** Nhãn "Độ phủ x/y" của thẻ bộ (bản vẽ "1. Trang Kho kiến thức"): đỏ khi có dữ kiện chưa phủ, cam khi còn phủ một phần, xanh khi phủ hết, trung tính khi chưa chấm xong. Bộ chưa có dữ kiện thì không có nhãn. */
export function factsChip(f: KbCollection['facts']): { text: string; cls: 'pos' | 'warn' | 'neg' | '' } | null {
  if (!f || f.total === 0) return null
  return { text: `Độ phủ ${f.covered}/${f.total}`, cls: f.missing > 0 ? 'neg' : f.partial > 0 ? 'warn' : f.covered === f.total ? 'pos' : '' }
}

/** Loại đồng bộ: tên hiện ở cột Loại, và chữ link về nơi gốc (nguồn con, panel trích dẫn). */
export type SyncKind = KbSync['kind']
export const SYNC_KIND: Record<SyncKind, { name: string; open: string }> = {
  drive: { name: 'Google Drive', open: 'Mở ở Drive' },
  github: { name: 'GitHub', open: 'Mở ở GitHub' },
  website: { name: 'Trang web', open: 'Mở trang gốc' },
}
export type SyncSchedule = KbSync['schedule']
export const SYNC_EVERY: Array<{ v: SyncSchedule['every']; label: string }> = [{ v: 'hour', label: 'Mỗi giờ' }, { v: '6h', label: 'Mỗi 6 giờ' }, { v: 'day', label: 'Mỗi ngày' }, { v: 'week', label: 'Mỗi tuần' }]
export const WEEKDAYS = [[1, 'Thứ Hai'], [2, 'Thứ Ba'], [3, 'Thứ Tư'], [4, 'Thứ Năm'], [5, 'Thứ Sáu'], [6, 'Thứ Bảy'], [0, 'Chủ nhật']] as const

/** Giờ kèm ngày kiểu "07:00 hôm nay", "14:32 hôm qua", "09:15 18/11". */
export function fmtWhen(iso: string | Date, now = new Date()): string {
  const d = new Date(iso)
  const day = fmtDayLine(d, now)
  return `${fmtHm(d)} ${day === 'Hôm nay' || day === 'Hôm qua' ? `h${day.slice(1)}` : day}`
}
