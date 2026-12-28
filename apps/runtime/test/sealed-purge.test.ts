// GĐ 3 đợt 4: thứ tự xoá một cuộc mật và vòng quét, supervisor giả, DB thật.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { purgeSealed, sweepSealed, type SealedPurgeDeps } from '../src/sealed/purge.ts'

const DAY = 86_400_000
let t: TestDatabase, db: Db, end: () => Promise<void>, dataDir: string
const calls: string[] = []
let quiet = true, closes = true, stops = true
let onCancel: () => Promise<void> = async () => {}

const supervisor: SealedPurgeDeps['supervisor'] = {
  dropQueue: (s) => { calls.push(`dropQueue ${s}`); return 0 },
  cancel: async (s, o) => { calls.push(`cancel ${s} ${o?.stop}`); if (!stops) throw new Error('runner mất'); await onCancel(); return { liveSubagents: 0, failedStale: 0 } },
  whenNoTurn: async () => { calls.push('whenNoTurn'); return quiet },
  closeSession: async () => { calls.push('closeSession'); return closes },
  markSearchIndex: (s) => { calls.push(`mark ${s}`) },
  forgetSearchIndex: async (s, id) => { calls.push(`forget ${s} ${id ?? ''}`.trim()) },
}
const master = randomBytes(32)
const deps = () => ({ db, master, supervisor, dataDir })
const dir = (name: string) => join(dataDir, 'runners', 's1', 'dsh-home', 'sessions', '--ws--', name)
const threads = async () => (await db.select({ id: schema.thread.id }).from(schema.thread)).map((x) => x.id).sort()
const mk = async (id: string, userId: string, ageDays = 0) => {
  await db.insert(schema.thread).values({ id, orgId: 'o1', spaceId: 's1', botId: 'b1', userId, kind: 'sealed', createdAt: new Date(Date.now() - ageDays * DAY) })
  mkdirSync(dir(`bot-b1~002B${id}~00231`), { recursive: true })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => {
  await db.delete(schema.thread)
  dataDir = mkdtempSync(join(tmpdir(), 'aris-sealed-'))
  calls.length = 0; quiet = true; closes = true; stops = true; onCancel = async () => {}
  return () => rmSync(dataDir, { recursive: true, force: true })
})

test('dừng phiên và đóng xong mới xoá dòng DB, thư mục, rồi chỉ mục; chủ bot cũng dùng khoá <bot>+<thread>', async () => {
  await mk('tm', 'u1')
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', userId: 'u1', status: 'waiting' })
  expect(await purgeSealed(deps(), 'tm')).toBe('deleted')
  expect(calls).toEqual(['dropQueue b1+tm', 'cancel b1+tm true', 'whenNoTurn', 'closeSession', 'mark s1', 'forget s1 bot-b1+tm#1'])
  expect(await threads()).toEqual([])
  expect(existsSync(dir('bot-b1~002Btm~00231'))).toBe(false)
})

test('còn lượt, không đóng được phiên, hay không dừng được: không xoá gì, không báo đã xoá', async () => {
  await mk('tm', 'u1')
  quiet = false
  expect(await purgeSealed(deps(), 'tm')).toBe('busy')
  quiet = true; closes = false
  expect(await purgeSealed(deps(), 'tm')).toBe('busy')
  closes = true; stops = false
  await expect(purgeSealed(deps(), 'tm')).rejects.toThrow()
  expect(await threads()).toEqual(['tm'])
  expect(existsSync(dir('bot-b1~002Btm~00231'))).toBe(true)
})

test('tin tới giữa lúc xoá: busy, lượt mới không bị huỷ hộ', async () => {
  await mk('tm', 'u1')
  onCancel = async () => { await db.insert(schema.run).values({ id: 'r-moi', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', userId: 'u1' }) }
  expect(await purgeSealed(deps(), 'tm')).toBe('busy')
  expect((await db.select().from(schema.run).where(eq(schema.run.id, 'r-moi')))[0]!.status).toBe('queued')
})

test('thread loại khác hay không còn: not_found, không đụng phiên', async () => {
  await db.insert(schema.thread).values({ id: 'th', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
  expect(await purgeSealed(deps(), 'th')).toBe('not_found')
  expect(await purgeSealed(deps(), 'khong-co')).toBe('not_found')
  expect(calls).toEqual([])
})

test('vòng quét: xoá cuộc quá 60 ngày và thư mục mồ côi; cuộc còn hạn giữ nguyên; một cuộc lỗi không chặn cuộc khác', async () => {
  await mk('cu1', 'u1', 61)
  await mk('cu2', 'u2', 90)
  mkdirSync(dir('bot-b1~002Bmo~00231'), { recursive: true })
  let n = 0
  onCancel = async () => { if (n++ === 0) throw new Error('lỗi một cuộc') }
  expect(await sweepSealed(deps())).toEqual({ purged: 1, failed: 1, orphans: 1 })
  expect(await threads()).toHaveLength(1)
  expect(existsSync(dir('bot-b1~002Bmo~00231'))).toBe(false)
  expect(calls).toContain('forget s1')
  await db.delete(schema.thread)
  await mk('moi', 'u1', 59)
  expect((await sweepSealed(deps())).purged).toBe(0)
  expect(await threads()).toEqual(['moi'])
  expect(existsSync(dir('bot-b1~002Bmoi~00231'))).toBe(true)
})

test('truy vấn DB lỗi thì bỏ cả vòng, không coi là không còn thread nào', async () => {
  await mk('tm', 'u1', 90)
  mkdirSync(dir('bot-b1~002Bmo~00231'), { recursive: true })
  await expect(sweepSealed({ ...deps(), db: { transaction: async () => { throw new Error('DB hỏng') } } as unknown as Db })).rejects.toThrow()
  expect(existsSync(dir('bot-b1~002Bmo~00231'))).toBe(true)
  expect(await threads()).toEqual(['tm'])
})

test('lượt còn chờ runner bị huỷ trước khi chờ hết lượt, để tin không còn được gửi đi', async () => {
  await mk('tm', 'u1')
  await db.insert(schema.run).values({ id: 'r-cho', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', userId: 'u1' })
  let seen: string | undefined
  const whenNoTurn = async () => { seen = (await db.select().from(schema.run).where(eq(schema.run.id, 'r-cho')))[0]!.status; return true }
  expect(await purgeSealed({ ...deps(), supervisor: { ...supervisor, whenNoTurn } }, 'tm')).toBe('deleted')
  expect(seen).toBe('cancelled')
})

test('xoá trả busy: lượt đã huỷ có sự kiện run.cancelled', async () => {
  await mk('tm', 'u1')
  await db.insert(schema.run).values({ id: 'r-huy', orgId: 'o1', spaceId: 's1', threadId: 'tm', botId: 'b1', userId: 'u1' })
  quiet = false
  expect(await purgeSealed(deps(), 'tm')).toBe('busy')
  expect((await db.select().from(schema.event).where(eq(schema.event.threadId, 'tm'))).map((e) => e.runId)).toEqual(['r-huy'])
})
