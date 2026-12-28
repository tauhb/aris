import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

const VALUE = `LEAK-${randomBytes(8).toString('hex')}`
let api: TestApi, ownerCookie: string, spaceId: string, secretId: string
const logs: string[] = []

const signIn = async (email: string) => {
  const res = await api.request('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' }, body: JSON.stringify({ email, password: 'mat-khau-dai-123' }) })
  expect(res.ok).toBe(true)
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
}
const sessionOf = async (cookie: string) => (await api.deps.auth.api.getSession({ headers: new Headers({ cookie }) }))!.session.id
const accessCount = async () => (await api.deps.systemDb.select().from(schema.secretAccess).where(eq(schema.secretAccess.secretId, secretId))).length

beforeAll(async () => {
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const orig = console[k].bind(console)
    vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')); orig(...a) })
  }
  api = await startTestApi()
  ownerCookie = await api.signUp('owner@anphat.vn', 'Minh Anh')
  const owner = rpcClient(api, ownerCookie)
  spaceId = (await owner.spaces.list())[0].id
  secretId = (await owner.secrets.create({ spaceId, name: 'api/token', value: VALUE })).id
})
afterAll(async () => { vi.restoreAllMocks(); await api?.close() })

test('phiên vừa đăng ký chưa xác nhận lại: PRECONDITION_FAILED kèm reauth, không ghi nhật ký', async () => {
  const owner = rpcClient(api, ownerCookie)
  await expect(owner.secrets.reveal({ id: secretId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', data: { reauth: true } })
  expect(await accessCount()).toBe(0)
})

test('đăng nhập lại bằng mật khẩu: xem được trong 5 phút, mỗi lần xem ghi secret_access', async () => {
  const cookie = await signIn('owner@anphat.vn')
  const owner = rpcClient(api, cookie)
  const r = await owner.secrets.reveal({ id: secretId })
  expect(r.value === VALUE).toBe(true)
  await owner.secrets.reveal({ id: secretId })
  expect(await accessCount()).toBe(2)
  const [row] = await api.deps.systemDb.select().from(schema.secretAccess).where(eq(schema.secretAccess.secretId, secretId)).limit(1)
  expect(row).toMatchObject({ action: 'reveal', spaceId })
  // Quá 5 phút thì phải xác nhận lại.
  await api.deps.systemDb.update(schema.session).set({ reauthAt: new Date(Date.now() - 6 * 60_000) }).where(eq(schema.session.id, await sessionOf(cookie)))
  await expect(owner.secrets.reveal({ id: secretId })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', data: { reauth: true } })
  expect(await accessCount()).toBe(2)
})

test('thành viên không phải người tạo, không phải admin: FORBIDDEN dù đã xác nhận lại', async () => {
  const owner = rpcClient(api, ownerCookie)
  await owner.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo')
  const [u] = await api.deps.systemDb.select().from(schema.user).where(eq(schema.user.email, 'bao@anphat.vn'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: u.id, orgId: (await rpcClient(api, ownerCookie).me.get()).org.id, role: 'member' })
  const bao = rpcClient(api, await signIn('bao@anphat.vn'))
  await expect(bao.secrets.reveal({ id: secretId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await accessCount()).toBe(2)
})

test('người tổ chức khác: NOT_FOUND', async () => {
  await api.signUp('la@khac.vn', 'Người lạ')
  const la = rpcClient(api, await signIn('la@khac.vn'))
  await expect(la.secrets.reveal({ id: secretId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('log của API không có giá trị bí mật ở ba dạng', () => {
  const all = logs.join('\n')
  const found = [VALUE, Buffer.from(VALUE).toString('base64').slice(0, 20), encodeURIComponent(VALUE)].filter((f) => all.includes(f))
  expect(found.length).toBe(0)
})
