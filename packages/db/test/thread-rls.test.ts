import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, createWorkThread, ensureBotThread, newWrappedSpaceKey, readMemory, runMigrations, schema, withTenant, writeMemory, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const as = (userId: string) => ({ userId, orgId: 'o1' })
// Drizzle bọc lỗi Postgres trong "Failed query"; thông báo RLS nằm ở cause (như tenant.test.ts).
const rlsError = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const a = createDb(t.ownerUrl), b = createDb(t.appUrl)
  sys = a.db; app = b.db; ends.push(() => a.pool.end(), () => b.pool.end())
  await sys.insert(schema.user).values(['minh', 'lan', 'qt', 'quan'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'qt', orgId: 'o1', role: 'admin' },
    { spaceId: 's1', userId: 'quan', orgId: 'o1', role: 'member' },
  ])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([
    { id: 'kho', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Kho nhập' },
    { id: 'ha', orgId: 'o1', spaceId: 's1', ownerId: 'quan', name: 'Hà' },
  ])
  await sys.insert(schema.thread).values([
    { id: 'th-minh', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh' },
    { id: 'th-nhom', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' },
  ])
  await sys.transaction((tx) => appendMessage(tx, master, { threadId: 'th-minh', role: 'user', blocks: [{ type: 'text', text: 'Minh: tồn kho?' }] }))
  await sys.insert(schema.event).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-minh', seq: 1, type: 'run.started', payload: 'x' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const threadsSeen = (u: string) => withTenant(app, as(u), async (tx) => (await tx.select({ id: schema.thread.id }).from(schema.thread)).map((x) => x.id).sort())
const insertMessage = (u: string, threadId: string, seq: number) => withTenant(app, as(u), (tx) =>
  tx.insert(schema.message).values({ orgId: 'o1', spaceId: 's1', threadId, seq, role: 'user', blocks: 'x' })).then(() => 'ok', rlsError)
const insertEvent = (u: string, threadId: string, seq: number) => withTenant(app, as(u), (tx) =>
  tx.insert(schema.event).values({ orgId: 'o1', spaceId: 's1', threadId, seq, type: 'run.started', payload: 'x' })).then(() => 'ok', rlsError)

test('Lan thấy thread của mình và nhóm, không thấy thread Minh Anh; tin của Minh Anh cũng ẩn', async () => {
  const lan = await withTenant(app, as('lan'), (tx) => ensureBotThread(tx, { botId: 'kho', userId: 'lan' }))
  expect(await threadsSeen('lan')).toEqual([lan.id, 'th-nhom'].sort())
  expect(await withTenant(app, as('lan'), (tx) => tx.select().from(schema.message).where(eq(schema.message.threadId, 'th-minh')))).toEqual([])
  expect(await withTenant(app, as('lan'), (tx) => tx.select().from(schema.event).where(eq(schema.event.threadId, 'th-minh')))).toEqual([])
})

test('Lan không tạo thread hộ người khác, không ghi vào thread Minh Anh', async () => {
  const err = await withTenant(app, as('lan'), (tx) => tx.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh' })).catch((e) => e)
  expect(rlsError(err)).toMatch(/row-level security/)
  await expect(withTenant(app, as('lan'), (tx) => appendMessage(tx, master, { threadId: 'th-minh', role: 'user', blocks: [{ type: 'text', text: 'x' }] }))).rejects.toThrow(/không tìm thấy thread/)
  expect(await insertMessage('lan', 'th-minh', 50)).toMatch(/row-level security/)
  expect(await insertEvent('lan', 'th-minh', 50)).toMatch(/row-level security/)
})

test('quản trị đọc được thread và tin của người khác nhưng không ghi được', async () => {
  expect(await threadsSeen('qt')).toEqual(expect.arrayContaining(['th-minh', 'th-nhom']))
  expect((await withTenant(app, as('qt'), (tx) => tx.select().from(schema.message).where(eq(schema.message.threadId, 'th-minh')))).length).toBe(1)
  expect((await withTenant(app, as('qt'), (tx) => tx.select().from(schema.event).where(eq(schema.event.threadId, 'th-minh')))).length).toBe(1)
  const upd = await withTenant(app, as('qt'), (tx) => tx.update(schema.thread).set({ nextSeq: 99 }).where(eq(schema.thread.id, 'th-minh')).returning({ id: schema.thread.id }))
  expect(upd).toEqual([])
  await expect(withTenant(app, as('qt'), (tx) => appendMessage(tx, master, { threadId: 'th-minh', role: 'user', blocks: [{ type: 'text', text: 'x' }] }))).rejects.toThrow(/không ghi được vào thread/)
  // Chèn thẳng (không qua appendMessage) cũng bị RLS chặn, không chỉ vì không tăng được seq.
  expect(await insertMessage('qt', 'th-minh', 60)).toMatch(/row-level security/)
  expect(await insertEvent('qt', 'th-minh', 60)).toMatch(/row-level security/)
  const changed = await withTenant(app, as('qt'), (tx) => tx.update(schema.message).set({ role: 'system' }).where(eq(schema.message.threadId, 'th-minh')).returning({ id: schema.message.id }))
  expect(changed).toEqual([])
  const gone = await withTenant(app, as('qt'), (tx) => tx.delete(schema.event).where(eq(schema.event.threadId, 'th-minh')).returning({ id: schema.event.id }))
  expect(gone).toEqual([])
  expect(await sys.select().from(schema.message).where(and(eq(schema.message.threadId, 'th-minh'), eq(schema.message.role, 'user')))).toHaveLength(1)
  // Thread nhóm và thread của chính mình thì quản trị vẫn ghi được.
  expect(await insertMessage('qt', 'th-nhom', 1)).toBe('ok')
  const own = await withTenant(app, as('qt'), (tx) => ensureBotThread(tx, { botId: 'kho', userId: 'qt' }))
  expect(await insertMessage('qt', own.id, 1)).toBe('ok')
})

test('ghi chú riêng chỉ người đó đọc; memory chung ai trong space cũng đọc', async () => {
  await sys.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'kho', userId: 'minh', by: 'user:minh', change: () => [{ id: 'aa01', text: 'Riêng Minh' }] }))
  await sys.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'shared', by: 'user:minh', change: () => [{ id: 'cc01', text: 'Chung' }] }))
  expect(await withTenant(app, as('lan'), (tx) => tx.select({ id: schema.memoryDocument.id }).from(schema.memoryDocument).where(eq(schema.memoryDocument.scope, 'bot')))).toEqual([])
  expect((await withTenant(app, as('lan'), (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'shared' }))).items.map((i) => i.text)).toEqual(['Chung'])
  expect((await withTenant(app, as('qt'), (tx) => tx.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.userId, 'minh'))))).toEqual([])
  expect((await withTenant(app, as('minh'), (tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'kho', userId: 'minh' }))).items.map((i) => i.text)).toEqual(['Riêng Minh'])
  // Bản cũ của ghi chú riêng cũng theo tài liệu.
  expect(await withTenant(app, as('lan'), (tx) => tx.select().from(schema.memoryRevision))).toHaveLength(1)
  expect(await withTenant(app, as('minh'), (tx) => tx.select().from(schema.memoryRevision))).toHaveLength(2)
  const err = await withTenant(app, as('lan'), (tx) => tx.insert(schema.memoryDocument).values({ orgId: 'o1', spaceId: 's1', scope: 'bot', botId: 'kho', userId: 'minh', body: 'x', updatedBy: 'user:lan' })).catch((e) => e)
  expect(rlsError(err)).toMatch(/row-level security/)
})

test('chủ bot (không phải quản trị) đọc thread người khác với bot của mình, không đọc bot người khác, không ghi', async () => {
  const lanHa = await withTenant(app, as('lan'), (tx) => ensureBotThread(tx, { botId: 'ha', userId: 'lan' }))
  const lanKho = await withTenant(app, as('lan'), (tx) => ensureBotThread(tx, { botId: 'kho', userId: 'lan' }))
  const quanHa = await withTenant(app, as('quan'), (tx) => ensureBotThread(tx, { botId: 'ha', userId: 'quan' }))
  await sys.transaction((tx) => appendMessage(tx, master, { threadId: lanHa.id, role: 'user', blocks: [{ type: 'text', text: 'Lan: hỏi Hà' }] }))
  await sys.insert(schema.event).values({ orgId: 'o1', spaceId: 's1', threadId: lanHa.id, seq: 1, type: 'run.started', payload: 'x' })
  // Quân là thành viên thường, chủ bot Hà: thấy thread của Lan với Hà, không thấy thread của Lan với Kho nhập hay của Minh Anh.
  const seen = await threadsSeen('quan')
  expect(seen).toEqual(expect.arrayContaining([lanHa.id, quanHa.id, 'th-nhom']))
  expect(seen).not.toContain(lanKho.id)
  expect(seen).not.toContain('th-minh')
  expect((await withTenant(app, as('quan'), (tx) => tx.select().from(schema.message).where(eq(schema.message.threadId, lanHa.id)))).length).toBe(1)
  expect((await withTenant(app, as('quan'), (tx) => tx.select().from(schema.event).where(eq(schema.event.threadId, lanHa.id)))).length).toBe(1)
  expect(await withTenant(app, as('quan'), (tx) => tx.select().from(schema.message).where(eq(schema.message.threadId, 'th-minh')))).toEqual([])
  // Chỉ đọc: không ghi tin, sự kiện, không sửa thread của Lan.
  await expect(withTenant(app, as('quan'), (tx) => appendMessage(tx, master, { threadId: lanHa.id, role: 'user', blocks: [{ type: 'text', text: 'x' }] }))).rejects.toThrow(/không ghi được vào thread/)
  expect(await insertMessage('quan', lanHa.id, 70)).toMatch(/row-level security/)
  expect(await insertEvent('quan', lanHa.id, 70)).toMatch(/row-level security/)
  expect(await withTenant(app, as('quan'), (tx) => tx.update(schema.thread).set({ nextSeq: 99 }).where(eq(schema.thread.id, lanHa.id)).returning({ id: schema.thread.id }))).toEqual([])
  expect(await withTenant(app, as('quan'), (tx) => tx.update(schema.message).set({ role: 'system' }).where(eq(schema.message.threadId, lanHa.id)).returning({ id: schema.message.id }))).toEqual([])
  // Thành viên thường vẫn không đọc thread người khác; chủ bot Kho nhập không đọc thread với Hà.
  expect(await threadsSeen('lan')).not.toContain(quanHa.id)
  expect(await threadsSeen('minh')).not.toContain(lanHa.id)
  expect(await threadsSeen('minh')).toContain(lanKho.id)
})

test('thread work: chỉ người của thread đọc được thread, tin, sự kiện và lượt; chủ bot, quản trị, người khác không', async () => {
  // Quân giao việc cho bot `kho` của Minh Anh: thread thuộc Quân.
  const w = await sys.transaction((tx) => createWorkThread(tx, { botId: 'kho', userId: 'quan' }))
  expect(w).toMatchObject({ kind: 'work', botId: 'kho', userId: 'quan', spaceId: 's1', orgId: 'o1' })
  await sys.transaction((tx) => appendMessage(tx, master, { threadId: w.id, role: 'user', blocks: [{ type: 'text', text: 'việc nền' }] }))
  await sys.insert(schema.event).values({ orgId: 'o1', spaceId: 's1', threadId: w.id, seq: 1, type: 'run.started', payload: 'x' })
  await sys.insert(schema.run).values({ id: 'r-work', orgId: 'o1', spaceId: 's1', threadId: w.id, botId: 'kho' })
  expect((await sys.select({ p: schema.run.privateTo }).from(schema.run).where(eq(schema.run.id, 'r-work')))[0]!.p).toBe('quan')
  const see = (u: string) => withTenant(app, as(u), async (tx) => ({
    thread: (await tx.select().from(schema.thread).where(eq(schema.thread.id, w.id))).length,
    message: (await tx.select().from(schema.message).where(eq(schema.message.threadId, w.id))).length,
    event: (await tx.select().from(schema.event).where(eq(schema.event.threadId, w.id))).length,
    run: (await tx.select().from(schema.run).where(eq(schema.run.id, 'r-work'))).length,
  }))
  for (const u of ['minh', 'qt', 'lan']) expect({ u, ...(await see(u)) }).toEqual({ u, thread: 0, message: 0, event: 0, run: 0 })
  expect(await see('quan')).toEqual({ thread: 1, message: 1, event: 1, run: 1 })
  for (const u of ['minh', 'qt']) expect(await insertMessage(u, w.id, 90)).toMatch(/row-level security/)
})

test('thread work của chủ bot: quản trị space cũng không đọc được', async () => {
  const w = await sys.transaction((tx) => createWorkThread(tx, { botId: 'kho', userId: 'minh' }))
  expect(await threadsSeen('qt')).not.toContain(w.id)
  expect(await threadsSeen('minh')).toContain(w.id)
})

test('aris_app không tạo, không chuyển loại, không đổi chủ thread work', async () => {
  const made = await withTenant(app, as('lan'), (tx) => tx.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'lan', kind: 'work' })).catch((e) => e)
  expect(rlsError(made)).toMatch(/row-level security|permission denied/)
  const w = await sys.transaction((tx) => createWorkThread(tx, { botId: 'kho', userId: 'lan' }))
  for (const set of [{ kind: 'bot' }, { userId: 'qt' }, { botId: 'ha' }]) {
    const err = await withTenant(app, as('lan'), (tx) => tx.update(schema.thread).set(set).where(eq(schema.thread.id, w.id))).catch((e) => e)
    expect(rlsError(err)).toMatch(/permission denied|row-level security/)
  }
  await expect(sys.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', kind: 'work', userId: 'lan' })).rejects.toThrow()
})

test('người bị gỡ khỏi space không còn đọc thread cũ của mình', async () => {
  const lan = await withTenant(app, as('lan'), (tx) => ensureBotThread(tx, { botId: 'kho', userId: 'lan' }))
  expect(await insertMessage('lan', lan.id, 1)).toBe('ok')
  await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'lan')))
  expect(await threadsSeen('lan')).toEqual([])
  expect(await withTenant(app, as('lan'), (tx) => tx.select().from(schema.message).where(eq(schema.message.threadId, lan.id)))).toEqual([])
  expect(await insertMessage('lan', lan.id, 2)).toMatch(/row-level security/)
})
