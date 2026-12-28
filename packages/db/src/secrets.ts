import { parseTotp } from '@aris/contracts'
import { and, count, eq, isNull, or } from 'drizzle-orm'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { secret, secretAccess, space, spaceKey } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const SECRET_NAME = /^[a-z0-9][a-z0-9._/-]{1,63}$/
export interface SecretMeta { id: string; name: string; createdBy: string; createdAt: Date; lastUsedAt: Date | null; kind: string; origins: string[]; botId: string | null; headerName: string | null; envName: string | null; hasTotp: boolean }

const aad = (id: string, spaceId: string) => `secret:${id}:${spaceId}`

async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

export type SecretKind = 'text' | 'bearer' | 'header' | 'basic' | 'login' | 'env'
export const SECRET_KINDS: readonly SecretKind[] = ['text', 'bearer', 'header', 'basic', 'login', 'env']
export const SECRET_LIMITS = { perSpace: 100, valueBytes: 16 * 1024, loginFields: 8, minLength: 4 } as const
export interface SecretField {
  label: string; selectorHint?: string; value: string
  /** Mặc định 'text'. 'totp': `value` là khoá base32 đã chuẩn hoá, `totp` giữ tham số sinh mã. */
  type?: 'text' | 'totp'; totp?: { algorithm: 'SHA1' | 'SHA256' | 'SHA512'; digits: number; period: number }
}
export interface UsableSecret {
  id: string; name: string; kind: SecretKind; value: string; origins: string[]
  botId: string | null; headerName: string | null; envName: string | null; fields: SecretField[] | null
}
export interface PutSecretInput {
  spaceId: string; name: string; value?: string; createdBy: string
  kind?: SecretKind; origins?: string[]; botId?: string | null; headerName?: string; envName?: string; fields?: SecretField[]
}

const fieldsAad = (id: string, spaceId: string) => `secret-fields:${id}:${spaceId}`
const HOST = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

/** 'https://a.vn:443' → 'https://a.vn'; không phải https, có path/query/user hoặc wildcard sai dạng → null. */
export function normalizeOrigin(s: string): string | null {
  const m = /^https:\/\/([^/?#@]+)\/?$/i.exec(s.trim())
  if (!m) return null
  const [, hostPort] = m
  const wild = hostPort.startsWith('*.')
  let u: URL
  try { u = new URL(`https://${wild ? `w${hostPort.slice(1)}` : hostPort}`) } catch { return null }
  const host = wild ? `*${u.hostname.slice(1)}` : u.hostname
  if (!HOST.test(host) && !(host.startsWith('[') && !wild)) return null
  return `https://${host}${u.port ? `:${u.port}` : ''}`
}

/** URL thuộc một origin trong danh sách: khớp chính xác scheme/host/port; '*.x' chỉ khớp subdomain. */
export function originAllowed(origins: string[], url: string): boolean {
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'https:') return false
  const port = u.port ? `:${u.port}` : ''
  return origins.some((o) => {
    const m = /^https:\/\/(\*\.)?([^:]+)(:\d+)?$/.exec(o)
    if (!m || (m[3] ?? '') !== port) return false
    return m[1] ? u.hostname.endsWith(`.${m[2]}`) : u.hostname === m[2]
  })
}

function checkValue(v: string, what: string): void {
  if (v.length < SECRET_LIMITS.minLength) throw new Error(`${what} phải dài từ 4 ký tự`)
  if (Buffer.byteLength(v) > SECRET_LIMITS.valueBytes) throw new Error(`${what} vượt 16 KiB`)
}

/** Kiểm tên, kiểu, origin và giá trị theo kiểu; trả origin đã chuẩn hoá. `values=false` chỉ kiểm phần mô tả (khi bot xin bí mật). */
export function checkSecretInput(input: Omit<PutSecretInput, 'spaceId' | 'createdBy'>, values = true): { kind: SecretKind; origins: string[]; fields: SecretField[] | null } {
  if (!SECRET_NAME.test(input.name)) throw new Error('tên bí mật chỉ gồm chữ thường không dấu, số và . _ / -, dài 2–64 ký tự')
  const kind = input.kind ?? 'text'
  if (!SECRET_KINDS.includes(kind)) throw new Error('kiểu bí mật không hợp lệ')
  const origins: string[] = []
  for (const o of input.origins ?? []) {
    const n = normalizeOrigin(o)
    if (!n) throw new Error('origin phải có dạng https://host[:port], không có path')
    if (!origins.includes(n)) origins.push(n)
  }
  if (['bearer', 'header', 'basic', 'login'].includes(kind) && !origins.length) throw new Error('kiểu bí mật này cần ít nhất một origin')
  if (kind === 'header' && !/^[A-Za-z0-9-]{1,64}$/.test(input.headerName ?? '')) throw new Error('kiểu header cần tên header hợp lệ')
  if (kind === 'env' && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(input.envName ?? '')) throw new Error('kiểu env cần tên biến môi trường hợp lệ')
  let fields: SecretField[] | null = null
  if (kind === 'login') {
    fields = input.fields ?? []
    if (!fields.length || fields.length > SECRET_LIMITS.loginFields) throw new Error('login cần 1–8 trường')
    for (const f of fields) { if (!f.label?.trim()) throw new Error('trường login cần nhãn'); if (values) checkValue(f.value ?? '', `trường ${f.label}`) }
    if (fields.filter((f) => f.type === 'totp').length > 1) throw new Error('mỗi bí mật đăng nhập chỉ có một trường mã 2 lớp')
    fields = fields.map((f) => {
      if (f.type !== 'totp') return { label: f.label, selectorHint: f.selectorHint, value: f.value }
      if (!values) return { label: f.label, selectorHint: f.selectorHint, type: 'totp', value: '' }
      const t = parseTotp(f.value ?? '') // TotpError có message tiếng Việt, router đổi thành BAD_REQUEST như lỗi khác
      return { label: f.label, selectorHint: f.selectorHint, type: 'totp', value: t.secret, totp: { algorithm: t.algorithm, digits: t.digits, period: t.period } }
    })
  } else if (values) {
    if (!input.value) throw new Error('giá trị bí mật trống')
    checkValue(input.value, 'giá trị bí mật')
  }
  return { kind, origins, fields }
}

/** Lưu (hoặc thay) bí mật theo tên trong space; kiểm theo kiểu và giới hạn. */
export async function putSecret(tx: Tx, master: Buffer, input: PutSecretInput): Promise<{ id: string; name: string }> {
  const { kind, origins, fields } = checkSecretInput(input)
  const [sp] = await tx.select({ orgId: space.orgId }).from(space).where(eq(space.id, input.spaceId))
  if (!sp) throw new Error('không tìm thấy space')
  const key = await keyFor(tx, master, input.spaceId)
  const [old] = await tx.select({ id: secret.id }).from(secret).where(and(eq(secret.spaceId, input.spaceId), eq(secret.name, input.name)))
  if (!old) {
    const [{ n }] = await tx.select({ n: count() }).from(secret).where(eq(secret.spaceId, input.spaceId))
    if (n >= SECRET_LIMITS.perSpace) throw new Error('mỗi space tối đa 100 bí mật')
  }
  const id = old?.id ?? crypto.randomUUID()
  const row = {
    value: seal(key, input.value ?? '', aad(id, input.spaceId)), createdBy: input.createdBy, kind, origins,
    botId: input.botId ?? null, headerName: kind === 'header' ? input.headerName! : null, envName: kind === 'env' ? input.envName! : null,
    fields: fields ? seal(key, JSON.stringify(fields.map((f) => ({ label: f.label, selectorHint: f.selectorHint, type: f.type, totp: f.totp, value: f.value }))), fieldsAad(id, input.spaceId)) : null,
    hasTotp: fields?.some((f) => f.type === 'totp') ?? false,
  }
  if (old) await tx.update(secret).set({ ...row, createdAt: new Date() }).where(eq(secret.id, id))
  else await tx.insert(secret).values({ id, orgId: sp.orgId, spaceId: input.spaceId, name: input.name, ...row })
  return { id, name: input.name }
}

function decode(key: Buffer, r: typeof secret.$inferSelect): UsableSecret {
  return {
    id: r.id, name: r.name, kind: r.kind as SecretKind, value: open(key, r.value, aad(r.id, r.spaceId)), origins: r.origins,
    botId: r.botId, headerName: r.headerName, envName: r.envName,
    fields: r.fields ? JSON.parse(open(key, r.fields, fieldsAad(r.id, r.spaceId))) as SecretField[] : null,
  }
}

const usableBy = (spaceId: string, botId: string) => and(eq(secret.spaceId, spaceId), or(isNull(secret.botId), eq(secret.botId, botId)))

/** Chỉ runtime gọi: bí mật bot được dùng (cả space hoặc gắn đúng bot); đánh dấu đã dùng. */
export async function useSecret(tx: Tx, master: Buffer, p: { spaceId: string; botId: string; name: string }): Promise<UsableSecret | null> {
  const [row] = await tx.select().from(secret).where(and(usableBy(p.spaceId, p.botId), eq(secret.name, p.name)))
  if (!row) return null
  await tx.update(secret).set({ lastUsedAt: new Date() }).where(eq(secret.id, row.id))
  return decode(await keyFor(tx, master, p.spaceId), row)
}

/** Mọi giá trị bot dùng được (gồm từng trường login), để che; botId null là mọi bí mật của space. Không đánh dấu đã dùng. */
export async function secretValuesForBot(tx: Tx, master: Buffer, p: { spaceId: string; botId: string | null }): Promise<Array<{ name: string; value: string }>> {
  const rows = await tx.select().from(secret).where(p.botId === null ? eq(secret.spaceId, p.spaceId) : usableBy(p.spaceId, p.botId))
  if (!rows.length) return []
  const key = await keyFor(tx, master, p.spaceId)
  return rows.flatMap((r) => {
    const s = decode(key, r)
    return [...(s.value ? [{ name: s.name, value: s.value }] : []), ...(s.fields ?? []).map((f) => ({ name: s.name, value: f.value }))]
  })
}

export async function listSecrets(tx: Tx, input: { spaceId: string }): Promise<SecretMeta[]> {
  return tx.select({ id: secret.id, name: secret.name, createdBy: secret.createdBy, createdAt: secret.createdAt, lastUsedAt: secret.lastUsedAt, kind: secret.kind, origins: secret.origins, botId: secret.botId, headerName: secret.headerName, envName: secret.envName, hasTotp: secret.hasTotp })
    .from(secret).where(eq(secret.spaceId, input.spaceId)).orderBy(secret.name)
}

/** Chỉ runtime gọi, để gõ giá trị vào máy; không bao giờ trả giá trị cho model hay API. */
export async function revealSecret(tx: Tx, master: Buffer, input: { spaceId: string; name: string }): Promise<string | null> {
  const [row] = await tx.select().from(secret).where(and(eq(secret.spaceId, input.spaceId), eq(secret.name, input.name)))
  if (!row) return null
  await tx.update(secret).set({ lastUsedAt: new Date() }).where(eq(secret.id, row.id))
  return open(await keyFor(tx, master, row.spaceId), row.value, aad(row.id, row.spaceId))
}

/** Xem giá trị cho người (đã kiểm quyền và xác nhận lại ở API); ghi `secret_access`. */
export async function revealSecretById(tx: Tx, master: Buffer, input: { id: string; userId: string }): Promise<{ value: string; fields: SecretField[] | null } | null> {
  const [row] = await tx.select().from(secret).where(eq(secret.id, input.id))
  if (!row) return null
  const s = decode(await keyFor(tx, master, row.spaceId), row)
  await tx.insert(secretAccess).values({ orgId: row.orgId, spaceId: row.spaceId, secretId: row.id, secretName: row.name, userId: input.userId, action: 'reveal' })
  return { value: s.value, fields: s.fields }
}

/** Mọi giá trị bí mật của space; chỉ runtime dùng để kiểm bí mật không lọt vào nháp skill. Không đánh dấu đã dùng. */
export async function secretValues(tx: Tx, master: Buffer, input: { spaceId: string }): Promise<string[]> {
  const rows = await tx.select().from(secret).where(eq(secret.spaceId, input.spaceId))
  if (!rows.length) return []
  const key = await keyFor(tx, master, input.spaceId)
  return rows.flatMap((r) => { const s = decode(key, r); return [s.value, ...(s.fields ?? []).map((f) => f.value)].filter(Boolean) })
}

export async function deleteSecret(tx: Tx, input: { id: string }): Promise<void> {
  await tx.delete(secret).where(eq(secret.id, input.id))
}
