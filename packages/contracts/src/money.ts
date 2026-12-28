export type Currency = 'USD' | 'VND'
export interface MoneyPolicy { currency: Currency; vndPerUsd?: number | null }

const rate = (p: MoneyPolicy) => {
  if (p.currency !== 'VND') return 1
  if (!p.vndPerUsd || p.vndPerUsd <= 0) throw new Error('Thiếu tỉ giá VND/USD')
  return p.vndPerUsd
}
export const fromUsd = (usd: number, p: MoneyPolicy) => (p.currency === 'VND' ? Math.round(usd * rate(p)) : usd)
export const toUsd = (amount: number, p: MoneyPolicy) => amount / rate(p)

export function formatMoney(usd: number, p: MoneyPolicy, o: { approx?: boolean } = {}): string {
  const pre = o.approx ? '≈ ' : ''
  if (p.currency === 'VND') return `${pre}${fromUsd(usd, p).toLocaleString('vi-VN')} đ`
  const digits = usd !== 0 && Math.abs(usd) < 0.01 ? 4 : 2
  return `${pre}${usd.toLocaleString('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} USD`
}

/** NC15b: dòng chi phí của lượt ("3.420 đ · 18.400 token · tháng này 82% trần"). Chưa có giá và 0 đ thì ghi "chưa có giá". */
export function costLine(c: { usd: number; tokens: number; estimated: boolean; unpriced: boolean; share: number | null }, p: MoneyPolicy): string {
  const money = c.unpriced && c.usd === 0 ? 'chưa có giá' : formatMoney(c.usd, p, { approx: c.estimated })
  const parts = [money, `${c.tokens.toLocaleString('vi-VN')} token`]
  if (c.share != null) parts.push(`tháng này ${Math.round(c.share * 100)}% trần`)
  return parts.join(' · ')
}
