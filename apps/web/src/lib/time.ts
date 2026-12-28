const DAYS = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
/** Giờ:phút 24 giờ theo giờ máy, không phụ thuộc locale. */
export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
/** Giờ trong ngày dạng HH:MM, 24 giờ. */
export const fmtHm = (d: Date | string | number) => new Date(d).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
/** Giờ hết nghỉ: cùng ngày "15:30"; khác ngày "09:00 thứ Ba". */
export function fmtUntil(d: Date | string | number, now = new Date()): string {
  const at = new Date(d)
  const hm = fmtHm(at)
  if (at.toDateString() === now.toDateString()) return hm
  const day = at.toLocaleDateString('vi-VN', { weekday: 'long' }).replace(/^T/, 't')
  return `${hm} ${day}`
}
const dm = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
export function fmtListTime(at: Date, now = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000)
  if (days <= 0) return at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  if (days === 1) return 'Hôm qua'
  if (days < 7) return DAYS[at.getDay()]
  return `${String(at.getDate()).padStart(2, '0')}/${String(at.getMonth() + 1).padStart(2, '0')}`
}

/** Dòng ngày giữa khung chat (GĐ 7A): "Hôm nay", "Hôm qua", hoặc ngày/tháng. */
export function fmtDayLine(at: Date, now = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000)
  return days <= 0 ? 'Hôm nay' : days === 1 ? 'Hôm qua' : dm(at)
}

/** Mốc ghi memory: "vừa xong", "5 phút trước", giờ trong ngày, hoặc ngày/tháng. */
export function fmtAgo(at: Date, now = new Date()): string {
  const s = (now.getTime() - at.getTime()) / 1000
  if (s < 60) return 'vừa xong'
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`
  if (startOfDay(now) === startOfDay(at)) return at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return dm(at)
}
export const fmtDayTime = (at: Date) => `${dm(at)} ${at.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })}`
export { dm as fmtDay }
