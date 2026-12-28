import { afterAll, beforeAll, expect, test } from 'vitest'
import { hashSignupToken, schema } from '@aris/db'
import { eq } from 'drizzle-orm'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, owner: ReturnType<typeof rpcClient>
beforeAll(async () => { api = await startTestApi(); owner = rpcClient(api, await api.signUp('owner@anphat.vn', 'Minh Anh')) })
afterAll(async () => { await api?.close() })

test('owner mời; người được mời đăng ký thì vào đúng tổ chức với vai trò member', async () => {
  const { invitationId } = await owner.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  expect(invitationId).toBeTruthy()
  const bao = rpcClient(api, await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'))
  const me = await bao.me.get()
  const ownerMe = await owner.me.get()
  expect(me.org.id).toBe(ownerMe.org.id)
  expect(me.role).toBe('member')
  expect((await bao.spaces.list()).map((s) => s.name)).toEqual(['Cá nhân'])
  const members = await owner.members.list()
  expect(members.map((m) => [m.email, m.role]).sort()).toEqual([['bao@anphat.vn', 'member'], ['owner@anphat.vn', 'owner']])
})

test('member không được mời người khác', async () => {
  const bao = rpcClient(api, await (async () => {
    const res = await api.request('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' }, body: JSON.stringify({ email: 'bao@anphat.vn', password: 'mat-khau-dai-123' }) })
    return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
  })())
  await expect(bao.members.invite({ email: 'x@anphat.vn', role: 'member' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('space Cá nhân của hai người cùng tổ chức vẫn cách ly với nhau', async () => {
  const ownerSpaces = await owner.spaces.list()
  const ownerBots = await owner.bots.list({})
  expect(ownerSpaces).toHaveLength(1)
  expect(ownerBots.map((b) => b.name)).toEqual(['Aris'])
})

test('lời mời trả liên kết chép được; DB và nhật ký không giữ mã gốc', async () => {
  const { invitationId, inviteUrl } = await owner.members.invite({ email: 'link@anphat.vn', role: 'member' })
  expect(inviteUrl.startsWith('http://localhost:3100/sign-up#invite=')).toBe(true)
  const token = inviteUrl.split('#invite=')[1]!
  const [row] = await api.deps.systemDb.select().from(schema.invitation).where(eq(schema.invitation.id, invitationId))
  expect(row!.tokenHash).toBe(hashSignupToken(token))
  expect(JSON.stringify(row) + JSON.stringify(await api.deps.systemDb.select().from(schema.auditEvent))).not.toContain(token)
})
