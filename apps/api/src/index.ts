import { serve } from '@hono/node-server'
import { automationPaused } from '@aris/contracts/automation-paused'
import { internalHost } from '@aris/contracts/internal-host'
import { warnIfSelfMissing } from '@aris/contracts/source-egress'
import { backfillSpend, createDb } from '@aris/db'
import { createApp } from './app.ts'
import { watchBackups } from './backup-watch.ts'
import { createAuth } from './auth.ts'
import { createEventBus } from './event-bus.ts'
import { httpRuntimeClient } from './runtime-client.ts'
import { httpChannelsClient } from './channels/client.ts'
import { internalApp } from './internal.ts'
import { attachComputerProxy } from './computer.ts'
import { attachHandProxy } from './hand.ts'
import type { Server } from 'node:http'
import { channelsInternalUrl, loadEnv } from './env.ts'
import { createMailer } from '@aris/mail'
import { provisionNewUser } from './provision.ts'
import { runProbeRound } from './tool-probe.ts'
import { chatAdapter, emailAdapter, inAppAdapter } from './notifications/adapters.ts'
import { pushAdapter } from './notifications/push.ts'
import { NotificationWorker } from './notifications/worker.ts'

const env = loadEnv()
warnIfSelfMissing()
const sys = createDb(env.databaseUrl)
const app = createDb(env.appDatabaseUrl)
const mailer = createMailer({ smtpUrl: env.smtpUrl, from: env.mailFrom, outboxFile: env.mailOutbox })
const auth = createAuth({ systemDb: sys.db, env, mailer, onUserCreated: async (u, entry) => { await provisionNewUser(sys.db, env.masterKey, u, { defaultBudgetUsd: env.defaultOrgBudgetUsd, entry }) } })
const events = await createEventBus(env.databaseUrl)
const runtime = httpRuntimeClient(process.env.ARIS_RUNTIME_INTERNAL_URL ?? 'http://127.0.0.1:3200', process.env.ARIS_INTERNAL_SECRET ?? '')
// Mặc định chỉ nghe trên máy này; triển khai sau reverse proxy hoặc trong container thì đặt ARIS_HOST=0.0.0.0.
const deps = { env, systemDb: sys.db, appDb: app.db, auth, runtime, events, mailer, channels: httpChannelsClient(channelsInternalUrl(), process.env.ARIS_INTERNAL_SECRET ?? '') }
const server = serve({ fetch: createApp(deps).fetch, port: Number(process.env.PORT ?? 3100), hostname: process.env.ARIS_HOST ?? '127.0.0.1',
  // Tải lên 50 MB qua đường chậm lâu hơn mặc định 5 phút của Node.
  serverOptions: { requestTimeout: 15 * 60_000 } })
// NC15a: gửi thông báo (trong app, email). Nhiều tiến trình API cùng chạy vẫn không gửi trùng (skip locked).
// Tạm dừng sau khôi phục: chỉ giao trong app; push, email, kênh chat bị bỏ qua.
const notifyWorker = new NotificationWorker({ sys: sys.db, adapters: automationPaused() ? [inAppAdapter()] : [inAppAdapter(), ...(env.vapid ? [pushAdapter({ db: sys.db, master: env.masterKey, vapid: env.vapid, egress: env.connectorEgress })] : []), emailAdapter(mailer, env.baseUrl), chatAdapter({ sys: sys.db, master: env.masterKey, baseUrl: env.baseUrl })] })
notifyWorker.start()
if (env.backup) watchBackups(sys.db)
// Long-poll/stream còn mở có thể giữ server.close() mãi: thoát ngay khi đóng xong, chậm nhất sau 5 giây.
const shutdown = () => { void notifyWorker.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref() }
process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown)
// NC1: việc nền thử lại công cụ của model trong chuỗi bot (kết quả quá 7 ngày hoặc chưa có) và xoá dòng nghỉ đã quá hạn.
// Chạy lần đầu 5 phút sau khi khởi động, rồi mỗi giờ; runProbeRound tự bỏ qua khi nhịp trước còn chạy hay instance khác đang giữ khoá.
const probeRound = () => void runProbeRound(deps).catch((e) => console.error('runProbeRound:', (e as Error).message))
setTimeout(() => { probeRound(); setInterval(probeRound, 3600_000).unref() }, 5 * 60_000).unref()
// NC15b: tính tiền cho sổ usage cũ một lần sau khi khởi động (chạy lại vô hại).
setTimeout(() => { void backfillSpend(sys.db).then((r) => console.log(`[spend] tính bù ${r.priced} dòng`)).catch((e) => console.error('[spend] tính bù:', (e as Error).message)) }, 30_000).unref()
attachComputerProxy(server as unknown as Server, runtime)
attachHandProxy(server as unknown as Server, runtime)
// Route nội bộ cho apps/channels (chế độ Thành viên Slack/Lark): cổng riêng, theo ARIS_INTERNAL_HOST (mặc định 127.0.0.1), không theo ARIS_HOST.
serve({ fetch: internalApp(deps, { secret: process.env.ARIS_INTERNAL_SECRET ?? '' }).fetch, port: env.apiInternalPort, hostname: internalHost() })
