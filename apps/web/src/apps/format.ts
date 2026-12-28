import { fmtDay } from '../lib/time.ts'

/** "vừa xong", "10 phút trước", "3 giờ trước", "Hôm qua", "3 ngày trước", rồi dd/mm. */
export function ago(iso: string, now = new Date()): string {
  const at = new Date(iso)
  const m = Math.floor((now.getTime() - at.getTime()) / 60_000)
  if (m < 1) return 'vừa xong'
  if (m < 60) return `${m} phút trước`
  if (m < 24 * 60) return `${Math.floor(m / 60)} giờ trước`
  const days = Math.floor(m / (24 * 60))
  if (days === 1) return 'Hôm qua'
  if (days < 7) return `${days} ngày trước`
  return fmtDay(at)
}
/** dd/mm/yyyy. */
export const fmtDmy = (iso: string) => { const d = new Date(iso); return `${fmtDay(d)}/${d.getFullYear()}` }
export const fmtKb = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`)
