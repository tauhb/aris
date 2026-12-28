// GĐ 4: bảng Issues (mẫu, vai cột, tra bảng và dòng) trên Postgres thật, ghi dưới RLS như API.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import type { Column } from '@aris/contracts/tables'
import {
  archiveTable, botHasIssueTable, createDb, createRows, createTable, findIssue, getRow, getTable, issuePatch, issueView, listIssueTables, queryRows,
  resolveIssueTable, runMigrations, saveColumns, schema, spaceMembers, spacePeople, TableError, withTenant, type Db, type IssueTable,
} from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const A = 'user:u1'

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values(['s0', 's1', 's2', 's3'].map((id) => ({ id, orgId: 'o1', name: id, ownerId: 'u1' })))
  await sys.insert(schema.spaceMember).values(['s0', 's1', 's2', 's3'].map((spaceId) => ({ spaceId, userId: 'u1', orgId: 'o1', role: 'owner' as const })))
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Nghỉ', archivedAt: new Date() },
    { id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Đã xoá', archivedAt: new Date(), deletedAt: new Date() },
    { id: 'b0', orgId: 'o1', spaceId: 's0', ownerId: 'u1', name: 'Không' }])
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, u1, fn)
const rejects = (p: Promise<unknown>, code: string, message?: RegExp) =>
  expect(p).rejects.toMatchObject({ name: 'TableError', code, ...(message ? { message: expect.stringMatching(message) } : {}) })
const mk = (spaceId: string, name: string) => run((tx) => createTable(tx, { orgId: 'o1', spaceId, name, template: 'issues', actor: A }))
const get = async (id: string) => (await getTable(sys, id))! as IssueTable

test('spacePeople: người cộng bot chưa xoá hẳn, bot lưu trữ có cờ; spaceMembers giữ nguyên', async () => {
  expect(await run((tx) => spacePeople(tx, 's1'))).toEqual([
    { id: 'u1', name: 'Lan', email: 'u1@x.vn', image: null },
    { id: 'bot:b1', name: 'Aris', email: '', image: null },
    { id: 'bot:b2', name: 'Nghỉ', email: '', image: null, archived: true },
  ])
  expect((await spaceMembers(sys, 's1')).map((m) => m.id)).toEqual(['u1'])
})

test('tạo từ mẫu: Kanban đứng đầu rồi Lưới; không đi cùng columns', async () => {
  const { id, viewId } = await mk('s1', 'Issues')
  const tb = await get(id)
  expect(tb.template).toBe('issues')
  expect(tb.columns.map((c) => c.name)).toEqual(['Tiêu đề', 'Trạng thái', 'Người nhận', 'Ưu tiên', 'Hạn', 'Mô tả'])
  const views = await sys.select().from(schema.dataTableView).where(eq(schema.dataTableView.tableId, id)).orderBy(schema.dataTableView.position)
  expect(views.map((v) => [v.name, v.kind])).toEqual([['Kanban', 'kanban'], ['Lưới', 'grid']])
  expect(views[0]!.id).toBe(viewId)
  expect(views[0]!.config.groupBy).toBe(tb.templateMap!.columns.status)
  await rejects(run((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Hai', template: 'issues', columns: tb.columns, actor: A })), 'INVALID')
})

test('đổi tên cột và nhãn thì vai vẫn đúng; xoá cột Hạn báo TEMPLATE_ROLE; chọn cột thay thì lưu; bỏ mẫu thành bảng thường', async () => {
  const { id } = await mk('s2', 'Issues')
  const tb = await get(id)
  const map = tb.templateMap!
  const renamed: Column[] = tb.columns.map((c) => (c.id === map.columns.status
    ? { ...c, name: 'Tiến độ', select: { multi: false, options: [...c.select!.options.map((o) => (o.id === map.statuses.in_progress ? { ...o, label: 'Đang chạy' } : o)), { id: 'o_them', label: 'Chờ khách', color: 'pink' as const }] } }
    : c))
  await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: renamed, actor: A }))
  const members = await spacePeople(sys, 's2')
  let now = await get(id)
  const patch = issuePatch(now, { title: 'Sửa lỗi', status: 'in_progress', assignee: 'u1@x.vn', priority: 'gấp', due: '2026-12-31', description: 'mô tả' }, members)
  const [rowId] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [patch] }))
  expect(issueView(now, (await getRow(sys, id, rowId!))!, members)).toEqual({
    id: rowId, revision: 1, table: 'Issues', title: 'Sửa lỗi', status: 'Đang chạy', statusRole: 'in_progress', assignee: 'Lan', priority: 'Gấp', due: '2026-12-31', description: 'mô tả',
  })
  expect(() => issuePatch(now, { status: 'xong' }, members)).toThrow(TableError)

  const noDue = now.columns.filter((c) => c.id !== map.columns.due)
  const err = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 2, columns: noDue, actor: A })).catch((e) => e)
  expect(err).toMatchObject({ code: 'TEMPLATE_ROLE', data: { roles: ['due'] } })
  // bớt lựa chọn đang giữ vai cũng vậy
  const noDone = now.columns.map((c) => (c.id === map.columns.status ? { ...c, select: { multi: false, options: c.select!.options.filter((o) => o.id !== map.statuses.done) } } : c))
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 2, columns: noDone, actor: A })), 'TEMPLATE_ROLE')

  const replaced: Column[] = [...noDue, { id: 'c_han_moi', name: 'Hạn mới', type: 'date', date: { withTime: false } }]
  await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 2, columns: replaced, templateMap: { ...map, columns: { ...map.columns, due: 'c_han_moi' } }, actor: A }))
  now = await get(id)
  expect(now.templateMap!.columns.due).toBe('c_han_moi')
  // chỉ đổi map vẫn tăng schemaRev
  const swapped = { ...now.templateMap!, statuses: { ...now.templateMap!.statuses, backlog: 'o_them' } }
  expect((await run((tx) => saveColumns(tx, { tableId: id, expectedRev: now.schemaRev, columns: now.columns, templateMap: swapped, actor: A }))).schemaRev).toBe(now.schemaRev + 1)

  now = await get(id)
  await run((tx) => saveColumns(tx, { tableId: id, expectedRev: now.schemaRev, columns: now.columns, templateMap: null, actor: A }))
  now = await get(id)
  expect([now.template, now.templateMap]).toEqual([null, null])
  await run((tx) => saveColumns(tx, { tableId: id, expectedRev: now.schemaRev, columns: now.columns.filter((c) => c.id !== 'c_han_moi'), actor: A }))
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: now.schemaRev + 1, columns: now.columns, templateMap: map, actor: A })), 'INVALID')
})

test('resolveIssueTable 0, 1, 2 bảng và bảng lưu trữ; findIssue chỉ ra dòng của bảng Issues trong space', async () => {
  await rejects(resolveIssueTable(sys, 's3'), 'NOT_FOUND')
  expect(await botHasIssueTable(sys, 'b0')).toBe(false)
  const one = await mk('s3', 'Lỗi')
  expect((await resolveIssueTable(sys, 's3')).id).toBe(one.id)
  const two = await mk('s3', 'Việc')
  await rejects(resolveIssueTable(sys, 's3'), 'INVALID', /Lỗi.*Việc/)
  expect((await resolveIssueTable(sys, 's3', 'việc')).id).toBe(two.id)
  expect((await resolveIssueTable(sys, 's3', one.id)).id).toBe(one.id)
  await rejects(resolveIssueTable(sys, 's3', 'Không có'), 'NOT_FOUND')

  const plain = await run((tx) => createTable(tx, { orgId: 'o1', spaceId: 's3', name: 'Thường', actor: A }))
  await rejects(resolveIssueTable(sys, 's3', 'Thường'), 'NOT_FOUND')
  const title = (await get(one.id)).templateMap!.columns.title
  const [inIssue] = await run((tx) => createRows(tx, { tableId: one.id, actor: A, rows: [{ [title]: 'x' }] }))
  const [inPlain] = await run((tx) => createRows(tx, { tableId: plain.id, actor: A, rows: [{}] }))
  expect((await findIssue(sys, 's3', inIssue!))!.table.id).toBe(one.id)
  expect(await findIssue(sys, 's3', inPlain!)).toBeNull()
  expect(await findIssue(sys, 's1', inIssue!)).toBeNull()

  expect((await listIssueTables(sys, 's3')).map((x) => x.name)).toEqual(['Lỗi', 'Việc'])
  await run((tx) => archiveTable(tx, { tableId: one.id, actor: A }))
  expect((await resolveIssueTable(sys, 's3')).id).toBe(two.id)
  expect(await findIssue(sys, 's3', inIssue!)).toBeNull()
  await run((tx) => archiveTable(tx, { tableId: two.id, actor: A }))
  expect(await listIssueTables(sys, 's3')).toEqual([])
  await sys.insert(schema.bot).values({ id: 'b4', orgId: 'o1', spaceId: 's3', ownerId: 'u1', name: 'S3' })
  expect(await botHasIssueTable(sys, 'b4')).toBe(false)
  expect(await botHasIssueTable(sys, 'b1')).toBe(true)
})

test('sắp xếp cột người: bảng thường không đụng bảng bot; cột cho bot tra bot theo khoá chính', async () => {
  const s = createDb(t.ownerUrl)
  try {
    const { id } = await mk('s3', 'Sắp xếp')
    const tb = await get(id)
    const assignee = tb.templateMap!.columns.assignee
    await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ [tb.templateMap!.columns.title]: 'người', [assignee]: 'u1' }] }))
    const seen: string[] = []
    const real = s.pool.query.bind(s.pool) as (...a: unknown[]) => unknown
    vi.spyOn(s.pool, 'query').mockImplementation(((...a: unknown[]) => { const q = a[0] as { text?: string } | string; seen.push(typeof q === 'string' ? q : q.text ?? ''); return real(...a) }) as never)
    const sqlOf = async (columns: Column[]) => {
      seen.length = 0
      const page = await queryRows(s.db, { ...tb, columns }, { filters: [], sort: [{ column: assignee, dir: 'asc' }] }, { viewerId: 'u1', today: '2026-12-25' }, 50)
      expect(page.rows).toHaveLength(1)
      return seen.join('\n')
    }
    const withBots = await sqlOf(tb.columns)
    expect(withBots).toContain('substr(')
    expect(withBots).not.toContain("'bot:' ||")
    expect(await sqlOf(tb.columns.map((c) => (c.id === assignee ? { ...c, person: { multi: false } } : c)))).not.toContain('"bot"')
  } finally { vi.restoreAllMocks(); await s.pool.end() }
})
