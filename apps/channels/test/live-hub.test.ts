import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { schema, sealChannelCredential, setFeature, type ChannelRow } from '@aris/db'
import { LiveHub, type LiveDriver, type LiveHandlers } from '../src/live/hub.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
const flush = () => new Promise((r) => setTimeout(r, 50))
const live = new Map<string, LiveHandlers>()
let failOpen: null | 'auth' | 'network' = null
/** Kết nối đóng (mạng) ngay trong lúc open chưa trả về. */
let closeEarly = false
const opened: string[] = []
const stopped: string[] = []
const driver: LiveDriver = {
  kind: 'slack', lockClass: 0x534c, startGapMs: 200, onAuth: { status: 'disconnected', detail: 'auth' },
  errorKind: (e) => ((e as { kind?: string }).kind === 'auth' ? 'auth' : 'network'),
  async open(ch: ChannelRow, _cred, hs) {
    opened.push(ch.id)
    if (failOpen) throw Object.assign(new Error('giả'), { kind: failOpen })
    live.set(ch.id, hs)
    if (closeEarly) hs.closed({ kind: 'network', code: 1006 })
    else setTimeout(() => hs.ready(), 0)
    return { adapter: { kind: 'slack', verify: async () => ({ externalRef: 'T1:U1', name: 'x' }), start: async () => {}, stop: async () => {}, send: async () => ({ externalId: '1' }), leave: async () => {} }, stop: async () => { stopped.push(ch.id); live.delete(ch.id) } }
  },
}
const row = async (id: string) => (await h.db.select().from(schema.channel).where(eq(schema.channel.id, id)))[0]!
beforeAll(async () => {
  h = await startHarness()
  for (const id of ['sl1', 'sl2', 'sl3']) await h.db.insert(schema.channel).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: `Team ${id}`, defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, id, { kind: 'slack', botToken: 'xoxb-1', appToken: 'xapp-1' }), externalRef: `T:${id}` })
})
afterAll(async () => { await h.close() })
beforeEach(async () => { failOpen = null; closeEarly = false; opened.length = 0; stopped.length = 0; h.scheduled.length = 0; await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null }).where(eq(schema.channel.kind, 'slack')) })

test('giữ mọi kênh slack đã nối, tuần tự cách startGapMs; hub thứ hai không mở kênh đang giữ (khoá lớp 0x534c)', async () => {
  const a = h.liveHub(driver); await a.sync()
  expect(a.held().sort()).toEqual(['sl1', 'sl2', 'sl3'])
  expect(h.sleeps.slice(-2)).toEqual([200, 200])
  const b = h.liveHub(driver); await b.sync()
  expect(b.held()).toEqual([])
  await a.stop(); await b.stop()
})

test('mất mạng: chỉ kênh đó nối lại 5s/15s/…; kênh khác không đổi; nối được về Đã nối', async () => {
  const a = h.liveHub(driver); await a.sync(); await flush()
  live.get('sl2')!.closed({ kind: 'network', code: 1006 }); await flush()
  expect(h.scheduled.filter((s) => !s.cancelled).map((s) => s.ms)).toEqual([5_000])
  expect(a.held().sort()).toEqual(['sl1', 'sl3'])
  await h.runNext()
  expect(a.held().sort()).toEqual(['sl1', 'sl2', 'sl3'])
  await a.stop()
})

test('token hỏng lúc mở: disconnected/auth, báo người nối một lần, không hẹn nối lại, nhả khoá', async () => {
  failOpen = 'auth'
  const before = h.mailer.outbox.length
  const a = h.liveHub(driver); await a.sync()
  expect(await row('sl1')).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(h.scheduled.filter((s) => !s.cancelled)).toEqual([])
  expect(a.held()).toEqual([])
  expect(h.mailer.outbox.slice(before).filter((m) => m.subject.includes('Team sl1'))).toHaveLength(1)
  await a.sync(); expect(opened.filter((x) => x === 'sl1')).toHaveLength(1) // không mở lại kênh disconnected/auth
  // Khoá đã nhả: hub khác lấy được khoá lớp này cho sl1 (kiểm thẳng bằng pg_try_advisory_lock trên kết nối riêng).
  const n = (await h.db.execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and classid = ${0x534c}`)).rows[0]!.n
  expect(n).toBe(0)
  await a.stop()
})

test('đóng vì auth khi đang giữ: như trên; kênh khác vẫn giữ', async () => {
  const a = h.liveHub(driver); await a.sync(); await flush()
  live.get('sl3')!.closed({ kind: 'auth' }); await flush()
  expect(await row('sl3')).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(a.held().sort()).toEqual(['sl1', 'sl2'])
  expect(h.scheduled.filter((s) => !s.cancelled)).toEqual([])
  await a.stop()
})

test('review T5: nối lại đổi token (tiến trình khác), nơi giữ phiên cũ gặp auth lỗi → mở lại bằng token mới, kênh vẫn Đã nối, không báo', async () => {
  const a = h.liveHub(driver); await a.sync(); await flush()
  const other = h.liveHub(driver); await other.sync()
  expect(other.held()).toEqual([])
  const before = h.mailer.outbox.length
  // Tiến trình khác (nhận lệnh nối lại) ghi credential mới vào DB; phiên cũ ở `a` sau đó bị nền tảng từ chối token cũ.
  await h.db.update(schema.channel).set({ credential: sealChannelCredential(h.master, 'sl1', { kind: 'slack', botToken: 'xoxb-2', appToken: 'xapp-2' }) }).where(eq(schema.channel.id, 'sl1'))
  opened.length = 0
  live.get('sl1')!.closed({ kind: 'auth' }); await flush()
  expect(await row('sl1')).toMatchObject({ status: 'connected', statusDetail: null })
  expect(opened).toEqual(['sl1'])
  expect(a.held().sort()).toEqual(['sl1', 'sl2', 'sl3'])
  expect(h.mailer.outbox.length).toBe(before)
  // Token mới cũng hỏng: lần này mới là disconnected/auth.
  live.get('sl1')!.closed({ kind: 'auth' }); await flush()
  expect(await row('sl1')).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(a.held().sort()).toEqual(['sl2', 'sl3'])
  await a.stop(); await other.stop()
})

test('review T6: authFailed gặp lỗi DB → không nhả khoá, hẹn mở lại; lần sau DB ổn mới ghi disconnected/auth', async () => {
  const a = h.liveHub(driver); await a.sync(); await flush()
  const sys = h.d.sys as unknown as { update: unknown }
  const orig = sys.update
  sys.update = () => { sys.update = orig; throw new Error('db tạm') }
  live.get('sl2')!.closed({ kind: 'auth' }); await flush()
  expect(await row('sl2')).toMatchObject({ status: 'connected' })
  expect(h.scheduled.filter((s) => !s.cancelled).map((s) => s.ms)).toEqual([5_000])
  await h.runNext(); await flush()
  expect(a.held().sort()).toEqual(['sl1', 'sl2', 'sl3'])
  live.get('sl2')!.closed({ kind: 'auth' }); await flush()
  expect(await row('sl2')).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(a.held().sort()).toEqual(['sl1', 'sl3'])
  await a.stop()
})

test('trần mỗi tiến trình: max 2 thì hub thứ hai giữ kênh thứ ba', async () => {
  const a = h.liveHub(driver, { max: 2 }), b = h.liveHub(driver, { max: 2 })
  await a.sync(); await b.sync()
  expect(a.held()).toHaveLength(2); expect(b.held()).toHaveLength(1)
  await a.stop(); await b.stop()
})

test('kết nối đóng trong lúc open chưa trả về: dừng phiên vừa trả, hẹn nối lại như thường', async () => {
  closeEarly = true
  const a = h.liveHub(driver); await a.sync(); await flush()
  expect(a.held()).toEqual([])
  expect(stopped.sort()).toEqual(['sl1', 'sl2', 'sl3'])
  expect(h.scheduled.filter((s) => !s.cancelled).map((s) => s.ms)).toEqual([5_000, 5_000, 5_000])
  closeEarly = false
  await h.runNext()
  expect(a.held()).toHaveLength(1)
  await a.stop()
})

test('Zalo và Slack khác lớp khoá: cùng id kênh giả định không chặn nhau (pg_locks có hai classid)', async () => {
  const a = h.liveHub(driver); await a.sync()
  const z = h.zaloManager(); await z.sync()
  expect(z.held()).toEqual(['z1'])
  const n = (await h.db.execute(sql`select count(distinct classid)::int as n from pg_locks where locktype = 'advisory'`)).rows[0]!.n
  expect(n).toBe(2)
  await a.stop(); await z.stop()
})

test('LiveHub là lớp cha của ZaloManager', () => { expect(h.zaloManager({ asLive: false })).toBeInstanceOf(LiveHub) })

test('công ty tắt Chăm sóc khách: sync nhả kênh đang giữ và không mở; bật lại thì nối lại', async () => {
  const setOff = async (off: boolean) => { await h.db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'customer_care', enabled: !off, userId: 'lan' })); h.d.features.invalidate('o1') }
  const a = h.liveHub(driver); await a.sync(); await flush()
  expect(a.held().sort()).toEqual(['sl1', 'sl2', 'sl3'])
  await setOff(true)
  await a.sync(); await flush()
  expect(a.held()).toEqual([])
  opened.length = 0
  await a.sync(); await flush()
  expect(opened).toEqual([])
  await setOff(false)
  await a.sync(); await flush()
  expect(a.held().sort()).toEqual(['sl1', 'sl2', 'sl3'])
})
