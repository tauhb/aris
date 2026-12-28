import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { openChannelCredential, schema, sealChannelCredential } from '@aris/db'
import { type Harness, startHarness } from './harness.ts'
import type { LockClient, ZaloManager } from '../src/zalo/manager.ts'
import { ingest } from '../src/ingest.ts'

let h: Harness, m: ZaloManager
const flush = () => new Promise((r) => setTimeout(r, 50))
/** Chờ tới khi điều kiện đúng (máy bận khi chạy cả bộ thì 50 ms có thể chưa đủ). */
const until = async (f: () => Promise<boolean>, ms = 3000) => { const end = Date.now() + ms; while (!(await f()) && Date.now() < end) await flush() }
const ch = async () => (await h.db.select().from(schema.channel).where(eq(schema.channel.id, 'z1')))[0]!
const locks = async () => Number((await h.db.execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory'`)).rows[0]!.n)
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })
beforeEach(async () => {
  await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null }).where(eq(schema.channel.id, 'z1'))
  h.zalo.failLogin = null; h.zalo.logins.length = 0; h.scheduled.length = 0
  m = h.zaloManager(); await m.sync(); await flush()
})
afterEach(async () => { await m.stop() })

test('khởi động: đăng nhập bằng phiên đã lưu, giữ kênh, tin riêng vào ingest (người lạ vì Zalo mặc định không tự trả lời)', async () => {
  expect(h.zalo.logins).toEqual([{ uid: h.zalo.account.uid, imei: 'imei-gia' }])
  expect(m.held()).toEqual(['z1'])
  h.zalo.dm({ fromUid: 'u1', name: 'Chị Hạnh', text: 'Shop ơi' }); await flush()
  const [th] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'u1'))
  expect(th).toMatchObject({ channelId: 'z1', kind: 'direct', botId: null })
})

test('khoá advisory: tiến trình thứ hai không mở lại kênh đang được giữ', async () => {
  const m2 = h.zaloManager({ asLive: false })
  await m2.sync()
  expect(h.zalo.logins).toHaveLength(1)
  expect(m2.held()).toEqual([])
  await m2.stop()
})

test('bị đá ra (3000): kicked, báo người nối, không hẹn nối lại, nhả khoá', async () => {
  const before = h.mailer.outbox.length
  h.zalo.kick(3000); await flush()
  expect(await ch()).toMatchObject({ status: 'kicked', statusDetail: 'kicked' })
  expect(h.scheduled.filter((s) => !s.cancelled)).toEqual([])
  expect(m.held()).toEqual([])
  expect(await locks()).toBe(0)
  expect(h.mailer.outbox.slice(before).map((x) => [x.to, x.subject])).toEqual([['lan@anphat.vn', '[aris] An Phát Shop: Kênh Zalo bị đăng xuất']])
  await m.sync(); expect(h.zalo.logins).toHaveLength(1)
})

test('mất mạng: nối lại sau 5s, 15s, 1m, 5m, rồi 15m mãi; hỏng 4 lần thì Mất kết nối và báo; nối được thì về Đã nối', async () => {
  h.zalo.failLogin = 'network'
  h.zalo.drop(1006); await flush()
  const delays: number[] = []
  for (let i = 0; i < 6; i++) { delays.push(h.scheduled.find((s) => !s.cancelled)!.ms); await h.runNext() }
  expect(delays).toEqual([5_000, 15_000, 60_000, 300_000, 900_000, 900_000])
  expect(await ch()).toMatchObject({ status: 'disconnected', statusDetail: 'network' })
  h.zalo.failLogin = null
  await h.runNext()
  expect(await ch()).toMatchObject({ status: 'connected', statusDetail: null })
  expect(m.held()).toEqual(['z1'])
})

test('khởi động lại sau khi Mất kết nối vì mạng: vẫn được mở lại', async () => {
  await m.stop()
  await h.db.update(schema.channel).set({ status: 'disconnected', statusDetail: 'network' }).where(eq(schema.channel.id, 'z1'))
  m = h.zaloManager(); await m.sync(); await flush()
  expect(await ch()).toMatchObject({ status: 'connected' })
})

test('phiên hết hạn khi đăng nhập lại: kicked (expired), không thử lại', async () => {
  await m.stop()
  h.zalo.failLogin = 'auth'
  m = h.zaloManager(); await m.sync(); await flush()
  expect(await ch()).toMatchObject({ status: 'kicked', statusDetail: 'expired' })
  expect(h.scheduled.filter((s) => !s.cancelled)).toEqual([])
})

test('cookie đổi: lượt sync sau 30 phút ghi lại phiên mã hoá', async () => {
  h.zalo.cookie = [{ key: 'zpw_sek', value: 'moi' }]
  h.advance(31 * 60_000)
  await m.sync()
  const cred = openChannelCredential(h.master, await ch())
  expect(cred).toMatchObject({ kind: 'zalo_personal', cookie: [{ key: 'zpw_sek', value: 'moi' }] })
})

test('xoá kênh (drop): dừng, nhả khoá, sync không mở lại', async () => {
  await m.drop('z1')
  expect(m.held()).toEqual([]); expect(await locks()).toBe(0)
  await m.sync(); expect(h.zalo.logins).toHaveLength(1)
})

test('lấy bù: tin 1 giờ trước được hẹn lượt bot, tin 3 giờ trước vào Cần người, tin 30 giờ trước không lấy', async () => {
  await m.stop()
  const now = h.now().getTime(), hr = 3_600_000
  await h.db.update(schema.channel).set({ autoReplyStrangers: true }).where(eq(schema.channel.id, 'z1'))
  h.zalo.old = [
    h.zalo.raw({ threadId: 'k1', fromName: 'Khách 1', content: 'Zalo hỏi giá', ts: now - hr }),
    h.zalo.raw({ threadId: 'k3', fromName: 'Khách 3', content: 'hỏi lâu rồi', ts: now - 3 * hr }),
    h.zalo.raw({ threadId: 'k30', fromName: 'Khách 30', content: 'rất cũ', ts: now - 30 * hr }),
  ]
  m = h.zaloManager(); await m.sync(); await flush()
  const t = async (x: string) => (await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, x)))[0]
  await until(async () => !!(await t('k1'))?.turnDueAt && (await t('k3'))?.state === 'needs_human')
  expect((await t('k1'))!.turnDueAt).not.toBeNull()
  expect((await t('k3'))!.state).toBe('needs_human')
  expect(await t('k30')).toBeUndefined()
  h.zalo.old = []
  await h.db.update(schema.channel).set({ autoReplyStrangers: false }).where(eq(schema.channel.id, 'z1'))
})

test('chủ gõ từ điện thoại vào hội thoại khách: tin người trực, hội thoại tiếp quản; tin aris vừa gửi quay về thì bỏ', async () => {
  h.zalo.dm({ fromUid: 'u7', name: 'Chị Mai', text: 'alo' })
  await until(async () => (await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'u7'))).length > 0)
  const th = (await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, 'u7')))[0]!
  const sent = await m.adapter('z1')!.send({ kind: 'direct', externalId: 'u7' }, { text: 'Dạ bot đây' })
  h.zalo.selfMsg({ threadId: 'u7', text: 'Dạ bot đây', msgId: sent.externalId }); await flush()
  h.zalo.selfMsg({ threadId: 'u7', text: 'Chị chờ em xíu' })
  await until(async () => (await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, th.id)))[0]!.state === 'human')
  const staff = (await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, th.id))).filter((r) => r.sender === 'staff')
  expect(staff.map((r) => r.staffId)).toEqual(['lan'])
  expect((await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, th.id)))[0]).toMatchObject({ state: 'human' })
})

/** Bọc kết nối khoá: chạy `before(sql)` trước mỗi câu, `fail(sql)` true thì câu đó lỗi. */
const wrapLock = (o: { before?: (q: string) => Promise<void>; fail?: (q: string) => boolean; got?: (c: LockClient & { emit(ev: string, ...a: unknown[]): boolean }) => void }) => (c: LockClient): LockClient => {
  o.got?.(c as never)
  return new Proxy(c, { get(t, k, r) {
    if (k !== 'query') { const v = Reflect.get(t, k, r); return typeof v === 'function' ? v.bind(t) : v }
    return async (q: string, v?: unknown[]) => { await o.before?.(q); if (o.fail?.(q)) throw Object.assign(new Error('mất kết nối'), { name: 'DatabaseError' }); return t.query(q, v) }
  } })
}

test('review T3: lấy khoá xong thì đọc lại dòng; kênh vừa bị đăng xuất ở nơi khác thì nhả khoá ngay, không đăng nhập', async () => {
  await m.stop(); h.zalo.logins.length = 0
  m = h.zaloManager({ wrap: wrapLock({ before: async (q) => { if (q.includes('pg_try_advisory_lock')) await h.db.update(schema.channel).set({ status: 'kicked', statusDetail: 'kicked' }).where(eq(schema.channel.id, 'z1')) } }) })
  await m.sync(); await flush()
  expect(m.held()).toEqual([]); expect(h.zalo.logins).toEqual([]); expect(await locks()).toBe(0)
})

test('review T3: bị đá thì ghi kicked trước rồi mới nhả khoá', async () => {
  await m.stop()
  const seen: string[] = []
  m = h.zaloManager({ wrap: wrapLock({ before: async (q) => { if (q.includes('pg_advisory_unlock')) seen.push((await ch()).status) } }) })
  await m.sync(); await flush()
  h.zalo.kick(3000); await flush()
  expect(seen).toEqual(['kicked'])
})

test('review T3: khoá hai số (lớp, hashtext); lượt quét giữ chỗ trong lúc chờ khoá thì nhả và bỏ', async () => {
  await m.stop(); h.zalo.logins.length = 0
  const qs: string[] = []
  let unreserve = () => {}
  m = h.zaloManager({ wrap: wrapLock({ before: async (q) => { qs.push(q); if (q.includes('pg_try_advisory_lock')) unreserve = m.reserve('z1') } }) })
  await m.sync(); await flush()
  expect(qs.find((q) => q.includes('pg_try_advisory_lock'))).toContain('$1::int4, hashtext($2)')
  expect(m.held()).toEqual([]); expect(h.zalo.logins).toEqual([]); expect(await locks()).toBe(0)
  unreserve()
})

test('review T3: websocket đóng ngay sau đăng nhập (chưa ready) lặp lại: vẫn giãn dần tới 15 phút, tới lần 4 thì Mất kết nối và báo', async () => {
  h.zalo.holdReady = true
  const before = h.mailer.outbox.length
  try {
    h.zalo.drop(1006); await flush()
    const delays: number[] = []
    for (let i = 0; i < 5; i++) { delays.push(h.scheduled.find((s) => !s.cancelled)!.ms); await h.runNext(); h.zalo.drop(1006); await flush() }
    expect(delays).toEqual([5_000, 15_000, 60_000, 300_000, 900_000])
    expect(await ch()).toMatchObject({ status: 'disconnected', statusDetail: 'network' })
    expect(h.mailer.outbox.slice(before).map((x) => x.subject)).toEqual(['[aris] An Phát Shop: Kênh mất kết nối'])
  } finally { h.zalo.holdReady = false }
  await h.runNext()
  expect(await ch()).toMatchObject({ status: 'connected', statusDetail: null })
})

test('review T3: jitter ±20% cho lịch nối lại', async () => {
  await m.stop(); h.scheduled.length = 0
  m = h.zaloManager({ random: () => 0 }); await m.sync(); await flush()
  h.zalo.failLogin = 'network'; h.zalo.drop(1006); await flush()
  expect(h.scheduled.find((s) => !s.cancelled)!.ms).toBe(4_000)
})

test('review T3: kết nối khoá gom một lần cho lời gọi đồng thời; câu lệnh khoá lỗi, ping lỗi hay "end" thì đóng hết phiên, sync sau lấy lại', async () => {
  await m.stop()
  let connects = 0, failPing = false, lockConn: { emit(ev: string, ...a: unknown[]): boolean } | null = null
  m = h.zaloManager({ onConnect: () => { connects++ }, wrap: wrapLock({ fail: (q) => failPing && q === 'select 1', got: (c) => { lockConn = c } }) })
  const lc = (m as unknown as { lockClient(): Promise<LockClient> })
  await Promise.all([lc.lockClient(), lc.lockClient(), m.sync()])
  await flush()
  expect(connects).toBe(1); expect(m.held()).toEqual(['z1'])
  // Ping lỗi: bỏ kết nối khoá, đóng phiên; chính lượt sync đó lấy kết nối khoá mới và mở lại (đăng nhập lại bằng phiên đã lưu).
  failPing = true; h.zalo.logins.length = 0
  await m.sync(); failPing = false; await flush()
  expect(connects).toBe(2); expect(m.held()).toEqual(['z1']); expect(h.zalo.logins).toHaveLength(1)
  lockConn!.emit('end'); await flush()
  expect(m.held()).toEqual([])
  await m.sync(); await flush()
  expect(connects).toBe(3); expect(m.held()).toEqual(['z1'])
})

test('review T3: mở kênh hỏng không phải do mạng (phiên giải mã lỗi): Mất kết nối (open_failed), báo người nối, nhả khoá', async () => {
  await m.stop()
  const good = (await ch()).credential
  await h.db.update(schema.channel).set({ credential: 'hong' }).where(eq(schema.channel.id, 'z1'))
  const before = h.mailer.outbox.length
  m = h.zaloManager(); await m.sync(); await flush()
  expect(await ch()).toMatchObject({ status: 'disconnected', statusDetail: 'open_failed' })
  expect(h.mailer.outbox.slice(before).map((x) => x.subject)).toEqual(['[aris] An Phát Shop: Kênh mất kết nối'])
  expect(await locks()).toBe(0)
  await h.db.update(schema.channel).set({ credential: good }).where(eq(schema.channel.id, 'z1'))
})

test('review T3: adopt khi đang dừng trả false', async () => {
  await m.stop()
  const conn = await h.zalo.login({ uid: h.zalo.account.uid, cookie: [], imei: 'i', userAgent: 'u' })
  expect(await m.adopt(await ch(), conn)).toBe(false)
})

test('review T3: tin do số Zalo của aris ở công ty khác gửi cũng bị bỏ (external_ref duy nhất toàn aris)', async () => {
  await h.db.insert(schema.organization).values({ id: 'o9', name: 'Khác', slug: 'khac-9' })
  await h.db.insert(schema.space).values({ id: 's9', orgId: 'o9', name: 'X', ownerId: 'lan' })
  await h.db.insert(schema.channel).values({ id: 'z9', orgId: 'o9', spaceId: 's9', ownerId: 'lan', kind: 'zalo_personal', name: 'Số khác', autoReplyStrangers: false, credential: 'x', externalRef: '9000000777' })
  const r = await ingest(h.d, 'z1', { type: 'message', message: { thread: { kind: 'direct', externalId: '9000000777' }, from: { externalId: '9000000777', name: 'Số khác' }, externalId: 'peer-1', text: 'chào', mentionsBot: true, at: h.now() } })
  expect(r).toBe('ignored')
  await h.db.delete(schema.channel).where(eq(schema.channel.id, 'z9'))
})

test('review T4: kết nối khoá treo (câu lệnh không trả lời): quá hạn thì bỏ kết nối khoá, đóng hết phiên; stop() không treo', async () => {
  await m.stop()
  let hang = false
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  m = h.zaloManager({ lockTimeoutMs: 100, wrap: wrapLock({ before: async () => { if (hang) await new Promise(() => {}) } }) })
  await m.sync(); await flush()
  expect(m.held()).toEqual(['z1'])
  hang = true
  const t0 = Date.now()
  await m.sync(); await flush()
  expect(m.held()).toEqual([])
  await m.stop()
  expect(Date.now() - t0).toBeLessThan(2000)
  err.mockRestore()
})

test('review T4: lỗi khác lúc mở kênh (không phải phiên hỏng): hẹn nối lại, trạng thái kênh không đổi', async () => {
  await m.stop(); h.scheduled.length = 0
  const real = h.zalo.login.bind(h.zalo)
  h.zalo.login = async (c) => { const conn = await real(c); return { ...conn, listen: () => { throw new TypeError('hỏng') } } }
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    m = h.zaloManager(); await m.sync(); await flush()
    expect(await ch()).toMatchObject({ status: 'connected' })
    expect(h.scheduled.filter((s) => !s.cancelled).map((s) => s.ms)).toEqual([5_000])
  } finally { h.zalo.login = real; err.mockRestore() }
  await h.runNext()
  expect(m.held()).toEqual(['z1'])
})

test('review cuối: phiên trong DB đã đổi (quét lại ở tiến trình khác) thì kết nối cũ không ghi đè; bị đá sau đó thì mở lại bằng phiên mới, không kicked', async () => {
  const uid = h.zalo.account.uid
  const fresh = sealChannelCredential(h.d.master, 'z1', { kind: 'zalo_personal', uid, cookie: [{ key: 'zpw_sek', value: 'phien-quet-lai' }], imei: 'imei-moi', userAgent: 'ua-gia' })
  await h.db.update(schema.channel).set({ credential: fresh }).where(eq(schema.channel.id, 'z1'))
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    // Kết nối cũ có cookie mới (Zalo làm mới cookie) và tới lượt lưu: không đè phiên vừa quét.
    h.zalo.cookie = [{ key: 'zpw_sek', value: 'cookie-cu-lam-moi' }]
    await (m as unknown as { saveCred(id: string, e: unknown): Promise<void> }).saveCred('z1', (m as unknown as { entries: Map<string, unknown> }).entries.get('z1'))
    expect((await ch()).credential).toBe(fresh)
    // Zalo đá kết nối cũ (cùng số vừa đăng nhập nơi khác): kênh không thành Bị đăng xuất, mở lại bằng phiên mới.
    const before = h.mailer.outbox.length
    h.zalo.kick(3000); await flush()
    await until(async () => h.zalo.logins.length === 2)
    expect(h.zalo.logins.at(-1)).toEqual({ uid, imei: 'imei-moi' })
    expect(await ch()).toMatchObject({ status: 'connected', statusDetail: null })
    expect(m.held()).toEqual(['z1'])
    expect(h.mailer.outbox.length).toBe(before)
  } finally {
    err.mockRestore()
    h.zalo.cookies.delete(uid)
    await h.db.update(schema.channel).set({ credential: sealChannelCredential(h.d.master, 'z1', { kind: 'zalo_personal', uid, cookie: h.zalo.cookie, imei: 'imei-gia', userAgent: 'ua-gia' }) }).where(eq(schema.channel.id, 'z1'))
  }
})
