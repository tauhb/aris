// NC21b Task 9: API "Kênh chat của bạn" (lấy mã, gỡ nối).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { schema, sealChannelCredential } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let orgId: string, aId: string, bId: string, spaceId: string, otherSpaceId: string
const sys = () => api.deps.systemDb

const seedChannel = async (id: string, kind: string, o: { audience?: 'guest' | 'member'; sp?: string; name?: string; externalRef?: string | null; status?: string } = {}) => {
  await sys().insert(schema.channel).values({
    id, orgId, spaceId: o.sp ?? spaceId, ownerId: aId, kind, name: o.name ?? `Kênh ${id}`, autoReplyStrangers: false,
    credential: sealChannelCredential(api.deps.env.masterKey, id, { kind: 'telegram', token: 't', webhookSecret: 'w' } as never),
    audience: o.audience ?? 'member', externalRef: o.externalRef === undefined ? null : o.externalRef, status: o.status ?? 'connected',
  })
}

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  otherSpaceId = (await a.spaces.create({ name: 'Kho' })).id
  await a.members.invite({ email: 'b@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  b = rpcClient(api, await api.signUp('b@anphat.vn', 'Lan'))
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Hùng'))
  bId = (await b.me.get()).user.id
  await sys().insert(schema.spaceMember).values({ spaceId, userId: bId, orgId, role: 'member' })
  await seedChannel('chtg1', 'telegram', { name: 'Shop Bot', externalRef: '@shop_bot' })
  await seedChannel('chlark', 'lark')
  await seedChannel('chzalo', 'zalo_bot', { name: 'Zalo Bot An Phát' })
  await seedChannel('chguest', 'telegram', { audience: 'guest', externalRef: '@khach_bot' })
  await seedChannel('chother', 'telegram', { sp: otherSpaceId, externalRef: '@kho_bot' })
  await seedChannel('chdown', 'telegram', { status: 'disconnected', externalRef: '@chet_bot' })
  await seedChannel('chzp', 'zalo_personal', { name: 'Zalo cá nhân', externalRef: '9000000001' })
})
afterAll(async () => { await api?.close() })

describe('notifications.chatLinks', () => {
  it('list: chỉ kênh member, nối được, trong space của mình; botHandle theo loại', async () => {
    const l = (await b.notifications.chatLinks.list()).links
    expect(l.map((x) => x.channelId).sort()).toEqual(['chlark', 'chtg1', 'chzalo', 'chzp'])
    expect(l.find((x) => x.channelId === 'chtg1')).toMatchObject({ kind: 'telegram', channelName: 'Shop Bot', botHandle: '@shop_bot', linked: false, linkedAt: null, byCode: true })
    expect(l.find((x) => x.channelId === 'chlark')).toMatchObject({ byCode: false, botHandle: 'Kênh chlark' })
    expect(l.find((x) => x.channelId === 'chzp')?.botHandle).toBe('Zalo cá nhân') // không lộ uid Zalo
    expect((await c.notifications.chatLinks.list()).links).toEqual([])
  })

  it('issue: trả 6 số, chỉ lưu băm; Lark → NOT_FOUND; kênh ngoài space → NOT_FOUND', async () => {
    const r = await b.notifications.chatLinks.issue({ channelId: 'chtg1' })
    expect(r.code).toMatch(/^\d{6}$/)
    expect(new Date(r.expiresAt).getTime()).toBeGreaterThan(Date.now())
    const [row] = await sys().select().from(schema.channelLinkCode).where(and(eq(schema.channelLinkCode.channelId, 'chtg1'), eq(schema.channelLinkCode.userId, bId)))
    expect(row?.codeHash).toBeTruthy()
    expect(JSON.stringify(row)).not.toContain(r.code)
    await expect(b.notifications.chatLinks.issue({ channelId: 'chlark' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(b.notifications.chatLinks.issue({ channelId: 'chother' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(b.notifications.chatLinks.issue({ channelId: 'chguest' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(c.notifications.chatLinks.issue({ channelId: 'chtg1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('issue: quá 5 lần trong 10 phút thì BAD_REQUEST', async () => {
    for (let i = 0; i < 3; i++) await b.notifications.chatLinks.issue({ channelId: 'chzalo' }) // đã dùng 1 lần ở test trước, tổng 4
    await b.notifications.chatLinks.issue({ channelId: 'chzalo' }) // lần 5
    await expect(b.notifications.chatLinks.issue({ channelId: 'chzalo' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Bạn lấy mã quá nhiều lần, thử lại sau ít phút.' })
  })

  it('unlink: chỉ xoá link của mình; kênh chưa nối vẫn ok; list phản ánh linked', async () => {
    await sys().insert(schema.channelMemberLink).values([
      { channelId: 'chtg1', externalUserId: 'tg-b', userId: bId, orgId, email: 'b@anphat.vn' },
      { channelId: 'chtg1', externalUserId: 'tg-a', userId: aId, orgId, email: 'a@anphat.vn' },
    ])
    const l = (await b.notifications.chatLinks.list()).links.find((x) => x.channelId === 'chtg1')
    expect(l).toMatchObject({ linked: true, byCode: true })
    expect(l?.linkedAt).toMatch(/^\d{4}-/)
    expect(await b.notifications.chatLinks.unlink({ channelId: 'chtg1' })).toEqual({ ok: true })
    const left = await sys().select().from(schema.channelMemberLink).where(eq(schema.channelMemberLink.channelId, 'chtg1'))
    expect(left.map((x) => x.userId)).toEqual([aId])
    expect(await b.notifications.chatLinks.unlink({ channelId: 'chtg1' })).toEqual({ ok: true })
    expect((await b.notifications.chatLinks.list()).links.find((x) => x.channelId === 'chtg1')?.linked).toBe(false)
  })
})
