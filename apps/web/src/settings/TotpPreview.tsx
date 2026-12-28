import { useEffect, useMemo, useState } from 'react'
import { parseTotp, type Totp, TotpError, totpCode } from '@aris/contracts'

/** Kết quả đọc ô khoá mã 2 lớp: rỗng, hợp lệ, hay câu lỗi tiếng Việt của TotpError. */
export function readTotp(value: string): { totp: Totp } | { error: string } | null {
  if (!value.trim()) return null
  try { return { totp: parseTotp(value) } } catch (e) { return { error: e instanceof TotpError ? e.message : 'Khoá mã 2 lớp không hợp lệ' } }
}

/** Ô khoá mã 2 lớp đã dán khoá hợp lệ (nút Lưu, Gửi chỉ bật khi đúng). */
export const totpValid = (value: string) => { const r = readTotp(value); return !!r && 'totp' in r }

const R = 8
const C = 2 * Math.PI * R

/**
 * Mã hiện tại tính ngay trên máy người dùng từ khoá họ vừa dán, để so với app của mình trước khi lưu.
 * Vòng đếm là phần còn lại của chu kỳ; cập nhật mỗi giây. Khoá hỏng thì hiện câu lỗi, rỗng thì không hiện gì.
 */
export function TotpPreview({ value }: { value: string }) {
  const read = useMemo(() => readTotp(value), [value])
  const [now, setNow] = useState(() => Date.now())
  const [shown, setShown] = useState<{ code: string; remainingMs: number } | null>(null)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    if (!read || !('totp' in read)) { setShown(null); return }
    let live = true
    void totpCode(read.totp, now).then((c) => { if (live) setShown(c) }, () => { if (live) setShown(null) })
    return () => { live = false }
  }, [read, now])
  if (!read) return null
  if ('error' in read) return <p className="form-error" role="alert">{read.error}</p>
  if (!shown) return null
  const period = read.totp.period * 1000
  const left = Math.ceil(shown.remainingMs / 1000)
  const half = Math.ceil(shown.code.length / 2)
  return (
    <span className="totp">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle className="totp-bg" cx="10" cy="10" r={R} />
        <circle className="totp-ring" cx="10" cy="10" r={R} strokeDasharray={`${(C * shown.remainingMs) / period} ${C}`} transform="rotate(-90 10 10)" />
      </svg>
      <b>{`${shown.code.slice(0, half)} ${shown.code.slice(half)}`}</b>
      <span>còn {left} giây</span>
    </span>
  )
}
