// GĐ 4: mẫu bảng Issues. Dữ liệu thuần, web, api, db, runtime cùng dùng.
import { z } from 'zod'
import {
  ISSUE_STATUS_ROLES, newColumnId, newOptionId, type Column, type IssueRole, type IssueTemplateMap, type SelectColor, type ViewConfig, type ViewKind,
} from './tables.ts'

const STATUS: Array<[string, SelectColor]> = [['Chưa xếp', 'gray'], ['Cần làm', 'blue'], ['Đang làm', 'yellow'], ['Chờ xem', 'purple'], ['Xong', 'green'], ['Huỷ', 'red']]
const PRIORITY: Array<[string, SelectColor]> = [['Gấp', 'red'], ['Cao', 'orange'], ['Vừa', 'yellow'], ['Thấp', 'gray']]
const options = (list: Array<[string, SelectColor]>) => list.map(([label, color]) => ({ id: newOptionId(), label, color }))

export function newIssueTemplate(): { columns: Column[]; map: IssueTemplateMap; views: Array<{ name: string; kind: ViewKind; config: ViewConfig }> } {
  const status = options(STATUS)
  const title: Column = { id: newColumnId(), name: 'Tiêu đề', type: 'text', required: true }
  const state: Column = { id: newColumnId(), name: 'Trạng thái', type: 'select', select: { multi: false, options: status } }
  const assignee: Column = { id: newColumnId(), name: 'Người nhận', type: 'person', person: { multi: false, bots: true } }
  const priority: Column = { id: newColumnId(), name: 'Ưu tiên', type: 'select', select: { multi: false, options: options(PRIORITY) } }
  const due: Column = { id: newColumnId(), name: 'Hạn', type: 'date', date: { withTime: false } }
  const description: Column = { id: newColumnId(), name: 'Mô tả', type: 'text' }
  const columns = [title, state, assignee, priority, due, description]
  const map: IssueTemplateMap = {
    columns: { title: title.id, status: state.id, assignee: assignee.id, priority: priority.id, due: due.id, description: description.id },
    statuses: Object.fromEntries(ISSUE_STATUS_ROLES.map((r, i) => [r, status[i]!.id])) as IssueTemplateMap['statuses'],
  }
  const base = { query: { filters: [], sort: [] }, hidden: [], order: columns.map((c) => c.id) }
  return {
    columns, map,
    views: [
      { name: 'Kanban', kind: 'kanban', config: { ...base, groupBy: state.id, cardFields: [assignee.id, priority.id, due.id] } },
      { name: 'Lưới', kind: 'grid', config: base },
    ],
  }
}

/** Cột có nhận được vai không (chưa xét trùng). Giao diện dùng để lọc ô chọn cột thay. */
export function fitsIssueRole(role: keyof IssueTemplateMap['columns'], c: Column): boolean {
  if (c.archived) return false
  switch (role) {
    case 'title': case 'description': return c.type === 'text'
    case 'status': case 'priority': return c.type === 'select' && !c.select?.multi
    case 'assignee': return c.type === 'person' && !c.person?.multi && !!c.person?.bots
    case 'due': return c.type === 'date'
  }
}

/** Các vai hỏng của `map` trên `columns` (rỗng là đủ vai). Hai vai trùng cột hoặc lựa chọn thì vai đứng sau hỏng. */
export function issueMapProblems(columns: Column[], map: IssueTemplateMap): IssueRole[] {
  const out: IssueRole[] = []
  const used = new Set<string>()
  for (const [role, id] of Object.entries(map.columns) as Array<[keyof IssueTemplateMap['columns'], string]>) {
    const c = columns.find((x) => x.id === id)
    if (!c || used.has(id) || !fitsIssueRole(role, c)) out.push(role)
    else used.add(id)
  }
  const status = out.includes('status') ? [] : columns.find((c) => c.id === map.columns.status)?.select?.options ?? []
  const taken = new Set<string>()
  for (const role of ISSUE_STATUS_ROLES) {
    const id = map.statuses[role]
    if (taken.has(id) || !status.some((o) => o.id === id)) out.push(role)
    else taken.add(id)
  }
  return out
}

// GĐ 4 đợt 2: việc nền của issue.
export const ISSUE_WORK_STATES = ['queued', 'running', 'waiting', 'done', 'failed', 'cancelled'] as const
export type IssueWorkState = (typeof ISSUE_WORK_STATES)[number]
export const ISSUE_WORK_REASONS = ['turn_limit', 'timeout', 'denied', 'person_left', 'bot_unavailable', 'stopped', 'issue_cancelled', 'issue_deleted', 'table_archived', 'runtime_lost', 'budget_expired', 'error'] as const
export type IssueWorkReason = (typeof ISSUE_WORK_REASONS)[number]
export const ISSUE_WORK_LIMITS = { perBot: 3, perSpace: 10, modelCalls: 150, turnMs: 3_600_000, resultChars: 20_000, titleChars: 500, descriptionChars: 20_000 } as const

export const IssueWorkViewZ = z.object({
  id: z.string(), rowId: z.string(), botId: z.string(), botName: z.string(), requestedBy: z.string(), requestedByName: z.string(),
  state: z.enum(ISSUE_WORK_STATES), reason: z.enum(ISSUE_WORK_REASONS).nullable(),
  /** Lượt đã đọc dữ liệu riêng: chữ kết quả chỉ người bấm thấy tới khi họ đăng. */
  resultPrivate: z.boolean(), published: z.boolean(), result: z.string().nullable(),
  createdAt: z.string(), startedAt: z.string().nullable(), endedAt: z.string().nullable(),
  /** Cuộc chat của việc nền; chỉ người bấm nhận. */
  threadId: z.string().optional(),
})
export type IssueWorkView = z.infer<typeof IssueWorkViewZ>
