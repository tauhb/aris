// N-3: nhiều tài khoản Zalo cá nhân trong một công ty (3 kênh), cô lập lỗi, gửi đúng kênh, trần mỗi tiến trình, nhóm chung.
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { ZALO_START_GAP_MS } from '@aris/contracts/channels'
import { schema, sealChannelCredential } from '@aris/db'
import { type Harness, startHarness } from './harness.ts'
import type { ZaloManager } from '../src/zalo/manager.ts'

let h: Harness
let ms: ZaloManager[] = []
const A = '9000000001', B = '9000000002', C = '9000000003'
const IDS = ['z1', 'z2', 'z3']
const flush = () => new Promise((r) => setTimeout(r, 50))
const status = async () => Object.fromEntries((await h.db.select().from(schema.channel).where(inArray(schema.channel.id, IDS))).map((c) => [c.id, [c.status, c.statusDetail]]))
const threads = async (externalId: string) => (await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, externalId))).sort((a, b) => a.channelId.localeCompare(b.channelId))
const manager = (o: { asLive?: boolean; max?: number } = {}) => { const m = h.zaloManager(o); ms.push(m); return m }

beforeAll(async () => {
  h = await startHarness()
  h.zalo.addAccount({ uid: B, name: 'An Phát CSKH', phone: null })
  h.zalo.addAccount({ uid: C, name: 'An Phát Kho', phone: null })
  for (const [id, uid, name, day] of [['z2', B, 'An Phát CSKH', '02'], ['z3', C, 'An Phát Kho', '03']] as const) {
    await h.db.insert(schema.channel).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_personal', name, defaultBotId: 'b1', autoReplyStrangers: false,
      credential: sealChannelCredential(h.master, id, { kind: 'zalo_personal', uid, cookie: h.zalo.cookieOf(uid), imei: `imei-${id}`, userAgent: 'ua-gia' }),
      externalRef: uid, externalLabel: '0912 *** 000', createdAt: new Date(`2026-11-${day}T00:00:00Z`) })
  }
})
afterAll(async () => { await h.close() })
beforeEach(async () => {
  await h.db.update(schema.channel).set({ status: 'connected', statusDetail: null }).where(inArray(schema.channel.id, IDS))
  h.zalo.failLogin = null; h.zalo.failLoginFor.clear(); h.zalo.logins.length = 0; h.zalo.sent.length = 0; h.scheduled.length = 0; h.sleeps.length = 0
})
afterEach(async () => { for (const m of ms) await m.stop(); ms = []; vi.restoreAllMocks() })

test('(a) khởi động đăng nhập tuần tự cách 2 giây; kênh giữa hết phiên thì chỉ kênh đó kicked, kênh sau vẫn mở', async () => {
  h.zalo.failLoginFor.set(B, 'auth')
  const at: Array<[string, number]> = []
  const login = h.zalo.login.bind(h.zalo)
  h.zalo.login = async (c) => { at.push([c.uid, h.now().getTime()]); return login(c) }
  try { const m = manager(); await m.sync(); await flush() } finally { h.zalo.login = login }
  expect(at.map(([u]) => u)).toEqual([A, B, C])
  expect(at.slice(1).map(([, t], i) => t - at[i]![1])).toEqual([ZALO_START_GAP_MS, ZALO_START_GAP_MS])
  expect(await status()).toEqual({ z1: ['connected', null], z2: ['kicked', 'expired'], z3: ['connected', null] })
  expect(ms[0]!.held()).toEqual(['z1', 'z3'])
  expect(h.scheduled.filter((s) => !s.cancelled)).toEqual([])
})

test('(b) kênh 1 bị đá: chỉ kênh 1 kicked, kênh 2 và 3 vẫn nhận tin', async () => {
  const m = manager(); await m.sync(); await flush()
  h.zalo.kick(3000, A); await flush()
  expect(await status()).toEqual({ z1: ['kicked', 'kicked'], z2: ['connected', null], z3: ['connected', null] })
  expect(m.held()).toEqual(['z2', 'z3'])
  h.zalo.dm({ fromUid: 'u-b', name: 'Khách B', text: 'hỏi B', to: B })
  h.zalo.dm({ fromUid: 'u-c', name: 'Khách C', text: 'hỏi C', to: C }); await flush()
  expect((await threads('u-b')).map((t) => t.channelId)).toEqual(['z2'])
  expect((await threads('u-c')).map((t) => t.channelId)).toEqual(['z3'])
})

test('(c) kênh 2 mất mạng: chỉ kênh 2 vào lịch nối lại, kênh 1 và 3 giữ nguyên', async () => {
  const m = manager(); await m.sync(); await flush()
  h.zalo.drop(1006, B); await flush()
  expect(h.scheduled.filter((s) => !s.cancelled).map((s) => s.ms)).toEqual([5_000])
  expect(m.held()).toEqual(['z1', 'z3'])
  expect(await status()).toEqual({ z1: ['connected', null], z2: ['connected', null], z3: ['connected', null] })
  await h.runNext()
  expect(m.held()).toEqual(['z1', 'z2', 'z3'])
})

test('(d) hàng đợi có tin của kênh 1 và kênh 3 cùng lúc: mỗi tin gửi qua đúng tài khoản của kênh mình', async () => {
  const m = manager(); await m.sync(); await flush()
  const { enqueue, insertMessage, loadChannel, upsertThread } = await import('../src/store.ts')
  for (const [id, ext] of [['z1', 'k-a'], ['z3', 'k-c']] as const) {
    const ch = (await loadChannel(h.db, id))!
    await h.db.transaction(async (tx) => {
      const th = await upsertThread(tx, ch, { kind: 'direct', externalId: ext }, null, h.now())
      const mid = (await insertMessage(tx, h.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: `Dạ ${ext}`, at: h.now() }))!
      await enqueue(tx, ch, mid, h.now())
    })
  }
  while (await h.outbox.tick()) { /* gửi hết */ }
  expect(h.zalo.sent.map((s) => [s.threadId, s.fromUid, s.text]).sort()).toEqual([['k-a', A, 'Dạ k-a'], ['k-c', C, 'Dạ k-c']])
  expect(m.held()).toEqual(['z1', 'z2', 'z3'])
})

test('(e) hai tiến trình, trần 2 mỗi tiến trình: A giữ 2 kênh, B giữ kênh thứ 3; log zalo.capacity một lần', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const a = manager({ max: 2 }); await a.sync(); await flush()
  const b = manager({ asLive: false, max: 2 }); await b.sync(); await flush()
  expect(a.held()).toEqual(['z1', 'z2'])
  expect(b.held()).toEqual(['z3'])
  await a.sync()
  const cap = warn.mock.calls.map((c) => String(c[0])).filter((x) => x.includes('zalo.capacity'))
  expect(cap).toHaveLength(1)
  expect(cap[0]).toContain('2')
  expect(h.zalo.logins.map((l) => l.uid)).toEqual([A, B, C])
})

test('(f) nhóm chung hai số: hai hội thoại riêng; nhắc tài khoản A chỉ đánh thức kênh A; tin do tài khoản B gửi không đánh thức kênh A', async () => {
  const m = manager(); await m.sync(); await flush()
  const both = (p: { fromUid: string; name: string; text: string; mentionUids?: string[]; msgId: string }) => {
    h.zalo.groupMsg({ groupId: 'g1', ...p, to: A }); h.zalo.groupMsg({ groupId: 'g1', ...p, to: B })
  }
  both({ fromUid: 'u9', name: 'Khách nhóm', text: 'chào cả nhà', msgId: 'g-1' }); await flush()
  const ths = await threads('g1')
  expect(ths.map((t) => [t.channelId, t.kind, t.state])).toEqual([['z1', 'group', 'pending_group'], ['z2', 'group', 'pending_group']])
  // Duyệt cả hai nhóm.
  await h.db.update(schema.channelThread).set({ state: 'bot', botId: 'b1' }).where(eq(schema.channelThread.externalId, 'g1'))
  both({ fromUid: 'u9', name: 'Khách nhóm', text: 'shop A ơi', mentionUids: [A], msgId: 'g-2' }); await flush()
  expect((await threads('g1')).map((t) => [t.channelId, t.turnDueAt !== null])).toEqual([['z1', true], ['z2', false]])
  await h.db.update(schema.channelThread).set({ turnDueAt: null }).where(eq(schema.channelThread.externalId, 'g1'))
  // Bot của kênh B nói trong nhóm, có nhắc A: kênh A không coi là tin khách.
  h.zalo.groupMsg({ groupId: 'g1', fromUid: B, name: 'An Phát CSKH', text: 'A trả lời giúp nhé', mentionUids: [A], msgId: 'g-3', to: A }); await flush()
  expect((await threads('g1')).map((t) => [t.channelId, t.turnDueAt !== null])).toEqual([['z1', false], ['z2', false]])
  // Review cuối: tin của bot B vẫn lưu ở kênh A (ngữ cảnh nhóm cho lượt sau), không nhắc bot, không có hội thoại riêng với B.
  const [thA] = (await threads('g1')).filter((t) => t.channelId === 'z1')
  const saved = await h.db.select().from(schema.channelMessage).where(and(eq(schema.channelMessage.threadId, thA!.id), eq(schema.channelMessage.externalId, 'g-3')))
  expect(saved.map((x) => [x.direction, x.sender, x.mentionsBot, x.seenByBot])).toEqual([['in', 'contact', false, false]])
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, B))).toEqual([])
})
