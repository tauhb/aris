import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { createDb, newWrappedSpaceKey, pendingRunPrompts, runMigrations, saveRunPrompt, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const master = randomBytes(32)
const later = () => new Date(Date.now() + 60_000)
const as = (userId: string, orgId = 'o1') => ({ userId, orgId })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  const a = createDb(t.appUrl); app = a.db; ends.push(() => a.pool.end())
  await sys.insert(schema.user).values(['u1', 'u2', 'u3'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  // u1, u2 cùng space s1; u3 chỉ ở s2.
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values(['s1', 's2'].map((id) => ({ spaceId: id, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.run) })

const newRun = (id: string, threadId: string, over: Partial<typeof schema.run.$inferInsert> = {}) => sys.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', ...over })
const save = (who: { userId: string; orgId: string }, runId: string, text = 'bí mật') => withTenant(app, who, (tx) => saveRunPrompt(tx, master, { runId, spaceId: 's1', prompt: { text } }))
/** Gọi thẳng hàm với payload tuỳ ý, như người gọi tự viết SQL. */
const raw = (who: { userId: string; orgId: string }, runId: string) => withTenant(app, who, (tx) => tx.execute(sql`select aris_save_run_prompt(${`x-${Math.random()}`}, ${runId}, 'giả')`))
const stored = () => sys.select().from(schema.runPrompt)

it('chủ bot và người có thread riêng ghi được lời nhắn của mình; nội dung mã hoá, đọc lại đúng thứ tự', async () => {
  await newRun('r1', 'th1'); await newRun('r2', 'th2')
  await save(as('u1'), 'r1', 'một'); await save(as('u1'), 'r1', 'hai'); await save(as('u2'), 'r2', 'ba')
  // Bản mã là base64: dò chữ ngắn như "ba" trúng ngẫu nhiên, nên dò chữ gốc của JSON.
  expect((await stored()).every((r) => !/"text"|một/.test(r.payload))).toBe(true)
  const out = await sys.transaction((tx) => pendingRunPrompts(tx, master, later()))
  expect(out.map((r) => [r.runId, r.prompts.map((p) => p.text)])).toEqual([['r1', ['một', 'hai']], ['r2', ['ba']]])
})

it('không ghi được vào lượt của người khác: cùng space, khác space, khác tổ chức', async () => {
  await newRun('r1', 'th1'); await newRun('r2', 'th2')
  for (const [who, runId] of [[as('u2'), 'r1'], [as('u1'), 'r2'], [as('u3'), 'r1'], [as('u3'), 'r2'], [as('u1', 'o2'), 'r1']] as const) await raw(who, runId)
  expect(await stored()).toEqual([])
})

it('lượt đã bắt đầu hay đã kết thúc thì không ghi', async () => {
  await newRun('r1', 'th1', { status: 'running', startedAt: new Date() }); await newRun('r3', 'th1', { status: 'cancelled' })
  await save(as('u1'), 'r1'); await save(as('u1'), 'r3')
  expect(await stored()).toEqual([])
})

it('aris_app không đọc, ghi hay xoá thẳng được bảng; PUBLIC không gọi được hàm', async () => {
  await newRun('r1', 'th1'); await save(as('u1'), 'r1')
  for (const q of [sql`select * from run_prompt`, sql`delete from run_prompt`, sql`update run_prompt set payload = 'x'`, sql`insert into run_prompt (org_id, space_id, run_id, seq, payload) values ('o1','s1','r1',9,'x')`]) {
    await expect(withTenant(app, as('u1'), (tx) => tx.execute(q))).rejects.toThrow()
  }
  const f = await sys.execute<{ acl: string; cfg: string[] }>(sql`select proacl::text as acl, proconfig as cfg from pg_proc where proname = 'aris_save_run_prompt'`)
  expect(f.rows[0]!.acl).not.toMatch(/[{,]=X/)
  expect(f.rows[0]!.cfg).toEqual(['search_path=public, pg_temp'])
})

it('một lời nhắn hỏng chỉ làm mất chính nó, lượt của người khác vẫn đọc được', async () => {
  await newRun('r1', 'th1'); await newRun('r2', 'th2')
  await raw(as('u1'), 'r1'); await save(as('u2'), 'r2', 'còn nguyên')
  const out = await sys.transaction((tx) => pendingRunPrompts(tx, master, later()))
  expect(out.map((r) => [r.runId, r.prompts.map((p) => p.text)])).toEqual([['r1', []], ['r2', ['còn nguyên']]])
  await sys.delete(schema.run).where(eq(schema.run.id, 'r1'))
})

it('lượt chờ ở thread việc nền cũng được trả lại sau khi runtime khởi động lại', async () => {
  await sys.insert(schema.thread).values({ id: 'th-work', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2', kind: 'work' })
  await newRun('rw', 'th-work', { status: 'waiting' }); await save(as('u2'), 'rw', 'việc nền')
  const out = await sys.transaction((tx) => pendingRunPrompts(tx, master, later()))
  expect(out.map((r) => [r.runId, r.prompts.map((p) => p.text)])).toEqual([['rw', ['việc nền']]])
})

it('lượt chờ ở thread mật cũng được trả lại sau khi runtime khởi động lại', async () => {
  await sys.insert(schema.thread).values({ id: 'th-sealed', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2', kind: 'sealed' })
  await newRun('rm', 'th-sealed', { status: 'waiting' }); await save(as('u2'), 'rm', 'chuyện mật')
  const out = await sys.transaction((tx) => pendingRunPrompts(tx, master, later()))
  expect(out.map((r) => [r.runId, r.prompts.map((p) => p.text)])).toEqual([['rm', ['chuyện mật']]])
})
