// NC18: dạng xem của bảng (lưới, kanban). Khoá bảng như mọi thao tác ghi: bảng đã lưu trữ không đổi được dạng xem.
import { and, asc, eq, sql } from 'drizzle-orm'
import { TABLE_LIMITS, type Column, type ViewConfig, type ViewKind } from '@aris/contracts/tables'
import type { Tx } from '../tenant.ts'
import { dataTableView } from '../schema/app.ts'
import { TableError } from './values.ts'
import { lockTable } from './write.ts'

const cleanViewName = (raw: string) => {
  const s = raw.trim()
  if (!s) throw new TableError('INVALID', 'Tên dạng xem không được trống.', { field: 'name' })
  if (s.length > TABLE_LIMITS.viewName) throw new TableError('INVALID', `Tên dạng xem tối đa ${TABLE_LIMITS.viewName} ký tự.`, { field: 'name' })
  return s
}

function checkKanban(columns: Column[], config: ViewConfig) {
  const col = columns.find((c) => c.id === config.groupBy && !c.archived)
  if (!col || col.type !== 'select' || col.select?.multi) throw new TableError('INVALID', 'Kanban cần chọn một cột chọn một để chia nhóm.', { field: 'groupBy' })
}

export async function createView(tx: Tx, p: { tableId: string; name: string; kind: ViewKind; config: ViewConfig }): Promise<string> {
  const t = await lockTable(tx, p.tableId)
  const name = cleanViewName(p.name)
  if (p.kind === 'kanban') checkKanban(t.columns, p.config)
  const [{ n, maxPos } = { n: 0, maxPos: -1 }] = await tx.select({ n: sql<number>`count(*)::int`, maxPos: sql<number>`coalesce(max(${dataTableView.position}), -1)::int` })
    .from(dataTableView).where(eq(dataTableView.tableId, t.id))
  if (n >= TABLE_LIMITS.viewsPerTable) throw new TableError('LIMIT', `Mỗi bảng tối đa ${TABLE_LIMITS.viewsPerTable} dạng xem.`)
  const [v] = await tx.insert(dataTableView).values({ orgId: t.orgId, spaceId: t.spaceId, tableId: t.id, name, kind: p.kind, config: p.config, position: maxPos + 1 })
    .returning({ id: dataTableView.id })
  return v!.id
}

async function viewTable(tx: Tx, viewId: string) {
  const [v] = await tx.select().from(dataTableView).where(eq(dataTableView.id, viewId))
  if (!v) throw new TableError('NOT_FOUND', 'Không tìm thấy dạng xem.')
  return { v, t: await lockTable(tx, v.tableId) }
}

export async function updateView(tx: Tx, p: { viewId: string; name?: string; config?: ViewConfig }): Promise<void> {
  const { v, t } = await viewTable(tx, p.viewId)
  const set: Partial<typeof dataTableView.$inferInsert> = { updatedAt: new Date() }
  if (p.name !== undefined) set.name = cleanViewName(p.name)
  if (p.config !== undefined) {
    if (v.kind === 'kanban') checkKanban(t.columns, p.config)
    set.config = p.config
  }
  await tx.update(dataTableView).set(set).where(eq(dataTableView.id, v.id))
}

export async function deleteView(tx: Tx, p: { viewId: string }): Promise<void> {
  const { v, t } = await viewTable(tx, p.viewId)
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(dataTableView).where(eq(dataTableView.tableId, t.id))
  if (n <= 1) throw new TableError('INVALID', 'Bảng phải còn ít nhất một dạng xem.')
  await tx.delete(dataTableView).where(eq(dataTableView.id, v.id))
}

/** `ids` phải là đúng tập dạng xem hiện có của bảng, theo thứ tự mới. */
export async function reorderViews(tx: Tx, p: { tableId: string; ids: string[] }): Promise<void> {
  const t = await lockTable(tx, p.tableId)
  const have = await tx.select({ id: dataTableView.id }).from(dataTableView).where(eq(dataTableView.tableId, t.id)).orderBy(asc(dataTableView.position))
  const same = new Set(p.ids).size === p.ids.length && p.ids.length === have.length && have.every((h) => p.ids.includes(h.id))
  if (!same) throw new TableError('INVALID', 'Danh sách dạng xem không khớp với bảng.')
  for (const [i, id] of p.ids.entries()) await tx.update(dataTableView).set({ position: i }).where(and(eq(dataTableView.id, id), eq(dataTableView.tableId, t.id)))
}
