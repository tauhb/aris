import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createWorkThread, createDb, listComputerEvents, newWrappedSpaceKey, runMigrations, saveTeachDraft, schema, type Db } from '@aris/db'
import { Activity } from '../src/computers/activity.ts'
import { Leases } from '../src/computers/lease.ts'
import { Teach, type TeachStep } from '../src/computers/teach.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Minh Anh', email: 'u1@x.vn' }, { id: 'u2', name: 'Lan', email: 'u2@x.vn' }, { id: 'u3', name: 'Quản trị', email: 'u3@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'u3', orgId: 'o1', role: 'admin' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Ngoài' }])
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.computer).values([{ id: 'c1', orgId: 'o1', spaceId: 's1' }, { id: 'c-ext', orgId: 'o1', spaceId: 's1', provider: 'external', target: 'device' }])
})
afterAll(async () => { await end(); await t?.drop() })

const step = (kind: string, extra: Partial<TeachStep> = {}): TeachStep => ({ t: Date.now(), kind, url: 'https://anphat.test/', title: 'An Phát', target: { role: 'textbox', name: 'Email', label: 'Email', placeholder: '', text: '', tag: 'input', selector: '#email', index: 0 }, secret: false, ...extra })

let script: Array<{ steps: TeachStep[]; dropped?: number }>
let calls: string[]
let cards: Array<Record<string, unknown>>
let drafted: string[]
let teach: Teach, leases: Leases, activity: Activity
let manager: ConstructorParameters<typeof Teach>[0]['manager']

beforeEach(() => {
  script = []; calls = []; cards = []; drafted = []
  manager = {
    forBot: async (b: string) => (b === 'b2' ? 'c-ext' : 'c1'),
    computerIdOf: async (b: string) => (b === 'b2' ? 'c-ext' : 'c1'),
    isExternal: async (id: string) => id === 'c-ext',
    call: (async (_bot: string, method: string) => {
      calls.push(method)
      if (method === 'teach.drain') return script.shift() ?? { steps: [], dropped: 0 }
      if (method === 'teach.stop') return { steps: [], dropped: 0 }
      if (method === 'screen.capture') return { jpeg: Buffer.from('anh').toString('base64'), same: false }
      return { ok: true }
    }) as never,
  }
  activity = new Activity()
  leases?.stopAll()
  leases = new Leases({ db, master, manager, saveFrame: async () => null as never, activity })
  const projector = {
    postCard: async (_b: string, _r: string | undefined, card: Record<string, unknown>) => { cards.push(card); return 'm1' },
    updateCard: async (_m: string, card: Record<string, unknown>) => { cards.push(card) },
  }
  teach = new Teach({ db, master, manager, leases, projector, saveFrame: async () => null, drainMs: 0, drafter: async (id) => { drafted.push(id) } })
})

const events = async (kinds: Parameters<typeof listComputerEvents>[2]['kinds']) => db.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1', kinds }))

test('dạy việc: lease teach, drain ghi bước đúng thứ tự, ghi chú gắn bước cuối, dừng thì nhả lease và soạn nháp', async () => {
  const { sessionId } = await teach.start({ botId: 'b1', userId: 'u1' })
  const lease = await leases.active('b1')
  expect(lease).toMatchObject({ userId: 'u1', kind: 'teach' })
  expect(lease!.expiresAt.getTime() - Date.now()).toBeGreaterThan(19 * 60_000)
  expect(activity.busy('c1', 'b1')).toBe(true)
  expect(calls).toContain('teach.start')

  script.push({ steps: [step('input', { value: 'minh@x.vn' }), step('input', { secret: true, target: { role: 'textbox', name: 'Mật khẩu', label: 'Mật khẩu', placeholder: '', text: '', tag: 'input', selector: '#pw', index: 0 } })] })
  script.push({ steps: [step('click', { target: { role: 'button', name: 'Tra cứu', label: '', placeholder: '', text: 'Tra cứu', tag: 'button', selector: 'button', index: 0 } })] })
  await teach.drainNow(sessionId)
  await teach.drainNow(sessionId)
  await teach.note({ sessionId, userId: 'u1', text: 'bấm tra cứu để xem công nợ' })

  const steps = await teach.steps(sessionId)
  expect(steps.map((s) => s.kind)).toEqual(['input', 'input', 'click'])
  expect(steps[0].value).toBe('minh@x.vn')
  expect(steps[1]).toMatchObject({ secret: true })
  expect(steps[1].value).toBeUndefined()
  expect(steps[2].note).toBe('bấm tra cứu để xem công nợ')
  expect(steps[0].note).toBeUndefined()

  // Dữ liệu bước được mã hoá trong DB.
  const raw = await db.select().from(schema.computerEvent).where(eq(schema.computerEvent.kind, 'teach.step'))
  expect(raw.length).toBe(3)
  expect(raw.map((r) => r.data).join('')).not.toContain('minh@x.vn')
  expect(cards.at(-1)).toMatchObject({ kind: 'teach', sessionId, steps: 3, state: 'recording', userName: 'Minh Anh' })

  await expect(teach.note({ sessionId, userId: 'u1', text: 'x'.repeat(1001) })).rejects.toMatchObject({ code: 'BAD_PARAMS' })

  await teach.stop({ sessionId, userId: 'u1' })
  expect(calls).toContain('teach.stop')
  expect(await leases.active('b1')).toBeNull()
  const [row] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  expect(row).toMatchObject({ state: 'drafting', steps: 3 })
  expect(row.endedAt).not.toBeNull()
  expect(drafted).toEqual([sessionId])
  expect(cards.at(-1)).toMatchObject({ state: 'drafting' })
  expect((await events(['teach.start', 'teach.stop'])).map((e) => e.kind)).toEqual(['teach.start', 'teach.stop'])
})

test('đủ 200 bước thì tự dừng', async () => {
  const many = new Teach({ db, master, manager: manager, leases, projector: { postCard: async () => 'm2', updateCard: async (_m, c) => { cards.push(c) } }, saveFrame: async () => null, drainMs: 0, maxSteps: 3, drafter: async (id) => { drafted.push(id) } })
  const { sessionId } = await many.start({ botId: 'b1', userId: 'u1' })
  script.push({ steps: [step('click'), step('click'), step('click'), step('click')] })
  await many.drainNow(sessionId)
  const [row] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  expect(row).toMatchObject({ state: 'drafting', steps: 3 })
  expect(cards.at(-1)).toMatchObject({ state: 'drafting', reason: 'đã đủ 3 bước' })
  expect(await leases.active('b1')).toBeNull()
})

test('hết lease thì tự dừng', async () => {
  const short = new Leases({ db, master, manager: manager, saveFrame: async () => null as never, leaseMs: 50 })
  const tt = new Teach({ db, master, manager: manager, leases: short, projector: { postCard: async () => 'm3', updateCard: async (_m, c) => { cards.push(c) } }, saveFrame: async () => null, drainMs: 0, leaseMs: 50, drafter: async (id) => { drafted.push(id) } })
  const { sessionId } = await tt.start({ botId: 'b1', userId: 'u1' })
  await new Promise((r) => setTimeout(r, 80))
  await tt.drainNow(sessionId)
  const [row] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  expect(row.state).toBe('drafting')
  expect(cards.at(-1)).toMatchObject({ reason: 'hết thời gian dạy' })
  short.stopAll()
})

test('bỏ phiên: xoá các event teach của phiên, không soạn nháp', async () => {
  const { sessionId } = await teach.start({ botId: 'b1', userId: 'u1' })
  script.push({ steps: [step('input', { value: 'bo-di@x.vn' })] })
  await teach.drainNow(sessionId)
  await teach.discard({ sessionId, userId: 'u1' })
  const [row] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  expect(row.state).toBe('discarded')
  expect(await teach.steps(sessionId)).toEqual([])
  expect(drafted).toEqual([])
  expect(await leases.active('b1')).toBeNull()
})

test('quyền: thành viên thường bị DENIED, quản trị space được dạy; máy ngoài BAD_PARAMS', async () => {
  await expect(teach.start({ botId: 'b1', userId: 'u2' })).rejects.toMatchObject({ code: 'DENIED' })
  await expect(teach.start({ botId: 'b2', userId: 'u1' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  const { sessionId } = await teach.start({ botId: 'b1', userId: 'u3' })
  // Người khác đang dạy thì máy bận.
  await expect(teach.start({ botId: 'b1', userId: 'u1' })).rejects.toMatchObject({ code: 'SCREEN_BUSY' })
  await expect(teach.note({ sessionId, userId: 'u1', text: 'chen ngang' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await teach.stop({ sessionId, userId: 'u3' })
})

test('bot gọi tool màn hình khi đang dạy thì chờ tới khi dừng dạy', async () => {
  const { sessionId } = await teach.start({ botId: 'b1', userId: 'u1' })
  let done = false
  const p = leases.waitFree('b1').then(() => { done = true })
  await new Promise((r) => setTimeout(r, 100))
  expect(done).toBe(false)
  await teach.stop({ sessionId, userId: 'u1' })
  await p
  expect(done).toBe(true)
})

test('runtime khởi động lại giữa lúc dạy: bấm Dừng vẫn thoát được, phiên bỏ và nhả lease teach', async () => {
  const { sessionId } = await teach.start({ botId: 'b1', userId: 'u1' })
  // Bộ dạy mới (như sau khi runtime khởi động lại) không còn phiên trong bộ nhớ.
  const fresh = new Teach({ db, master, manager, leases, projector: { postCard: async () => 'm9', updateCard: async () => {} }, saveFrame: async () => null, drainMs: 0, drafter: async (id) => { drafted.push(id) } })
  await expect(fresh.stop({ sessionId, userId: 'u2' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await fresh.stop({ sessionId, userId: 'u1' })
  const [row] = await db.select().from(schema.teachSession).where(eq(schema.teachSession.id, sessionId))
  expect(row.state).toBe('discarded')
  expect(await leases.active('b1')).toBeNull()
  expect(drafted).toEqual([])
  await teach.discard({ sessionId, userId: 'u1' }).catch(() => {})
})

test('dạy việc: người dạy là quản trị space (không phải chủ bot) thì thẻ dạy và lượt chạy thử nằm ở thread riêng của người đó', async () => {
  const posted: Array<{ botId: string; card: Record<string, unknown> }> = []
  const prompts: Array<{ botId: string; runId: string }> = []
  const projector = {
    postCard: async (b: string, _r: string | undefined, card: Record<string, unknown>) => { posted.push({ botId: b, card }); return 'm1' },
    updateCard: async () => {},
  }
  const t3 = new Teach({ db, master, manager, leases, projector, saveFrame: async () => null, drainMs: 0, drafter: async () => {}, prompt: async (p) => { prompts.push(p) } })
  const { sessionId } = await t3.start({ botId: 'b1', userId: 'u3' })
  const [th] = await db.select().from(schema.thread).where(eq(schema.thread.userId, 'u3'))
  expect(th).toMatchObject({ botId: 'b1', userId: 'u3', kind: 'bot' })
  expect(posted[0]).toMatchObject({ botId: `b1+${th!.id}`, card: { kind: 'teach', sessionId } })
  await t3.stop({ sessionId, userId: 'u3' })
  const draft = { name: 'xem-cong-no', description: 'Dùng khi cần xem công nợ', whenToUse: 'Khi hỏi công nợ', inputs: [], secrets: [], steps: [{ text: 'Mở trang', tool: 'browser_navigate' }], check: 'Thấy trang', output: 'Tổng', approval: 'Không sửa gì', onError: 'Báo lại' }
  await db.transaction((tx) => saveTeachDraft(tx, master, { id: sessionId, draft, state: 'draft', error: null }))
  const { runId } = await t3.trial({ sessionId, userId: 'u3', inputs: {} })
  const [run] = await db.select().from(schema.run).where(eq(schema.run.id, runId))
  expect(run).toMatchObject({ threadId: th!.id, userId: 'u3' })
  expect(prompts[0]).toMatchObject({ botId: `b1+${th!.id}`, runId })
  const msgs = await db.select().from(schema.message).where(eq(schema.message.runId, runId))
  expect(msgs.map((m) => m.threadId)).toEqual([th!.id])
})

test('chạy thử: lượt đang chạy ở thread riêng của người khác thì SCREEN_BUSY; hết lượt thì chạy thử được', async () => {
  const prompts: Array<{ botId: string; runId: string }> = []
  const projector = { postCard: async () => 'm1', updateCard: async () => {} }
  const t1 = new Teach({ db, master, manager, leases, projector, saveFrame: async () => null, drainMs: 0, drafter: async () => {}, prompt: async (p) => { prompts.push(p) } })
  const { sessionId } = await t1.start({ botId: 'b1', userId: 'u1' })
  await t1.stop({ sessionId, userId: 'u1' })
  const draft = { name: 'xem-cong-no', description: 'Dùng khi cần xem công nợ', whenToUse: 'Khi hỏi công nợ', inputs: [], secrets: [], steps: [{ text: 'Mở trang', tool: 'browser_navigate' }], check: 'Thấy trang', output: 'Tổng', approval: 'Không sửa gì', onError: 'Báo lại' }
  await db.transaction((tx) => saveTeachDraft(tx, master, { id: sessionId, draft, state: 'draft', error: null }))
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }).onConflictDoNothing()
  const [lanTh] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' }).onConflictDoNothing().returning()
  const th = lanTh ?? (await db.select().from(schema.thread).where(eq(schema.thread.userId, 'u2')))[0]!
  // Lượt chạy thử của ca trước còn ở trạng thái chờ; dọn để ca này kiểm đúng một lượt.
  await db.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.botId, 'b1'))
  const [busy] = await db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: th.id, botId: 'b1', userId: 'u2', status: 'running' }).returning()
  await expect(t1.trial({ sessionId, userId: 'u1', inputs: {} })).rejects.toMatchObject({ code: 'SCREEN_BUSY' })
  // Phiên việc nền (GĐ 1 §10) dùng cùng màn hình của bot.
  const work = await db.transaction((tx) => createWorkThread(tx, { botId: 'b1', userId: 'u2' }))
  await db.update(schema.run).set({ threadId: work.id }).where(eq(schema.run.id, busy!.id))
  await expect(t1.trial({ sessionId, userId: 'u1', inputs: {} })).rejects.toMatchObject({ code: 'SCREEN_BUSY' })
  await db.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, busy!.id))
  await expect(t1.trial({ sessionId, userId: 'u1', inputs: {} })).resolves.toMatchObject({ runId: expect.any(String) })
})
