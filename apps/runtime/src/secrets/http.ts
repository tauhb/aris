import { eq } from 'drizzle-orm'
import { listSecrets, originAllowed, schema, type Db, type UsableSecret } from '@aris/db'
import type { BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'
import { safeFetch, type SafeFetchOptions } from './egress.ts'
import { buildRedactor, type Redactors } from './redact.ts'
import { useSecretFor, type EphemeralSecrets } from './request.ts'

export const SECRET_HTTP = { timeoutMs: 30_000, maxBytes: 1 << 20 } as const
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
export const isSecretHttpCall = (tool: string) => tool === 'secrets.http'

export interface SecretDeps { db: Db; master: Buffer; ephemeral?: EphemeralSecrets }

async function spaceOf(db: Db, botId: string): Promise<string> {
  const [b] = await db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b) throw new HandError('NOT_FOUND', 'không có bot')
  return b.spaceId
}

/** Bí mật theo tên (tạm của lượt trước, rồi DB), kèm space của bot; sai tên thì lỗi kèm danh sách tên đang có. */
export async function secretByName(d: SecretDeps, p: { botId: string; runId?: string; name: string }): Promise<UsableSecret & { spaceId: string }> {
  const spaceId = await spaceOf(d.db, p.botId)
  const s = await useSecretFor(d, { ...p, spaceId })
  if (s) return { ...s, spaceId }
  const names = (await d.db.transaction((tx) => listSecrets(tx, { spaceId }))).filter((x) => !x.botId || x.botId === p.botId).map((x) => x.name)
  throw new HandError('SECRET_NOT_FOUND', `không có bí mật "${p.name}". Bí mật đang có: ${names.join(', ') || '(chưa có; dùng request_secret để xin người dùng)'}`)
}

/** Env cho shell.exec từ các bí mật kiểu env. */
export async function secretEnv(d: SecretDeps, botId: string, runId: string | undefined, names: string[]): Promise<Record<string, string>> {
  const env: Record<string, string> = {}
  for (const name of names) {
    const s = await secretByName(d, { botId, runId, name })
    if (s.kind !== 'env' || !s.envName) throw new HandError('BAD_PARAMS', `bí mật "${name}" không phải kiểu env`)
    env[s.envName] = s.value
  }
  return env
}

/** Gọi API bằng bí mật qua egress của runtime; kết quả trả model đã che. */
export async function secretRequest(d: SecretDeps & { redactors: Redactors; net?: Partial<SafeFetchOptions> },
  p: { botId: string; runId?: string; secret: string; url: string; method?: string; headers?: Record<string, unknown>; body?: unknown }): Promise<string> {
  const s = await secretByName(d, { botId: p.botId, runId: p.runId, name: p.secret })
  if (!['bearer', 'header', 'basic'].includes(s.kind)) throw new HandError('BAD_PARAMS', `bí mật "${s.name}" kiểu ${s.kind} không dùng cho secret_request`)
  if (!originAllowed(s.origins, p.url)) throw new HandError('DENIED', `url không thuộc origin của bí mật (${s.origins.join(', ')})`)
  const method = String(p.method ?? 'GET').toUpperCase()
  if (!METHODS.has(method)) throw new HandError('BAD_PARAMS', 'method không hỗ trợ')
  const secretHeader = s.kind === 'header' ? s.headerName!.toLowerCase() : 'authorization'
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(p.headers ?? {})) {
    // Header của bot không ghi đè header bí mật.
    if (k.toLowerCase() !== secretHeader && /^[A-Za-z0-9-]{1,64}$/.test(k)) headers[k.toLowerCase()] = String(v)
  }
  headers[secretHeader] = s.kind === 'bearer' ? `Bearer ${s.value}` : s.kind === 'basic' ? `Basic ${Buffer.from(s.value).toString('base64')}` : s.value
  const body = p.body === undefined || p.body === null ? undefined : typeof p.body === 'string' ? p.body : JSON.stringify(p.body)
  const res = await safeFetch(p.url, { method, headers, body }, { ...SECRET_HTTP, ...d.net })
  const text = JSON.stringify({ status: res.status, headers: res.headers, body: res.body, ...(res.truncated ? { truncated: true } : {}) })
  // Che cả bí mật vừa dùng (kể cả khi chỉ là bí mật tạm) rồi tới mọi bí mật của space.
  const own = buildRedactor([{ name: s.name, value: s.value }])
  return (await d.redactors.forBot(p.botId))(own(text))
}

export async function handleSecretHttpCall(d: SecretDeps & { redactors: Redactors; net?: Partial<SafeFetchOptions> }, scope: string, m: { callId: string; botId: string; runId?: string; args?: Record<string, unknown> }): Promise<BridgeResult> {
  try {
    if (`space:${await spaceOf(d.db, m.botId)}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
    const a = m.args ?? {}
    if (typeof a.secret !== 'string' || typeof a.url !== 'string') throw new HandError('BAD_PARAMS', 'cần secret và url')
    const text = await secretRequest(d, { botId: m.botId, runId: m.runId, secret: a.secret, url: a.url, method: a.method as string | undefined, headers: a.headers as Record<string, unknown> | undefined, body: a.body })
    return { type: 'computer.result', callId: m.callId, ok: true, text }
  } catch (e) {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
  }
}
