import { createHash, randomBytes, randomBytes as rb } from 'node:crypto'
import { createORPCClient } from '@orpc/client'
import { RPCLink } from '@orpc/client/fetch'
import type { ContractRouterClient } from '@orpc/contract'
import type { Contract } from '@aris/contracts'
import type { OAuthConnectResultT, OAuthPageT, ZaloLoginT } from '@aris/contracts/channels'
import { eq } from 'drizzle-orm'
import { createDb, runMigrations, schema, seal } from '@aris/db'
import { createTestDatabase } from '@aris/testkit'
import { createApp, type AppDeps } from '../src/app.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { startRuntime, type Runtime, type RuntimeOptions } from '@aris/runtime'
import type { Server } from 'node:http'
import { attachHandProxy } from '../src/hand.ts'
import { httpRuntimeClient } from '../src/runtime-client.ts'
import { createAuth } from '../src/auth.ts'
import { createEventBus } from '../src/event-bus.ts'
import { createNoopRuntime } from '../src/runtime-client.ts'
import { loadEnv } from '../src/env.ts'
import { provisionNewUser } from '../src/provision.ts'
import { createMailer } from '@aris/mail'
import { ChannelsError, type ChannelsClient, type OAuthDone } from '../src/channels/client.ts'

export interface TestApi {
  request(path: string, init?: RequestInit): Promise<Response>
  signUp(email: string, name?: string): Promise<string>
  deps: AppDeps
  /** Chỉ khi runtime 'real': địa chỉ HTTP thật của API (có `/hand`) và runtime. */
  url?: string
  rt?: Runtime
  close(): Promise<void>
}

export async function startTestApi(opts: { runtime?: 'noop' | 'real'; env?: Record<string, string>; /** Chỉ runtime 'real': mạng giả của runtime (vd githubNet). */ runtimeTesting?: RuntimeOptions['testing'] } = {}): Promise<TestApi> {
  const t = await createTestDatabase()
  await runMigrations(t.ownerUrl)
  const env = loadEnv({
    DATABASE_URL: t.ownerUrl, APP_DATABASE_URL: t.appUrl,
    ARIS_MASTER_KEY: randomBytes(32).toString('base64'), BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    ARIS_BASE_URL: 'http://localhost:3100', ARIS_DEV_MODEL_ANY_PORT_HOSTS: '127.0.0.1,localhost',
    // Hai gói này mặc định tắt trên máy chủ thật; test bật để kiểm được cả luồng.
    ARIS_CHATGPT_SIGNIN: '1', ARIS_SUPERGROK_SIGNIN: '1',
    ...opts.env,
  })
  const sys = createDb(env.databaseUrl, 4)
  const app = createDb(env.appDatabaseUrl, 4)
  const mailer = createMailer({ from: env.mailFrom })
  const auth = createAuth({ systemDb: sys.db, env, mailer, onUserCreated: async (u, entry) => { await provisionNewUser(sys.db, env.masterKey, u, { defaultBudgetUsd: env.defaultOrgBudgetUsd, entry }) } })
  const events = await createEventBus(env.databaseUrl)
  const deps: AppDeps = { env, systemDb: sys.db, appDb: app.db, auth, runtime: createNoopRuntime(), events, mailer, channels: createNoopChannels() }
  const hono = createApp(deps)
  const cleanups: Array<() => Promise<void>> = []
  let url: string | undefined, rtRef: Runtime | undefined
  if (opts.runtime === 'real') {
    const server = serve({ fetch: hono.fetch, port: 0, hostname: '127.0.0.1' })
    await new Promise<void>((r) => server.once('listening', () => r()))
    const port = (server.address() as AddressInfo).port
    const rt = await startRuntime({
      db: sys.db, master: env.masterKey, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')),
      gatewayUrl: `http://127.0.0.1:${port}/llm/v1`, internalSecret: 'test-secret', sweepMs: 1_000,
      // Lượt rà memory (GĐ 5F) gọi model giả sau mỗi lượt xong: tắt mặc định để test không nhận lời gọi ngoài ý muốn; test cần rà truyền memoryReview: true.
      testing: { memoryReview: false, ...opts.runtimeTesting },
    })
    deps.runtime = httpRuntimeClient(rt.internalUrl, 'test-secret')
    const proxy = attachHandProxy(server as unknown as Server, deps.runtime)
    url = `http://127.0.0.1:${port}`; rtRef = rt
    cleanups.unshift(async () => proxy.close())
    cleanups.push(() => rt.close(), () => new Promise((r) => server.close(() => r())))
  }
  const request = async (path: string, init?: RequestInit) => hono.request(`http://localhost:3100${path}`, init)
  return {
    deps, request, url, rt: rtRef,
    async signUp(email, name = 'Minh Anh') {
      const res = await request('/api/auth/sign-up/email', {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({ email, password: 'mat-khau-dai-123', name }),
      })
      if (!res.ok) throw new Error(`sign-up ${res.status}: ${await res.text()}`)
      return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    },
    async close() { for (const c of cleanups) await c(); await events.close(); await sys.pool.end(); await app.pool.end(); await t.drop() },
  }
}

export function rpcClient(api: TestApi, cookie: string, extra: Record<string, string> = {}): ContractRouterClient<Contract> {
  return createORPCClient(new RPCLink({
    url: 'http://localhost:3100/rpc',
    headers: { cookie, ...extra },
    fetch: (req) => api.request(new URL(req.url).pathname, { method: req.method, headers: req.headers, body: req.body, duplex: 'half' } as RequestInit),
  }))
}

export async function seedRunner(api: TestApi, s: { orgId: string; spaceId: string }): Promise<string> {
  const token = rb(32).toString('base64url')
  await api.deps.systemDb.insert(schema.runner).values({
    scopeId: `space:${s.spaceId}`, orgId: s.orgId, spaceId: s.spaceId, state: 'running',
    tokenHash: createHash('sha256').update(token).digest('hex'),
  }).onConflictDoUpdate({ target: schema.runner.scopeId, set: { tokenHash: createHash('sha256').update(token).digest('hex') } })
  return token
}

/** Nhà cung cấp của công ty chỉ để bot có model dùng được; không gọi ra ngoài. Gọi lại với cùng id thì giữ dòng cũ. */
export async function seedCredential(api: TestApi, c: { id: string; orgId: string; ownerId: string; models: string[] }): Promise<void> {
  await api.deps.systemDb.insert(schema.modelCredential).values({
    id: c.id, orgId: c.orgId, ownerId: c.ownerId, label: c.id, baseUrl: 'http://model.test/v1', apiKey: seal(api.deps.env.masterKey, 'sk', `model_credential:${c.id}`), models: c.models,
  }).onConflictDoNothing()
}

/** Các lời gọi runtime mà noop runtime đã ghi lại (chỉ dùng khi startTestApi với runtime noop). */
export function runtimeCalls(api: TestApi): Array<[string, any]> {
  return (api.deps.runtime as unknown as { calls: Array<[string, any]> }).calls
}

type NoopNext = { emailFail?: () => Error; widgetFail?: () => Error; connect?: () => Promise<{ channelId: string }>; connectApp?: () => Promise<{ channelId: string }>; zaloStart?: () => Promise<{ loginId: string; login: ZaloLoginT }>; zaloStatus?: () => Promise<ZaloLoginT>
  oauthStart?: () => { url: string }; oauthCallback?: () => OAuthDone; oauthPages?: () => OAuthPageT[]; oauthConnect?: () => OAuthConnectResultT }
export function createNoopChannels(): ChannelsClient & { calls: Array<[string, unknown]>; next: NoopNext } {
  const calls: Array<[string, unknown]> = []
  const next: NoopNext = {}
  return {
    calls, next,
    async connectEmail(p) { calls.push(['connectEmail', p]); if (next.emailFail) throw next.emailFail(); return { channelId: 'e-new' } },
    async reconnectEmail(p) { calls.push(['reconnectEmail', p]); if (next.emailFail) throw next.emailFail() },
    async connectApp(p) { calls.push(['connectApp', p]); return next.connectApp ? next.connectApp() : { channelId: 'c-new' } },
    async connectTelegram(p) { calls.push(['connectTelegram', p]); if (next.connect) return next.connect(); throw new ChannelsError('UNAVAILABLE', 'Máy chủ kênh chưa chạy, thử lại sau') },
    async reconnect(p) { calls.push(['reconnect', p]) },
    async widgetConnect(p) { calls.push(['widgetConnect', p]); if (next.widgetFail) throw next.widgetFail(); return { channelId: 'w-new', publicKey: 'k'.repeat(32) } },
    async widgetUpdate(p) { calls.push(['widgetUpdate', p]); if (next.widgetFail) throw next.widgetFail() },
    async widgetRotate(p) { calls.push(['widgetRotate', p]); if (next.widgetFail) throw next.widgetFail(); return { publicKey: 'r'.repeat(32) } },
    async remove(p) { calls.push(['remove', p]) },
    async leave(p) { calls.push(['leave', p]) },
    async kick() { calls.push(['kick', null]) },
    async zaloStart(p) { calls.push(['zaloStart', p]); if (next.zaloStart) return next.zaloStart(); return { loginId: 'lg1', login: { state: 'qr' as const, image: 'data:image/png;base64,AAAA' } } },
    async zaloStatus(p) { calls.push(['zaloStatus', p]); return next.zaloStatus ? next.zaloStatus() : { state: 'scanned' as const, name: 'An Phát Shop' } },
    async zaloCancel(p) { calls.push(['zaloCancel', p]) },
    async oauthProviders() { calls.push(['oauthProviders', null]); return { meta: true, zalo: false } },
    async oauthStart(p) { calls.push(['oauthStart', p]); return next.oauthStart ? next.oauthStart() : { url: p.provider === 'zalo' ? 'https://oauth.zaloapp.com/v4/oa/permission' : 'https://www.facebook.com/v21.0/dialog/oauth' } },
    async oauthCallback(p) { calls.push(['oauthCallback', p]); return next.oauthCallback ? next.oauthCallback() : { status: 'cancelled' as const } },
    async oauthPages(p) { calls.push(['oauthPages', p]); return next.oauthPages ? next.oauthPages() : [] },
    async roomListenOn(p) { calls.push(['roomListenOn', p]) },
    async roomOwnerCleared(p) { calls.push(['roomOwnerCleared', p]) },
    async oauthConnect(p) { calls.push(['oauthConnect', p]); return next.oauthConnect ? next.oauthConnect() : { channelIds: ['c-new'], failed: [] } },
  }
}

/** NC11: tạo khoá API cho người của cookie (đặt reauthAt trước). */
export async function issueKey(api: TestApi, cookie: string, o: { spaceId: string; level: 'read' | 'run' | 'manage'; expiresInDays?: 30 | 90 | 365 | null }): Promise<string> {
  const c = rpcClient(api, cookie)
  const me = await c.me.get()
  await api.deps.systemDb.update(schema.session).set({ reauthAt: new Date() }).where(eq(schema.session.userId, me.user.id))
  return (await c.apiKeys.create({ name: `k-${Math.random().toString(36).slice(2, 8)}`, spaceId: o.spaceId, level: o.level, expiresInDays: o.expiresInDays ?? 90 })).key
}
