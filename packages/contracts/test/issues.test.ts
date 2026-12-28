import { expect, test } from 'vitest'
import { columnsCheck, ColumnZ, ISSUE_COLUMN_ROLES, ISSUE_STATUS_ROLES, IssueTemplateMapZ, type Column, type IssueTemplateMap } from '../src/tables.ts'
import { issueMapProblems, newIssueTemplate } from '../src/issues.ts'

const copy = () => structuredClone(newIssueTemplate()) as ReturnType<typeof newIssueTemplate>
const col = (columns: Column[], id: string) => columns.find((c) => c.id === id)!

test('mẫu: sáu cột hợp lệ, đủ vai, Kanban theo Trạng thái đứng trước Lưới', () => {
  const { columns, map, views } = newIssueTemplate()
  expect(columns.map((c) => c.name)).toEqual(['Tiêu đề', 'Trạng thái', 'Người nhận', 'Ưu tiên', 'Hạn', 'Mô tả'])
  for (const c of columns) expect(ColumnZ.parse(c)).toEqual(c)
  expect(columnsCheck(columns)).toBeNull()
  expect(IssueTemplateMapZ.parse(map)).toEqual(map)
  expect(issueMapProblems(columns, map)).toEqual([])
  expect(col(columns, map.columns.title).required).toBe(true)
  expect(col(columns, map.columns.assignee).person).toEqual({ multi: false, bots: true })
  const status = col(columns, map.columns.status).select!.options
  expect(ISSUE_STATUS_ROLES.map((r) => status.find((o) => o.id === map.statuses[r])!.label)).toEqual(['Chưa xếp', 'Cần làm', 'Đang làm', 'Chờ xem', 'Xong', 'Huỷ'])
  expect(col(columns, map.columns.priority).select!.options.map((o) => o.label)).toEqual(['Gấp', 'Cao', 'Vừa', 'Thấp'])
  expect(views.map((v) => v.kind)).toEqual(['kanban', 'grid'])
  expect(views[0]!.config).toMatchObject({ groupBy: map.columns.status, cardFields: [map.columns.assignee, map.columns.priority, map.columns.due] })
})

test('hai lần gọi ra mã khác nhau', () => {
  const a = newIssueTemplate(), b = newIssueTemplate()
  expect(a.map.columns.title).not.toBe(b.map.columns.title)
  expect(a.map.statuses.todo).not.toBe(b.map.statuses.todo)
})

test('vai hỏng: cột bị xoá, đổi kiểu, chọn nhiều, mất bots, thiếu lựa chọn, hai vai trùng', () => {
  const broken = (edit: (columns: Column[], map: IssueTemplateMap) => void) => {
    const { columns, map } = copy()
    edit(columns, map)
    return issueMapProblems(columns, map)
  }
  expect(broken((c, m) => { col(c, m.columns.due).archived = true })).toEqual(['due'])
  expect(broken((c, m) => { c.splice(c.findIndex((x) => x.id === m.columns.description), 1) })).toEqual(['description'])
  expect(broken((c, m) => { col(c, m.columns.title).type = 'number' })).toEqual(['title'])
  expect(broken((c, m) => { col(c, m.columns.priority).select!.multi = true })).toEqual(['priority'])
  expect(broken((c, m) => { col(c, m.columns.assignee).person = { multi: true, bots: true } })).toEqual(['assignee'])
  expect(broken((c, m) => { col(c, m.columns.assignee).person = { multi: false } })).toEqual(['assignee'])
  expect(broken((c, m) => { const s = col(c, m.columns.status).select!; s.options = s.options.filter((o) => o.id !== m.statuses.done) })).toEqual(['done'])
  expect(broken((_c, m) => { m.statuses.done = m.statuses.todo })).toEqual(['done'])
  expect(broken((_c, m) => { m.columns.description = m.columns.title })).toEqual(['description'])
  // cột trạng thái hỏng thì mọi vai trạng thái hỏng theo
  expect(broken((c, m) => { col(c, m.columns.status).archived = true })).toEqual(['status', ...ISSUE_STATUS_ROLES])
  expect(ISSUE_COLUMN_ROLES).toHaveLength(6)
})
