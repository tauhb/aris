import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { GuestTurnInputZ, type GuestTurnInput, type GuestTurnResult } from '@aris/contracts/channels'
import { channelSpaceKey, createDb, newWrappedSpaceKey, openChannelText, runMigrations, schema, sealChannelCredential } from '@aris/db'
import { createTestDatabase, FakeZalo, startFakeTelegram } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import type { Deps } from '../src/deps.ts'
import { ingest } from '../src/ingest.ts'
import { createMailer } from '@aris/mail'
import { FeatureGate } from '../src/features.ts'
import { createNotifier } from '../src/notify.ts'
import { OutboxWorker } from '../src/outbox.ts'
import { TurnWorker } from '../src/turns.ts'
import { type LockClient, type Schedule, ZaloManager } from '../src/zalo/manager.ts'
import { LiveHub, type LiveDriver } from '../src/live/hub.ts'
import type { Transcriber } from '../src/voice/transcribe.ts'

export async function startHarness() {
  const t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const { db, pool } = createDb(t.ownerUrl)
  const master = randomBytes(32)
  const tg = await startFakeTelegram()
  await db.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' }, { id: 'b9', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Codex', engine: 'agent' }])
  await db.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Shop An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(master, 'c1', { kind: 'telegram', token: tg.token, webhookSecret: 'sec-1' }), externalRef: '@shop_anphat_bot' })
  await db.insert(schema.channelMember).values({ channelId: 'c1', userId: 'minh', orgId: 'o1', addedBy: 'lan' })
  let clock = new Date('2026-11-11T03:00:00Z')
  const zalo = new FakeZalo()
  zalo.now = () => clock.getTime()
  await db.insert(schema.channel).values({ id: 'z1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_personal', name: 'An Phát Shop', defaultBotId: 'b1', autoReplyStrangers: false,
    credential: sealChannelCredential(master, 'z1', { kind: 'zalo_personal', uid: zalo.account.uid, cookie: zalo.cookie, imei: 'imei-gia', userAgent: 'ua-gia' }),
    externalRef: zalo.account.uid, externalLabel: '0912 *** 456', createdAt: new Date('2026-11-01T00:00:00Z') })
  let live: ZaloManager | null = null
  const managers = new Set<{ stop(): Promise<void> }>()
  const scheduled: Array<{ ms: number; run(): void; cancelled: boolean }> = []
  const schedule: Schedule = (fn, ms) => { const s = { ms, run: fn, cancelled: false }; scheduled.push(s); return () => { s.cancelled = true } }
  /** Giãn cách khởi động: đồng hồ giả tiến đúng chừng đó, không chờ thật. */
  const sleeps: number[] = []
  const sleep = async (ms: number) => { sleeps.push(ms); clock = new Date(clock.getTime() + ms) }
  const mailer = createMailer({ from: 'test@localhost' })
  const turns: GuestTurnInput[] = []
  const purged: Array<{ botId: string; threadId: string }> = []
  let purgeFails = false
  const briefInputs: string[] = []
  let brief: (p: { botId: string; text: string }) => Promise<{ summary: string | null; suggestedReply: string | null }> = async () => ({ summary: null, suggestedReply: null })
  let transcribe: Transcriber['transcribe'] = async () => ({ text: '', seconds: 0 })
  /** Whisper giả: test đổi hàm bằng setTranscriber. */
  const transcriber: Transcriber = { transcribe: (a, m) => transcribe(a, m) }
  let reply: (p: GuestTurnInput) => GuestTurnResult = () => ({ status: 'ok', text: 'Dạ, Tín chào chị.', files: [], handoff: null, tokens: 1200, runId: 'run-test' })
  const d: Deps = {
    sys: db, master, env: { publicUrl: 'http://127.0.0.1:1', baseUrl: 'http://localhost:5190' }, now: () => clock,
    adapters: makeAdapters({ master, telegramApiUrl: tg.url, publicUrl: 'http://127.0.0.1:1', zalo: () => live }),
    // Kiểm hợp đồng như runtime thật (trần chữ 60.000, peers…): lượt vi phạm làm test ném lỗi.
    runtime: { turn: async (p) => { turns.push(GuestTurnInputZ.parse(p)); return reply(p) }, purge: async (refs) => { if (purgeFails) throw new Error('runtime tắt'); purged.push(...refs) }, brief: (p) => brief(p) },
    notifier: createNotifier({ sys: db, mailer, baseUrl: 'http://localhost:5190', now: () => clock }),
    features: new FeatureGate(db, () => clock),
    transcriber, mediaLocal: true,
  }
  let seq = 1
  const h = {
    d, db, master, ownerUrl: t.ownerUrl, tg, mailer, /** Thư đã gửi (mailer giả trong bộ nhớ). */ sentMail: mailer.outbox, turns, purged, setPurgeFails(v: boolean) { purgeFails = v }, briefInputs, setBrief(fn: typeof brief) { brief = fn }, turnWorker: new TurnWorker(d), outbox: new OutboxWorker(d),
    setReply(fn: typeof reply) { reply = fn },
    transcriber, setTranscriber(fn: Transcriber['transcribe']) { transcribe = fn },
    zalo, scheduled, sleeps,
    /** Manager dùng kết nối khoá riêng (mỗi manager một kết nối: khoá advisory tái nhập trong cùng phiên Postgres). */
    zaloManager(o: { asLive?: boolean; max?: number; wrap?: (c: LockClient) => LockClient; random?: () => number; onConnect?: () => void; lockTimeoutMs?: number } = {}) {
      const connect = async () => { o.onConnect?.(); const c = await pool.connect() as unknown as LockClient; return o.wrap ? o.wrap(c) : c }
      // Jitter mặc định 0 (random 0.5): lịch nối lại đúng RECONNECT_MS.
      const m = new ZaloManager(d, { client: zalo, connect, schedule, sleep, random: o.random ?? (() => 0.5), ...(o.lockTimeoutMs ? { lockTimeoutMs: o.lockTimeoutMs } : {}), ...(o.max ? { max: o.max } : {}) })
      managers.add(m)
      if (o.asLive !== false) { live = m; d.heldZalo = () => m.held() }
      return m
    },
    /** Bộ giữ kết nối chung với driver giả (mỗi hub một kết nối khoá riêng). */
    liveHub(driver: LiveDriver, o: { max?: number } = {}) {
      const connect = async () => pool.connect() as unknown as LockClient
      const m = new LiveHub(d, driver, { connect, schedule, sleep, random: () => 0.5, max: o.max ?? 200 })
      managers.add(m)
      return m
    },
    /** Chạy hẹn kế tiếp chưa huỷ (nối lại giãn dần). */
    async runNext() { const s = scheduled.find((x) => !x.cancelled); if (!s) throw new Error('không có hẹn'); s.cancelled = true; s.run(); await new Promise((r) => setTimeout(r, 50)) },
    advance(ms: number) { clock = new Date(clock.getTime() + ms) },
    /** Kết nối LISTEN riêng (relay thành viên); end huỷ hẳn kết nối. */
    async listenClient() {
      const c = await pool.connect()
      return { query: (q: string) => c.query(q), on: (e: 'notification' | 'error', fn: (x: never) => void) => c.on(e, fn as never), end: async () => { c.release(true) } }
    },
    now: () => clock,
    dm: (chatId: string, name: string, text: string, externalId = String(seq++)) =>
      ingest(d, 'c1', { type: 'message', message: { thread: { kind: 'direct', externalId: chatId }, from: { externalId: chatId, name }, externalId, text, mentionsBot: true, at: clock } }),
    group: (chatId: string, fromId: string, name: string, text: string, mentionsBot: boolean) =>
      ingest(d, 'c1', { type: 'message', message: { thread: { kind: 'group', externalId: chatId, title: 'Đại lý miền Nam' }, from: { externalId: fromId, name }, externalId: String(seq++), text, mentionsBot, at: clock } }),
    async thread(externalId: string) { const [r] = await db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, externalId)); return r! },
    async texts(threadId: string) {
      const key = await channelSpaceKey(db, master, 's1')
      const rows = await db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, threadId)).orderBy(schema.channelMessage.createdAt)
      return rows.map((r) => ({ sender: r.sender, draft: r.draft, text: r.text ? openChannelText(key, r.id, r.text) : null, fileId: r.fileId }))
    },
    async close() { for (const m of managers) await m.stop(); await tg.close(); await pool.end(); await t.drop() },
  }
  return h
}
export type Harness = Awaited<ReturnType<typeof startHarness>>
