import { and, eq, inArray, isNull } from 'drizzle-orm'
import { botConnection, connection, connector, pluginInstall, skill, skillBot } from './schema/app.ts'
import { SKILL_LIMITS } from './skills.ts'
import type { Tx } from './tenant.ts'

export const PLUGIN_READ_ONLY = 'Skill của plugin chỉ đọc; bấm Nhân bản để sửa'

/**
 * Gỡ bản cài: lưu trữ bản cài, mọi skill và nguồn của nó; gỡ skill_bot và bot_connection liên quan (spec §C "Gỡ").
 * Xoá luôn các hàng connection của nguồn MCP đó: token không ở lại sau khi gỡ.
 */
export async function archivePluginInstall(tx: Tx, p: { installId: string }): Promise<{ skillIds: string[]; connectorIds: string[]; botIds: string[] }> {
  const now = new Date()
  await tx.update(pluginInstall).set({ archivedAt: now, updatedAt: now }).where(eq(pluginInstall.id, p.installId))
  const skillIds = (await tx.update(skill).set({ archivedAt: now }).where(and(eq(skill.installId, p.installId), isNull(skill.archivedAt))).returning({ id: skill.id })).map((r) => r.id)
  const connectorIds = (await tx.update(connector).set({ archivedAt: now }).where(and(eq(connector.installId, p.installId), isNull(connector.archivedAt))).returning({ id: connector.id })).map((r) => r.id)
  const a = skillIds.length ? await tx.delete(skillBot).where(inArray(skillBot.skillId, skillIds)).returning({ botId: skillBot.botId }) : []
  const b = connectorIds.length ? await tx.delete(botConnection).where(inArray(botConnection.connectorId, connectorIds)).returning({ botId: botConnection.botId }) : []
  if (connectorIds.length) await tx.delete(connection).where(inArray(connection.connectorId, connectorIds))
  return { skillIds, connectorIds, botIds: [...new Set([...a, ...b].map((r) => r.botId))].sort() }
}

/** Tên cho bản nhân bản: `<tên>-copy`, trùng skill cá nhân chưa lưu trữ của người đó thì `-copy-2`, `-copy-3`… (R12). */
export async function freeCloneName(tx: Tx, p: { ownerUserId: string; base: string }): Promise<string> {
  const mine = new Set((await tx.select({ name: skill.name }).from(skill).where(and(eq(skill.ownerUserId, p.ownerUserId), eq(skill.ownerKind, 'user'), isNull(skill.archivedAt)))).map((r) => r.name))
  const stem = p.base.slice(0, SKILL_LIMITS.name - 7).replace(/-+$/, '')
  let name = `${stem}-copy`
  for (let i = 2; mine.has(name); i++) name = `${stem}-copy-${i}`
  return name
}
