// N1: bộ kiểm sao lưu nằm trong api, khác tiến trình với dịch vụ backup, nên backup chết hẳn vẫn báo được.
import { eq } from 'drizzle-orm'
import { backupHealth, notify, resolveNotificationExact, schema, type Db } from '@aris/db'

export async function checkBackups(db: Db, now = new Date()): Promise<void> {
  const health = await backupHealth(db, now)
  const problems = [
    { key: 'backup:stale', on: health.stale, title: 'Hơn 36 giờ chưa có bản sao lưu mới', body: 'Trên máy chủ, chạy: sudo arisctl logs backup' },
    { key: 'backup:failed', on: health.failed, title: 'Lượt sao lưu gần nhất bị lỗi', body: `Mã lỗi ${health.lastRun?.errorCode ?? 'không rõ'}. Trên máy chủ, chạy: sudo arisctl logs backup` },
    { key: 'backup:offsite', on: health.offsiteFailed, title: 'Bản sao lưu chưa ra khỏi máy chủ', body: 'Không gửi được tới kho ngoài. Hỏng ổ đĩa lúc này là mất cả bản sao lưu.' },
  ]
  const owners = await db.select({ orgId: schema.member.organizationId, userId: schema.member.userId }).from(schema.member).where(eq(schema.member.role, 'owner'))
  for (const orgId of new Set(owners.map((o) => o.orgId))) {
    const userIds = owners.filter((o) => o.orgId === orgId).map((o) => o.userId)
    for (const p of problems) {
      if (p.on) await notify(db, { orgId, userIds, type: 'backup.problem', title: p.title, body: p.body, link: '/admin', dedupeKey: p.key, now })
      else await resolveNotificationExact(db, { orgId, dedupeKey: p.key, now })
    }
  }
}

/** 5 phút một lần, bắt đầu một phút sau khi api lên. */
export function watchBackups(db: Db): void {
  const tick = () => void checkBackups(db).catch((e) => console.error('[backup] kiểm:', (e as Error).message))
  setTimeout(() => { tick(); setInterval(tick, 5 * 60_000).unref() }, 60_000).unref()
}
