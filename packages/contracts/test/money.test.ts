import { describe, expect, it } from 'vitest'
import { costLine, formatMoney, fromUsd, toUsd } from '../src/money.ts'

const vnd = { currency: 'VND' as const, vndPerUsd: 25_500 }
const usd = { currency: 'USD' as const }
describe('tiền', () => {
  it('USD 2 chữ số, dưới 0,01 thì 4 chữ số', () => {
    expect(formatMoney(12.5, usd)).toBe('12,50 USD')
    expect(formatMoney(0.0042, usd)).toBe('0,0042 USD')
  })
  it('VND làm tròn đồng, dấu chấm nghìn', () => { expect(formatMoney(196.549, vnd)).toBe('5.012.000 đ') })
  it('ước tính có dấu ≈', () => { expect(formatMoney(0.04627, vnd, { approx: true })).toBe('≈ 1.180 đ') })
  it('quy đổi hai chiều', () => { expect(toUsd(5_000_000, vnd)).toBeCloseTo(196.0784, 4); expect(fromUsd(2, vnd)).toBe(51_000); expect(toUsd(3, usd)).toBe(3) })
  it('VND thiếu tỉ giá thì báo lỗi', () => { expect(() => formatMoney(1, { currency: 'VND', vndPerUsd: null })).toThrow(/tỉ giá/) })
  it('dòng chi phí', () => {
    expect(costLine({ usd: 0.1341, tokens: 18_400, estimated: false, unpriced: false, share: 0.82 }, vnd)).toBe('3.420 đ · 18.400 token · tháng này 82% trần')
    expect(costLine({ usd: 0, tokens: 500, estimated: false, unpriced: true, share: null }, usd)).toBe('chưa có giá · 500 token')
  })
})
