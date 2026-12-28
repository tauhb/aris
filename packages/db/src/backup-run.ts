// Tình trạng sao lưu của bản tự cài (N1), đọc từ backup_run.
import { asc, desc, eq, ne } from 'drizzle-orm'
import type { Db } from './client.ts'
import { backupRun, organization } from './schema/auth.ts'

const STALE_AFTER_MS = 36 * 3600_000

export async function backupHealth(db: Db, now = new Date()) {
  const latest = async (where: ReturnType<typeof eq>) => (await db.select().from(backupRun).where(where).orderBy(desc(backupRun.startedAt)).limit(1))[0] ?? null
  const lastOk = await latest(eq(backupRun.status, 'ok'))
  // Dòng đang chạy chưa nói lên điều gì.
  const lastRun = await latest(ne(backupRun.status, 'running'))
  // Chưa có bản nào thì tính từ lúc công ty đầu tiên được tạo.
  const [org] = await db.select({ at: organization.createdAt }).from(organization).orderBy(asc(organization.createdAt)).limit(1)
  const since = lastOk?.startedAt ?? org?.at
  return {
    lastOk, lastRun,
    stale: !!since && now.getTime() - since.getTime() > STALE_AFTER_MS,
    failed: lastRun?.status === 'failed',
    offsiteFailed: lastOk?.errorCode === 'OFFSITE_FAILED',
  }
}
