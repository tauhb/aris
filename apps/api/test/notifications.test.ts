// apps/api/test/notifications.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { notify, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, m: ReturnType<typeof rpcClient>, orgId: string, aId: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Bảo'))
  await a.members.invite({ email: 'm@anphat.vn', role: 'member' })
  m = rpcClient(api, await api.signUp('m@anphat.vn', 'Lan'))
})
afterAll(async () => { await api?.close() })

describe('notifications RPC', () => {
  it('list, unread, critical, markRead', async () => {
    await notify(api.deps.systemDb, { orgId, userIds: [aId], type: 'budget.exceeded', title: 'Công ty đã chạm trần', body: 'x', link: '/admin/budget', actions: [{ id: 'raise', label: 'Nâng trần', link: '/admin/budget' }], dedupeKey: 'k1' })
    await notify(api.deps.systemDb, { orgId, userIds: [aId], type: 'budget.warning', title: 'Bot Tín 80%', body: 'y', dedupeKey: 'k2' })
    const u = await a.notifications.unread({})
    expect(u.count).toBe(2)
    expect(u.critical.map((c) => c.title)).toEqual(['Công ty đã chạm trần'])
    const l = await a.notifications.list({})
    expect(l.items.map((i) => i.title)).toEqual(['Bot Tín 80%', 'Công ty đã chạm trần'])
    expect(l.items[1]!.actions).toEqual([{ id: 'raise', label: 'Nâng trần', link: '/admin/budget' }])
    await a.notifications.markRead({ ids: [l.items[0]!.id] })
    expect((await a.notifications.unread({})).count).toBe(1)
    await a.notifications.markRead({ all: true })
    expect((await a.notifications.unread({})).count).toBe(0)
  })
  it('người công ty khác không thấy', async () => {
    expect((await b.notifications.list({})).items).toEqual([])
  })
  it('watch trả sớm khi có thông báo mới', async () => {
    const started = Date.now()
    const p = a.notifications.watch({})
    setTimeout(() => { void notify(api.deps.systemDb, { orgId, userIds: [aId], type: 'budget.warning', title: 'Mới', body: '', dedupeKey: 'k3' }) }, 300)
    expect(await p).toEqual({ changed: true })
    expect(Date.now() - started).toBeLessThan(10_000)
  })
  it('watch trả changed: true dù thông báo đến ngay sau khi gọi', async () => {
    const p = a.notifications.watch({})
    setTimeout(() => { void notify(api.deps.systemDb, { orgId, userIds: [aId], type: 'budget.warning', title: 'Ngay', body: '', dedupeKey: 'k4' }) }, 50)
    expect(await p).toEqual({ changed: true })
  })
  it('cài đặt cá nhân: ô bắt buộc bị khoá, đổi email được, reset về mặc định', async () => {
    const p = await a.notifications.prefs({})
    expect(p.cells.find((c) => c.type === 'budget.exceeded' && c.channel === 'in_app')).toMatchObject({ enabled: true, locked: true })
    await expect(a.notifications.setPref({ type: 'budget.exceeded', channel: 'in_app', enabled: false })).rejects.toThrow(/Luôn bật/)
    await a.notifications.setPref({ type: 'budget.warning', channel: 'email', enabled: false })
    expect((await a.notifications.prefs({})).cells.find((c) => c.type === 'budget.warning' && c.channel === 'email')).toMatchObject({ enabled: false, changed: true })
    await a.notifications.resetPrefs({})
    expect((await a.notifications.prefs({})).cells.find((c) => c.type === 'budget.warning' && c.channel === 'email')).toMatchObject({ enabled: true, changed: false })
  })
  it('admin: mặc định công ty và giờ tóm tắt; thành viên bị chặn', async () => {
    await a.admin.notifications.setPref({ type: 'budget.warning', channel: 'email', enabled: false })
    await a.admin.notifications.setDigestHour({ hour: 17 })
    const p = await a.admin.notifications.prefs({})
    expect(p).toMatchObject({ timezone: 'Asia/Ho_Chi_Minh', digestHour: 17 })
    expect(p.cells.find((c) => c.type === 'budget.warning' && c.channel === 'email')!.enabled).toBe(false)
    const [row] = await api.deps.systemDb.select().from(schema.notificationPref).where(and(eq(schema.notificationPref.orgId, orgId), eq(schema.notificationPref.type, 'budget.warning')))
    expect(row).toMatchObject({ userId: null, enabled: false })
    await expect(a.admin.notifications.setDigestHour({ hour: 24 })).rejects.toThrow()
  })
  it('thành viên thường bị chặn mọi RPC admin.notifications', async () => {
    await expect(m.admin.notifications.prefs({})).rejects.toThrow(/quản trị/)
    await expect(m.admin.notifications.setPref({ type: 'budget.warning', channel: 'email', enabled: true })).rejects.toThrow(/quản trị/)
    await expect(m.admin.notifications.setDigestHour({ hour: 9 })).rejects.toThrow(/quản trị/)
  })
  it('cài đặt của người này không đổi cài đặt người kia', async () => {
    await m.notifications.setPref({ type: 'budget.warning', channel: 'in_app', enabled: false })
    const cell = (p: Awaited<ReturnType<typeof a.notifications.prefs>>) => p.cells.find((c) => c.type === 'budget.warning' && c.channel === 'in_app')!
    expect(cell(await m.notifications.prefs({}))).toMatchObject({ enabled: false, changed: true })
    expect(cell(await a.notifications.prefs({}))).toMatchObject({ enabled: true, changed: false })
  })
})
