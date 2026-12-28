import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { actionHash, CARD_TTL_MS, BUDGET_PARK_TTL_MS, advanceParkedRun, claimPermit, neverParked, parkRunForBudget, parkRunForOutage, OUTAGE_DELAYS_MS, OUTAGE_PARK_TTL_MS, createDb, dropParkedRuns, markDenialsReported, parkedDecision, parkRun, resumableRuns, settleLive, settleParked, takeParkedOutcome, unreportedDenials, newWrappedSpaceKey, readDecision, recordDecision, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const master = randomBytes(32)
const tx = () => sys as never
const now = new Date('2026-12-22T12:00:00Z')
const base = { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'shell', hash: 'h1', now }
let n = 0

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u1' }])
  await sys.insert(schema.spaceKey).values(['s1', 's2'].map((id) => ({ spaceId: id, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' })
  await sys.insert(schema.run).values([{ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' }, { id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

/** Quyền đã duyệt của thẻ đỗ: allow, có parked_at, chưa dùng. */
async function seed(over: Partial<typeof schema.approvalDecision.$inferInsert> & { summary?: string } = {}) {
  const { summary, ...cols } = over
  const { id } = await recordDecision(tx(), master, { spaceId: 's1', botId: 'b1', runId: 'r1', toolCallId: `seed-${++n}`, tool: 'shell', summary: summary ?? 'chạy lệnh', verdict: 'allow', source: 'user', decidedBy: 'u1', decidedAt: now })
  await sys.update(schema.approvalDecision).set({ actionHash: 'h1', resumable: true, parkedAt: now, ...cols }).where(eq(schema.approvalDecision.id, id))
  return id
}
const claim = (over: Partial<typeof base> & { toolCallId?: string } = {}) =>
  sys.transaction((x) => claimPermit(x, master, { ...base, toolCallId: `new-${++n}`, ...over }))

describe('actionHash', () => {
  const h = (o: Partial<{ spaceId: string; tool: string; args: unknown; summary: string; ruleKey: string }> = {}) =>
    sys.transaction((x) => actionHash(x, master, { spaceId: 's1', tool: 'shell', args: { a: 1, b: 2 }, summary: 'x', ...o }))
  it('thứ tự khoá tham số không đổi hash, kể cả lồng nhau', async () => {
    expect(await h({ args: { a: 1, b: { c: 1, d: [1, { e: 2, f: 3 }] } } })).toBe(await h({ args: { b: { d: [1, { f: 3, e: 2 }], c: 1 }, a: 1 } }))
  })
  it('khác tham số, tool, tóm tắt hoặc khoá luật thì khác hash', async () => {
    const x = await h()
    for (const o of [{ args: { a: 1, b: 3 } }, { tool: 'write_file' }, { summary: 'y' }, { ruleKey: 'k' }]) expect(await h(o)).not.toBe(x)
  })
  it('trường undefined bị bỏ qua', async () => { expect(await h({ args: { a: 1, b: 2, c: undefined } })).toBe(await h()) })
  it('khác space thì khác hash, cùng space thì ổn định', async () => {
    expect(await h({ spaceId: 's2' })).not.toBe(await h())
    expect(await h()).toBe(await h())
  })
  it('là HMAC 64 ký tự hex, không lộ SHA trần của tham số', async () => { expect(await h()).toMatch(/^[0-9a-f]{64}$/) })
})

describe('claimPermit', () => {
  it('quyền khớp chỉ dùng được một lần dù gọi song song', async () => {
    await seed({ actionHash: 'par' })
    const got = await Promise.all(['c1', 'c2', 'c3'].map((toolCallId) => claim({ hash: 'par', toolCallId })))
    expect(got.filter(Boolean)).toHaveLength(1)
  })
  it('dùng xong: dòng gốc có applied_at, dòng mới là allow của lời gọi mới, và không dùng lại được', async () => {
    const id = await seed({ actionHash: 'once', summary: 'đã sửa trên thẻ' })
    expect(await claim({ hash: 'once', toolCallId: 'tc-moi' })).toBe(true)
    const [old] = await sys.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, id))
    expect(old!.appliedAt).toBeInstanceOf(Date)
    const fresh = await readDecision(tx(), master, { runId: 'r1', toolCallId: 'tc-moi' })
    expect(fresh).toMatchObject({ verdict: 'allow', source: 'user', decidedBy: 'u1', summary: 'đã sửa trên thẻ', appliedAt: null })
    expect(fresh!.decidedAt).toEqual(now)
    expect(await claim({ hash: 'once' })).toBe(false)
  })
  it('dòng mới không thành quyền: parked_at và action_hash trống', async () => {
    await seed({ actionHash: 'chain' })
    await claim({ hash: 'chain', toolCallId: 'tc-chain' })
    const [row] = await sys.select().from(schema.approvalDecision).where(and(eq(schema.approvalDecision.runId, 'r1'), eq(schema.approvalDecision.toolCallId, 'tc-chain')))
    expect(row).toMatchObject({ parkedAt: null, actionHash: null })
    expect(await claim({ hash: 'chain' })).toBe(false)
  })
  it.each([
    ['chưa từng đỗ (duyệt nóng, có thể đang chạy)', { parkedAt: null }],
    ['đã dùng', { appliedAt: now }],
    ['bị từ chối', { verdict: 'deny' }],
    ['còn chờ (ask)', { verdict: 'ask' }],
    ['duyệt quá 24 giờ', { decidedAt: new Date(now.getTime() - CARD_TTL_MS - 1) }],
  ])('không cấp khi %s', async (_name, over) => {
    await seed({ actionHash: `neg-${_name}`, ...over })
    expect(await claim({ hash: `neg-${_name}` })).toBe(false)
  })
  it('đúng 24 giờ trừ 1 ms vẫn còn hạn', async () => {
    await seed({ actionHash: 'edge', decidedAt: new Date(now.getTime() - CARD_TTL_MS + 1) })
    expect(await claim({ hash: 'edge' })).toBe(true)
  })
  it('khác tool, khác run, khác bot, khác hash đều không cấp', async () => {
    await seed({ actionHash: 'mix' })
    for (const o of [{ tool: 'write_file' }, { runId: 'r2' }, { botId: 'bx' }, { hash: 'khac' }]) expect(await claim({ hash: 'mix', ...o })).toBe(false)
    expect(await claim({ hash: 'mix' })).toBe(true)
  })
  it('lời gọi đã có quyết định (cùng run và mã) thì ném lỗi và giữ nguyên quyền', async () => {
    const id = await seed({ actionHash: 'dup' })
    await recordDecision(tx(), master, { spaceId: 's1', botId: 'b1', runId: 'r1', toolCallId: 'tc-dup', tool: 'shell', summary: 'x', verdict: 'ask', source: 'mode' })
    await expect(claim({ hash: 'dup', toolCallId: 'tc-dup' })).rejects.toThrow()
    const [old] = await sys.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, id))
    expect(old!.appliedAt).toBeNull()
    expect(await claim({ hash: 'dup', toolCallId: 'tc-dup-2' })).toBe(true)
  })
  it('hai quyền cùng hash: dùng cái cũ nhất trước', async () => {
    const a = await seed({ actionHash: 'two', createdAt: new Date(Date.now() - 60_000) })
    const b = await seed({ actionHash: 'two' })
    expect(await claim({ hash: 'two' })).toBe(true)
    const rows = await sys.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.actionHash, 'two'))
    expect(rows.find((r) => r.id === a)!.appliedAt).not.toBeNull()
    expect(rows.find((r) => r.id === b)!.appliedAt).toBeNull()
  })
  it('recordDecision ghi action_hash và resumable', async () => {
    const { id } = await recordDecision(tx(), master, { spaceId: 's1', botId: 'b1', runId: 'r2', toolCallId: 'rd1', tool: 'shell', summary: 'x', verdict: 'ask', source: 'mode', actionHash: 'zz', resumable: true })
    const [row] = await sys.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, id))
    expect(row).toMatchObject({ actionHash: 'zz', resumable: true, parkedAt: null })
  })
})

describe('parkRun', () => {
  let k = 0
  /** Lượt mới có một quyết định `ask` (hoặc thay đổi theo `ask`). */
  async function runWith(status: string, ask?: Partial<typeof schema.approvalDecision.$inferInsert>) {
    const runId = `pr-${++k}`
    await sys.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status })
    if (ask) {
      const { id } = await recordDecision(tx(), master, { spaceId: 's1', botId: 'b1', runId, toolCallId: `pc-${k}`, tool: 'shell', summary: 'chạy lệnh', verdict: 'ask', source: 'mode' })
      await sys.update(schema.approvalDecision).set({ actionHash: 'h', resumable: true, cardMessageId: `card-${runId}`, ...ask }).where(eq(schema.approvalDecision.id, id))
    }
    return runId
  }
  const park = (runId: string) => sys.transaction((x) => parkRun(x, { runId, now }))
  const statusOf = async (runId: string) => (await sys.select({ s: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId)))[0]!.s

  it('đỗ khi có thẻ ask nối lại được: lượt thành parked, thẻ có parked_at', async () => {
    const r = await runWith('running', {})
    expect(await park(r)).toBe(true)
    expect(await statusOf(r)).toBe('parked')
    const [d] = await sys.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, r))
    expect(d!.parkedAt).toEqual(now)
  })
  it('thẻ chưa đăng lên chat (runtime chết giữa lúc ghi quyết định và đăng thẻ) thì không đỗ: không ai bấm được nó', async () => {
    const r = await runWith('running', { cardMessageId: null })
    expect(await park(r)).toBe(false)
    expect(await statusOf(r)).toBe('running')
  })
  it('không có thẻ nào thì không đỗ', async () => {
    const r = await runWith('running')
    expect(await park(r)).toBe(false)
    expect(await statusOf(r)).toBe('running')
  })
  it('thẻ không nối lại được (subagent, thử) thì không đỗ', async () => {
    const r = await runWith('running', { resumable: false })
    expect(await park(r)).toBe(false)
    expect(await statusOf(r)).toBe('running')
  })
  it('lượt đã kết thúc thì không đụng', async () => {
    for (const s of ['completed', 'failed', 'cancelled']) {
      const r = await runWith(s, {})
      expect(await park(r)).toBe(false)
      expect(await statusOf(r)).toBe(s)
    }
  })
  it('quyền allow chưa từng đỗ (duyệt nóng) không khiến lượt đỗ', async () => {
    const r = await runWith('running', { verdict: 'allow', source: 'user' })
    expect(await park(r)).toBe(false)
    expect(await statusOf(r)).toBe('running')
  })
  it('đã có quyền đỗ chưa dùng thì đỗ tiếp dù không còn thẻ ask mới', async () => {
    const r = await runWith('running', { verdict: 'allow', source: 'user', parkedAt: now })
    expect(await park(r)).toBe(true)
    expect(await statusOf(r)).toBe('parked')
  })
  it('đỗ hai lần: lần hai trả false, trạng thái giữ nguyên', async () => {
    const r = await runWith('running', {})
    expect(await park(r)).toBe(true)
    expect(await park(r)).toBe(false)
    expect(await statusOf(r)).toBe('parked')
  })
})

describe('thẻ đỗ: settleParked, advanceParkedRun, resumableRuns', () => {
  let k = 0
  /** Lượt đã đỗ với `n` thẻ ask. */
  async function parked(n: number) {
    const runId = `pa-${++k}`
    await sys.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'parked' })
    const ids: string[] = []
    for (let i = 0; i < n; i++) {
      const { id } = await recordDecision(tx(), master, { spaceId: 's1', botId: 'b1', runId, toolCallId: `pa-${k}-${i}`, tool: i ? 'write_file' : 'shell', summary: `việc ${i}`, verdict: 'ask', source: 'mode' })
      await sys.update(schema.approvalDecision).set({ actionHash: `h${i}`, resumable: true, parkedAt: now }).where(eq(schema.approvalDecision.id, id))
      ids.push(id)
    }
    return { runId, ids }
  }
  const settle = (id: string, verdict: 'allow' | 'deny' = 'allow', source: 'user' | 'timeout' | 'cancelled' = 'user') => sys.transaction((x) => settleParked(x, { id, verdict, source, decidedBy: 'u1', now }))
  const advance = (runId: string) => sys.transaction((x) => advanceParkedRun(x, runId, now))
  const statusOf = async (runId: string) => (await sys.select({ s: schema.run.status }).from(schema.run).where(eq(schema.run.id, runId)))[0]!.s

  it('settleParked: người đầu ghi được, người sau không (hai người bấm cùng lúc)', async () => {
    const { ids } = await parked(1)
    const got = await Promise.all([settle(ids[0]!), settle(ids[0]!, 'deny')])
    expect(got.filter(Boolean)).toHaveLength(1)
  })
  it('settleParked: thẻ chưa đỗ (duyệt nóng) hoặc không phải ask thì false', async () => {
    const { ids } = await parked(1)
    await sys.update(schema.approvalDecision).set({ parkedAt: null }).where(eq(schema.approvalDecision.id, ids[0]!))
    expect(await settle(ids[0]!)).toBe(false)
    expect(await settle('khong-co')).toBe(false)
  })
  it('còn thẻ chưa có kết quả thì pending, lượt vẫn parked', async () => {
    const { runId, ids } = await parked(2)
    await settle(ids[0]!)
    expect(await advance(runId)).toBe('pending')
    expect(await statusOf(runId)).toBe('parked')
  })
  it('hết thẻ và có quyền thì resume đúng một lần: lượt sang waiting, lời gọi sau nhận pending', async () => {
    const { runId, ids } = await parked(2)
    await settle(ids[0]!); await settle(ids[1]!, 'deny')
    const got = await Promise.all([advance(runId), advance(runId)])
    expect(got.filter((g) => g === 'resume')).toHaveLength(1)
    expect(got.filter((g) => g === 'pending')).toHaveLength(1)
    expect(await statusOf(runId)).toBe('waiting')
  })
  it('nối lại thì giờ của lượt tính lại: chờ duyệt hàng giờ không bị coi là lượt quá giờ', async () => {
    const { runId, ids } = await parked(1)
    await sys.update(schema.run).set({ startedAt: new Date(now.getTime() - 3 * 60 * 60_000) }).where(eq(schema.run.id, runId))
    await settle(ids[0]!)
    expect(await advance(runId)).toBe('resume')
    const [r] = await sys.select({ at: schema.run.startedAt }).from(schema.run).where(eq(schema.run.id, runId))
    expect(r!.at).toBeNull()
  })
  it('dropParkedRuns: bỏ cả thẻ đang chờ lẫn quyền đã duyệt chưa dùng, lượt cancelled và không nối lại được', async () => {
    const { runId, ids } = await parked(2)
    await sys.insert(schema.thread).values({ id: 'th-drop', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'group' })
    await sys.update(schema.run).set({ threadId: 'th-drop' }).where(eq(schema.run.id, runId))
    await settle(ids[0]!)
    expect(await sys.transaction((x) => dropParkedRuns(x, { threadId: 'th-drop', botId: 'b1', reasons: ['approval', 'budget'], now }))).toEqual([{ runId, cards: [] }])
    expect(await statusOf(runId)).toBe('cancelled')
    expect(await sys.transaction((x) => claimPermit(x, master, { ...base, runId, hash: 'h0', toolCallId: 'sau-khi-bo' }))).toBe(false)
    expect(await sys.transaction((x) => resumableRuns(x))).not.toContain(runId)
    expect(await sys.transaction((x) => dropParkedRuns(x, { threadId: 'th-drop', botId: 'b1', reasons: ['approval', 'budget'], now }))).toEqual([])
  })
  it('từ chối hết thì closed đúng một lần và lượt cancelled', async () => {
    const { runId, ids } = await parked(2)
    await settle(ids[0]!, 'deny'); await settle(ids[1]!, 'deny', 'timeout')
    const got = await Promise.all([advance(runId), advance(runId)])
    expect(got.filter((g) => g === 'closed')).toHaveLength(1)
    expect(await statusOf(runId)).toBe('cancelled')
  })
  it('lượt không còn parked thì pending', async () => {
    const { runId, ids } = await parked(1)
    await settle(ids[0]!)
    await sys.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, runId))
    expect(await advance(runId)).toBe('pending')
  })
  it('takeParkedOutcome: tên tool đã duyệt chưa dùng và bị từ chối; từ chối báo một lần', async () => {
    const { runId, ids } = await parked(2)
    await settle(ids[0]!); await settle(ids[1]!, 'deny')
    const out = await sys.transaction((x) => takeParkedOutcome(x, runId, now))
    expect(out).toEqual({ allowed: ['shell'], denied: ['write_file'] })
    expect(await sys.transaction((x) => takeParkedOutcome(x, runId, now))).toEqual({ allowed: ['shell'], denied: [] })
    // Quyền chưa dùng thì lần nối lại sau (runtime chết trước khi bot gọi lại) vẫn phải nói rõ; dùng rồi thì thôi.
    await sys.update(schema.approvalDecision).set({ appliedAt: now }).where(eq(schema.approvalDecision.id, ids[0]!))
    expect(await sys.transaction((x) => takeParkedOutcome(x, runId, now))).toEqual({ allowed: [], denied: [] })
  })
  it('resumableRuns: lượt có quyền chưa dùng và không còn thẻ chờ', async () => {
    const a = await parked(1)   // còn thẻ chờ: không
    const b = await parked(2)   // một duyệt, một chờ: không
    await settle(b.ids[0]!)
    const c = await parked(1)   // đã duyệt: có
    await settle(c.ids[0]!)
    const d = await parked(1)   // từ chối: không có quyền
    await settle(d.ids[0]!, 'deny')
    const ids = await sys.transaction((x) => resumableRuns(x))
    expect(ids).toContain(c.runId)
    for (const x of [a, b, d]) expect(ids).not.toContain(x.runId)
    // Câu tiếp nối đã gửi mà lượt chưa kịp chạy (queued) khi runtime chết: vẫn phải nối lại.
    await advance(c.runId); await sys.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, c.runId))
    expect(await sys.transaction((x) => resumableRuns(x))).toContain(c.runId)
    // Quyền đã dùng thì không còn cần nối lại.
    await sys.update(schema.approvalDecision).set({ appliedAt: now }).where(eq(schema.approvalDecision.id, c.ids[0]!))
    expect(await sys.transaction((x) => resumableRuns(x))).not.toContain(c.runId)
  })
  it('unreportedDenials chỉ thấy lượt đã đóng; markDenialsReported báo một lần', async () => {
    const { runId, ids } = await parked(1)
    await settle(ids[0]!, 'deny')
    expect((await sys.transaction((x) => unreportedDenials(x))).filter((r) => r.runId === runId)).toEqual([])
    await advance(runId)
    expect((await sys.transaction((x) => unreportedDenials(x))).filter((r) => r.runId === runId)).toEqual([{ runId, tool: 'shell' }])
    await sys.transaction((x) => markDenialsReported(x, runId, now))
    expect((await sys.transaction((x) => unreportedDenials(x))).filter((r) => r.runId === runId)).toEqual([])
  })
  it('parkedDecision giải mã tóm tắt; thẻ đã có kết quả thì null', async () => {
    const { runId, ids } = await parked(1)
    const d = await sys.transaction((x) => parkedDecision(x, master, ids[0]!))
    expect(d).toMatchObject({ id: ids[0], runId, tool: 'shell', summary: 'việc 0', botId: 'b1', spaceId: 's1', threadKind: 'bot' })
    await settle(ids[0]!)
    expect(await sys.transaction((x) => parkedDecision(x, master, ids[0]!))).toBeNull()
  })
})

describe('settleLive: kết quả cho thẻ nóng', () => {
  it('won, lost, parked, missing', async () => {
    const add = (id: string, over: Record<string, unknown>) => sys.insert(schema.approvalDecision).values({ id, orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r1', toolCallId: id, tool: 'shell', summary: 'x', verdict: 'ask', source: 'mode', ...over })
    await add('live-1', {}); await add('live-2', { parkedAt: now })
    const settle = (id: string, verdict: 'allow' | 'deny') => sys.transaction((x) => settleLive(x as never, { id, verdict, source: 'user', decidedBy: null }))
    expect(await settle('live-1', 'allow')).toBe('won')
    expect(await settle('live-1', 'deny')).toBe('lost')
    expect(await settle('live-2', 'allow')).toBe('parked')
    expect(await settle('khong-co', 'allow')).toBe('missing')
    expect((await sys.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, 'live-1')))[0]!.verdict).toBe('allow')
  })
})

describe('đỗ vì tiền (GĐ 3 đợt 3)', () => {
  let k = 0
  async function mk(status = 'running') {
    const id = `bp-${++k}`
    await sys.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status })
    return id
  }
  const get = async (id: string) => (await sys.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
  const park = (runId: string, at = now, text = 'làm tiếp') => sys.transaction((x) => parkRunForBudget(x, master, { runId, prompt: { text }, now: at }))
  const prompts = async (id: string) => sys.select().from(schema.runPrompt).where(eq(schema.runPrompt.runId, id))

  it('đỗ từ queued, waiting, running; lời gửi tiếp được mã hoá và thay lời cũ; đỗ lần hai giữ hạn đầu', async () => {
    for (const status of ['queued', 'waiting', 'running']) {
      const id = await mk(status)
      const r = await park(id)
      expect(r).toEqual({ parked: true, expiresAt: new Date(now.getTime() + BUDGET_PARK_TTL_MS) })
      expect(await get(id)).toMatchObject({ status: 'parked', parkReason: 'budget', parkedSince: now, parkExpiresAt: r.expiresAt })
    }
    const id = await mk()
    const first = await park(id, now, 'lời một')
    await sys.update(schema.run).set({ status: 'running', parkReason: null }).where(eq(schema.run.id, id))
    const again = await park(id, new Date(now.getTime() + 3_600_000), 'lời hai bí mật')
    expect(again.expiresAt).toEqual(first.expiresAt)
    const rows = await prompts(id)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.payload).not.toContain('bí mật')
  })

  it('lượt đã kết thúc hay còn thẻ duyệt mở thì không đỗ', async () => {
    expect((await park(await mk('cancelled'))).parked).toBe(false)
    const id = await mk()
    await recordDecision(tx(), master, { spaceId: 's1', botId: 'b1', runId: id, toolCallId: `bt-${k}`, tool: 'shell', summary: 'x', verdict: 'ask', source: 'mode' })
    expect((await park(id)).parked).toBe(false)
    expect((await get(id)).status).toBe('running')
  })

  it('tin mới không đụng lượt chờ tiền; Dừng huỷ cả hai; đường nối lại sau duyệt và gửi lại lúc khởi động không thấy nó', async () => {
    const id = await mk()
    await park(id)
    expect(await sys.transaction((x) => dropParkedRuns(x, { threadId: 'th1', botId: 'b1', reasons: ['approval'] }))).not.toContainEqual(expect.objectContaining({ runId: id }))
    expect((await get(id)).status).toBe('parked')
    expect(await sys.transaction((x) => advanceParkedRun(x, id, now))).toBe('pending')
    expect((await get(id)).status).toBe('parked')
    expect(await sys.transaction((x) => resumableRuns(x))).not.toContain(id)
    const fresh = await sys.select({ id: schema.run.id }).from(schema.run).where(neverParked())
    expect(fresh.map((r) => r.id)).not.toContain(id)
    expect((await sys.transaction((x) => dropParkedRuns(x, { threadId: 'th1', botId: 'b1', reasons: ['approval', 'budget'] }))).map((r) => r.runId)).toContain(id)
    expect(await get(id)).toMatchObject({ status: 'cancelled', parkedSince: null })
  })
})

describe('đỗ vì model gián đoạn', () => {
  let k = 0
  async function mk(status = 'running') {
    const id = `mo-${++k}`
    await sys.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status })
    return id
  }
  const get = async (id: string) => (await sys.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
  const park = (runId: string, at = now) => sys.transaction((x) => parkRunForOutage(x, master, { runId, prompt: { text: 'làm tiếp' }, now: at, jitter: 0 }))
  const running = (id: string) => sys.update(schema.run).set({ status: 'running', parkReason: null, parkedSince: null }).where(eq(schema.run.id, id))

  it('giãn 2, 15, 30, rồi mỗi 60 phút; hạn 24 giờ tính từ lần đỗ đầu', async () => {
    const id = await mk()
    let at = now
    for (const [i, min] of [2, 15, 30, 60, 60].entries()) {
      const r = await park(id, at)
      expect(r).toMatchObject({ parked: true, retryAt: new Date(at.getTime() + min * 60_000), expiresAt: new Date(now.getTime() + OUTAGE_PARK_TTL_MS) })
      expect(await get(id)).toMatchObject({ status: 'parked', parkReason: 'model_outage', outageSince: now, outageAttempts: i + 1, parkExpiresAt: null })
      await running(id)
      at = r.retryAt
    }
    expect(OUTAGE_DELAYS_MS).toHaveLength(4)
    expect(await park(id, new Date(now.getTime() + OUTAGE_PARK_TTL_MS))).toMatchObject({ parked: false, expired: true })
    expect((await get(id)).status).toBe('running')
  })

  it('còn thẻ duyệt mở hay đã kết thúc thì không đỗ', async () => {
    expect((await park(await mk('cancelled'))).parked).toBe(false)
    const id = await mk()
    await recordDecision(tx(), master, { spaceId: 's1', botId: 'b1', runId: id, toolCallId: `mo-ask-${k}`, tool: 'shell', summary: 'x', verdict: 'ask', source: 'mode' })
    expect((await park(id)).parked).toBe(false)
  })

  it('không phải lượt chờ duyệt: tin mới không đụng, Dừng huỷ, các đường nối lại và gửi lại lời gốc không thấy', async () => {
    const id = await mk()
    await park(id)
    expect(await sys.transaction((x) => dropParkedRuns(x, { threadId: 'th1', botId: 'b1', reasons: ['approval'] }))).not.toContainEqual(expect.objectContaining({ runId: id }))
    expect(await sys.transaction((x) => advanceParkedRun(x, id, now))).toBe('pending')
    expect(await sys.transaction((x) => resumableRuns(x))).not.toContain(id)
    expect((await sys.select({ id: schema.run.id }).from(schema.run).where(neverParked())).map((r) => r.id)).not.toContain(id)
    expect((await get(id)).status).toBe('parked')
    expect((await sys.transaction((x) => dropParkedRuns(x, { threadId: 'th1', botId: 'b1', reasons: ['approval', 'budget', 'model_outage'] }))).map((r) => r.runId)).toContain(id)
    expect(await get(id)).toMatchObject({ status: 'cancelled', endReason: null })
  })
})
