import { expect, test } from 'vitest'
import { describe as describeTrigger, nextRun, TriggerError, validateTrigger, type Trigger } from '../src/schedule.ts'

const VN = 'Asia/Ho_Chi_Minh'
const NY = 'America/New_York'
const at = (iso: string) => new Date(iso)
const iso = (d: Date | null) => d?.toISOString() ?? null
/** n lần chạy liên tiếp sau `from`. */
function series(t: Trigger, tz: string, from: string, n: number): string[] {
  const out: string[] = []
  let cur = at(from)
  for (let i = 0; i < n; i++) { const d = nextRun(t, tz, cur); if (!d) break; out.push(d.toISOString()); cur = d }
  return out
}

test('mỗi ngày lúc HH:MM theo múi giờ; mốc đúng bằng after thì lấy mốc sau', () => {
  const t: Trigger = { kind: 'schedule', every: 'day', at: '07:00' }
  // 07:00 giờ VN = 00:00Z
  expect(iso(nextRun(t, VN, at('2026-11-02T10:00:00Z')))).toBe('2026-11-03T00:00:00.000Z')
  expect(iso(nextRun(t, VN, at('2026-11-02T23:59:00Z')))).toBe('2026-11-03T00:00:00.000Z')
  expect(iso(nextRun(t, VN, at('2026-11-03T00:00:00Z')))).toBe('2026-11-04T00:00:00.000Z')
})

test('mỗi giờ; mỗi N phút bám lưới phút', () => {
  expect(series({ kind: 'schedule', every: 'hour' }, VN, '2026-11-02T10:20:00Z', 2)).toEqual(['2026-11-02T11:00:00.000Z', '2026-11-02T12:00:00.000Z'])
  expect(series({ kind: 'schedule', every: 'minutes', minutes: 15 }, VN, '2026-11-02T10:20:00Z', 3))
    .toEqual(['2026-11-02T10:30:00.000Z', '2026-11-02T10:45:00.000Z', '2026-11-02T11:00:00.000Z'])
})

test('ngày thường bỏ thứ 7 và chủ nhật', () => {
  // 2026-11-06 là thứ 6
  const runs = series({ kind: 'schedule', every: 'weekday', at: '07:00' }, VN, '2026-11-05T01:00:00Z', 3)
  expect(runs).toEqual(['2026-11-06T00:00:00.000Z', '2026-11-09T00:00:00.000Z', '2026-11-10T00:00:00.000Z'])
})

test('mỗi tuần theo thứ và giờ', () => {
  // 0 = chủ nhật; 2026-11-08 là chủ nhật
  expect(series({ kind: 'schedule', every: 'week', weekday: 0, at: '20:30' }, VN, '2026-11-02T00:00:00Z', 2))
    .toEqual(['2026-11-08T13:30:00.000Z', '2026-11-15T13:30:00.000Z'])
})

test('mỗi tháng ngày 31: tháng ít ngày hơn thì lấy ngày cuối tháng', () => {
  const runs = series({ kind: 'schedule', every: 'month', day: 31, at: '07:00' }, VN, '2026-01-01T00:00:00Z', 5)
  expect(runs).toEqual([
    '2026-01-31T00:00:00.000Z', '2026-02-28T00:00:00.000Z', '2026-03-31T00:00:00.000Z', '2026-04-30T00:00:00.000Z', '2026-05-31T00:00:00.000Z',
  ])
  // Năm nhuận: ngày 30 thì tháng 2 chạy 29/2
  expect(series({ kind: 'schedule', every: 'month', day: 30, at: '07:00' }, VN, '2028-02-01T00:00:00Z', 2))
    .toEqual(['2028-02-29T00:00:00.000Z', '2028-03-30T00:00:00.000Z'])
  expect(series({ kind: 'schedule', every: 'month', day: 15, at: '07:00' }, VN, '2026-01-20T00:00:00Z', 2))
    .toEqual(['2026-02-15T00:00:00.000Z', '2026-03-15T00:00:00.000Z'])
})

test('cron 5 trường theo múi giờ', () => {
  expect(series({ kind: 'schedule', every: 'cron', cron: '0 9 * * 1' }, VN, '2026-11-02T03:00:00Z', 2))
    .toEqual(['2026-11-09T02:00:00.000Z', '2026-11-16T02:00:00.000Z'])
})

test('đổi giờ: mốc không tồn tại chạy ở giờ hợp lệ tiếp theo, mốc lặp chỉ chạy một lần', () => {
  // New York 08/03/2026: 02:00 nhảy lên 03:00, 02:30 không tồn tại
  const spring = series({ kind: 'schedule', every: 'day', at: '02:30' }, NY, '2026-03-07T12:00:00Z', 2)
  expect(spring).toEqual(['2026-03-08T07:30:00.000Z', '2026-03-09T06:30:00.000Z'])
  // 01/11/2026: 01:30 xảy ra hai lần, chỉ chạy lần đầu
  const fall = series({ kind: 'schedule', every: 'day', at: '01:30' }, NY, '2026-10-31T12:00:00Z', 2)
  expect(fall).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z'])
})

test('nhắc một lần: trả mốc nếu còn ở tương lai, qua rồi thì null', () => {
  const t: Trigger = { kind: 'once', at: '2026-11-02T10:20:00.000Z' }
  expect(iso(nextRun(t, VN, at('2026-11-02T10:00:00Z')))).toBe('2026-11-02T10:20:00.000Z')
  expect(nextRun(t, VN, at('2026-11-02T10:20:00Z'))).toBeNull()
})

test('watch chạy theo chu kỳ; webhook và github không có lịch', () => {
  expect(iso(nextRun({ kind: 'watch', source: 'url', target: 'https://x.vn', intervalMin: 30 }, VN, at('2026-11-02T10:10:00Z')))).toBe('2026-11-02T10:30:00.000Z')
  expect(nextRun({ kind: 'webhook' }, VN, at('2026-11-02T10:00:00Z'))).toBeNull()
  expect(nextRun({ kind: 'github', events: ['push'] }, VN, at('2026-11-02T10:00:00Z'))).toBeNull()
})

test('validateTrigger: dưới 5 phút, cron sai, giờ sai, nhắc quá 1 năm đều lỗi tiếng Việt', () => {
  const now = at('2026-11-02T10:00:00Z')
  const bad = (t: unknown) => { try { validateTrigger(t, { now }); return null } catch (e) { expect(e).toBeInstanceOf(TriggerError); return (e as Error).message } }
  expect(bad({ kind: 'schedule', every: 'minutes', minutes: 4 })).toMatch(/5 phút/)
  expect(bad({ kind: 'schedule', every: 'cron', cron: '61 * * * *' })).toMatch(/cron/i)
  expect(bad({ kind: 'schedule', every: 'cron', cron: '* * * *' })).toMatch(/cron/i)
  expect(bad({ kind: 'schedule', every: 'cron', cron: '* * * * *' })).toMatch(/5 phút/)
  expect(bad({ kind: 'schedule', every: 'day', at: '25:00' })).toMatch(/HH:MM/)
  expect(bad({ kind: 'schedule', every: 'month', day: 32, at: '07:00' })).toMatch(/ngày/)
  expect(bad({ kind: 'schedule', every: 'week', weekday: 7, at: '07:00' })).toMatch(/thứ/)
  expect(bad({ kind: 'watch', source: 'file', target: '/tmp/a', intervalMin: 2 })).toMatch(/5 phút/)
  expect(bad({ kind: 'once', at: '2028-01-01T00:00:00Z' })).toMatch(/1 năm/)
  expect(bad({ kind: 'once', at: '2026-11-01T00:00:00Z' })).toMatch(/đã qua/)
  expect(bad({ kind: 'lạ' })).toMatch(/kiểu/)
  expect(bad({ kind: 'schedule', every: 'day', at: '07:00' })).toBeNull()
  expect(validateTrigger({ kind: 'schedule', every: 'day', at: '07:00', extra: 1 }, { now })).toEqual({ kind: 'schedule', every: 'day', at: '07:00' })
  expect(validateTrigger({ kind: 'once', at: '2026-11-02T10:20:00Z', remind: true }, { now })).toEqual({ kind: 'once', at: '2026-11-02T10:20:00.000Z', remind: true })
  expect(validateTrigger({ kind: 'once', at: '2026-11-02T10:20:00Z', remind: 'x' }, { now })).toEqual({ kind: 'once', at: '2026-11-02T10:20:00.000Z' })
})

test('describe trả câu tiếng Việt', () => {
  expect(describeTrigger({ kind: 'schedule', every: 'day', at: '07:00' }, VN)).toBe('Mỗi ngày lúc 07:00')
  expect(describeTrigger({ kind: 'schedule', every: 'hour' }, VN)).toBe('Mỗi giờ')
  expect(describeTrigger({ kind: 'schedule', every: 'weekday', at: '07:30' }, VN)).toBe('Ngày thường (thứ 2 – thứ 6) lúc 07:30')
  expect(describeTrigger({ kind: 'schedule', every: 'week', weekday: 1, at: '09:00' }, VN)).toBe('Mỗi thứ 2 lúc 09:00')
  expect(describeTrigger({ kind: 'schedule', every: 'week', weekday: 0, at: '09:00' }, VN)).toBe('Mỗi chủ nhật lúc 09:00')
  expect(describeTrigger({ kind: 'schedule', every: 'month', day: 31, at: '07:00' }, VN)).toBe('Ngày 31 hằng tháng lúc 07:00 (tháng thiếu ngày thì chạy ngày cuối tháng)')
  expect(describeTrigger({ kind: 'schedule', every: 'minutes', minutes: 15 }, VN)).toBe('Mỗi 15 phút')
  expect(describeTrigger({ kind: 'schedule', every: 'cron', cron: '0 9 * * 1' }, VN)).toBe('Theo lịch cron "0 9 * * 1"')
  expect(describeTrigger({ kind: 'schedule', every: 'day', at: '07:00' }, NY)).toBe('Mỗi ngày lúc 07:00 (giờ America/New_York)')
  expect(describeTrigger({ kind: 'once', at: '2026-11-03T00:00:00.000Z' }, VN)).toBe('Một lần lúc 07:00 ngày 03/11/2026')
  expect(describeTrigger({ kind: 'watch', source: 'url', target: 'https://x.vn', intervalMin: 30 }, VN)).toBe('Theo dõi trang https://x.vn mỗi 30 phút')
  expect(describeTrigger({ kind: 'watch', source: 'file', target: 'bao-cao.xlsx', intervalMin: 60 }, VN)).toBe('Theo dõi tệp bao-cao.xlsx mỗi 60 phút')
  expect(describeTrigger({ kind: 'webhook' }, VN)).toBe('Khi có webhook')
  expect(describeTrigger({ kind: 'github', events: ['push', 'pull_request'], branches: ['main'] }, VN)).toBe('Khi GitHub có push, pull_request (nhánh main)')
})

test('table_row: cần tableId, giữ bộ lọc theo mã cột, bỏ trường lạ; không có lịch chạy kế tiếp', () => {
  expect(validateTrigger({ kind: 'table_row', tableId: 'tb1' })).toEqual({ kind: 'table_row', tableId: 'tb1' })
  expect(validateTrigger({ kind: 'table_row', tableId: ' tb1 ', filters: [], lạ: 1 })).toEqual({ kind: 'table_row', tableId: 'tb1' })
  const f = [{ column: 'col_total', op: 'gt', value: 5_000_000 }]
  expect(validateTrigger({ kind: 'table_row', tableId: 'tb1', filters: f })).toEqual({ kind: 'table_row', tableId: 'tb1', filters: f })
  expect(() => validateTrigger({ kind: 'table_row' })).toThrow(TriggerError)
  expect(() => validateTrigger({ kind: 'table_row', tableId: '' })).toThrow(/bảng/)
  expect(() => validateTrigger({ kind: 'table_row', tableId: 'tb1', filters: 'x' })).toThrow(/điều kiện lọc/)
  expect(() => validateTrigger({ kind: 'table_row', tableId: 'tb1', filters: [{ column: 'a', op: 'bậy' }] })).toThrow(/điều kiện lọc/)
  expect(() => validateTrigger({ kind: 'table_row', tableId: 'tb1', filters: Array.from({ length: 21 }, () => ({ column: 'a', op: 'empty' })) })).toThrow(/điều kiện lọc/)
  expect(nextRun({ kind: 'table_row', tableId: 'tb1' }, VN, at('2026-11-02T10:00:00Z'))).toBeNull()
})

test('table_row: mô tả có tên bảng, không có tên thì nói chung', () => {
  const t: Trigger = { kind: 'table_row', tableId: 'tb1' }
  expect(describeTrigger(t, VN, { tables: { tb1: 'Đơn hàng' } })).toBe('Khi có dòng mới trong bảng Đơn hàng')
  expect(describeTrigger(t, VN)).toBe('Khi có dòng mới trong một bảng')
  expect(describeTrigger(t, VN, { tables: {} })).toBe('Khi có dòng mới trong một bảng')
})
