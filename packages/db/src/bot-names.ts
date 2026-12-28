import { and, eq, isNull, sql } from 'drizzle-orm'
import { bot } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

/** Dạng so khớp tên bot: message_bot tìm bot theo tên nên hai tên chỉ khác hoa thường hay khoảng trắng là một. */
export const botNameKey = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi')

/** `@everyone` đánh thức cả nhóm, nên không bot nào được mang tên này. */
export const isReservedBotName = (name: string) => botNameKey(name) === 'everyone'

/** Hai lần đặt tên đồng thời trong một space xếp hàng ở đây. Chưa có unique index vì dữ liệu cũ có thể trùng. Giữ tới hết transaction. */
export async function lockBotNames(tx: Tx, spaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`bot-names:${spaceId}`}))`)
}

/** Có bot chưa lưu trữ khác trong space đang dùng tên này. Khôi phục bot đã lưu trữ thuộc 4D. */
export async function botNameTaken(db: Pick<Db, 'select'>, p: { spaceId: string; name: string; exceptId?: string }): Promise<boolean> {
  const rows = await db.select({ id: bot.id, name: bot.name }).from(bot).where(and(eq(bot.spaceId, p.spaceId), isNull(bot.archivedAt)))
  const key = botNameKey(p.name)
  return rows.some((r) => r.id !== p.exceptId && botNameKey(r.name) === key)
}
