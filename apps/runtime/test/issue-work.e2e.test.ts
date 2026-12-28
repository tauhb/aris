// GĐ 4 đợt 2: việc nền qua runtime thật trong tiến trình riêng — khởi động lại khi đang xếp hàng, đang chạy, đang chờ thẻ; hết tiền.
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createRows, createTable, getRow, getTable, issueWorkById, listOpenIssueWork, readMemory, recordSpend, schema, setBudget, startIssueWork, type IssueTable } from '@aris/db'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness, tableId: string

beforeEach(async () => {
  h = await startRestartHarness()
  tableId = (await h.db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))).id
  await h.start()
}, 60_000)
afterEach(async () => { await h?.close() }, 60_000)

const table = async () => (await getTable(h.db, tableId)) as IssueTable
async function open(title: string, userId = 'u1') {
  const map = (await table()).templateMap
  const [rowId] = await h.db.transaction((tx) => createRows(tx, { tableId, actor: 'user:u1', rows: [{ [map.columns.title]: title }] }))
  const w = await h.db.transaction((tx) => startIssueWork(tx, h.master, { issueId: rowId!, botId: 'b1', userId, title }))
  return { ...w, rowId: rowId! }
}
type W = Awaited<ReturnType<typeof open>>
const run = async (w: W) => (await h.db.select().from(schema.run).where(eq(schema.run.id, w.runId)))[0]!
const work = async (w: W) => (await issueWorkById(h.db, w.id))!
const role = async (w: W) => { const map = (await table()).templateMap; const v = (await getRow(h.db, tableId, w.rowId))!.values[map.columns.status]; return Object.entries(map.statuses).find(([, id]) => id === v)?.[0] }
const callsFor = (title: string) => h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText.includes(`Tiêu đề: ${title}`)).length
const until = (f: () => Promise<unknown>) => vi.waitFor(f, { timeout: 40_000, interval: 100 })

test('khởi động lại khi đang xếp hàng: chạy đúng một lần, xong thì Chờ xem', async () => {
  h.mock.script({ when: (r) => r.lastUserText.includes('Tiêu đề: xếp hàng'), reply: { text: 'KQ-XEP-HANG' } })
  await h.kill()
  const w = await open('xếp hàng')
  // Runtime chết sau khi nhận việc mà chưa gửi: dấu đã gửi còn, lượt chưa chạy.
  await h.db.update(schema.issueWork).set({ startedAt: new Date() }).where(eq(schema.issueWork.id, w.id))
  await h.start()
  await until(async () => expect((await work(w)).state).toBe('done'))
  expect(callsFor('xếp hàng')).toBe(1)
  expect(await role(w)).toBe('in_review')
}, 120_000)

test('khởi động lại khi đang chạy: failed, không tự chạy lại', async () => {
  h.mock.script({ when: (r) => r.lastUserText.includes('Tiêu đề: đang chạy'), delayMs: 30_000, reply: { text: 'không tới' } })
  const w = await open('đang chạy')
  await h.send('issue')
  await until(async () => { expect((await run(w)).status).toBe('running'); expect(callsFor('đang chạy')).toBe(1) })
  await h.kill(); await h.start()
  await until(async () => expect((await work(w)).state).toBe('failed'))
  expect((await work(w)).reason).toBe('runtime_lost')
  expect(await role(w)).toBe('todo')
  await h.send('issue')
  await new Promise((r) => setTimeout(r, 2_000))
  expect(callsFor('đang chạy')).toBe(1)
  expect(await listOpenIssueWork(h.db)).toEqual([])
}, 120_000)

test('thẻ đang chờ: khởi động lại thì đỗ, duyệt xong chạy tiếp và đóng việc (tiêu chí 8)', async () => {
  const out = join(h.dir, 'work.txt')
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Tiêu đề: cần duyệt'), reply: { toolCall: { name: 'shell', args: { command: `echo x >> ${out}` } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Hệ thống đã ngắt'), reply: { toolCall: { name: 'shell', args: { command: `echo x >> ${out}` } } } })
  const w = await open('cần duyệt')
  await h.send('issue')
  const card = await h.waitCard('shell')
  await h.kill(); await h.start()
  await until(async () => expect((await run(w)).status).toBe('parked'))
  expect((await work(w)).state).toBe('open')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await until(async () => expect((await work(w)).state).toBe('done'))
  expect(h.lines('work.txt')).toBe(1)
  expect(await role(w)).toBe('in_review')
}, 150_000)

test('hết tiền thì đỗ chờ, việc còn mở; nâng trần thì chạy tiếp', async () => {
  h.mock.script({ when: (r) => r.lastUserText.includes('Tiêu đề: hết tiền'), reply: { text: 'KQ-TIEN' } })
  await h.db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'mock-a', input: '1', output: '1' })
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await recordSpend(h.db, { orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'turn', model: 'c1/mock-a', inputTokens: 2_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, userId: 'u1' })
  const w = await open('hết tiền')
  await h.send('issue')
  await until(async () => expect((await run(w)).status).toBe('parked'))
  expect((await run(w)).parkReason).toBe('budget')
  expect((await work(w)).state).toBe('open')
  expect(callsFor('hết tiền')).toBe(0)
  await setBudget(h.db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
  await h.send('budget')
  await until(async () => expect((await work(w)).state).toBe('done'))
  expect(callsFor('hết tiền')).toBe(1)
}, 150_000)

test('người rời space rồi thẻ được duyệt: lượt bị huỷ, thao tác không chạy', async () => {
  const out = join(h.dir, 'left.txt')
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Tiêu đề: rời space'), reply: { toolCall: { name: 'shell', args: { command: `echo x >> ${out}` } } } })
  await h.db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' })
  await h.db.insert(schema.member).values({ id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' })
  await h.db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  const w = await open('rời space', 'u2')
  await h.send('issue')
  const card = await h.waitCard('shell')
  await h.kill(); await h.start()
  await until(async () => expect((await run(w)).status).toBe('parked'))
  await h.db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
  await h.send('answer', { cardId: card.id, decision: 'once', userId: 'u2' }).catch(() => {})
  // Người đã rời không còn quyền duyệt: thẻ được quyết thay như khi hết hạn thì cũng không chạy.
  if ((await run(w)).status === 'parked') await h.send('answer', { cardId: card.id, decision: 'once', userId: 'u1' })
  await until(async () => expect((await work(w)).state).toBe('cancelled'))
  expect((await work(w)).reason).toBe('person_left')
  expect((await run(w)).status).toBe('cancelled')
  expect(h.lines('left.txt')).toBe(0)
}, 150_000)

test('việc nền đang chạy: chat chính vẫn trả lời, sổ trí nhớ và phiên chính không đổi (tiêu chí 5)', async () => {
  h.mock.script({ when: (r) => r.lastUserText.includes('Tiêu đề: chạy lâu'), delayMs: 20_000, reply: { text: 'KQ-LAU' } })
  h.mock.script({ when: (r) => r.lastUserText.includes('CHAT-CHINH'), reply: { text: 'TRA-LOI-CHINH' } })
  const state = async () => ({
    revision: (await h.db.transaction((tx) => readMemory(tx, h.master, { spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1' }))).revision,
    shared: (await h.db.transaction((tx) => readMemory(tx, h.master, { spaceId: 's1', scope: 'shared' }))).revision,
    segment: (await h.db.select({ segment: schema.thread.segment }).from(schema.thread).where(eq(schema.thread.id, 'th1')))[0]!.segment,
  })
  const before = await state()
  const w = await open('chạy lâu')
  await h.send('issue')
  await until(async () => expect((await run(w)).status).toBe('running'))
  await h.send('send', { runId: 'chinh', text: 'CHAT-CHINH' })
  await until(async () => expect((await h.db.select().from(schema.run).where(eq(schema.run.id, 'chinh')))[0]!.status).toBe('completed'))
  expect((await run(w)).status).toBe('running')
  expect(await state()).toEqual(before)
  await until(async () => expect((await work(w)).state).toBe('done'))
  expect(await state()).toEqual(before)
}, 120_000)

test('khởi động lại khi đủ trần đang chạy và một việc chờ chỗ: việc chờ chỉ chạy một lần', async () => {
  h.mock.script({ when: (r) => r.lastUserText.includes('Tiêu đề: chờ chỗ'), reply: { text: 'KQ-CHO-CHO' } })
  await h.kill()
  for (let i = 0; i < 3; i++) {
    const w = await open(`dở ${i}`)
    await h.db.update(schema.issueWork).set({ startedAt: new Date() }).where(eq(schema.issueWork.id, w.id))
    await h.db.update(schema.run).set({ status: 'running', startedAt: new Date() }).where(eq(schema.run.id, w.runId))
  }
  const w = await open('chờ chỗ')
  await h.start()
  await until(async () => expect((await work(w)).state).toBe('done'))
  await new Promise((r) => setTimeout(r, 3_000))
  expect(callsFor('chờ chỗ')).toBe(1)
}, 120_000)
