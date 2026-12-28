import { createHash } from 'node:crypto'
import { and, asc, getTableColumns, desc, eq, inArray, isNotNull, isNull, lte, gt, or, sql } from 'drizzle-orm'
import { APP_LIMITS, AppSlugZ, assetMime, assetNameOk } from '@aris/contracts/apps'
import type { Db } from './client.ts'
import { putFile } from './files.ts'
import type { StoredBinding } from '@aris/contracts/tables'
import { appPage, appVersion, bot, file, type AppVersionAsset } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type AppPageRow = typeof appPage.$inferSelect
export type AppVersionRow = typeof appVersion.$inferSelect

/** Hàng trang không có password_hash: aris_app không đọc được cột đó. */
export type AppPagePublic = Omit<AppPageRow, 'passwordHash'>
const { passwordHash: _hidden, ...pageCols } = getTableColumns(appPage)

export class AppError extends Error {
  constructor(public code: 'BAD_SLUG' | 'TOO_LARGE' | 'TOO_MANY_ASSETS' | 'ASSETS_TOO_LARGE' | 'BAD_ASSET' | 'NOT_FOUND', message: string) { super(message) }
}

export interface PublishInput {
  botId: string; slug: string; title: string; html: string
  assets: Array<{ name: string; mime: string; data: Buffer }>
  runId: string | null; userId: string | null
  bindings?: StoredBinding[] | null
}

const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex')

export async function publishVersion(tx: Tx, master: Buffer, p: PublishInput): Promise<{ pageId: string; version: number; unchanged: boolean }> {
  const slug = AppSlugZ.safeParse(p.slug)
  if (!slug.success) throw new AppError('BAD_SLUG', slug.error.issues[0]?.message ?? 'Tên trang chưa đúng.')
  const size = Buffer.byteLength(p.html, 'utf8')
  if (size > APP_LIMITS.htmlMaxBytes) throw new AppError('TOO_LARGE', 'Trang quá 2 MB.')
  if (p.assets.length > APP_LIMITS.assetsMax) throw new AppError('TOO_MANY_ASSETS', 'Tối đa 10 tệp kèm.')
  if (p.assets.reduce((s, a) => s + a.data.length, 0) > APP_LIMITS.assetsMaxBytes) throw new AppError('ASSETS_TOO_LARGE', 'Tệp kèm tối đa 5 MB tổng.')
  for (const a of p.assets) if (!assetNameOk(a.name)) throw new AppError('BAD_ASSET', `Tên tệp kèm chưa đúng: ${a.name}`)
  if (new Set(p.assets.map((a) => a.name)).size !== p.assets.length) throw new AppError('BAD_ASSET', 'Hai tệp kèm trùng tên.')
  const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new AppError('NOT_FOUND', 'Không tìm thấy bot.')
  const bindings = p.bindings?.length ? p.bindings : null
  const sha = sha256([p.html, ...p.assets.map((a) => `${a.name}:${sha256(a.data)}`).sort(), ...(bindings ? [`bindings:${JSON.stringify(bindings)}`] : [])].join('\n'))
  await tx.insert(appPage).values({ orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, slug: p.slug, title: p.title }).onConflictDoNothing()
  const [page] = await tx.select().from(appPage).where(and(eq(appPage.botId, p.botId), eq(appPage.slug, p.slug))).for('update')
  const latest = page!.latestVersionId ? (await tx.select().from(appVersion).where(eq(appVersion.id, page!.latestVersionId)))[0] : undefined
  if (latest && latest.sha256 === sha) {
    await tx.update(appPage).set({ title: p.title, archivedAt: null, updatedAt: new Date() }).where(eq(appPage.id, page!.id))
    return { pageId: page!.id, version: latest.n, unchanged: true }
  }
  const assets: AppVersionAsset[] = []
  for (const a of p.assets) {
    const mime = assetMime(a.name), ash = sha256(a.data)
    const same = latest?.assets.find((x) => x.name === a.name && x.sha === ash)
    if (same) { assets.push(same); continue }
    const f = await putFile(tx, master, { botId: p.botId, name: a.name, mime, data: a.data, createdBy: null, folder: 'app-page' })
    assets.push({ name: a.name, fileId: f.id, mime, size: a.data.length, sha: ash })
  }
  const n = await nextN(tx, page!.id)
  const [v] = await tx.insert(appVersion).values({ pageId: page!.id, orgId: page!.orgId, spaceId: page!.spaceId, n, html: p.html, sha256: sha, size, assets, bindings, runId: p.runId, userId: p.userId }).returning()
  await tx.update(appPage).set({ latestVersionId: v!.id, title: p.title, archivedAt: null, updatedAt: new Date() }).where(eq(appPage.id, page!.id))
  await pruneVersions(tx, page!.id, page!.pinnedVersionId)
  return { pageId: page!.id, version: n, unchanged: false }
}

async function nextN(tx: Tx, pageId: string): Promise<number> {
  const [r] = await tx.select({ m: sql<number>`coalesce(max(${appVersion.n}), 0)::int` }).from(appVersion).where(eq(appVersion.pageId, pageId))
  return (r?.m ?? 0) + 1
}

/** Giữ 20 bản n lớn nhất và bản ghim; xoá các tệp tài sản không còn bản nào dùng. */
async function pruneVersions(tx: Tx, pageId: string, pinnedId: string | null): Promise<void> {
  const all = await tx.select().from(appVersion).where(eq(appVersion.pageId, pageId)).orderBy(desc(appVersion.n))
  const keep = all.filter((v, i) => i < APP_LIMITS.keepVersions || v.id === pinnedId)
  const drop = all.filter((v) => !keep.includes(v))
  if (!drop.length) return
  const used = new Set(keep.flatMap((v) => v.assets.map((a) => a.fileId)))
  const orphan = [...new Set(drop.flatMap((v) => v.assets.map((a) => a.fileId)))].filter((id) => !used.has(id))
  await tx.delete(appVersion).where(inArray(appVersion.id, drop.map((v) => v.id)))
  if (orphan.length) await tx.delete(file).where(inArray(file.id, orphan))
}

export async function restoreVersion(tx: Tx, p: { pageId: string; n: number; userId: string }): Promise<{ version: number }> {
  const [page] = await tx.select().from(appPage).where(eq(appPage.id, p.pageId)).for('update')
  if (!page || page.archivedAt) throw new AppError('NOT_FOUND', 'Không tìm thấy trang.')
  const [src] = await tx.select().from(appVersion).where(and(eq(appVersion.pageId, p.pageId), eq(appVersion.n, p.n)))
  if (!src) throw new AppError('NOT_FOUND', `Không tìm thấy bản ${p.n}.`)
  const n = await nextN(tx, p.pageId)
  const [v] = await tx.insert(appVersion).values({ pageId: p.pageId, orgId: page.orgId, spaceId: page.spaceId, n, html: src.html, sha256: src.sha256, size: src.size, assets: src.assets, bindings: src.bindings, runId: null, userId: p.userId, restoredFrom: p.n }).returning()
  await tx.update(appPage).set({ latestVersionId: v!.id, updatedAt: new Date() }).where(eq(appPage.id, p.pageId))
  await pruneVersions(tx, p.pageId, page.pinnedVersionId)
  return { version: n }
}

/**
 * n = null: bỏ ghim (link công khai theo bản mới nhất). Khoá hàng trang trước khi tìm bản (cùng thứ tự với publishVersion,
 * restoreVersion) nên lần cắt bản chạy cùng lúc không xoá mất bản vừa ghim; trang đã lưu trữ thì NOT_FOUND.
 */
export async function pinVersion(tx: Tx, p: { pageId: string; n: number | null }): Promise<void> {
  const [page] = await tx.select({ id: appPage.id, archivedAt: appPage.archivedAt }).from(appPage).where(eq(appPage.id, p.pageId)).for('update')
  if (!page || page.archivedAt) throw new AppError('NOT_FOUND', 'Không tìm thấy trang.')
  let id: string | null = null
  if (p.n !== null) {
    const [v] = await tx.select({ id: appVersion.id }).from(appVersion).where(and(eq(appVersion.pageId, p.pageId), eq(appVersion.n, p.n)))
    if (!v) throw new AppError('NOT_FOUND', `Không tìm thấy bản ${p.n}.`)
    id = v.id
  }
  await tx.update(appPage).set({ pinnedVersionId: id, updatedAt: new Date() }).where(eq(appPage.id, p.pageId))
}

/** null khi không có khoá hoặc trang đã lưu trữ. Trả cả khi hết hạn: người gọi quyết 410. */
export async function pageForServe(db: Db, publicKey: string): Promise<null | { page: AppPageRow; version: AppVersionRow }> {
  const [page] = await db.select().from(appPage).where(and(eq(appPage.publicKey, publicKey), isNull(appPage.archivedAt)))
  const vid = page?.pinnedVersionId ?? page?.latestVersionId
  if (!page || !vid) return null
  const [version] = await db.select().from(appVersion).where(eq(appVersion.id, vid))
  return version ? { page, version } : null
}

export async function countView(db: Db, pageId: string): Promise<void> {
  await db.update(appPage).set({ viewCount: sql`${appPage.viewCount} + 1`, lastViewedAt: new Date() }).where(eq(appPage.id, pageId))
}

export interface AppPageListItem { page: AppPagePublic; botName: string; latestN: number }

export async function listPages(tx: Tx, spaceId: string, o: { botId?: string; q?: string; filter?: 'all' | 'public' | 'private' | 'expired' } = {}): Promise<AppPageListItem[]> {
  const now = new Date()
  const q = o.q?.trim()
  const filter = o.filter ?? 'all'
  const rows = await tx.select({ page: pageCols, botName: bot.name, latestN: sql<number>`coalesce(${appVersion.n}, 0)::int` })
    .from(appPage).innerJoin(bot, eq(bot.id, appPage.botId)).leftJoin(appVersion, eq(appVersion.id, appPage.latestVersionId))
    .where(and(
      eq(appPage.spaceId, spaceId), isNull(appPage.archivedAt),
      o.botId ? eq(appPage.botId, o.botId) : undefined,
      q ? sql`position(lower(${q}) in lower(${appPage.title})) > 0` : undefined,
      filter === 'public' ? and(isNotNull(appPage.publicKey), or(isNull(appPage.expiresAt), gt(appPage.expiresAt, now))) : undefined,
      filter === 'private' ? isNull(appPage.publicKey) : undefined,
      filter === 'expired' ? and(isNotNull(appPage.publicKey), isNotNull(appPage.expiresAt), lte(appPage.expiresAt, now)) : undefined,
    )).orderBy(desc(appPage.updatedAt), asc(appPage.id))
  return rows
}

export async function pageDetail(tx: Tx, pageId: string): Promise<null | { page: AppPagePublic; botName: string; versions: AppVersionRow[] }> {
  const [r] = await tx.select({ page: pageCols, botName: bot.name }).from(appPage).innerJoin(bot, eq(bot.id, appPage.botId)).where(eq(appPage.id, pageId))
  if (!r) return null
  const versions = await tx.select().from(appVersion).where(eq(appVersion.pageId, pageId)).orderBy(desc(appVersion.n)).limit(APP_LIMITS.keepVersions + 1)
  return { ...r, versions }
}
