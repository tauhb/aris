// N1: bản tự cài chỉ tạo tài khoản bằng liên kết nhận quyền chủ hoặc liên kết mời (ARIS_SIGNUP=invite).
import { eq } from 'drizzle-orm'
import { createOwnerClaim, hashSignupToken, newSignupToken, schema } from '@aris/db'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { loadEnv } from '../src/env.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
beforeAll(async () => { api = await startTestApi({ env: { ARIS_SIGNUP: 'invite' } }) })
afterAll(async () => { await api?.close() })
beforeEach(async () => {
  const db = api.deps.systemDb
  await db.delete(schema.organization); await db.delete(schema.user); await db.delete(schema.ownerClaim); await db.delete(schema.verification)
})

const HEAD = { 'content-type': 'application/json', origin: 'http://localhost:3100' }
const post = (path: string, body: unknown, token?: string) => api.request(path, { method: 'POST', headers: { ...HEAD, ...(token ? { 'x-aris-signup-token': token } : {}) }, body: JSON.stringify(body) })
const signUp = (email: string, token?: string) => post('/api/auth/sign-up/email', { email, password: 'mat-khau-dai-123', name: 'Người Thử' }, token)
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
const usersOf = async (email: string) => api.deps.systemDb.select().from(schema.user).where(eq(schema.user.email, email))
const codeOf = async (res: Response) => ((await res.json()) as { code?: string }).code
const rows = async () => ({ users: (await api.deps.systemDb.select().from(schema.user)).length, orgs: (await api.deps.systemDb.select().from(schema.organization)).length })

async function owner() {
  const res = await signUp('chu@anphat.vn', await createOwnerClaim(api.deps.systemDb))
  expect(res.status).toBe(200)
  const rpc = rpcClient(api, cookieOf(res))
  return { rpc, me: await rpc.me.get() }
}
/** Lời mời có mã, như members.invite ghi. */
async function invite(email: string, o: { orgId: string; inviterId: string; role?: string; expiresAt?: Date; status?: string; noToken?: boolean }) {
  const token = newSignupToken()
  await api.deps.systemDb.insert(schema.invitation).values({
    id: crypto.randomUUID(), organizationId: o.orgId, email, role: o.role ?? 'member', status: o.status ?? 'pending',
    expiresAt: o.expiresAt ?? new Date(Date.now() + 3600_000), inviterId: o.inviterId, tokenHash: o.noToken ? null : hashSignupToken(token),
  })
  return token
}

test('người lạ không có mã: không tạo được tài khoản bằng mật khẩu', async () => {
  const res = await signUp('la@ngoai.vn')
  expect(res.status).toBe(403)
  expect(await codeOf(res)).toBe('INVITE_REQUIRED')
  expect(await usersOf('la@ngoai.vn')).toEqual([])
})

test('người lạ xin mã qua email: không gửi thư, không tạo được tài khoản', async () => {
  const before = api.deps.mailer.outbox.length
  await post('/api/auth/email-otp/send-verification-otp', { email: 'otp@ngoai.vn', type: 'sign-in' })
  expect(api.deps.mailer.outbox.length).toBe(before)
  const res = await post('/api/auth/sign-in/email-otp', { email: 'otp@ngoai.vn', otp: '000000' })
  expect(res.status).toBeGreaterThanOrEqual(400)
  expect(await usersOf('otp@ngoai.vn')).toEqual([])
})

test('nhận quyền chủ: thành owner của công ty mới, mã dùng một lần', async () => {
  const token = await createOwnerClaim(api.deps.systemDb)
  const res = await signUp('chu@anphat.vn', token)
  expect(res.status).toBe(200)
  expect((await rpcClient(api, cookieOf(res)).me.get()).role).toBe('owner')
  const again = await signUp('chu2@anphat.vn', token)
  expect(again.status).toBe(403)
  expect(await codeOf(again)).toBe('INVITE_INVALID')
  expect(await rows()).toEqual({ users: 1, orgs: 1 })
})

test('hai lượt song song cùng mã nhận quyền chủ: một chủ, một công ty, không sót người dùng', async () => {
  const token = await createOwnerClaim(api.deps.systemDb)
  const [a, b] = await Promise.all([signUp('a@anphat.vn', token), signUp('b@anphat.vn', token)])
  expect([a.status, b.status].sort()).toEqual([200, 403])
  expect(await rows()).toEqual({ users: 1, orgs: 1 })
})

test('biết email được mời mà thiếu mã, hoặc có mã mà sai email: bị từ chối', async () => {
  const { me } = await owner()
  const token = await invite('moi@anphat.vn', { orgId: me.org.id, inviterId: me.user.id })
  const bare = await signUp('moi@anphat.vn')
  expect(bare.status).toBe(403)
  const other = await signUp('khac@anphat.vn', token)
  expect(other.status).toBe(403)
  expect(await codeOf(other)).toBe('INVITE_EMAIL_MISMATCH')
  expect((await rows()).users).toBe(1)
})

test('mã mời đúng email: vào đúng công ty, đúng vai; dùng lại bị từ chối', async () => {
  const { me } = await owner()
  const token = await invite('qtv@anphat.vn', { orgId: me.org.id, inviterId: me.user.id, role: 'admin' })
  const res = await signUp('qtv@anphat.vn', token)
  expect(res.status).toBe(200)
  const joined = await rpcClient(api, cookieOf(res)).me.get()
  expect(joined.org.id).toBe(me.org.id)
  expect(joined.role).toBe('admin')
  expect((await api.deps.systemDb.select().from(schema.invitation)).map((i) => i.status)).toEqual(['accepted'])
})

test('mã hết hạn, đã huỷ, hay lời mời không có mã: bị từ chối', async () => {
  const { me } = await owner()
  const base = { orgId: me.org.id, inviterId: me.user.id }
  for (const bad of [await invite('h@anphat.vn', { ...base, expiresAt: new Date(Date.now() - 1000) }), await invite('h@anphat.vn', { ...base, status: 'canceled' }), await invite('h@anphat.vn', { ...base, status: 'accepted' })]) {
    expect(await codeOf(await signUp('h@anphat.vn', bad))).toBe('INVITE_INVALID')
  }
  await invite('k@anphat.vn', { ...base, noToken: true })
  expect((await signUp('k@anphat.vn')).status).toBe(403)
  expect((await rows()).users).toBe(1)
})

test('người đã có tài khoản đăng nhập bằng mật khẩu và OTP như thường', async () => {
  await owner()
  expect((await post('/api/auth/sign-in/email', { email: 'chu@anphat.vn', password: 'mat-khau-dai-123' })).status).toBe(200)
  await post('/api/auth/email-otp/send-verification-otp', { email: 'chu@anphat.vn', type: 'sign-in' })
  const otp = /\b(\d{6})\b/.exec(api.deps.mailer.outbox.at(-1)!.text)![1]
  expect((await post('/api/auth/sign-in/email-otp', { email: 'chu@anphat.vn', otp })).status).toBe(200)
})

test('dựng công ty lỗi giữa chừng: người dùng bị xoá, mã còn dùng được', async () => {
  const token = await createOwnerClaim(api.deps.systemDb)
  await api.deps.systemDb.execute(`ALTER TABLE space_key ADD CONSTRAINT tmp_block CHECK (false) NOT VALID`)
  try {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await signUp('loi@anphat.vn', token)).status).toBeGreaterThanOrEqual(400)
    // Có dấu vết cho người vận hành, không kèm mã hay tham số truy vấn.
    const said = log.mock.calls.flat().join(' ')
    log.mockRestore()
    expect(said).toContain('[signup]')
    expect(said).toContain('23514')
    expect(said).not.toContain(token)
    expect(await rows()).toEqual({ users: 0, orgs: 0 })
  } finally { await api.deps.systemDb.execute(`ALTER TABLE space_key DROP CONSTRAINT tmp_block`) }
  expect((await signUp('loi@anphat.vn', token)).status).toBe(200)
})

test('GET /api/signup chỉ trả chế độ', async () => {
  expect(await (await api.request('/api/signup')).json()).toEqual({ mode: 'invite' })
})

test('ARIS_SIGNUP sai giá trị thì không khởi động; không đặt là open', () => {
  const base = { DATABASE_URL: 'x', APP_DATABASE_URL: 'x', ARIS_MASTER_KEY: Buffer.alloc(32).toString('base64'), BETTER_AUTH_SECRET: 'x' }
  expect(loadEnv(base).signupMode).toBe('open')
  expect(() => loadEnv({ ...base, ARIS_SIGNUP: 'invtie' })).toThrow(/ARIS_SIGNUP/)
})

test('mời lại cùng email: liên kết cũ hỏng, chỉ liên kết mới dùng được', async () => {
  const { rpc } = await owner()
  const first = (await rpc.members.invite({ email: 'lai@anphat.vn', role: 'admin' })).inviteUrl.split('=')[1]!
  const second = (await rpc.members.invite({ email: 'lai@anphat.vn', role: 'member' })).inviteUrl.split('=')[1]!
  expect(await codeOf(await signUp('lai@anphat.vn', first))).toBe('INVITE_INVALID')
  const res = await signUp('lai@anphat.vn', second)
  expect(res.status).toBe(200)
  expect((await rpcClient(api, cookieOf(res)).me.get()).role).toBe('member')
})

// Người bị gỡ khỏi công ty còn tài khoản: đăng nhập rồi mới nhận được lời mời mới.
async function removedMember() {
  const boss = await owner()
  const first = (await boss.rpc.members.invite({ email: 'cu@anphat.vn', role: 'admin' })).inviteUrl.split('=')[1]!
  const res = await signUp('cu@anphat.vn', first)
  const cookie = cookieOf(res)
  const me = await rpcClient(api, cookie).me.get()
  await api.deps.systemDb.delete(schema.member).where(eq(schema.member.userId, me.user.id))
  const again = (await boss.rpc.members.invite({ email: 'cu@anphat.vn', role: 'member' })).inviteUrl.split('=')[1]!
  return { boss, cookie, me, token: again }
}
const rejoin = (token: string | undefined, cookie?: string) => api.request('/api/signup/rejoin', { method: 'POST', headers: { ...HEAD, ...(cookie ? { cookie } : {}), ...(token ? { 'x-aris-signup-token': token } : {}) } })
const membersOf = async (userId: string) => api.deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, userId))

test('người bị gỡ, đăng nhập rồi nhận lời mời mới: vào lại đúng vai, không dựng bot mới', async () => {
  const { cookie, me, token } = await removedMember()
  const bots = (await api.deps.systemDb.select().from(schema.bot)).length
  expect((await rejoin(token, cookie)).status).toBe(200)
  expect((await rpcClient(api, cookie).me.get()).role).toBe('member')
  expect((await api.deps.systemDb.select().from(schema.bot)).length).toBe(bots)
  expect(await membersOf(me.user.id)).toHaveLength(1)
})

test('rejoin: chỉ có liên kết mà không đăng nhập thì không vào được; đăng ký lại vẫn 422', async () => {
  const { me, token } = await removedMember()
  expect((await rejoin(token)).status).toBe(401)
  expect((await signUp('cu@anphat.vn', token)).status).toBe(422)
  expect(await membersOf(me.user.id)).toEqual([])
})

test('rejoin: phiên của email khác, mã hỏng, mã nhận quyền chủ đều bị từ chối', async () => {
  const { boss, cookie, me, token } = await removedMember()
  const bossCookie = cookieOf(await post('/api/auth/sign-in/email', { email: 'chu@anphat.vn', password: 'mat-khau-dai-123' }))
  expect((await rejoin(token, bossCookie)).status).toBe(409)
  const forOther = await invite('khac@anphat.vn', { orgId: boss.me.org.id, inviterId: boss.me.user.id })
  expect((await rejoin(forOther, cookie)).status).toBe(403)
  for (const bad of [await createOwnerClaim(api.deps.systemDb).catch(() => 'khong-co'), 'sai', await invite('cu@anphat.vn', { orgId: boss.me.org.id, inviterId: boss.me.user.id, status: 'canceled' })]) {
    expect((await rejoin(bad, cookie)).status).toBe(403)
  }
  expect((await rejoin(undefined, cookie)).status).toBe(403)
  expect(await membersOf(me.user.id)).toEqual([])
  expect((await rejoin(token, cookie)).status).toBe(200)
})

test('rejoin: hai lượt song song chỉ thêm một thành viên', async () => {
  const { cookie, me, token } = await removedMember()
  const codes = (await Promise.all([rejoin(token, cookie), rejoin(token, cookie)])).map((r) => r.status).sort()
  expect(codes).toEqual([200, 409])
  expect(await membersOf(me.user.id)).toHaveLength(1)
})
