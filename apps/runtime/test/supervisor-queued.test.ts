// Dừng lúc lượt còn queued: API đã đánh cancelled, runner khởi động xong cũng không được nhận prompt.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { privateSession } from '../src/session-key.ts'
import { internalApp } from '../src/internal-api.ts'

// Runner giả: chỉ cần có pid và dừng được.
vi.mock('../src/runner-process.ts', () => ({
  spawnRunner: () => ({ pid: 4242, stop: async () => {}, logs: () => '', onExit: () => {} }),
}))
const { Supervisor } = await import('../src/supervisor.ts')

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
})
afterAll(async () => { await end(); await t?.drop() })

/** Hub giả: `hello` chỉ tới khi test cho phép; mọi tin gửi xuống runner được ghi lại. */
function fakeHub() {
  const sent: Array<{ type: string }> = []
  let hello!: () => void
  const helloP = new Promise<void>((r) => { hello = r })
  let asked!: () => void
  const helloAsked = new Promise<void>((r) => { asked = r })
  const hub = {
    url: 'ws://fake',
    send: (_scope: string, m: { type: string }) => { sent.push(m); return true },
    waitFor: (_scope: string, pred: (m: { type: string; botId: string }) => boolean) => {
      if (pred({ type: 'hello', botId: 'b1' })) { asked(); return helloP.then(() => ({ type: 'hello' })) }
      return Promise.resolve({ type: 'ensured', botId: 'b1' })
    },
  }
  return { hub, sent, hello, helloAsked }
}

test('lượt queued bị huỷ lúc runner còn đang khởi động: runner sẵn sàng cũng không gửi session.prompt, trạng thái giữ cancelled', async () => {
  await db.insert(schema.run).values({ id: 'rq1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const f = fakeHub()
  const sup = new Supervisor({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-sq-')), gatewayUrl: 'http://gw', idleMs: 60_000, turnTimeoutMs: 60_000,
    hub: f.hub as never, projector: { failRun: async () => {}, failSubagentsOfSpace: async () => {}, isCancelRequested: () => false } as never,
  })
  const sending = sup.prompt({ botId: privateSession('b1'), runId: 'rq1', text: 'xin chào', mode: 'followup' })
  await f.helloAsked
  // Người dùng bấm Dừng: API đánh cancelled khi lượt còn queued.
  await db.update(schema.run).set({ status: 'cancelled', endedAt: new Date() }).where(eq(schema.run.id, 'rq1'))
  f.hello()
  await sending
  expect(f.sent.map((m) => m.type)).not.toContain('session.prompt')
  expect((await db.select().from(schema.run).where(eq(schema.run.id, 'rq1')))[0]?.status).toBe('cancelled')
  await sup.stopAll()
})

test('lượt vẫn queued khi runner sẵn sàng thì gửi session.prompt như cũ', async () => {
  await db.insert(schema.run).values({ id: 'rq2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const f = fakeHub()
  const sup = new Supervisor({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-sq-')), gatewayUrl: 'http://gw', idleMs: 60_000, turnTimeoutMs: 60_000,
    hub: f.hub as never, projector: { failRun: async () => {}, failSubagentsOfSpace: async () => {}, isCancelRequested: () => false } as never,
  })
  const sending = sup.prompt({ botId: privateSession('b1'), runId: 'rq2', text: 'xin chào', mode: 'followup' })
  await f.helloAsked
  f.hello()
  await sending
  expect(f.sent.map((m) => m.type)).toContain('session.prompt')
  await sup.stopAll()
})

/** Phiên đang bận một lượt chạy: lượt `queue` nằm lại trong hàng, đọc được thứ tự. */
async function busySession(prefix: string) {
  await db.update(schema.run).set({ status: 'completed' })
  const row = (id: string, status = 'waiting') => db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status })
  await row(`${prefix}-busy`, 'running')
  const f = fakeHub()
  const sup = new Supervisor({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-sq-')), gatewayUrl: 'http://gw', idleMs: 60_000, turnTimeoutMs: 60_000,
    hub: f.hub as never, projector: { failRun: async () => {}, failSubagentsOfSpace: async () => {}, isCancelRequested: () => false } as never,
  })
  const session = privateSession('b1')
  const queue = (runId: string) => ({ botId: session, runId, text: runId, mode: 'queue' as const })
  const queued = () => (sup as unknown as { waiting: Map<string, Array<{ runId: string }>> }).waiting.get(session)?.map((x) => x.runId) ?? []
  /** Lần đọc trạng thái đầu tiên chậm (hay hỏng), như DB trả lời không theo thứ tự hỏi. */
  const slowFirst = (fail = false) => {
    const inner = sup as unknown as { runEnded(runId: string): Promise<boolean> }
    const real = inner.runEnded.bind(sup)
    vi.spyOn(inner, 'runEnded').mockImplementationOnce(async (id) => { await new Promise((r) => setTimeout(r, 200)); if (fail) throw new Error('mất DB'); return real(id) })
  }
  return { sup, row, queue, queued, slowFirst }
}

test('tin tới trong lúc khởi động xếp hàng theo thứ tự tới, kể cả khi lần đọc DB của tin đầu chậm', async () => {
  const s = await busySession('boot')
  const ids = ['boot-1', 'boot-2', 'boot-3']
  for (const id of ids) await s.row(id)
  s.slowFirst()
  const sending = ids.map((id) => s.sup.promptFromApi(s.queue(id)))
  s.sup.requeue([])
  await Promise.all(sending)
  expect(s.queued()).toEqual(ids)
  await s.sup.stopAll()
})

test('nhiều lần gọi cùng một nhịp: hàng giữ đúng thứ tự gọi', async () => {
  const s = await busySession('tick')
  s.sup.requeue([])
  const ids: string[] = []
  for (let i = 0; i < 60; i++) { ids.push(`tick-${i}`); await s.row(`tick-${i}`) }
  const swapped: number[] = []
  for (let i = 0; i < 60; i += 3) {
    const batch = ids.slice(i, i + 3)
    await Promise.all(batch.map((id) => s.sup.promptFromApi(s.queue(id))))
    if (s.queued().slice(i).join() !== batch.join()) swapped.push(i)
  }
  expect(swapped).toEqual([])
  await s.sup.stopAll()
}, 30_000)

test('tin tới trước hỏng giữa chừng: tin sau vẫn vào hàng', async () => {
  const s = await busySession('loi')
  s.sup.requeue([])
  await s.row('loi-1'); await s.row('loi-2')
  s.slowFirst(true)
  const first = s.sup.promptFromApi(s.queue('loi-1')), second = s.sup.promptFromApi(s.queue('loi-2'))
  await expect(first).rejects.toThrow('mất DB')
  await second
  expect(s.queued()).toEqual(['loi-2'])
  await s.sup.stopAll()
})

test('lệnh giao `queue` còn đang xét giữ việc nền: tin tới sau không chen lên trước', async () => {
  const s = await busySession('hold')
  s.sup.requeue([])
  await s.row('hold-1'); await s.row('hold-2')
  const app = internalApp(s.sup, 'bi-mat', { holdPrompt: async (p) => { if (p.runId === 'hold-1') await new Promise((r) => setTimeout(r, 200)); return false } })
  for (const id of ['hold-1', 'hold-2']) await app.request('/internal/prompt', { method: 'POST', headers: { 'x-aris-internal': 'bi-mat' }, body: JSON.stringify(s.queue(id)) })
  await vi.waitFor(() => expect(s.queued()).toHaveLength(2))
  expect(s.queued()).toEqual(['hold-1', 'hold-2'])
  await s.sup.stopAll()
})
