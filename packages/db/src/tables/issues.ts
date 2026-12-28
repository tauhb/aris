// GĐ 4: bảng Issues. Đọc theo vai (template_map), nên người dùng đổi tên cột, nhãn mà tool vẫn đúng.
import { and, asc, eq, isNull } from 'drizzle-orm'
import { ISSUE_STATUS_ROLES, type IssueStatusRole, type IssueTemplateMap, type Member } from '@aris/contracts/tables'
import type { Db } from '../client.ts'
import type { Tx } from '../tenant.ts'
import { bot, dataTable, dataTableRow } from '../schema/app.ts'
import { namesToPatch, valuesToNames } from './names.ts'
import type { RowRecord } from './query.ts'
import type { TableRecord } from './read.ts'
import { TableError } from './values.ts'

type Q = Tx | Db
export type IssueTable = TableRecord & { templateMap: IssueTemplateMap }
export interface IssueFields { title?: unknown; description?: unknown; status?: unknown; assignee?: unknown; priority?: unknown; due?: unknown }

const liveIssue = () => and(eq(dataTable.template, 'issues'), isNull(dataTable.archivedAt))

export async function listIssueTables(q: Q, spaceId: string): Promise<IssueTable[]> {
  return await (q as Db).select().from(dataTable).where(and(eq(dataTable.spaceId, spaceId), liveIssue())).orderBy(asc(dataTable.name), asc(dataTable.id)) as IssueTable[]
}

export async function botHasIssueTable(q: Q, botId: string): Promise<boolean> {
  const [r] = await (q as Db).select({ id: dataTable.id }).from(dataTable).innerJoin(bot, eq(bot.spaceId, dataTable.spaceId))
    .where(and(eq(bot.id, botId), liveIssue())).limit(1)
  return !!r
}

/** Bảng Issues theo mã hoặc tên; không nêu thì space phải có đúng một bảng. */
export async function resolveIssueTable(q: Q, spaceId: string, ref?: string): Promise<IssueTable> {
  const all = await listIssueTables(q, spaceId)
  const names = all.map((t) => t.name).join(', ')
  const key = (ref ?? '').trim()
  if (key) {
    const k = key.toLocaleLowerCase('vi')
    const hit = all.find((t) => t.id === key) ?? all.find((t) => t.name.toLocaleLowerCase('vi') === k)
    if (hit) return hit
    throw new TableError('NOT_FOUND', `Không có bảng Issues "${key.slice(0, 64)}".${names ? ` Các bảng Issues: ${names}.` : ''}`)
  }
  if (!all.length) throw new TableError('NOT_FOUND', 'Space chưa có bảng Issues nào.')
  if (all.length > 1) throw new TableError('INVALID', `Có ${all.length} bảng Issues: ${names}. Nêu "table".`)
  return all[0]!
}

/** Chỉ dòng thuộc bảng Issues chưa lưu trữ của space. */
export async function findIssue(q: Q, spaceId: string, issueId: string): Promise<{ table: IssueTable; row: RowRecord } | null> {
  const [r] = await (q as Db).select({ table: dataTable, row: dataTableRow }).from(dataTableRow)
    .innerJoin(dataTable, eq(dataTable.id, dataTableRow.tableId))
    .where(and(eq(dataTableRow.id, issueId), eq(dataTable.spaceId, spaceId), liveIssue()))
  return r ? { table: r.table as IssueTable, row: r.row } : null
}

export function issueView(table: IssueTable, row: Pick<RowRecord, 'id' | 'revision' | 'values'>, members: Member[]) {
  const map = table.templateMap
  const named = valuesToNames(table.columns, row.values, { members })
  const of = (role: keyof IssueTemplateMap['columns']): unknown => {
    const c = table.columns.find((x) => x.id === map.columns[role])
    return (c && named[c.name]) ?? null
  }
  const status = row.values[map.columns.status]
  return {
    id: row.id, revision: row.revision, table: table.name, title: of('title'), status: of('status'),
    statusRole: ISSUE_STATUS_ROLES.find((r) => map.statuses[r] === status) ?? null,
    assignee: of('assignee'), priority: of('priority'), due: of('due'), description: of('description'),
  }
}

/** Trường theo vai → mã cột. Trường bỏ trống (undefined) thì không đụng; null hay '' thì xoá ô. */
export function issuePatch(table: IssueTable, fields: IssueFields, members: Member[]): Record<string, unknown> {
  const map = table.templateMap
  const byName: Record<string, unknown> = {}
  const out: Record<string, unknown> = {}
  for (const role of ['title', 'description', 'assignee', 'priority', 'due'] as const) {
    if (fields[role] === undefined) continue
    const col = table.columns.find((c) => c.id === map.columns[role] && !c.archived)
    if (col) byName[col.name] = fields[role]
  }
  Object.assign(out, namesToPatch(table.columns, byName, { members }))
  if (fields.status !== undefined) {
    const role = fields.status as IssueStatusRole
    if (!ISSUE_STATUS_ROLES.includes(role)) throw new TableError('INVALID', `status chỉ nhận: ${ISSUE_STATUS_ROLES.join(', ')}.`)
    out[map.columns.status] = map.statuses[role]
  }
  return out
}
