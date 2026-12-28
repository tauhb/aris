import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { ZALO_MAX_LOGINS_PER_USER } from '@aris/contracts/channels'
import { openChannelCredential, schema } from '@aris/db'
import { FAKE_QR } from '@aris/testkit'
import { maskPhone } from '../src/zalo/phone.ts'
import { ABANDON_MS, CONFIRM_MS, FIRST_QR_MS, LOGIN_TTL_MS, MAX_LOGINS, RATE_WINDOW_MS, ZaloLogins } from '../src/zalo/login.ts'
import type { ZaloClient } from '../src/zalo/client.ts'
import type { ZaloManager } from '../src/zalo/manager.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness, m: ZaloManager, z: ZaloLogins, t = Date.parse('2026-11-11T03:00:00Z')
/** Cho sự kiện Zalo giả chạy, rồi chờ các lượt đang lưu kênh xong (máy bận thì 50 ms có thể chưa đủ). */
const flush = async () => { await new Promise((r) => setTimeout(r, 20)); await z.settled() }
const NEW = { ownerId: 'lan', orgId: 'o1', spaceId: 's1', botId: 'b1' }
const z1Row = async () => (await h.db.select().from(schema.channel).where(eq(schema.channel.id, 'z1')))[0]!
beforeAll(async () => {
  h = await startHarness()
  // Quyền lúc xác nhận: lan chủ công ty o1 (chủ bot b1), minh thành viên có bot b2; tho ở công ty khác o2.
  await h.db.insert(schema.user).values({ id: 'tho', name: 'Thơ', email: 'tho@khac.vn' })
  await h.db.insert(schema.organization).values({ id: 'o2', name: 'Công ty khác', slug: 'cong-ty-khac' })
  await h.db.insert(schema.space).values({ id: 's2', orgId: 'o2', name: 'CSKH', ownerId: 'tho' })
  await h.db.insert(schema.member).values([
    { id: 'm-lan', organizationId: 'o1', userId: 'lan', role: 'owner' },
    { id: 'm-minh', organizationId: 'o1', userId: 'minh', role: 'member' },
    { id: 'm-tho', organizationId: 'o2', userId: 'tho', role: 'owner' },
  ])
  await h.db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'minh', orgId: 'o1' })
  await h.db.insert(schema.bot).values([
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Mai' },
    { id: 'b3', orgId: 'o2', spaceId: 's2', ownerId: 'tho', name: 'Hà' },
    { id: 'b4', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Cũ' },
  ])
})
afterAll(async () => { await h.close() })
beforeEach(async () => {
  h.zalo.account = { uid: '9000000002', name: 'An Phát Kho', phone: '84987654321' }
  m = h.zaloManager(); z = new ZaloLogins(h.d, { client: h.zalo, manager: m, now: () => t })
})
afterEach(async () => {
  z.close(); await m.stop()
  await h.db.delete(schema.channel).where(inArray(schema.channel.externalRef, ['9000000002', '9000000003', '9000000004']))
})

test('che số: 84… thành 0…, giữ 4 số đầu và 3 số cuối', () => {
  expect(maskPhone('84912345456')).toBe('0912 *** 456')
  expect(maskPhone('+84 987 654 321')).toBe('0987 *** 321')
  expect(maskPhone('')).toBeNull(); expect(maskPhone(null)).toBeNull()
})

test('quét mã kênh mới: qr → scanned → confirmed; kênh lưu phiên mã hoá, không tự trả lời người lạ, dùng luôn kết nối vừa đăng nhập', async () => {
  const log = vi.spyOn(console, 'log'), err = vi.spyOn(console, 'error')
  const r = await z.start(NEW)
  expect(r.login).toEqual({ state: 'qr', image: `data:image/png;base64,${FAKE_QR}` })
  expect(() => z.status(r.loginId, 'minh')).toThrow('Lượt quét mã đã hết hạn')
  h.zalo.scan(); expect(z.status(r.loginId, 'lan')).toEqual({ state: 'scanned', name: 'An Phát Kho' })
  h.zalo.confirm(); await flush()
  const s = z.status(r.loginId, 'lan')
  expect(s.state).toBe('confirmed')
  const id = (s as { channelId: string }).channelId
  const [row] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, id))
  expect(row).toMatchObject({ kind: 'zalo_personal', name: 'An Phát Kho', defaultBotId: 'b1', autoReplyStrangers: false, externalRef: '9000000002', externalLabel: '0987 *** 321', status: 'connected', ownerId: 'lan' })
  expect(openChannelCredential(h.master, row!)).toEqual({ kind: 'zalo_personal', uid: '9000000002', cookie: h.zalo.cookie, imei: expect.stringMatching(/^imei-gia/), userAgent: 'ua-gia' })
  expect(m.held()).toContain(id)
  expect(h.zalo.logins.filter((l) => l.uid === '9000000002')).toEqual([])
  const out = JSON.stringify([log.mock.calls, err.mock.calls])
  expect(out).not.toContain('zpw_sek'); expect(out).not.toContain('imei-gia'); expect(out).not.toContain(FAKE_QR)
  log.mockRestore(); err.mockRestore()
})

test('mã hết hạn tự làm mới 2 lần, lần thứ ba thì expired; từ chối thì declined', async () => {
  const r = await z.start(NEW)
  h.zalo.expire(); await flush(); h.zalo.expire(); await flush()
  expect(z.status(r.loginId, 'lan').state).toBe('qr')
  h.zalo.expire(); await flush()
  expect(z.status(r.loginId, 'lan')).toEqual({ state: 'expired' })
  const r2 = await z.start(NEW)
  h.zalo.decline(); await flush()
  expect(z.status(r2.loginId, 'lan')).toEqual({ state: 'declined' })
})

test('mỗi người tối đa 2 lượt mở: lượt thứ 3 BAD_REQUEST; quá 20 lượt cùng lúc thì BUSY', async () => {
  expect(ZALO_MAX_LOGINS_PER_USER).toBe(2)
  const a = await z.start(NEW), b = await z.start(NEW)
  expect(a.loginId).not.toBe(b.loginId)
  await expect(z.start(NEW)).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Đang có hai lượt quét mã mở' })
  expect(z.status(a.loginId, 'lan').state).toBe('qr')
  // Lượt đã xong (từ chối) không còn tính vào giới hạn.
  h.zalo.decline({ qr: h.zalo.qrIds[0]! }); await flush()
  expect(z.status(a.loginId, 'lan')).toEqual({ state: 'declined' })
  await z.start(NEW)
  for (let i = 0; i < MAX_LOGINS / 2 - 1; i++) { await z.start({ ...NEW, ownerId: `u${i}` }); await z.start({ ...NEW, ownerId: `u${i}` }) }
  await expect(z.start({ ...NEW, ownerId: 'u99' })).rejects.toMatchObject({ code: 'BUSY' })
})

test('quá 5 phút: expired; thêm 1 phút nữa thì không còn lượt', async () => {
  const r = await z.start(NEW)
  for (let s = 0; s < LOGIN_TTL_MS; s += 20_000) { t += 20_000; z.status(r.loginId, 'lan') }
  t += 1
  expect(z.status(r.loginId, 'lan')).toEqual({ state: 'expired' })
  t += 61_000
  expect(() => z.status(r.loginId, 'lan')).toThrow('Lượt quét mã đã hết hạn')
})

test('lượt bị bỏ: không ai hỏi trạng thái quá 30 giây thì dọn, không còn tính vào giới hạn 2 lượt', async () => {
  const a = await z.start(NEW), b = await z.start(NEW)
  t += 20_000; z.status(b.loginId, 'lan')
  t += ABANDON_MS - 20_000 + 1
  z.sweep()
  expect(z.status(a.loginId, 'lan')).toEqual({ state: 'expired' })
  expect(z.status(b.loginId, 'lan').state).toBe('qr')
  expect(h.zalo.qrIds).toHaveLength(1)
  await z.start(NEW)
})

test('người gọi bỏ giữa chừng (API hết 30 giây chờ): lượt bị huỷ, không tính vào giới hạn; QR đầu chờ dưới 30 giây', async () => {
  expect(FIRST_QR_MS).toBeLessThan(30_000)
  const ac = new AbortController(); ac.abort()
  const gone = await z.start(NEW, ac.signal)
  expect(() => z.status(gone.loginId, 'lan')).toThrow('Lượt quét mã đã hết hạn')
  expect(h.zalo.qrIds).toEqual([])
  await z.start(NEW); await z.start(NEW)
})

test('B hỏi hay huỷ lượt của A: NOT_FOUND kèm câu tiếng Việt, lượt của A không đổi', async () => {
  const r = await z.start(NEW)
  expect(() => z.status(r.loginId, 'minh')).toThrow(expect.objectContaining({ code: 'NOT_FOUND', message: 'Lượt quét mã đã hết hạn' }))
  expect(() => z.cancel(r.loginId, 'minh')).toThrow(expect.objectContaining({ code: 'NOT_FOUND', message: 'Lượt quét mã đã hết hạn' }))
  expect(() => z.cancel('khong-co', 'lan')).toThrow(expect.objectContaining({ code: 'NOT_FOUND', message: 'Lượt quét mã đã hết hạn' }))
  expect(z.status(r.loginId, 'lan').state).toBe('qr')
  z.cancel(r.loginId, 'lan')
  expect(() => z.status(r.loginId, 'lan')).toThrow('Lượt quét mã đã hết hạn')
  expect(h.zalo.qrIds).toEqual([])
})

test('Quét lại kênh bị đăng xuất: cùng số thì cập nhật phiên, về Đã nối; số khác thì OTHER_ACCOUNT, kênh giữ nguyên', async () => {
  await h.db.update(schema.channel).set({ status: 'kicked', statusDetail: 'kicked' }).where(eq(schema.channel.id, 'z1'))
  const before = (await z1Row()).credential
  h.zalo.account = { uid: '9000000099', name: 'Số lạ', phone: null }
  const bad = await z.start({ ownerId: 'lan', channelId: 'z1' })
  h.zalo.confirm(); await flush()
  expect(z.status(bad.loginId, 'lan')).toEqual({ state: 'failed', code: 'OTHER_ACCOUNT', message: 'Đây là số Zalo khác. Quét bằng số đã nối kênh này.' })
  expect(await z1Row()).toMatchObject({ status: 'kicked', credential: before })
  h.zalo.account = { uid: '9000000001', name: 'An Phát Shop', phone: '84912345456' }
  h.zalo.cookie = [{ key: 'zpw_sek', value: 'sau-khi-quet-lai' }]
  const ok = await z.start({ ownerId: 'lan', channelId: 'z1' })
  h.zalo.confirm(); await flush()
  expect(z.status(ok.loginId, 'lan')).toEqual({ state: 'confirmed', channelId: 'z1' })
  const row = await z1Row()
  expect(row).toMatchObject({ status: 'connected', statusDetail: null })
  expect(openChannelCredential(h.master, row)).toMatchObject({ cookie: [{ key: 'zpw_sek', value: 'sau-khi-quet-lai' }] })
  expect(m.held()).toContain('z1')
})

test('Quét lại: kênh không có, không phải Zalo hay không phải người nối thì NOT_FOUND kèm câu tiếng Việt ngay lúc bắt đầu', async () => {
  for (const p of [{ ownerId: 'lan', channelId: 'khong-co' }, { ownerId: 'lan', channelId: 'c1' }, { ownerId: 'minh', channelId: 'z1' }]) {
    await expect(z.start(p)).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Không có kênh này' })
  }
  expect(h.zalo.qrIds).toEqual([])
})

test('số đã nối bởi người khác (cùng hay khác công ty): DUPLICATE, không tạo kênh; cùng người nối lại bằng "Nối kênh": làm mới kênh cũ', async () => {
  h.zalo.account = { uid: '9000000001', name: 'An Phát Shop', phone: '84912345456' }
  const dup = await z.start({ ownerId: 'minh', orgId: 'o1', spaceId: 's1', botId: 'b2' })
  h.zalo.confirm(); await flush()
  expect(z.status(dup.loginId, 'minh')).toEqual({ state: 'failed', code: 'DUPLICATE', message: 'Số Zalo này đã được nối ở aris' })
  const other = await z.start({ ownerId: 'tho', orgId: 'o2', spaceId: 's2', botId: 'b3' })
  h.zalo.confirm(); await flush()
  expect(z.status(other.loginId, 'tho')).toEqual({ state: 'failed', code: 'DUPLICATE', message: 'Số Zalo này đã được nối ở aris' })
  const same = await z.start(NEW)
  h.zalo.confirm(); await flush()
  expect(z.status(same.loginId, 'lan')).toEqual({ state: 'confirmed', channelId: 'z1' })
  expect(await h.db.select({ id: schema.channel.id }).from(schema.channel).where(eq(schema.channel.kind, 'zalo_personal'))).toHaveLength(1)
})

test('hai lượt song song của hai người: xác nhận lượt 2 trước lượt 1 vẫn tạo đúng hai kênh, mỗi kênh một imei', async () => {
  h.zalo.addAccount({ uid: '9000000003', name: 'An Phát CSKH', phone: '84911222333' })
  h.zalo.addAccount({ uid: '9000000004', name: 'An Phát Sỉ', phone: '84944555666' })
  const a = await z.start(NEW), b = await z.start({ ownerId: 'minh', orgId: 'o1', spaceId: 's1', botId: 'b2' })
  expect(a.loginId).not.toBe(b.loginId)
  const [qa, qb] = h.zalo.qrIds
  h.zalo.confirm('9000000004', { qr: qb! }); await flush()
  h.zalo.confirm('9000000003', { qr: qa! }); await flush()
  const sa = z.status(a.loginId, 'lan') as { channelId: string }, sb = z.status(b.loginId, 'minh') as { channelId: string }
  const rows = await h.db.select().from(schema.channel).where(inArray(schema.channel.id, [sa.channelId, sb.channelId]))
  const ra = rows.find((r) => r.id === sa.channelId)!, rb = rows.find((r) => r.id === sb.channelId)!
  expect(ra).toMatchObject({ externalRef: '9000000003', ownerId: 'lan', defaultBotId: 'b1', name: 'An Phát CSKH' })
  expect(rb).toMatchObject({ externalRef: '9000000004', ownerId: 'minh', defaultBotId: 'b2', name: 'An Phát Sỉ' })
  const ca = openChannelCredential(h.master, ra), cb = openChannelCredential(h.master, rb)
  expect(ca.kind === 'zalo_personal' && cb.kind === 'zalo_personal' && ca.imei !== cb.imei).toBe(true)
  expect(m.held()).toEqual(expect.arrayContaining([sa.channelId, sb.channelId]))
})

test('lúc xác nhận kiểm lại: bot lưu trữ, bot CLI, bot khác space hay người bắt đầu mất quyền thì failed kèm câu tiếng Việt, không tạo kênh', async () => {
  const run = async (p: typeof NEW) => {
    const r = await z.start(p)
    h.zalo.confirm(); await flush()
    return z.status(r.loginId, p.ownerId)
  }
  await h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b4'))
  expect(await run({ ...NEW, botId: 'b4' })).toEqual({ state: 'failed', code: 'NOT_FOUND', message: 'Bot không còn dùng được' })
  expect(await run({ ...NEW, botId: 'b9' })).toEqual({ state: 'failed', code: 'NOT_FOUND', message: 'Bot chạy bằng CLI không trả lời khách được' })
  expect(await run({ ...NEW, botId: 'b3' })).toEqual({ state: 'failed', code: 'NOT_FOUND', message: 'Bot không còn dùng được' })
  // minh (thành viên, không phải chủ b1) đặt bot của lan.
  expect(await run({ ...NEW, ownerId: 'minh' })).toEqual({ state: 'failed', code: 'NOT_FOUND', message: 'Chỉ chủ bot hoặc quản trị mới đặt bot này trả lời khách' })
  // minh rời công ty giữa lúc quét.
  await h.db.delete(schema.member).where(eq(schema.member.id, 'm-minh'))
  expect(await run({ ...NEW, ownerId: 'minh', botId: 'b2' })).toEqual({ state: 'failed', code: 'NOT_FOUND', message: 'Bạn không còn ở công ty này' })
  await h.db.insert(schema.member).values({ id: 'm-minh', organizationId: 'o1', userId: 'minh', role: 'member' })
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.externalRef, '9000000002'))).toHaveLength(0)
  expect(h.zalo.connected('9000000002')).toBe(false)
})

test('Quét lại: người bắt đầu không còn là người nối lúc xác nhận thì failed NOT_FOUND, phiên kênh không đổi', async () => {
  h.zalo.account = { uid: '9000000001', name: 'An Phát Shop', phone: '84912345456' }
  const before = (await z1Row()).credential
  const r = await z.start({ ownerId: 'lan', channelId: 'z1' })
  await h.db.update(schema.channel).set({ ownerId: 'minh' }).where(eq(schema.channel.id, 'z1'))
  h.zalo.confirm(); await flush()
  expect(z.status(r.loginId, 'lan')).toEqual({ state: 'failed', code: 'NOT_FOUND', message: 'Không có kênh này' })
  expect((await z1Row()).credential).toBe(before)
  await h.db.update(schema.channel).set({ ownerId: 'lan' }).where(eq(schema.channel.id, 'z1'))
})

test('review T4: mỗi người tối đa 10 lần bắt đầu trong 10 phút', async () => {
  for (let i = 0; i < 10; i++) { const r = await z.start(NEW); z.cancel(r.loginId, 'lan') }
  await expect(z.start(NEW)).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Bạn quét mã quá nhiều lần, thử lại sau ít phút' })
  await z.start({ ...NEW, ownerId: 'minh', botId: 'b2' })
  t += RATE_WINDOW_MS
  await z.start(NEW)
})

test('review T4: lưu kênh treo quá 60 giây: failed ZALO_UPSTREAM, trả chỗ, không tạo kênh', async () => {
  let hang = true
  const client: ZaloClient = {
    login: (c) => h.zalo.login(c),
    loginQr: (cb) => { const q = h.zalo.loginQr(cb); return { ...q, done: q.done.then((c) => ({ ...c, account: () => (hang ? new Promise<never>(() => {}) : c.account()) })) } },
  }
  z.close(); z = new ZaloLogins(h.d, { client, manager: m, now: () => t })
  const r = await z.start(NEW), r2 = await z.start(NEW)
  h.zalo.confirm(undefined, { qr: h.zalo.qrIds[0]! }); await new Promise((r) => setTimeout(r, 50)) // lượt treo: không chờ settled()
  t += CONFIRM_MS + 1; z.status(r2.loginId, 'lan'); z.sweep()
  expect(z.status(r.loginId, 'lan')).toEqual({ state: 'failed', code: 'ZALO_UPSTREAM', message: 'Chưa nối được Zalo, thử lại sau' })
  hang = false
  await z.start(NEW)
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.externalRef, '9000000002'))).toHaveLength(0)
})

test('review T4: đã ghi kênh rồi mà giao kết nối lỗi: vẫn confirmed, kết nối đóng', async () => {
  z.close(); z = new ZaloLogins(h.d, { client: h.zalo, manager: { reserve: (id) => m.reserve(id), adopt: async () => { throw new Error('hỏng') } }, now: () => t })
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  const r = await z.start(NEW)
  h.zalo.confirm(); await flush()
  expect(z.status(r.loginId, 'lan').state).toBe('confirmed')
  expect(h.zalo.connected('9000000002')).toBe(false)
  err.mockRestore()
})

test('review T4: quét lại bằng tài khoản không có số điện thoại: giữ số che cũ', async () => {
  h.zalo.account = { uid: '9000000001', name: 'An Phát Shop', phone: null }
  const r = await z.start({ ownerId: 'lan', channelId: 'z1' })
  h.zalo.confirm(); await flush()
  expect(z.status(r.loginId, 'lan')).toEqual({ state: 'confirmed', channelId: 'z1' })
  expect((await z1Row()).externalLabel).toBe('0912 *** 456')
})

test('review cuối: kênh đang nối, quét lại cùng số: Zalo đá phiên cũ (3000) lúc xác nhận, kênh vẫn Đã nối bằng phiên mới; giữ tên kênh', async () => {
  const uid = '9000000001'
  h.zalo.account = { uid, name: 'An Phát Shop', phone: '84912345456' }
  await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null, name: 'Shop riêng của Lan' }).where(eq(schema.channel.id, 'z1'))
  await m.sync()
  expect(m.held()).toContain('z1')
  expect(h.zalo.connected(uid)).toBe(true)
  const before = h.mailer.outbox.length
  h.zalo.kickOnQrLogin = true
  h.zalo.cookie = [{ key: 'zpw_sek', value: 'phien-quet-lai-dang-noi' }]
  try {
    const r = await z.start({ ownerId: 'lan', channelId: 'z1' })
    h.zalo.scan(); h.zalo.confirm(); await flush()
    expect(z.status(r.loginId, 'lan')).toEqual({ state: 'confirmed', channelId: 'z1' })
    const row = await z1Row()
    expect(row).toMatchObject({ status: 'connected', statusDetail: null, name: 'Shop riêng của Lan' })
    expect(openChannelCredential(h.d.master, row)).toMatchObject({ cookie: [{ key: 'zpw_sek', value: 'phien-quet-lai-dang-noi' }] })
    expect(m.held()).toContain('z1')
    expect(h.zalo.connected(uid)).toBe(true)
    expect(h.mailer.outbox.length).toBe(before)
  } finally {
    h.zalo.kickOnQrLogin = false
    h.zalo.cookies.delete(uid)
    await h.db.update(schema.channel).set({ name: 'An Phát Shop' }).where(eq(schema.channel.id, 'z1'))
  }
})
