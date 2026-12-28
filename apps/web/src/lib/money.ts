export { costLine, formatMoney, fromUsd, toUsd, type MoneyPolicy } from '@aris/contracts'
import type { MoneyPolicy } from '@aris/contracts'
/** VND mà thiếu tỉ giá thì formatMoney ném lỗi; web lùi về USD thay vì vỡ màn. */
export const safeMoney = (p: MoneyPolicy): MoneyPolicy => (p.currency === 'VND' && !p.vndPerUsd ? { currency: 'USD', vndPerUsd: null } : p)
export const levelOf = (share: number) => (share >= 1 ? 'critical' : share >= 0.8 ? 'warning' : 'ok')
export const dateVi = (iso: string) => { const [, m, d] = iso.split('-'); return `${Number(d)}/${Number(m)}` }
/**
 * Đọc số tiền người nhập. Trống là null; sai hay âm (hoặc 0 khi không cho 0) là NaN.
 * VND: dấu chấm ngăn nghìn, dấu phẩy thập phân, làm tròn đồng.
 * USD: dấu chấm hay phẩy cuối cùng mà theo sau là 1–2 chữ số là dấu thập phân, các dấu còn lại ngăn nghìn.
 */
export function parseMoneyInput(text: string, currency: 'USD' | 'VND', opts: { allowZero?: boolean; rate?: boolean } = {}): number | null {
  const t = text.replace(/\s/g, '')
  if (t === '') return null
  let v: number
  if (currency === 'VND') {
    // Tỉ giá: không có dấu phẩy mà dấu chấm cuối theo sau 1–2 chữ số ('25500.5') thì đó là dấu thập phân; 3 chữ số vẫn là ngăn nghìn.
    const s = opts.rate && !t.includes(',') ? t.replace(/\.(\d{1,2})$/, ',$1') : t
    if (!/^[\d.]*(,\d+)?$/.test(s)) return Number.NaN
    v = Number(s.replace(/\./g, '').replace(',', '.'))
    if (!opts.rate) v = Math.round(v)
  } else {
    const m = /^(.*)[.,](\d{1,2})$/.exec(t)
    const [int, frac] = m ? [m[1]!, m[2]!] : [t, '']
    const digits = int.replace(/[.,]/g, '')
    if (!/^\d*$/.test(digits) || (digits === '' && frac === '')) return Number.NaN
    v = Number(`${digits || '0'}${frac ? `.${frac}` : ''}`)
  }
  return Number.isFinite(v) && (opts.allowZero ? v >= 0 : v > 0) ? v : Number.NaN
}

/** Số thập phân thuần (giá USD / 1 triệu token): đúng một dấu '.' hoặc ',' là dấu thập phân, không có dấu ngăn nghìn. Trống là null; sai hay âm là NaN. */
export function parseDecimal(text: string, opts: { allowZero?: boolean } = {}): number | null {
  const t = text.replace(/\s/g, '')
  if (t === '') return null
  if (!/^\d*[.,]?\d*$/.test(t) || !/\d/.test(t)) return Number.NaN
  const v = Number(t.replace(',', '.'))
  return Number.isFinite(v) && (opts.allowZero ? v >= 0 : v > 0) ? v : Number.NaN
}
