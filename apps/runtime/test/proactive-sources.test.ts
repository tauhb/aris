import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, createRoutine, newWrappedSpaceKey, runMigrations, schema, upsertOpenWork, writeMemory, type Db } from '@aris/db'
import { capSources, gatherSources, SOURCE_DAYS } from '../src/proactive/sources.ts'
import type { Source } from '../src/proactive/verify.ts'

const master = randomBytes(32)
const NOW = new Date('2026-11-27T01:00:00Z')
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000)
let t: TestDatabase, db: Db, end: () => Promise<void>
let routineId = ''

const book = (p: { spaceId: string; scope: 'bot' | 'shared'; botId?: string; userId?: string }, items: Array<{ id: string; text: string }>) =>
  db.transaction((tx) => writeMemory(tx, master, { ...p, by: 'user:u1', keepMeta: true, change: () => items.map((i) => ({ ...i, by: 'user:u1', at: '2026-11-20T00:00:00.000Z' })) }))
const say = async (threadId: string, role: 'user' | 'bot', text: string, at: Date) => {
  const m = await appendMessage(db as never, master, { threadId, role, blocks: [{ type: 'text', text }] })
  await db.update(schema.message).set({ createdAt: at }).where(eq(schema.message.id, m.id))
  return m.id
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'S2', ownerId: 'u2' }])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u2', name: 'Bảo' }])
  await book({ spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1' }, [{ id: 'm1', text: 'Khách An thích gọi buổi sáng' }, { id: 'm2', text: 'Chốt sổ cuối tháng vào ngày 28' }])
  await book({ spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u2' }, [{ id: 'x1', text: 'Sổ riêng của u2 không được lộ' }])
  await book({ spaceId: 's1', scope: 'shared' }, [{ id: 'c1', text: 'Quy trình hoàn tiền chung của s1' }])
  await book({ spaceId: 's2', scope: 'shared' }, [{ id: 'c2', text: 'Bí mật chung của s2' }])
  await db.transaction(async (tx) => {
    await upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', title: 'Gửi báo giá cho An', note: 'hẹn thứ sáu' })
    await upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u2', title: 'Việc của u2' })
    const r = await createRoutine(tx, master, {
      spaceId: 's1', botId: 'b1', name: 'Nhắc đối soát', instruction: 'đối soát', createdBy: 'user:u1', now: NOW,
      trigger: { kind: 'schedule', every: 'day', at: '08:00' },
    })
    routineId = r.id
    await createRoutine(tx, master, {
      spaceId: 's1', botId: 'b1', name: 'Routine của u2', instruction: 'x', createdBy: 'user:u2', now: NOW,
      trigger: { kind: 'schedule', every: 'day', at: '08:00' },
    })
  })
  await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId, scheduledFor: ago(1), status: 'failed', trigger: 'schedule', note: 'Hết hạn đăng nhập ngân hàng', createdAt: ago(1) })
  const [th] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' }).returning()
  await say(th!.id, 'user', 'Nhờ bạn nhắc tôi gọi lại khách An', ago(3))
  await say(th!.id, 'bot', 'Khoá thử sk-abcdefghijklmnopqrstuvwx đừng lộ', ago(2))
  await say(th!.id, 'user', 'Tin cũ mười ngày trước', ago(10))
  const [th2] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2', kind: 'bot' }).returning()
  await say(th2!.id, 'user', 'Tin riêng của u2', ago(1))
})
afterAll(async () => { await end(); await t?.drop() })

test('gatherSources: chỉ nguồn của u1, đã che bí mật, bot chỉ trong space u1', async () => {
  const g = await gatherSources(db, master, { orgId: 'o1', userId: 'u1', now: NOW, redact: (x) => x.replace(/Khoá thử/g, 'Khoá') })
  expect(g.bots).toEqual([{ id: 'b1', spaceId: 's1', name: 'Tín' }])
  const all = g.sources.map((s) => s.text).join('\n')
  expect(all).not.toMatch(/u2|s2/)
  const mem = g.sources.filter((s) => s.kind === 'memory')
  expect(mem.map((s) => s.text).sort()).toEqual(['Chốt sổ cuối tháng vào ngày 28', 'Khách An thích gọi buổi sáng', 'Quy trình hoàn tiền chung của s1'])
  for (const s of mem) expect(s.sourceId).toMatch(/^[^:]+:[a-z0-9]{2,12}$/)
  expect(mem.find((s) => s.botId === null)).toMatchObject({ spaceId: 's1', label: 'Trí nhớ chung' })
  const work = g.sources.filter((s) => s.kind === 'open_work')
  expect(work).toHaveLength(1)
  expect(work[0]!.text).toBe('Gửi báo giá cho An\nhẹn thứ sáu')
  const msgs = g.sources.filter((s) => s.kind === 'message')
  expect(msgs).toHaveLength(2)
  expect(all).not.toContain('Tin cũ mười ngày')
  expect(all).not.toContain('sk-')
  expect(all).toContain('[khoá bị che')
  const routines = g.sources.filter((s) => s.kind === 'routine')
  expect(routines).toHaveLength(1)
  expect(routines[0]!.text).toContain('Nhắc đối soát')
  expect(routines[0]!.text).toContain('failed: Hết hạn đăng nhập ngân hàng')
  expect(SOURCE_DAYS).toBe(7)
})

test('gatherSources: người không có bot thì không có nguồn', async () => {
  const g = await gatherSources(db, master, { orgId: 'o1', userId: 'nobody', now: NOW, redact: (x) => x })
  expect(g).toEqual({ sources: [], bots: [] })
})

const mk = (kind: Source['kind'], id: string, text: string, at: string): Source => ({ kind, sourceId: id, botId: 'b1', spaceId: 's1', label: id, text, link: null, at })

test('capSources: thứ tự ưu tiên, mới nhất trước, trần ký tự', () => {
  const src = [
    mk('message', 'm-old', 'a', '2026-11-20T00:00:00Z'), mk('message', 'm-new', 'a', '2026-11-26T00:00:00Z'),
    mk('memory', 'mem', 'a', '2026-11-01T00:00:00Z'), mk('routine', 'r-ok', 'ok\n2026 done', '2026-11-25T00:00:00Z'),
    mk('routine', 'r-bad', 'x\n2026 failed: lỗi', '2026-11-01T00:00:00Z'), mk('open_work', 'w', 'a', '2026-11-01T00:00:00Z'),
  ]
  expect(capSources(src).map((s) => s.sourceId)).toEqual(['w', 'r-bad', 'mem', 'r-ok', 'm-new', 'm-old'])
  const tight = capSources(src, 3 * 81)
  expect(tight.map((s) => s.sourceId)).toEqual(['w', 'r-bad'])
  expect(tight.reduce((n, s) => n + s.text.length + 80, 0)).toBeLessThanOrEqual(3 * 81)
  expect(tight[0]!.sourceId).toBe('w')
})
