import { describe as group, expect, test } from 'vitest'
import { describeSchedule, KbError, kbSyncTrigger, nextRun, validateSchedule } from '../src/index.ts'

const tz = 'Asia/Ho_Chi_Minh'
group('lịch đồng bộ', () => {
  test('bốn mốc ra trigger đúng', () => {
    expect(kbSyncTrigger({ every: 'hour' })).toEqual({ kind: 'schedule', every: 'hour' })
    expect(kbSyncTrigger({ every: '6h' })).toEqual({ kind: 'schedule', every: 'cron', cron: '0 */6 * * *' })
    expect(kbSyncTrigger({ every: 'day', at: '07:00' })).toEqual({ kind: 'schedule', every: 'day', at: '07:00' })
    expect(kbSyncTrigger({ every: 'week', at: '08:00', weekday: 1 })).toEqual({ kind: 'schedule', every: 'week', at: '08:00', weekday: 1 })
  })
  test('giờ chạy theo múi giờ công ty', () => {
    // 2026-11-29 06:59 giờ VN = 23:59Z hôm trước
    const after = new Date('2026-11-28T23:59:00Z')
    expect(nextRun(kbSyncTrigger({ every: 'day', at: '07:00' }), tz, after)?.toISOString()).toBe('2026-11-29T00:00:00.000Z')
    expect(nextRun(kbSyncTrigger({ every: '6h' }), tz, new Date('2026-11-29T00:30:00Z'))?.toISOString()).toBe('2026-11-29T05:00:00.000Z')
  })
  test('kiểm đầu vào', () => {
    expect(validateSchedule({ every: 'day', at: '07:00', extra: 1 })).toEqual({ every: 'day', at: '07:00' })
    expect(validateSchedule({ every: 'hour', at: '07:00' })).toEqual({ every: 'hour' })
    expect(() => validateSchedule({ every: 'minutes' })).toThrow(KbError)
    expect(() => validateSchedule({ every: 'day' })).toThrow('giờ')
    expect(() => validateSchedule({ every: 'week', at: '08:00', weekday: 7 })).toThrow(KbError)
  })
  test('chữ hiện cho người dùng', () => {
    expect(describeSchedule({ every: 'hour' }, tz)).toBe('Mỗi giờ')
    expect(describeSchedule({ every: '6h' }, tz)).toBe('Mỗi 6 giờ')
    expect(describeSchedule({ every: 'day', at: '07:00' }, tz)).toBe('Mỗi ngày lúc 07:00')
    expect(describeSchedule({ every: 'week', at: '08:00', weekday: 1 }, tz)).toBe('Mỗi tuần, thứ Hai lúc 08:00')
  })
})
