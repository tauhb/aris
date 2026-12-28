import { serve } from '@hono/node-server'
import { internalHost } from '@aris/contracts/internal-host'
import { automationPaused, mailHold } from '@aris/contracts/automation-paused'
import { servePaused } from './paused.ts'
import { createDb, schema } from '@aris/db'
import { and, eq, ne } from 'drizzle-orm'
import { makeAdapters } from './adapters/index.ts'
import { slackDriver } from './adapters/slack.ts'
import { larkDriver } from './adapters/lark.ts'
import { emailDriver } from './adapters/email.ts'
import type { LarkClient } from './lark/client.ts'
import { larkSdkClient } from './lark/sdk.ts'
import { LiveHub } from './live/hub.ts'
import { nodeSlackTransport, type SlackTransport } from './slack/socket.ts'
import type { Deps } from './deps.ts'
import { WorkflowListen } from './workflow-listen.ts'
import { FeatureGate } from './features.ts'
import { loadChannelsEnv } from './env.ts'
import { createFileLink } from './files.ts'
import { createMailer } from '@aris/mail'
import { createNotifier } from './notify.ts'
import { OutboxWorker } from './outbox.ts'
import { internalApp, publicApp } from './server.ts'
import { refreshTelegramWebhooks } from './internal.ts'
import { BriefWorker } from './brief.ts'
import { RemindWorker } from './remind.ts'
import { httpTranscriber } from './voice/transcribe.ts'
import { VoiceWorker } from './voice/worker.ts'
import { httpGuestRuntime, TurnWorker } from './turns.ts'
import { httpMemberApi } from './member/api.ts'
import { MemberRelay, type ListenClient } from './member/relay.ts'
import type { ZaloClient } from './zalo/client.ts'
import { type LockClient, ZaloManager } from './zalo/manager.ts'
import { ZaloLogins } from './zalo/login.ts'
import { zcaClient } from './zalo/zca.ts'
import { catchUpZaloOa } from './zalo-oa/catchup.ts'
import { ZaloOaKeeper } from './zalo-oa/keeper.ts'
import { RoomKeeper } from './rooms/keeper.ts'
import { groupHasRoom } from './rooms/ingest.ts'
import { ZaloOaTokens } from './zalo-oa/tokens.ts'
import { WidgetHub } from './widget/hub.ts'

/** CHỈ CHO E2E: Zalo giả của @aris/testkit chạy trong tiến trình này, điều khiển qua 127.0.0.1:<cổng>/_ctl/*. Production từ chối. */
async function fakeZaloClient(port: number): Promise<ZaloClient> {
  if (process.env.NODE_ENV === 'production' || process.env.ARIS_E2E !== '1') throw new Error('ARIS_ZALO_FAKE_PORT chỉ dùng cho e2e (ARIS_E2E=1), không dùng ở production')
  const { FakeZalo } = await import('@aris/testkit')
  const fake = new FakeZalo()
  await fake.serve(port)
  console.log(`aris channels: Zalo giả ở 127.0.0.1:${port} (chỉ cho e2e)`)
  return fake
}

/** CHỈ CHO E2E: Slack giả của @aris/testkit chạy trong tiến trình này (Web API ở 127.0.0.1:<cổng>, Socket Mode trong bộ nhớ). Production từ chối. */
async function fakeSlack(port: number): Promise<{ apiUrl: string; transport: SlackTransport }> {
  if (process.env.NODE_ENV === 'production' || process.env.ARIS_E2E !== '1') throw new Error('ARIS_SLACK_FAKE_PORT chỉ dùng cho e2e (ARIS_E2E=1), không dùng ở production')
  const { startFakeSlack } = await import('@aris/testkit')
  const fake = await startFakeSlack({ port })
  console.log(`aris channels: Slack giả ở 127.0.0.1:${port} (chỉ cho e2e)`)
  return { apiUrl: fake.url, transport: fake.transport }
}

/** CHỈ CHO E2E: Lark giả của @aris/testkit chạy trong tiến trình này, điều khiển qua 127.0.0.1:<cổng>/_ctl/*. Production từ chối. */
async function fakeLarkClient(port: number): Promise<LarkClient> {
  if (process.env.NODE_ENV === 'production' || process.env.ARIS_E2E !== '1') throw new Error('ARIS_LARK_FAKE_PORT chỉ dùng cho e2e (ARIS_E2E=1), không dùng ở production')
  const { FakeLark } = await import('@aris/testkit')
  const fake = new FakeLark()
  await fake.serve(port)
  console.log(`aris channels: Lark giả ở 127.0.0.1:${port} (chỉ cho e2e)`)
  return fake
}

const env = loadChannelsEnv()
if (automationPaused()) await servePaused([{ port: env.port, host: process.env.ARIS_HOST ?? '127.0.0.1' }, { port: env.internalPort, host: internalHost() }])
const slackConf = env.slackFakePort ? await fakeSlack(env.slackFakePort) : { apiUrl: env.slackApiUrl, transport: nodeSlackTransport }
const larkClient = env.larkFakePort ? await fakeLarkClient(env.larkFakePort) : larkSdkClient()
const { db, pool } = createDb(env.databaseUrl)
const now = () => new Date()
const mailer = createMailer({ smtpUrl: env.smtpUrl, from: env.mailFrom, outboxFile: env.mailOutbox })
let zalo: ZaloManager | null = null
let slack: LiveHub | null = null
let lark: LiveHub | null = null
let email: LiveHub | null = null
/** Dựng ngay sau `d` (cần d); bộ nối Zalo OA chỉ gọi tới khi đã có. */
let zaloTokens: ZaloOaTokens | null = null
const d: Deps = {
  sys: db, master: env.masterKey, env, now, mailAllowPrivate: env.mailAllowPrivate, hold: mailHold(),
  adapters: makeAdapters({ master: env.masterKey, telegramApiUrl: env.telegramApiUrl, publicUrl: env.publicUrl, zalo: () => zalo,
    zaloBotApiUrl: env.zaloBotApiUrl, linkFor: (p) => createFileLink(d, p), slackApiUrl: slackConf.apiUrl, metaGraphUrl: env.meta?.graphUrl ?? 'https://graph.facebook.com/v21.0', ...(env.meta ? { metaAppSecret: env.meta.appSecret } : {}),
    zaloOa: { apiUrl: env.zaloOa?.apiUrl ?? 'https://openapi.zalo.me', tokens: (id) => zaloTokens!.source(id) }, lark: () => larkClient, live: (k) => (k === 'slack' ? slack : k === 'lark' ? lark : k === 'email' ? email : null), mailAllowPrivate: env.mailAllowPrivate }),
  runtime: httpGuestRuntime(env.runtimeUrl, env.internalSecret),
  notifier: createNotifier({ sys: db, mailer, baseUrl: env.baseUrl, now }),
  features: new FeatureGate(db, now),
  workflowListen: new WorkflowListen({ sys: db, master: env.masterKey }),
  heldZalo: () => zalo?.held() ?? [],
  syncLive: async (k) => { if (k === 'slack') await slack?.sync(); if (k === 'lark') await lark?.sync(); if (k === 'email') await email?.sync() },
  refreshLive: async (k, id) => { if (k === 'slack') await slack?.refresh(id); if (k === 'lark') await lark?.refresh(id); if (k === 'email') await email?.refresh(id) },
  member: httpMemberApi(env.apiInternalUrl, env.internalSecret),
  wakeMember: (t) => relay.wake(t),
  // Tải ảnh khách từ 127.0.0.1 (máy giả): chỉ e2e, không bao giờ ở production.
  mediaLocal: process.env.ARIS_E2E === '1' && process.env.NODE_ENV !== 'production',
  ...(env.meta ? { meta: env.meta } : {}), ...(env.zaloOa ? { zaloOa: env.zaloOa } : {}),
}
zaloTokens = new ZaloOaTokens(d)
const keeper = new ZaloOaKeeper(d, zaloTokens)
d.catchUpZaloOa = (id) => { void catchUpZaloOa(d, id).catch((e) => console.error(`[channels] lấy bù Zalo OA lỗi: kênh ${id} (${(e as Error).name})`)) }
const relay = new MemberRelay(d)
/** Kết nối LISTEN riêng lấy từ pool, keepalive như kết nối khoá; đóng thì huỷ hẳn (không trả về pool còn LISTEN). */
const listenConnect = async (): Promise<ListenClient> => {
  const c = await pool.connect()
  ;(c as unknown as { connection?: { stream?: { setKeepAlive?(on: boolean, ms: number): void } } }).connection?.stream?.setKeepAlive?.(true, 30_000)
  let ended = false
  return {
    query: (q) => c.query(q), on: (e: 'notification' | 'error', fn: (x: never) => void) => c.on(e, fn as never),
    end: async () => { if (ended) return; ended = true; c.release(true) },
  } as ListenClient
}
const zaloClient = env.zaloFakePort ? await fakeZaloClient(env.zaloFakePort) : zcaClient()
/** Kết nối giữ khoá Zalo: bật TCP keepalive (mạng treo im lặng thì hệ điều hành báo lỗi, manager đóng hết phiên). */
const lockConnect = async (): Promise<LockClient> => {
  const c = await pool.connect()
  ;(c as unknown as { connection?: { stream?: { setKeepAlive?(on: boolean, ms: number): void } } }).connection?.stream?.setKeepAlive?.(true, 30_000)
  return c as unknown as LockClient
}
zalo = new ZaloManager(d, { client: zaloClient, connect: lockConnect, max: env.zaloMaxPerProcess })
slack = new LiveHub(d, slackDriver({ apiUrl: slackConf.apiUrl, transport: slackConf.transport, onScopes: async (id, scopes) => { await db.update(schema.channel).set({ grantedScopes: scopes }).where(eq(schema.channel.id, id)) } }), { connect: lockConnect, max: env.socketMaxPerProcess })
lark = new LiveHub(d, larkDriver(larkClient, { groupHasRoom: (channelId, chatId) => groupHasRoom(d.sys, channelId, chatId) }), { connect: lockConnect, max: env.socketMaxPerProcess })
/** Địa chỉ các kênh email khác của công ty (thư giữa hai hộp aris không phải khách). */
const otherMailAddrs = async (orgId: string, channelId: string): Promise<string[]> => {
  const c = schema.channel
  const rows = await db.select({ ref: c.externalRef }).from(c).where(and(eq(c.orgId, orgId), eq(c.kind, 'email'), ne(c.id, channelId)))
  return rows.flatMap((r) => (r.ref ? [r.ref.toLowerCase()] : []))
}
email = new LiveHub(d, emailDriver({ allowPrivate: env.mailAllowPrivate, systemFrom: env.mailFrom, otherAddrs: otherMailAddrs, db, hold: d.hold }), { connect: lockConnect, max: env.socketMaxPerProcess })
const logins = new ZaloLogins(d, { client: zaloClient, manager: zalo })
const turns = new TurnWorker(d), outbox = new OutboxWorker(d)
// Hai listener: công khai (webhook) theo ARIS_HOST; nội bộ theo ARIS_INTERNAL_HOST, mặc định 127.0.0.1.
const server = serve({ fetch: publicApp(d).fetch, port: env.port, hostname: process.env.ARIS_HOST ?? '127.0.0.1' })
const internal = serve({ fetch: internalApp(d, { internalSecret: env.internalSecret, outbox, zalo: logins }).fetch, port: env.internalPort, hostname: internalHost() })
const brief = new BriefWorker(d)
const remind = new RemindWorker(d)
// NC4: ARIS_WHISPER_URL đặt thì nghe tin thoại (hàng phiên âm); không đặt thì tắt, tin thoại giữ chữ giữ chỗ.
let voice: VoiceWorker | null = null
if (env.whisperUrl) { d.transcriber = httpTranscriber(env.whisperUrl); voice = new VoiceWorker(d, d.transcriber) }
turns.start(); outbox.start(); brief.start(); remind.start(); voice?.start()
const rooms = new RoomKeeper(d); rooms.start()
// Đổi mã Zalo OA, email nhắc nối lại, dọn lượt đăng nhập hết hạn (Meta hay Zalo).
if (env.zaloOa || env.meta) keeper.start()
await relay.start(listenConnect)
// NC8a: một kết nối LISTEN cho SSE của widget (tin, trạng thái hội thoại, chữ đang chạy).
d.widgetHub = await WidgetHub.start(env.databaseUrl)
// Đăng ký trước khi khởi động Zalo (khởi động tuần tự có thể lâu): tắt giữa chừng vẫn nhả khoá, lưu phiên.
const shutdown = async () => { logins.close(); await relay.stop(); await d.widgetHub?.close(); await turns.stop(); await brief.stop(); await remind.stop(); await voice?.stop(); await outbox.stop(); keeper.stop(); rooms.stop(); await zalo?.stop(); await slack?.stop(); await lark?.stop(); await email?.stop(); server.close(); internal.close(); process.exit(0) }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown)
await zalo.start()
await slack.start()
await lark.start()
await email.start()
// Kênh Telegram nối từ trước NC20 chưa nhận message_reaction: đặt lại webhook ở nền, không chặn khởi động.
void refreshTelegramWebhooks(d).catch((e) => console.error(`[channels] đặt lại webhook Telegram lỗi (${(e as Error).name})`))
console.log(`aris channels: cổng ${env.port} (nội bộ ${env.internalPort}), webhook ${env.publicUrl}/hook/{telegram,zalo-bot}/<kênh>, ${env.publicUrl}/hook/{meta,zalo-oa}, đang giữ ${zalo.held().length} kênh Zalo, ${slack.held().length} kênh Slack, ${lark.held().length} kênh Lark, ${email.held().length} kênh Email`)
