// apps/api/src/api-keys.ts
// NC11: quản lý khoá API qua phiên đăng nhập (web). Khoá chạy dưới danh nghĩa người tạo, bó trong một space và một mức.
import { ORPCError } from '@orpc/server'
import { and, count, eq, gt, isNull, or } from 'drizzle-orm'
import { API_KEY_MAX_ACTIVE, type ApiKeyLevel } from '@aris/contracts/public-api'
import { insertApiKey, recordAudit, schema, withTenant, type ApiKeyRow } from '@aris/db'
import type { AppDeps } from './app.ts'
import { REAUTH_WINDOW_MS } from './auth.ts'

type Ctx = { deps: AppDeps; tenant: { userId: string; orgId: string }; user: { id: string }; orgId: string; sessionId: string }

async function needReauth(ctx: Ctx) {
  const [s] = await ctx.deps.systemDb.select({ reauthAt: schema.session.reauthAt }).from(schema.session).where(eq(schema.session.id, ctx.sessionId))
  if (!s?.reauthAt || Date.now() - s.reauthAt.getTime() > REAUTH_WINDOW_MS) {
    throw new ORPCError('PRECONDITION_FAILED', { message: 'Cần xác nhận lại danh tính bằng passkey hoặc mật khẩu', data: { reauth: true } })
  }
}

async function spaceRoleOf(ctx: Ctx, spaceId: string) {
  const [m] = await ctx.deps.systemDb.select({ role: schema.spaceMember.role }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, ctx.user.id)))
  return m?.role ?? null
}

async function toItems(ctx: Ctx, rows: ApiKeyRow[]) {
  const now = new Date()
  const out = []
  for (const r of rows) {
    const [sp] = await ctx.deps.systemDb.select({ name: schema.space.name }).from(schema.space).where(eq(schema.space.id, r.spaceId))
    const [u] = await ctx.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, r.userId))
    const [sm] = await ctx.deps.systemDb.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, r.spaceId), eq(schema.spaceMember.userId, r.userId)))
    const status = r.revokedAt ? 'revoked' as const : r.expiresAt && r.expiresAt <= now ? 'expired' as const : !sm ? 'orphaned' as const : 'active' as const
    out.push({ id: r.id, name: r.name, prefix: r.prefix, spaceId: r.spaceId, spaceName: sp?.name ?? '', level: r.level as ApiKeyLevel, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, expiresAt: r.expiresAt, revokedAt: r.revokedAt, status, userId: r.userId, userName: u?.name ?? '' })
  }
  return out
}

// aris_app không đọc secret_hash: chọn từng cột thường.
const COLS = { id: schema.apiKey.id, orgId: schema.apiKey.orgId, spaceId: schema.apiKey.spaceId, userId: schema.apiKey.userId, name: schema.apiKey.name, prefix: schema.apiKey.prefix, level: schema.apiKey.level, expiresAt: schema.apiKey.expiresAt, lastUsedAt: schema.apiKey.lastUsedAt, revokedAt: schema.apiKey.revokedAt, createdAt: schema.apiKey.createdAt }

export async function listMine(ctx: Ctx) {
  const rows = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select(COLS).from(schema.apiKey).where(eq(schema.apiKey.userId, ctx.user.id)).orderBy(schema.apiKey.createdAt))
  return toItems(ctx, rows as ApiKeyRow[])
}

export async function listSpace(ctx: Ctx, spaceId: string) {
  const role = await spaceRoleOf(ctx, spaceId)
  if (role !== 'owner' && role !== 'admin') throw new ORPCError('FORBIDDEN', { message: 'Chỉ owner/admin space xem được mọi khoá' })
  const rows = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select(COLS).from(schema.apiKey).where(eq(schema.apiKey.spaceId, spaceId)).orderBy(schema.apiKey.createdAt))
  return toItems(ctx, rows as ApiKeyRow[])
}

export async function createKey(ctx: Ctx, input: { name: string; spaceId: string; level: ApiKeyLevel; expiresInDays: 30 | 90 | 365 | null }) {
  await needReauth(ctx)
  if (!(await spaceRoleOf(ctx, input.spaceId))) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy space' })
  const now = new Date()
  const K = schema.apiKey
  const [n] = await ctx.deps.systemDb.select({ n: count() }).from(K)
    .where(and(eq(K.spaceId, input.spaceId), eq(K.userId, ctx.user.id), isNull(K.revokedAt), or(isNull(K.expiresAt), gt(K.expiresAt, now))))
  if ((n?.n ?? 0) >= API_KEY_MAX_ACTIVE) throw new ORPCError('CONFLICT', { message: `Anh đã có ${API_KEY_MAX_ACTIVE} khoá còn hiệu lực trong space này, thu hồi bớt rồi tạo lại.` })
  const expiresAt = input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * 86_400_000) : null
  const { row, key } = await ctx.deps.systemDb.transaction(async (tx) => {
    const r = await insertApiKey(tx, { orgId: ctx.orgId, spaceId: input.spaceId, userId: ctx.user.id, name: input.name, level: input.level, expiresAt })
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'api_key.created', targetKind: 'api_key', targetId: r.row.id, detail: { prefix: r.row.prefix, spaceId: input.spaceId, level: input.level, name: input.name } })
    return r
  })
  return { key, item: (await toItems(ctx, [row]))[0]! }
}

export async function revokeKey(ctx: Ctx, id: string) {
  const done = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const rows = await tx.update(schema.apiKey).set({ revokedAt: new Date() }).where(and(eq(schema.apiKey.id, id), isNull(schema.apiKey.revokedAt))).returning({ id: schema.apiKey.id, prefix: schema.apiKey.prefix, spaceId: schema.apiKey.spaceId })
    return rows[0] ?? null
  })
  if (!done) {
    // Đã thu hồi rồi (người đó vẫn thấy) thì coi như xong; không thấy thì NOT_FOUND.
    const [seen] = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select({ id: schema.apiKey.id }).from(schema.apiKey).where(eq(schema.apiKey.id, id)))
    if (!seen) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy khoá' })
    return { ok: true as const }
  }
  await ctx.deps.systemDb.transaction((tx) => recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'api_key.revoked', targetKind: 'api_key', targetId: id, detail: { prefix: done.prefix, spaceId: done.spaceId } }))
  return { ok: true as const }
}
