import { createHmac, timingSafeEqual } from 'node:crypto'
import { openGithubSecret, ROUTINE_LIMITS, rotateRoutineKey, schema, webhookKeyHash, type Trigger } from '@aris/db'
import { and, eq, isNull } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import type { AppDeps } from './app.ts'
import { RuntimeError } from './runtime-client.ts'

const RATE_MAX = 60
const RATE_WINDOW_MS = 60_000
const RATE_KEYS = 10_000
/** GitHub ký trên toàn body nên phải đọc hết; bản đưa vào lượt chạy vẫn chỉ 8 KiB. */
const GITHUB_BODY_MAX = 1 << 20
const GITHUB_PAYLOAD_MAX = 8 * 1024
const FIELD_MAX = 500
const BACKOFF_RETRY_S = '300'

/** Sinh key webhook hoặc secret GitHub mới, trả một lần. */
export function rotateKey(deps: Pick<AppDeps, 'systemDb' | 'env'>, routineId: string): Promise<{ key: string }> {
  return deps.systemDb.transaction((tx) => rotateRoutineKey(tx, deps.env.masterKey, routineId))
}

/** Giới hạn theo routine, chỉ trong bộ nhớ; đếm cả id không tồn tại để không lộ id nào có thật. */
function rateLimiter() {
  const hits = new Map<string, number[]>()
  return (id: string): boolean => {
    const since = Date.now() - RATE_WINDOW_MS
    const recent = (hits.get(id) ?? []).filter((t) => t > since)
    if (recent.length >= RATE_MAX) return false
    hits.delete(id)
    hits.set(id, [...recent, Date.now()])
    if (hits.size > RATE_KEYS) hits.delete(hits.keys().next().value!)
    return true
  }
}

/** Đọc body có giới hạn, không gom hết khi người gửi nói dối độ dài; quá thì null. */
async function readBody(req: Request, max: number): Promise<Buffer | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null
  if (!req.body) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let n = 0
  const reader = req.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks)
    n += value.length
    if (n > max) { await reader.cancel(); return null }
    chunks.push(value)
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, FIELD_MAX) : null)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {})

/** Nhánh của sự kiện; `hasRef` false nghĩa là sự kiện không gắn nhánh (issues…). */
function branchOf(b: Record<string, unknown>): { hasRef: boolean; branch: string | null } {
  const pr = obj(b.pull_request)
  const base = str(obj(pr.base).ref)
  if (base) return { hasRef: true, branch: base }
  const ref = str(b.ref)
  if (!ref) return { hasRef: false, branch: null }
  if (ref.startsWith('refs/heads/')) return { hasRef: true, branch: ref.slice(11) }
  return { hasRef: true, branch: b.ref_type === 'branch' ? ref : null }
}

/** Chỉ giữ repo, sự kiện, nhánh, tác giả, tiêu đề/commit message, URL. Toàn bộ là dữ liệu ngoài. */
function summarize(event: string, b: Record<string, unknown>, branch: string | null): string {
  const pr = obj(b.pull_request), issue = obj(b.issue), repo = obj(b.repository), head = obj(b.head_commit)
  const commits = (Array.isArray(b.commits) ? b.commits : []).map((c) => str(obj(c).message)).filter(Boolean) as string[]
  if (!commits.length && str(head.message)) commits.push(str(head.message)!)
  const lines = [
    `Repo: ${str(repo.full_name) ?? '?'}`,
    `Sự kiện: ${[event, str(b.action)].filter(Boolean).join(' / ')}`,
    ...(branch ? [`Nhánh: ${branch}`] : []),
    `Tác giả: ${str(obj(b.sender).login) ?? str(obj(b.pusher).name) ?? '?'}`,
    ...(str(pr.title) ?? str(issue.title) ? [`Tiêu đề: ${str(pr.title) ?? str(issue.title)}`] : []),
    ...(commits.length ? ['Commit:', ...commits.map((m) => `- ${m}`)] : []),
    `URL: ${str(pr.html_url) ?? str(issue.html_url) ?? str(b.compare) ?? str(repo.html_url) ?? '?'}`,
  ]
  // Cắt theo byte; bỏ ký tự dở dang ở cuối.
  return Buffer.from(lines.join('\n')).subarray(0, GITHUB_PAYLOAD_MAX).toString().replace(/�+$/, '')
}

function parseGithub(raw: Buffer, type: string | undefined): Record<string, unknown> | null {
  try {
    const text = raw.toString()
    // Mặc định của GitHub là form có trường payload.
    const json = type?.includes('x-www-form-urlencoded') ? new URLSearchParams(text).get('payload') ?? '' : text
    const v = JSON.parse(json) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch { return null }
}

/** `/hooks/*`: công khai, không phiên đăng nhập; quyền đến từ key hoặc chữ ký. */
export function hookRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  const allow = rateLimiter()
  const r = schema.routine
  const active = async (id: string) => (await deps.systemDb.select().from(r).where(and(eq(r.id, id), eq(r.enabled, true), isNull(r.archivedAt))))[0]
  const notFound = (c: Context) => c.json({ error: 'NOT_FOUND' }, 404)

  const fire = async (c: Context, p: { routineId: string; trigger: 'webhook' | 'github'; payload: string }) => {
    try {
      const { runId } = await deps.runtime.fireRoutine(p)
      return c.json({ runId }, 202)
    } catch (e) {
      if (e instanceof RuntimeError && e.code === 'NOT_FOUND') return notFound(c)
      // Dữ liệu quá lớn cho quy trình (bọc input.body vượt trần): báo bên gửi ngay, đừng để họ thử lại như lỗi tạm.
      if (e instanceof RuntimeError && e.code === 'INVALID') return c.json({ error: 'TOO_LARGE' }, 413)
      // Không ghi lỗi kèm nội dung yêu cầu; bên gửi thử lại sau.
      if (e instanceof RuntimeError && e.code === 'BACKOFF') c.header('retry-after', BACKOFF_RETRY_S)
      return c.json({ error: 'UNAVAILABLE' }, 503)
    }
  }

  app.post('/routines/:id', async (c) => {
    const id = c.req.param('id')
    if (!allow(id)) return c.json({ error: 'TOO_MANY' }, 429)
    const raw = await readBody(c.req.raw, ROUTINE_LIMITS.payload)
    const payload = raw?.toString()
    // Byte lỗi khi giải mã có thể làm chuỗi dài hơn body.
    if (payload === undefined || Buffer.byteLength(payload) > ROUTINE_LIMITS.payload) return c.json({ error: 'TOO_LARGE' }, 413)
    const row = await active(id)
    const given = webhookKeyHash(c.req.header('x-aris-key') ?? '')
    if (!row?.webhookKeyHash || (row.trigger as Trigger).kind !== 'webhook' || !safeEqual(given, row.webhookKeyHash)) return notFound(c)
    return fire(c, { routineId: id, trigger: 'webhook', payload })
  })

  app.post('/github/:id', async (c) => {
    const id = c.req.param('id')
    if (!allow(id)) return c.json({ error: 'TOO_MANY' }, 429)
    const raw = await readBody(c.req.raw, GITHUB_BODY_MAX)
    if (!raw) return c.json({ error: 'TOO_LARGE' }, 413)
    const row = await active(id)
    const trigger = row?.trigger as Trigger | undefined
    if (!row || trigger?.kind !== 'github') return notFound(c)
    const secret = await deps.systemDb.transaction((tx) => openGithubSecret(tx, deps.env.masterKey, row))
    if (!secret) return notFound(c)
    const expected = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
    if (!safeEqual(c.req.header('x-hub-signature-256') ?? '', expected)) return c.json({ error: 'BAD_SIGNATURE' }, 401)
    const event = c.req.header('x-github-event') ?? ''
    if (event === 'ping') return c.json({ ok: true })
    if (!trigger.events.includes(event)) return c.json({ ignored: true }, 202)
    const body = parseGithub(raw, c.req.header('content-type'))
    if (!body) return c.json({ error: 'BAD_BODY' }, 400)
    const { hasRef, branch } = branchOf(body)
    if (trigger.branches?.length && hasRef && (!branch || !trigger.branches.includes(branch))) return c.json({ ignored: true }, 202)
    return fire(c, { routineId: id, trigger: 'github', payload: summarize(event, body, branch) })
  })
  return app
}
