// NC21b: sửa lỗi review cuối nhánh (I1 steer, I3 Theo dõi tách khỏi routine chung, M2 số đếm nhất quán).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { putConnection, schema, withTenant } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>
let orgId: string, aId: string, bId: string, spaceId: string, botId: string, wa: string, wb: string
const sys = () => api.deps.systemDb

async function connectGoogle(userId: string, label: string) {
  const [gmail] = await sys().select().from(schema.connector).where(and(eq(schema.connector.orgId, orgId), eq(schema.connector.kind, 'google_gmail')))
  const connectorId = gmail?.id ?? (await sys().insert(schema.connector).values({ orgId, kind: 'google_gmail', label: 'Gmail', createdBy: aId }).returning())[0]!.id
  await withTenant(api.deps.appDb, { userId, orgId }, (tx) => putConnection(tx, api.deps.env.masterKey, { orgId, connectorId, userId, accountLabel: label, access: 'AT', refresh: 'RT', expiresAt: null, scopes: [] }))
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
  await connectGoogle(aId, 'a@anphat.vn'); await connectGoogle(bId, 'b@anphat.vn')
  wa = (await a.today.watches.create({ botId, instruction: 'Báo thư quan trọng của sếp', schedule: { kind: 'hourly' } })).id
  wb = (await b.today.watches.create({ botId, instruction: 'Báo thư riêng của Lan', schedule: { kind: 'daily', at: '08:30' } })).id
})
afterAll(async () => { await api?.close() })

describe('I1: tin web không lái vào lượt Theo dõi đang chạy', () => {
  it('lượt có trần lượt model: tin mới thành followup xếp hàng; lượt thường vẫn steer', async () => {
    await seedCredential(api, { id: 'cred', orgId, ownerId: aId, models: ['m'] })
    await sys().update(schema.bot).set({ modelProvider: 'cred', modelId: 'm' }).where(eq(schema.bot.id, botId))
    const send = (text: string) => a.threads.send({ botId, text, clientNonce: crypto.randomUUID() })
    const runStatus = async (id: string) => (await sys().select().from(schema.run).where(eq(schema.run.id, id)))[0]!.status

    const first = await send('xin chào')
    expect(first.mode).toBe('followup')
    // Lượt đầu là lượt Theo dõi giả: có trần lượt model.
    await sys().update(schema.run).set({ maxModelCalls: 3 }).where(eq(schema.run.id, first.runId))
    const second = await send('nhắn trong lúc Theo dõi chạy')
    expect(second.mode).toBe('followup')
    expect(second.runId).not.toBe(first.runId)
    expect(await runStatus(second.runId)).toBe('waiting')
    expect(runtimeCalls(api).filter(([n]) => n === 'prompt').at(-1)![1]).toMatchObject({ runId: second.runId, mode: 'queue' })

    // Đối chứng: lượt không có trần vẫn nhận steer.
    for (const id of [first.runId, second.runId]) await sys().update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, id))
    const third = await send('lượt thường')
    const fourth = await send('nhắn thêm')
    expect(fourth).toMatchObject({ mode: 'steer', runId: third.runId })
  })
})

describe('I3: Theo dõi chỉ quản lý qua today.watches', () => {
  it('routines.list theo bot và theo space không có Theo dõi (kể cả chủ bot/admin)', async () => {
    const byBot = await a.routines.list({ botId })
    const bySpace = await a.routines.list({ spaceId })
    for (const l of [byBot, bySpace]) expect(l.items.map((i) => i.id)).not.toEqual(expect.arrayContaining([wa]))
    expect([...byBot.items, ...bySpace.items].some((i) => i.id === wa || i.id === wb)).toBe(false)
  })

  it('get/update/setEnabled/runNow/delete trên Theo dõi: NOT_FOUND, dòng không đổi', async () => {
    for (const id of [wa, wb]) for (const who of [a, b]) {
      await expect(who.routines.get({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
      await expect(who.routines.update({ id, name: 'Đổi tên' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
      await expect(who.routines.setEnabled({ id, enabled: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
      await expect(who.routines.runNow({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
      await expect(who.routines.delete({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    }
    const rows = await sys().select().from(schema.routine).where(eq(schema.routine.id, wb))
    expect(rows[0]).toMatchObject({ enabled: true, archivedAt: null, kind: 'watch_account' })
    expect(rows[0]!.name).not.toBe('Đổi tên')
  })

  it('lịch Theo dõi bị đổi lạ không làm hỏng today.watches.list và overview (coi như mỗi giờ)', async () => {
    await sys().update(schema.routine).set({ trigger: { kind: 'once', at: '2030-01-01T00:00:00.000Z' } }).where(eq(schema.routine.id, wb))
    const l = await b.today.watches.list()
    expect(l.watches.find((w) => w.id === wb)).toMatchObject({ schedule: { kind: 'hourly' } })
    expect((await b.today.overview()).watches.map((w) => w.id)).toContain(wb)
    await sys().update(schema.routine).set({ trigger: { kind: 'schedule', every: 'day', at: '08:30' } }).where(eq(schema.routine.id, wb))
  })
})

describe('M2: huy hiệu, overview và bản tin dùng cùng bộ lọc space', () => {
  it('người rời space: mục Theo dõi của họ không còn tính ở huy hiệu', async () => {
    await sys().insert(schema.watchItem).values({ orgId, spaceId, userId: bId, routineId: wb, botId, title: 'Thư của Lan', summary: 'Tóm tắt', dedupeKey: 'm2' })
    const inSpace = { badge: (await b.today.badge()).count, overview: (await b.today.overview()).badge }
    expect(inSpace.badge).toBe(1)
    expect(inSpace.overview).toBe(1)
    await sys().delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, bId)))
    expect((await b.today.badge()).count).toBe(0)
    expect((await b.today.overview()).badge).toBe(0)
  })
})
