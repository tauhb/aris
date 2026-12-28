import { expect, test } from 'vitest'
import { rfbViewFilter } from '../src/computers/rfb-filter.ts'

test('lọc RFB chế độ xem: giữ bắt tay và yêu cầu hình, bỏ phím, chuột, clipboard', () => {
  const f = rfbViewFilter()
  expect(f.filter(Buffer.from('RFB 003.008\n')).length).toBe(12)
  expect(f.filter(Buffer.from([1, 1])).length).toBe(2)
  const req = Buffer.from([3, 0, 0, 0, 0, 0, 4, 0, 2, 128])
  expect(f.filter(req)).toEqual(req)
  expect(f.filter(Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61])).length).toBe(0)
  expect(f.filter(Buffer.from([5, 1, 0, 10, 0, 10])).length).toBe(0)
  expect(f.filter(Buffer.from([6, 0, 0, 0, 0, 0, 0, 2, 0x61, 0x62])).length).toBe(0)
})

test('message bị chia qua nhiều frame vẫn được ghép đúng', () => {
  const f = rfbViewFilter()
  f.filter(Buffer.alloc(14))
  const enc = Buffer.from([2, 0, 0, 2, 0, 0, 0, 7, 0, 0, 0, 0])
  expect(f.filter(enc.subarray(0, 5)).length).toBe(0)
  expect(f.filter(enc.subarray(5))).toEqual(enc)
})

test('fence và cập nhật liên tục của TigerVNC được cho qua, không làm kẹt các message sau', () => {
  const f = rfbViewFilter()
  f.filter(Buffer.alloc(14))
  const fence = Buffer.from([248, 0, 0, 0, 0, 0, 0, 3, 2, 0xaa, 0xbb])
  const cont = Buffer.from([150, 1, 0, 0, 0, 0, 4, 0, 2, 128])
  const req = Buffer.from([3, 1, 0, 0, 0, 0, 4, 0, 2, 128])
  expect(f.filter(Buffer.concat([fence, Buffer.from([5, 1, 0, 10, 0, 10]), cont, req]))).toEqual(Buffer.concat([fence, cont, req]))
})
