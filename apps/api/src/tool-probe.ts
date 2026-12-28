import { randomInt } from 'node:crypto'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { modelFetch, readJsonLimited } from '@aris/contracts/model-egress'
import { chainOf, freshTools, open, schema, sweepRests, TOOLS_TTL_MS, usableBySpace, type ToolsResult } from '@aris/db'
import type { AppDeps } from './app.ts'
import { chatgptRequest } from './chatgpt.ts'
import { planAccess, planOf } from './plans/index.ts'

/**
 * Bài thử công cụ (NC1): model chỉ được tính "dùng được công cụ" khi tự gọi đúng tool kèm mã ngẫu nhiên.
 * Token gói chỉ nằm trong header; câu lỗi của hãng không đi vào kết quả (chỉ ok / chat / error).
 */
export const PROBE_TOOL = 'aris_probe'
/** ok: gọi đúng tool đúng mã. chat: trượt (sai mã, tool khác, chữ, hết giờ, 400 nói không hỗ trợ tool). error: lỗi kết nối, không kết luận. */
export type Verdict = 'ok' | 'chat' | 'error'
type Res = Awaited<ReturnType<typeof modelFetch>>
type Cred = typeof schema.modelCredential.$inferSelect

/** Hạn của một lần thử; đổi được để test không phải chờ 30 giây. */
export const probeConfig = { timeoutMs: 30_000 }
/** Đủ chỗ cho phần suy luận của model nghĩ trước và JSON lời gọi tool. */
const PROBE_MAX_TOKENS = 512
const PARALLEL = 4
/**
 * 400 nói rõ là không hỗ trợ công cụ: chữ "tool" lẫn trong lỗi schema hay lỗi khác thì không tính.
 * Không có hai `\s*` kề nhau (quay lui bậc hai); thân đọc tối đa 16 KB nên mọi nhánh đều bị chặn.
 */
const TOOLS_UNSUPPORTED = /tool_choice|\btools?\b[^.\n]{0,40}\b(?:not|un)[\s-]{0,3}support|does not support (?:tools?|function)|function call(?:ing)? (?:is )?not (?:supported|available)/i
const ERROR_BODY_MAX = 16 * 1024
const SSE_MAX = 256 * 1024

const ask = (code: string) => `Gọi công cụ ${PROBE_TOOL} với code = ${code}, không trả lời bằng chữ.`
// Không có additionalProperties: API kiểu Gemini từ chối trường này trong schema công cụ.
const params = { type: 'object', properties: { code: { type: 'string', description: 'Mã 6 số' } }, required: ['code'] }
/** `arguments` là chuỗi JSON (chuẩn) hoặc object (một số nhà cung cấp). */
const matches = (name: unknown, args: unknown, code: string) => {
  if (name !== PROBE_TOOL) return false
  try {
    const o = typeof args === 'string' ? JSON.parse(args || '{}') : args
    return String((o as { code?: unknown } | null)?.code ?? '').replace(/\s/g, '') === code
  } catch { return false }
}

/** Không lấy được token gói (mạng, hết giờ lúc đổi token, phải đăng nhập lại) hay gói tắt: lỗi kết nối, không phải trượt. */
class TokenFailure extends Error {}

interface Target { responses: boolean; send(body: unknown): Promise<Res> }

async function targetOf(deps: AppDeps, cred: Cred): Promise<Target> {
  const base = cred.baseUrl.replace(/\/$/, '')
  const plan = planOf(cred.authKind)
  const post = (url: string, headers: Record<string, string>, body: unknown) =>
    modelFetch(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(probeConfig.timeoutMs) }, deps.env.modelEgress)
  if (!plan) {
    const key = open(deps.env.masterKey, cred.apiKey, `model_credential:${cred.id}`)
    return { responses: false, send: (body) => post(`${base}/chat/completions`, { authorization: `Bearer ${key}` }, body) }
  }
  // Gói đang tắt trên máy chủ này: không gửi gì lên hãng.
  if (!plan.enabled(deps.env)) throw new TokenFailure('gói tắt')
  const access = async (o?: { rejected: string }) => { try { return await planAccess(deps, plan, cred, o) } catch { throw new TokenFailure('token') } }
  const chatgpt = plan.id === 'chatgpt'
  const url = `${base}/${chatgpt ? 'responses' : 'chat/completions'}`
  return {
    responses: chatgpt,
    // 401 thì làm mới token một lần; vẫn 401 là lỗi kết nối (gói cần đăng nhập lại), không gắn nhãn.
    send: async (body) => {
      let token = await access()
      let res = await post(url, plan.headers(token), body)
      if (res.status === 401) {
        await res.body?.cancel()
        token = await access({ rejected: token.access })
        res = await post(url, plan.headers(token), body)
      }
      return res
    },
  }
}

/** Đọc tối đa `max` ký tự của thân thành chữ; dừng đọc khi đủ. */
async function readText(res: Res, max: number): Promise<string> {
  const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader()
  if (!reader) return ''
  const dec = new TextDecoder()
  let out = '', total = 0
  try {
    while (total < max) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      out += dec.decode(value, { stream: true })
    }
  } finally { void reader.cancel().catch(() => {}) }
  return out.slice(0, max)
}

interface SseResult { calls: Array<{ name?: unknown; args?: unknown }>; completed: boolean; failed: boolean }

/** Đọc luồng SSE của Responses tới khi hết luồng hoặc đủ 256 KB; gom lời gọi hàm và trạng thái kết thúc. */
async function responsesResult(res: Res): Promise<SseResult> {
  const out: SseResult = { calls: [], completed: false, failed: false }
  const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader()
  if (!reader) return out
  const dec = new TextDecoder()
  const take = (line: string) => {
    if (!line.startsWith('data:')) return
    try {
      const ev = JSON.parse(line.slice(5).trim())
      if (ev.type === 'response.output_item.done' && ev.item?.type === 'function_call') out.calls.push({ name: ev.item.name, args: ev.item.arguments })
      else if (ev.type === 'response.completed') out.completed = true
      else if (ev.type === 'response.failed' || ev.type === 'response.incomplete' || ev.type === 'error') out.failed = true
    } catch { /* dòng không phải JSON */ }
  }
  let buf = '', total = 0
  try {
    while (total < SSE_MAX) {
      const { done, value } = await reader.read()
      if (done) { take(buf); break }
      total += value.byteLength
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      lines.forEach(take)
    }
  } finally { void reader.cancel().catch(() => {}) }
  return out
}

const isTimeout = (e: unknown) => (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError'

type ChatBody = { error?: unknown; choices?: Array<{ finish_reason?: string | null; message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } }> }

/** Một lần thử với mã mới. */
async function probeOnce(t: Target, model: string): Promise<Verdict> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const text = ask(code)
  const body = t.responses
    ? chatgptRequest({ input: [{ role: 'user', content: [{ type: 'input_text', text }] }], tools: [{ type: 'function', name: PROBE_TOOL, description: 'Xác nhận bằng mã', parameters: params }] }, model)
    : { model, max_tokens: PROBE_MAX_TOKENS, stream: false, tools: [{ type: 'function', function: { name: PROBE_TOOL, description: 'Xác nhận bằng mã', parameters: params } }], messages: [{ role: 'user', content: text }] }
  let res: Res
  try {
    res = await t.send(body)
  } catch (e) {
    // Chỉ hết giờ của chính lời gọi bài thử là trượt; lấy token lỗi hay hết giờ là lỗi kết nối.
    return !(e instanceof TokenFailure) && isTimeout(e) ? 'chat' : 'error'
  }
  try {
    if (res.status === 400) return TOOLS_UNSUPPORTED.test(await readText(res, ERROR_BODY_MAX)) ? 'chat' : 'error'
    if (!res.ok) { await res.body?.cancel(); return 'error' }
    if (t.responses) {
      const r = await responsesResult(res)
      if (r.calls.some((c) => matches(c.name, c.args, code))) return 'ok'
      // Trượt chỉ khi luồng kết thúc đàng hoàng mà không có lời gọi đúng.
      return r.completed && !r.failed ? 'chat' : 'error'
    }
    const j = await readJsonLimited<ChatBody>(res).catch((e) => { if (isTimeout(e)) throw e; return undefined })
    if (!j || j.error) return 'error'
    const choice = j.choices?.[0]
    if (!choice?.message) return 'error'
    if ((choice.message.tool_calls ?? []).some((c) => matches(c.function?.name, c.function?.arguments, code))) return 'ok'
    // Bị cắt giữa chừng (hết token) thì chưa biết model có gọi tool hay không.
    return choice.finish_reason === 'length' ? 'error' : 'chat'
  } catch (e) {
    return isTimeout(e) ? 'chat' : 'error'
  }
}

/** Trượt thì thử lại một lần với mã mới; lỗi kết nối thì thôi. */
async function probeModel(t: Target, model: string): Promise<Verdict> {
  const first = await probeOnce(t, model)
  return first === 'chat' ? probeOnce(t, model) : first
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]) }
  }))
  return out
}

/** Thử các model của credential (mặc định tất cả), tối đa 4 bài song song. Gói tắt hay không lấy được token thì mọi model là 'error'. */
export async function probeCredential(deps: AppDeps, cred: Cred, models: string[] = cred.models): Promise<Record<string, Verdict>> {
  let t: Target
  try { t = await targetOf(deps, cred) } catch { return Object.fromEntries(models.map((m) => [m, 'error' as const])) }
  const rs = await pool(models, PARALLEL, (m) => probeModel(t, m))
  return Object.fromEntries(models.map((m, i) => [m, rs[i]]))
}

/**
 * Ghi kết quả theo thời điểm bắt đầu thử (bỏ 'error'). Khoá dòng; chỉ đè khi lần thử này bắt đầu muộn hơn kết quả đang lưu,
 * nên bài thử chậm của khoá cũ không đè được kết quả mới. Bỏ model không còn trong credential. Trả kết quả còn hạn sau khi ghi.
 */
export async function saveProbe(db: AppDeps['systemDb'], credentialId: string, results: Record<string, Verdict>, startedAt: number): Promise<Record<string, boolean>> {
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, credentialId)).for('update')
    if (!c) return {}
    const next: Record<string, ToolsResult> = Object.fromEntries(Object.entries(c.toolsOk).filter(([m]) => c.models.includes(m)))
    for (const [m, v] of Object.entries(results)) {
      if (v === 'error' || !c.models.includes(m)) continue
      if ((next[m]?.at ?? 0) > startedAt) continue
      next[m] = { ok: v === 'ok', at: startedAt }
    }
    await tx.update(schema.modelCredential).set({ toolsOk: next }).where(eq(schema.modelCredential.id, credentialId))
    return freshTools(next)
  })
}

/** Việc nền: thử lại cặp credential/model trong chuỗi của bot chưa lưu trữ mà kết quả đã hết hạn hoặc chưa có. Trả số cặp đã thử. */
/**
 * Thử rồi lưu; kết quả còn hạn đổi thì báo runtime cập nhật chuỗi của các bot dùng credential này
 * (cờ chỉ trò chuyện trong runner chỉ tính lại khi bot được cập nhật). Trả kết quả còn hạn sau khi lưu.
 */
export async function probeAndSave(deps: AppDeps, cred: Cred, models: string[] = cred.models): Promise<Record<string, boolean>> {
  const before = freshTools(cred.toolsOk)
  const startedAt = Date.now()
  const after = await saveProbe(deps.systemDb, cred.id, await probeCredential(deps, cred, models), startedAt)
  if (models.some((m) => before[m] !== after[m])) {
    const sys = deps.systemDb
    const heads = await sys.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.modelProvider, cred.id))
    const spares = await sys.select({ id: schema.botModel.botId }).from(schema.botModel).where(eq(schema.botModel.credentialId, cred.id))
    for (const id of new Set([...heads, ...spares].map((r) => r.id))) {
      try { await deps.runtime.botUpdated(id) } catch (e) { console.error(`botUpdated ${id}:`, (e as Error).message) }
    }
  }
  return after
}

export async function refreshStaleProbes(deps: AppDeps, now = Date.now()): Promise<number> {
  const sys = deps.systemDb
  const bots = await sys.select({ id: schema.bot.id, modelProvider: schema.bot.modelProvider, modelId: schema.bot.modelId }).from(schema.bot).where(and(isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt)))
  const spareRows = await sys.select({ botId: schema.botModel.botId, position: schema.botModel.position, credentialId: schema.botModel.credentialId, modelId: schema.botModel.modelId }).from(schema.botModel)
  const spare = new Map<string, typeof spareRows>()
  for (const r of spareRows) spare.set(r.botId, [...(spare.get(r.botId) ?? []), r])
  const want = new Map<string, Set<string>>()
  for (const b of bots) {
    for (const e of chainOf(b, spare.get(b.id) ?? [])) {
      if (e.credentialId) want.set(e.credentialId, (want.get(e.credentialId) ?? new Set()).add(e.modelId))
    }
  }
  const allow = new Map((await sys.select({ id: schema.organization.id, allow: schema.organization.allowPersonalProviders }).from(schema.organization)).map((o) => [o.id, o.allow]))
  let n = 0
  for (const [credId, models] of want) {
    const [c] = await sys.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, credId))
    if (!c) continue
    // Không thử: lần kiểm gần nhất báo hỏng, gói đang tắt, nhà cung cấp riêng bị công ty tắt.
    if (c.lastCheckOk === false) continue
    const plan = planOf(c.authKind)
    if (plan && !plan.enabled(deps.env)) continue
    if (!usableBySpace(c, c.spaceId ?? '', allow.get(c.orgId) ?? false)) continue
    const stale = [...models].filter((m) => c.models.includes(m) && !(now - (c.toolsOk[m]?.at ?? 0) < TOOLS_TTL_MS))
    if (!stale.length) continue
    await probeAndSave(deps, c, stale)
    n += stale.length
  }
  return n
}

export const PROBE_LOCK = 'nc1:tool-probe'
let running = false

/**
 * Một nhịp việc nền: bỏ qua nếu nhịp trước còn chạy trong tiến trình này, hoặc instance khác đang giữ khoá advisory
 * (khoá theo transaction nên tự nhả khi xong hay khi kết nối đứt). Trả true nếu đã chạy.
 */
export async function runProbeRound(deps: AppDeps): Promise<boolean> {
  if (running) return false
  running = true
  try {
    return await deps.systemDb.transaction(async (tx) => {
      const r = await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${PROBE_LOCK})) as ok`)
      if (!(r.rows[0] as { ok?: boolean } | undefined)?.ok) return false
      try { await refreshStaleProbes(deps) } catch (e) { console.error('refreshStaleProbes:', (e as Error).message) }
      try { await sweepRests(deps.systemDb) } catch (e) { console.error('sweepRests:', (e as Error).message) }
      return true
    })
  } finally { running = false }
}
