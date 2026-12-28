// Trả lời thẻ app-public (NC8b): api kiểm quyền, băm mật khẩu scrypt, ghi app_page bằng db hệ thống, rồi báo runtime (không kèm mật khẩu).
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { AppPublicCard } from '@aris/contracts/apps'
import { appendMessage, publishVersion, readMessage, schema } from '@aris/db'
import { hashPassword, verifyPassword } from '../src/apps/password.ts'
import { RuntimeError } from '../src/runtime-client.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Client = ReturnType<typeof rpcClient>
let api: TestApi, owner: Client, ha: Client, ngoai: Client
let botId: string, threadId: string, orgId: string
const PW = 'mat-khau-trang-123'

const answers = () => runtimeCalls(api).filter(([k]) => k === 'internal apps/answer')
const pageOf = async (slug: string) => (await api.deps.systemDb.select().from(schema.appPage).where(eq(schema.appPage.slug, slug)))[0]!
/** Đăng một trang và một thẻ app-public đang chờ (id thẻ = id tin, như runtime đăng). */
async function seedCard(slug: string, o: Partial<AppPublicCard> = {}): Promise<AppPublicCard> {
  const master = api.deps.env.masterKey
  const { pageId, version } = await api.deps.systemDb.transaction((tx) => publishVersion(tx, master, { botId, slug, title: `Trang ${slug}`, html: `<p>${slug}</p>`, assets: [], runId: null, userId: null }))
  const id = randomUUID()
  const card: AppPublicCard = { kind: 'app-public', id, botId, pageId, title: `Trang ${slug}`, version, pin: false, needPassword: false, expiresAt: null, tainted: false, state: 'waiting', ...o }
  await api.deps.systemDb.transaction((tx) => appendMessage(tx, master, { id, threadId, role: 'bot', blocks: [{ type: 'card', card: card as never }] }))
  return card
}
const cardState = async (id: string) => {
  const m = await api.deps.systemDb.transaction((tx) => readMessage(tx, api.deps.env.masterKey, id))
  const b = m?.blocks[0]
  return b?.type === 'card' ? (b.card as Record<string, unknown>).state : null
}

beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('sep@anphat.vn', 'Sếp'))
  await owner.members.invite({ email: 'ha@anphat.vn', role: 'member' })
  await owner.members.invite({ email: 'ngoai@anphat.vn', role: 'member' })
  ha = rpcClient(api, await api.signUp('ha@anphat.vn', 'Lê Thu Hà'))
  ngoai = rpcClient(api, await api.signUp('ngoai@anphat.vn', 'Người Ngoài'))
  const space = await owner.spaces.create({ name: 'Kinh doanh' })
  const me = await owner.me.get()
  orgId = me.org.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId: space.id, userId: (await ha.me.get()).user.id, orgId, role: 'member' })
  botId = (await owner.bots.create({ spaceId: space.id, name: 'Tín', mascot: 'lam' })).id
  // Tạo bot đã có thread riêng (bot, chủ bot).
  threadId = (await api.deps.systemDb.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.botId, botId)))[0]!.id
})
afterAll(async () => { await api?.close() })

it('hashPassword/verifyPassword: đúng qua, sai không, dạng lưu scrypt$…$…', async () => {
  const h = await hashPassword(PW)
  expect(h).toMatch(/^scrypt\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/)
  expect(h).not.toContain(PW)
  expect(await hashPassword(PW)).not.toBe(h) // muối ngẫu nhiên
  expect(await verifyPassword(PW, h)).toBe(true)
  expect(await verifyPassword('sai-mat-khau-1', h)).toBe(false)
  for (const bad of ['', 'scrypt$', 'scrypt$x$y', 'bcrypt$abc$def', `scrypt$${h.split('$')[1]}$`, 'plain', h.replace('scrypt', 'SCRYPT')]) expect(await verifyPassword(PW, bad)).toBe(false)
})

it('duyệt có mật khẩu: lưu băm scrypt, đặt public_key, gọi runtime apps/answer; mật khẩu không có trong lời gọi runtime', async () => {
  const card = await seedCard('doanh-so', { needPassword: true, pin: true, expiresAt: '2099-01-01T00:00:00.000Z' })
  expect(await owner.apps.answerPublic({ cardId: card.id, decision: 'approved', password: PW })).toEqual({ ok: true })
  const p = await pageOf('doanh-so')
  expect(p.publicKey).toMatch(/^[A-Za-z0-9_-]{32}$/)
  expect(p.passwordHash).toMatch(/^scrypt\$/)
  expect(await verifyPassword(PW, p.passwordHash!)).toBe(true)
  expect(p.expiresAt?.toISOString()).toBe('2099-01-01T00:00:00.000Z')
  const [v] = await api.deps.systemDb.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, p.id))
  expect(p.pinnedVersionId).toBe(v!.id)
  expect(answers()).toEqual([['internal apps/answer', { cardId: card.id, decision: 'approved', userName: 'Sếp' }]])
  expect(JSON.stringify(runtimeCalls(api))).not.toContain(PW)
  expect(await cardState(card.id)).toBe('approved')
  // Bấm hai lần: thẻ đã xử lý, không ghi khoá hay mật khẩu lần hai, không gọi runtime lần hai.
  await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved', password: 'mat-khau-khac-456' })).rejects.toMatchObject({ code: 'CONFLICT' })
  const p2 = await pageOf('doanh-so')
  expect(p2.publicKey).toBe(p.publicKey); expect(p2.passwordHash).toBe(p.passwordHash)
  expect(answers()).toHaveLength(1)
})

it('hai lần bấm cùng lúc: chỉ một lần ghi và một lời gọi runtime', async () => {
  const card = await seedCard('cung-luc')
  const before = answers().length
  const rs = await Promise.allSettled([1, 2].map(() => owner.apps.answerPublic({ cardId: card.id, decision: 'approved' })))
  expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(answers().length - before).toBe(1)
  const p = await pageOf('cung-luc')
  expect(p.publicKey).toBeTruthy(); expect(p.passwordHash).toBeNull(); expect(p.pinnedVersionId).toBeNull()
})

it('duyệt lại trang đã công khai: giữ public_key, không gỡ mật khẩu, bản ghim, hạn khi thẻ không đòi', async () => {
  const before = await pageOf('doanh-so')
  expect(before.passwordHash).toBeTruthy(); expect(before.pinnedVersionId).toBeTruthy(); expect(before.expiresAt).toBeTruthy()
  const card = await seedCard('doanh-so', { needPassword: false, pin: false, expiresAt: null })
  await owner.apps.answerPublic({ cardId: card.id, decision: 'approved' })
  const p = await pageOf('doanh-so')
  expect(p.publicKey).toBe(before.publicKey); expect(p.passwordHash).toBe(before.passwordHash)
  expect(p.pinnedVersionId).toBe(before.pinnedVersionId); expect(p.expiresAt?.toISOString()).toBe(before.expiresAt?.toISOString())
  // Thẻ có đòi hạn mới thì hạn đổi; người duyệt gõ mật khẩu mới thì mật khẩu đổi.
  const c2 = await seedCard('doanh-so', { expiresAt: '2098-06-01T00:00:00.000Z' })
  await owner.apps.answerPublic({ cardId: c2.id, decision: 'approved', password: 'mat-khau-moi-789' })
  const p2 = await pageOf('doanh-so')
  expect(p2.expiresAt?.toISOString()).toBe('2098-06-01T00:00:00.000Z')
  expect(await verifyPassword('mat-khau-moi-789', p2.passwordHash!)).toBe(true)
})

it('hạn dùng của thẻ đã qua lúc duyệt: BAD_REQUEST, không ghi', async () => {
  const card = await seedCard('qua-han', { expiresAt: new Date(Date.now() - 60_000).toISOString() })
  await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Hạn dùng đã qua, nhờ bot xin lại.' })
  expect((await pageOf('qua-han')).publicKey).toBeNull()
  expect(await cardState(card.id)).toBe('waiting')
})

it('needPassword mà không gửi mật khẩu: lỗi "Cần đặt mật khẩu."', async () => {
  const card = await seedCard('can-mk', { needPassword: true })
  const before = answers().length
  await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Cần đặt mật khẩu.' })
  await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved', password: 'ngan' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await pageOf('can-mk')).publicKey).toBeNull()
  expect(answers()).toHaveLength(before)
  expect(await cardState(card.id)).toBe('waiting')
})

it('từ chối: không ghi app_page, báo runtime denied', async () => {
  const card = await seedCard('tu-choi')
  await owner.apps.answerPublic({ cardId: card.id, decision: 'denied', password: PW })
  const p = await pageOf('tu-choi')
  expect(p.publicKey).toBeNull(); expect(p.passwordHash).toBeNull()
  expect(answers().at(-1)).toEqual(['internal apps/answer', { cardId: card.id, decision: 'denied', userName: 'Sếp' }])
  expect(await cardState(card.id)).toBe('denied')
})

it('người không điều khiển được bot: FORBIDDEN; người ngoài space hoặc thẻ lạ: NOT_FOUND', async () => {
  const card = await seedCard('cam')
  const before = answers().length
  await expect(ha.apps.answerPublic({ cardId: card.id, decision: 'approved' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ngoai.apps.answerPublic({ cardId: card.id, decision: 'approved' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(owner.apps.answerPublic({ cardId: randomUUID(), decision: 'approved' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await pageOf('cam')).publicKey).toBeNull()
  expect(answers()).toHaveLength(before)
  expect(await cardState(card.id)).toBe('waiting')
})

it('runtime không còn chờ thẻ (404): hoàn lại link như trước, thẻ thành expired, báo CONFLICT', async () => {
  const card = await seedCard('mo-coi', { needPassword: true, pin: true })
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown) => Promise<unknown> }
  const orig = rt.internal
  rt.internal = async () => { throw new RuntimeError('NOT_FOUND', 'Thẻ không còn chờ duyệt', 404) }
  try {
    await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved', password: PW })).rejects.toMatchObject({ code: 'CONFLICT' })
  } finally { rt.internal = orig }
  const p = await pageOf('mo-coi')
  expect(p.publicKey).toBeNull(); expect(p.passwordHash).toBeNull(); expect(p.pinnedVersionId).toBeNull()
  expect(await cardState(card.id)).toBe('expired')
})

it('runtime lỗi khác 404 (500, lỗi mạng): hoàn lại đủ link như trước, thẻ expired, báo lỗi', async () => {
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown) => Promise<unknown> }
  const orig = rt.internal
  for (const [slug, err] of [['loi-500', new RuntimeError('INTERNAL', 'hỏng', 500)], ['loi-mang', new Error('fetch failed')]] as const) {
    const card = await seedCard(slug, { needPassword: true, pin: true, expiresAt: '2099-01-01T00:00:00.000Z' })
    rt.internal = async () => { throw err }
    try {
      await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved', password: PW })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
    } finally { rt.internal = orig }
    const p = await pageOf(slug)
    expect(p.publicKey).toBeNull(); expect(p.passwordHash).toBeNull(); expect(p.pinnedVersionId).toBeNull(); expect(p.expiresAt).toBeNull()
    expect(await cardState(card.id)).toBe('expired')
  }
  // Trang đã công khai trước đó: hoàn lại đúng khoá và mật khẩu cũ, không xoá.
  const before = await pageOf('doanh-so')
  const card = await seedCard('doanh-so', { needPassword: true })
  rt.internal = async () => { throw new RuntimeError('INTERNAL', 'hỏng', 500) }
  try {
    await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved', password: 'mat-khau-khac-000' })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
  } finally { rt.internal = orig }
  const after = await pageOf('doanh-so')
  expect(after.publicKey).toBe(before.publicKey); expect(after.passwordHash).toBe(before.passwordHash)
  expect(after.pinnedVersionId).toBe(before.pinnedVersionId); expect(after.expiresAt?.toISOString()).toBe(before.expiresAt?.toISOString())
})

it('runtime lỗi nhưng link đã đổi trong lúc chờ (đổi khoá): không hoàn lại đè lên thay đổi mới, thẻ vẫn expired', async () => {
  const card = await seedCard('doi-khoa-giua-chung')
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown, o?: unknown) => Promise<unknown> }
  const orig = rt.internal
  const rotated = 'khoa-doi-giua-chung-0123456789ab'
  rt.internal = async () => {
    await api.deps.systemDb.update(schema.appPage).set({ publicKey: rotated }).where(eq(schema.appPage.id, card.pageId))
    throw new RuntimeError('INTERNAL', 'hỏng', 500)
  }
  try {
    await expect(owner.apps.answerPublic({ cardId: card.id, decision: 'approved' })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
  } finally { rt.internal = orig }
  expect((await pageOf('doi-khoa-giua-chung')).publicKey).toBe(rotated)
  expect(await cardState(card.id)).toBe('expired')
})

it('lời gọi runtime apps/answer có hạn chờ (~10 giây)', async () => {
  const card = await seedCard('han-cho')
  const rt = api.deps.runtime as unknown as { internal: (p: string, b: unknown, o?: { timeoutMs?: number }) => Promise<unknown> }
  const orig = rt.internal
  let opts: { timeoutMs?: number } | undefined
  rt.internal = async (_p, _b, o) => { opts = o; return { ok: true } }
  try { await owner.apps.answerPublic({ cardId: card.id, decision: 'approved' }) } finally { rt.internal = orig }
  expect(opts?.timeoutMs).toBe(10_000)
})

it('duyệt lại khi hạn hiện có của trang đã qua và thẻ không đòi hạn: bỏ hạn để link mở được', async () => {
  const card = await seedCard('han-cu-qua')
  await owner.apps.answerPublic({ cardId: card.id, decision: 'approved' })
  await api.deps.systemDb.update(schema.appPage).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(schema.appPage.id, card.pageId))
  const c2 = await seedCard('han-cu-qua', { expiresAt: null })
  await owner.apps.answerPublic({ cardId: c2.id, decision: 'approved' })
  expect((await pageOf('han-cu-qua')).expiresAt).toBeNull()
  // Hạn hiện có còn hiệu lực thì vẫn giữ.
  await api.deps.systemDb.update(schema.appPage).set({ expiresAt: new Date('2099-03-01T00:00:00.000Z') }).where(eq(schema.appPage.id, card.pageId))
  const c3 = await seedCard('han-cu-qua', { expiresAt: null })
  await owner.apps.answerPublic({ cardId: c3.id, decision: 'approved' })
  expect((await pageOf('han-cu-qua')).expiresAt?.toISOString()).toBe('2099-03-01T00:00:00.000Z')
})
