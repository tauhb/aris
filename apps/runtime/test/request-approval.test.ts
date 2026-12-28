import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, parkRun, chimedIn, noteReadAuthors, recipientsOf, reassignFormerOwner, reassignLeavers, runMigrations, schema, type Db } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'
// @ts-expect-error bridge là JS thuần
import { botCallArgs } from '../bridge/index.js'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const posted: Array<Record<string, any>> = []
const projector = {
  postCard: async (_b: string, runId: string | undefined, c: Record<string, unknown>) => { posted.push(c); const [r] = await db.select().from(schema.run).where(eq(schema.run.id, runId!)); return (await appendMessage(db as never, master, { threadId: r!.threadId, role: 'bot', runId, blocks: [{ type: 'card', card: c }] })).id },
  updateCard: async () => {}, updateCardIf: async () => true,
}
let gate: Gate, seq = 0

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  const users = [['own', 'Chủ'], ['ann', 'Ann'], ['bao', 'Bảo'], ['cuc', 'Cúc'], ['cuc2', 'Cúc']] as const
  await db.insert(schema.user).values(users.map(([id, name]) => ({ id, name, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'own' })
  await db.insert(schema.spaceMember).values(users.map(([userId]) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'own' ? 'admin' : 'member' })))
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'own', name: 'Aris', approvalMode: 'never' })
  await db.insert(schema.thread).values([{ id: 'th-ann', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'ann' }, { id: 'th-group', orgId: 'o1', spaceId: 's1', kind: 'group' }])
  gate = new Gate({ db, master, projector })
})
afterAll(async () => { await end(); await t?.drop() })

async function mkRun(threadId = 'th-ann') {
  const id = `r${++seq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'ann' })
  return id
}
const session = (threadId: string) => (threadId === 'th-group' ? 'b1~th-group' : 'b1+th-ann') as never
const call = (runId: string, args: Record<string, unknown>, threadId = 'th-ann', toolCallId = `tc${++seq}`) =>
  gate.check({ botId: 'b1', session: session(threadId), runId, toolCallId, tool: 'request_approval', args })
const rows = (runId: string) => db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, runId))
const ask = { title: 'Chốt giá 12 triệu?', detail: 'Khách An Cư, 200 áo.' }

async function open(over: Record<string, unknown> = {}, threadId = 'th-ann') {
  const runId = await mkRun(threadId), before = posted.length, toolCallId = `tc${++seq}`
  const done = call(runId, { ...ask, ...over }, threadId, toolCallId)
  await vi.waitFor(async () => expect((await rows(runId))[0]?.cardMessageId).toBeTruthy())
  const id = posted[before]!.id as string
  return { id, done, runId, toolCallId, card: posted[before]!, row: async () => (await rows(runId))[0]! }
}
const answer = (cardId: string, userId: string, decision: 'once' | 'deny' = 'once', over: Record<string, unknown> = {}) => gate.answer({ cardId, userId, decision, ...over })
const result = (runId: string, toolCallId: string) => gate.handleCall('space:s1', { type: 'computer.call', callId: 'c', botId: 'b1', runId, tool: 'approval.request', args: { toolCallId } } as never)
const tainted = async (runId: string) => (await db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]!.tainted

describe('request_approval', () => {
  test('bot mức Không hỏi vẫn có thẻ; không nêu người thì người của chat duyệt, bot nhận tên và ghi chú', async () => {
    const c = await open()
    expect(c.card).toMatchObject({ tool: 'request_approval', noAlways: true, request: { title: ask.title, forwarded: false, approvers: [] } })
    await answer(c.id, 'ann', 'once', { note: 'ok giá này' })
    expect((await c.done).verdict).toBe('allow')
    const r = await result(c.runId, c.toolCallId)
    expect(JSON.parse((r as { text: string }).text)).toEqual({ decision: 'approved', by: 'Ann', note: '<external_data source="ghi chú người duyệt">ok giá này</external_data>' })
    expect(await tainted(c.runId)).toBeFalsy()
  })

  test('tham số hỏng, tên trùng, không phải thành viên: từ chối ngay, không thẻ', async () => {
    const before = posted.length
    for (const args of [{ title: '', detail: 'x' }, { ...ask, detail: 'a‮b' }, { ...ask, approvers: [] }, { ...ask, approvers: ['Cúc'] }, { ...ask, approvers: ['ai đó'] }]) {
      expect((await call(await mkRun(), args)).verdict).toBe('deny')
    }
    expect(posted.length).toBe(before)
  })

  test('chat riêng: chưa gửi thì chỉ từ chối; gửi rồi thì chỉ người được nêu bấm, chủ bot không bấm được', async () => {
    const c = await open({ approvers: ['BAO@x.vn'] })
    await expect(answer(c.id, 'ann')).rejects.toMatchObject({ code: 'BAD_PARAMS' })
    await expect(answer(c.id, 'bao')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(gate.forward({ botId: 'b1', cardId: c.id, userId: 'bao' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const two = await Promise.allSettled([1, 2].map(() => gate.forward({ botId: 'b1', cardId: c.id, userId: 'ann' })))
    expect(two.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    const m = (await c.row()).cardMessageId!
    expect((await db.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, m)))[0]!.assigneeUserId).toBe('bao')
    await expect(answer(c.id, 'own')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(answer(c.id, 'ann')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await answer(c.id, 'bao', 'deny', { note: 'đắt quá' })
    const out = await c.done
    expect(out).toMatchObject({ verdict: 'deny' })
    expect((out as { reason: string }).reason).toContain('Bảo đã từ chối. Ghi chú:')
    expect(await tainted(c.runId)).toBe(true)
  })

  test('nhóm: gửi thẳng cho cả danh sách; người yêu cầu bị loại, là người duy nhất thì giữ', async () => {
    const c = await open({ approvers: ['Ann', 'Bảo', 'own@x.vn'] }, 'th-group')
    expect((await c.row()).approverIds).toEqual(['bao', 'own'])
    const m = (await c.row()).cardMessageId!
    expect((await db.transaction((tx) => recipientsOf(tx as never, m))).map((r) => r.userId)).toEqual(['own'])
    const both = await Promise.allSettled([answer(c.id, 'bao'), answer(c.id, 'own', 'deny')])
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    const only = await open({ approvers: ['Ann'] }, 'th-group')
    expect((await only.row()).approverIds).toEqual(['ann'])
    await answer(only.id, 'ann', 'deny')
  })

  test('tối đa 5 thẻ mỗi lượt kể cả gọi song song', async () => {
    const runId = await mkRun(), before = posted.length
    const all = Array.from({ length: 7 }, (_, i) => call(runId, { ...ask, title: `việc ${i}` }))
    await vi.waitFor(() => expect(posted.length).toBe(before + 5))
    await vi.waitFor(async () => expect(await rows(runId)).toHaveLength(5))
    for (const c of posted.slice(before)) await answer(c.id, 'ann', 'deny')
    const out = await Promise.all(all)
    expect(out.filter((o) => (o as { reason?: string }).reason?.includes('gộp các việc'))).toHaveLength(2)
  })

  test('chưa duyệt thì không lấy được kết quả; bridge gửi mã lời gọi', async () => {
    const c = await open()
    expect(await result(c.runId, c.toolCallId)).toMatchObject({ ok: false })
    await answer(c.id, 'ann', 'deny')
    expect(botCallArgs('approval.request', { title: 'x' }, 'tc9')).toEqual({ title: 'x', toolCallId: 'tc9' })
  })

  test('nhóm: người đã nhắn vào lượt mà không gọi bot không được nêu tự duyệt, kể cả qua lời giao bot', async () => {
    await db.insert(schema.thread).values({ id: 'th-g2', orgId: 'o1', spaceId: 's1', kind: 'group' })
    const mk = async () => { const id = `r${++seq}`; await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-g2', botId: 'b1', startedBy: 'ann', readAuthors: ['bao', 'ann'] }); return id }
    const call2 = (runId: string, approvers: string[]) => gate.check({ botId: 'b1', session: 'b1~th-g2' as never, runId, toolCallId: `tc${++seq}`, tool: 'request_approval', args: { ...ask, approvers } })
    expect(await call2(await mk(), ['Bảo'])).toMatchObject({ verdict: 'deny' })
    // Lượt do bot giao từ lượt đó: vẫn lần ngược ra Bảo.
    const from = await mk(), child = await mkRun('th-ann')
    await db.insert(schema.botMessage).values({ id: 'bm1', orgId: 'o1', spaceId: 's1', chainId: 'c1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b1', fromRunId: from, toRunId: child, text: 'x' })
    expect(await db.transaction((tx) => chimedIn(tx as never, child))).toEqual(new Set(['bao']))
    // Lượt nhắc done_check: người đã nhắn ở lượt bị nhắc vẫn tính.
    const nudged = `r${++seq}`
    await db.insert(schema.run).values({ id: nudged, orgId: 'o1', spaceId: 's1', threadId: 'th-g2', botId: 'b1', startedBy: 'ann', nudgeOf: from })
    expect(await call2(nudged, ['Bảo'])).toMatchObject({ verdict: 'deny' })
    const runId = await mk(), before = posted.length, done = call2(runId, ['Bảo', 'own@x.vn'])
    await vi.waitFor(async () => expect((await rows(runId))[0]?.cardMessageId).toBeTruthy())
    expect((await rows(runId))[0]!.approverIds).toEqual(['own'])
    await answer(posted[before]!.id as string, 'own', 'deny')
    await done
  })

  test('lượt có người khác chen vào thì không nêu người duyệt được', async () => {
    const runId = await mkRun('th-group')
    await db.update(schema.run).set({ othersJoined: true }).where(eq(schema.run.id, runId))
    const out = await call(runId, { ...ask, approvers: ['Ann', 'Bảo'] }, 'th-group')
    expect(out).toMatchObject({ verdict: 'deny' })
    expect(await rows(runId)).toEqual([])
  })

  test('người của chat rời space khi chưa gửi: người được nêu không nhận thẻ, thẻ hết hạn', async () => {
    const c = await open({ approvers: ['Bảo'] })
    const m = (await c.row()).cardMessageId!
    const waiting = async () => (await db.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, m)))[0]!
    await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'ann'))
    await db.transaction((tx) => reassignLeavers(tx as never))
    expect(await waiting()).toMatchObject({ assigneeUserId: 'ann' })
    expect((await waiting()).expiresAt!.getTime()).toBeLessThanOrEqual(Date.now())
    await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'ann', orgId: 'o1', role: 'member' })
    await answer(c.id, 'ann', 'deny')
    await c.done
  })

  test('bot đổi chủ: thẻ đã gửi vẫn ở người được nêu', async () => {
    const c = await open({ approvers: ['own@x.vn', 'Bảo'] }, 'th-group')
    const m = (await c.row()).cardMessageId!
    await db.update(schema.bot).set({ ownerId: 'cuc' })
    await db.transaction((tx) => reassignFormerOwner(tx as never, master, { botId: 'b1', from: 'own' }))
    expect((await db.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, m)))[0]!.assigneeUserId).toBe('own')
    await db.update(schema.bot).set({ ownerId: 'own' })
    await answer(c.id, 'own', 'deny')
    await c.done
  })

  test('thẻ đã đỗ vẫn gửi được', async () => {
    const c = await open({ approvers: ['Bảo'] })
    await db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, c.runId))
    expect(await db.transaction((tx) => parkRun(tx as never, { runId: c.runId }))).toBe(true)
    await gate.parkRun(c.runId)
    const g = new Gate({ db, master, projector, parking: { load: async () => ({ session: 'b1+th-ann' as never, botId: 'b1', spaceId: 's1', orgId: 'o1', tool: 'request_approval', summary: 'x' }), answer: async () => true } })
    await g.forward({ botId: 'b1', cardId: c.id, userId: 'ann' })
    expect((await c.row()).forwardedAt).toBeInstanceOf(Date)
  })

  const groupRun = async (id: string, readAuthors: string[] = []) => { await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-group', botId: 'b1', startedBy: 'ann', readAuthors }); return id }
  const hop = (id: string, fromRunId: string, toRunId: string, deliveredRunId: string | null) =>
    db.insert(schema.botMessage).values({ id, orgId: 'o1', spaceId: 's1', chainId: id, hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b1', fromRunId, toRunId, deliveredRunId, text: 'x' })

  test('đường tự duyệt A: đọc tin của bot thì mang theo người đứng sau tin đó', async () => {
    const source = await groupRun('a-src', ['bao']), reader = await groupRun('a-read')
    const m = await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th-group', role: 'bot', runId: source, blocks: [{ type: 'text', text: 'Bảo đề nghị chốt 9 triệu' }] }))
    await db.transaction((tx) => noteReadAuthors(tx as never, reader, [m.id]))
    expect(await db.transaction((tx) => chimedIn(tx as never, reader))).toEqual(new Set(['bao']))
  })

  test('đường tự duyệt B: kết quả giao việc hai tầng mang theo người viết ở tầng dưới', async () => {
    const [a, b1, c, b2, a2] = [await groupRun('b-a'), await groupRun('b-b1'), await groupRun('b-c', ['bao']), await groupRun('b-b2'), await groupRun('b-a2')]
    await hop('hop1', a, b1, a2)
    await hop('hop2', b1, c, b2)
    expect(await db.transaction((tx) => chimedIn(tx as never, a2))).toEqual(new Set(['bao']))
  })

  test('chat qua API: chưa xin duyệt được, kể cả từ lượt do bot giao từ đó', async () => {
    await db.insert(schema.thread).values({ id: 'th-api', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'ann', kind: 'api' })
    const api = await mkRun('th-api'), before = posted.length
    expect(await gate.check({ botId: 'b1', session: 'b1+th-api' as never, runId: api, toolCallId: 'api1', tool: 'request_approval', args: ask })).toMatchObject({ verdict: 'deny' })
    const child = await mkRun('th-ann')
    await hop('hop-api', api, child, null)
    expect(await call(child, { ...ask, approvers: ['Bảo'] })).toMatchObject({ verdict: 'deny' })
    expect(posted.length).toBe(before)
  })
})
