import { json, startHttps } from './tls.ts'

export interface FakeDriveFile {
  id: string; name: string; mimeType: string; parents: string[]; version?: string; md5Checksum?: string; modifiedTime?: string
  size?: number; content?: string; webViewLink?: string; driveId?: string
  /** Thêm cho test: các mimeType xuất mà Drive giả từ chối bằng 400 (vd. `text/markdown` để thử đường lùi sang DOCX). */
  failExport?: string[]
}
export interface FakeDrive {
  url: string; ca: string
  calls: Array<{ path: string; query: Record<string, string>; auth: string | undefined }>
  set(files: FakeDriveFile[]): void
  requireToken(t: string | null): void
  pageSize(n: number): void
  close(): Promise<void>
}

const pick = (f: FakeDriveFile, fields: string[]): Record<string, unknown> => {
  const all: Record<string, unknown> = {
    id: f.id, name: f.name, mimeType: f.mimeType, driveId: f.driveId, parents: f.parents,
    // Drive thật trả size dạng chuỗi.
    size: f.size === undefined ? undefined : String(f.size), md5Checksum: f.md5Checksum, version: f.version, modifiedTime: f.modifiedTime, webViewLink: f.webViewLink,
  }
  return Object.fromEntries(fields.filter((k) => all[k] !== undefined).map((k) => [k, all[k]]))
}

/** Google Drive v3 giả: files.get (metadata hay alt=media), files.list (q `'<id>' in parents`, phân trang), files.export. */
export async function startFakeDrive(): Promise<FakeDrive> {
  let files: FakeDriveFile[] = []
  let token: string | null = null
  let page = 1000
  const calls: FakeDrive['calls'] = []
  const srv = await startHttps((origin) => (req, res) => {
    const u = new URL(req.url ?? '/', origin)
    const query = Object.fromEntries(u.searchParams)
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined
    calls.push({ path: u.pathname, query, auth })
    if (token !== null && auth !== `Bearer ${token}`) return json(res, 401, { error: { code: 401, message: 'Invalid Credentials' } })
    const notFound = () => json(res, 404, { error: { code: 404, message: 'File not found' } })
    if (u.pathname === '/drive/v3/files') {
      const m = /^'([^']+)' in parents/.exec(query.q ?? '')
      if (!m) return json(res, 400, { error: { code: 400, message: 'Invalid query' } })
      const all = files.filter((f) => f.parents.includes(m[1]!))
      const size = Math.min(page, Number(query.pageSize) || page)
      const from = Number(query.pageToken ?? 0)
      const inner = /files\(([^)]*)\)/.exec(query.fields ?? '')?.[1]?.split(',') ?? ['id', 'name', 'mimeType']
      const slice = all.slice(from, from + size)
      return json(res, 200, { ...(from + size < all.length ? { nextPageToken: String(from + size) } : {}), files: slice.map((f) => pick(f, inner)) })
    }
    const exp = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(u.pathname)
    if (exp) {
      const f = files.find((x) => x.id === decodeURIComponent(exp[1]!))
      if (!f) return notFound()
      if (f.failExport?.includes(query.mimeType ?? '')) return json(res, 400, { error: { code: 400, message: 'Export not supported' } })
      res.writeHead(200, { 'content-type': query.mimeType ?? 'application/octet-stream' }); return void res.end(f.content ?? '')
    }
    const get = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname)
    if (get) {
      const f = files.find((x) => x.id === decodeURIComponent(get[1]!))
      if (!f) return notFound()
      if (query.alt === 'media') { res.writeHead(200, { 'content-type': f.mimeType }); return void res.end(f.content ?? '') }
      return json(res, 200, pick(f, (query.fields ?? 'id,name,mimeType').split(',')))
    }
    notFound()
  })
  return {
    url: srv.url, ca: srv.ca, calls,
    set: (f) => { files = f },
    requireToken: (t) => { token = t },
    pageSize: (n) => { page = n },
    close: srv.close,
  }
}
