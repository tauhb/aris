// NC19 Task 16: tin kênh kích hoạt workflow (ghi workflow_event trong transaction ingest, bot vẫn nhận lượt như cũ).
import { randomUUID } from 'node:crypto'
import { asc, eq, isNull } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { claimWorkflowEvents, createDb, joinRoom, markWorkflowEvents, schema } from '@aris/db'
import type { Graph, TriggerChannelConfig } from '@aris/contracts/workflows'
import { ingest } from '../src/ingest.ts'
import { matches, WorkflowListen } from '../src/workflow-listen.ts'
import { VoiceWorker } from '../src/voice/worker.ts'
import { enrichInbound } from '../src/guest-media.ts'
import { type Harness, startHarness } from './harness.ts'
import { G, seedRoom } from './room-setup.ts'

let h: Harness
let listen: WorkflowListen
let roomId = ''
const cfg = (o: Partial<TriggerChannelConfig> & { match?: TriggerChannelConfig['match'] } = {}): TriggerChannelConfig =>
  ({ channelId: 'c1', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true, ...o })
const base = { text: 'xin chào', roomId: null, fromGuest: true }

let n = 0
/** Workflow bật, đã xuất bản, nghe một kênh. */
async function listening(config: Partial<TriggerChannelConfig> = {}, o: { channelId?: string } = {}) {
  const id = `wl${++n}-${randomUUID().slice(0, 6)}`
  const g: Graph = { steps: [{ id: 's_trig0001', kind: 'trigger.channel', name: 'Tin kênh', config: cfg({ channelId: o.channelId ?? 'c1', ...config }), pos: { x: 0, y: 0 } }], edges: [] } as unknown as Graph
  await h.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${n}`, draft: g, createdBy: 'lan', status: 'on', runAs: 'lan' })
  await h.db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'lan' })
  await h.db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
/** Sự kiện chưa xử lý. */
const pending = () => h.db.select().from(schema.workflowEvent).where(isNull(schema.workflowEvent.dispatchedAt)).orderBy(asc(schema.workflowEvent.id))
/** Lấy (giải mã) và đánh dấu đã xử lý mọi sự kiện đang chờ. */
const drain = () => h.db.transaction(async (tx) => {
  const e = await claimWorkflowEvents(tx, h.master, 100)
  await markWorkflowEvents(tx, e.map((x) => x.id), new Date())
  return e
})
const flushEvents = async () => { await h.db.update(schema.workflowEvent).set({ dispatchedAt: new Date() }) }

beforeAll(async () => {
  h = await startHarness()
  listen = new WorkflowListen({ sys: h.db, master: h.master, ttlMs: 0 })
  h.d.workflowListen = listen
  vi.spyOn(console, 'error').mockImplementation(() => {})
  roomId = await seedRoom(h)
})
beforeEach(async () => { await h.db.update(schema.workflow).set({ status: 'off' }); await flushEvents() }) // mỗi test tự dựng workflow nghe của mình
afterEach(() => { vi.useRealTimers() })
afterAll(async () => { vi.restoreAllMocks(); await h.close() })

test('matches: từ khoá không phân biệt hoa thường và dấu, tách theo dấu phẩy', () => {
  const c = cfg({ match: { mode: 'keywords', value: 'hoàn tiền, đổi hàng' } })
  expect(matches(c, { ...base, text: 'Em muốn HOAN TIEN' })).toBe(true)
  expect(matches(c, { ...base, text: 'cho em DOI HANG nhé' })).toBe(true)
  expect(matches(c, { ...base, text: 'cho hỏi giá' })).toBe(false)
  expect(matches(cfg({ match: { mode: 'keywords', value: ' , ' } }), base)).toBe(false)
})

test('matches: any luôn khớp; regex cờ iu, lỗi biên dịch hoặc dài quá 300 ký tự thì không khớp', () => {
  expect(matches(cfg(), base)).toBe(true)
  const r = (value: string, text: string) => matches(cfg({ match: { mode: 'regex', value } }), { ...base, text })
  expect(r('^ĐƠN\\s*\\d+$', 'đơn 12')).toBe(true)
  expect(r('(', 'đơn 12')).toBe(false)
  expect(r('a'.repeat(301), 'a'.repeat(301))).toBe(false)
  expect(r('', 'abc')).toBe(false)
})

test('matches: guestsOnly bỏ tin của thành viên; roomId lọc theo nhóm', () => {
  expect(matches(cfg({ guestsOnly: true }), { ...base, fromGuest: false })).toBe(false)
  expect(matches(cfg({ guestsOnly: false }), { ...base, fromGuest: false })).toBe(true)
  expect(matches(cfg({ roomId: 'G1' }), { ...base, roomId: 'G1' })).toBe(true)
  expect(matches(cfg({ roomId: 'G1' }), { ...base, roomId: 'G2' })).toBe(false)
  expect(matches(cfg({ roomId: 'G1' }), { ...base, roomId: null })).toBe(false)
  // C1: chat riêng ở kênh Thành viên không bao giờ khớp, lớp chặn thêm ngoài ingest
  expect(matches(cfg({ guestsOnly: false }), { ...base, fromGuest: false, memberDirect: true })).toBe(false)
})

test('R34: regex bùng nổ (a+)+$ bị cắt giờ, không khớp, không treo', () => {
  const t0 = Date.now()
  const hit = matches(cfg({ match: { mode: 'regex', value: '(a+)+$' } }), { ...base, text: `${'a'.repeat(3000)}b` })
  const took = Date.now() - t0
  expect(hit).toBe(false)
  expect(took).toBeLessThan(1000)
  // Chữ dài bị cắt 4000 ký tự trước khi khớp: mẫu chỉ ở cuối chữ dài không thấy.
  expect(matches(cfg({ match: { mode: 'regex', value: 'CUOI$' } }), { ...base, text: `${'x'.repeat(5000)}CUOI` })).toBe(false)
  // Sau khi một mẫu quá giờ, mẫu khác vẫn chạy bình thường.
  expect(matches(cfg({ match: { mode: 'regex', value: 'giá' } }), { ...base, text: 'cho hỏi giá' })).toBe(true)
})

test('ingest tin khớp: có workflow_event (payload đủ channel.id, conversation.threadId), bot vẫn nhận lượt như cũ', async () => {
  const wid = await listening({ match: { mode: 'keywords', value: 'đổi size' } })
  expect(await h.dm('701', 'Chị Hạnh', 'Em muốn DOI SIZE đơn hôm qua')).toBe('scheduled')
  const th = await h.thread('701')
  expect(th.turnDueAt).not.toBeNull() // bot nhận lượt song song
  const rows = await pending()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ workflowId: wid, spaceId: 's1', orgId: 'o1', dispatchedAt: null })
  const [e] = await drain()
  expect(e!.payload).toMatchObject({
    channel: { id: 'c1', name: 'Shop An Phát', kind: 'telegram' }, conversation: { threadId: th.id },
    from: { externalId: '701', name: 'Chị Hạnh' }, text: 'Em muốn DOI SIZE đơn hôm qua',
  })
  expect(typeof (e!.payload as { at: unknown }).at).toBe('string')
  await flushEvents()
})

test('tin không khớp, hoặc workflow nghe kênh khác: không có sự kiện', async () => {
  await listening({ match: { mode: 'keywords', value: 'đổi size' } }, { channelId: 'z1' })
  const mine = await listening({ match: { mode: 'keywords', value: 'đổi size' } })
  expect(await h.dm('702', 'Anh Quân', 'cho hỏi giá')).toBe('scheduled')
  expect(await h.dm('703', 'Anh Quân', 'đổi size giúp em')).toBe('scheduled')
  expect((await pending()).map((r) => r.workflowId)).toEqual([mine]) // workflow nghe z1 không nhận tin của c1
  await flushEvents()
})

test('tin trùng (webhook gửi lại): chỉ một sự kiện', async () => {
  await listening({ match: { mode: 'keywords', value: 'trùng-mã' } })
  const ev = { type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: '704' }, from: { externalId: '704', name: 'Chị Lan' }, externalId: 'm-dup-1', text: 'trùng-mã', mentionsBot: true, at: h.now() } }
  expect(await ingest(h.d, 'c1', ev)).toBe('scheduled')
  expect(await ingest(h.d, 'c1', ev)).toBe('duplicate')
  expect((await pending())).toHaveLength(1)
  await flushEvents()
})

test('khách bị chặn và nhóm chưa duyệt không kích hoạt (giống bot không nhận)', async () => {
  await listening({ match: { mode: 'keywords', value: 'khuyến mại' }, guestsOnly: true })
  await h.dm('705', 'Spam', 'chào')
  await h.db.update(schema.channelContact).set({ state: 'blocked' }).where(eq(schema.channelContact.externalId, '705'))
  expect(await h.dm('705', 'Spam', 'khuyến mại lớn')).toBe('blocked')
  expect(await h.group('-77', '706', 'Quân', 'khuyến mại nhóm', true)).toBe('pending_group')
  expect(await h.group('-77', '706', 'Quân', 'khuyến mại nhóm nữa', true)).toBe('pending_group')
  expect(await pending()).toEqual([])
  // Duyệt nhóm rồi thì tin sau kích hoạt, kể cả tin không nhắc bot.
  await h.db.update(schema.channelThread).set({ state: 'bot', botId: 'b1' }).where(eq(schema.channelThread.externalId, '-77'))
  expect(await h.group('-77', '706', 'Quân', 'khuyến mại nhóm đã duyệt', false)).toBe('ignored')
  const [e] = await drain()
  expect(e!.payload).toMatchObject({ text: 'khuyến mại nhóm đã duyệt', conversation: { threadId: expect.any(String) } })
  await flushEvents()
})

test('lỗi SQL thật trong onInbound không làm hỏng giao dịch ingest (SAVEPOINT): tin vẫn lưu, bot vẫn nhận lượt', async () => {
  const wid = await listening({ match: { mode: 'keywords', value: 'lỗi-sql' } })
  const l2 = new WorkflowListen({ sys: h.db, master: h.master, ttlMs: 60_000 })
  h.d.workflowListen = l2
  try {
    await h.dm('708', 'Chị Mai', 'mồi cache') // nạp cache danh sách nghe của c1 (có wid)
    // Xoá workflow: bản cache còn giữ nó, insert workflow_event vi phạm khoá ngoại (lỗi SQL thật làm hỏng transaction nếu không có savepoint).
    await h.db.delete(schema.workflow).where(eq(schema.workflow.id, wid))
    expect(await h.dm('708', 'Chị Mai', 'lỗi-sql đây')).toBe('scheduled')
    const th = await h.thread('708')
    expect(th.turnDueAt).not.toBeNull()
    expect((await h.texts(th.id)).map((x) => x.text)).toContain('lỗi-sql đây')
    expect(await pending()).toEqual([])
    expect(console.error).toHaveBeenCalled()
  } finally { h.d.workflowListen = listen }
})

test('tin ra (người trực gõ từ điện thoại, echo) không phải tin vào: không sự kiện', async () => {
  await listening({ match: { mode: 'any', value: '' }, guestsOnly: false })
  await h.dm('709', 'Chị Hà', 'chào shop')
  await flushEvents()
  expect(await ingest(h.d, 'c1', { type: 'own_message', thread: { kind: 'direct', externalId: '709' }, externalId: 'own-1', text: 'Dạ shop nghe', at: h.now() } as never)).toBe('own')
  expect((await pending())).toHaveLength(0)
})

test('C1: kênh Thành viên (audience member): chat riêng với bot không kích hoạt workflow dù guestsOnly=false', async () => {
  await h.db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'minh', orgId: 'o1' }]).onConflictDoNothing()
  await h.db.insert(schema.channel).values({ id: 'tgm', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Telegram nội bộ', defaultBotId: 'b1', autoReplyStrangers: false, audience: 'member', credential: 'x' })
  await h.db.insert(schema.channelMemberLink).values({ channelId: 'tgm', externalUserId: 'T-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn', linkedAt: h.now() })
  h.d.member = { send: async () => ({ threadId: 'th-minh', runId: 'rm1', messageId: 'm1', eventSeq: 1, botId: 'b1', duplicate: false }), async answer() {}, session: async () => { throw new Error('không dùng') } } as never
  await h.db.insert(schema.thread).values({ id: 'th-minh', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'minh', kind: 'bot' })
  await h.db.insert(schema.run).values({ id: 'rm1', orgId: 'o1', spaceId: 's1', threadId: 'th-minh', botId: 'b1', userId: 'minh', status: 'running' })
  await listening({ channelId: 'tgm', guestsOnly: true })
  await listening({ channelId: 'tgm', guestsOnly: false })
  const msg = { thread: { kind: 'direct' as const, externalId: 'T-minh' }, from: { externalId: 'T-minh', name: 'Minh' }, externalId: 'tm-1', text: 'tóm tắt đơn', mentionsBot: true, at: h.now() }
  expect(await ingest(h.d, 'tgm', { type: 'message', message: msg })).toBe('scheduled')
  expect(await pending()).toEqual([])
})

test('R38: roomId của trigger là id channel_room: tin trong phòng khớp, nhóm chưa vào phòng không khớp', async () => {
  const wid = await listening({ roomId, match: { mode: 'any', value: '' } })
  await h.group('-89', '707', 'Quân', 'mở nhóm', true)
  await h.db.update(schema.channelThread).set({ state: 'bot', botId: 'b1' }).where(eq(schema.channelThread.externalId, '-89'))
  await h.group('-89', '707', 'Quân', 'tin nhóm không phòng', false)
  expect(await pending()).toEqual([])
  expect(await h.group(G, '707', 'Quân', 'tin trong phòng', false)).not.toBe('duplicate')
  const [e] = await drain()
  expect(e).toMatchObject({ workflowId: wid })
  expect(e!.payload).toMatchObject({ text: 'tin trong phòng', conversation: { threadId: 'gt', roomId } })
})

test('R39: người lạ nhắn riêng (kênh không tự trả lời người lạ) VẪN kích hoạt; khách bị chặn không', async () => {
  const wid = await listening({ channelId: 'z1', match: { mode: 'any', value: '' } })
  expect(await ingest(h.d, 'z1', { type: 'message', message: { thread: { kind: 'direct', externalId: 'la-1' }, from: { externalId: 'la-1', name: 'Người lạ' }, externalId: 'zl-1', text: 'alo shop', mentionsBot: true, at: h.now() } })).toBe('stranger')
  const [e] = await drain()
  expect(e).toMatchObject({ workflowId: wid })
  expect(e!.payload).toMatchObject({ channel: { id: 'z1' }, text: 'alo shop' })
})

test('I2: Phòng Khách nhiều kênh: tin mới duyệt listener của mọi kênh trong phòng với channel/thread riêng; tin tới lần hai qua kênh kia không lặp', async () => {
  const w1 = await listening({ channelId: 'c1' }), w2 = await listening({ channelId: 'c2' })
  const m = (id: string) => ({ type: 'message' as const, message: { thread: { kind: 'group' as const, externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '901', name: 'Anh Quân' }, externalId: id, text: 'cho em báo giá', mentionsBot: false, at: h.now() } })
  await ingest(h.d, 'c1', m('r-1'))
  await ingest(h.d, 'c2', m('r-1')) // cùng tin tới qua tài khoản kia: trùng
  const evs = await drain()
  expect(evs.map((e) => e.workflowId).sort()).toEqual([w1, w2].sort())
  const of = (w: string) => evs.find((e) => e.workflowId === w)!.payload
  expect(of(w1)).toMatchObject({ channel: { id: 'c1' }, conversation: { threadId: 'gt', roomId } })
  expect(of(w2)).toMatchObject({ channel: { id: 'c2' }, conversation: { threadId: 'gm', roomId } })
  expect(await pending()).toEqual([])
})

test('M4: tin của bot/tài khoản tự động không kích hoạt (chat riêng, nhóm, phòng, kể cả policy human)', async () => {
  const wid = await listening({ guestsOnly: false })
  await ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '902', name: 'Bot lạ', automated: true }, externalId: 'au-1', text: 'quảng cáo', mentionsBot: false, at: h.now() } })
  await h.db.update(schema.channelRoom).set({ autoPolicy: 'human' }).where(eq(schema.channelRoom.id, roomId))
  await ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '902', name: 'Bot lạ', automated: true }, externalId: 'au-2', text: 'quảng cáo 2', mentionsBot: false, at: h.now() } })
  await h.db.update(schema.channelRoom).set({ autoPolicy: 'ignore' }).where(eq(schema.channelRoom.id, roomId))
  expect((await pending()).filter((r) => r.workflowId === wid)).toEqual([])
})

test('M2: tin lấy bù quá cũ (quá CATCHUP.replyMs) không kích hoạt', async () => {
  await listening()
  const old = new Date(h.now().getTime() - 3 * 24 * 3600_000)
  await ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'direct', externalId: '720' }, from: { externalId: '720', name: 'Chị Cũ' }, externalId: 'cu-1', text: 'tin cũ', mentionsBot: true, at: old, catchUp: true } })
  expect(await pending()).toEqual([])
})

test('M3: tin thoại: không kích hoạt lúc chờ phiên âm, kích hoạt sau khi có bản chữ', async () => {
  const wid = await listening({ match: { mode: 'keywords', value: 'đổi áo' } })
  h.setTranscriber(async () => ({ text: 'Chị muốn đổi áo size L', seconds: 23 }))
  h.tg.serveFile('/voice/wl1.ogg', Buffer.from('OggS-giả'), 'audio/ogg')
  const ev = { type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: '721' }, from: { externalId: '721', name: 'Chị Hạnh' }, externalId: 'wl-v1', text: '[Tin nhắn thoại]', mentionsBot: true, at: h.now(), attachments: [{ url: `${h.tg.url}/voice/wl1.ogg`, kind: 'audio' as const }] } }
  await ingest(h.d, 'c1', ev); await enrichInbound(h.d, 'c1', ev)
  expect(await pending()).toEqual([])
  expect(await new VoiceWorker(h.d, h.transcriber).tick()).toBe(true)
  const [e] = await drain()
  expect(e).toMatchObject({ workflowId: wid })
  expect(e!.payload).toMatchObject({ text: 'Chị muốn đổi áo size L', conversation: { threadId: (await h.thread('721')).id } })
})

test('C2: nạp danh sách nghe TRƯỚC giao dịch: pool chỉ 1-2 kết nối vẫn xong khi nhiều tin đồng thời (không treo pool)', async () => {
  await listening()
  for (const max of [1, 2]) {
    const small = createDb(h.ownerUrl, max)
    try {
      const d = { ...h.d, sys: small.db, workflowListen: new WorkflowListen({ sys: small.db, master: h.master, ttlMs: 0 }) }
      const res = await Promise.race([
        Promise.all([1, 2, 3, 4, 5].map((i) => ingest(d, 'c1', { type: 'message', message: { thread: { kind: 'direct', externalId: `730${max}${i}` }, from: { externalId: `730${max}${i}`, name: 'Khách' }, externalId: `pl-${max}-${i}`, text: 'xin chào', mentionsBot: true, at: h.now() } }))),
        new Promise<string>((r) => { setTimeout(() => r('TREO'), 8000) }),
      ])
      expect(res).not.toBe('TREO')
    } finally { await small.pool.end() }
  }
  expect((await pending()).length).toBe(10)
}, 30_000)

test('cache 30 giây: workflow mới chỉ thấy sau khi hết hạn; nạp lỗi thì dùng bản cũ, không ném', async () => {
  let clock = 1_000_000
  const l = new WorkflowListen({ sys: h.db, master: h.master, now: () => clock })
  const [ch] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, 'c1'))
  const fire = () => h.db.transaction((tx) => l.onInbound(tx, { ch: ch!, threadId: 'x', threadKind: 'direct', roomId: null, fromGuest: true, from: { externalId: 'u', name: null }, text: 'a', at: h.now(), sourceKey: null }))
  await l.preload(['c1'])
  await listening()
  await l.preload(['c1'])
  expect(await fire()).toEqual([])
  clock += 31_000
  await l.preload(['c1'])
  expect(await fire()).toHaveLength(1)
})

test('R34: mẫu quá giờ bị phạt: lần sau bỏ qua ngay (không chờ 50 ms nữa), hết phạt thì chạy lại', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-02T10:00:00Z'))
  const c = cfg({ match: { mode: 'regex', value: '(b+)+$' } })
  const t = { ...base, text: `${'b'.repeat(3000)}c` }
  expect(matches(c, t)).toBe(false)
  const t0 = performance.now()
  expect(matches(c, t)).toBe(false)
  expect(performance.now() - t0).toBeLessThan(10)
  vi.setSystemTime(new Date('2026-12-02T10:01:30Z'))
  const t1 = performance.now()
  expect(matches(c, t)).toBe(false)
  expect(performance.now() - t1).toBeGreaterThan(10) // chạy lại thật rồi lại quá giờ
})

test('M5: chuẩn hoá NFC: chữ tách dấu (NFD) vẫn khớp từ khoá và regex tiếng Việt', () => {
  expect(matches(cfg({ match: { mode: 'keywords', value: 'hoàn tiền' } }), { ...base, text: 'hoàn tiền'.normalize('NFD') })).toBe(true)
  expect(matches(cfg({ match: { mode: 'regex', value: 'hoàn\\s+tiền' } }), { ...base, text: 'HOÀN  TIỀN'.normalize('NFD') })).toBe(true)
})

test('M7: chữ trong payload cắt theo byte: tin nhiều byte (3 byte/ký tự) vẫn gọn dưới 64 KB', async () => {
  const wid = await listening()
  await h.dm('740', 'Chị Dài', '日'.repeat(30_000))
  const [e] = await drain()
  expect(e).toMatchObject({ workflowId: wid })
  expect(Buffer.byteLength(JSON.stringify(e!.payload))).toBeLessThan(64 * 1024)
  expect((e!.payload as { text: string }).text.length).toBeGreaterThan(1000)
})

test('N3: tin bị xoá rồi nhận lại (cùng mã tin) không sinh sự kiện lần hai, kể cả sự kiện đã phát; phòng nhiều kênh cùng tin cùng khoá', async () => {
  await listening()
  await h.dm('750', 'Chị Xoá', 'chào shop', 'sk-1')
  expect(await drain()).toHaveLength(1)
  await h.db.delete(schema.channelMessage).where(eq(schema.channelMessage.externalId, 'sk-1'))
  expect(await h.dm('750', 'Chị Xoá', 'chào shop', 'sk-1')).toBe('scheduled')
  expect(await pending()).toEqual([])
  // Phòng: xoá tin của phòng rồi tin tới lại qua tài khoản kia.
  await listening({ channelId: 'c2' }) // workflow nghe c1 ở đầu test vẫn bật
  const m = (id: string) => ({ type: 'message' as const, message: { thread: { kind: 'group' as const, externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '903', name: 'Anh Tư' }, externalId: id, text: 'báo giá', mentionsBot: false, at: h.now() } })
  await ingest(h.d, 'c1', m('rk-1'))
  expect(await drain()).toHaveLength(2) // một workflow nghe c1, một nghe c2
  await h.db.delete(schema.channelMessage).where(eq(schema.channelMessage.roomId, roomId))
  await ingest(h.d, 'c2', m('rk-1'))
  expect(await pending()).toEqual([])
})

test('N4: tin thoại quá CATCHUP.replyMs không kích hoạt khi có bản chữ', async () => {
  await listening()
  const ev = { type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: '751' }, from: { externalId: '751', name: 'Chị Cũ' }, externalId: 'wl-v2', text: '[Tin nhắn thoại]', mentionsBot: true, at: h.now() } }
  await ingest(h.d, 'c1', ev)
  const [m] = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.externalId, 'wl-v2'))
  const [ch] = await h.db.select().from(schema.channel).where(eq(schema.channel.id, 'c1'))
  expect(await listen.voiceTarget(m!, ch!, h.now())).not.toBeNull()
  expect(await listen.voiceTarget(m!, ch!, new Date(h.now().getTime() + 3 * 24 * 3600_000))).toBeNull()
})

test('P1: khoá chống trùng gồm hội thoại/phòng: cùng mã tin ở hai nhóm cùng kênh → hai sự kiện; ở hai phòng → hai; gửi lại cùng hội thoại → một', async () => {
  await listening()
  const grp = (chat: string, id: string) => ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: chat, title: `Nhóm ${chat}` }, from: { externalId: '960', name: 'Anh Ba' }, externalId: id, text: 'xin chào', mentionsBot: false, at: h.now() } })
  for (const chat of ['-95', '-96']) { await grp(chat, 'seed'); await h.db.update(schema.channelThread).set({ state: 'bot', botId: 'b1' }).where(eq(schema.channelThread.externalId, chat)) }
  await drain()
  await grp('-95', 'dup-1'); await grp('-96', 'dup-1')
  expect(await drain()).toHaveLength(2)
  await grp('-95', 'dup-1')
  expect(await pending()).toEqual([])
  // Hai phòng, cùng mã tin.
  const G2 = '-100888'
  await h.db.insert(schema.channelThread).values([
    { id: 'gm2', orgId: 'o1', channelId: 'c2', kind: 'group', externalId: G2, title: 'Phòng 2', botId: 'b2', state: 'bot', createdAt: new Date('2026-11-03T00:00:00Z') },
    { id: 'gt2', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: G2, title: 'Phòng 2', botId: 'b1', state: 'bot', createdAt: new Date('2026-11-04T00:00:00Z') },
  ])
  await h.db.transaction((tx) => joinRoom(tx, { threadId: 'gm2', audience: 'guest' })); await h.db.transaction((tx) => joinRoom(tx, { threadId: 'gt2', audience: 'guest' }))
  const room = (chat: string) => ingest(h.d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: chat, title: 'P' }, from: { externalId: '961', name: 'Anh Tư' }, externalId: 'same-1', text: 'báo giá', mentionsBot: false, at: h.now() } })
  await room(G); await room(G2)
  expect(await drain()).toHaveLength(2)
  await room(G)
  expect(await pending()).toEqual([])
})

test('N1: tin lấy bù đến trước lúc bật lại sau khôi phục (dù mới vài phút): chuyển người, không kích hoạt, không nghe tin thoại; tin sau đó như thường', async () => {
  const wid = await listening({ guestsOnly: false })
  h.setTranscriber(async () => ({ text: 'đổi áo', seconds: 3 }))
  h.d.hold = Object.assign((at: Date | null | undefined) => !at || at.getTime() < h.now().getTime() - 60_000, { until: 0 })
  const ago = (ms: number) => new Date(h.now().getTime() - ms)
  const dm = (id: string, at: Date, extra: object = {}) => ({ type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: id }, from: { externalId: id, name: 'Khách' }, externalId: `${id}-1`, text: 'hỏi giá', mentionsBot: true, at, catchUp: true, ...extra } })
  try {
    expect(await ingest(h.d, 'c1', dm('730', ago(300_000)))).toBe('stale')
    expect(await h.thread('730')).toMatchObject({ state: 'needs_human', turnDueAt: null })
    h.tg.serveFile('/voice/n1.ogg', Buffer.from('OggS-giả'), 'audio/ogg')
    const voice = dm('731', ago(300_000), { attachments: [{ url: `${h.tg.url}/voice/n1.ogg`, kind: 'audio' as const }] })
    expect(await ingest(h.d, 'c1', voice)).toBe('stale')
    await enrichInbound(h.d, 'c1', voice)
    expect(await new VoiceWorker(h.d, h.transcriber).tick()).toBe(false)
    const group = { type: 'message' as const, message: { thread: { kind: 'group' as const, externalId: G, title: 'Khách sỉ An Phát' }, from: { externalId: '732', name: 'Khách' }, externalId: 'n1-g', text: 'hỏi giá', mentionsBot: true, at: ago(300_000), catchUp: true } }
    expect(await ingest(h.d, 'c1', group)).toBe('stale')
    expect(await pending()).toEqual([])
    // Đến sau lúc bật lại (kể cả lấy bù), và tin thường không phải lấy bù: như cũ.
    expect(await ingest(h.d, 'c1', dm('733', ago(30_000)))).toBe('scheduled')
    expect(await ingest(h.d, 'c1', dm('734', ago(300_000), { catchUp: false }))).toBe('scheduled')
    expect((await pending()).map((e) => e.workflowId)).toEqual([wid, wid])
  } finally {
    h.d.hold = undefined
    await h.db.update(schema.channelThread).set({ state: 'bot' }).where(eq(schema.channelThread.externalId, G))
  }
})
