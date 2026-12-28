import { lastDailyAt } from '@aris/db'

/** Đến lượt khi chưa có lượt nào bắt đầu sau mốc 03:00 gần nhất: hỏng thì không lặp mỗi phút, lỡ giờ thì chạy bù. */
export const isBackupDue = (lastStartedAt: Date | null, now: Date, tz: string): boolean => !lastStartedAt || lastStartedAt < lastDailyAt(now, tz, 3)
