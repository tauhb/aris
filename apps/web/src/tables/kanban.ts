import type { Column, Row, SelectColor } from '@aris/contracts/tables'

export interface Lane { optionId: string | null; label: string; color: SelectColor; rows: Row[] }

/** Làn của kanban: mỗi lựa chọn của cột nhóm theo thứ tự lựa chọn, làn cuối "Chưa có" (optionId null) gom dòng trống hoặc lựa chọn đã xoá. */
export function lanesOf(column: Column, rows: Row[]): Lane[] {
  const options = column.select?.options ?? []
  const byId = new Map<string | null, Row[]>([...options.map((o) => [o.id, [] as Row[]] as const), [null, []]])
  for (const r of rows) {
    const v = r.values[column.id]
    const id = typeof v === 'string' && byId.has(v) ? v : null
    byId.get(id)!.push(r)
  }
  return [...options.map((o) => ({ optionId: o.id, label: o.label, color: o.color, rows: byId.get(o.id)! })), { optionId: null, label: 'Chưa có', color: 'gray' as SelectColor, rows: byId.get(null)! }]
}

/** Chỗ thả vào làn (đã bỏ thẻ đang kéo) tại vị trí `index`: before là thẻ đứng sau chỗ thả, after là thẻ đứng trước. */
export function dropTarget(lane: Row[], index: number): { before: string | null; after: string | null } {
  const i = Math.max(0, Math.min(index, lane.length))
  return { before: lane[i]?.id ?? null, after: i > 0 ? lane[i - 1]!.id : null }
}
