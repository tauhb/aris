// NC18: Trang App đọc dữ liệu sống từ bảng. resolveBindings đổi tên → mã lúc xuất bản; bindingData chạy truy vấn lúc phục vụ trang.
import { sql } from 'drizzle-orm'
import { TABLE_LIMITS, type AppBinding, type Column, type StoredBinding } from '@aris/contracts/tables'
import type { Db } from '../client.ts'
import { DEFAULT_TIMEZONE } from '../schedule.ts'
import type { Tx } from '../tenant.ts'
import { colByName, filtersFromNames, sortFromNames, valuesToNames } from './names.ts'
import { queryRows, todayIn } from './query.ts'
import { findTable, spaceMembers } from './read.ts'
import { TableError } from './values.ts'

export type BindingResult = { columns: string[]; rows: Array<Record<string, unknown>>; total: number; at: string } | { error: string }

/** Tra bảng theo tên hoặc mã trong space, cột theo tên. Không nhận cột người hay tệp (trang có thể công khai). */
export async function resolveBindings(tx: Tx | Db, spaceId: string, input: AppBinding[]): Promise<StoredBinding[]> {
  if (input.length > TABLE_LIMITS.bindings) throw new TableError('LIMIT', `Mỗi trang chỉ đọc tối đa ${TABLE_LIMITS.bindings} nguồn dữ liệu.`)
  const seen = new Set<string>()
  const members = input.length ? await spaceMembers(tx, spaceId) : []
  const out: StoredBinding[] = []
  for (const b of input) {
    if (seen.has(b.name)) throw new TableError('INVALID', `Tên dữ liệu "${b.name}" bị trùng.`)
    seen.add(b.name)
    const t = await findTable(tx, spaceId, b.table)
    if (!t) throw new TableError('NOT_FOUND', `Không có bảng "${b.table}".`)
    const columnIds = b.columns.map((name) => {
      const c = colByName(t.columns, name)
      if (c.type === 'person' || c.type === 'file') throw new TableError('INVALID', `Trang App không được đọc cột người hay tệp: "${c.name}".`)
      return c.id
    })
    for (const f of b.filters ?? []) {
      const c = colByName(t.columns, f.column)
      if (c.type === 'person' && (f.value === 'me' || (Array.isArray(f.value) && f.value.includes('me')))) throw new TableError('INVALID', `Trang App không dùng được giá trị "me" khi lọc cột "${c.name}": người xem không đăng nhập. Hãy chỉ rõ người.`)
    }
    out.push({
      name: b.name, tableId: t.id, columnIds: [...new Set(columnIds)],
      filters: filtersFromNames(t.columns, b.filters ?? [], { members }), sort: sortFromNames(t.columns, b.sort ?? []),
      limit: b.limit ?? 100,
    })
  }
  return out
}

async function one(db: Db, spaceId: string, b: StoredBinding, o: { now: Date; timeoutMs: number }): Promise<BindingResult> {
  const gone: BindingResult = { error: 'Bảng không còn' }
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('statement_timeout', ${String(Math.max(1, Math.floor(o.timeoutMs)))}, true)`)
      const t = await findTable(tx, spaceId, b.tableId)
      if (!t || t.id !== b.tableId) return gone
      const cols: Column[] = []
      for (const id of b.columnIds) {
        const c = t.columns.find((x) => x.id === id && !x.archived)
        if (!c || c.type === 'person' || c.type === 'file') return gone
        cols.push(c)
      }
      const r = await queryRows(tx, { id: t.id, columns: t.columns }, { filters: b.filters, sort: b.sort, limit: b.limit }, { viewerId: null, today: todayIn(DEFAULT_TIMEZONE, o.now) }, TABLE_LIMITS.bindingRows)
      const rows = r.rows.map((x) => {
        const named = valuesToNames(cols, x.values, { members: [] })
        return Object.fromEntries(cols.map((c) => [c.name, named[c.name] ?? null]))
      })
      return { columns: cols.map((c) => c.name), rows, total: r.total, at: o.now.toISOString() }
    })
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } })
    if (code.code === '57014' || code.cause?.code === '57014') return { error: 'Quá thời gian' }
    if (e instanceof TableError) return gone
    return { error: 'Không đọc được dữ liệu' }
  }
}

/** Mỗi mục chạy trong giao dịch riêng có statement_timeout; lỗi một mục không làm hỏng mục khác. */
export async function bindingData(db: Db, spaceId: string, bindings: StoredBinding[], o: { now: Date; timeoutMs: number }): Promise<Record<string, BindingResult>> {
  const out: Record<string, BindingResult> = {}
  for (const b of bindings) out[b.name] = await one(db, spaceId, b, o)
  return out
}

/** JSON an toàn để nhúng trong thẻ <script>: không thể đóng thẻ hay mở chú thích HTML. */
export function scriptJson(v: unknown): string {
  return (JSON.stringify(v) ?? 'null').replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

/** Chèn khối dữ liệu trước </head> đầu tiên; không có thì sau <body…>, không có nữa thì đầu tài liệu. */
export function injectData(html: string, json: string): string {
  const tag = `<script type="application/json" id="aris-data">${json}</script>`
  const head = /<\/head\s*>/i.exec(html)
  if (head) return html.slice(0, head.index) + tag + html.slice(head.index)
  const body = /<body[^>]*>/i.exec(html)
  if (body) return html.slice(0, body.index + body[0].length) + tag + html.slice(body.index + body[0].length)
  return tag + html
}
