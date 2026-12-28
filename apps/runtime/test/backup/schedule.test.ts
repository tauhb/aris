// N1: mốc 03:00 theo giờ máy chủ, chạy bù khi lỡ.
import { expect, test } from 'vitest'
import { isBackupDue } from '../../src/backup/schedule.ts'

const d = (s: string) => new Date(s)
const VN = 'Asia/Ho_Chi_Minh' // 03:00 VN = 20:00 UTC hôm trước

test('đến 03:00 giờ máy chủ thì chạy, một lần', () => {
  const last = d('2027-01-01T20:00:10Z')
  expect(isBackupDue(last, d('2027-01-02T19:59:00Z'), VN)).toBe(false)
  expect(isBackupDue(last, d('2027-01-02T20:00:30Z'), VN)).toBe(true)
  // Hỏng lúc 03:00 vẫn đã có lượt bắt đầu: không lặp mỗi phút.
  expect(isBackupDue(d('2027-01-02T20:00:30Z'), d('2027-01-02T20:01:30Z'), VN)).toBe(false)
})

test('chưa có lượt nào, hoặc máy tắt qua 03:00: chạy bù ngay', () => {
  expect(isBackupDue(null, d('2027-01-02T05:00:00Z'), VN)).toBe(true)
  expect(isBackupDue(d('2026-12-30T20:00:00Z'), d('2027-01-02T05:00:00Z'), VN)).toBe(true)
})

test('múi giờ có đổi giờ mùa', () => {
  // New York chuyển giờ 14/3/2027: 03:00 là 07:00 UTC.
  expect(isBackupDue(d('2027-03-13T08:00:00Z'), d('2027-03-14T06:59:00Z'), 'America/New_York')).toBe(false)
  expect(isBackupDue(d('2027-03-13T08:00:00Z'), d('2027-03-14T07:01:00Z'), 'America/New_York')).toBe(true)
})
