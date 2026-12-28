import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { computerRoutes } from '../src/computers/internal-routes.ts'
import { Needs } from '../src/computers/need.ts'
import { Human } from '../src/human.ts'
import { groupSession, personSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const lanSession = personSession('b1', 'th-lan')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([
    { id: 'minh', name: 'Minh Anh', email: 'minh@x.vn' }, { id: 'lan', name: 'Lan', email: 'lan@x.vn' },
    { id: 'quan', name: 'Quân', email: 'quan@x.vn' }, { id: 'ad', name: 'Quản trị', email: 'ad@x.vn' },
  ])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'quan', orgId: 'o1', role: 'member' },
    { spaceId: 's1', userId: 'ad', orgId: 'o1', role: 'admin' },
  ])
  await db.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Aris' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Bin' },
  ])
  await db.insert(schema.thread).values([
    { id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan' },
    { id: 'th-minh', orgId: 'o1', spaceId: 's1', botId: 'b1' },
  ])
})
afterAll(async () => { await end(); await t?.drop() })

const projector = () => {
  const cards: Array<Record<string, any>> = []
  return { cards, postCard: async (_s: unknown, _r: unknown, card: Record<string, any>) => { cards.push(card); return `m${cards.length}` }, updateCard: async () => {}, postText: async () => '' }
}
const until = async (f: () => boolean) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > 5000) throw new Error('hết giờ'); await new Promise((r) => setTimeout(r, 10)) } }

test('thẻ hỏi ở thread của Lan: Quân bị FORBIDDEN; Lan, chủ bot và quản trị trả lời được', async () => {
  const p = projector()
  const human = new Human({ db, projector: p as never })
  for (const [who, ok] of [['quan', false], ['lan', true], ['minh', true], ['ad', true]] as const) {
    const q = human.ask('b1', undefined, { question: 'Chọn?', options: ['A'] }, lanSession)
    await until(() => p.cards.length > 0)
    const id = p.cards.splice(0)[0]!.id
    if (!ok) {
      await expect(human.answer({ cardId: id, userId: who, answer: 'A' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
      human.cancelBot(lanSession)
    } else {
      await human.answer({ cardId: id, userId: who, answer: 'A' })
    }
    await q
  }
})

test('NC3 (review I2): câu hỏi và lựa chọn ask_human có khoá giả thì thẻ đã che; chọn lựa chọn đã che vẫn khớp', async () => {
  // Khoá giả ghép lúc chạy.
  const key = `ghp_${Array.from({ length: 36 }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789'[(i * 7) % 36]).join('')}`
  const mask = '[khoá bị che · 40 ký tự]'
  const p = projector()
  const human = new Human({ db, projector: p as never })
  const q = human.ask('b1', undefined, { question: `Dùng khoá ${key}?`, options: [`Dùng ${key}`, 'Không'] }, privateSession('b1'))
  await until(() => p.cards.length > 0)
  const card = p.cards[0]!
  expect(JSON.stringify(card)).not.toContain(key)
  expect(card).toMatchObject({ question: `Dùng khoá ${mask}?`, options: [`Dùng ${mask}`, 'Không'] })
  await human.answer({ cardId: card.id, userId: 'minh', answer: `Dùng ${mask}` })
  expect(await q).toMatchObject({ kind: 'answered', answer: `Dùng ${mask}` })
})

test('thẻ hỏi ở thread chủ bot: thành viên thường không trả lời được', async () => {
  const p = projector()
  const human = new Human({ db, projector: p as never })
  const q = human.ask('b1', undefined, { question: 'Chọn?', options: ['A'] }, privateSession('b1'))
  await until(() => p.cards.length > 0)
  await expect(human.answer({ cardId: p.cards[0]!.id, userId: 'quan', answer: 'A' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  human.cancelBot(privateSession('b1')); await q
})

test('trả lời qua kênh (personOnly): chủ bot, quản trị không trả lời thay thẻ ở thread của Lan; Lan được; sai bot thì từ chối', async () => {
  const p = projector()
  const human = new Human({ db, projector: p as never })
  const q = human.ask('b1', undefined, { question: 'Chọn?', options: ['A'] }, lanSession)
  await until(() => p.cards.length > 0)
  const id = p.cards[0]!.id
  for (const who of ['minh', 'ad', 'quan']) await expect(human.answer({ cardId: id, userId: who, answer: 'A', personOnly: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(human.answer({ cardId: id, botId: 'b2', userId: 'lan', answer: 'A', personOnly: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await human.answer({ cardId: id, botId: 'b1', userId: 'lan', answer: 'A', personOnly: true })
  expect(await q).toMatchObject({ kind: 'answered', userId: 'lan' })
})

async function needRoute(needs: Needs, botId: string, cardId: string, userId: string) {
  const app = computerRoutes({ db, needs } as never)
  const r = await app.request('/need-answer', { method: 'POST', body: JSON.stringify({ botId, cardId, userId, userName: 'X' }), headers: { 'content-type': 'application/json' } })
  return { status: r.status, body: await r.json() as Record<string, unknown> }
}
async function openNeed(needs: Needs, p: ReturnType<typeof projector>, botId: string) {
  const n = needs.request(botId, undefined, 'Cần OTP', null, botId === 'b1' ? lanSession : privateSession(botId))
  await until(() => p.cards.length > 0)
  return { id: p.cards.splice(0)[0]!.id as string, n }
}

test('thẻ cần người cầm máy ở thread của Lan: Quân bị FORBIDDEN, Lan trả lời được; cardId của bot khác là NOT_FOUND', async () => {
  const p = projector()
  const needs = new Needs({ projector: p as never, leases: { onRelease: () => () => {} } as never, timeoutMs: 5000 })
  const { id, n } = await openNeed(needs, p, 'b1')
  expect((await needRoute(needs, 'b1', id, 'quan')).status).toBe(403)
  expect((await needRoute(needs, 'b2', id, 'minh')).status).toBe(404)
  expect(await needRoute(needs, 'b1', id, 'lan')).toMatchObject({ status: 200, body: { ok: true } })
  await n
  const o = await openNeed(needs, p, 'b1')
  expect(await needRoute(needs, 'b1', o.id, 'ad')).toMatchObject({ status: 200, body: { ok: true } })
  await o.n
})

test('thẻ hỏi trong nhóm: người khác người khởi động trả lời thì lượt có others_joined; chính người khởi động thì không', async () => {
  await db.insert(schema.thread).values({ id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' }).onConflictDoNothing()
  await db.insert(schema.run).values([
    { id: 'r-hoi-lan', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'lan' },
    { id: 'r-hoi-minh', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'minh' },
  ])
  const flag = async (id: string) => (await db.select({ v: schema.run.othersJoined }).from(schema.run).where(eq(schema.run.id, id)))[0]!.v
  for (const [runId, who] of [['r-hoi-lan', 'ad'], ['r-hoi-minh', 'minh']] as const) {
    const p = projector()
    const human = new Human({ db, projector: p as never })
    const q = human.ask('b1', runId, { question: 'Chọn?', options: ['A'] }, groupSession('b1', 'th-g'))
    await until(() => p.cards.length > 0)
    await human.answer({ cardId: p.cards[0]!.id, userId: who, answer: 'A' })
    await q
  }
  expect(await flag('r-hoi-lan')).toBe(true)
  expect(await flag('r-hoi-minh')).toBe(false)
})
