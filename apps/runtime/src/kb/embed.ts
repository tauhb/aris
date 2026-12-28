// NC6: gọi /embeddings kiểu OpenAI bằng khoá công ty đã chọn cho Kho (org_policy.kb_embedding = '<credentialId>/<model>').
import { KB_DIM } from '@aris/contracts'
import { open, schema, type Db } from '@aris/db'
import { and, eq, isNull } from 'drizzle-orm'
import { callModel } from '../model-call.ts'
import { charsOf, holdBudget, recordUsage } from '../usage.ts'

export class EmbedError extends Error { constructor(message: string, public status: number | null, public retryable: boolean | undefined = undefined) { super(message); this.name = 'EmbedError' } }
export type Embedder = { ref: string; model: string; embed(texts: string[], signal?: AbortSignal): Promise<{ vectors: number[][]; tokens: number }> }
const BATCH = 64

const abortedErr = () => new EmbedError('đã huỷ', null, false)

async function call(doFetch: typeof fetch, baseUrl: string, key: string, model: string, input: string[], timeoutMs: number, signal?: AbortSignal) {
  if (signal?.aborted) throw abortedErr()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const onAbort = () => ac.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    let r: Response
    try {
      r = await doFetch(`${baseUrl.replace(/\/$/, '')}/embeddings`, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ model, input, dimensions: KB_DIM }) })
    } catch (e) { throw signal?.aborted ? abortedErr() : new EmbedError(`mạng: ${(e as Error).message}`, null) }
    if (!r.ok) throw new EmbedError(`embedding trả ${r.status}`, r.status)
    let j: { data?: unknown; usage?: { prompt_tokens?: number } }
    try { j = await r.json() as typeof j } catch (e) {
      if (signal?.aborted) throw abortedErr()
      if (ac.signal.aborted || (e as Error).name === 'AbortError' || (e as Error).name === 'TimeoutError') throw new EmbedError('mạng: quá giờ khi đọc phản hồi', null)
      throw new EmbedError('embedding trả JSON không hợp lệ', r.status, false)
    }
    const data = Array.isArray(j.data) ? j.data as Array<{ index?: unknown; embedding?: unknown }> : []
    const ok = data.every((d) => typeof d?.index === 'number' && Array.isArray(d.embedding) && (d.embedding as unknown[]).every((x) => typeof x === 'number' && Number.isFinite(x)))
    if (!ok) throw new EmbedError('embedding trả dữ liệu sai dạng', r.status, false)
    const vectors = [...(data as Array<{ index: number; embedding: number[] }>)].sort((x, y) => x.index - y.index).map((d) => d.embedding)
    if (vectors.length !== input.length) throw new EmbedError('embedding trả thiếu vector', r.status, false)
    return { vectors, tokens: j.usage?.prompt_tokens ?? 0 }
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort) }
}

export async function kbEmbedder(db: Db, master: Buffer, orgId: string, o: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<Embedder | null> {
  const [p] = await db.select({ ref: schema.orgPolicy.kbEmbedding }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, orgId))
  const ref = p?.ref
  if (!ref) return null
  const at = ref ? ref.indexOf('/') : -1
  if (!ref || at <= 0 || at === ref.length - 1) return null
  const model = ref.slice(at + 1)
  const [cred] = await db.select().from(schema.modelCredential).where(and(eq(schema.modelCredential.id, ref.slice(0, at)), eq(schema.modelCredential.orgId, orgId), isNull(schema.modelCredential.spaceId)))
  // Chỉ khoá API thường: khoá gói (ChatGPT...) lưu JSON token trong apiKey, không bao giờ gửi đi.
  if (!cred || cred.authKind !== 'api_key' || cred.embeddingModel !== model) return null
  let key: string
  try { key = open(master, cred.apiKey, `model_credential:${cred.id}`) } catch { console.warn(`[kb] không mở được khoá ${cred.id} cho embedding`); return null }
  const doFetch = o.fetch ?? callModel
  return { ref, model, embed: (texts, signal) => call(doFetch, cred.baseUrl, key, model, texts, o.timeoutMs ?? 30_000, signal) }
}

const retryable = (e: unknown) => e instanceof EmbedError && e.retryable !== false && (e.status === null || e.status === 408 || e.status === 429 || e.status >= 500)
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((r) => { if (signal?.aborted) return r(); const t = setTimeout(done, ms); function done() { clearTimeout(t); signal?.removeEventListener('abort', done); r() } signal?.addEventListener('abort', done, { once: true }) })

/**
 * Nhúng theo lô 64, thử lại lỗi tạm. Ghi sổ dùng ngay khi có phản hồi (nhà cung cấp đã tính tiền), trước khi xét số chiều.
 * Vector khác 1.024 chiều: trả null và gọi `onBadDims` để người gọi ngừng dùng model này.
 */
export async function embedBatched(e: Embedder, texts: string[], o: { usage: { db: Db; orgId: string; spaceId: string; botId: string; runId?: string | null; userId?: string | null }; signal?: AbortSignal; tries?: number; onBadDims?: (dims: number) => void }): Promise<number[][] | null> {
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += BATCH) {
    const part = texts.slice(i, i + BATCH)
    let got: { vectors: number[][]; tokens: number } | null = null
    const tries = o.tries ?? 3
    // Hết ngân sách: trả null như lỗi tạm, đoạn chưa có vector được bù ở vòng sau.
    const hold = await holdBudget(o.usage.db, { orgId: o.usage.orgId, botId: o.usage.botId, runId: o.usage.runId ?? null, model: e.ref, ...(o.usage.userId !== undefined ? { userId: o.usage.userId } : {}), inputChars: charsOf(part.map((text) => ({ text }))), maxOutput: 0 })
    if (!hold) return null
    try {
      for (let k = 0; k < tries && !got; k++) {
        if (o.signal?.aborted) return null
        try { got = await e.embed(part, o.signal) } catch (err) {
          if (o.signal?.aborted || !retryable(err)) return null
          if (k < tries - 1) await sleep(200 * 2 ** k, o.signal)
        }
      }
      if (!got) return null
      await recordUsage(o.usage.db, { orgId: o.usage.orgId, spaceId: o.usage.spaceId, botId: o.usage.botId, runId: o.usage.runId ?? null, kind: 'embedding', model: e.ref,
        inputTokens: got.tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, callId: hold.callId, ...(o.usage.userId !== undefined ? { userId: o.usage.userId } : {}) })
      const wrong = got.vectors.find((v) => v.length !== KB_DIM)
      if (wrong) { o.onBadDims?.(wrong.length); return null }
      out.push(...got.vectors)
    } finally { await hold.release() }
  }
  return out
}

export async function probeEmbedding(cred: { baseUrl: string; apiKey: string }, model: string, o: { fetch?: typeof fetch } = {}): Promise<{ ok: true; dims: number; ms: number } | { ok: false; message: string }> {
  const t0 = Date.now()
  try {
    const r = await call(o.fetch ?? callModel, cred.baseUrl, cred.apiKey, model, ['kiểm tra'], 15_000)
    const dims = r.vectors[0]?.length ?? 0
    if (dims !== KB_DIM) return { ok: false, message: `Model trả ${dims} chiều, Kho cần 1.024 chiều.` }
    return { ok: true, dims, ms: Date.now() - t0 }
  } catch (e) {
    const s = (e as EmbedError).status
    return { ok: false, message: s === 401 || s === 403 ? 'Khoá không có quyền gọi embedding.' : s === 404 ? 'Nhà cung cấp không có model embedding này.' : 'Không gọi được model embedding.' }
  }
}

/**
 * NC6: gọi thử model embedding bằng khoá công ty (orgId khớp, không thuộc space riêng), chỉ khoá API thường:
 * khoá gói lưu token trong apiKey, không bao giờ gửi đi. Không trả và không ghi log khoá.
 */
export async function probeCompanyEmbedding(db: Db, master: Buffer, p: { orgId: string; credentialId: string; model: string }, doFetch?: typeof fetch) {
  const [cred] = await db.select().from(schema.modelCredential)
    .where(and(eq(schema.modelCredential.id, p.credentialId), eq(schema.modelCredential.orgId, p.orgId), isNull(schema.modelCredential.spaceId)))
  if (!cred || cred.authKind !== 'api_key') return { ok: false as const, message: 'Chỉ dùng được khoá API của công ty cho embedding.' }
  let apiKey: string
  try { apiKey = open(master, cred.apiKey, `model_credential:${cred.id}`) } catch { return { ok: false as const, message: 'Không mở được khoá của nhà cung cấp này.' } }
  return probeEmbedding({ baseUrl: cred.baseUrl, apiKey }, p.model, { fetch: doFetch })
}
