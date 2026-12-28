// NC18: dọn bảng dữ liệu một lần mỗi ngày, sau mốc giờ cho trước theo múi giờ sổ.
const parts = (d: Date, tz: string) => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) }
}

export function shouldRunDaily(last: Date | null, now: Date, tz: string, hour: number): boolean {
  const n = parts(now, tz)
  if (n.hour < hour) return false
  return !last || parts(last, tz).day !== n.day
}
