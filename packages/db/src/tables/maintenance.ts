// NC18: dọn hằng đêm. Chạy bằng kết nối hệ thống (chủ bảng): aris_app không xoá được lịch sử, sự kiện.
import { eq, sql } from 'drizzle-orm'
import type { Db } from '../client.ts'
import type { ViewConfig } from '@aris/contracts/tables'
import { dataTable, dataTableView } from '../schema/app.ts'

const DAY = 86_400_000
const ago = (now: Date, days: number) => new Date(now.getTime() - days * DAY)

export async function cleanupTables(db: Db, now: Date): Promise<{ history: number; events: number; columns: number; files: number }> {
  const history = (await db.execute(sql`delete from data_table_history where at < ${ago(now, 180)}`)).rowCount ?? 0
  const events = (await db.execute(sql`delete from data_table_event
    where dispatched_at < ${ago(now, 3)} or (dispatched_at is null and created_at < ${ago(now, 30)})`)).rowCount ?? 0

  let columns = 0
  const cutoff = ago(now, 30).getTime()
  const candidates = await db.select({ id: dataTable.id }).from(dataTable).where(sql`jsonb_path_exists(${dataTable.columns}, '$[*] ? (@.archived == true)')`)
  for (const { id } of candidates) {
    columns += await db.transaction(async (tx) => {
      const [t] = await tx.select().from(dataTable).where(eq(dataTable.id, id)).for('update')
      if (!t) return 0
      const gone = t.columns.filter((c) => c.archived && c.archivedAt && Date.parse(c.archivedAt) <= cutoff).map((c) => c.id)
      if (!gone.length) return 0
      await tx.execute(sql`update data_table_row set values = values - ARRAY[${sql.join(gone.map((g) => sql`${g}`), sql`, `)}]::text[] where table_id = ${t.id}`)
      const views = await tx.select().from(dataTableView).where(eq(dataTableView.tableId, t.id))
      for (const v of views) {
        const c = v.config, drop = (id: string) => gone.includes(id)
        const widths = Object.fromEntries(Object.entries(c.widths ?? {}).filter(([k]) => !drop(k)))
        const config: ViewConfig = {
          ...c, hidden: c.hidden.filter((x) => !drop(x)), order: c.order.filter((x) => !drop(x)),
          query: { ...c.query, filters: c.query.filters.filter((f) => !drop(f.column)), sort: c.query.sort.filter((x) => !drop(x.column)) },
          ...(c.widths ? { widths } : {}), ...(c.cardFields ? { cardFields: c.cardFields.filter((x) => !drop(x)) } : {}),
        }
        if (JSON.stringify(config) !== JSON.stringify(c)) await tx.update(dataTableView).set({ config }).where(eq(dataTableView.id, v.id))
      }
      await tx.update(dataTable).set({ columns: t.columns.filter((c) => !gone.includes(c.id)), schemaRev: t.schemaRev + 1 }).where(eq(dataTable.id, t.id))
      return gone.length
    })
  }

  const files = (await db.execute(sql`delete from file f
    where f.folder = 'table' and f.table_id is not null and f.created_at < ${ago(now, 7)}
      and not exists (select 1 from data_table_row r where r.table_id = f.table_id
        and jsonb_path_exists(r.values, '$.*[*] ? (@ == $id)', jsonb_build_object('id', f.id)))
      and not exists (select 1 from data_table_history h where h.table_id = f.table_id and h.op = 'delete' and h.at >= ${ago(now, 180)}
        and h.before is not null and jsonb_path_exists(h.before, '$.*[*] ? (@ == $id)', jsonb_build_object('id', f.id)))`)).rowCount ?? 0
  return { history, events, columns, files }
}
