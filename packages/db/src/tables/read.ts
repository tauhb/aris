// NC18: đọc bảng dữ liệu (bảng, dòng, lịch sử, thành viên, tệp, nơi dùng cột). Chạy được dưới withTenant lẫn kết nối hệ thống.
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm'
import type { Filter, Member, Sort } from '@aris/contracts/tables'
import type { Db } from '../client.ts'
import type { Tx } from '../tenant.ts'
import { appPage, appVersion, bot, dataTable, dataTableHistory, dataTableRow, dataTableView, file, routine, spaceMember } from '../schema/app.ts'
import { user } from '../schema/auth.ts'
import type { RowRecord } from './query.ts'

/** Đọc chạy được cả dưới withTenant lẫn kết nối thường. */
type Q = Tx | Db
export type TableRecord = typeof dataTable.$inferSelect
export type HistoryRecord = typeof dataTableHistory.$inferSelect

export interface ColumnUsage {
  kanbanViews: Array<{ id: string; name: string; columnId: string }>
  appPages: Array<{ title: string; columnIds: string[] }>
  routines: Array<{ name: string; columnIds: string[] }>
}

export async function getTable(q: Q, tableId: string, opts: { includeArchived?: boolean } = {}): Promise<TableRecord | null> {
  const [r] = await (q as Db).select().from(dataTable).where(eq(dataTable.id, tableId))
  if (!r || (opts.includeArchived === false && r.archivedAt)) return null
  return r
}

/** Tìm bảng chưa lưu trữ trong space theo mã hoặc tên (không phân biệt hoa thường). */
export async function findTable(q: Q, spaceId: string, ref: string): Promise<TableRecord | null> {
  const key = ref.trim()
  if (!key) return null
  const rows = await (q as Db).select().from(dataTable)
    .where(and(eq(dataTable.spaceId, spaceId), isNull(dataTable.archivedAt), sql`(${dataTable.id} = ${key} or lower(${dataTable.name}) = lower(${key}))`))
  return rows.find((r) => r.id === key) ?? rows[0] ?? null
}

export async function listTables(q: Q, spaceId: string, opts: { archived: boolean }): Promise<TableRecord[]> {
  return (q as Db).select().from(dataTable)
    .where(and(eq(dataTable.spaceId, spaceId), opts.archived ? isNotNull(dataTable.archivedAt) : isNull(dataTable.archivedAt)))
    .orderBy(desc(dataTable.updatedAt), asc(dataTable.id))
}

export async function getRow(q: Q, tableId: string, rowId: string): Promise<RowRecord | null> {
  const [r] = await (q as Db).select().from(dataTableRow).where(and(eq(dataTableRow.tableId, tableId), eq(dataTableRow.id, rowId)))
  return r ?? null
}

/** Mới nhất trước. `before` là mã lịch sử: lấy các mục cũ hơn. */
export async function listHistory(q: Q, p: { tableId: string; rowId?: string; before?: number; limit?: number }): Promise<HistoryRecord[]> {
  const h = dataTableHistory
  const where = [eq(h.tableId, p.tableId)]
  if (p.rowId) where.push(eq(h.rowId, p.rowId))
  if (p.before !== undefined) where.push(lt(h.id, p.before))
  return (q as Db).select().from(h).where(and(...where)).orderBy(desc(h.id)).limit(Math.max(1, Math.min(p.limit ?? 50, 200)))
}

export async function spaceMemberIds(q: Q, spaceId: string): Promise<Set<string>> {
  const rows = await (q as Db).select({ id: spaceMember.userId }).from(spaceMember).where(eq(spaceMember.spaceId, spaceId))
  return new Set(rows.map((r) => r.id))
}

export async function spaceMembers(q: Q, spaceId: string): Promise<Member[]> {
  return (q as Db).select({ id: user.id, name: user.name, email: user.email, image: user.image })
    .from(spaceMember).innerJoin(user, eq(user.id, spaceMember.userId)).where(eq(spaceMember.spaceId, spaceId)).orderBy(asc(user.name), asc(user.id))
}

/** Người trong space cộng bot chưa xoá hẳn (mã `bot:<id>`), để dịch và chọn ở cột Người. Chỗ chọn người thật dùng `spaceMembers`. */
export async function spacePeople(q: Q, spaceId: string): Promise<Member[]> {
  const bots = await (q as Db).select({ id: bot.id, name: bot.name, archivedAt: bot.archivedAt }).from(bot)
    .where(and(eq(bot.spaceId, spaceId), isNull(bot.deletedAt))).orderBy(asc(bot.name), asc(bot.id))
  return [...await spaceMembers(q, spaceId), ...bots.map((b) => ({ id: `bot:${b.id}`, name: b.name, email: '', image: null, ...(b.archivedAt ? { archived: true } : {}) }))]
}

/** Mã `bot:<id>` còn chọn mới được (chưa lưu trữ, chưa xoá). */
export async function activeBotIds(q: Q, spaceId: string): Promise<string[]> {
  const rows = await (q as Db).select({ id: bot.id }).from(bot).where(and(eq(bot.spaceId, spaceId), isNull(bot.archivedAt), isNull(bot.deletedAt)))
  return rows.map((r) => `bot:${r.id}`)
}

/** Tệp `folder='table'` thuộc bảng. */
export async function tableFileIds(q: Q, tableId: string): Promise<Set<string>> {
  const rows = await (q as Db).select({ id: file.id }).from(file).where(and(eq(file.tableId, tableId), eq(file.folder, 'table')))
  return new Set(rows.map((r) => r.id))
}

/** Trong `ids`, các mã là tệp `folder='table'` thuộc bảng (kiểm tra theo mã, không quét cả bảng tệp). */
export async function tableFileIdsAmong(q: Q, tableId: string, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>()
  for (let i = 0; i < ids.length; i += 5000) {
    const rows = await (q as Db).select({ id: file.id }).from(file)
      .where(and(eq(file.tableId, tableId), eq(file.folder, 'table'), inArray(file.id, ids.slice(i, i + 5000))))
    for (const r of rows) found.add(r.id)
  }
  return found
}

/** Tên, kiểu, cỡ của các tệp `folder='table'` thuộc bảng (không đọc nội dung tệp). Mã không có trong bảng thì bỏ. */
export async function tableFileMeta(q: Q, tableId: string, ids: string[]): Promise<Array<{ id: string; name: string; mime: string; size: number }>> {
  if (!ids.length) return []
  return (q as Db).select({ id: file.id, name: file.name, mime: file.mime, size: file.size }).from(file)
    .where(and(eq(file.tableId, tableId), eq(file.folder, 'table'), inArray(file.id, ids)))
}

export async function kanbanViewsOf(q: Q, tableId: string): Promise<ColumnUsage['kanbanViews']> {
  const views = await (q as Db).select().from(dataTableView).where(and(eq(dataTableView.tableId, tableId), eq(dataTableView.kind, 'kanban'))).orderBy(asc(dataTableView.position))
  return views.flatMap((v) => (v.config.groupBy ? [{ id: v.id, name: v.name, columnId: v.config.groupBy }] : []))
}

/** Nơi đang dùng cột của bảng: dạng xem kanban, trang App (bản mới nhất mỗi trang) và routine kích hoạt theo dòng bảng. */
export async function columnUsage(q: Q, tableId: string): Promise<ColumnUsage> {
  const [tb] = await (q as Db).select({ spaceId: dataTable.spaceId }).from(dataTable).where(eq(dataTable.id, tableId))
  if (!tb) return { kanbanViews: [], appPages: [], routines: [] }
  const pages = await (q as Db).select({ title: appPage.title, bindings: appVersion.bindings }).from(appPage)
    .innerJoin(appVersion, eq(appVersion.id, appPage.latestVersionId))
    .where(and(eq(appPage.spaceId, tb.spaceId), isNull(appPage.archivedAt)))
  const appPages = pages.flatMap((p) => {
    const mine = (p.bindings ?? []).filter((b) => b.tableId === tableId)
    if (!mine.length) return []
    const ids = new Set<string>()
    for (const b of mine) {
      b.columnIds.forEach((c) => ids.add(c))
      ;(b.filters as Filter[] | undefined)?.forEach((f) => ids.add(f.column))
      ;(b.sort as Sort[] | undefined)?.forEach((s) => ids.add(s.column))
    }
    return [{ title: p.title, columnIds: [...ids] }]
  })
  const rts = await (q as Db).select({ name: routine.name, trigger: routine.trigger }).from(routine)
    .where(and(eq(routine.spaceId, tb.spaceId), ne(routine.kind, 'workflow'), sql`${routine.trigger}->>'kind' = 'table_row'`, sql`${routine.trigger}->>'tableId' = ${tableId}`))
    .orderBy(asc(routine.name))
  const routines = rts.map((r) => ({ name: r.name, columnIds: [...new Set(((r.trigger as { filters?: Filter[] }).filters ?? []).map((f) => f.column))] }))
  return { kanbanViews: await kanbanViewsOf(q, tableId), appPages, routines }
}
