import type { Column } from '@aris/contracts/tables'

/** Danh sách cột có ô đánh dấu. Dùng cho "Ẩn cột" (đánh dấu = hiện) và "Trường trên thẻ" của kanban (tối đa `max`). */
function ColumnChecks({ label, columns, shown, onToggle, max }: { label: string; columns: Column[]; shown: Set<string>; onToggle(id: string, on: boolean): void; max?: number }) {
  return (
    <div className="tb-pop tb-cols" role="dialog" aria-label={label}>
      {columns.map((c) => {
        const on = shown.has(c.id)
        // Luôn giữ ít nhất một cột hiện; với max thì không đánh dấu thêm khi đã đủ.
        const lock = max != null ? !on && shown.size >= max : on && shown.size <= 1
        return <label key={c.id} className="tb-check"><input type="checkbox" checked={on} disabled={lock} onChange={(e) => onToggle(c.id, e.target.checked)} />{c.name}</label>
      })}
    </div>
  )
}

export function HideColumnsPopover({ columns, hidden, onChange }: { columns: Column[]; hidden: string[]; onChange(next: string[]): void }) {
  const shown = new Set(columns.filter((c) => !hidden.includes(c.id)).map((c) => c.id))
  return <ColumnChecks label="Ẩn cột" columns={columns} shown={shown} onToggle={(id, on) => onChange(on ? hidden.filter((h) => h !== id) : [...hidden, id])} />
}

export function CardFieldsPopover({ columns, fields, max, onChange }: { columns: Column[]; fields: string[]; max: number; onChange(next: string[]): void }) {
  return <ColumnChecks label="Trường trên thẻ" columns={columns} shown={new Set(fields)} max={max} onToggle={(id, on) => onChange(on ? [...fields, id] : fields.filter((f) => f !== id))} />
}
