import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, readDecision, runMigrations, schema, type Db } from '@aris/db'
import { Gate } from '../src/approvals/gate.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const posted: Array<Record<string, any>> = []
const updated: Array<Record<string, any>> = []
const projector = { postCard: async (_b: string, _r: string | undefined, c: Record<string, unknown>) => { posted.push(c); return `m${posted.length}` }, updateCard: async (_m: string, c: Record<string, unknown>) => { updated.push(c) } }
let gate: Gate, seq = 0

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'admin' }])
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  gate = new Gate({ db, master, projector })
})
afterAll(async () => { await end(); await t?.drop() })

/** Mở một thẻ ghi tệp; trả id thẻ và kết quả mà bot sẽ nhận. */
async function open(tool = 'write_file', args: Record<string, unknown> = { path: 'a.txt', content: 'x' }) {
  const runId = `r${++seq}`
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const before = posted.length
  const done = gate.check({ botId: 'b1', runId, toolCallId: `tc${seq}`, tool, args })
  await vi.waitFor(() => expect(posted.length).toBe(before + 1))
  return { id: posted.at(-1)!.id as string, done, runId }
}
const answer = (cardId: string, userId: string, decision: 'once' | 'always' | 'deny') => gate.answer({ cardId, userId, decision })
const row = async (id: string) => (await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, id)))[0]!
const rules = () => db.select().from(schema.approvalRule)

describe('một thẻ, một người thắng', () => {
  test('bấm đồng thời "luôn" và "từ chối": đúng một người thắng; người thua không để lại luật', async () => {
    for (let i = 0; i < 6; i++) {
      await db.delete(schema.approvalRule)
      const c = await open('write_file', { path: `p${i}.txt`, content: 'x' })
      const [a, d] = await Promise.allSettled([answer(c.id, 'u1', 'always'), answer(c.id, 'u2', 'deny')])
      expect([a.status, d.status].filter((s) => s === 'fulfilled')).toHaveLength(1)
      const lost = (a.status === 'rejected' ? a : d) as PromiseRejectedResult
      expect(lost.reason.code).toBe('ALREADY_DECIDED')
      const allowed = a.status === 'fulfilled'
      expect((await c.done).verdict).toBe(allowed ? 'allow' : 'deny')
      expect((await row(c.id)).verdict).toBe(allowed ? 'allow' : 'deny')
      expect((await rules()).length).toBe(allowed ? 1 : 0)
    }
  })

  test('bấm lần hai lên thẻ đã xong: ALREADY_DECIDED, không phải ok', async () => {
    const c = await open()
    await answer(c.id, 'u1', 'once')
    await c.done
    await expect(answer(c.id, 'u2', 'deny')).rejects.toMatchObject({ code: 'ALREADY_DECIDED' })
    expect((await row(c.id)).decidedBy).toBe('u1')
  })

  test('hai người gửi nội dung sửa khác nhau: tóm tắt lưu là của người thắng', async () => {
    const edits: string[] = []
    const g = new Gate({ db, master, projector, settings: { summary: async () => 'goc', preview: async () => 'goc', edit: async (_b: string, _s: string, e: string) => { edits.push(e); return `sua:${e}` } } as never })
    const runId = `r${++seq}`
    await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
    const before = posted.length
    const done = g.check({ botId: 'b1', runId, toolCallId: `tc${seq}`, tool: 'update_bot_settings', args: { instructions: 'goc' } })
    await vi.waitFor(() => expect(posted.length).toBe(before + 1))
    const id = posted.at(-1)!.id as string
    const out = await Promise.allSettled(['mot', 'hai'].map((edited, i) => g.answer({ cardId: id, userId: i ? 'u2' : 'u1', decision: 'once', edited })))
    expect(out.filter((o) => o.status === 'fulfilled')).toHaveLength(1)
    const won = out[0]!.status === 'fulfilled' ? 'mot' : 'hai'
    await done
    expect((await db.transaction((tx) => readDecision(tx as never, master, { runId, toolCallId: `tc${seq}` })))!.summary).toBe(`sua:${won}`)
    expect(updated.at(-1)!.summary).toBe(`sua:${won}`)
  })

  test('bấm đồng thời với Dừng: một kết quả, bot nhận đúng theo kết quả đã lưu', async () => {
    for (let i = 0; i < 6; i++) {
      const c = await open('write_file', { path: `s${i}.txt`, content: 'x' })
      const [a] = await Promise.allSettled([answer(c.id, 'u1', 'once'), gate.cancelTools('b1', new Set(['write_file']), 'stopped')])
      const out = await c.done
      const r = await row(c.id)
      expect(out.verdict).toBe(r.verdict)
      expect(a!.status === 'fulfilled').toBe(r.verdict === 'allow')
      expect(updated.at(-1)!.state).toBe(r.verdict === 'allow' ? 'allowed' : 'cancelled')
    }
  })
})
