import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, createRoutine, listRoutinePermits, newWrappedSpaceKey, runMigrations, schema, updateRoutine, type Db } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const posted: Array<Record<string, any>> = []
const projector = {
  postCard: async (_b: string, runId: string | undefined, c: Record<string, unknown>) => { posted.push(c); const [r] = await db.select().from(schema.run).where(eq(schema.run.id, runId!)); return (await appendMessage(db as never, master, { threadId: r!.threadId, role: 'bot', runId, blocks: [{ type: 'card', card: c }] })).id },
  updateCard: async () => {},
}
let gate: Gate, seq = 0

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['own', 'ann'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'own' })
  await db.insert(schema.spaceMember).values([['own', 'admin'], ['ann', 'member']].map(([userId, role]) => ({ spaceId: 's1', userId: userId!, orgId: 'o1', role: role! })))
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'own', name: 'Aris', approvalMode: 'ask' })
  await db.insert(schema.thread).values({ id: 'th', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'own' })
  gate = new Gate({ db, master, projector })
})
afterAll(async () => { await end(); await t?.drop() })

const newRoutine = async () => (await createRoutine(db as never, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', name: `Sáng ${++seq}`, trigger: { kind: 'schedule', every: 'day', at: '08:00' } as never, instruction: 'gửi báo cáo', timezone: 'Asia/Ho_Chi_Minh', createdBy: 'own' } as never) as { id: string }).id
/** Một lượt; có `routineId` thì là lượt của routine đó, mang epoch hiện tại. */
async function mkRun(routineId?: string, over: Record<string, unknown> = {}) {
  const id = `r${++seq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th', botId: 'b1', userId: 'own', ...(routineId ? { trigger: 'routine' as const } : {}), ...over })
  if (routineId) {
    const [r] = await db.select().from(schema.routine).where(eq(schema.routine.id, routineId))
    await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId, runId: id, scheduledFor: new Date(Date.now() + seq), trigger: 'manual', permitEpoch: r!.permitEpoch } as never)
  }
  return id
}
const call = (runId: string, tool: string, args: unknown, over: Record<string, unknown> = {}) => {
  const toolCallId = `tc${++seq}`, before = posted.length
  const done = gate.check({ botId: 'b1', runId, toolCallId, tool, args, ...over })
  return { done, toolCallId, before }
}
const row = async (toolCallId: string) => (await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.toolCallId, toolCallId)))[0]
/** Thẻ của lời gọi (chờ tới khi có), kèm nội dung đã đăng. */
async function card(c: { toolCallId: string; before: number }) {
  await vi.waitFor(async () => expect((await row(c.toolCallId))?.cardMessageId).toBeTruthy())
  return posted[c.before]!
}
const answer = (cardId: string, decision: 'once' | 'deny' | 'routine', userId = 'own') => gate.answer({ cardId, userId, decision })
const write = { path: 'bao-cao.md', content: 'x' }
const permits = (routineId: string) => db.transaction((tx) => listRoutinePermits(tx as never, master, routineId))
/** Lời gọi phải ra thẻ; từ chối để đóng. */
async function asks(c: ReturnType<typeof call>) {
  const k = await card(c)
  await answer(k.id as string, 'deny')
  await c.done
  return k
}
async function grant(routineId: string, tool = 'write_file', args: unknown = write) {
  const c = call(await mkRun(routineId), tool, args)
  const k = await card(c)
  expect(k.routinePermit).toMatchObject({ routineId })
  await answer(k.id as string, 'routine')
  expect((await c.done).verdict).toBe('allow')
}

describe('quyền duyệt trước của routine', () => {
  test('cấp một lần, lần sau không thẻ kể cả lượt đã nhiễm; đổi đích thì hỏi', async () => {
    const r = await newRoutine()
    await grant(r)
    const next = call(await mkRun(r, { tainted: true, taintSource: 'web' }), 'write_file', { ...write, content: 'khác' })
    expect((await next.done).verdict).toBe('allow')
    expect((await row(next.toolCallId))!.source).toBe('permit')
    expect(posted.length).toBe(next.before)
    expect((await permits(r))[0]!.lastUsedAt).toBeInstanceOf(Date)
    await asks(call(await mkRun(r), 'write_file', { path: 'khác.md', content: 'x' }))
  })

  test('không áp cho chat thường, routine khác, agent con, lượt có lượt liên quan, người khác đã chen vào', async () => {
    const r = await newRoutine()
    await grant(r)
    await asks(call(await mkRun(), 'write_file', write))
    await asks(call(await mkRun(await newRoutine()), 'write_file', write))
    await asks(call(await mkRun(r), 'write_file', write, { subagent: true }))
    await asks(call(await mkRun(r), 'write_file', write, { relatedRunIds: ['lượt-khác'] }))
    await asks(call(await mkRun(r, { othersJoined: true }), 'write_file', write))
  })

  test('shell: lượt nhiễm vẫn hỏi và không có nút; lệnh nguy hiểm, có bí mật, hỏi không có nút', async () => {
    const r = await newRoutine()
    await grant(r, 'shell', { command: 'ls' })
    expect((await call(await mkRun(r), 'shell', { command: 'ls' }).done).verdict).toBe('allow')
    const dirty = await asks(call(await mkRun(r, { tainted: true, taintSource: 'web' }), 'shell', { command: 'ls' }))
    expect(dirty.routinePermit).toBeUndefined()
    for (const args of [{ command: 'rm -rf /' }, { command: 'ls', secrets: [{ name: 'a', env: 'A' }] }]) expect((await asks(call(await mkRun(r), 'shell', args))).routinePermit).toBeUndefined()
  })

  test('đổi chỉ dẫn: lời gọi kế tiếp có thẻ, bấm routine trên thẻ cũ bị từ chối, bấm một lần vẫn được', async () => {
    const r = await newRoutine()
    await grant(r)
    const runId = await mkRun(r)
    const c = call(runId, 'write_file', { path: 'mới.md', content: 'x' })
    const k = await card(c)
    await db.transaction((tx) => updateRoutine(tx as never, master, r, { instruction: 'việc khác' } as never))
    await expect(answer(k.id as string, 'routine')).rejects.toMatchObject({ code: 'ROUTINE_CHANGED' })
    await answer(k.id as string, 'once')
    expect((await c.done).verdict).toBe('allow')
    await asks(call(runId, 'write_file', write))
    expect((await asks(call(await mkRun(r), 'write_file', write))).routinePermit).toBeDefined()
  })

  test('người cấp mất quyền điều khiển bot thì hỏi lại; thành viên thường không cấp được', async () => {
    const r = await newRoutine()
    await grant(r)
    await db.update(schema.routinePermit).set({ createdBy: 'ann' }).where(eq(schema.routinePermit.routineId, r))
    const c = call(await mkRun(r), 'write_file', write)
    const k = await card(c)
    await expect(answer(k.id as string, 'routine', 'ann')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await answer(k.id as string, 'deny')
  })

  test('routine và từ chối cùng lúc: chỉ một thắng, từ chối thắng thì không có quyền', async () => {
    const r = await newRoutine()
    const c = call(await mkRun(r), 'write_file', write)
    const k = await card(c)
    const out = await Promise.allSettled([answer(k.id as string, 'deny'), answer(k.id as string, 'routine')])
    expect(out.map((x) => x.status)).toEqual(['fulfilled', 'rejected'])
    expect(await permits(r)).toEqual([])
  })

  test('quá 20 quyền: LIMIT, thẻ còn chờ', async () => {
    const r = await newRoutine()
    for (let i = 0; i < 20; i++) await grant(r, 'write_file', { path: `${i}.md`, content: 'x' })
    const c = call(await mkRun(r), 'write_file', write)
    const k = await card(c)
    await expect(answer(k.id as string, 'routine')).rejects.toMatchObject({ code: 'LIMIT' })
    await answer(k.id as string, 'once')
    expect((await c.done).verdict).toBe('allow')
  })
})
