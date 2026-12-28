// GĐ 3 đợt 4: thread 'sealed' (trò chuyện mật) chỉ người của thread đọc được; cờ message.sealed do trigger đặt.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, runMigrations, saveRunPrompt, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const as = (userId: string) => ({ userId, orgId: 'o1' })
const rlsError = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)
const blocks = (text: string) => [{ type: 'text' as const, text }]

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const a = createDb(t.ownerUrl), b = createDb(t.appUrl)
  sys = a.db; app = b.db; ends.push(() => a.pool.end(), () => b.pool.end())
  await sys.insert(schema.user).values(['chu', 'qt', 'binh', 'x'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'chu' })
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'chu', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'qt', orgId: 'o1', role: 'admin' },
    { spaceId: 's1', userId: 'binh', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'x', orgId: 'o1', role: 'member' },
  ])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([
    { id: 'kho', orgId: 'o1', spaceId: 's1', ownerId: 'binh', name: 'Kho nhập' },
    { id: 'ha', orgId: 'o1', spaceId: 's1', ownerId: 'binh', name: 'Hà' },
  ])
  await sys.insert(schema.thread).values([
    { id: 'mat', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x', kind: 'sealed' },
    { id: 'th-x', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x' },
    { id: 'th-test', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x', kind: 'test' },
    { id: 'th-api', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x', kind: 'api' },
    { id: 'th-work', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x', kind: 'work' },
    { id: 'th-room', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x', kind: 'room' },
  ])
  await sys.insert(schema.run).values({ id: 'r-mat', orgId: 'o1', spaceId: 's1', threadId: 'mat', botId: 'kho', userId: 'x' })
  // Lời nhắn chờ chỉ ghi được cho lượt chưa bắt đầu, của chính người gọi.
  await withTenant(app, as('x'), (tx) => saveRunPrompt(tx, master, { runId: 'r-mat', spaceId: 's1', prompt: { text: 'mật' } }))
  const m = await withTenant(app, as('x'), (tx) => appendMessage(tx, master, { threadId: 'mat', role: 'user', runId: 'r-mat', blocks: blocks('chuyện mật'), id: 'm-mat' }))
  await sys.insert(schema.event).values({ orgId: 'o1', spaceId: 's1', threadId: 'mat', seq: 1, type: 'run.started', payload: 'x' })
  await sys.insert(schema.approvalDecision).values({ orgId: 'o1', spaceId: 's1', botId: 'kho', runId: 'r-mat', toolCallId: 'c1', tool: 'ask_user', summary: 'mật', verdict: 'ask', source: 'mode' })
  await sys.insert(schema.waitingCard).values({ messageId: m.id, orgId: 'o1', spaceId: 's1', threadId: 'mat', botId: 'kho', runId: 'r-mat', kind: 'ask', assigneeUserId: 'x', expiresAt: new Date(Date.now() + 3_600_000) })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const seen = (u: string) => withTenant(app, as(u), async (tx) => ({
  thread: (await tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, 'mat'))).length,
  message: (await tx.select().from(schema.message).where(eq(schema.message.threadId, 'mat'))).length,
  event: (await tx.select().from(schema.event).where(eq(schema.event.threadId, 'mat'))).length,
  run: (await tx.select().from(schema.run).where(eq(schema.run.id, 'r-mat'))).length,
  decision: (await tx.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, 'r-mat'))).length,
  card: (await tx.select().from(schema.waitingCard).where(eq(schema.waitingCard.threadId, 'mat'))).length,
}))

test('chủ space, quản trị, chủ bot đọc 0 dòng ở mọi bảng; người của thread đọc được', async () => {
  for (const u of ['chu', 'qt', 'binh']) {
    expect({ u, ...(await seen(u)) }).toEqual({ u, thread: 0, message: 0, event: 0, run: 0, decision: 0, card: 0 })
    // Bảng lời nhắn chờ: aris_app không có quyền đọc.
    await expect(withTenant(app, as(u), (tx) => tx.select().from(schema.runPrompt))).rejects.toThrow()
  }
  expect(await seen('x')).toMatchObject({ thread: 1, message: 1, run: 1 })
})

test('chủ bot, quản trị không ghi được vào thread mật', async () => {
  for (const u of ['chu', 'qt', 'binh']) {
    const err = await withTenant(app, as(u), (tx) => tx.insert(schema.message).values({ orgId: 'o1', spaceId: 's1', threadId: 'mat', seq: 90, role: 'user', blocks: 'x' })).catch((e) => e)
    expect(rlsError(err)).toMatch(/row-level security/)
    const run = await withTenant(app, as(u), (tx) => tx.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 'mat', botId: 'kho' })).catch((e) => e)
    expect(rlsError(run)).toMatch(/row-level security/)
  }
})

test('aris_app không tạo, không chuyển loại, không đổi định danh, không xoá thread mật', async () => {
  const made = await withTenant(app, as('x'), (tx) => tx.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'ha', userId: 'x', kind: 'sealed' })).catch((e) => e)
  expect(rlsError(made)).toMatch(/row-level security|permission denied/)
  const changes = [['th-x', { kind: 'sealed' }], ['mat', { kind: 'bot' }], ['mat', { userId: 'binh' }], ['mat', { botId: 'ha' }]] as const
  for (const [id, set] of changes) {
    const err = await withTenant(app, as('x'), (tx) => tx.update(schema.thread).set(set).where(eq(schema.thread.id, id))).catch((e) => e)
    expect(rlsError(err)).toMatch(/permission denied|row-level security/)
  }
  expect(await withTenant(app, as('x'), (tx) => tx.delete(schema.thread).where(eq(schema.thread.id, 'mat')).returning({ id: schema.thread.id }))).toEqual([])
  expect(await sys.select({ k: schema.thread.kind }).from(schema.thread).where(eq(schema.thread.id, 'mat'))).toEqual([{ k: 'sealed' }])
})

test('message.sealed theo loại thread, không theo nơi chèn', async () => {
  const flag = async (id: string) => (await sys.select({ s: schema.message.sealed }).from(schema.message).where(eq(schema.message.id, id)))[0]!.s
  await withTenant(app, as('x'), (tx) => tx.insert(schema.message).values({ id: 'm-f', orgId: 'o1', spaceId: 's1', threadId: 'mat', seq: 50, role: 'user', blocks: 'x', sealed: false }))
  expect(await flag('m-f')).toBe(true)
  await sys.insert(schema.message).values({ id: 'm-t', orgId: 'o1', spaceId: 's1', threadId: 'th-x', seq: 50, role: 'user', blocks: 'x', sealed: true })
  expect(await flag('m-t')).toBe(false)
  await withTenant(app, as('x'), (tx) => tx.update(schema.message).set({ sealed: false }).where(eq(schema.message.id, 'm-f')))
  await sys.update(schema.message).set({ sealed: false }).where(eq(schema.message.id, 'm-f'))
  expect(await flag('m-f')).toBe(true)
  // Chuyển tin sang thread khác thì cờ tính lại.
  await sys.update(schema.message).set({ threadId: 'mat', seq: 51 }).where(eq(schema.message.id, 'm-t'))
  expect(await flag('m-t')).toBe(true)
})

test('mỗi (bot, người) một thread mật; thread mật phải có bot và người', async () => {
  const dup = await sys.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x', kind: 'sealed' }).catch((e) => e)
  expect(rlsError(dup)).toMatch(/thread_sealed_uq/)
  const noUser = await sys.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'ha', kind: 'sealed' }).catch((e) => e)
  expect(rlsError(noUser)).toMatch(/thread_sealed_chk/)
  const noBot = await sys.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', userId: 'x', kind: 'sealed' }).catch((e) => e)
  expect(rlsError(noBot)).toMatch(/thread_sealed_chk/)
})

test('hồi quy: chủ bot đọc được thread bot và test, không đọc room, api, work', async () => {
  const ids = await withTenant(app, as('binh'), async (tx) => (await tx.select({ id: schema.thread.id }).from(schema.thread)).map((r) => r.id).sort())
  expect(ids).toEqual(['th-test', 'th-x'])
})

test('loại thread lạ thêm sau này tự là riêng tư', async () => {
  await sys.insert(schema.thread).values({ id: 'th-la', orgId: 'o1', spaceId: 's1', botId: 'ha', userId: 'x', kind: 'later-kind' })
  await sys.insert(schema.run).values({ id: 'r-la', orgId: 'o1', spaceId: 's1', threadId: 'th-la', botId: 'ha' })
  for (const u of ['chu', 'qt', 'binh']) {
    expect(await withTenant(app, as(u), (tx) => tx.select().from(schema.thread).where(eq(schema.thread.id, 'th-la')))).toEqual([])
    expect(await withTenant(app, as(u), (tx) => tx.select().from(schema.run).where(eq(schema.run.id, 'r-la')))).toEqual([])
  }
  const made = await withTenant(app, as('x'), (tx) => tx.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'x', kind: 'later-kind' })).catch((e) => e)
  expect(rlsError(made)).toMatch(/row-level security/)
})
