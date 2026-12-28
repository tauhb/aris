/** Chữ và số của trang Hôm nay (vi-VN). */
const usdFmt = new Intl.NumberFormat('vi-VN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
/** Tiền: `$0,42`. */
export const usd = (n: number) => `$${usdFmt.format(n)}`
/** Trần tháng gọn: `$20` thay vì `$20,00`. */
export const usdShort = (n: number) => usd(n).replace(/,00$/, '')
const hourFmt = new Intl.NumberFormat('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
/** Giờ tiết kiệm từ tổng phút: `≈ 2,5 giờ`. */
export const hoursText = (minutes: number) => `≈ ${hourFmt.format(minutes / 60)} giờ`
/** Thứ và ngày: `Thứ Sáu, 27/11`. `day` là `YYYY-MM-DD` (ngày theo múi giờ người dùng, không đổi múi). */
export function dayLine(day: string): string {
  const [y, m, d] = day.split('-').map(Number)
  const at = new Date(Date.UTC(y!, m! - 1, d!))
  const wd = at.toLocaleDateString('vi-VN', { weekday: 'long', timeZone: 'UTC' })
  return `${wd.charAt(0).toUpperCase()}${wd.slice(1)}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`
}
