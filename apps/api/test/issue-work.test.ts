// GĐ 4 đợt 2: API việc nền của issue: quyền từng thủ tục, kết quả riêng tư (tiêu chí 7), nhắn thêm và Dừng ở thread 'work'.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { closeIssueWork, getTable, issueWorkById, schema, type IssueTable } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, admin: Rpc, an: Rpc, binh: Rpc, out: Rpc
let anId: string, spaceId: string, botId: string, tableId: string, titleCol: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
const NOT_FOUND = { code: 'NOT_FOUND' }
const run = async (id: string) => (await sys().select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const work = async (id: string) => (await issueWorkById(sys(), id))!
const internal = (path: string) => runtimeCalls(api).filter(([n]) => n === `internal ${path}`)
const issue = async (title = 'Sửa máy in') => (await admin.tables.rows.create({ tableId, values: { [titleCol]: title } })).id
const start = async (rowId: string, who: Rpc = an) => who.tables.work.start({ tableId, rowId, botId, title: 'Sửa máy in', description: 'kẹt giấy' })
const finish = (id: string, o: { private?: boolean } = {}) => sys().transaction(async (tx) => {
  const w = (await issueWorkById(tx, id))!
  await tx.update(schema.run).set({ status: 'completed', readPrivate: !!o.private }).where(eq(schema.run.id, w.runId))
  await closeIssueWork(tx, master(), { id, state: 'done', result: 'KẾT-QUẢ-42' })
})

beforeAll(async () => {
  api = await startTestApi()
  admin = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await admin.me.get()
  const join = async (email: string, name: string) => {
    await admin.members.invite({ email, role: 'member' })
    const c = rpcClient(api, await api.signUp(email, name))
    return { c, id: (await c.me.get()).user.id }
  }
  const a = await join('an@anphat.vn', 'An'), b = await join('binh@anphat.vn', 'Bình'), o = await join('ngoai@anphat.vn', 'Ngoài')
  an = a.c; anId = a.id; binh = b.c; out = o.c
  spaceId = (await admin.spaces.create({ name: 'Kho' })).id
  await admin.spaces.addMembers({ spaceId, userIds: [a.id, b.id], role: 'member' })
  await seedCredential(api, { id: 'cred-1', orgId: me.org.id, ownerId: me.user.id, models: ['m-1'] })
  botId = (await admin.bots.create({ spaceId, name: 'Sổ' })).id
  await admin.bots.update({ id: botId, patch: { modelProvider: 'cred-1', modelId: 'm-1' } })
  tableId = (await admin.tables.create({ spaceId, name: 'Issues', template: 'issues' })).id
  titleCol = ((await getTable(sys(), tableId)) as IssueTable).templateMap.columns.title
})
afterAll(async () => { await api?.close() })

test('start: thành viên mở được, ghi DB rồi gọi runtime; người ngoài space NOT_FOUND; đang mở thì CONFLICT', async () => {
  const rowId = await issue()
  await expect(start(rowId, out)).rejects.toMatchObject(NOT_FOUND)
  await expect(an.tables.work.start({ tableId, rowId: 'khong-co', botId, title: 'x', description: '' })).rejects.toMatchObject(NOT_FOUND)
  await expect(an.tables.work.start({ tableId, rowId, botId: 'khong-co', title: 'x', description: '' })).rejects.toMatchObject(NOT_FOUND)
  const before = internal('issue-work/kick').length
  const r = await start(rowId)
  expect(internal('issue-work/kick').length).toBe(before + 1)
  const w = await work(r.id)
  expect(w).toMatchObject({ rowId, botId, requestedBy: anId, threadId: r.threadId })
  expect(await run(w.runId)).toMatchObject({ trigger: 'work', status: 'waiting', tainted: false })
  await expect(start(rowId, binh)).rejects.toMatchObject({ code: 'CONFLICT' })
})

test('list: mọi thành viên thấy tình trạng, chỉ người bấm thấy threadId; người ngoài NOT_FOUND', async () => {
  const rowId = await issue()
  const r = await start(rowId)
  const mine = (await an.tables.work.list({ tableId, rowIds: [rowId] }))[0]!
  expect(mine).toMatchObject({ id: r.id, state: 'queued', requestedByName: 'An', botName: 'Sổ', threadId: r.threadId })
  const theirs = (await binh.tables.work.list({ tableId, rowIds: [rowId] }))[0]!
  expect(theirs).toMatchObject({ id: r.id, state: 'queued' })
  expect(theirs).not.toHaveProperty('threadId')
  await expect(out.tables.work.list({ tableId })).rejects.toMatchObject(NOT_FOUND)
})

test('tiêu chí 7: kết quả riêng tư người khác không thấy trước khi người bấm đăng; người khác không đăng được', async () => {
  const rowId = await issue()
  const r = await start(rowId)
  await finish(r.id, { private: true })
  expect((await an.tables.work.list({ tableId, rowIds: [rowId] }))[0]).toMatchObject({ resultPrivate: true, published: false, result: 'KẾT-QUẢ-42' })
  expect((await an.tables.work.list({ tableId })).find((w) => w.id === r.id)).toMatchObject({ state: 'done', result: null })
  const theirs = await binh.tables.work.list({ tableId, rowIds: [rowId] })
  expect(theirs[0]).toMatchObject({ resultPrivate: true, result: null })
  expect(JSON.stringify(theirs)).not.toContain('KẾT-QUẢ-42')
  await expect(binh.tables.work.publish({ workId: r.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(admin.tables.work.publish({ workId: r.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await an.tables.work.publish({ workId: r.id })
  expect((await binh.tables.work.list({ tableId, rowIds: [rowId] }))[0]).toMatchObject({ published: true, result: 'KẾT-QUẢ-42' })
})

test('stop: người bấm, chủ bot, quản trị; thành viên khác FORBIDDEN, người ngoài NOT_FOUND', async () => {
  const r = await start(await issue())
  await expect(binh.tables.work.stop({ workId: r.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(out.tables.work.stop({ workId: r.id })).rejects.toMatchObject(NOT_FOUND)
  await an.tables.work.stop({ workId: r.id })
  expect(await work(r.id)).toMatchObject({ stopReason: 'self_stopped' })
  expect(internal('issue-work/stop').at(-1)![1]).toEqual({ workId: r.id })
  const r2 = await start(await issue())
  await admin.tables.work.stop({ workId: r2.id })
  expect(await work(r2.id)).toMatchObject({ stopReason: 'stopped' })
})

test('rerun: chỉ người bấm, thread mới, dùng lại bản chụp', async () => {
  const rowId = await issue()
  const r = await start(rowId)
  await expect(an.tables.work.rerun({ workId: r.id })).rejects.toMatchObject({ code: 'CONFLICT' })
  await finish(r.id)
  await expect(binh.tables.work.rerun({ workId: r.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const again = await an.tables.work.rerun({ workId: r.id })
  expect(again.threadId).not.toBe(r.threadId)
  expect(await work(again.id)).toMatchObject({ rowId, botId, requestedBy: anId })
})

test('nhắn khi việc đang đỗ: lượt đỗ còn, tin xếp sau với mode queue, lượt người thường; Dừng đánh dấu dừng và bỏ tin chờ', async () => {
  const r = await start(await issue())
  const w = await work(r.id)
  await sys().update(schema.run).set({ status: 'parked', parkReason: 'approval' }).where(eq(schema.run.id, w.runId))
  const sent = await an.threads.send({ botId, workThreadId: r.threadId, text: 'thêm ý', clientNonce: 'n1' })
  expect(await run(sent.runId)).toMatchObject({ trigger: 'user', status: 'waiting', approvalFloor: null, userId: anId, threadId: r.threadId })
  expect((await run(w.runId)).status).toBe('parked')
  expect(runtimeCalls(api).find(([n, p]) => n === 'prompt' && p.runId === sent.runId)![1]).toMatchObject({ botId: `${botId}+${r.threadId}`, mode: 'queue' })
  const h = await an.threads.history({ botId, workThreadId: r.threadId })
  expect(h.work).toMatchObject({ tableId: expect.any(String), rowId: expect.any(String), title: expect.any(String) })
  expect(h.threadId).toBe(r.threadId)
  expect(await an.threads.stop({ botId, workThreadId: r.threadId })).toEqual({ stopped: true })
  expect(await work(r.id)).toMatchObject({ stopReason: 'self_stopped' })
  expect((await run(sent.runId)).status).toBe('cancelled')
  expect(internal('issue-work/stop').at(-1)![1]).toEqual({ workId: r.id })
})

test('workThreadId của người khác: NOT_FOUND ở cả bốn đầu vào', async () => {
  const r = await start(await issue())
  for (const who of [binh, admin]) {
    await expect(who.threads.history({ botId, workThreadId: r.threadId })).rejects.toMatchObject(NOT_FOUND)
    await expect(who.threads.send({ botId, workThreadId: r.threadId, text: 'x', clientNonce: 'z' })).rejects.toMatchObject(NOT_FOUND)
    await expect(who.threads.stop({ botId, workThreadId: r.threadId })).rejects.toMatchObject(NOT_FOUND)
    await expect((async () => { for await (const _ of await who.threads.subscribe({ botId, workThreadId: r.threadId, afterSeq: 0 })) break })()).rejects.toMatchObject(NOT_FOUND)
  }
  expect((await work(r.id)).stopReason).toBeNull()
})

test('sửa bảng đặt dấu dừng thì gọi runtime xử lý ngay', async () => {
  const rowId = await issue()
  await start(rowId)
  const before = internal('issue-work/kick').length
  await an.tables.rows.delete({ tableId, rowIds: [rowId] })
  expect(internal('issue-work/kick').length).toBe(before + 1)
  const rows = await sys().select().from(schema.issueWork).where(and(eq(schema.issueWork.rowId, rowId)))
  expect(rows[0]!.stopReason).toBe('issue_deleted')
})

test('gỡ người khỏi space: việc nền của họ được đánh dấu person_left trước khi huỷ, và báo runtime', async () => {
  const r = await start(await issue())
  await admin.spaces.removeMember({ spaceId, userId: anId })
  try {
    expect(await work(r.id)).toMatchObject({ stopReason: 'person_left' })
    expect(internal('issue-work/stop').at(-1)![1]).toEqual({ workId: r.id })
  } finally { await admin.spaces.addMembers({ spaceId, userIds: [anId], role: 'member' }) }
})
