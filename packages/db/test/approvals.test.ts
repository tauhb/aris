import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, effectiveMode, listRules, MODE_ORDER, newWrappedSpaceKey, recordDecision, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Một', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Hai', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Na' }])
  await sys.insert(schema.thread).values({ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await sys.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('effectiveMode lấy mức chặt hơn giữa bot và space', () => {
  expect(MODE_ORDER).toEqual({ ask: 3, risky: 2, auto: 1, never: 0 })
  const modes = ['ask', 'risky', 'auto', 'never'] as const
  // Hàng là mức bot, cột là mức tối thiểu của space, theo thứ tự ask, risky, auto, never.
  const want = [
    ['ask', 'ask', 'ask', 'ask'],
    ['ask', 'risky', 'risky', 'risky'],
    ['ask', 'risky', 'auto', 'auto'],
    ['ask', 'risky', 'auto', 'never'],
  ]
  expect(modes.map((a) => modes.map((b) => effectiveMode(a, b)))).toEqual(want)
  expect(effectiveMode('never', 'ask')).toBe('ask')
  expect(effectiveMode('ask', 'never')).toBe('ask')
  expect(effectiveMode('never', 'auto')).toBe('auto')
  expect(effectiveMode('auto', 'never')).toBe('auto')
  expect(effectiveMode('never', 'never')).toBe('never')
})

test('bot mới mặc định Ask, run mới chưa nhiễm', async () => {
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b!.approvalMode).toBe('ask')
  const [r] = await sys.select().from(schema.run).where(eq(schema.run.id, 'r1'))
  expect(r!.tainted).toBe(false)
  expect(r!.taintSource).toBeNull()
})

test('listRules trả luật của bot và của cả space, không lấy luật bot khác', async () => {
  await sys.insert(schema.approvalRule).values([
    { orgId: 'o1', spaceId: 's1', botId: 'b1', effect: 'allow', tool: 'shell', pattern: 'git status*', createdBy: 'u1' },
    { orgId: 'o1', spaceId: 's1', botId: null, effect: 'block', tool: '*', pattern: null, createdBy: 'u1' },
    { orgId: 'o1', spaceId: 's1', botId: 'b2', effect: 'allow', tool: 'write_file', createdBy: 'u1' },
  ])
  const rules = await withTenant(app, u1, (tx) => listRules(tx, { spaceId: 's1', botId: 'b1' }))
  expect(rules.map((r) => [r.effect, r.tool, r.pattern, r.botId]).sort()).toEqual([['allow', 'shell', 'git status*', 'b1'], ['block', '*', null, null]])
})

test('recordDecision idempotent theo (runId, toolCallId); summary và reason được mã hoá', async () => {
  const d = { spaceId: 's1', botId: 'b1', runId: 'r1', toolCallId: 'call-1', tool: 'shell', summary: 'rm -rf data', verdict: 'ask' as const, source: 'mode' as const, reason: 'Chế độ Hỏi' }
  const first = await withTenant(app, u1, (tx) => recordDecision(tx, master, d))
  expect(first.existing).toBeUndefined()
  const again = await withTenant(app, u1, (tx) => recordDecision(tx, master, { ...d, verdict: 'allow', source: 'rule', summary: 'khác' }))
  expect(again.id).toBe(first.id)
  expect(again.existing).toMatchObject({ id: first.id, verdict: 'ask', source: 'mode', summary: 'rm -rf data', reason: 'Chế độ Hỏi', tool: 'shell' })
  const rows = await sys.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, 'r1'))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.summary).not.toContain('rm -rf')
  expect(rows[0]!.reason).not.toContain('Hỏi')
  const other = await withTenant(app, u1, (tx) => recordDecision(tx, master, { ...d, toolCallId: 'call-2', reason: undefined }))
  expect(other.id).not.toBe(first.id)
  expect(other.existing).toBeUndefined()
})

test('RLS: space khác không đọc được luật, quyết định, chính sách space', async () => {
  await sys.insert(schema.spaceApprovalPolicy).values({ spaceId: 's1', orgId: 'o1', minMode: 'ask' })
  const [p] = await sys.select().from(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, 's1'))
  expect(p!.minMode).toBe('ask')
  for (const tbl of [schema.approvalRule, schema.approvalDecision, schema.spaceApprovalPolicy]) {
    expect((await withTenant(app, u1, (tx) => tx.select().from(tbl))).length).toBeGreaterThan(0)
    expect(await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => tx.select().from(tbl))).toEqual([])
  }
  expect(await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => listRules(tx, { spaceId: 's1', botId: 'b1' }))).toEqual([])
})
