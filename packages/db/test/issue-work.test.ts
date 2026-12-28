// GĐ 4 đợt 2: mở, đóng, đăng việc nền và trạng thái suy ra từ lượt, trên Postgres thật.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import {
  archiveTable, closeIssueWork, createDb, createRows, createTable, deleteRows, deleteTable, getRow, getTable, issueWorkOfRun, issueWorkStatus, listOpenIssueWork, markReadPrivate,
  newWrappedSpaceKey, publishIssueWork, readIssueSnapshot, readRunPrompt, runMigrations, schema, startIssueWork, updateRow,
  withTenant, type Db, type IssueTable,
} from '../src/index.ts'

const master = Buffer.alloc(32, 7)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, out = { userId: 'u3', orgId: 'o1' }
let tableId: string
const rows: string[] = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u3', name: 'Ngoài', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 's2', ownerId: 'u1' }])
  await sys.insert(schema.member).values(['u1', 'u2'].map((userId) => ({ id: 'm-' + userId, organizationId: 'o1', userId, role: 'member', createdAt: new Date() })))
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' },
    { id: 'bcli', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'CLI', engine: 'agent' },
    { id: 'bold', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Cũ', archivedAt: new Date() },
    { id: 'bfar', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Xa' }])
  tableId = (await withTenant(app, u1, (tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))).id
  const col = (await getTable(sys, tableId))!.templateMap!.columns.title
  for (let i = 0; i < 6; i++) rows.push((await withTenant(app, u1, (tx) => createRows(tx, { tableId, actor: 'user:u1', rows: [{ [col]: `việc ${i}` }] })))[0]!)
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const table = async () => (await getTable(sys, tableId)) as IssueTable
const start = (issueId: string, userId = 'u1', botId = 'b1', extra: { tainted?: boolean; description?: string } = {}) =>
  sys.transaction((tx) => startIssueWork(tx, master, { issueId, botId, userId, title: 'Sửa lỗi đăng nhập', ...extra }))
const counts = async () => ({ threads: (await sys.select().from(schema.thread)).length, runs: (await sys.select().from(schema.run)).length })
const view = async (who: typeof u1, rowId: string) => withTenant(app, who, (tx) => issueWorkStatus(tx, master, { tableId, rowIds: [rowId] }))

test('mở việc: thread work, lượt chờ sàn risky, lời nhắn niêm, issue sang Đang làm và nhận bot khi ô trống', async () => {
  const w = await start(rows[0]!, 'u1', 'b1', { description: 'mô tả riêng' })
  const [th] = await sys.select().from(schema.thread).where(eq(schema.thread.id, w.threadId))
  expect(th).toMatchObject({ kind: 'work', userId: 'u1', botId: 'b1' })
  const [r] = await sys.select().from(schema.run).where(eq(schema.run.id, w.runId))
  expect(r).toMatchObject({ trigger: 'work', status: 'waiting', userId: 'u1', startedBy: 'u1', approvalFloor: 'risky', maxModelCalls: 150, tainted: false, readPrivate: false, privateTo: 'u1' })
  const prompt = await sys.transaction((tx) => readRunPrompt(tx, master, w.runId))
  expect(prompt!.text).toContain('mô tả riêng')
  expect(prompt!.text).toContain(`work/${rows[0]}/`)
  expect(await readIssueSnapshot(sys, master, w.id)).toEqual({ title: 'Sửa lỗi đăng nhập', description: 'mô tả riêng' })
  expect((await issueWorkOfRun(sys, w.runId))!.snapshot).not.toContain('mô tả riêng')
  const map = (await table()).templateMap
  const row = (await getRow(sys, tableId, rows[0]!))!
  expect(row.values[map.columns.status]).toBe(map.statuses.in_progress)
  expect(row.values[map.columns.assignee]).toBe('bot:b1')
  expect(await view(u1, rows[0]!)).toMatchObject([{ state: 'queued', botName: 'Aris', requestedByName: 'Lan', threadId: w.threadId }])
  expect((await view(u2, rows[0]!))[0]).not.toHaveProperty('threadId')
})

test('hai người bấm cùng lúc: một thắng, một nhận ALREADY_OPEN kèm tên; đóng rồi thì mở lại được', async () => {
  const before = await counts()
  const got = await Promise.allSettled([start(rows[1]!, 'u1'), start(rows[1]!, 'u2')])
  const ok = got.filter((g) => g.status === 'fulfilled'), bad = got.filter((g) => g.status === 'rejected')
  expect([ok.length, bad.length]).toEqual([1, 1])
  const err = (bad[0] as PromiseRejectedResult).reason
  expect(err).toMatchObject({ code: 'ALREADY_OPEN' })
  expect(['Lan', 'Minh']).toContain(err.data.by)
  expect(await counts()).toEqual({ threads: before.threads + 1, runs: before.runs + 1 })
  const id = (ok[0] as PromiseFulfilledResult<{ id: string }>).value.id
  expect(await sys.transaction((tx) => closeIssueWork(tx, master, { id, state: 'done' }))).toBe(true)
  expect(await sys.transaction((tx) => closeIssueWork(tx, master, { id, state: 'failed' }))).toBe(false)
  await start(rows[1]!, 'u2')
})

test('bot CLI, lưu trữ, khác space và người ngoài space: từ chối, không để lại thread hay lượt', async () => {
  const before = await counts()
  for (const bot of ['bcli', 'bold', 'bfar']) await expect(start(rows[2]!, 'u1', bot)).rejects.toMatchObject({ code: 'BOT_UNAVAILABLE' })
  await expect(start(rows[2]!, 'u3')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(start('khong-co')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await counts()).toEqual(before)
})

test('người nhận đã có thì giữ nguyên; mở từ tool thì lượt đã nhiễm', async () => {
  const map = (await table()).templateMap
  await sys.transaction((tx) => updateRow(tx, { tableId, rowId: rows[2]!, values: { [map.columns.assignee]: 'u2' }, actor: 'user:u1', master, chain: null, originRoutineId: null }))
  const w = await start(rows[2]!, 'u1', 'b1', { tainted: true })
  expect((await getRow(sys, tableId, rows[2]!))!.values[map.columns.assignee]).toBe('u2')
  const [r] = await sys.select().from(schema.run).where(eq(schema.run.id, w.runId))
  expect(r).toMatchObject({ tainted: true, taintSource: 'bảng dữ liệu' })
})

test('sáu trạng thái suy ra từ lượt và thẻ mở', async () => {
  const w = await start(rows[3]!)
  const state = async () => (await view(u1, rows[3]!))[0]!.state
  const set = (status: string) => sys.update(schema.run).set({ status }).where(eq(schema.run.id, w.runId))
  for (const [status, want] of [['queued', 'queued'], ['running', 'running'], ['parked', 'waiting']] as const) { await set(status); expect(await state()).toBe(want) }
  await set('running')
  const [m] = await sys.select().from(schema.message).where(eq(schema.message.runId, w.runId))
  await sys.insert(schema.waitingCard).values({ messageId: m!.id, orgId: 'o1', spaceId: 's1', threadId: w.threadId, botId: 'b1', runId: w.runId, assigneeUserId: 'u1', kind: 'tool-approval', expiresAt: new Date(Date.now() + 60_000) })
  expect(await state()).toBe('waiting')
  await sys.update(schema.waitingCard).set({ closedAt: new Date() }).where(eq(schema.waitingCard.messageId, m!.id))
  expect(await state()).toBe('running')
  expect((await listOpenIssueWork(sys, { spaceId: 's1' })).some((x) => x.work.id === w.id && x.runStatus === 'running')).toBe(true)
  await sys.transaction((tx) => closeIssueWork(tx, master, { id: w.id, state: 'cancelled', reason: 'stopped' }))
  expect(await view(u1, rows[3]!)).toMatchObject([{ state: 'cancelled', reason: 'stopped' }])
})

test('kết quả riêng tư: người khác không thấy tới khi người bấm đăng; không riêng tư thì thấy ngay', async () => {
  const w = await start(rows[4]!)
  await markReadPrivate(sys, [w.runId])
  await sys.transaction((tx) => closeIssueWork(tx, master, { id: w.id, state: 'done', result: 'thư của sếp' }))
  expect((await issueWorkOfRun(sys, w.runId))!.result).not.toContain('thư của sếp')
  expect((await view(u1, rows[4]!))[0]).toMatchObject({ state: 'done', resultPrivate: true, published: false, result: 'thư của sếp' })
  expect((await view(u2, rows[4]!))[0]).toMatchObject({ state: 'done', resultPrivate: true, result: null })
  expect(await view(out, rows[4]!)).toEqual([])
  expect(await publishIssueWork(sys, { workId: w.id, userId: 'u2' })).toBe(false)
  expect(await publishIssueWork(sys, { workId: w.id, userId: 'u1' })).toBe(true)
  expect((await view(u2, rows[4]!))[0]).toMatchObject({ published: true, result: 'thư của sếp' })

  const open = await start(rows[4]!)
  await sys.transaction((tx) => closeIssueWork(tx, master, { id: open.id, state: 'done', result: 'kết quả chung' }))
  expect((await view(u2, rows[4]!))[0]).toMatchObject({ resultPrivate: false, result: 'kết quả chung' })
})

test('thiếu vai trạng thái thì việc vẫn mở, dòng giữ nguyên', async () => {
  const id = (await withTenant(app, u1, (tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Hỏng', template: 'issues', actor: 'user:u1' }))).id
  const tb = (await getTable(sys, id)) as IssueTable
  const map = tb.templateMap
  const [rowId] = await withTenant(app, u1, (tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [{ [map.columns.title]: 'x' }] }))
  // Vai hỏng chỉ có được khi dữ liệu lệch: ghi thẳng.
  await sys.update(schema.dataTable).set({ templateMap: { ...map, statuses: { ...map.statuses, in_progress: 'o_mat' } } }).where(eq(schema.dataTable.id, id))
  await start(rowId!)
  expect((await getRow(sys, id, rowId!))!.values[map.columns.status]).toBeUndefined()
})

test('kéo sang Huỷ, xoá dòng, lưu trữ rồi xoá bảng đặt dấu dừng; giao dịch huỷ thì dấu mất; sửa cột khác không đặt', async () => {
  const id = (await withTenant(app, u1, (tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Dừng', template: 'issues', actor: 'user:u1' }))).id
  const map = ((await getTable(sys, id)) as IssueTable).templateMap
  const made = await withTenant(app, u1, (tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [0, 1, 2].map((i) => ({ [map.columns.title]: `x${i}` })) }))
  const works: Array<Awaited<ReturnType<typeof start>>> = []
  for (const r of made) works.push(await start(r))
  const mark = async (i: number) => (await issueWorkOfRun(sys, works[i]!.runId))!.stopReason
  const set = (who: typeof u1, rowId: string, values: Record<string, unknown>) =>
    withTenant(app, who, (tx) => updateRow(tx, { tableId: id, rowId, values, actor: `user:${who.userId}`, master, chain: null, originRoutineId: null }))
  await set(u2, made[0]!, { [map.columns.title]: 'đổi tên' })
  await set(u2, made[0]!, { [map.columns.status]: map.statuses.in_review })
  expect(await mark(0)).toBeNull()
  await expect(withTenant(app, u2, async (tx) => {
    await updateRow(tx, { tableId: id, rowId: made[0]!, values: { [map.columns.status]: map.statuses.cancelled }, actor: 'user:u2', master, chain: null, originRoutineId: null })
    throw new Error('huỷ giao dịch')
  })).rejects.toThrow('huỷ giao dịch')
  expect(await mark(0)).toBeNull()
  await set(u2, made[0]!, { [map.columns.status]: map.statuses.cancelled })
  expect(await mark(0)).toBe('issue_cancelled')
  await withTenant(app, u2, (tx) => deleteRows(tx, { tableId: id, rowIds: [made[1]!], actor: 'user:u2' }))
  expect(await mark(1)).toBe('issue_deleted')
  await withTenant(app, u1, (tx) => archiveTable(tx, { tableId: id, actor: 'user:u1' }))
  expect(await mark(2)).toBe('table_archived')
  await withTenant(app, u1, (tx) => deleteTable(tx, { tableId: id }))
  expect(await mark(2)).toBe('table_archived')
})
