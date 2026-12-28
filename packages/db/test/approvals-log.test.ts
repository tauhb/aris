import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listDecisions, newWrappedSpaceKey, pruneDecisions, recordDecision, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const base = Date.parse('2026-11-10T08:00:00.000Z')
const ids: string[] = []

/** Ghi một quyết định rồi đặt giờ tạo; i lớn hơn là mới hơn. */
async function add(i: number, o: { bot?: string; verdict?: 'allow' | 'deny' | 'ask'; reason?: string | null; decidedBy?: string | null; at?: number; space?: string } = {}) {
  const space = o.space ?? 's1'
  const { id } = await sys.transaction((tx) => recordDecision(tx, master, {
    spaceId: space, botId: o.bot ?? 'b1', runId: space === 's1' ? 'r1' : 'r2', toolCallId: `call-${i}`, tool: 'shell', summary: `lệnh số ${i}`,
    verdict: o.verdict ?? 'allow', source: o.decidedBy ? 'user' : 'rule', reason: o.reason === undefined ? `lý do ${i}` : o.reason, decidedBy: o.decidedBy ?? null,
  }))
  await sys.update(schema.approvalDecision).set({ createdAt: new Date(o.at ?? base + i * 60_000) }).where(eq(schema.approvalDecision.id, id))
  return id
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Minh Anh', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Một', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Hai', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', mascot: 'lam' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Na' },
    { id: 'b3', orgId: 'o1', spaceId: 's2', ownerId: 'u2', name: 'Khác' },
  ])
  await sys.insert(schema.thread).values([{ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 't2', orgId: 'o1', spaceId: 's2', botId: 'b3' }])
  await sys.insert(schema.run).values([{ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1' }, { id: 'r2', orgId: 'o1', spaceId: 's2', threadId: 't2', botId: 'b3' }])
  ids.push(await add(1))
  ids.push(await add(2, { bot: 'b2', verdict: 'deny' }))
  ids.push(await add(3, { verdict: 'allow', decidedBy: 'u1' }))
  ids.push(await add(4, { verdict: 'ask', reason: null }))
  // Hai dòng cùng một mili giây, khác micro giây: phân trang vẫn không trùng, không sót.
  ids.push(await add(5, { at: base + 5 * 60_000 }))
  ids.push(await add(6, { at: base + 5 * 60_000 }))
  await sys.execute(`update approval_decision set created_at = created_at + interval '300 microseconds' where id = '${ids[5]}'`)
  ids.push(await add(7))
  await add(8, { space: 's2', bot: 'b3' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const list = (p: Partial<Parameters<typeof listDecisions>[2]> = {}) => withTenant(app, u1, (tx) => listDecisions(tx, master, { spaceId: 's1', limit: 50, ...p }))

test('listDecisions trả mới nhất trước, giải mã summary và reason, kèm tên bot, linh vật và người duyệt', async () => {
  const rows = await list()
  expect(rows).toHaveLength(7)
  expect(rows[0]).toMatchObject({ id: ids[6], summary: 'lệnh số 7', reason: 'lý do 7', botName: 'Aris', botMascot: 'lam', decidedByName: null, spaceId: 's1' })
  expect(rows.map((r) => r.summary).slice(3)).toEqual(['lệnh số 4', 'lệnh số 3', 'lệnh số 2', 'lệnh số 1'])
  expect(rows.find((r) => r.summary === 'lệnh số 3')).toMatchObject({ decidedBy: 'u1', decidedByName: 'Minh Anh', source: 'user' })
  expect(rows.find((r) => r.summary === 'lệnh số 2')).toMatchObject({ botName: 'Na', botMascot: 'aris', verdict: 'deny' })
  expect(rows.find((r) => r.summary === 'lệnh số 4')!.reason).toBeNull()
})

test('listDecisions lọc botIds và verdict', async () => {
  expect((await list({ botIds: ['b2'] })).map((r) => r.summary)).toEqual(['lệnh số 2'])
  expect((await list({ verdict: 'ask' })).map((r) => r.summary)).toEqual(['lệnh số 4'])
  expect((await list({ botIds: ['b1'], verdict: 'deny' }))).toEqual([])
  expect((await list({ botIds: ['b3'] }))).toEqual([])
})

test('listDecisions: before phân trang không trùng, không sót, kể cả hai dòng cùng mili giây', async () => {
  const all = (await list()).map((r) => r.id)
  const seen: string[] = []
  let before: { at: string; id: string } | undefined
  for (;;) {
    const page = await list({ limit: 2, before })
    if (!page.length) break
    seen.push(...page.map((r) => r.id))
    const last = page.at(-1)!
    before = { at: last.cursorAt, id: last.id }
  }
  expect(seen).toEqual(all)
})

test('listDecisions: giải mã lỗi hiện "Không đọc được nội dung", summary và reason riêng nhau, dòng khác vẫn đúng', async () => {
  await sys.update(schema.approvalDecision).set({ summary: 'hỏng' }).where(eq(schema.approvalDecision.id, ids[0]!))
  await sys.update(schema.approvalDecision).set({ reason: 'hỏng' }).where(eq(schema.approvalDecision.id, ids[2]!))
  const rows = await list()
  expect(rows.find((r) => r.id === ids[0])).toMatchObject({ summary: 'Không đọc được nội dung', reason: 'lý do 1' })
  expect(rows.find((r) => r.id === ids[2])).toMatchObject({ summary: 'lệnh số 3', reason: 'Không đọc được nội dung' })
  expect(rows.find((r) => r.id === ids[1])).toMatchObject({ summary: 'lệnh số 2', reason: 'lý do 2' })
})

test('listDecisions: cursorAt giữ micro giây; trang sau đi theo chỉ mục approval_decision_space_time_idx', async () => {
  const rows = await list()
  expect(rows.find((r) => r.id === ids[5])!.cursorAt).toMatch(/\.000300Z$/)
  // Bảng nhỏ thì planner chọn quét tuần tự: tắt nó để xem truy vấn có đi được bằng chỉ mục không.
  const plan = await sys.transaction(async (tx) => {
    await tx.execute('set local enable_seqscan = off')
    const r = await tx.execute(`explain select id from approval_decision where space_id = 's1' and bot_id in ('b1', 'b2') and created_at <= '2026-11-10T08:05:00.000300Z'::timestamptz
      and (created_at, id) < ('2026-11-10T08:05:00.000300Z'::timestamptz, 'x') order by created_at desc, id desc limit 51`)
    return r.rows.map((x) => String((x as Record<string, unknown>)['QUERY PLAN'])).join('\n')
  })
  expect(plan).toContain('approval_decision_space_time_idx')
})

test('listDecisions không đọc được space khác, kể cả khi truyền spaceId của space đó', async () => {
  expect(await withTenant(app, u1, (tx) => listDecisions(tx, master, { spaceId: 's2', limit: 50 }))).toEqual([])
})

test('pruneDecisions xoá đúng dòng cũ hơn mốc', async () => {
  const n = await pruneDecisions(sys, new Date(base + 3 * 60_000))
  expect(n).toBe(2)
  const rows = await list()
  expect(rows.map((r) => r.summary)).not.toContain('lệnh số 2')
  expect(rows.map((r) => r.summary)).toContain('lệnh số 3')
  expect(rows).toHaveLength(5)
})
