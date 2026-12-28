import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addBotMessage, appendMessage, botMessageByCall, asksOfRun, byToRun, claimDelivery, chainStopped, countRoundsInChain, countChainRuns, countPairSends, countSelfWakes, createDb, createGroup, handoffCountOfRun, listChain, newWrappedSpaceKey, recordResult, runMigrations, schema, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const u2 = { userId: 'u2', orgId: 'o2' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' }, { id: 's2', orgId: 'o2', name: 'Khác', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o2', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o2', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bé Na' },
  ])
  await sys.insert(schema.thread).values([{ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 't2', orgId: 'o1', spaceId: 's1', botId: 'b2' }])
  await sys.insert(schema.run).values([
    { id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1' },
    { id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 't2', botId: 'b2' },
    { id: 'r3', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('mã hoá khi lưu, đọc lại đúng, cả chuỗi theo thứ tự, RLS chặn space khác', async () => {
  const a = await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'Tóm tắt báo cáo', originUserId: 'u1' }))
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', chainId: a.chainId, hop: 2, kind: 'reply', fromBotId: 'b2', toBotId: 'b1', fromRunId: 'r2', toRunId: 'r3', text: 'Xong' }))
  const [raw] = await sys.select().from(schema.botMessage).where(eq(schema.botMessage.id, a.id))
  expect(raw!.text).not.toContain('Tóm tắt')
  const chain = await withTenant(app, u1, (tx) => listChain(tx, master, a.chainId))
  expect(chain.map((m) => [m.hop, m.kind, m.text])).toEqual([[1, 'ask', 'Tóm tắt báo cáo'], [2, 'reply', 'Xong']])
  // Người đứng sau việc giao đi theo tin; không truyền thì null.
  expect(chain.map((m) => m.originUserId)).toEqual(['u1', null])
  expect(await withTenant(app, u1, (tx) => countChainRuns(tx, a.chainId))).toBe(2)
  expect((await withTenant(app, u1, (tx) => byToRun(tx, master, 'r2')))?.id).toBe(a.id)
  expect(await withTenant(app, u2, (tx) => listChain(tx, master, a.chainId))).toEqual([])
})

test('ghi kết quả chỉ một lần; giành giao chỉ một lần', async () => {
  const a = await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'x' }))
  const rec = (result: string) => withTenant(app, u1, (tx) => recordResult(tx, master, { id: a.id, spaceId: 's1', status: 'completed', result, at: new Date() }))
  expect(await rec('lần đầu')).toBe(true)
  expect(await rec('lần hai')).toBe(false)
  expect((await withTenant(app, u1, (tx) => asksOfRun(tx, master, 'r1'))).find((m) => m.id === a.id)!.result).toBe('lần đầu')
  expect(await withTenant(app, u1, (tx) => claimDelivery(tx, { ids: [a.id], runId: 'r3' }))).toEqual([a.id])
  expect(await withTenant(app, u1, (tx) => claimDelivery(tx, { ids: [a.id], runId: 'r3' }))).toEqual([])
})

test('tin người ở thread nhóm có bot là thành viên đếm lại mốc tự chạy', async () => {
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Nhóm', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  // Mốc ở tương lai để các lượt 'user' dựng sẵn của tệp không chen vào.
  const since = new Date(Date.now() + 86_400_000)
  const at = (min: number) => new Date(since.getTime() + min * 60_000)
  const wake = (min: number) => sys.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', trigger: 'bot_message', createdAt: at(min) })
  await wake(1); await wake(2); await wake(3)
  expect(await sys.transaction((tx) => countSelfWakes(tx, { botId: 'b1', since }))).toBe(3)
  const m = await sys.transaction((tx) => appendMessage(tx, master, { threadId: g.threadId, role: 'user', authorId: 'u1', blocks: [{ type: 'text', text: 'chào' }] }))
  await sys.update(schema.message).set({ createdAt: at(10) }).where(eq(schema.message.id, m.id))
  await wake(11)
  expect(await sys.transaction((tx) => countSelfWakes(tx, { botId: 'b1', since }))).toBe(1)
})

test('I4: lượt do workflow giao (trigger workflow) không tính là bot tự chạy', async () => {
  const since = new Date(Date.now() + 2 * 86_400_000)
  const at = (min: number) => new Date(since.getTime() + min * 60_000)
  const wake = (trigger: string, min: number) => sys.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', trigger: trigger as never, createdAt: at(min) })
  await wake('workflow', 1); await wake('workflow', 2); await wake('bot_message', 3)
  expect(await sys.transaction((tx) => countSelfWakes(tx, { botId: 'b1', since }))).toBe(1)
})

test('GĐ 4: lượt việc nền do người bấm (trigger work) không tính là bot tự chạy', async () => {
  const since = new Date(Date.now() + 3 * 86_400_000)
  const at = (min: number) => new Date(since.getTime() + min * 60_000)
  const wake = (trigger: string, min: number) => sys.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', trigger: trigger as never, createdAt: at(min) })
  await wake('work', 1); await wake('work', 2); await wake('bot_message', 3)
  expect(await sys.transaction((tx) => countSelfWakes(tx, { botId: 'b1', since }))).toBe(1)
})

test('handoffCountOfRun chỉ đếm tin chuyển lượt của lượt đó', async () => {
  const send = (kind: 'handoff' | 'ask') => sys.transaction((tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind, fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r3', toRunId: null, text: 'x' }))
  await send('handoff'); await send('handoff'); await send('ask')
  expect(await sys.transaction((tx) => handoffCountOfRun(tx, 'r3'))).toBe(2)
})

test('chainStopped: chỉ true khi chuỗi có dòng stopped', async () => {
  await sys.delete(schema.botMessage)
  const a = await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'x' }))
  expect(await withTenant(app, u1, (tx) => chainStopped(tx, a.chainId))).toBe(false)
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', chainId: a.chainId, hop: 2, kind: 'stopped', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: null, text: 'y' }))
  expect(await withTenant(app, u1, (tx) => chainStopped(tx, a.chainId))).toBe(true)
})

test('countRoundsInChain: mỗi lượt gửi là một đợt, bỏ lượt đang gửi, không đếm reply', async () => {
  await sys.delete(schema.botMessage)
  const a = await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'x' }))
  // Hai lời giao từ cùng một lượt r1 tới b2: một đợt.
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', chainId: a.chainId, hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r3', text: 'z' }))
  expect(await withTenant(app, u1, (tx) => countRoundsInChain(tx, a.chainId, 'b2', 'rx'))).toBe(1)
  // Lượt r3 giao thêm cho b2: hai đợt.
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', chainId: a.chainId, hop: 2, kind: 'handoff', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r3', toRunId: 'r2', text: 'y' }))
  expect(await withTenant(app, u1, (tx) => countRoundsInChain(tx, a.chainId, 'b2', 'rx'))).toBe(2)
  // Dòng reply tới b2 từ một lượt khác không phải đợt giao việc.
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', chainId: a.chainId, hop: 0, kind: 'reply', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r2', toRunId: 'r2', text: 'kết quả' }))
  expect(await withTenant(app, u1, (tx) => countRoundsInChain(tx, a.chainId, 'b2', 'rx'))).toBe(2)
  // Lượt đang gửi không tính.
  expect(await withTenant(app, u1, (tx) => countRoundsInChain(tx, a.chainId, 'b2', 'r1'))).toBe(1)
  expect(await withTenant(app, u1, (tx) => countRoundsInChain(tx, a.chainId, 'b1', 'rx'))).toBe(0)
})

test('countPairSends: hai chiều, chỉ ask/handoff, chỉ trong cửa sổ', async () => {
  await sys.delete(schema.botMessage)
  const old = new Date(Date.now() - 3_600_000), since = new Date(Date.now() - 600_000)
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'cũ', at: old }))
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'mới 1' }))
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'handoff', fromBotId: 'b2', toBotId: 'b1', fromRunId: 'r2', toRunId: 'r3', text: 'mới 2' }))
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'stopped', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: null, text: 'không tính' }))
  expect(await withTenant(app, u1, (tx) => countPairSends(tx, { a: 'b1', b: 'b2', since }))).toBe(2)
})

test('countPairSends: bỏ qua dòng của chuỗi do người khởi (from_human)', async () => {
  await sys.delete(schema.botMessage)
  const since = new Date(Date.now() - 600_000)
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'tự động' }))
  await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'do người', fromHuman: true }))
  expect(await withTenant(app, u1, (tx) => countPairSends(tx, { a: 'b1', b: 'b2', since }))).toBe(1)
})

test('call_id: cùng (from_run_id, call_id) không thêm được lần hai; botMessageByCall tìm lại', async () => {
  await sys.delete(schema.botMessage)
  const a = await withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r2', text: 'x', callId: 'call-1' }))
  await expect(withTenant(app, u1, (tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r1', toRunId: 'r3', text: 'y', callId: 'call-1' }))).rejects.toThrow()
  expect((await withTenant(app, u1, (tx) => botMessageByCall(tx, master, { fromRunId: 'r1', callId: 'call-1' })))?.id).toBe(a.id)
  expect(await withTenant(app, u1, (tx) => botMessageByCall(tx, master, { fromRunId: 'r1', callId: 'khac' }))).toBeNull()
})
