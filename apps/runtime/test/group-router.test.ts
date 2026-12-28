import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, createGroup, listEvents, listMessages, newWrappedSpaceKey, runMigrations, schema, seal, type Db, type GroupWake } from '@aris/db'
import type { RouteAnswer, RouteAsk } from '../src/bots/group-route-model.ts'
import { GroupRouter } from '../src/bots/group-router.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, threadId: string

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values(['u1', 'u2'].map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: 'member' })))
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k-ds', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values([['b1', 'Lan'], ['b2', 'Minh']].map(([id, name]) => ({ id: id!, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: name!, modelProvider: 'cr1', modelId: 'ds-chat' })))
  threadId = (await db.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Đội', createdBy: 'u1', botIds: ['b1', 'b2'] }))).threadId
})
afterAll(async () => { await end?.(); await t?.drop() })

let answer: RouteAnswer | (() => Promise<RouteAnswer>), woken: Array<{ threadId: string; seq: number; wakes: GroupWake[] }>, asked: RouteAsk[], judged: RouteAsk[]
const meta = { model: 'cr1/ds-chat', latencyMs: 12 }
const make = (o: { redact?: (t: string) => string; signal?: AbortSignal; wake?: () => Promise<void> } = {}) => new GroupRouter({
  db, master, signal: o.signal ?? new AbortController().signal, groups: { wake: async (p) => { woken.push(p); await o.wake?.() } }, redact: async () => o.redact ?? ((x) => x),
  ask: async (p) => { asked.push(p); return typeof answer === 'function' ? answer() : answer },
  judge: async (p) => { judged.push(p); return typeof answer === 'function' ? answer() : answer },
})
async function pending(text = 'tháng này thu bao nhiêu?', o: Partial<typeof schema.groupRoute.$inferInsert> = {}) {
  const m = await appendMessage(db as never, master, { threadId, role: 'user', authorId: 'u2', blocks: [{ type: 'text', text }] })
  await db.insert(schema.groupRoute).values({ messageId: m.id, orgId: 'o1', spaceId: 's1', threadId, status: 'pending', reason: 'needs_model', candidateBotIds: ['b1', 'b2'], ...o })
  return m
}
const rowOf = async (id: string) => (await db.select().from(schema.groupRoute).where(eq(schema.groupRoute.messageId, id)))[0]!
const routedOf = async (id: string) => (await listEvents(db as never, master, { threadId, afterSeq: 0, limit: 1000 })).flatMap((e) => (e.event.type === 'group.routed' && e.event.route.messageId === id ? [e.event.route] : []))
beforeEach(async () => { woken = []; asked = []; judged = []; await db.delete(schema.run); await db.delete(schema.groupRoute) })

test('chọn một bot: lượt của người gửi, được pass, một dòng decided, gắn tin vào lượt', async () => {
  answer = { ok: true, botIds: ['b2'], reason: 'fits_role', ...meta }
  const m = await pending(); await make().route(m.id)
  const row = await rowOf(m.id)
  expect(row).toMatchObject({ status: 'decided', stage: 'model', reason: 'fits_role', selectedBotIds: ['b2'], latencyMs: 12, model: 'cr1/ds-chat' })
  expect(await db.select().from(schema.run)).toMatchObject([{ id: row.runIds[0], botId: 'b2', startedBy: 'u2', mayPass: true, status: 'waiting' }])
  expect(woken).toEqual([{ threadId, seq: m.seq, wakes: [{ botId: 'b2', runId: row.runIds[0], mode: 'new' }] }])
  expect((await db.select().from(schema.message).where(eq(schema.message.id, m.id)))[0]!.runId).toBe(row.runIds[0])
  expect(await routedOf(m.id)).toEqual([{ messageId: m.id, status: 'decided', reason: 'fits_role', botIds: ['b2'], runIds: row.runIds }])
})
test('không chọn ai: không có lượt', async () => {
  answer = { ok: true, botIds: [], reason: 'people_talking', ...meta }
  const m = await pending(); await make().route(m.id)
  expect(await rowOf(m.id)).toMatchObject({ status: 'decided', stage: 'model', reason: 'people_talking', selectedBotIds: [] })
  expect(woken).toEqual([])
})
test('model lỗi: bot chính trả lời, ghi error_code', async () => {
  answer = { ok: false, error: 'timeout', ...meta }
  const m = await pending(); await make().route(m.id)
  expect(await rowOf(m.id)).toMatchObject({ status: 'decided', stage: 'fallback', errorCode: 'timeout', selectedBotIds: ['b1'] })
  expect(await db.select().from(schema.run)).toMatchObject([{ botId: 'b1', mayPass: true }])
})
test('judge chọn bot được nhờ: không được pass, bot tắt tự trả lời vẫn chạy', async () => {
  await db.update(schema.groupMember).set({ autoReply: false })
  answer = { ok: true, botIds: ['b1'], reason: 'multi_direct', ...meta }
  const m = await pending('@Lan gửi số cho @Minh', { reason: 'multi_direct' }); await make().route(m.id)
  expect(await db.select().from(schema.run)).toMatchObject([{ botId: 'b1', mayPass: false }])
  expect(await rowOf(m.id)).toMatchObject({ stage: 'model', reason: 'multi_direct', selectedBotIds: ['b1'] })
  expect([judged.length, asked.length]).toEqual([1, 0])
  await db.update(schema.groupMember).set({ autoReply: true })
})
test('judge chọn bot đang chạy lượt của người khác: gọi đích danh nên lái vào lượt đó', async () => {
  const [live] = await db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', startedBy: 'u1', status: 'running' }).returning()
  answer = { ok: true, botIds: ['b1'], reason: 'multi_direct', ...meta }
  const m = await pending('@Lan gửi số cho @Minh', { reason: 'multi_direct' }); await make().route(m.id)
  expect(woken[0]!.wakes).toEqual([{ botId: 'b1', runId: live!.id, mode: 'steer' }])
})
test('judge chọn bot đang chờ thẻ của người khác: xếp lượt mới, nhóm thấy một câu báo phải chờ', async () => {
  for (const botId of ['b1', 'b2']) {
    const [live] = await db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId, botId, startedBy: 'u1', status: 'running' }).returning()
    await appendMessage(db as never, master, { threadId, role: 'bot', runId: live!.id, blocks: [{ type: 'card', card: { kind: 'tool-approval', id: botId, state: 'waiting' } }] })
  }
  answer = { ok: true, botIds: ['b1', 'b2'], reason: 'multi_direct', ...meta }
  const m = await pending('@Lan @Minh xem giúp', { reason: 'multi_direct' }); await make().route(m.id)
  expect(woken[0]!.wakes).toEqual(['b1', 'b2'].map((botId) => ({ botId, runId: expect.any(String), mode: 'new' })))
  const after = (await listMessages(db as never, master, { threadId, limit: 10 })).filter((x) => x.seq > m.seq)
  expect(after.map((x) => [x.role, x.blocks])).toEqual([['system', [{ type: 'text', text: 'Lan, Minh đang chờ duyệt hoặc trả lời một việc khác, xong sẽ trả lời bạn.' }]]])
})
test('judge trả ngược thứ tự: giữ thứ tự thành viên như groups.send', async () => {
  answer = { ok: true, botIds: ['b2', 'b1'], reason: 'multi_direct', ...meta }
  const m = await pending('@Minh @Lan cùng làm', { reason: 'multi_direct' }); await make().route(m.id)
  expect(woken[0]!.wakes.map((w) => w.botId)).toEqual(['b1', 'b2'])
})
test('judge hỏng: mọi bot được gọi đều chạy và được pass', async () => {
  answer = { ok: false, error: 'timeout', ...meta }
  const m = await pending('@Lan @Minh', { reason: 'multi_direct' }); await make().route(m.id)
  expect((await db.select().from(schema.run)).map((r) => [r.botId, r.mayPass]).sort()).toEqual([['b1', true], ['b2', true]])
  expect(await rowOf(m.id)).toMatchObject({ stage: 'fallback', reason: 'multi_direct', errorCode: 'timeout' })
})
test('gọi hai lần, hay hai router cùng lúc: đúng một lượt', async () => {
  answer = { ok: true, botIds: ['b1'], reason: 'fits_role', ...meta }
  const m = await pending(); const r = make()
  await Promise.all([r.route(m.id), r.route(m.id), make().route(m.id)])
  expect(await db.select().from(schema.run)).toHaveLength(1)
  expect(woken).toHaveLength(1)
})
test('tin trước còn chờ (lời gọi của nó bị mất) thì được xử lý trước, theo thứ tự tin', async () => {
  answer = { ok: true, botIds: [], reason: 'no_fit', ...meta }
  await pending('tin một'); const two = await pending('tin hai')
  await make().route(two.id)
  expect(asked.map((x) => x.text)).toEqual(['tin một', 'tin hai'])
})
test('đánh thức bot chưa xong (runner đang khởi động) không giữ tin sau', async () => {
  answer = { ok: true, botIds: ['b1'], reason: 'fits_role', ...meta }
  const one = await pending('tin một'), two = await pending('tin hai')
  void make({ wake: () => new Promise(() => {}) }).route(one.id)
  await vi.waitFor(async () => expect((await rowOf(two.id)).status).toBe('decided'), { timeout: 3_000 })
  expect((await rowOf(one.id)).status).toBe('decided')
})
test('một tin lỗi không giữ tin sau, và còn pending để vòng quét thử lại', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  let n = 0
  answer = async () => { if (++n === 1) throw new Error('hỏng'); return { ok: true, botIds: ['b1'], reason: 'fits_role', ...meta } }
  const one = await pending('tin một'), two = await pending('tin hai')
  await make().route(two.id)
  expect(await rowOf(one.id)).toMatchObject({ status: 'pending', runIds: [] })
  expect(await rowOf(two.id)).toMatchObject({ status: 'decided', selectedBotIds: ['b1'] })
  expect(log).toHaveBeenCalledWith('[nhóm] chọn bot:', 'hỏng')
  log.mockRestore()
})
test('Dừng nhóm trong lúc chờ model: không mở lượt', async () => {
  const m = await pending()
  answer = async () => { await db.update(schema.groupRoute).set({ status: 'cancelled' }); return { ok: true, botIds: ['b1'], reason: 'fits_role', ...meta } }
  await make().route(m.id)
  expect(await db.select().from(schema.run)).toEqual([])
  expect((await rowOf(m.id)).status).toBe('cancelled')
})
test('bot vừa tắt tự trả lời, người gửi vừa rời space, hay nhóm vừa lưu trữ: stale', async () => {
  answer = { ok: true, botIds: ['b2'], reason: 'fits_role', ...meta }
  await db.update(schema.groupMember).set({ autoReply: false }).where(eq(schema.groupMember.botId, 'b2'))
  const m = await pending(); await make().route(m.id)
  expect(await rowOf(m.id)).toMatchObject({ status: 'decided', reason: 'stale', selectedBotIds: [] })
  await db.update(schema.groupMember).set({ autoReply: true })
  await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
  const m2 = await pending(); await make().route(m2.id)
  expect(await rowOf(m2.id)).toMatchObject({ reason: 'stale' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  await db.update(schema.botGroup).set({ archivedAt: new Date() })
  const m3 = await pending(); await make().route(m3.id)
  expect(await rowOf(m3.id)).toMatchObject({ reason: 'stale' })
  await db.update(schema.botGroup).set({ archivedAt: null })
  expect(await db.select().from(schema.run)).toEqual([])
})
test('sweep sau restart: dòng mới được xử lý đúng một lần, dòng quá 2 phút thì expired', async () => {
  answer = { ok: true, botIds: ['b1'], reason: 'fits_role', ...meta }
  const fresh = await pending(), old = await pending('cũ', { createdAt: new Date(Date.now() - 121_000) })
  await make().sweep()
  expect(await rowOf(fresh.id)).toMatchObject({ status: 'decided', selectedBotIds: ['b1'] })
  expect(await rowOf(old.id)).toMatchObject({ status: 'expired', stage: 'fallback', reason: 'expired' })
  expect(await routedOf(old.id)).toMatchObject([{ status: 'expired', reason: 'expired' }])
  expect(await db.select().from(schema.run)).toHaveLength(1)
})
test('runtime tắt trong lúc chờ model: không chốt dự phòng, dòng chờ lần khởi động sau', async () => {
  const closing = new AbortController()
  answer = async () => { closing.abort(); return { ok: false, error: 'timeout', ...meta } }
  const m = await pending(); await make({ signal: closing.signal }).route(m.id)
  expect(await rowOf(m.id)).toMatchObject({ status: 'pending', runIds: [] })
  expect(await db.select().from(schema.run)).toEqual([])
  answer = { ok: true, botIds: ['b1'], reason: 'fits_role', ...meta }
  await make().sweep()
  expect(await rowOf(m.id)).toMatchObject({ status: 'decided', stage: 'model', selectedBotIds: ['b1'] })
})
test('che bí mật trước khi cắt tin: bí mật vắt qua mốc 500 ký tự không lọt', async () => {
  answer = { ok: true, botIds: [], reason: 'no_fit', ...meta }
  const secret = 'BIMAT-0123456789'
  await appendMessage(db as never, master, { threadId, role: 'user', authorId: 'u1', blocks: [{ type: 'text', text: `${'x'.repeat(490)}${secret}` }] })
  const m = await pending(`mã là ${secret}`)
  await make({ redact: (x) => x.replaceAll(secret, '•••') }).route(m.id)
  expect(asked[0]!.text).toBe('mã là •••')
  expect(asked[0]!.lines.at(-1)!.text).toBe(`${'x'.repeat(490)}•••`)
  expect(JSON.stringify(asked[0])).not.toContain('BIMAT')
})
