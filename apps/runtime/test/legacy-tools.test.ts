import { describe, expect, test } from 'vitest'
import { normalizeLegacyToolCall } from '../bridge/legacy-tools.js'

describe('normalizeLegacyToolCall', () => {
  test('tên tool và tham số cũ của kết quả bị cắt', () => {
    expect(normalizeLegacyToolCall('xem_ket_qua', { id: 'a', duong_dan: 'x' })).toEqual({ name: 'read_result', args: { id: 'a', path: 'x' } })
    expect(normalizeLegacyToolCall('read_result', { id: 'a', tim: 'x', tu_dong: 2, den_dong: 3 }).args).toEqual({ id: 'a', search: 'x', from_line: 2, to_line: 3 })
  })
  test('tham số memory cũ, kể cả giá trị phạm vi', () => {
    expect(normalizeLegacyToolCall('forget_topic', { chu_de: 'giá', muc: ['m1'], pham_vi: 'rieng' }).args).toEqual({ topic: 'giá', ids: ['m1'], scope: 'bot' })
    expect(normalizeLegacyToolCall('forget_topic', { topic: 'giá', pham_vi: 'ca_hai' }).args).toEqual({ topic: 'giá', scope: 'all' })
    expect(normalizeLegacyToolCall('remember', { text: 't', het_han: '2027-01-01' }).args).toEqual({ text: 't', expires_on: '2027-01-01' })
  })
  test('tên mới đi qua không đổi; có cả cũ lẫn mới thì mới thắng; tool khác không bị đụng', () => {
    expect(normalizeLegacyToolCall('forget_topic', { topic: 'a' })).toEqual({ name: 'forget_topic', args: { topic: 'a' } })
    expect(normalizeLegacyToolCall('forget_topic', { topic: 'mới', chu_de: 'cũ' }).args).toEqual({ topic: 'mới' })
    expect(normalizeLegacyToolCall('other', { muc: 1 }).args).toEqual({ muc: 1 })
  })
})
