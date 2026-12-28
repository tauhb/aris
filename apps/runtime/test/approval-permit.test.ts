import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, parkRun, readMessage, runMigrations, schema, type Db } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'
import { Parking } from '../src/approvals/parking.ts'
import { RESUME_FAILED } from '../src/approvals/texts.ts'
import { Projector } from '../src/projector.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const posted: Array<Record<string, any>> = []
const projector = { postCard: async (_b: string, _r: string | undefined, c: Record<string, unknown>) => { posted.push(c); return `m${posted.length}` }, updateCard: async () => {} }
let gate: Gate, seq = 0
const args = { path: 'a.txt', content: 'x' }
const call = (runId: string, a: unknown = args, toolCallId = `tc${++seq}`) => gate.check({ botId: 'b1', runId, toolCallId, tool: 'write_file', args: a })
const decisions = (runId: string) => db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, runId))
const mkRun = (id: string) => db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  gate = new Gate({ db, master, projector })
})
afterAll(async () => { await end(); await t?.drop() })

/** Hỏi một lần rồi mô phỏng "đã duyệt trên thẻ đỗ": lời chờ cũ để treo (runtime đã chết), dòng quyết định thành allow có parked_at. */
async function parkedApproval(runId: string, a: unknown = args, over: { parkedAt?: Date | null } = {}) {
  await mkRun(runId)
  const before = posted.length
  void call(runId, a, `orig-${runId}`)
  await vi.waitFor(() => expect(posted.length).toBe(before + 1))
  const [row] = await decisions(runId)
  expect(row).toMatchObject({ verdict: 'ask', resumable: true })
  expect(row!.actionHash).toMatch(/^[0-9a-f]{64}$/)
  await db.update(schema.approvalDecision).set({ verdict: 'allow', source: 'user', decidedBy: 'u1', decidedAt: new Date(), parkedAt: over.parkedAt === undefined ? new Date() : over.parkedAt }).where(eq(schema.approvalDecision.id, row!.id))
  return row!.id
}
const appliedAt = async (id: string) => (await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, id)))[0]!.appliedAt

test('thẻ hỏi mang action_hash và resumable; lời gọi bot con thì không resumable', async () => {
  await mkRun('r-sub')
  void gate.check({ botId: 'b1', runId: 'r-sub', toolCallId: 'sub1', tool: 'write_file', args, subagent: true })
  await vi.waitFor(async () => expect(await decisions('r-sub')).toHaveLength(1))
  expect((await decisions('r-sub'))[0]).toMatchObject({ resumable: false })
})

test('bot gọi lại đúng thao tác đã duyệt: qua, không hiện thẻ mới; quyền chỉ dùng một lần', async () => {
  const permit = await parkedApproval('r-a')
  const cards = posted.length
  expect(await call('r-a')).toEqual({ verdict: 'allow' })
  expect(posted.length).toBe(cards)
  expect(await appliedAt(permit)).toBeInstanceOf(Date)
  // Lần gọi sau cùng tham số: không còn quyền, hiện thẻ mới.
  void call('r-a')
  await vi.waitFor(() => expect(posted.length).toBe(cards + 1))
})

test('lời gọi lặp cùng mã không tiêu thêm quyền khác', async () => {
  const p1 = await parkedApproval('r-rep')
  expect(await call('r-rep', args, 'same')).toEqual({ verdict: 'allow' })
  expect(await call('r-rep', args, 'same')).toMatchObject({ verdict: 'allow' })
  expect(await appliedAt(p1)).toBeInstanceOf(Date)
  expect((await decisions('r-rep')).filter((d) => d.verdict === 'allow' && d.appliedAt === null && d.toolCallId !== 'same' && d.parkedAt)).toHaveLength(0)
})

test('tham số khác thì thẻ mới, quyền còn nguyên', async () => {
  const permit = await parkedApproval('r-diff')
  const cards = posted.length
  void call('r-diff', { path: 'a.txt', content: 'KHÁC' })
  await vi.waitFor(() => expect(posted.length).toBe(cards + 1))
  expect(await appliedAt(permit)).toBeNull()
})

test('duyệt nóng (không có parked_at) không bao giờ thành quyền chạy lần hai', async () => {
  const hot = await parkedApproval('r-hot', args, { parkedAt: null })
  const cards = posted.length
  void call('r-hot')
  await vi.waitFor(() => expect(posted.length).toBe(cards + 1))
  expect(await appliedAt(hot)).toBeNull()
})

test('luật Chặn thêm sau khi duyệt vẫn từ chối, và quyền chưa bị tiêu', async () => {
  const permit = await parkedApproval('r-block')
  const [rule] = await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: null, effect: 'block', tool: 'write_file', pattern: null, createdBy: 'u1' }).returning()
  try {
    expect(await call('r-block')).toMatchObject({ verdict: 'deny' })
    expect(await appliedAt(permit)).toBeNull()
  } finally { await db.delete(schema.approvalRule).where(eq(schema.approvalRule.id, rule!.id)) }
  expect(await call('r-block')).toEqual({ verdict: 'allow' })
})

test('hai lời gọi cùng lúc: đúng một lời nhận quyền, lời kia hiện thẻ', async () => {
  const permit = await parkedApproval('r-race')
  const cards = posted.length
  const results = await Promise.race([
    Promise.all([call('r-race'), call('r-race')]),
    new Promise<'treo'>((r) => setTimeout(() => r('treo'), 2_000)),
  ])
  // Một lời trả allow; lời còn lại treo chờ thẻ mới nên Promise.all chưa xong.
  expect(results).toBe('treo')
  await vi.waitFor(() => expect(posted.length).toBe(cards + 1))
  expect(await appliedAt(permit)).toBeInstanceOf(Date)
  const allows = (await decisions('r-race')).filter((d) => d.verdict === 'allow' && d.source === 'user' && d.parkedAt === null && d.toolCallId !== 'orig-r-race')
  expect(allows).toHaveLength(1)
})

test('quyền của lượt khác không dùng được', async () => {
  const permit = await parkedApproval('r-own')
  await mkRun('r-other')
  const cards = posted.length
  void call('r-other')
  await vi.waitFor(() => expect(posted.length).toBe(cards + 1))
  expect(await appliedAt(permit)).toBeNull()
})

test('người bấm đúng lúc lượt vừa đỗ: không cho chạy ngay mà ghi thành quyền của thẻ đỗ, nên không chạy hai lần', async () => {
  await mkRun('r-hotpark')
  await db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, 'r-hotpark'))
  const answered: unknown[] = []
  const g = new Gate({ db, master, projector, parking: { load: async () => undefined, answer: async (p) => { answered.push(p); return true } } })
  const before = posted.length
  const pending = g.check({ botId: 'b1', runId: 'r-hotpark', toolCallId: 'hp1', tool: 'write_file', args })
  await vi.waitFor(async () => expect((await decisions('r-hotpark'))[0]?.cardMessageId).toBeTruthy())
  const id = String(posted[before]!.id)
  // Lượt đỗ ở DB trước khi lời chờ trong bộ nhớ được giải.
  expect(await db.transaction((tx) => parkRun(tx, { runId: 'r-hotpark' }))).toBe(true)
  await g.answer({ cardId: id, userId: 'u1', decision: 'once' })
  expect(await pending).toEqual({ verdict: 'park' })
  expect(answered).toEqual([expect.objectContaining({ decisionId: id, userId: 'u1', allow: true })])
})

test('lời gọi gốc được phát lại sau khi duyệt thẻ đỗ: quyền hết hiệu lực với lời gọi khác, không thành lần chạy thứ hai', async () => {
  await parkedApproval('r-replay')
  const fresh = new Gate({ db, master, projector })
  const again = (toolCallId: string) => fresh.check({ botId: 'b1', runId: 'r-replay', toolCallId, tool: 'write_file', args })
  expect(await again('orig-r-replay')).toMatchObject({ verdict: 'allow' })
  const cards = posted.length
  void again('khac')
  await vi.waitFor(() => expect(posted.length).toBe(cards + 1))
})

test('quyền đã được lời gọi khác dùng thì lời gọi gốc phát lại bị từ chối; thẻ đỗ còn chờ cũng không được chạy', async () => {
  await parkedApproval('r-used')
  const fresh = new Gate({ db, master, projector })
  const again = (runId: string, toolCallId: string) => fresh.check({ botId: 'b1', runId, toolCallId, tool: 'write_file', args })
  expect(await again('r-used', 'moi')).toEqual({ verdict: 'allow' })
  expect(await again('r-used', 'orig-r-used')).toMatchObject({ verdict: 'deny' })
  const id = await parkedApproval('r-still')
  await db.update(schema.approvalDecision).set({ verdict: 'ask', decidedAt: null }).where(eq(schema.approvalDecision.id, id))
  expect(await again('r-still', 'orig-r-still')).toMatchObject({ verdict: 'deny' })
})

test('lượt Theo dõi không đỗ được: nối lại sẽ mất bộ tool hẹp của nó', async () => {
  await mkRun('r-watch')
  await db.insert(schema.routine).values({ id: 'rt-w', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'W', instruction: 'x', kind: 'watch_account', trigger: { kind: 'interval', minutes: 60 }, createdBy: 'u1', timezone: 'UTC' } as never)
  await db.insert(schema.routineRun).values({ id: 'rr-w', orgId: 'o1', spaceId: 's1', routineId: 'rt-w', botId: 'b1', runId: 'r-watch', scheduledFor: new Date(), status: 'running', trigger: 'schedule' } as never)
  void call('r-watch')
  await vi.waitFor(async () => expect(await decisions('r-watch')).toHaveLength(1))
  expect((await decisions('r-watch'))[0]).toMatchObject({ resumable: false })
})

/** Parking với supervisor giả, để xem lượt tiếp nối được gửi thế nào. */
function fakeParking() {
  const prompt = vi.fn(async (_p: Record<string, unknown>) => {}), failRun = vi.fn(async (_id: string, _e: string) => {})
  const parking = new Parking({ db, master, gate: { parkRun: async () => {} }, projector: { tryPark: async () => true, updateCardIf: async () => true, endParked: async () => {}, holdText: () => {}, failRun },
    supervisor: () => ({ whenNoTurn: async () => true, cancel: async () => ({}), prompt, inject: async () => {} }) })
  return { parking, prompt, failRun }
}

test('lượt workflow nối lại vẫn có bộ tool workflow (không có thì bot không nộp được kết quả)', async () => {
  const id = await parkedApproval('r-wf')
  await db.update(schema.approvalDecision).set({ verdict: 'ask', decidedAt: null }).where(eq(schema.approvalDecision.id, id))
  await db.update(schema.run).set({ status: 'parked', trigger: 'workflow' }).where(eq(schema.run.id, 'r-wf'))
  const { parking, prompt } = fakeParking()
  expect(await parking.answer({ decisionId: id, userId: 'u1', allow: true })).toBe(true)
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ runId: 'r-wf', toolset: 'workflow' }))
})

test('runner chết lặp lại khi nối lượt: chỉ tự mở lại một lần rồi đánh lỗi', async () => {
  await parkedApproval('r-crash')
  const { parking, prompt, failRun } = fakeParking()
  const mine = () => prompt.mock.calls.filter(([p]) => p.runId === 'r-crash').length
  for (const n of [1, 1]) {
    await db.update(schema.run).set({ status: 'parked' }).where(eq(schema.run.id, 'r-crash'))
    await parking.resumeSpace('s1')
    expect(mine()).toBe(n)
  }
  expect(failRun).toHaveBeenCalledWith('r-crash', expect.stringContaining('hai lần'))
})

test('tắt runner có chủ ý không tính là bot dừng bất thường: lượt đã duyệt vẫn được mở lại lần sau', async () => {
  await parkedApproval('r-retire')
  const { parking, prompt, failRun } = fakeParking()
  const mine = () => prompt.mock.calls.filter(([p]) => p.runId === 'r-retire').length
  for (const [n, crashed] of [[1, false], [2, false], [3, true]] as const) {
    await db.update(schema.run).set({ status: 'parked' }).where(eq(schema.run.id, 'r-retire'))
    await parking.resumeSpace('s1', crashed)
    expect(mine()).toBe(n)
  }
  expect(failRun.mock.calls.filter(([id]) => id === 'r-retire')).toEqual([])
})

test('lượt đã bấm Dừng mà runner tắt trước khi dừng xong: kết thúc là đã huỷ, không đỗ để tự chạy lại', async () => {
  await parkedApproval('r-stop')
  await db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, 'r-stop'))
  const real = new Projector(db, master)
  real.markCancelRequested('r-stop')
  await real.failRunningOfSpace('s1', 'runner tắt', new Set(), new Set(['r-stop']))
  expect((await db.select().from(schema.run).where(eq(schema.run.id, 'r-stop')))[0]!.status).toBe('cancelled')
})

test('đỗ mà bridge không dừng lượt kịp: chỉ huỷ đúng lượt đó, không bỏ luôn thẻ vừa đỗ', async () => {
  await mkRun('r-slow')
  const cancel = vi.fn(async () => ({}))
  const parking = new Parking({ db, master, gate: { parkRun: async () => {} }, waitMs: 1,
    projector: { tryPark: async () => true, updateCardIf: async () => true, endParked: async () => {}, holdText: () => {}, failRun: async () => {} },
    supervisor: () => ({ whenNoTurn: async () => false, cancel, prompt: async () => {}, inject: async () => {} }) })
  expect(await parking.parkLive('r-slow')).toBe(true)
  expect(cancel).toHaveBeenCalledWith('b1', { only: 'r-slow' })
})

test('hai người bấm thẻ đỗ: người thua không để lại luật "Luôn cho phép"', async () => {
  await mkRun('r-rule')
  const g = new Gate({ db, master, projector, parking: { load: async () => ({ session: 'b1' as never, botId: 'b1', spaceId: 's1', orgId: 'o1', tool: 'write_file', summary: 'a.txt' }), answer: async () => false } })
  await expect(g.answer({ cardId: 'x', userId: 'u1', decision: 'always' })).rejects.toThrow('Đã có người duyệt')
  expect(await db.select().from(schema.approvalRule)).toEqual([])
})

test('người bấm thẻ đúng lúc lượt đang đỗ: kết quả vừa bấm không bị dấu "đang đỗ" ghi đè', async () => {
  const projector = new Projector(db, master)
  await mkRun('r-click')
  await db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, 'r-click'))
  const messageId = await projector.postCard('b1', 'r-click', { kind: 'tool-approval', id: 'd-click', tool: 'shell', state: 'waiting' })
  await db.insert(schema.approvalDecision).values({ id: 'd-click', orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r-click', toolCallId: 'c-click', tool: 'shell', summary: 'x', verdict: 'ask', source: 'none', resumable: true, cardMessageId: messageId })
  // Người bấm chen vào giữa lúc đọc danh sách thẻ chờ và lúc ghi dấu đỗ.
  const write = projector.updateCardIf.bind(projector)
  const spy = vi.spyOn(projector, 'updateCardIf').mockImplementationOnce(async (id, next) => {
    await write(id, (c) => ({ ...c, state: 'allowed', decidedBy: 'u1' }))
    return write(id, next)
  })
  expect(await projector.tryPark('r-click', 's1')).toBe(true)
  expect(spy).toHaveBeenCalled()
  const m = await db.transaction((tx) => readMessage(tx, master, messageId))
  const card = m!.blocks.find((b) => b.type === 'card') as { card: Record<string, unknown> }
  expect(card.card).toMatchObject({ state: 'allowed', decidedBy: 'u1' })
  expect(card.card.parked).toBeUndefined()
})

/** Hai lượt đỗ đã duyệt, không còn lượt nào khác mở lại được trong DB. */
async function twoParked(a: string, b: string) {
  await db.update(schema.run).set({ status: 'cancelled' })
  for (const id of [a, b]) {
    await parkedApproval(id)
    await db.update(schema.run).set({ status: 'parked' }).where(eq(schema.run.id, id))
  }
}

for (const how of ['resumeSpace', 'resumeAll'] as const) {
  test(`${how}: gửi lượt đầu lỗi thì lượt đó đánh lỗi, lượt sau vẫn được mở`, async () => {
    await twoParked(`r-${how}-p1`, `r-${how}-p2`)
    const { parking, prompt, failRun } = fakeParking()
    prompt.mockRejectedValueOnce(new Error('gửi hỏng'))
    // failRun cũng lỗi: vẫn không được đứt vòng lặp.
    failRun.mockRejectedValueOnce(new Error('ghi lỗi hỏng'))
    await (how === 'resumeAll' ? parking.resumeAll() : parking.resumeSpace('s1'))
    const sent = prompt.mock.calls.map(([p]) => p.runId)
    expect([...sent].sort()).toEqual([`r-${how}-p1`, `r-${how}-p2`])
    expect(failRun.mock.calls).toEqual([[sent[0], RESUME_FAILED]])
  })

  test(`${how}: bước DB sau khi nhận quyền lỗi thì lượt đó đánh lỗi, lượt sau vẫn được mở`, async () => {
    const bad = `r-${how}-d1`, good = `r-${how}-d2`
    await twoParked(bad, good)
    // Lời nhắn chen hỏng: giải mã lỗi ở steeredPrompt, sau khi advanceParkedRun đã trả 'resume'.
    await db.insert(schema.runPrompt).values({ id: `rp-${bad}`, orgId: 'o1', spaceId: 's1', runId: bad, seq: 1, payload: 'hỏng' })
    const { parking, prompt, failRun } = fakeParking()
    await (how === 'resumeAll' ? parking.resumeAll() : parking.resumeSpace('s1'))
    expect(prompt.mock.calls.map(([p]) => p.runId)).toEqual([good])
    expect(failRun.mock.calls).toEqual([[bad, RESUME_FAILED]])
  })
}

test('resumeSpace gặp lượt đỗ mang dấu Dừng: đóng đủ sự kiện, không chỉ đổi trạng thái ở DB', async () => {
  await db.update(schema.run).set({ status: 'cancelled' })
  await parkedApproval('r-parked-stopped')
  await db.update(schema.run).set({ status: 'parked', endReason: 'stopped' }).where(eq(schema.run.id, 'r-parked-stopped'))
  const endParked = vi.fn(async (_id: string, _n?: string) => {}), prompt = vi.fn(async () => {})
  const parking = new Parking({ db, master, gate: { parkRun: async () => {} }, projector: { tryPark: async () => true, updateCardIf: async () => true, endParked, holdText: () => {}, failRun: async () => {} },
    supervisor: () => ({ whenNoTurn: async () => true, cancel: async () => ({}), prompt, inject: async () => {} }) })
  await parking.resumeSpace('s1')
  expect(prompt).not.toHaveBeenCalled()
  expect(endParked).toHaveBeenCalledWith('r-parked-stopped', expect.any(String))
})
