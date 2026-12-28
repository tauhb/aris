// GĐ 4: phần riêng của bảng mẫu Issues trên web.
import type { Filter, Member, TableDetail } from '@aris/contracts/tables'

/** Giá trị dòng mới. `group` là làn Kanban vừa bấm; bảng Issues có sẵn tiêu đề và trạng thái "Chưa xếp". */
export function blankValues(table: TableDetail, group?: { column: string; value: string | null }): Record<string, unknown> {
  const picked = group?.value ? { [group.column]: group.value } : {}
  const map = table.issues
  if (!map) return picked
  // Bấm đúng làn "Chưa có" của trạng thái thì để trống, thẻ nằm lại làn đó.
  const status = group?.column === map.columns.status && !group.value ? {} : { [map.columns.status]: map.statuses.backlog }
  return { [map.columns.title]: 'Issue mới', ...status, ...picked }
}

/** Ba nút lọc nhanh của bảng Issues. Chỉ là lọc tạm, không lưu vào dạng xem. */
export function quickFilters(table: TableDetail, members: Member[]): Array<{ label: string; filter: Filter }> {
  const map = table.issues
  if (!map) return []
  const bots = members.filter((m) => m.id.startsWith('bot:') && !m.archived).map((m) => m.id)
  return [
    { label: 'Của tôi', filter: { column: map.columns.assignee, op: 'is', value: 'me' } },
    ...(bots.length ? [{ label: 'Của bot', filter: { column: map.columns.assignee, op: 'any_of' as const, value: bots } }] : []),
    { label: 'Chờ xem', filter: { column: map.columns.status, op: 'is', value: map.statuses.in_review } },
  ]
}
