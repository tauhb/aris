// apps/api/test/notifications-worker.test.ts
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { createMailer } from '@aris/mail'
import { createDb, notify, runMigrations, schema, type Db } from '@aris/db'
import { emailAdapter, inAppAdapter, type NotificationAdapter } from '../src/notifications/adapters.ts'
import { NotificationWorker } from '../src/notifications/worker.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
let clock = new Date('2026-11-25T03:00:00Z')
const now = () => clock

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn', emailVerified: true }, { id: 'u2', name: 'U2', email: 'u2@x.vn', emailVerified: false }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  // Worker chỉ gửi cho người còn trong công ty.
  await sys.insert(schema.member).values(['u1', 'u2'].map((u) => ({ id: `m-${u}`, organizationId: 'o1', userId: u, role: 'member' })))
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.notification); clock = new Date('2026-11-25T03:00:00Z') })

const drain = async (w: NotificationWorker) => { while (await w.tick()) {} }
const deliveries = () => sys.select().from(schema.notificationDelivery)

describe('NotificationWorker', () => {
  it('critical: in_app sent, email gửi ngay tới người đã xác minh', async () => {
    const mailer = createMailer({ from: 'aris@x.vn' })
    const w = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.exceeded', title: 'Công ty đã chạm trần', body: 'Đã dùng 30.050.000 đ.', link: '/admin/budget', dedupeKey: 'a', now: clock })
    await drain(w)
    expect((await deliveries()).map((d) => d.state).sort()).toEqual(['sent', 'sent'])
    expect(mailer.outbox.at(-1)).toMatchObject({ to: 'u1@x.vn', subject: '[Aris] Công ty đã chạm trần' })
    expect(mailer.outbox.at(-1)!.text).toContain('https://aris.vn/admin/budget')
  })
  it('người đã bị gỡ khỏi công ty: không gửi email, không để hàng đợi treo', async () => {
    const mailer = createMailer({ from: 'aris@x.vn' })
    const w = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.exceeded', title: 'T', body: 'B', dedupeKey: 'gone', now: clock })
    await sys.delete(schema.member).where(eq(schema.member.userId, 'u1'))
    try {
      await drain(w)
      expect((await deliveries()).map((d) => d.state)).toEqual(['skipped', 'skipped'])
      expect(mailer.outbox).toHaveLength(0)
    } finally { await sys.insert(schema.member).values({ id: 'm-u1', organizationId: 'o1', userId: 'u1', role: 'member' }) }
  })
  it('chưa xác minh email thì skipped', async () => {
    const mailer = createMailer({ from: 'aris@x.vn' })
    const w = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    await notify(sys, { orgId: 'o1', userIds: ['u2'], type: 'budget.exceeded', title: 'T', body: 'B', dedupeKey: 'b', now: clock })
    await drain(w)
    const email = (await deliveries()).find((d) => d.channel === 'email')!
    expect(email.state).toBe('skipped')
  })
  it('tóm tắt: chưa tới giờ thì chưa gửi; tới giờ gom thành một thư', async () => {
    const mailer = createMailer({ from: 'aris@x.vn' })
    const w = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.warning', title: 'Phòng A 80%', body: 'x', dedupeKey: 'c1', now: clock })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.warning', title: 'Bot Tín 80%', body: 'y', dedupeKey: 'c2', now: clock })
    const before = mailer.outbox.length
    await drain(w)
    expect(mailer.outbox.length).toBe(before)
    clock = new Date('2026-11-26T01:00:01Z')
    await drain(w)
    expect(mailer.outbox.length).toBe(before + 1)
    expect(mailer.outbox.at(-1)!.subject).toBe('[Aris] 2 thông báo hôm nay')
    expect(mailer.outbox.at(-1)!.text).toContain('Phòng A 80%')
    expect(mailer.outbox.at(-1)!.text).toContain('Bot Tín 80%')
  })
  it('retry giãn cách, sau 5 lần thì failed', async () => {
    const flaky: NotificationAdapter = { channel: 'email', deliver: async (items) => items.map(() => 'retry') }
    const w = new NotificationWorker({ sys, adapters: [inAppAdapter(), flaky], now })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.exceeded', title: 'T', body: 'B', dedupeKey: 'd', now: clock })
    for (const wait of [0, 60_000, 300_000, 1_800_000, 7_200_000]) { clock = new Date(clock.getTime() + wait + 1); await drain(w) }
    const email = (await deliveries()).find((d) => d.channel === 'email')!
    expect(email).toMatchObject({ state: 'failed', attempts: 5 })
  })
  it('hai worker cùng lúc không gửi trùng', async () => {
    const mailer = createMailer({ from: 'aris@x.vn' })
    const a = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    const b = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.exceeded', title: 'Trùng?', body: 'B', dedupeKey: 'e', now: clock })
    const before = mailer.outbox.length
    await Promise.all([drain(a), drain(b)])
    expect(mailer.outbox.filter((m) => m.subject === '[Aris] Trùng?').length).toBe(1)
    expect(mailer.outbox.length).toBe(before + 1)
  })
  it('daily dọn thông báo cũ', async () => {
    await sys.insert(schema.notification).values({ orgId: 'o1', userId: 'u1', type: 'budget.warning', severity: 'warning', title: 'cũ', body: '', dedupeKey: 'old', createdAt: new Date('2026-07-01T00:00:00Z'), readAt: new Date('2026-07-02T00:00:00Z') })
    await new NotificationWorker({ sys, adapters: [], now }).daily()
    expect(await sys.select().from(schema.notification).where(eq(schema.notification.dedupeKey, 'old'))).toEqual([])
  })
  it('daily resolve thông báo ngân sách của tháng trước cho mọi công ty, tháng theo múi giờ công ty; xoá spend_month của bot đã xoá', async () => {
    await sys.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' }).onConflictDoNothing()
    await sys.insert(schema.orgPolicy).values({ orgId: 'o2', timezone: 'America/Los_Angeles' }).onConflictDoNothing()
    // 2026-12-01T03:00Z: Hồ Chí Minh đã sang tháng 12, Los Angeles vẫn là 30/11.
    clock = new Date('2026-12-01T03:00:00Z')
    const n = (orgId: string, dedupeKey: string) => ({ orgId, userId: 'u1', type: 'budget.exceeded', severity: 'critical', title: 't', body: '', dedupeKey, createdAt: clock })
    await sys.insert(schema.notification).values([
      n('o1', 'budget:org:o1:2026-11:100'), n('o1', 'budget:bot:b9:2026-11:80'), n('o1', 'budget:org:o1:2026-12:80'),
      n('o2', 'budget:org:o2:2026-11:100'), n('o2', 'budget:org:o2:2026-10:100'), n('o1', 'khac:2026-10'),
      // Lời nhắc "chưa có giá": tháng đã qua (theo múi giờ công ty) thì resolve; tên model có dấu ':' vẫn đọc đúng tháng ở cuối.
      ...[['o1', 'budget:unpriced:la:2026-11'], ['o1', 'budget:unpriced:llama3:8b:2026-12'], ['o2', 'budget:unpriced:la:2026-11'], ['o2', 'budget:unpriced:la:2026-10']]
        .map(([o, k]) => ({ ...n(o!, k!), type: 'budget.unpriced', severity: 'info' })),
    ])
    // Bot bị xoá là xoá mềm (purgeBot đặt deleted_at), dòng bot vẫn còn; bot còn sống thì giữ spend_month.
    await sys.insert(schema.space).values({ id: 's-w', orgId: 'o1', name: 'Chung', ownerId: 'u1' }).onConflictDoNothing()
    await sys.insert(schema.bot).values([
      { id: 'bot-da-xoa', orgId: 'o1', spaceId: 's-w', ownerId: 'u1', name: 'Cũ', deletedAt: new Date('2026-11-20T00:00:00Z') },
      { id: 'bot-song', orgId: 'o1', spaceId: 's-w', ownerId: 'u1', name: 'Sống' },
    ]).onConflictDoNothing()
    await sys.insert(schema.spendMonth).values([
      { orgId: 'o1', month: '2026-11', scope: 'bot', scopeId: 'bot-da-xoa', usd: '1' },
      { orgId: 'o1', month: '2026-12', scope: 'bot', scopeId: 'bot-da-xoa', usd: '1' },
      { orgId: 'o1', month: '2026-11', scope: 'bot', scopeId: 'bot-song', usd: '1' },
      { orgId: 'o1', month: '2026-11', scope: 'org', scopeId: 'o1', usd: '1' },
    ])
    await new NotificationWorker({ sys, adapters: [], now }).daily()
    const open = (await sys.select().from(schema.notification)).filter((x) => !x.resolvedAt).map((x) => x.dedupeKey).sort()
    expect(open).toEqual(['budget:org:o1:2026-12:80', 'budget:org:o2:2026-11:100', 'budget:unpriced:la:2026-11', 'budget:unpriced:llama3:8b:2026-12', 'khac:2026-10'])
    // budget:unpriced:la:2026-11 còn mở là của o2 (Los Angeles vẫn tháng 11); của o1 đã resolve.
    expect((await sys.select().from(schema.notification)).filter((x) => x.dedupeKey === 'budget:unpriced:la:2026-11').map((x) => [x.orgId, !!x.resolvedAt]).sort()).toEqual([['o1', true], ['o2', false]])
    const sm = (await sys.select().from(schema.spendMonth)).map((x) => `${x.month}:${x.scope}:${x.scopeId}`).sort()
    expect(sm).toEqual(['2026-11:bot:bot-song', '2026-11:org:o1', '2026-12:bot:bot-da-xoa'])
    await sys.delete(schema.spendMonth)
  })
  it('daily: một bước lỗi (dọn thông báo cũ) không bỏ qua bước đóng tháng ngân sách', async () => {
    clock = new Date('2026-12-01T03:00:00Z')
    await sys.insert(schema.notification).values({ orgId: 'o1', userId: 'u1', type: 'budget.exceeded', severity: 'critical', title: 't', body: '', dedupeKey: 'budget:org:o1:2026-11:100', createdAt: clock })
    // Db hỏng mọi câu delete: bước dọn thông báo cũ ném lỗi ngay.
    const broken = new Proxy(sys, { get: (t, k) => (k === 'delete' ? () => { throw new Error('delete hỏng') } : Reflect.get(t, k)) })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await new NotificationWorker({ sys: broken, adapters: [], now }).daily()
      const [n] = await sys.select().from(schema.notification).where(eq(schema.notification.dedupeKey, 'budget:org:o1:2026-11:100'))
      expect(n!.resolvedAt).not.toBeNull()
      expect(err).toHaveBeenCalledWith('[notify] dọn thông báo cũ:', 'delete hỏng')
    } finally { err.mockRestore() }
  })
  it('start() chạy daily sớm (firstDailyMs) và stop() dọn hẹn giờ', async () => {
    await sys.insert(schema.notification).values({ orgId: 'o1', userId: 'u1', type: 'budget.warning', severity: 'warning', title: 'cũ', body: '', dedupeKey: 'old3', createdAt: new Date('2026-07-01T00:00:00Z'), readAt: new Date('2026-07-02T00:00:00Z') })
    const w = new NotificationWorker({ sys, adapters: [], now, firstDailyMs: 20 })
    w.start(3_600_000)
    await vi.waitFor(async () => { expect(await sys.select().from(schema.notification).where(eq(schema.notification.dedupeKey, 'old3'))).toEqual([]) })
    await w.stop()
  })
  it('thẻ đã xử lý trước giờ gửi thì không gửi nữa; loại khác vẫn gửi dù đã resolve', async () => {
    const mailer = createMailer({ from: 'aris@x.vn' })
    const w = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'card.approval', title: 'Lan đang chờ bạn duyệt', body: 'Chat riêng', dedupeKey: 'card:r1', now: clock })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.exceeded', title: 'Chạm trần', body: 'x', dedupeKey: 'budget:x', now: clock })
    await sys.update(schema.notification).set({ resolvedAt: clock })
    const before = mailer.outbox.length
    clock = new Date(clock.getTime() + 601_000)
    await drain(w)
    expect(mailer.outbox.slice(before).map((m) => m.subject)).toEqual(['[Aris] Chạm trần'])
    const card = (await sys.select().from(schema.notification).where(eq(schema.notification.type, 'card.approval')))[0]!
    const mine = (await deliveries()).filter((d) => d.notificationId === card.id)
    expect(mine.map((d) => [d.state, d.error])).toEqual([['skipped', 'đã xử lý trước khi gửi'], ['skipped', 'đã xử lý trước khi gửi'], ['skipped', 'đã xử lý trước khi gửi'], ['skipped', 'đã xử lý trước khi gửi']])
  })
  it('thẻ còn chờ: email đi sau đúng 10 phút, gửi riêng', async () => {
    const mailer = createMailer({ from: 'aris@x.vn' })
    const w = new NotificationWorker({ sys, adapters: [inAppAdapter(), emailAdapter(mailer, 'https://aris.vn')], now })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'card.question', title: 'Lan đang chờ bạn trả lời', body: 'Chat riêng', dedupeKey: 'card:r2', now: clock })
    const before = mailer.outbox.length
    clock = new Date(clock.getTime() + 599_000)
    await drain(w)
    expect(mailer.outbox.length).toBe(before)
    clock = new Date(clock.getTime() + 2_000)
    await drain(w)
    expect(mailer.outbox.at(-1)!.subject).toBe('[Aris] Lan đang chờ bạn trả lời')
  })
})
