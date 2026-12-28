import { readFile } from 'node:fs/promises'
import { rejoinByInvite, SIGNUP_TOKEN_HEADER } from './signup.ts'
import { Hono } from 'hono'
import { RPCHandler } from '@orpc/server/fetch'
import type { Db } from '@aris/db'
import { createRouter } from './router.ts'
import { publicRoutes } from './public/routes.ts'
import type { Auth } from './auth.ts'
import type { EventBus } from './event-bus.ts'
import { connectRoutes } from './connect.ts'
import { channelOAuthRoutes } from './channels/oauth.ts'
import { voiceRoutes } from './voice/routes.ts'
import { fileRoutes } from './files.ts'
import { tableUploadRoutes } from './tables/upload.ts'
import { kbRoutes } from './kb-upload.ts'
import { handRoutes } from './hand.ts'
import { desktopRoutes } from './desktop.ts'
import { hookRoutes } from './hooks.ts'
import { llmGateway } from './llm-gateway.ts'
import { appServeRoutes } from './apps/serve.ts'
import { workflowPublicRoutes } from './workflows/public.ts'
import { chatShareRoutes } from './public/chia-se.ts'
import { slidingWindow } from './public/rate-limit.ts'
import type { RuntimeClient } from './runtime-client.ts'
import type { Env } from './env.ts'
import type { Mailer } from '@aris/mail'
import type { ChannelsClient } from './channels/client.ts'

export interface AppDeps { env: Env; systemDb: Db; appDb: Db; auth: Auth; runtime: RuntimeClient; events: EventBus; mailer: Mailer; channels: ChannelsClient }

export function createApp(deps: AppDeps): Hono {
  const app = new Hono()
  app.get('/health', (c) => c.json({ ok: true }))
  app.route('/api/files', fileRoutes(deps))
  app.route('/api/tables', tableUploadRoutes(deps))
  app.route('/api/kb', kbRoutes(deps))
  app.route('/api/voice', voiceRoutes(deps))
  app.route('/api/connect', connectRoutes(deps))
  app.route('/api/channels/oauth', channelOAuthRoutes(deps))
  app.route('/api/hand', handRoutes(deps))
  app.route('/api/desktop', desktopRoutes())
  app.route('/hooks', hookRoutes(deps))
  // N1: web cần biết có được tự tạo tài khoản không. Không trả gì khác.
  app.get('/api/signup', (c) => c.json({ mode: deps.env.signupMode }))
  app.post('/api/signup/rejoin', async (c) => {
    const session = await deps.auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ message: 'Hãy đăng nhập trước.' }, 401)
    const result = await rejoinByInvite(deps.systemDb, session.user, c.req.header(SIGNUP_TOKEN_HEADER))
    if (result === 'member') return c.json({ message: 'Tài khoản này đang thuộc một công ty.' }, 409)
    if (result === 'invalid') return c.json({ message: 'Liên kết mời không dùng được cho tài khoản này.' }, 403)
    return c.json({ ok: true })
  })
  app.on(['GET', 'POST'], '/api/auth/*', (c) => deps.auth.handler(c.req.raw))
  app.route('/llm', llmGateway(deps))
  const router = createRouter()
  app.route('/v1', publicRoutes(deps, router))
  // NC11: tải CLI đã đóng gói (công khai, như tải aris-hand). Chưa build thì 404 kèm câu hướng dẫn.
  app.get('/api/cli/aris.mjs', async (c) => {
    const CLI_VERSION = await readFile(new URL('../../cli/package.json', import.meta.url), 'utf8').then((t) => String(JSON.parse(t).version ?? '1')).catch(() => '1')
    const file = new URL('../../cli/dist/aris.mjs', import.meta.url)
    const body = await readFile(file).catch(() => null)
    if (!body) return c.json({ code: 'NOT_FOUND', message: 'Chưa đóng gói CLI: chạy pnpm cli:build.' }, 404)
    return c.body(body, 200, { 'content-type': 'text/javascript; charset=utf-8', 'content-disposition': 'attachment; filename="aris.mjs"', 'x-aris-cli-version': CLI_VERSION })
  })
  // NC8b: trang App công khai /a/*, thư viện /a-lib/*, xem nội bộ /app-preview/*.
  // NC19: biểu mẫu công khai /f/<mã> và link tiếp tục /w/resume/<token> của workflow. Không đăng nhập, không cookie; đặt trước appServeRoutes (không trùng đường nào: /a/, /a-lib/, /app-preview/).
  app.route('/', workflowPublicRoutes(deps))
  // NC23a: bản chụp chia sẻ hội thoại chỉ đọc. 60 lần/phút/IP (trong bộ nhớ).
  app.route('/', chatShareRoutes({ db: deps.systemDb, master: deps.env.masterKey, limiter: slidingWindow({ windowMs: 60_000, max: 60 }) }))
  app.route('/', appServeRoutes(deps))
  const rpc = new RPCHandler(router)
  app.use('/rpc/*', async (c, next) => {
    const { matched, response } = await rpc.handle(c.req.raw, { prefix: '/rpc', context: { deps, headers: c.req.raw.headers } })
    if (matched) return c.newResponse(response.body, response)
    await next()
  })
  return app
}
