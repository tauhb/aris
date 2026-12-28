import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { isDeepseekBaseUrl } from '@aris/contracts'
import { MODEL_EGRESS_DENIED, ModelEgressDenied, modelFetch } from '@aris/contracts/model-egress'
import { BUDGET_MARK, TURN_LIMIT_MARK, releaseHold, reserveBudget, open, schema, usableBySpace, usagePerson } from '@aris/db'
import { estimateRequest } from './budget/estimate.ts'
import type { AppDeps } from './app.ts'
import { chatgpt, chatgptRequest, planUsageOf } from './chatgpt.ts'
import { markPlanExpired, planAccess, planOf, PlanReloginNeeded, planRelogin } from './plans/index.ts'

export const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')

/** Gateway OpenAI-compatible cho runner: token runner → tổ chức → khoá thật của credential. */
export function llmGateway(deps: AppDeps): Hono {
  const app = new Hono()

  async function runnerOf(auth: string | undefined) {
    const token = auth?.startsWith('Bearer ') ? auth.slice(7) : ''
    if (!token) return undefined
    const [r] = await deps.systemDb.select().from(schema.runner).where(eq(schema.runner.tokenHash, sha256Hex(token)))
    return r
  }

  /** NC21b: lượt có trần lượt model (Theo dõi): tăng nguyên tử, hết thì chặn trước khi gọi nhà cung cấp. Lỗi DB thì chặn như budgetGate. Phản hồi trả về luôn do gateway tạo. */
  const turnGate = async (r: { orgId: string; spaceId: string }, runHeader: string | undefined): Promise<Response | null> => {
    if (!runHeader) return null
    try {
      const R = schema.run
      const [cap] = await deps.systemDb.select({ max: R.maxModelCalls, orgId: R.orgId, spaceId: R.spaceId }).from(R).where(eq(R.id, runHeader))
      // Lượt không thuộc công ty hoặc space của runner thì bỏ qua (như whoOf); không có trần thì không đếm.
      if (!cap || cap.max === null || cap.orgId !== r.orgId || cap.spaceId !== r.spaceId) return null
      const bumped = await deps.systemDb.update(R).set({ modelCalls: sql`${R.modelCalls} + 1` })
        .where(and(eq(R.id, runHeader), sql`${R.modelCalls} < ${R.maxModelCalls}`)).returning({ n: R.modelCalls })
      if (bumped.length) return null
      return Response.json({ error: { code: 'TURN_LIMIT', message: `${TURN_LIMIT_MARK} lượt này đã dùng hết ${cap.max} lượt model` } }, { status: 400 })
    } catch (e) {
      console.error('[turn-limit] kiểm lỗi:', (e as Error).message)
      return Response.json({ error: { code: 'TURN_LIMIT_CHECK_FAILED', message: 'Không kiểm được giới hạn lượt, thử lại sau.' } }, { status: 503 })
    }
  }

  app.get('/v1/models', async (c) => {
    const r = await runnerOf(c.req.header('authorization'))
    if (!r) return c.json({ error: 'unauthorized' }, 401)
    const [org] = await deps.systemDb.select({ allow: schema.organization.allowPersonalProviders }).from(schema.organization).where(eq(schema.organization.id, r.orgId))
    const creds = (await deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.orgId, r.orgId))).filter((cr) => usableBySpace(cr, r.spaceId, !!org?.allow))
    return c.json({ object: 'list', data: creds.flatMap((cr) => cr.models.map((m) => ({ id: `${cr.id}/${m}`, object: 'model' }))) })
  })

  app.post('/v1/chat/completions', async (c) => {
    const r = await runnerOf(c.req.header('authorization'))
    if (!r) return c.json({ error: { message: 'runner token không hợp lệ' } }, 401)
    const body = await c.req.json<{ model?: string; thinking?: unknown; reasoning_effort?: unknown }>()
    // Tham số suy luận là của DeepSeek: nhà cung cấp khác có thể trả 400 vì chúng.
    const { thinking: _thinking, reasoning_effort: _effort, ...plain } = body
    const personalAllowed = async () => (await deps.systemDb.select({ allow: schema.organization.allowPersonalProviders }).from(schema.organization).where(eq(schema.organization.id, r.orgId)))[0]?.allow ?? false
    // Phản hồi do chính gateway tạo (khác với phản hồi của nhà cung cấp, vốn có thể chứa ký tự khoá).
    const own = new WeakSet<Response>()
    const failure = (status: number, message: string) => { const x = new Response(JSON.stringify({ error: { message } }), { status, headers: { 'content-type': 'application/json' } }); own.add(x); return x }
    /** NC15b: bot và người của lời gọi theo header x-aris-run-id; lượt phải thuộc đúng công ty và space của runner. */
    const runHeader = c.req.header('x-aris-run-id')
    const whoOf = async () => {
      if (!runHeader) return { botId: null, userId: null, runId: null }
      const [run] = await deps.systemDb.select({ botId: schema.run.botId, orgId: schema.run.orgId, spaceId: schema.run.spaceId }).from(schema.run).where(eq(schema.run.id, runHeader))
      if (!run || run.orgId !== r.orgId || run.spaceId !== r.spaceId) return { botId: null, userId: null, runId: null }
      return { botId: run.botId, userId: await usagePerson(deps.systemDb, { botId: run.botId, runId: runHeader }), runId: runHeader }
    }
    // Mã lời gọi của bridge; thiếu hay sai dạng thì tự sinh, chỗ đó chỉ dọn bằng hạn.
    const given = c.req.header('x-aris-call-id')
    const callId = given && /^[0-9a-f-]{36}$/i.test(given) ? given : randomUUID()
    /** Giữ chỗ ngân sách ngay trước khi gọi hãng. */
    const budgetGate = async (model: string): Promise<Response | null> => {
      try {
        const who = await whoOf()
        const v = await reserveBudget(deps.systemDb, { callId, orgId: r.orgId, botId: who.botId, userId: who.userId, runId: who.runId, model, estimate: estimateRequest(body, c.req.header('x-aris-max-output')) })
        if (v.ok) return null
        // Chỉ chặn khi không còn chỗ; model chưa có giá luôn đi (đổi theo anh 25/11/2026).
        if (who.runId) await deps.systemDb.update(schema.run).set({ budgetNeedUsd: v.needUsd.toFixed(6) }).where(eq(schema.run.id, who.runId))
        const res = Response.json({ error: { code: 'BUDGET_EXCEEDED', message: `${BUDGET_MARK.exceeded} ${v.name}: đã dùng ${v.spentUsd} trên trần ${v.limitUsd} USD`, scope: v.scope, scopeId: v.scopeId, name: v.name, spentUsd: v.spentUsd, heldUsd: v.heldUsd, needUsd: v.needUsd, limitUsd: v.limitUsd, resetsAt: v.resetsAt } }, { status: 402 })
        own.add(res)
        return res
      } catch (e) {
        // Không kiểm được thì không cho đi: công ty có trần mà lỗi DB lại thả qua là hở.
        console.error('[budget] kiểm trần lỗi:', (e as Error).message)
        const res = Response.json({ error: { code: 'BUDGET_CHECK_FAILED', message: 'Không kiểm được trần chi tiêu, thử lại sau.' } }, { status: 503 })
        own.add(res)
        return res
      }
    }
    const forward = async (full: string): Promise<Response | 'unknown'> => {
      const capped = await turnGate(r, runHeader)
      if (capped) { own.add(capped); return capped }
      const slash = full.indexOf('/')
      const credId = slash > 0 ? full.slice(0, slash) : '', model = slash > 0 ? full.slice(slash + 1) : ''
      const [cred] = await deps.systemDb.select().from(schema.modelCredential)
        .where(and(eq(schema.modelCredential.id, credId), eq(schema.modelCredential.orgId, r.orgId)))
      // Gói ChatGPT đi route /responses. Gói khác nói giao thức chat nhưng cột apiKey chứa token nên không bao giờ gửi nguyên cột đi.
      if (!cred?.models.includes(model) || cred.authKind === 'chatgpt') return 'unknown'
      // Gateway không tin cấu hình runner: nhà cung cấp riêng chỉ cho đúng space cá nhân của chủ.
      if (cred.spaceId !== null && cred.spaceId !== r.spaceId) return 'unknown'
      if (!usableBySpace(cred, r.spaceId, await personalAllowed())) return failure(403, 'Công ty đã tắt nhà cung cấp riêng. Hãy đổi sang model của công ty.')
      const url = `${cred.baseUrl.replace(/\/$/, '')}/chat/completions`
      const payload = JSON.stringify({ ...(isDeepseekBaseUrl(cred.baseUrl) ? body : plain), model })
      const post = (headers: Record<string, string>) => modelFetch(url, { method: 'POST', headers, body: payload, signal: c.req.raw.signal }, deps.env.modelEgress)
        .then((x) => x as unknown as Response, (e) => (e instanceof ModelEgressDenied ? failure(403, MODEL_EGRESS_DENIED) : failure(502, 'không kết nối được model')))
      const plan = planOf(cred.authKind)
      // Gói (plan) không tính tiền và không bị chặn trần.
      if (!plan) {
        const blocked = await budgetGate(full)
        if (blocked) return blocked
      }
      if (plan) {
        if (!plan.enabled(deps.env)) return failure(409, `Gói ${plan.name} đang tạm tắt trên máy chủ này.`)
        try {
          let token = await planAccess(deps, plan, cred)
          let res = await post(plan.headers(token))
          if (res.status === 401 && !own.has(res)) {
            await res.body?.cancel()
            token = await planAccess(deps, plan, cred, { rejected: token.access })
            res = await post(plan.headers(token))
          }
          // 401, 403 của hãng có thể nhắc lại token và thân lỗi đi thẳng vào chat: thay bằng câu chung.
          if (!own.has(res) && (res.status === 401 || res.status === 403)) {
            await res.body?.cancel()
            await markPlanExpired(deps, cred.id)
            return failure(res.status, planRelogin(plan))
          }
          if (res.ok) await deps.systemDb.update(schema.modelCredential).set({ lastCheckAt: new Date(), lastCheckOk: true }).where(eq(schema.modelCredential.id, cred.id))
          return res
        } catch (e) {
          if (e instanceof PlanReloginNeeded) return failure(401, planRelogin(plan))
          return failure(502, 'không kết nối được model')
        }
      }
      const key = open(deps.env.masterKey, cred.apiKey, `model_credential:${cred.id}`)
      const res = await post({ authorization: `Bearer ${key}`, 'content-type': 'application/json' })
      // Hãng từ chối hay không tới được: trả chỗ ngay. Luồng 200 đợi usage của bridge (hoặc budget.release).
      if (!res.ok) await releaseHold(deps.systemDb, { callId, orgId: r.orgId }).catch((e) => console.error('[budget] không trả được chỗ:', (e as Error).message))
      // Trạng thái hiện ở màn Models: lỗi phía nhà cung cấp (mạng, 5xx, khoá bị từ chối) là "không phản hồi".
      const ok = !(res.status >= 500 || res.status === 401 || res.status === 403)
      await deps.systemDb.update(schema.modelCredential).set({ lastCheckAt: new Date(), lastCheckOk: ok }).where(eq(schema.modelCredential.id, cred.id))
      return res
    }
    const upstream = await forward(body.model ?? '')
    if (upstream === 'unknown') return c.json({ error: { message: 'không tìm thấy model' } }, 404)
    // 401, 403 từ nhà cung cấp thường nhắc lại khoá đã gửi (có nơi in vài ký tự đầu và cuối) và body này đi thẳng vào chat: thay bằng câu chung.
    if (!own.has(upstream) && (upstream.status === 401 || upstream.status === 403)) {
      await upstream.body?.cancel()
      return c.json({ error: { message: 'Nhà cung cấp từ chối khoá API. Chủ nhà cung cấp cần kiểm tra lại khoá ở màn Models.' } }, upstream.status)
    }
    return new Response(upstream.body, { status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' } })
  })

  // Gói ChatGPT: runner nói giao thức Responses, gateway thay token và địa chỉ rồi chuyển nguyên luồng về.
  app.post('/v1/responses', async (c) => {
    const r = await runnerOf(c.req.header('authorization'))
    if (!r) return c.json({ error: { message: 'runner token không hợp lệ' } }, 401)
    const body = await c.req.json<Record<string, unknown>>()
    const full = String(body.model ?? '')
    const slash = full.indexOf('/')
    const credId = slash > 0 ? full.slice(0, slash) : '', model = slash > 0 ? full.slice(slash + 1) : ''
    const [cred] = await deps.systemDb.select().from(schema.modelCredential)
      .where(and(eq(schema.modelCredential.id, credId), eq(schema.modelCredential.orgId, r.orgId)))
    if (cred?.authKind !== 'chatgpt' || !cred.models.includes(model)) return c.json({ error: { message: 'không tìm thấy model' } }, 404)
    if (cred.spaceId !== null && cred.spaceId !== r.spaceId) return c.json({ error: { message: 'không tìm thấy model' } }, 404)
    const [org] = await deps.systemDb.select({ allow: schema.organization.allowPersonalProviders }).from(schema.organization).where(eq(schema.organization.id, r.orgId))
    if (!usableBySpace(cred, r.spaceId, org?.allow ?? false)) return c.json({ error: { message: 'Công ty đã tắt nhà cung cấp riêng. Hãy đổi sang model của công ty.' } }, 403)
    if (!deps.env.chatgptSignin) return c.json({ error: { message: 'Gói ChatGPT đang tạm tắt trên máy chủ này.' } }, 409)
    const capped = await turnGate(r, c.req.header('x-aris-run-id'))
    if (capped) return capped
    const payload = JSON.stringify(chatgptRequest(body, model))
    const send = (token: Parameters<typeof chatgpt.headers>[0]) => modelFetch(`${cred.baseUrl.replace(/\/$/, '')}/responses`, {
      method: 'POST', headers: chatgpt.headers(token), body: payload, signal: c.req.raw.signal,
    }, deps.env.modelEgress) as unknown as Promise<Response>
    let res: Response
    try {
      let token = await planAccess(deps, chatgpt, cred)
      res = await send(token)
      if (res.status === 401) {
        await res.body?.cancel()
        token = await planAccess(deps, chatgpt, cred, { rejected: token.access })
        res = await send(token)
      }
    } catch (e) {
      if (e instanceof PlanReloginNeeded) return c.json({ error: { message: planRelogin(chatgpt) } }, 401)
      if (e instanceof ModelEgressDenied) return c.json({ error: { message: MODEL_EGRESS_DENIED } }, 403)
      return c.json({ error: { message: 'không kết nối được model' } }, 502)
    }
    // 401, 403 của hãng có thể nhắc lại token và thân lỗi đi thẳng vào chat: thay bằng câu chung.
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel()
      await markPlanExpired(deps, cred.id)
      return c.json({ error: { message: planRelogin(chatgpt) } }, res.status)
    }
    const usage = planUsageOf(res.headers)
    if (res.ok || usage) await deps.systemDb.update(schema.modelCredential).set({ lastCheckAt: new Date(), lastCheckOk: true, ...(usage ? { planUsage: usage } : {}) }).where(eq(schema.modelCredential.id, cred.id))
    // Chỉ nghỉ khi đã hết thật (≥100%): cả tổ chức nghỉ tới giờ reset muộn nhất trong các cửa sổ đã chạm 100%. Giờ ngoài 30 giây – 7 ngày thì bỏ.
    if (usage) {
      const at = Math.max(usage.shortPercent >= 100 ? usage.shortResetAt * 1000 : 0, usage.weekPercent >= 100 ? usage.weekResetAt * 1000 : 0)
      const left = at - Date.now()
      if (left >= 30_000 && left <= 7 * 24 * 3600_000) void deps.runtime.modelRest(r.orgId, cred.id, at).catch((e) => console.error('[gateway] modelRest:', (e as Error).message))
    }
    return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } })
  })

  return app
}
