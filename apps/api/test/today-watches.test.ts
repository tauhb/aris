// NC21b Task 6: API Theo dõi, mục Theo dõi trong Hôm nay, huy hiệu.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { putConnection, schema, withTenant } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>
let orgId: string, aId: string, bId: string, spaceId: string, botId: string
const sys = () => api.deps.systemDb

const seedItem = async (userId: string, routineId: string, title: string, key: string, urgent = false) => {
  const [r] = await sys().insert(schema.watchItem).values({ orgId, spaceId, userId, routineId, botId, title, summary: `Tóm tắt ${title}`, urgent, dedupeKey: key }).returning()
  return r!.id
}

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  await a.members.invite({ email: 'b@anphat.vn', role: 'member' })
  b = rpcClient(api, await api.signUp('b@anphat.vn', 'Lan'))
  bId = (await b.me.get()).user.id
  await sys().insert(schema.spaceMember).values({ spaceId, userId: bId, orgId, role: 'member' })
  const [gmail] = await sys().insert(schema.connector).values({ orgId, kind: 'google_gmail', label: 'Gmail', createdBy: aId }).returning()
  await withTenant(api.deps.appDb, { userId: aId, orgId }, (tx) => putConnection(tx, api.deps.env.masterKey, {
    orgId, connectorId: gmail!.id, userId: aId, accountLabel: 'a@anphat.vn', access: 'AT', refresh: 'RT', expiresAt: null, scopes: [],
  }))
})
afterAll(async () => { await api?.close() })

describe('today.watches', () => {
  let wid: string

  it('list: bot kèm cờ gmail/calendar; bot không có Gmail/Lịch bị create từ chối', async () => {
    const l = await a.today.watches.list()
    expect(l.watches).toEqual([])
    expect(l.bots.find((x) => x.id === botId)).toMatchObject({ name: 'Tín', gmail: true, calendar: false })
    // Người b không có kết nối Google nào: mọi bot đều không dùng được.
    const lb = await b.today.watches.list()
    expect(lb.bots.map((x) => x.id)).toContain(botId)
    expect(lb.bots.every((x) => !x.gmail && !x.calendar)).toBe(true)
  })

  it('create: bot có Gmail → hàng hourly; người chưa có Google → BAD_REQUEST', async () => {
    const w = await a.today.watches.create({ botId, instruction: 'Báo tôi thư quan trọng từ khách VIP', schedule: { kind: 'hourly' } })
    wid = w.id
    expect(w).toMatchObject({ name: 'Báo tôi thư quan trọng từ khách VIP', instruction: 'Báo tôi thư quan trọng từ khách VIP', botId, botName: 'Tín', schedule: { kind: 'hourly' }, enabled: true, lastRunAt: null })
    await expect(b.today.watches.create({ botId, instruction: 'Theo dõi thư', schedule: { kind: 'hourly' } })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Bot này chưa có Gmail hoặc Lịch dùng được cho bạn.' })
    expect((await a.today.watches.list()).watches.map((x) => x.id)).toEqual([wid])
  })

  it('người thứ hai không thấy, không sửa, không xoá Theo dõi của người đầu', async () => {
    expect((await b.today.watches.list()).watches).toEqual([])
    await expect(b.today.watches.update({ id: wid, enabled: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(b.today.watches.remove({ id: wid })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('update: daily 08:30 đặt nextRunAt 08:30 giờ người dùng; đổi lời cũng đổi tên; enabled:false tắt routine', async () => {
    await sys().insert(schema.userProfile).values({ userId: aId, orgId, timezone: 'Asia/Ho_Chi_Minh' }).onConflictDoUpdate({ target: schema.userProfile.userId, set: { timezone: 'Asia/Ho_Chi_Minh' } })
    const w2 = await a.today.watches.create({ botId, instruction: 'Nhắc lịch họp ngày mai', schedule: { kind: 'every3h' } })
    const u = await a.today.watches.update({ id: w2.id, schedule: { kind: 'daily', at: '08:30' }, instruction: '  Nhắc   lịch họp sáng mai ' })
    expect(u).toMatchObject({ schedule: { kind: 'daily', at: '08:30' }, name: 'Nhắc lịch họp sáng mai', instruction: 'Nhắc   lịch họp sáng mai' })
    const [r] = await sys().select().from(schema.routine).where(eq(schema.routine.id, w2.id))
    // timezone của routine là lúc tạo (mặc định Việt Nam); 08:30 giờ đó = 01:30 UTC.
    expect(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: r!.timezone }).format(r!.nextRunAt!)).toBe('08:30')
    const off = await a.today.watches.update({ id: w2.id, enabled: false })
    expect(off.enabled).toBe(false)
    const [r2] = await sys().select().from(schema.routine).where(eq(schema.routine.id, w2.id))
    expect(r2).toMatchObject({ enabled: false, nextRunAt: null })
    await a.today.watches.remove({ id: w2.id })
    expect((await a.today.watches.list()).watches.map((x) => x.id)).toEqual([wid])
    const [r3] = await sys().select().from(schema.routine).where(eq(schema.routine.id, w2.id))
    expect(r3!.archivedAt).not.toBeNull()
  })

  it('mười Theo dõi là trần: cái thứ mười một BAD_REQUEST', async () => {
    for (let i = 0; i < 9; i++) await a.today.watches.create({ botId, instruction: `Theo dõi số ${i}`, schedule: { kind: 'hourly' } })
    await expect(a.today.watches.create({ botId, instruction: 'Thêm một cái nữa', schedule: { kind: 'hourly' } })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('10') })
    for (const w of (await a.today.watches.list()).watches) if (w.id !== wid) await a.today.watches.remove({ id: w.id })
  })
})

describe('Hôm nay: mục Theo dõi và huy hiệu', () => {
  it('overview trả watchItems (gấp trước), cộng vào badge; xong thì biến mất; người khác không đụng được', async () => {
    const wid = (await a.today.watches.list()).watches[0]!.id
    const before = await a.today.overview()
    const badge0 = before.badge, nav0 = (await a.today.badge()).count
    const i1 = await seedItem(aId, wid, 'Thư thường', 'k1')
    const i2 = await seedItem(aId, wid, 'Thư gấp', 'k2', true)
    await seedItem(bId, wid, 'Của Lan', 'k3')
    const o = await a.today.overview()
    expect(o.watchItems.map((x) => x.id)).toEqual([i2, i1])
    expect(o.watchItems[0]).toMatchObject({ routineId: wid, botId, botName: 'Tín', title: 'Thư gấp', summary: 'Tóm tắt Thư gấp', urgent: true })
    expect(o.watches.map((x) => x.id)).toEqual([wid])
    expect(o.badge).toBe(badge0 + 2)
    expect((await a.today.badge()).count).toBe(nav0 + 2)
    await expect(b.today.watchItems.done({ id: i1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await a.today.watchItems.done({ id: i2 })).toEqual({ ok: true })
    await expect(a.today.watchItems.done({ id: i2 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const o2 = await a.today.overview()
    expect(o2.watchItems.map((x) => x.id)).toEqual([i1])
    expect(o2.badge).toBe(badge0 + 1)
    expect((await a.today.badge()).count).toBe(nav0 + 1)
  })
})

describe('Theo dõi: kết nối dùng được và huy hiệu nhất quán', () => {
  it('kết nối needs_reauth không tính là dùng được: gmail false, create bị từ chối', async () => {
    const [c] = await sys().select().from(schema.connector).where(eq(schema.connector.kind, 'google_gmail'))
    const id = (await withTenant(api.deps.appDb, { userId: bId, orgId }, (tx) => putConnection(tx, api.deps.env.masterKey, {
      orgId, connectorId: c!.id, userId: bId, accountLabel: 'b@anphat.vn', access: 'AT2', refresh: 'RT2', expiresAt: null, scopes: [],
    }))).id
    await sys().update(schema.connection).set({ status: 'needs_reauth' }).where(eq(schema.connection.id, id))
    expect((await b.today.watches.list()).bots.find((x) => x.id === botId)).toMatchObject({ gmail: false, calendar: false })
    await expect(b.today.watches.create({ botId, instruction: 'Theo dõi thư', schedule: { kind: 'hourly' } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await sys().update(schema.connection).set({ status: 'ok' }).where(eq(schema.connection.id, id))
    expect((await b.today.watches.list()).bots.find((x) => x.id === botId)).toMatchObject({ gmail: true })
  })

  it('mục của bot đã lưu trữ: overview và badge cùng không đếm', async () => {
    const wid = (await a.today.watches.list()).watches[0]!.id
    const extra = (await a.bots.create({ spaceId, name: 'Sắp lưu trữ' })).id
    const o0 = (await a.today.overview()).badge, n0 = (await a.today.badge()).count
    await sys().insert(schema.watchItem).values({ orgId, spaceId, userId: aId, routineId: wid, botId: extra, title: 'Mục bot cũ', summary: 's', dedupeKey: 'arch' })
    expect((await a.today.overview()).badge).toBe(o0 + 1)
    expect((await a.today.badge()).count).toBe(n0 + 1)
    await sys().update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, extra))
    const o = await a.today.overview()
    expect(o.watchItems.some((x) => x.botId === extra)).toBe(false)
    expect(o.badge).toBe(o0)
    expect((await a.today.badge()).count).toBe(n0)
  })
})
