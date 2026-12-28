import { sourceFetch, SourceEgressError, type SourceNet, type SourceResponse } from '@aris/contracts/source-egress'
import { KB_SYNC_LIMITS, type GithubConfig } from '@aris/db'
import { SyncError, type Downloaded, type Listing, type Lister, type RemoteItem } from './types.ts'

export interface GithubSyncNet { source: SourceNet; apiUrl?: string; rawUrl?: string }

const API_URL = 'https://api.github.com'
const RAW_URL = 'https://raw.githubusercontent.com'
const TREE_MAX_BYTES = 20 * 1024 * 1024
const SEG = /^[A-Za-z0-9._-]+$/
const TOO_BIG = 'Tệp lớn hơn 10 MB, bỏ qua.'

const hasCtl = (s: string) => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 0x20 || c === 0x7f) return true } return false }

/** `github.com/<o>/<r>`, `…/<r>.git`, `…/tree/<ref>/<thư mục>`; sai khuôn hay có `..`, `%2e`, `\`, ký tự điều khiển thì null. */
export function parseGithubRepoUrl(raw: string): { owner: string; repo: string; ref: string | null; path: string } | null {
  const t = raw.trim()
  if (/%2e/i.test(t) || t.includes('\\') || hasCtl(t)) return null
  if (/(^|\/)\.\.?(\/|$)/.test(t.split(/[?#]/)[0]!)) return null
  let u: URL
  try { u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`) } catch { return null }
  if (u.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(u.hostname.toLowerCase()) || u.port || u.username || u.password) return null
  let parts: string[]
  try { parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent) } catch { return null }
  const [owner, repoRaw, kind, ref, ...rest] = parts
  const repo = repoRaw?.replace(/\.git$/, '')
  if (!owner || !repo || !SEG.test(owner) || !SEG.test(repo) || /^\.+$/.test(owner) || /^\.+$/.test(repo)) return null
  const tail = ref === undefined ? [] : [ref, ...rest].join('/').split('/')
  if (tail.some((s) => s === '' || s === '.' || s === '..' || hasCtl(s) || s.includes('\\'))) return null
  if (kind === undefined) return { owner, repo, ref: null, path: '' }
  if (kind === 'tree' && ref && !/\s/.test(ref)) return { owner, repo, ref, path: rest.join('/') }
  return null
}

const MIME: Record<string, string> = {
  md: 'text/markdown', mdx: 'text/markdown', txt: 'text/plain', csv: 'text/csv', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
const extOf = (p: string) => { const n = p.slice(p.lastIndexOf('/') + 1); const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : '' }
const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/')
const trimSlash = (s: string) => s.replace(/\/+$/, '')

function raise(kind: 'auth' | 'gone' | 'temporary' | 'invalid', msg: string): never { throw new SyncError(msg, kind) }

/** Gọi qua sourceFetch; lỗi mạng và chặn địa chỉ thành `temporary`. Thông điệp không bao giờ chứa token. */
async function call(url: string, headers: Record<string, string>, token: string | null, maxBytes: number, net: SourceNet, signal: AbortSignal | undefined, apiOrigin: string | null): Promise<SourceResponse> {
  if (signal?.aborted) raise('temporary', 'Đã huỷ')
  let r: SourceResponse
  try {
    r = await sourceFetch(url, { headers: token ? { ...headers, authorization: `Bearer ${token}` } : headers, maxBytes, secretHeaders: token ? ['authorization'] : [] }, net)
  } catch (e) {
    if (signal?.aborted) raise('temporary', 'Đã huỷ')
    raise('temporary', e instanceof SourceEgressError ? e.message : 'Không gọi được GitHub')
  }
  if (token && apiOrigin !== null) {
    let host: string | null = null
    try { host = new URL(r.url).host } catch { /* host null */ }
    if (host !== apiOrigin) raise('temporary', 'GitHub chuyển hướng lạ')
  }
  return r
}

/** Đổi mã trạng thái lỗi thành SyncError; 2xx trả về. */
function check(r: SourceResponse, token: string | null): void {
  const s = r.status
  if (s >= 200 && s < 300) return
  const limited = (s === 403 || s === 429) && (r.headers['x-ratelimit-remaining'] === '0' || r.headers['retry-after'] !== undefined)
  if (limited || s === 429) raise('temporary', 'GitHub đang giới hạn, thử lại sau')
  if (s === 401 || (s === 403 && token)) raise('auth', 'Token GitHub không còn dùng được')
  if (s === 404) raise('gone', 'Không tìm thấy repo hoặc nhánh')
  if (s >= 500 || s === 403 || s === 408) raise('temporary', `GitHub trả lỗi (${s})`)
  raise('invalid', `GitHub từ chối yêu cầu (${s})`)
}

const apiHeaders = (accept: string) => ({ accept, 'x-github-api-version': '2022-11-28' })

export async function githubDefaultBranch(net: GithubSyncNet, owner: string, repo: string, token: string | null): Promise<string> {
  const api = trimSlash(net.apiUrl ?? API_URL)
  const r = await call(`${api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, apiHeaders('application/vnd.github+json'), token, 1_000_000, net.source, undefined, new URL(api).host)
  check(r, token)
  try {
    const b = (JSON.parse(r.body.toString('utf8')) as { default_branch?: unknown }).default_branch
    if (typeof b === 'string' && b) return b
  } catch { /* rơi xuống lỗi */ }
  return raise('temporary', 'GitHub trả dữ liệu lạ')
}

export function githubLister(cfg: GithubConfig, token: string | null, net: GithubSyncNet): Lister {
  const api = trimSlash(net.apiUrl ?? API_URL)
  const raw = trimSlash(net.rawUrl ?? RAW_URL)
  const apiHost = new URL(api).host
  const base = `${api}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`
  const dir = cfg.path.replace(/^\/+|\/+$/g, '')
  const exts = new Set(cfg.exts.map((e) => e.toLowerCase().replace(/^\./, '')))
  const listed = new Set<string>()

  async function list(signal?: AbortSignal): Promise<Listing> {
    listed.clear()
    const r = await call(`${base}/git/trees/${enc(cfg.branch)}?recursive=1`, apiHeaders('application/vnd.github+json'), token, TREE_MAX_BYTES, net.source, signal, apiHost)
    check(r, token)
    if (r.truncated) raise('temporary', 'Danh sách tệp của GitHub quá lớn')
    let body: { truncated?: unknown; tree?: unknown }
    try { body = JSON.parse(r.body.toString('utf8')) } catch { return raise('temporary', 'GitHub trả dữ liệu lạ') }
    if (!Array.isArray(body.tree)) raise('temporary', 'GitHub trả dữ liệu lạ')
    const out: Listing = { items: [], complete: true, skipped: 0, failed: [] }
    if (body.truncated === true) { out.complete = false; out.note = 'Repo quá lớn, chọn thư mục hẹp hơn' }

    const entries = (body.tree as Array<{ path?: unknown; type?: unknown; sha?: unknown; size?: unknown }>)
      .filter((e) => e.type === 'blob' && typeof e.path === 'string' && typeof e.sha === 'string')
      .filter((e) => dir === '' || (e.path as string).startsWith(`${dir}/`))
      .filter((e) => exts.has(extOf(e.path as string)))
      .sort((a, b) => ((a.path as string) < (b.path as string) ? -1 : (a.path as string) > (b.path as string) ? 1 : 0))
    const ok: RemoteItem[] = []
    for (const e of entries) {
      const path = e.path as string
      const size = typeof e.size === 'number' ? e.size : null
      if (size !== null && size > KB_SYNC_LIMITS.fileBytes) { out.failed.push({ title: path, reason: TOO_BIG, externalId: path }); continue }
      ok.push({
        externalId: path, version: e.sha as string, title: path.slice(path.lastIndexOf('/') + 1), path,
        url: `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/blob/${enc(cfg.branch)}/${enc(path)}`,
        mime: MIME[extOf(path)] ?? 'application/octet-stream', size,
      })
    }
    if (ok.length > KB_SYNC_LIMITS.items) {
      out.complete = false
      out.note = `Nguồn có hơn ${KB_SYNC_LIMITS.items} tệp, chỉ lấy ${KB_SYNC_LIMITS.items}`
    }
    out.items = ok.slice(0, KB_SYNC_LIMITS.items)
    for (const i of out.items) listed.add(i.externalId)
    return out
  }

  async function download(item: RemoteItem, signal?: AbortSignal): Promise<Downloaded> {
    if (!listed.has(item.externalId)) raise('invalid', 'Tệp chưa được dò trong lần này')
    const r = token
      ? await call(`${base}/contents/${enc(item.path)}?ref=${encodeURIComponent(cfg.branch)}`, apiHeaders('application/vnd.github.raw'), token, KB_SYNC_LIMITS.fileBytes, net.source, signal, apiHost)
      : await call(`${raw}/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/${enc(cfg.branch)}/${enc(item.path)}`, {}, null, KB_SYNC_LIMITS.fileBytes, net.source, signal, null)
    check(r, token)
    if (r.truncated) raise('invalid', TOO_BIG)
    return { data: r.body, mime: item.mime }
  }

  return { list, download }
}
