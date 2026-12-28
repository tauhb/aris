// Ghi phiên bản bot (NC16) sau mỗi lần người dùng đổi cài đặt theo từng bot.
import { recordBotVersion, recordSkillVersions } from '@aris/db'
import type { AppDeps } from './app.ts'

/**
 * Chụp cấu hình bot vào lịch sử phiên bản, nguồn "panel". Luôn đọc bằng systemDb (nguồn chuẩn, không bị RLS lọc theo người gọi),
 * nên gọi SAU khi lần ghi đã commit (sau `withTenant(...)` hoặc ngay sau lệnh ghi của systemDb), không gọi trong giao dịch tenant.
 * Cấu hình không đổi so với bản mới nhất thì không ghi thêm.
 */
export async function versioned(context: { deps: AppDeps; user: { id: string } }, botId: string): Promise<void> {
  // Lần ghi cài đặt đã commit: lỗi ghi phiên bản không được biến lần lưu thành lỗi 500 hay bỏ qua bước báo runtime theo sau.
  // Thay đổi bị lỡ sẽ được `ensureBotVersion` ghi lại thành bản drift.
  try {
    await recordBotVersion(context.deps.systemDb, context.deps.env.masterKey, { botId, by: `user:${context.user.id}`, source: 'panel' })
  } catch (err) {
    console.error('[phiên bản bot] không ghi được phiên bản', botId, err)
  }
}

/** Sau khi skill đổi nội dung (admin, plugin): ghi bản `skill` cho mọi bot đang gán skill và cho `extraBotIds` (bot vừa bị gỡ skill). Gọi sau commit; lỗi chỉ log. */
export async function versionedSkill(context: { deps: AppDeps; user: { id: string } }, skillIds: string[], extraBotIds: string[] = []): Promise<void> {
  const by = `user:${context.user.id}`
  for (const skillId of skillIds) {
    try { await recordSkillVersions(context.deps.systemDb, context.deps.env.masterKey, { skillId, by }) } catch (err) { console.error('[phiên bản bot] không ghi được phiên bản skill', skillId, err) }
  }
  for (const botId of new Set(extraBotIds)) {
    try { await recordBotVersion(context.deps.systemDb, context.deps.env.masterKey, { botId, by, source: 'skill' }) } catch (err) { console.error('[phiên bản bot] không ghi được phiên bản', botId, err) }
  }
}
