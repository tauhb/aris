// NC23b Hỏi ngang: SideDesk (ask, chunk, done, failed, trần, huỷ) và việc dọn lúc khởi động / theo giờ.
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { addSideEntry, createDb, createSideChat, deleteIdleSideChats, failOrphanSideEntries, listSideChats, newWrappedSpaceKey, runMigrations, schema, seal, setBudget, type Db } from '@aris/db'
import { SIDE_ERRORS } from '@aris/contracts'
import { SideDesk } from '../src/side.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const tx = <T,>(f: (x: never) => Promise<T>) => db.transaction((x) => f(x as never))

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
beforeEach(async () => { await db.delete(schema.sideChat); await db.delete(schema.budget); await db.delete(schema.spendMonth) })

const session = privateSession('b1')

function setup(o: { send?: boolean; ensureFails?: boolean; maxMs?: number; gate?: Promise<void> } = {}) {
  const sent: Array<{ scope: string; m: Record<string, unknown> }> = []
  const notified: string[] = []
  const ensured: string[] = []
  const desk = new SideDesk({
    db, master,
    hub: { send: (scope: string, m: Record<string, unknown>) => { sent.push({ scope, m }); return o.send !== false } } as never,
    ensureBot: async (k) => { ensured.push(k); await o.gate; if (o.ensureFails) throw new Error('x'); return { scopeId: 'sc1' } },
    redact: async () => (s: string) => s.replaceAll('SECRET', '***'),
    notify: async (ch) => { notified.push(ch) }, maxMs: o.maxMs,
  })
  return { desk, sent, notified, ensured }
}

async function newEntry(question = 'Hỏi gì đó') {
  const chatId = await tx((x) => createSideChat(x, master, { orgId: 'o1', spaceId: 's1', threadId: 'th1', userId: 'u1', title: 'Hỏi' }))
  const e = await tx((x) => addSideEntry(x, master, { chatId, question }))
  return { chatId, entryId: e.id }
}
const entry = async (id: string) => (await tx((x) => listSideChats(x, master, { threadId: 'th1', userId: 'u1' }))).flatMap((c) => c.entries).find((e) => e.id === id)!

describe('SideDesk', () => {
  it('ask: đảm bảo phiên trước rồi gửi side.ask đúng pairs và userId, ghi entryId vào inFlight', async () => {
    const { desk, sent, ensured } = setup()
    const { chatId, entryId } = await newEntry()
    const pairs = [{ question: 'Q1', answer: 'A1' }]
    await desk.ask(session, { entryId, chatId, question: 'Hỏi gì đó', pairs, userId: 'u1' })
    expect(ensured).toEqual([session])
    expect(sent).toEqual([{ scope: 'sc1', m: { type: 'side.ask', botId: session, entryId, question: 'Hỏi gì đó', pairs, userId: 'u1' } }])
    expect(desk.inFlight().has(entryId)).toBe(true)
  })

  it('chunk: ghi câu trả lời đã che khoá, giữ answering, notify side:<chatId>', async () => {
    const { desk, notified } = setup()
    const { chatId, entryId } = await newEntry()
    await desk.ask(session, { entryId, chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.onRunner({ type: 'side.chunk', entryId, text: 'khoá là SECRET ok' })
    const e = await entry(entryId)
    expect(e).toMatchObject({ status: 'answering', answer: 'khoá là *** ok' })
    expect(notified).toContain(`side:${chatId}`)
    expect(desk.inFlight().has(entryId)).toBe(true)
  })

  it('done: status done, gỡ khỏi inFlight, notify', async () => {
    const { desk, notified } = setup()
    const { chatId, entryId } = await newEntry()
    await desk.ask(session, { entryId, chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.onRunner({ type: 'side.done', entryId, text: 'Xong SECRET', model: 'mock-a' })
    expect(await entry(entryId)).toMatchObject({ status: 'done', answer: 'Xong ***', error: null })
    expect(notified.filter((n) => n === `side:${chatId}`).length).toBeGreaterThan(0)
    expect(desk.inFlight().size).toBe(0)
  })

  it('failed tool: câu SIDE_ERRORS.tool, giữ phần dở', async () => {
    const { desk } = setup()
    const { chatId, entryId } = await newEntry()
    await desk.ask(session, { entryId, chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.onRunner({ type: 'side.failed', entryId, error: 'tool', partial: 'dở dang' })
    expect(await entry(entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS.tool, answer: 'dở dang' })
  })

  it('failed cancelled → cancelled không lỗi; failed chung dùng message hoặc câu mặc định', async () => {
    const { desk } = setup()
    const a = await newEntry(); await desk.ask(session, { entryId: a.entryId, chatId: a.chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.onRunner({ type: 'side.failed', entryId: a.entryId, error: 'cancelled', partial: 'nửa' })
    expect(await entry(a.entryId)).toMatchObject({ status: 'cancelled', error: null, answer: 'nửa' })
    const b = await newEntry(); await desk.ask(session, { entryId: b.entryId, chatId: b.chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.onRunner({ type: 'side.failed', entryId: b.entryId, error: 'failed', message: 'Model lỗi 500' })
    expect(await entry(b.entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS.model })
    const c = await newEntry(); await desk.ask(session, { entryId: c.entryId, chatId: c.chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.onRunner({ type: 'side.failed', entryId: c.entryId, error: 'failed' })
    expect(await entry(c.entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS.model })
  })

  it('chạm trần: failed budget, không gửi hub, không mở phiên', async () => {
    const { desk, sent, ensured } = setup()
    await setBudget(db, { orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: 1, by: 'u1' })
    await db.insert(schema.spendMonth).values({ orgId: 'o1', month: (await db.execute(sql`select to_char(now() at time zone 'Asia/Ho_Chi_Minh','YYYY-MM') m`)).rows[0]!.m as string, scope: 'bot', scopeId: 'b1', usd: '2' })
    const { chatId, entryId } = await newEntry()
    await desk.ask(session, { entryId, chatId, question: 'q', pairs: [], userId: 'u1' })
    expect(await entry(entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS.budget })
    expect(sent).toHaveLength(0); expect(ensured).toHaveLength(0)
    expect(desk.inFlight().size).toBe(0)
  })

  it('trần kiểm cả model dự phòng dùng khoá API khi model đầu là khoá gói', async () => {
    await db.update(schema.modelCredential).set({ authKind: 'chatgpt' }).where(eq(schema.modelCredential.id, 'c1'))
    await db.insert(schema.modelCredential).values({ id: 'c2', orgId: 'o1', ownerId: 'u1', label: 'M2', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c2'), models: ['mock-b'] })
    await db.insert(schema.botModel).values({ botId: 'b1', position: 1, credentialId: 'c2', modelId: 'mock-b', orgId: 'o1' })
    try {
      const month = (await db.execute(sql`select to_char(now() at time zone 'Asia/Ho_Chi_Minh','YYYY-MM') m`)).rows[0]!.m as string
      await setBudget(db, { orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: 1, by: 'u1' })
      await db.insert(schema.spendMonth).values({ orgId: 'o1', month, scope: 'bot', scopeId: 'b1', usd: '2' })
      const { desk, sent } = setup()
      const { chatId, entryId } = await newEntry()
      await desk.ask(session, { entryId, chatId, question: 'q', pairs: [], userId: 'u1' })
      expect(await entry(entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS.budget })
      expect(sent).toHaveLength(0)
      // Chuỗi chỉ toàn khoá gói thì không bị chặn.
      await db.update(schema.modelCredential).set({ authKind: 'chatgpt' }).where(eq(schema.modelCredential.id, 'c2'))
      const again = await newEntry()
      await setup().desk.ask(session, { entryId: again.entryId, chatId: again.chatId, question: 'q', pairs: [], userId: 'u1' })
      expect((await entry(again.entryId)).status).toBe('answering')
    } finally {
      await db.delete(schema.botModel); await db.delete(schema.modelCredential).where(eq(schema.modelCredential.id, 'c2'))
      await db.update(schema.modelCredential).set({ authKind: 'api_key' }).where(eq(schema.modelCredential.id, 'c1'))
    }
  })

  it('hub không gửi được hoặc không mở được phiên: failed "Không kết nối được bot."', async () => {
    for (const o of [{ send: false }, { ensureFails: true }]) {
      const { desk } = setup(o)
      const { chatId, entryId } = await newEntry()
      await desk.ask(session, { entryId, chatId, question: 'q', pairs: [], userId: 'u1' })
      expect(await entry(entryId)).toMatchObject({ status: 'failed', error: 'Không kết nối được bot.' })
      expect(desk.inFlight().size).toBe(0)
    }
  })

  it('cancel: gửi side.cancel xuống đúng scope; hub mất kết nối thì tự đóng cancelled', async () => {
    const { desk, sent } = setup()
    const a = await newEntry(); await desk.ask(session, { entryId: a.entryId, chatId: a.chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.cancel(a.entryId)
    expect(sent.at(-1)).toEqual({ scope: 'sc1', m: { type: 'side.cancel', entryId: a.entryId } })
    expect((await entry(a.entryId)).status).toBe('answering')
    // runner chết sau khi hỏi: cancel tự đóng mục
    let up = true
    const sent2: unknown[] = []
    const desk2 = new SideDesk({ db, master, hub: { send: (_s: string, m: unknown) => { sent2.push(m); return up } } as never, ensureBot: async () => ({ scopeId: 'sc1' }), redact: async () => (s) => s, notify: async () => {} })
    const b = await newEntry(); await desk2.ask(session, { entryId: b.entryId, chatId: b.chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk2.onRunner({ type: 'side.chunk', entryId: b.entryId, text: 'nửa câu' })
    up = false
    await desk2.cancel(b.entryId)
    expect(await entry(b.entryId)).toMatchObject({ status: 'cancelled', answer: 'nửa câu' })
  })

  it('tin của mục không còn trong inFlight bị bỏ qua', async () => {
    const { desk } = setup()
    const { entryId } = await newEntry()
    await desk.onRunner({ type: 'side.done', entryId, text: 'lạc' })
    expect((await entry(entryId)).status).toBe('answering')
  })
})

describe('SideDesk sau review', () => {
  const start = async (desk: SideDesk) => { const e = await newEntry(); await desk.ask(session, { entryId: e.entryId, chatId: e.chatId, question: 'q', pairs: [], userId: 'u1' }); return e }

  it('huỷ lúc ensureBot đang chờ: không gửi side.ask, giữ cancelled', async () => {
    let open!: () => void
    const { desk, sent } = setup({ gate: new Promise<void>((r) => { open = r }) })
    const e = await newEntry()
    const asking = desk.ask(session, { entryId: e.entryId, chatId: e.chatId, question: 'q', pairs: [], userId: 'u1' })
    await new Promise((r) => setTimeout(r, 100))
    await desk.cancel(e.entryId)
    open(); await asking
    expect(sent).toHaveLength(0)
    expect(await entry(e.entryId)).toMatchObject({ status: 'cancelled', error: null })
    expect(desk.inFlight().size).toBe(0)
  })

  it('huỷ ngay sau ask() bắt đầu (trước khi chạy tiếp) cũng thắng', async () => {
    const { desk, sent } = setup()
    const e = await newEntry()
    const asking = desk.ask(session, { entryId: e.entryId, chatId: e.chatId, question: 'q', pairs: [], userId: 'u1' })
    await desk.cancel(e.entryId); await asking
    expect(sent).toHaveLength(0)
    expect((await entry(e.entryId)).status).toBe('cancelled')
  })

  it('failed never/cut/compacting/budget map đúng câu; message của bridge được che khoá; partial che khoá', async () => {
    for (const key of ['never', 'cut', 'compacting', 'budget'] as const) {
      const { desk } = setup(); const e = await start(desk)
      await desk.onRunner({ type: 'side.failed', entryId: e.entryId, error: key, partial: 'dở SECRET' }, 'sc1')
      expect(await entry(e.entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS[key], answer: 'dở ***' })
    }
  })

  it('lỗi thô của mạng không lộ ra người dùng; hết tiền, sai khoá có câu riêng', async () => {
    const cases: Array<[string, string]> = [
      ['connect ECONNREFUSED 127.0.0.1:40123', SIDE_ERRORS.model],
      ['fetch failed http://gateway.internal:8080/v1', SIDE_ERRORS.model],
      ['lỗi lộ SECRET', SIDE_ERRORS.model],
      ['402 insufficient_quota', SIDE_ERRORS.quota],
      ['401 invalid api key', SIDE_ERRORS.auth],
    ]
    for (const [message, error] of cases) {
      const { desk } = setup(); const e = await start(desk)
      await desk.onRunner({ type: 'side.failed', entryId: e.entryId, error: 'failed', message }, 'sc1')
      const got = await entry(e.entryId)
      expect(got).toMatchObject({ status: 'failed', error })
      expect(got.error).not.toMatch(/ECONN|127\.0|gateway|SECRET|\*\*\*/)
    }
  })

  it('chunk muộn sau done không đổi gì', async () => {
    const { desk } = setup(); const e = await start(desk)
    await desk.onRunner({ type: 'side.done', entryId: e.entryId, text: 'đủ' }, 'sc1')
    await desk.onRunner({ type: 'side.chunk', entryId: e.entryId, text: 'muộn' }, 'sc1')
    expect(await entry(e.entryId)).toMatchObject({ status: 'done', answer: 'đủ' })
  })

  it('tin từ scope khác bị bỏ', async () => {
    const { desk } = setup(); const e = await start(desk)
    await desk.onRunner({ type: 'side.done', entryId: e.entryId, text: 'giả' }, 'scX')
    expect((await entry(e.entryId)).status).toBe('answering')
  })

  it('runner của scope đóng: mục thành failed restart; scope khác không đụng', async () => {
    const { desk } = setup(); const e = await start(desk)
    await desk.runnerClosed('scX')
    expect((await entry(e.entryId)).status).toBe('answering')
    await desk.onRunner({ type: 'side.chunk', entryId: e.entryId, text: 'phần đã viết' }, 'sc1')
    await desk.runnerClosed('sc1')
    expect(await entry(e.entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS.restart, answer: 'phần đã viết' })
    expect(desk.inFlight().size).toBe(0)
  })

  it('quá hạn: huỷ ở bridge và đánh failed câu quá lâu', async () => {
    const { desk, sent } = setup({ maxMs: 50 }); const e = await start(desk)
    await new Promise((r) => setTimeout(r, 400))
    expect(sent.at(-1)!.m).toEqual({ type: 'side.cancel', entryId: e.entryId })
    expect(await entry(e.entryId)).toMatchObject({ status: 'failed', error: 'Câu trả lời quá lâu, hỏi lại nhé.' })
  })

  it('owns: đúng chatId, userId, bot mới qua', async () => {
    const { desk } = setup(); const e = await newEntry()
    expect(await desk.owns(session, { ...e, userId: 'u1' })).toBe(true)
    expect(await desk.owns(session, { ...e, userId: 'u2' })).toBe(false)
    expect(await desk.owns(session, { entryId: e.entryId, chatId: 'khac', userId: 'u1' })).toBe(false)
    expect(await desk.owns(privateSession('b-khac'), { ...e, userId: 'u1' })).toBe(false)
  })
})

describe('dọn', () => {
  it('khởi động: mục answering mồ côi thành failed restart', async () => {
    const { entryId } = await newEntry()
    expect(await failOrphanSideEntries(db, { except: new Set() })).toBe(1)
    expect(await entry(entryId)).toMatchObject({ status: 'failed', error: SIDE_ERRORS.restart })
  })

  it('cuộc không hoạt động 31 ngày bị xoá, cuộc mới giữ', async () => {
    const old = await newEntry(); const fresh = await newEntry()
    await db.update(schema.sideChat).set({ updatedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(schema.sideChat.id, old.chatId))
    expect(await deleteIdleSideChats(db, { before: new Date(Date.now() - 30 * 86_400_000), limit: 500 })).toBe(1)
    const left = await db.select({ id: schema.sideChat.id }).from(schema.sideChat)
    expect(left.map((r) => r.id)).toEqual([fresh.chatId])
  })
})

describe('internal API', () => {
  it('side/ask kiểm đầu vào rồi trả 202; side/cancel chuyển entryId', async () => {
    const { internalApp } = await import('../src/internal-api.ts')
    const calls: unknown[] = []
    const app = internalApp({} as never, 'sec', { sideAsk: async (s, p) => { calls.push(['ask', s, p]) }, sideCancel: async (id) => { calls.push(['cancel', id]) } })
    const post = (path: string, body: unknown, secret = 'sec') => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body) })
    const ok = { botId: session, entryId: 'e1', chatId: 'c1', question: 'q', pairs: [{ question: 'a', answer: 'b' }], userId: 'u1' }
    expect((await post('/internal/side/ask', ok, 'sai')).status).toBe(403)
    expect((await post('/internal/side/ask', { ...ok, pairs: 'x' })).status).toBe(400)
    expect((await post('/internal/side/ask', { ...ok, botId: '' })).status).toBe(400)
    expect((await post('/internal/side/ask', ok)).status).toBe(202)
    const app2 = internalApp({} as never, 'sec', { sideAsk: async () => {}, sideOwns: async () => false })
    expect((await app2.request('/internal/side/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'sec' }, body: JSON.stringify(ok) })).status).toBe(400)
    expect((await post('/internal/side/cancel', {})).status).toBe(400)
    expect((await post('/internal/side/cancel', { entryId: 'e1' })).status).toBe(200)
    expect(calls).toEqual([['ask', session, { entryId: 'e1', chatId: 'c1', question: 'q', pairs: [{ question: 'a', answer: 'b' }], userId: 'u1' }], ['cancel', 'e1']])
  })
})
