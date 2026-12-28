// packages/db/src/pricing.ts
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { builtinPrice, builtinVoicePrice, keyPlanOf, normalizeModel } from '@aris/contracts'
import type { Db } from './client.ts'
import { PLAN_KINDS } from './model-rest.ts'
import { modelCredential, modelPrice } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export interface PriceRow { input: number; output: number; cacheRead: number; cacheWrite: number; perThousandChars?: number; perMinute?: number; source: 'company' | 'builtin' }
export interface UsageLike { kind: string; billing: 'metered' | 'plan'; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; units?: number | null; unit?: string | null }

const num = (v: string | null | undefined) => (v == null ? undefined : Number(v))

/** Giá cho `model` (`<credId>/<model>` hoặc mã giọng): công ty theo khoá > công ty mọi khoá > có sẵn > null. */
export async function priceFor(db: Db | Tx, orgId: string, model: string): Promise<PriceRow | null> {
  const slash = model.indexOf('/')
  const credId = slash >= 0 ? model.slice(0, slash) : null
  const names = normalizeModel(model)
  const rows = await db.select().from(modelPrice).where(and(eq(modelPrice.orgId, orgId), inArray(modelPrice.model, names),
    credId ? or(isNull(modelPrice.credentialId), eq(modelPrice.credentialId, credId)) : isNull(modelPrice.credentialId)))
  const rank = (r: typeof rows[number]) => (r.credentialId ? 0 : 1) * 10 + names.indexOf(r.model)
  const best = rows.sort((a, b) => rank(a) - rank(b))[0]
  if (best) {
    const input = num(best.input) ?? 0
    return { input, output: num(best.output) ?? 0, cacheRead: num(best.cacheRead) ?? input, cacheWrite: num(best.cacheWrite) ?? input, perThousandChars: num(best.perThousandChars), perMinute: num(best.perMinute), source: 'company' }
  }
  return builtinPriceRow(model)
}

/** Chỉ bảng giá có sẵn (không xem giá công ty): dùng cho tính bù sổ cũ. */
export function builtinPriceRow(model: string): PriceRow | null {
  const b = builtinPrice(model)
  if (b) return { input: b.input, output: b.output, cacheRead: b.cacheRead ?? b.input, cacheWrite: b.cacheWrite ?? b.input, source: 'builtin' }
  const v = builtinVoicePrice(model)
  if (v) return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, perThousandChars: v.perThousandChars, perMinute: v.perMinute, source: 'builtin' }
  return null
}

/** Khoá trả theo gói: gói đăng nhập (PLAN_KINDS: ChatGPT, SuperGrok, Copilot) hoặc khoá API của gói dùng khoá riêng (KEY_PLAN_ENDPOINTS: Kimi Code, GLM Coding Plan...). */
export function isPlanCredential(c: { authKind: string; baseUrl: string | null }): boolean {
  return (PLAN_KINDS as readonly string[]).includes(c.authKind) || (c.authKind === 'api_key' && keyPlanOf(c.baseUrl) !== null)
}

/**
 * Cách tính tiền của một lời gọi theo khoá trong `model` (`<credId>/<model>`): khoá trả theo gói (isPlanCredential) là 'plan'
 * (tiền 0, không cộng, không chặn, không nhắc thêm giá); còn lại 'metered'. Mã giọng hay model không có khoá: 'metered'.
 */
export async function billingOf(db: Db | Tx, orgId: string, model: string): Promise<'metered' | 'plan'> {
  const slash = model.indexOf('/')
  if (slash <= 0) return 'metered'
  const [c] = await db.select({ authKind: modelCredential.authKind, baseUrl: modelCredential.baseUrl }).from(modelCredential)
    .where(and(eq(modelCredential.id, model.slice(0, slash)), eq(modelCredential.orgId, orgId)))
  return c && isPlanCredential(c) ? 'plan' : 'metered'
}

export function costOf(row: UsageLike, price: PriceRow | null): { usd: number; priced: boolean } {
  if (row.billing === 'plan') return { usd: 0, priced: true }
  if (row.unit === 'char' || row.unit === 'second') {
    const per = row.unit === 'char' ? price?.perThousandChars : price?.perMinute
    if (per == null) return { usd: 0, priced: false }
    return { usd: row.unit === 'char' ? (per * (row.units ?? 0)) / 1000 : (per * (row.units ?? 0)) / 60, priced: true }
  }
  if (!price) return { usd: 0, priced: false }
  return { usd: (price.input * row.inputTokens + price.output * row.outputTokens + price.cacheRead * row.cacheReadTokens + price.cacheWrite * row.cacheWriteTokens) / 1e6, priced: true }
}
