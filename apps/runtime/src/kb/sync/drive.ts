import { KB_SYNC_LIMITS, type DriveConfig } from '@aris/db'
import { ConnectorError, type ConnectorNet } from '../../connectors/client.ts'
import { safeFetch, type SafeResponse } from '../../secrets/egress.ts'
import { SyncError, type Downloaded, type Listing, type Lister, type RemoteItem } from './types.ts'

export interface DriveSyncDeps { token(): Promise<string>; refresh(rejected: string): Promise<string>; net: ConnectorNet }

const API_URL = 'https://www.googleapis.com'
const FOLDER = 'application/vnd.google-apps.folder'
const TOO_BIG = 'Tệp lớn hơn 10 MB, bỏ qua.'
const ID = /^[A-Za-z0-9_-]{10,}$/
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
/** Tệp của Google: mimeType → loại xuất. */
const EXPORT: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/markdown',
  'application/vnd.google-apps.spreadsheet': XLSX,
  'application/vnd.google-apps.presentation': PPTX,
}
/** Tệp thường tải thẳng được. */
const PLAIN = new Set(['application/pdf', DOCX, XLSX, PPTX, 'text/plain', 'text/markdown', 'text/csv'])
const BY_EXT: Record<string, string> = { pdf: 'application/pdf', docx: DOCX, xlsx: XLSX, pptx: PPTX, txt: 'text/plain', md: 'text/markdown', csv: 'text/csv' }
const LIST_FIELDS = 'nextPageToken,files(id,name,mimeType,size,md5Checksum,version,modifiedTime,webViewLink)'
const ITEM_FIELDS = 'id,name,mimeType,size,md5Checksum,version,modifiedTime,webViewLink'
const LIST_MAX_BYTES = 5 * 1024 * 1024

const raise = (kind: 'auth' | 'gone' | 'temporary' | 'invalid', msg: string): never => { throw new SyncError(msg, kind) }

/** Id của tệp hay thư mục từ link Drive/Docs hoặc id trần; không nhận ra thì null. */
export function parseDriveLink(raw: string): string | null {
  const t = raw.trim()
  if (ID.test(t)) return t
  let u: URL
  try { u = new URL(t) } catch { return null }
  if (u.protocol !== 'https:' || u.username || u.password) return null
  const host = u.hostname.toLowerCase()
  let id: string | undefined
  if (host === 'drive.google.com') {
    id = /^\/drive\/(?:u\/\d+\/)?folders\/([^/]+)/.exec(u.pathname)?.[1] ?? /^\/file\/d\/([^/]+)/.exec(u.pathname)?.[1] ?? u.searchParams.get('id') ?? undefined
  } else if (host === 'docs.google.com') {
    id = /^\/(?:document|spreadsheets|presentation)\/d\/([^/]+)/.exec(u.pathname)?.[1]
  }
  return id !== undefined && ID.test(id) ? id : null
}

interface DriveFile { id?: unknown; name?: unknown; mimeType?: unknown; size?: unknown; md5Checksum?: unknown; version?: unknown; modifiedTime?: unknown; webViewLink?: unknown; driveId?: unknown }
const s = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** Gọi Drive: Bearer, 401 thì làm mới token và thử lại đúng một lần. Lỗi mạng thành `temporary`; thông điệp không chứa token. */
function api(d: DriveSyncDeps) {
  const base = (d.net.google?.driveApiUrl ?? API_URL).replace(/\/+$/, '')
  let token: string | null = null
  const reauth = (e: unknown): never => {
    if (e instanceof ConnectorError && e.code === 'NEEDS_REAUTH') return raise('auth', 'Cần nối lại Google Drive')
    return raise('temporary', 'Không lấy được token Google Drive')
  }
  const once = async (path: string, params: Record<string, string>, maxBytes: number): Promise<SafeResponse> => {
    if (token === null) { try { token = await d.token() } catch (e) { return reauth(e) } }
    try {
      return await safeFetch(`${base}/drive/v3/${path}?${new URLSearchParams(params).toString()}`, { headers: { authorization: `Bearer ${token}` }, binary: true }, { ...d.net, timeoutMs: 30_000, maxBytes })
    } catch { return raise('temporary', 'Không gọi được Google Drive') }
  }
  return async (path: string, params: Record<string, string>, maxBytes: number, signal?: AbortSignal): Promise<SafeResponse> => {
    if (signal?.aborted) raise('temporary', 'Đã huỷ')
    let r = await once(path, params, maxBytes)
    if (r.status === 401) {
      const rejected = token!
      try { token = await d.refresh(rejected) } catch (e) { reauth(e) }
      if (signal?.aborted) raise('temporary', 'Đã huỷ')
      r = await once(path, params, maxBytes)
      if (r.status === 401) raise('auth', 'Cần nối lại Google Drive')
    }
    return r
  }
}
type Call = ReturnType<typeof api>

const jsonOf = (r: SafeResponse): unknown => { try { return JSON.parse(r.body) } catch { return raise('temporary', 'Google Drive trả dữ liệu lạ') } }
/** Lỗi khi dò hay tải: tạm thời cho giới hạn, 5xx, mất quyền/tệp giữa chừng (lần sau dò lại); còn lại là yêu cầu bị từ chối. */
function failStatus(status: number): never {
  if (status === 429 || status >= 500 || status === 408 || status === 403 || status === 404) return raise('temporary', `Google Drive trả lỗi (${status})`)
  return raise('invalid', `Google Drive từ chối yêu cầu (${status})`)
}
const GONE = 'Không mở được thư mục trên Drive (đã xoá hoặc không còn quyền)'

async function getInfo(call: Call, fileId: string, fields: string, signal?: AbortSignal): Promise<DriveFile> {
  const r = await call(`files/${encodeURIComponent(fileId)}`, { supportsAllDrives: 'true', fields }, 1_000_000, signal)
  if (r.status === 404 || r.status === 403) raise('gone', GONE)
  if (r.status < 200 || r.status >= 300) failStatus(r.status)
  const f = jsonOf(r)
  if (!f || typeof f !== 'object') raise('temporary', 'Google Drive trả dữ liệu lạ')
  return f as DriveFile
}

export async function driveFileInfo(d: DriveSyncDeps, fileId: string): Promise<{ id: string; name: string; isFolder: boolean; driveId?: string }> {
  const f = await getInfo(api(d), fileId, 'id,name,mimeType,driveId')
  const driveId = s(f.driveId)
  return { id: s(f.id) ?? fileId, name: s(f.name) ?? fileId, isFolder: f.mimeType === FOLDER, ...(driveId ? { driveId } : {}) }
}

const extOf = (n: string) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : '' }
/** Loại của tệp thường (theo mimeType, hay đuôi tên khi là octet-stream); không hỗ trợ thì null. */
function plainMime(mime: string, name: string): string | null {
  if (PLAIN.has(mime)) return mime
  if (mime === 'application/octet-stream') return BY_EXT[extOf(name)] ?? null
  return null
}

export function driveLister(cfg: DriveConfig, d: DriveSyncDeps): Lister {
  const call = api(d)
  /** Mục đã dò ở lần list() gần nhất: cách tải. */
  const listed = new Map<string, { exportAs: string | null }>()

  /** Chuyển một tệp thành mục; trả 'skip' nếu loại không hỗ trợ, null (và ghi failed) nếu quá lớn. */
  function toItem(f: DriveFile, path: string, out: Listing, how: Map<string, { exportAs: string | null }>): RemoteItem | 'skip' | null {
    const id = s(f.id), name = s(f.name), mime = s(f.mimeType)
    if (!id || !name || !mime) return 'skip'
    const exportAs = EXPORT[mime] ?? null
    const itemMime = exportAs ?? plainMime(mime, name)
    if (itemMime === null) return 'skip'
    const sizeN = f.size === undefined ? NaN : Number(f.size)
    const size = Number.isFinite(sizeN) ? sizeN : null
    if (exportAs === null && size !== null && size > KB_SYNC_LIMITS.fileBytes) { out.failed.push({ title: name, reason: TOO_BIG, externalId: id }); return null }
    how.set(id, { exportAs })
    return { externalId: id, version: s(f.version) ?? s(f.md5Checksum) ?? s(f.modifiedTime) ?? '', title: name, path, url: s(f.webViewLink) ?? `https://drive.google.com/file/d/${id}/view`, mime: itemMime, size }
  }

  async function list(signal?: AbortSignal): Promise<Listing> {
    const out: Listing = { items: [], complete: true, skipped: 0, failed: [] }
    const how = new Map<string, { exportAs: string | null }>()
    const found: RemoteItem[] = []
    if (!cfg.isFolder) {
      const f = await getInfo(call, cfg.fileId, ITEM_FIELDS, signal)
      if (f.mimeType === FOLDER) raise('invalid', 'Đây là thư mục, không phải tệp')
      const it = toItem(f, s(f.name) ?? cfg.name, out, how)
      if (it === 'skip') out.skipped++
      else if (it) found.push(it)
    } else {
      // Kiểm thư mục còn mở được trước: thư mục bị xoá hay mất quyền không được ra danh sách rỗng "đủ".
      const rootInfo = await getInfo(call, cfg.fileId, 'id,name,mimeType,driveId', signal)
      if (rootInfo.mimeType !== FOLDER) raise('invalid', 'Đây không phải thư mục')
      const seen = new Set<string>([cfg.fileId])
      const seenFile = new Set<string>()
      let level: Array<{ id: string; prefix: string }> = [{ id: cfg.fileId, prefix: '' }]
      for (let depth = 1; level.length > 0; depth++) {
        const next: Array<{ id: string; prefix: string }> = []
        for (const dir of level) {
          let pageToken: string | undefined
          do {
            const r = await call('files', {
              q: `'${dir.id}' in parents and trashed = false`, supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', pageSize: '1000', fields: LIST_FIELDS,
              ...(pageToken ? { pageToken } : {}),
            }, LIST_MAX_BYTES, signal)
            if (r.truncated) raise('temporary', 'Danh sách tệp của Drive quá lớn')
            if (r.status < 200 || r.status >= 300) failStatus(r.status)
            const body = (jsonOf(r) ?? raise('temporary', 'Google Drive trả dữ liệu lạ')) as { files?: unknown; nextPageToken?: unknown }
            if (!Array.isArray(body.files)) raise('temporary', 'Google Drive trả dữ liệu lạ')
            for (const f of body.files as DriveFile[]) {
              const id = s(f.id), name = s(f.name)
              if (!id || !name) { out.skipped++; continue }
              if (f.mimeType === FOLDER) {
                if (!cfg.recursive || seen.has(id)) continue
                seen.add(id)
                if (depth >= KB_SYNC_LIMITS.driveDepth) { out.complete = false; out.note = 'Thư mục lồng quá sâu, chỉ lấy tới 10 cấp'; continue }
                next.push({ id, prefix: `${dir.prefix}${name}/` })
                continue
              }
              if (seenFile.has(id)) continue
              seenFile.add(id)
              const it = toItem(f, `${dir.prefix}${name}`, out, how)
              if (it === 'skip') out.skipped++
              else if (it) found.push(it)
            }
            pageToken = s(body.nextPageToken)
          } while (pageToken)
        }
        level = next
      }
    }
    found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    if (found.length > KB_SYNC_LIMITS.items) {
      out.complete = false
      out.note = `Nguồn có hơn ${KB_SYNC_LIMITS.items} tệp, chỉ lấy ${KB_SYNC_LIMITS.items}`
    }
    out.items = found.slice(0, KB_SYNC_LIMITS.items)
    listed.clear()
    for (const i of out.items) listed.set(i.externalId, how.get(i.externalId)!)
    return out
  }

  async function download(item: RemoteItem, signal?: AbortSignal): Promise<Downloaded> {
    const how = listed.get(item.externalId)
    if (!how) raise('invalid', 'Tệp chưa được dò trong lần này')
    const id = encodeURIComponent(item.externalId)
    const max = KB_SYNC_LIMITS.fileBytes + 1
    let mime = item.mime
    let r: SafeResponse
    if (how!.exportAs === null) {
      r = await call(`files/${id}`, { alt: 'media', supportsAllDrives: 'true' }, max, signal)
    } else {
      r = await call(`files/${id}/export`, { mimeType: how!.exportAs }, max, signal)
      // Docs không xuất được Markdown (tài liệu quá phức tạp hay bị hạn chế): lùi sang DOCX.
      if (how!.exportAs === 'text/markdown' && (r.status === 400 || r.status === 403)) {
        mime = DOCX
        r = await call(`files/${id}/export`, { mimeType: DOCX }, max, signal)
      }
    }
    if (r.status === 403 || r.status === 400) raise('invalid', `Google Drive không cho tải tệp này (${r.status})`)
    if (r.status < 200 || r.status >= 300) failStatus(r.status)
    if (r.truncated) raise('invalid', TOO_BIG)
    return { data: r.bytes ?? Buffer.from(r.body, 'utf8'), mime }
  }

  return { list, download }
}
