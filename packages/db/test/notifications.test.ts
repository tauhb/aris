// packages/db/test/notifications.test.ts
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { notificationType } from '@aris/contracts'
import { cleanupNotifications, createDb, listNotifications, markRead, nextDigestAt, notify, notifyIn, openCritical, resolveChannels, resolveNotifications, runMigrations, schema, unreadCount, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-11-25T03:00:00Z') // 10:00 giờ Việt Nam

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.notification); await sys.delete(schema.notificationPref) })

const base = { orgId: 'o1', title: 'Bot Tín đã dùng 80% trần tháng 11', body: 'Đã dùng 1.640.000 đ trên trần 2.000.000 đ.', now }

describe('resolveChannels', () => {
  const warn = notificationType('budget.warning')!, exceeded = notificationType('budget.exceeded')!
  it('không có dòng nào thì theo mặc định', () => { expect(resolveChannels(warn, [], [])).toEqual(['in_app', 'email']) })
  it('mặc định công ty thắng mặc định loại; dòng người thắng công ty', () => {
    expect(resolveChannels(warn, [], [{ type: 'budget.warning', channel: 'email', enabled: false }])).toEqual(['in_app'])
    expect(resolveChannels(warn, [{ type: 'budget.warning', channel: 'email', enabled: true }], [{ type: 'budget.warning', channel: 'email', enabled: false }])).toEqual(['in_app', 'email'])
  })
  it('bản tin sáng mặc định có chat; người tắt chat thì không có', () => {
    const br = notificationType('today.briefing')!
    expect(resolveChannels(br, [], [])).toEqual(['in_app', 'email', 'chat'])
    expect(resolveChannels(br, [{ type: 'today.briefing', channel: 'chat', enabled: false }], [])).toEqual(['in_app', 'email'])
  })
  it('bắt buộc trong app thì tắt cũng không được', () => {
    expect(resolveChannels(exceeded, [{ type: 'budget.exceeded', channel: 'in_app', enabled: false }], [])).toEqual(['in_app', 'email'])
  })
})

describe('nextDigestAt', () => {
  it('trước 8 giờ thì hôm nay 8 giờ, sau thì mai', () => {
    expect(nextDigestAt(new Date('2026-11-24T23:00:00Z'), 'Asia/Ho_Chi_Minh', 8).toISOString()).toBe('2026-11-25T01:00:00.000Z')
    expect(nextDigestAt(now, 'Asia/Ho_Chi_Minh', 8).toISOString()).toBe('2026-11-26T01:00:00.000Z')
  })
})

describe('notify', () => {
  it('mỗi người một dòng, mỗi kênh một dòng gửi; critical gửi email ngay', async () => {
    const r = await notify(sys, { ...base, userIds: ['u1', 'u2'], type: 'budget.exceeded', dedupeKey: 'budget:org:o1:2026-11:100', actions: [{ id: 'raise', label: 'Nâng trần', link: '/admin/budget' }] })
    expect(r.created).toHaveLength(2)
    const d = await sys.select().from(schema.notificationDelivery)
    expect(d.filter((x) => x.channel === 'email').every((x) => !x.digest && x.nextAt.getTime() === now.getTime())).toBe(true)
    expect(d.filter((x) => x.channel === 'in_app')).toHaveLength(2)
  })
  it('cảnh báo vào tóm tắt lúc 8 giờ sáng mai', async () => {
    await notify(sys, { ...base, userIds: ['u1'], type: 'budget.warning', dedupeKey: 'w1' })
    const [e] = await sys.select().from(schema.notificationDelivery).where(eq(schema.notificationDelivery.channel, 'email'))
    expect(e).toMatchObject({ digest: true })
    expect(e!.nextAt.toISOString()).toBe('2026-11-26T01:00:00.000Z')
  })
  it('gọi lại cùng khoá thì không tạo trùng', async () => {
    await notify(sys, { ...base, userIds: ['u1'], type: 'budget.warning', dedupeKey: 'w2' })
    const again = await notify(sys, { ...base, userIds: ['u1'], type: 'budget.warning', dedupeKey: 'w2' })
    expect(again.created).toEqual([])
    expect(await sys.select().from(schema.notification)).toHaveLength(1)
  })
  it('khoá đã resolve thì gọi lại sẽ mở lại: chưa đọc, nội dung mới, dòng gửi về chờ', async () => {
    const k = { ...base, userIds: ['u1'], type: 'budget.exceeded', dedupeKey: 'budget:org:o1:2026-11:100' }
    const first = await notify(sys, k)
    await sys.update(schema.notificationDelivery).set({ state: 'sent', attempts: 2, sentAt: now, error: 'x' })
    await sys.update(schema.notification).set({ readAt: now })
    await resolveNotifications(sys, { orgId: 'o1', dedupeKeyPrefix: 'budget:org:o1:2026-11' })
    const later = new Date('2026-11-25T05:00:00Z')
    const again = await notify(sys, { ...k, title: 'Vượt trần lần nữa', now: later })
    expect(again.created).toEqual(first.created)
    const rows = await sys.select().from(schema.notification)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ resolvedAt: null, readAt: null, title: 'Vượt trần lần nữa' })
    expect(rows[0]!.createdAt.getTime()).toBe(later.getTime())
    const d = await sys.select().from(schema.notificationDelivery)
    expect(d).toHaveLength(2)
    expect(d.every((x) => x.state === 'pending' && x.attempts === 0 && x.error === null && x.sentAt === null)).toBe(true)
  })
  it('notifyIn trong sys.transaction: rollback thì không còn, commit thì còn', async () => {
    const p = { ...base, userIds: ['u1'], type: 'budget.warning', dedupeKey: 'tx1' }
    await expect(sys.transaction(async (tx) => { await notifyIn(tx, p); throw new Error('lui') })).rejects.toThrow('lui')
    expect(await sys.select().from(schema.notification)).toHaveLength(0)
    expect(await sys.select().from(schema.notificationDelivery)).toHaveLength(0)
    const r = await sys.transaction((tx) => notifyIn(tx, p))
    expect(r.created).toHaveLength(1)
    expect(await sys.select().from(schema.notification)).toHaveLength(1)
  })
  it('kênh tắt thì không có dòng gửi; cắt tiêu đề và nội dung', async () => {
    await sys.insert(schema.notificationPref).values({ orgId: 'o1', userId: 'u1', type: 'budget.warning', channel: 'email', enabled: false })
    await notify(sys, { ...base, title: 'x'.repeat(200), body: 'y'.repeat(900), userIds: ['u1'], type: 'budget.warning', dedupeKey: 'w3' })
    const [n] = await sys.select().from(schema.notification)
    expect(n!.title).toHaveLength(120); expect(n!.body).toHaveLength(500)
    const d = await sys.select().from(schema.notificationDelivery).where(eq(schema.notificationDelivery.notificationId, n!.id))
    expect(d.map((x) => x.channel)).toEqual(['in_app'])
  })
  it('loại lạ thì báo lỗi', async () => {
    await expect(notify(sys, { ...base, userIds: ['u1'], type: 'x.y', dedupeKey: 'z' })).rejects.toThrow(/Loại thông báo không có/)
  })
})

describe('đọc và xử lý', () => {
  it('đếm chưa đọc, đánh dấu đã đọc, dải nghiêm trọng, resolve theo tiền tố', async () => {
    await notify(sys, { ...base, userIds: ['u1'], type: 'budget.exceeded', dedupeKey: 'budget:dept:d1:2026-11:100' })
    await notify(sys, { ...base, userIds: ['u1'], type: 'budget.warning', dedupeKey: 'budget:dept:d1:2026-11:80' })
    const tenant = { userId: 'u1', orgId: 'o1' }
    expect(await withTenant(app, tenant, (tx) => unreadCount(tx, 'u1'))).toBe(2)
    expect((await withTenant(app, tenant, (tx) => openCritical(tx, 'u1'))).map((n) => n.type)).toEqual(['budget.exceeded'])
    expect(await withTenant(app, tenant, (tx) => listNotifications(tx, 'u1', { limit: 30 }))).toHaveLength(2)
    await withTenant(app, tenant, (tx) => markRead(tx, 'u1', 'all'))
    expect(await withTenant(app, tenant, (tx) => unreadCount(tx, 'u1'))).toBe(0)
    expect(await resolveNotifications(sys, { orgId: 'o1', dedupeKeyPrefix: 'budget:dept:d1:2026-11' })).toBe(2)
    expect(await withTenant(app, tenant, (tx) => openCritical(tx, 'u1'))).toEqual([])
  })
  it('dọn thông báo đã đọc quá 90 ngày', async () => {
    await sys.insert(schema.notification).values([
      { orgId: 'o1', userId: 'u1', type: 'budget.warning', severity: 'warning', title: 'cũ', body: '', dedupeKey: 'old', createdAt: new Date('2026-07-01T00:00:00Z'), readAt: new Date('2026-07-02T00:00:00Z') },
      { orgId: 'o1', userId: 'u1', type: 'budget.warning', severity: 'warning', title: 'cũ chưa đọc', body: '', dedupeKey: 'old2', createdAt: new Date('2026-07-01T00:00:00Z') },
    ])
    expect(await cleanupNotifications(sys, now)).toBe(1)
    expect((await sys.select().from(schema.notification).where(and(eq(schema.notification.dedupeKey, 'old2')))).length).toBe(1)
  })
})
