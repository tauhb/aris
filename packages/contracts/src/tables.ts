// NC18 Bảng dữ liệu: kiểu cột, truy vấn, dạng xem, khai báo dữ liệu trang App. Dùng chung web, API, db, runtime.
import { z } from 'zod'
// Không dùng node:crypto: tệp này chạy cả trên trình duyệt (web). globalThis.crypto có ở Node 24 và trình duyệt.

export const COLUMN_TYPES = ['text', 'number', 'date', 'select', 'person', 'file'] as const
export type ColumnType = (typeof COLUMN_TYPES)[number]
export const SELECT_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const
export type SelectColor = (typeof SELECT_COLORS)[number]

export const TABLE_LIMITS = {
  tablesPerSpace: 100, columns: 50, options: 100, rows: 20_000, rowBytes: 64 * 1024, filesPerCell: 10, fileBytes: 10 * 1024 * 1024,
  botAddRows: 50, pageWeb: 200, pageBot: 100, textChars: 10_000, tableName: 64, columnName: 48, viewName: 40,
  description: 500, viewsPerTable: 20, filters: 20, sorts: 3, search: 200, deleteRows: 200, cardFields: 4,
  bindings: 5, bindingRows: 500, csvBytes: 5 * 1024 * 1024,
} as const

const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789'
const rand8 = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) => ALNUM[b % 36]).join('')
export const newColumnId = () => `c_${rand8()}`
export const newOptionId = () => `o_${rand8()}`

const trimmed = (max: number, what: string) => z.string().trim().min(1, `${what} không được trống.`).max(max, `${what} tối đa ${max} ký tự.`)
/** Vai cột và vai trạng thái của bảng tạo từ mẫu Issues (GĐ 4). Mã nguồn đọc theo vai, người dùng đổi tên thoải mái. */
export const ISSUE_COLUMN_ROLES = ['title', 'status', 'assignee', 'priority', 'due', 'description'] as const
export type IssueColumnRole = (typeof ISSUE_COLUMN_ROLES)[number]
export const ISSUE_STATUS_ROLES = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'cancelled'] as const
export type IssueStatusRole = (typeof ISSUE_STATUS_ROLES)[number]
export type IssueRole = IssueColumnRole | IssueStatusRole

export const SelectOptionZ = z.object({ id: z.string().regex(/^o_[a-z0-9_]{1,40}$/), label: trimmed(60, 'Nhãn'), color: z.enum(SELECT_COLORS) })
export const ColumnZ = z.object({
  id: z.string().regex(/^c_[a-z0-9_]{1,40}$/),
  name: trimmed(TABLE_LIMITS.columnName, 'Tên cột'),
  type: z.enum(COLUMN_TYPES),
  required: z.boolean().optional(),
  archived: z.boolean().optional(),
  archivedAt: z.string().datetime({ offset: true }).optional(),
  number: z.object({ decimals: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]), format: z.enum(['plain', 'vnd', 'percent']).optional() }).optional(),
  date: z.object({ withTime: z.boolean() }).optional(),
  select: z.object({ multi: z.boolean(), options: z.array(SelectOptionZ).max(TABLE_LIMITS.options, `Tối đa ${TABLE_LIMITS.options} lựa chọn.`) }).optional(),
  person: z.object({ multi: z.boolean(), bots: z.boolean().optional() }).optional(),
})
export type Column = z.infer<typeof ColumnZ>

/** Lỗi đầu tiên của danh sách cột, hoặc null khi hợp lệ. Cột đã xoá vẫn tính vào giới hạn 50 nhưng không tính trùng tên. */
export function columnsCheck(columns: Column[]): string | null {
  if (columns.length > TABLE_LIMITS.columns) return `Tối đa ${TABLE_LIMITS.columns} cột mỗi bảng (tính cả cột đã xoá chưa dọn).`
  const ids = new Set<string>(), names = new Set<string>()
  for (const c of columns) {
    if (ids.has(c.id)) return `Mã cột trùng: ${c.id}.`
    ids.add(c.id)
    if (c.archived) continue
    const k = c.name.toLocaleLowerCase('vi')
    if (names.has(k)) return `Tên cột trùng: "${c.name}".`
    names.add(k)
    if (c.type === 'select' && !c.select) return `Cột "${c.name}" thiếu danh sách lựa chọn.`
    if (c.type === 'select') {
      const o = new Set<string>(), l = new Set<string>()
      for (const x of c.select!.options) {
        if (o.has(x.id)) return `Mã lựa chọn trùng trong cột "${c.name}".`
        const lk = x.label.toLocaleLowerCase('vi')
        if (l.has(lk)) return `Nhãn trùng trong cột "${c.name}": "${x.label}".`
        o.add(x.id); l.add(lk)
      }
    }
  }
  if (!columns.some((c) => !c.archived)) return 'Bảng phải có ít nhất một cột.'
  return null
}

const roleRecord = <R extends string>(roles: readonly R[]) =>
  z.object(Object.fromEntries(roles.map((r) => [r, z.string().min(1).max(64)])) as Record<R, z.ZodString>)
/** Mã cột và mã lựa chọn ứng với từng vai (`data_table.template_map`). */
export const IssueTemplateMapZ = z.object({ columns: roleRecord(ISSUE_COLUMN_ROLES), statuses: roleRecord(ISSUE_STATUS_ROLES) })
export type IssueTemplateMap = z.infer<typeof IssueTemplateMapZ>

export const FILTER_OPS = ['contains', 'not_contains', 'eq', 'neq', 'starts_with', 'empty', 'not_empty', 'lt', 'lte', 'gt', 'gte',
  'before', 'after', 'on_or_before', 'on_or_after', 'is', 'is_not', 'any_of', 'none_of', 'has_any', 'has_all', 'has_none'] as const
export type FilterOp = (typeof FILTER_OPS)[number]
export const OPS_BY_TYPE: Record<ColumnType, readonly FilterOp[]> = {
  text: ['contains', 'not_contains', 'eq', 'neq', 'starts_with', 'empty', 'not_empty'],
  number: ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'empty', 'not_empty'],
  date: ['eq', 'before', 'after', 'on_or_before', 'on_or_after', 'empty', 'not_empty'],
  select: ['is', 'is_not', 'any_of', 'none_of', 'has_any', 'has_all', 'has_none', 'empty', 'not_empty'],
  person: ['is', 'is_not', 'any_of', 'empty', 'not_empty'],
  file: ['empty', 'not_empty'],
}
export const FilterZ = z.object({ column: z.string().min(1).max(64), op: z.enum(FILTER_OPS), value: z.unknown().optional() })
export type Filter = z.infer<typeof FilterZ>
export const SortZ = z.object({ column: z.string().min(1).max(64), dir: z.enum(['asc', 'desc']) })
export type Sort = z.infer<typeof SortZ>
export const TableQueryZ = z.object({
  filters: z.array(FilterZ).max(TABLE_LIMITS.filters),
  sort: z.array(SortZ).max(TABLE_LIMITS.sorts),
  search: z.string().max(TABLE_LIMITS.search).optional(),
  limit: z.number().int().min(1).max(TABLE_LIMITS.pageWeb).optional(),
  cursor: z.string().max(2000).optional(),
})
export type TableQuery = z.infer<typeof TableQueryZ>

export const ViewKindZ = z.enum(['grid', 'kanban'])
export type ViewKind = z.infer<typeof ViewKindZ>
export const ViewConfigZ = z.object({
  query: TableQueryZ.omit({ limit: true, cursor: true }),
  hidden: z.array(z.string()).max(TABLE_LIMITS.columns),
  order: z.array(z.string()).max(TABLE_LIMITS.columns),
  widths: z.record(z.string(), z.number().int().min(60).max(800)).optional(),
  groupBy: z.string().optional(),
  cardFields: z.array(z.string()).max(TABLE_LIMITS.cardFields).optional(),
})
export type ViewConfig = z.infer<typeof ViewConfigZ>

export const AppBindingZ = z.object({
  name: z.string().regex(/^[a-z0-9_]{1,32}$/, 'Tên dữ liệu chỉ gồm chữ thường không dấu, số, gạch dưới (tối đa 32).'),
  table: z.string().min(1).max(100),
  columns: z.array(z.string().min(1).max(64)).min(1).max(TABLE_LIMITS.columns),
  filters: z.array(FilterZ).max(TABLE_LIMITS.filters).optional(),
  sort: z.array(SortZ).max(TABLE_LIMITS.sorts).optional(),
  limit: z.number().int().min(1).max(TABLE_LIMITS.bindingRows).default(100),
})
export type AppBinding = z.infer<typeof AppBindingZ>
/** Bản lưu trong app_version.bindings: theo mã bảng và mã cột. */
export interface StoredBinding { name: string; tableId: string; columnIds: string[]; filters: Filter[]; sort: Sort[]; limit: number }

/** `user:<id>`, `bot:<id>`, `csv:<userId>`, `workflow:<id>`, `system`. */
export const ActorZ = z.string().regex(/^(user|bot|csv|workflow):[^\s]+$|^system$/)
export const ActorViewZ = z.object({ kind: z.enum(['user', 'bot', 'csv', 'workflow', 'system']), id: z.string().nullable(), name: z.string() })
export const TableSummaryZ = z.object({
  id: z.string(), spaceId: z.string(), name: z.string(), description: z.string().nullable(), rowCount: z.number().int(), columnCount: z.number().int(),
  updatedAt: z.date(), createdBy: ActorViewZ, archivedAt: z.date().nullable(), canDelete: z.boolean(),
})
export const TableViewZ = z.object({ id: z.string(), name: z.string(), kind: ViewKindZ, config: ViewConfigZ, position: z.number().int() })
/** `issues` chỉ có khi là bảng Issues. */
export const TableDetailZ = TableSummaryZ.extend({ columns: z.array(ColumnZ), schemaRev: z.number().int(), views: z.array(TableViewZ), issues: IssueTemplateMapZ.optional() })
export const RowZ = z.object({
  id: z.string(), values: z.record(z.string(), z.unknown()), position: z.number(), revision: z.number().int(),
  createdBy: ActorViewZ, updatedBy: ActorViewZ, createdAt: z.date(), updatedAt: z.date(),
})
export const RowPageZ = z.object({ rows: z.array(RowZ), nextCursor: z.string().nullable(), total: z.number().int() })
export const HistoryItemZ = z.object({
  id: z.string(), rowId: z.string().nullable(), op: z.enum(['create', 'update', 'delete', 'schema', 'import']), actor: ActorViewZ,
  before: z.record(z.string(), z.unknown()).nullable(), after: z.record(z.string(), z.unknown()).nullable(), at: z.date(), restorable: z.boolean(),
})
/** Người hoặc bot (`id` dạng `bot:<id>`, không có email). `archived`: bot đã lưu trữ, vẫn hiện tên nhưng không chọn mới. */
export const MemberZ = z.object({ id: z.string(), name: z.string(), email: z.string(), image: z.string().nullable(), archived: z.boolean().optional() })
export type ActorView = z.infer<typeof ActorViewZ>
export type TableSummary = z.infer<typeof TableSummaryZ>
export type TableDetail = z.infer<typeof TableDetailZ>
export type TableView = z.infer<typeof TableViewZ>
export type Row = z.infer<typeof RowZ>
export type RowPage = z.infer<typeof RowPageZ>
export type HistoryItem = z.infer<typeof HistoryItemZ>
export type Member = z.infer<typeof MemberZ>
