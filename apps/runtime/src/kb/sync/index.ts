// NC6c: dựng lister theo loại đồng bộ và dò thử (probe) cho trang cấu hình. Probe chỉ liệt kê, không ghi DB.
import type { SourceNet } from '@aris/contracts/source-egress'
import { GITHUB_DEFAULT_EXTS, KB_SYNC_LIMITS, schema, type ClaimedSync, type Db, type DriveConfig, type GithubConfig, type KbSyncConfig, type KbSyncKind, type WebsiteConfig } from '@aris/db'
import { and, eq } from 'drizzle-orm'
import { forceRefresh, freshToken, type ConnectorNet } from '../../connectors/client.ts'
import { webFetch, WebFetchError, type WebFetchNet } from '../../web-fetch.ts'
import { driveFileInfo, driveLister, parseDriveLink } from './drive.ts'
import { githubDefaultBranch, githubLister, parseGithubRepoUrl } from './github.ts'
import { SyncError, type Lister } from './types.ts'
import { normalizeUrl, websiteLister, type PageFetch } from './website.ts'

export interface KbSyncNets { web: WebFetchNet; source: SourceNet; github?: { apiUrl?: string; rawUrl?: string }; connector: ConnectorNet; gapMs?: number }
type Ctx = { db: Db; master: Buffer; nets: KbSyncNets; /** Đồng hồ cho hạn giờ của lister website (test đè). */ now?: () => Date }
export type ListerOpts = { /** Hạn dừng dò (website). */ deadline?: Date }

const UA = 'ArisBot/1.0 (+knowledge-base)'

function pageFetch(nets: KbSyncNets): PageFetch {
  return async (url, signal) => {
    try {
      const r = await webFetch(url, { ...nets.web, maxBodyChars: 2_000_000, userAgent: UA }, signal)
      return r.body.kind === 'html' ? { status: r.statusCode, url: r.url, html: r.body.content } : { status: r.statusCode, url: r.url, text: r.body.content }
    } catch (e) {
      if (e instanceof WebFetchError && e.code === 'WEB_REDIRECT_BLOCKED') return { status: 0, url }
      // Giữ mã lỗi mạng để lister phân biệt (không phải HTML, quá lớn, chuyển hướng...).
      const code = e instanceof WebFetchError ? e.code : undefined
      throw Object.assign(new SyncError(e instanceof Error ? e.message : 'Không tải được trang', 'temporary'), code ? { code } : {})
    }
  }
}

function build(d: Ctx, s: Pick<ClaimedSync, 'kind' | 'config' | 'connectionId'>, token: string | null, o: { webMaxPages?: number; gapMs?: number; deadline?: Date } = {}): Lister {
  const { db, master, nets } = d
  if (s.kind === 'website') {
    const cfg = s.config as WebsiteConfig
    const now = d.now
    return websiteLister(o.webMaxPages ? { ...cfg, maxPages: Math.min(cfg.maxPages, o.webMaxPages) } : cfg,
      { fetch: pageFetch(nets), gapMs: o.gapMs ?? nets.gapMs, ...(o.deadline ? { deadline: o.deadline } : {}), ...(now ? { now: () => now().getTime() } : {}) })
  }
  if (s.kind === 'github') return githubLister(s.config as GithubConfig, token, { source: nets.source, ...nets.github })
  const connectionId = s.connectionId
  if (!connectionId) throw new SyncError('Cần nối lại Google Drive', 'auth')
  return driveLister(s.config as DriveConfig, {
    token: () => freshToken(db, master, nets.connector, connectionId),
    refresh: (r) => forceRefresh(db, master, nets.connector, connectionId, r),
    net: nets.connector,
  })
}

export function makeListerFor(d: Ctx): (s: Pick<ClaimedSync, 'kind' | 'config' | 'connectionId'>, token: string | null, o?: ListerOpts) => Promise<Lister> {
  return async (s, token, o) => build(d, s, token, { deadline: o?.deadline })
}

export type ProbeInput = { orgId: string; kind: KbSyncKind; link?: string; config?: Partial<KbSyncConfig>; connectionId?: string | null; token?: string | null }
export type ProbeResult = { ok: true; title: string; count: number; skipped: number; failed: number; note?: string; config: KbSyncConfig } | { ok: false; message: string }

/** Dò thử chỉ lấy ít trang, không nghỉ giữa các lần tải, để vừa hạn 60 giây của API. */
const PROBE_WEB_PAGES = 10
const trimSlash = (p: string) => p.replace(/^\/+|\/+$/g, '')
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(n)))

export async function probeSync(d: Ctx, p: ProbeInput): Promise<ProbeResult> {
  const c = (p.config ?? {}) as Record<string, unknown>
  try {
    let config: KbSyncConfig, title: string, connectionId: string | null = null
    const token = p.token ?? null
    if (p.kind === 'drive') {
      const fileId = p.link ? parseDriveLink(p.link) : null
      if (!fileId) return { ok: false, message: 'Link Drive không hợp lệ' }
      connectionId = p.connectionId ?? null
      if (!connectionId) return { ok: false, message: 'Chọn tài khoản Google Drive' }
      const [row] = await d.db.select({ id: schema.connection.id }).from(schema.connection).innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
        .where(and(eq(schema.connection.id, connectionId), eq(schema.connection.orgId, p.orgId), eq(schema.connector.orgId, p.orgId), eq(schema.connector.kind, 'google_drive')))
      if (!row) return { ok: false, message: 'Tài khoản Google Drive không dùng được' }
      const info = await driveFileInfo({
        token: () => freshToken(d.db, d.master, d.nets.connector, connectionId!),
        refresh: (r) => forceRefresh(d.db, d.master, d.nets.connector, connectionId!, r), net: d.nets.connector,
      }, fileId)
      config = { fileId, isFolder: info.isFolder, recursive: typeof c.recursive === 'boolean' ? c.recursive : true, name: info.name, ...(info.driveId ? { driveId: info.driveId } : {}) }
      title = info.name
    } else if (p.kind === 'github') {
      const ref = p.link ? parseGithubRepoUrl(p.link) : null
      if (!ref) return { ok: false, message: 'Link repo không hợp lệ' }
      const net = { source: d.nets.source, ...d.nets.github }
      const branch = (typeof c.branch === 'string' && c.branch) || ref.ref || await githubDefaultBranch(net, ref.owner, ref.repo, token)
      const path = trimSlash(typeof c.path === 'string' ? c.path : ref.path)
      const want = Array.isArray(c.exts) ? (c.exts as unknown[]).filter((e): e is string => typeof e === 'string' && (GITHUB_DEFAULT_EXTS as readonly string[]).includes(e)) : []
      config = { owner: ref.owner, repo: ref.repo, branch, path, exts: want.length ? want : [...GITHUB_DEFAULT_EXTS] }
      title = `${ref.owner}/${ref.repo}`
    } else {
      const startUrl = p.link ? normalizeUrl(p.link) : null
      if (!startUrl) return { ok: false, message: 'Địa chỉ không hợp lệ' }
      const mode = c.mode === 'sitemap' ? 'sitemap' : 'prefix'
      const prefix = typeof c.prefix === 'string' && c.prefix ? c.prefix : startUrl
      const maxPages = clamp(typeof c.maxPages === 'number' ? c.maxPages : KB_SYNC_LIMITS.webDefaultPages, 1, KB_SYNC_LIMITS.webMaxPages)
      config = { startUrl, mode, ...(typeof c.sitemapUrl === 'string' && c.sitemapUrl ? { sitemapUrl: c.sitemapUrl } : {}), prefix, maxPages }
      const u = new URL(startUrl)
      title = u.host + (u.pathname === '/' ? '' : u.pathname)
    }
    const lister = build(d, { kind: p.kind, config, connectionId }, token, p.kind === 'website' ? { webMaxPages: PROBE_WEB_PAGES, gapMs: 0 } : {})
    const l = await lister.list()
    return { ok: true, title, count: l.items.length, skipped: l.skipped, failed: l.failed.length, ...(l.note ? { note: l.note } : {}), config }
  } catch (e) {
    if (e instanceof SyncError) return { ok: false, message: e.message }
    console.warn(`[kho] dò thử đồng bộ lỗi: ${(e as Error).name}`)
    return { ok: false, message: 'Không dò được nguồn, thử lại sau.' }
  }
}
