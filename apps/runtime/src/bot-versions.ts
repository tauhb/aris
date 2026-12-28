// Ghi phiên bản bot (NC16) ở các đường ghi của runtime. Gọi SAU khi lần ghi đã commit, bằng db chủ của runtime (không phải giao dịch tenant).
import type { VersionSource } from '@aris/contracts'
import { recordBotVersion, recordSkillVersions, type Db } from '@aris/db'

/**
 * Lần ghi cài đặt đã commit: lỗi ghi phiên bản chỉ ghi log, không làm hỏng thao tác của người dùng hay bot.
 * Thay đổi bị lỡ sẽ được `ensureBotVersion` ghi lại thành bản drift.
 */
export async function versionBot(d: { db: Db; master: Buffer }, p: { botId: string; by: string; source: VersionSource }): Promise<void> {
  try {
    await recordBotVersion(d.db, d.master, p)
  } catch (err) {
    console.error('[phiên bản bot] không ghi được phiên bản', p.botId, (err as Error).message)
  }
}

/** Nội dung skill đổi: mọi bot đang gán skill này ra một bản `skill`. */
export async function versionSkill(d: { db: Db; master: Buffer }, p: { skillId: string; by: string }): Promise<void> {
  try {
    await recordSkillVersions(d.db, d.master, p)
  } catch (err) {
    console.error('[phiên bản bot] không ghi được phiên bản skill', p.skillId, (err as Error).message)
  }
}
