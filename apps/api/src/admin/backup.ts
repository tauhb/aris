// N1: thẻ Sao lưu ở Quản trị. Lịch sử là của cả máy chủ nên đọc bằng kết nối hệ thống, chỉ cho chủ công ty.
import { ORPCError } from '@orpc/server'
import { backupHealth } from '@aris/db'
import type { AppDeps } from '../app.ts'

export async function adminBackupStatus(context: { deps: AppDeps; role: 'owner' | 'admin' | 'member' }) {
  if (context.role !== 'owner') throw new ORPCError('FORBIDDEN')
  const h = await backupHealth(context.deps.systemDb)
  return {
    enabled: context.deps.env.backup, offsite: context.deps.env.backupOffsite, stale: h.stale,
    lastOk: h.lastOk && { at: h.lastOk.startedAt, bytes: h.lastOk.bytes, destination: h.lastOk.destination },
    lastRun: h.lastRun && { at: h.lastRun.startedAt, ok: h.lastRun.status === 'ok', errorCode: h.lastRun.errorCode },
  }
}
