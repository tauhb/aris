// oRPC của trang App (NC8b). Ghi app_page bằng db hệ thống sau khi kiểm quyền ở đây (aris_app không ghi được bảng này).
import { randomBytes } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { AppPage, AppPublicCard, AppVersion } from '@aris/contracts/apps'
import { originPatternOk } from '@aris/contracts/widget'
import { appendEvent, AppError, listPages, pageDetail, pinVersion, readMessage, restoreVersion, schema, updateMessageBlocks, withTenant, type AppPagePublic, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { RuntimeError } from '../runtime-client.ts'
import { hashPassword } from './password.ts'

type Ctx = { deps: AppDeps; user: { id: string }; orgId: string }
/** botAccess của router: NOT_FOUND khi người gọi không thấy bot (RLS), canControl cho chủ bot hoặc quản trị space. */
type Access = (botId: string) => Promise<{ canControl: boolean }>

const GONE = 'Không tìm thấy thẻ duyệt.'
const DONE = 'Thẻ này đã được xử lý.'
/** Hạn chờ lời gọi runtime apps/answer: quá hạn coi như không báo được bot (hoàn lại link). */
const RUNTIME_TIMEOUT_MS = 10_000
/** 24 byte ngẫu nhiên → 32 ký tự base64url. */
const newKey = () => randomBytes(24).toString('base64url')

/** Thẻ app-public trong tin `cardId` (id thẻ = id tin), đã kiểm công ty; không có thì null. */
async function cardOf(tx: Tx, ctx: Ctx, cardId: string, lock: boolean): Promise<AppPublicCard | null> {
  const q = tx.select({ orgId: schema.message.orgId, role: schema.message.role }).from(schema.message).where(eq(schema.message.id, cardId))
  const [msg] = lock ? await q.for('update') : await q
  if (!msg || msg.orgId !== ctx.orgId || msg.role !== 'bot') return null
  const m = await readMessage(tx, ctx.deps.env.masterKey, cardId)
  const block = m?.blocks.length === 1 ? m.blocks[0] : undefined
  const card = block?.type === 'card' ? (block.card as Partial<AppPublicCard>) : null
  return card?.kind === 'app-public' && card.id === cardId && typeof card.botId === 'string' && typeof card.pageId === 'string' ? (card as AppPublicCard) : null
}

/** Ghi lại thẻ trong tin và báo web (thread.message.updated). */
async function setCard(tx: Tx, master: Buffer, card: AppPublicCard) {
  const { threadId, ...message } = await updateMessageBlocks(tx, master, { messageId: card.id, blocks: [{ type: 'card', card: card as never }] })
  await appendEvent(tx, master, { threadId, event: { type: 'thread.message.updated', message } })
}

/**
 * Người duyệt trả lời thẻ app-public. Duyệt: băm mật khẩu (nếu có), đặt public_key (giữ khoá cũ nếu đã công khai), hạn dùng, bản ghim;
 * đánh dấu thẻ đã xử lý trong cùng giao dịch (khoá tin) nên bấm hai lần chỉ ghi một lần; rồi báo runtime để bot nhận kết quả.
 * Mật khẩu chỉ đi vào hàm băm: không vào thẻ, lời gọi runtime hay log.
 */
export async function answerPublic(ctx: Ctx, input: { cardId: string; decision: 'approved' | 'denied'; password?: string }, access: Access): Promise<{ ok: true }> {
  const sys = ctx.deps.systemDb
  const first = await sys.transaction((tx) => cardOf(tx, ctx, input.cardId, false))
  if (!first) throw new ORPCError('NOT_FOUND', { message: GONE })
  if (!(await access(first.botId)).canControl) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot hoặc quản trị space duyệt được link công khai của bot này.' })
  if (first.state !== 'waiting') throw new ORPCError('CONFLICT', { message: DONE })
  const approve = input.decision === 'approved'
  if (approve && first.needPassword && !input.password) throw new ORPCError('BAD_REQUEST', { message: 'Cần đặt mật khẩu.' })
  // Hạn bot xin có thể đã qua trong lúc thẻ chờ (tối đa 24 giờ).
  if (approve && first.expiresAt && new Date(first.expiresAt).getTime() <= Date.now()) throw new ORPCError('BAD_REQUEST', { message: 'Hạn dùng đã qua, nhờ bot xin lại.' })
  // Băm trước giao dịch: scrypt tốn ~100 ms, không giữ khoá tin trong lúc đó.
  const passwordHash = approve && input.password ? await hashPassword(input.password) : null
  const [me] = await sys.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, ctx.user.id))
  const userName = me?.name ?? ''
  const master = ctx.deps.env.masterKey
  type Link = { publicKey: string | null; passwordHash: string | null; expiresAt: Date | null; pinnedVersionId: string | null }
  const applied = await sys.transaction(async (tx): Promise<{ card: AppPublicCard; before: Link | null; wrote: Link | null }> => {
    const card = await cardOf(tx, ctx, input.cardId, true)
    if (!card) throw new ORPCError('NOT_FOUND', { message: GONE })
    if (card.state !== 'waiting') throw new ORPCError('CONFLICT', { message: DONE })
    let before: Link | null = null, wrote: Link | null = null
    if (approve) {
      const P = schema.appPage
      const [page] = await tx.select({ id: P.id, publicKey: P.publicKey, passwordHash: P.passwordHash, expiresAt: P.expiresAt, pinnedVersionId: P.pinnedVersionId, archivedAt: P.archivedAt }).from(P).where(and(eq(P.id, card.pageId), eq(P.botId, card.botId))).for('update')
      if (!page || page.archivedAt) throw new ORPCError('NOT_FOUND', { message: 'Trang không còn hoặc đã lưu trữ.' })
      // Duyệt lại trang đã công khai không gỡ bảo vệ đang có: thẻ không đòi thì giữ mật khẩu, bản ghim, hạn hiện tại
      // (gỡ mật khẩu, bỏ ghim, bỏ hạn chỉ làm ở phần Chia sẻ). Người duyệt tự gõ mật khẩu thì vẫn đặt.
      let pinnedVersionId = page.pinnedVersionId
      if (card.pin) {
        const [v] = await tx.select({ id: schema.appVersion.id }).from(schema.appVersion).where(and(eq(schema.appVersion.pageId, page.id), eq(schema.appVersion.n, card.version)))
        if (!v) throw new ORPCError('NOT_FOUND', { message: `Bản ${card.version} không còn, không ghim được.` })
        pinnedVersionId = v.id
      }
      // Thẻ không đòi hạn mà hạn hiện có đã qua: bỏ hạn, không thì duyệt xong link vẫn "đã hết hạn".
      const keptExpiry = page.expiresAt && page.expiresAt.getTime() > Date.now() ? page.expiresAt : null
      wrote = { publicKey: page.publicKey ?? newKey(), passwordHash: passwordHash ?? page.passwordHash, expiresAt: card.expiresAt ? new Date(card.expiresAt) : keptExpiry, pinnedVersionId }
      await tx.update(P).set({ ...wrote, updatedAt: new Date() }).where(eq(P.id, page.id))
      before = { publicKey: page.publicKey, passwordHash: page.passwordHash, expiresAt: page.expiresAt, pinnedVersionId: page.pinnedVersionId }
    }
    await setCard(tx, master, { ...card, state: input.decision, decidedBy: userName })
    return { card, before, wrote }
  })
  try {
    await ctx.deps.runtime.internal('apps/answer', { cardId: input.cardId, decision: input.decision, userName }, { timeoutMs: RUNTIME_TIMEOUT_MS })
  } catch (e) {
    // Mọi lỗi của lời gọi runtime (404 thẻ không còn chờ, mạng, quá giờ, 5xx) đều coi là chưa báo được bot:
    // hoàn lại đủ bốn trường của link như trước và đóng thẻ (expired), không để link mở mà bot không biết.
    // Chỉ hoàn lại khi hàng còn giữ đúng giá trị lần này ghi: ai đó đã đổi link trong lúc chờ (đổi khoá, thu hồi, mật khẩu)
    // thì giữ thay đổi mới, không đè.
    try {
      await sys.transaction(async (tx) => {
        const { before, wrote } = applied
        if (before && wrote) {
          const P = schema.appPage
          const iso = (d: Date | null) => (d ? d.toISOString() : null)
          await tx.update(P).set({ ...before, updatedAt: new Date() }).where(and(
            eq(P.id, applied.card.pageId),
            sql`${P.publicKey} IS NOT DISTINCT FROM ${wrote.publicKey}`,
            sql`${P.passwordHash} IS NOT DISTINCT FROM ${wrote.passwordHash}`,
            sql`${P.expiresAt} IS NOT DISTINCT FROM ${iso(wrote.expiresAt)}::timestamptz`,
            sql`${P.pinnedVersionId} IS NOT DISTINCT FROM ${wrote.pinnedVersionId}`,
          ))
        }
        await setCard(tx, master, { ...applied.card, state: 'expired' })
      })
    } catch (r) {
      // Không log thẻ hay giá trị trang (có băm mật khẩu): chỉ id thẻ và tên lỗi.
      console.error(`[app-pages] hoàn lại thẻ ${input.cardId} lỗi ${(r as Error).name}`)
      throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Không báo được bot và chưa hoàn lại được link; kiểm tra phần Chia sẻ của trang.' })
    }
    if (e instanceof RuntimeError && e.status === 404) throw new ORPCError('CONFLICT', { message: 'Thẻ đã hết hạn, link chưa được mở.' })
    console.error(`[app-pages] báo runtime thẻ ${input.cardId} lỗi ${(e as Error).name}`)
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Không báo được bot, link chưa được mở. Thử lại sau.' })
  }
  return { ok: true }
}

// ---- Quản lý trang (đọc theo RLS bằng withTenant, ghi bằng db hệ thống sau khi kiểm canControl của bot của trang) ----

type TCtx = Ctx & { tenant: Parameters<typeof withTenant>[1] }
const PAGE_GONE = 'Không tìm thấy trang.'
const EMBED_MAX = 20

const publicUrlOf = (deps: AppDeps, key: string | null): string | null => (key ? `${deps.env.appOrigin ?? deps.env.baseUrl}/a/${key}/` : null)

/** Hàng trang → AppPage. Không bao giờ mang password_hash: chỉ biết có hay không (cột sinh has_password, đọc được qua RLS). */
function toPage(deps: AppDeps, r: { page: AppPagePublic; botName: string; latestN: number; pinnedN: number | null }): AppPage {
  const p = r.page
  const iso = (d: Date | null) => (d ? d.toISOString() : null)
  return {
    id: p.id, botId: p.botId, botName: r.botName, slug: p.slug, title: p.title,
    latestVersion: r.latestN, pinnedVersion: r.pinnedN,
    public: p.publicKey !== null, hasPassword: p.hasPassword,
    expiresAt: iso(p.expiresAt), expired: p.publicKey !== null && p.expiresAt !== null && p.expiresAt.getTime() <= Date.now(),
    embedOrigins: p.embedOrigins, viewCount: p.viewCount, lastViewedAt: iso(p.lastViewedAt), updatedAt: p.updatedAt.toISOString(), archivedAt: iso(p.archivedAt),
    publicUrl: publicUrlOf(deps, p.publicKey),
  }
}

function appErr(e: unknown): never {
  if (e instanceof AppError) throw new ORPCError(e.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'BAD_REQUEST', { message: e.message })
  throw e
}

export async function listApps(ctx: TCtx, input: { spaceId: string; botId?: string; q?: string; filter?: 'all' | 'public' | 'private' | 'expired' }): Promise<{ items: AppPage[]; totalViews: number }> {
  const { rows, pinned } = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const rows = await listPages(tx, input.spaceId, { botId: input.botId, q: input.q, filter: input.filter })
    const ids = rows.flatMap((r) => (r.page.pinnedVersionId ? [r.page.pinnedVersionId] : []))
    const vs = ids.length ? await tx.select({ id: schema.appVersion.id, n: schema.appVersion.n }).from(schema.appVersion).where(inArray(schema.appVersion.id, ids)) : []
    return { rows, pinned: new Map(vs.map((v) => [v.id, v.n])) }
  })
  const items = rows.map((r) => toPage(ctx.deps, { ...r, pinnedN: r.page.pinnedVersionId ? pinned.get(r.page.pinnedVersionId) ?? null : null }))
  return { items, totalViews: items.reduce((s, p) => s + p.viewCount, 0) }
}

async function detailOf(ctx: TCtx, pageId: string): Promise<{ page: AppPage; versions: AppVersion[] }> {
  const d = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => pageDetail(tx, pageId))
  if (!d) throw new ORPCError('NOT_FOUND', { message: PAGE_GONE })
  const uids = [...new Set(d.versions.flatMap((v) => (v.userId ? [v.userId] : [])))]
  const users = uids.length ? await ctx.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, uids)) : []
  const names = new Map(users.map((u) => [u.id, u.name]))
  const latest = d.versions.find((v) => v.id === d.page.latestVersionId)
  const pin = d.versions.find((v) => v.id === d.page.pinnedVersionId)
  const page = toPage(ctx.deps, { page: d.page, botName: d.botName, latestN: latest?.n ?? 0, pinnedN: pin?.n ?? null })
  const versions: AppVersion[] = d.versions.map((v) => ({
    id: v.id, n: v.n, size: v.size, assetCount: v.assets.length,
    by: v.userId ? { kind: 'user', name: names.get(v.userId) ?? '' } : { kind: 'bot', runId: v.runId },
    restoredFrom: v.restoredFrom, createdAt: v.createdAt.toISOString(), pinned: v.id === d.page.pinnedVersionId,
  }))
  return { page, versions }
}

export const getApp = (ctx: TCtx, input: { pageId: string }) => detailOf(ctx, input.pageId)

/** Trang chưa lưu trữ, người gọi thấy (RLS) và điều khiển được bot của trang (bot lấy từ hàng trang, không từ client). */
async function writable(ctx: TCtx, pageId: string, access: Access): Promise<AppPagePublic> {
  const d = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => pageDetail(tx, pageId))
  if (!d || d.page.archivedAt) throw new ORPCError('NOT_FOUND', { message: PAGE_GONE })
  if (!(await access(d.page.botId)).canControl) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot hoặc quản trị space sửa được trang của bot này.' })
  return d.page
}

export async function restoreApp(ctx: TCtx, input: { pageId: string; n: number }, access: Access): Promise<{ version: number }> {
  await writable(ctx, input.pageId, access)
  return ctx.deps.systemDb.transaction((tx) => restoreVersion(tx, { pageId: input.pageId, n: input.n, userId: ctx.user.id })).catch(appErr)
}

export async function pinApp(ctx: TCtx, input: { pageId: string; n: number | null }, access: Access): Promise<{ ok: true }> {
  await writable(ctx, input.pageId, access)
  await ctx.deps.systemDb.transaction((tx) => pinVersion(tx, { pageId: input.pageId, n: input.n })).catch(appErr)
  return { ok: true }
}

/** Mẫu origin nhúng: tối đa 20, sai thì nêu số dòng (tính từ 1); dòng trống bỏ qua. Lưu dạng chữ thường, bỏ trùng. */
function checkOrigins(list: string[]): string[] {
  if (list.length > EMBED_MAX) throw new ORPCError('BAD_REQUEST', { message: `Tối đa ${EMBED_MAX} website được nhúng.` })
  const bad: number[] = []
  const ok: string[] = []
  list.forEach((raw, i) => {
    const p = raw.trim().toLowerCase()
    if (!p) return
    if (!originPatternOk(p)) bad.push(i + 1)
    else if (!ok.includes(p)) ok.push(p)
  })
  if (bad.length) throw new ORPCError('BAD_REQUEST', { message: `Website ở dòng ${bad.join(', ')} chưa đúng. Dùng dạng https://ten-mien.vn hoặc https://*.ten-mien.vn.` })
  return ok
}

export async function setShareApp(ctx: TCtx, input: { pageId: string; public?: boolean; password?: string | null; expiresAt?: string | null; embedOrigins?: string[] }, access: Access): Promise<{ page: AppPage }> {
  await writable(ctx, input.pageId, access)
  const embed = input.embedOrigins === undefined ? undefined : checkOrigins(input.embedOrigins)
  let expires: Date | null | undefined
  if (input.expiresAt !== undefined) {
    expires = input.expiresAt === null ? null : new Date(input.expiresAt)
    if (expires && Number.isNaN(expires.getTime())) throw new ORPCError('BAD_REQUEST', { message: 'Hạn dùng chưa đúng.' })
    if (expires && expires.getTime() <= Date.now()) throw new ORPCError('BAD_REQUEST', { message: 'Hạn dùng đã qua, chọn thời điểm sau hiện tại.' })
  }
  // Băm trước giao dịch (scrypt ~100 ms). Mật khẩu chỉ đi vào hàm băm.
  const hash = typeof input.password === 'string' ? await hashPassword(input.password) : input.password
  await ctx.deps.systemDb.transaction(async (tx) => {
    const P = schema.appPage
    const [page] = await tx.select({ publicKey: P.publicKey, archivedAt: P.archivedAt }).from(P).where(eq(P.id, input.pageId)).for('update')
    if (!page || page.archivedAt) throw new ORPCError('NOT_FOUND', { message: PAGE_GONE })
    const set: Partial<typeof P.$inferInsert> = { updatedAt: new Date() }
    if (input.public === true) set.publicKey = page.publicKey ?? newKey()
    if (input.public === false) set.publicKey = null
    if (hash !== undefined) set.passwordHash = hash
    if (expires !== undefined) set.expiresAt = expires
    if (embed !== undefined) set.embedOrigins = embed
    await tx.update(P).set(set).where(eq(P.id, input.pageId))
  })
  return { page: (await detailOf(ctx, input.pageId)).page }
}

export async function rotateKeyApp(ctx: TCtx, input: { pageId: string }, access: Access): Promise<{ publicUrl: string }> {
  await writable(ctx, input.pageId, access)
  const key = await ctx.deps.systemDb.transaction(async (tx) => {
    const P = schema.appPage
    const [page] = await tx.select({ publicKey: P.publicKey, archivedAt: P.archivedAt }).from(P).where(eq(P.id, input.pageId)).for('update')
    if (!page || page.archivedAt) throw new ORPCError('NOT_FOUND', { message: PAGE_GONE })
    if (!page.publicKey) throw new ORPCError('BAD_REQUEST', { message: 'Trang chưa công khai, bật công khai trước khi đổi link.' })
    const k = newKey()
    await tx.update(P).set({ publicKey: k, updatedAt: new Date() }).where(eq(P.id, input.pageId))
    return k
  })
  return { publicUrl: publicUrlOf(ctx.deps, key)! }
}

export async function archiveApp(ctx: TCtx, input: { pageId: string }, access: Access): Promise<{ ok: true }> {
  await writable(ctx, input.pageId, access)
  await ctx.deps.systemDb.update(schema.appPage).set({ archivedAt: new Date(), publicKey: null, updatedAt: new Date() }).where(eq(schema.appPage.id, input.pageId))
  return { ok: true }
}
