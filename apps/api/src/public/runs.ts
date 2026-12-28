// NC11: endpoint lượt chạy của /v1 (chạy, chờ, ngắt, SSE hội thoại). Mọi handler gọi needLevel và khoá tài nguyên vào space của khoá
// TRƯỚC khi đụng dữ liệu, vì `c.var.rpc` và các truy vấn ở đây chạy với quyền đầy đủ của chủ khoá.
import { randomUUID } from 'node:crypto'
import type { Hono } from 'hono'
import { ORPCError } from '@orpc/server'
import { and, eq, gte, sql } from 'drizzle-orm'
import { RunCreate, TERMINAL_STATUSES } from '@aris/contracts/public-api'
import { createApiThread, schema } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { newSession } from '../new-session.ts'
import { stopThread } from '../stop.ts'
import { ApiFail } from './errors.ts'
import { botInKeySpace, needLevel, parseBody, reader, type V1Ctx, type V1Env } from './guards.ts'
import { resolveKey } from './principal.ts'
import { slidingWindow } from './rate-limit.ts'
import { publicStatus, sseResponse, startRun, streamRun, type StreamDeps } from './run-stream.ts'

const userCtx = (c: V1Ctx, deps: AppDeps) => ({ deps, tenant: { userId: c.var.principal.userId, orgId: c.var.principal.orgId }, user: { id: c.var.principal.userId } })

/** Lượt của thread API do chính chủ khoá mở, trong space của khoá; mọi trường hợp khác (chat web, phòng, routine, người khác) đều 404. */
async function ownRun(c: V1Ctx, deps: AppDeps, runId: string) {
  const p = c.var.principal
  const [r] = await reader(c, deps)((tx) => tx.select({ id: schema.run.id, threadId: schema.run.threadId, botId: schema.run.botId, status: schema.run.status, kind: schema.thread.kind, userId: schema.thread.userId, spaceId: schema.thread.spaceId })
    .from(schema.run).innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).where(eq(schema.run.id, runId)))
  if (!r || r.kind !== 'api' || r.userId !== p.userId || r.spaceId !== p.spaceId) throw new ApiFail('not_found', 'Không tìm thấy lượt')
  return r
}

export function registerRuns(app: Hono<V1Env>, deps: AppDeps) {
  const sd: StreamDeps = { master: deps.env.masterKey, events: deps.events, baseUrl: deps.env.baseUrl, systemDb: deps.systemDb }
  const runsPerKey = slidingWindow({ windowMs: 60_000, max: 30 })
  const openStreams = new Map<string, number>()
  const openStream = (keyId: string) => {
    const n = openStreams.get(keyId) ?? 0
    if (n >= 20) throw new ApiFail('rate_limited', 'Khoá này đang mở quá 20 stream, đóng bớt rồi thử lại.')
    openStreams.set(keyId, n + 1)
    return () => { const m = (openStreams.get(keyId) ?? 1) - 1; if (m <= 0) openStreams.delete(keyId); else openStreams.set(keyId, m) }
  }
  const recheck = (c: V1Ctx) => async () => !!(await resolveKey(deps, c.req.header('authorization')?.slice(7).trim()))

  app.post('/bots/:id/runs', async (c) => {
    needLevel(c, 'run')
    const b = await botInKeySpace(c, deps, c.req.param('id'))
    if (b.engine === 'agent') throw new ApiFail('bot_unsupported', 'Bot chạy bằng CLI trên máy không chạy qua API.')
    const body = await parseBody(c, RunCreate)
    const p = c.var.principal
    const lim = runsPerKey(p.apiKeyId)
    if (!lim.ok) return c.json({ error: { code: 'rate_limited', message: 'Quá 30 lượt mỗi phút cho khoá này.' } }, 429, { 'retry-after': String(lim.retryAfterSec) })
    let threadId = body.conversationId
    let created = false
    // Gửi lại cùng clientNonce khi chưa có conversationId (lần đầu của hội thoại): tìm tin của chủ khoá với nonce đó trong 24 giờ để dùng lại thread,
    // sendMessage sẽ trả lượt cũ (duplicate). Không thấy thì mới tạo thread.
    if (!threadId && body.clientNonce) {
      const T = schema.thread, M = schema.message
      const [hit] = await deps.systemDb.select({ threadId: M.threadId }).from(M).innerJoin(T, eq(T.id, M.threadId))
        .where(and(eq(M.clientNonce, body.clientNonce), eq(M.role, 'user'), eq(T.kind, 'api'), eq(T.userId, p.userId), eq(T.spaceId, p.spaceId), eq(T.botId, b.id), gte(M.createdAt, new Date(Date.now() - 86_400_000))))
        .limit(1)
      threadId = hit?.threadId
    }
    if (!threadId) { threadId = (await createApiThread(deps.systemDb, { orgId: p.orgId, spaceId: p.spaceId, botId: b.id, userId: p.userId })).id; created = true }
    // Xin chỗ stream trước khi chạy: bị từ chối thì không để lại lượt đang chạy.
    const wantsStream = (c.req.header('accept') ?? '').includes('text/event-stream')
    const close = wantsStream ? openStream(p.apiKeyId) : null
    let r: Awaited<ReturnType<typeof startRun>>
    try { r = await startRun(userCtx(c, deps), { botId: b.id, threadId, input: body.input, clientNonce: body.clientNonce ?? randomUUID(), apiKeyId: p.apiKeyId }) } catch (e) {
      close?.()
      // Thread vừa tạo cho lần gọi này mà không chạy được: xoá nếu còn trống, để "Từ API" không có hội thoại rỗng.
      if (created) await deps.systemDb.delete(schema.thread).where(and(eq(schema.thread.id, threadId), sql`not exists (select 1 from ${schema.message} where ${schema.message.threadId} = ${schema.thread.id})`)).catch(() => {})
      throw e
    }
    if (close) {
      return sseResponse((signal) => streamRun(reader(c, deps), sd, { threadId: r.threadId, afterSeq: r.duplicate ? 0 : r.eventSeq, runId: r.runId, signal, alive: recheck(c) }), { recheck: recheck(c), onClose: close })
    }
    const s = await publicStatus(reader(c, deps), sd, r.runId)
    return c.json({ runId: r.runId, conversationId: r.threadId, status: s?.status ?? 'queued' }, 202)
  })

  app.get('/runs/:id', async (c) => {
    needLevel(c, 'read')
    const run = await ownRun(c, deps, c.req.param('id'))
    const team = c.req.query('waitFor') === 'team'
    const wait = Math.min(Math.max(Number(c.req.query('wait') ?? 0) || 0, 0), 60)
    const until = Date.now() + wait * 1000
    let s = await publicStatus(reader(c, deps), sd, run.id, { team })
    const gone = c.req.raw.signal
    while (s && !gone.aborted && !TERMINAL_STATUSES.includes(s.status) && s.status !== 'needs_input' && Date.now() < until) {
      await deps.events.waitFor(run.threadId, Math.min(5_000, until - Date.now()), gone)
      s = await publicStatus(reader(c, deps), sd, run.id, { team })
    }
    if (!s) throw new ApiFail('not_found', 'Không tìm thấy lượt')
    return c.json(s)
  })

  app.post('/runs/:id/stop', async (c) => {
    needLevel(c, 'run')
    const run = await ownRun(c, deps, c.req.param('id'))
    // Lượt cũ đã kết thúc thì không ngắt nhầm lượt mới hơn trong cùng hội thoại.
    if (TERMINAL_STATUSES.includes(run.status as never)) return c.json({ stopped: false })
    return c.json(await stopThread(userCtx(c, deps), run.botId, run.threadId))
  })

  // NC17: hội thoại bot (chat riêng) hoặc api của chính chủ khoá, trong space của khoá; còn lại 404.
  app.post('/conversations/:id/new-session', async (c) => {
    needLevel(c, 'run')
    const p = c.var.principal
    const [th] = await reader(c, deps)((tx) => tx.select({ id: schema.thread.id, kind: schema.thread.kind, userId: schema.thread.userId, spaceId: schema.thread.spaceId, botId: schema.thread.botId })
      .from(schema.thread).where(eq(schema.thread.id, c.req.param('id'))))
    if (!th || (th.kind !== 'api' && th.kind !== 'bot') || th.userId !== p.userId || th.spaceId !== p.spaceId || !th.botId) throw new ApiFail('not_found', 'Không tìm thấy hội thoại')
    try { return c.json(await newSession(userCtx(c, deps), th.botId, th.kind === 'api' ? th.id : null)) } catch (e) {
      if (e instanceof ORPCError && e.code === 'CONFLICT') throw new ApiFail('busy')
      throw e
    }
  })

  app.get('/conversations/:id/events', async (c) => {
    needLevel(c, 'run')
    const id = c.req.param('id')
    const [th] = await reader(c, deps)((tx) => tx.select({ id: schema.thread.id, kind: schema.thread.kind, userId: schema.thread.userId, spaceId: schema.thread.spaceId }).from(schema.thread).where(eq(schema.thread.id, id)))
    if (th?.kind !== 'api' || th.userId !== c.var.principal.userId || th.spaceId !== c.var.principal.spaceId) throw new ApiFail('not_found', 'Không tìm thấy hội thoại')
    const after = Number(c.req.header('last-event-id') ?? c.req.query('after') ?? 0) || 0
    const close = openStream(c.var.principal.apiKeyId)
    return sseResponse((signal) => streamRun(reader(c, deps), sd, { threadId: id, afterSeq: after, signal, alive: recheck(c) }), { recheck: recheck(c), onClose: close })
  })
}
