import { sourceFetch, SourceEgressError, type SourceNet } from '@aris/contracts/source-egress'
import { hasCtl as ctl, TAR_LIMITS } from './tar.ts'

export interface PluginRef { owner: string; repo: string; ref: string | null; subdir: string; sha: string | null }
export interface GithubClient { apiUrl: string; codeloadUrl: string; /** GITHUB_TOKEN (biến môi trường) để nâng giới hạn; không bao giờ log. */ token?: string; net: SourceNet }
export const GITHUB_MSG = {
  url: 'Dán đường dẫn repo GitHub công khai, ví dụ https://github.com/an-phat/ban-hang-b2b',
  rateLimited: 'GitHub đang giới hạn, thử lại sau',
  notFound: 'Không tìm thấy repo công khai hay nhánh này trên GitHub',
  network: 'Không gọi được GitHub. Thử lại sau.',
  tooLarge: 'Repo quá lớn (tối đa 20 MB nén)',
} as const
/** Lỗi lấy plugin: thông điệp là câu tiếng Việt cho người dùng. */
export class PluginSourceError extends Error {}

const SEG = /^[A-Za-z0-9._-]+$/
const SHA = /^[0-9a-f]{40}$/

/** `github.com/<owner>/<repo>`, `…/tree/<ref>/<thư mục>`, `…/commit/<sha>`; sai khuôn thì null. */
export function parsePluginUrl(raw: string): PluginRef | null {
  const t = raw.trim()
  // URL tự gộp đoạn `.`/`..` (cả dạng `%2e`, `\` thay `/`, và bỏ tab/xuống dòng giữa chuỗi): từ chối các dạng đó trên chuỗi gốc trước khi phân tích.
  if (/%2e/i.test(t) || t.includes('\\') || ctl(t)) return null
  if (/(^|\/)\.\.?(\/|$)/.test(t.split(/[?#]/)[0]!)) return null
  let u: URL
  try { u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`) } catch { return null }
  if (u.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(u.hostname.toLowerCase()) || u.port || u.username || u.password) return null
  let parts: string[]
  try { parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent) } catch { return null }
  const [owner, repoRaw, kind, ref, ...rest] = parts
  const repo = repoRaw?.replace(/\.git$/, '')
  if (!owner || !repo || !SEG.test(owner) || !SEG.test(repo) || /^\.+$/.test(owner) || /^\.+$/.test(repo)) return null
  // Sau giải mã, một đoạn có thể chứa `/` (`%2F`): tách lại rồi mới kiểm `.`/`..`/rỗng.
  const tail = ref === undefined ? [] : [ref, ...rest].join('/').split('/')
  if (tail.some((s) => s === '' || s === '.' || s === '..' || ctl(s) || s.includes('\\'))) return null
  if (kind === undefined) return { owner, repo, ref: null, subdir: '', sha: null }
  if (kind === 'commit' && ref && SHA.test(ref) && !rest.length) return { owner, repo, ref: null, subdir: '', sha: ref }
  if (kind === 'tree' && ref && !/\s/.test(ref)) return { owner, repo, ref, subdir: rest.join('/'), sha: null }
  return null
}

/** 429, hay 403 kèm `retry-after` hoặc `x-ratelimit-remaining: 0`: GitHub đang giới hạn. */
const limited = (r: { status: number; headers: Record<string, string> }) =>
  r.status === 429 || (r.status === 403 && (r.headers['retry-after'] !== undefined || r.headers['x-ratelimit-remaining'] === '0'))

export const repoUrlOf = (r: Pick<PluginRef, 'owner' | 'repo'>) => `https://github.com/${r.owner}/${r.repo}`

async function api(gh: GithubClient, path: string): Promise<Record<string, unknown>> {
  let r: Awaited<ReturnType<typeof sourceFetch>>
  try {
    r = await sourceFetch(`${gh.apiUrl.replace(/\/+$/, '')}${path}`, {
      maxBytes: 1_000_000,
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(gh.token ? { authorization: `Bearer ${gh.token}` } : {}) },
    }, gh.net)
  } catch (e) { throw new PluginSourceError(e instanceof SourceEgressError && e.code.startsWith('DENIED') ? e.message : GITHUB_MSG.network) }
  if (limited(r)) throw new PluginSourceError(GITHUB_MSG.rateLimited)
  if (r.status === 404 || r.status === 422) throw new PluginSourceError(GITHUB_MSG.notFound)
  if (r.status !== 200 || r.truncated) throw new PluginSourceError(GITHUB_MSG.network)
  try { return JSON.parse(r.body.toString('utf8')) as Record<string, unknown> } catch { throw new PluginSourceError(GITHUB_MSG.network) }
}

/** Chốt commit: sha người dán (kiểm có thật), hoặc commit mới nhất của ref (thiếu ref thì nhánh mặc định). */
export async function resolveCommit(gh: GithubClient, r: PluginRef): Promise<{ sha: string; ref: string }> {
  const base = `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`
  const ref = r.sha ?? r.ref ?? String((await api(gh, base)).default_branch ?? '')
  if (!ref) throw new PluginSourceError(GITHUB_MSG.notFound)
  const c = await api(gh, `${base}/commits/${encodeURIComponent(ref)}`)
  const sha = String(c.sha ?? '')
  if (!SHA.test(sha)) throw new PluginSourceError(GITHUB_MSG.notFound)
  return { sha, ref }
}

/** Tarball đúng commit qua codeload (không có chuyển hướng khác origin); quá 20 MB nén thì từ chối. */
export async function downloadTarball(gh: GithubClient, p: { owner: string; repo: string; sha: string }): Promise<Buffer> {
  if (!SHA.test(p.sha)) throw new PluginSourceError(GITHUB_MSG.notFound)
  let r: Awaited<ReturnType<typeof sourceFetch>>
  try {
    r = await sourceFetch(`${gh.codeloadUrl.replace(/\/+$/, '')}/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.repo)}/tar.gz/${p.sha}`, { maxBytes: TAR_LIMITS.gz + 1, timeoutMs: 60_000 }, gh.net)
  } catch (e) { throw new PluginSourceError(e instanceof SourceEgressError && e.code.startsWith('DENIED') ? e.message : GITHUB_MSG.network) }
  if (limited(r)) throw new PluginSourceError(GITHUB_MSG.rateLimited)
  if (r.truncated) throw new PluginSourceError(GITHUB_MSG.tooLarge)
  if (r.status === 404) throw new PluginSourceError(GITHUB_MSG.notFound)
  if (r.status !== 200) throw new PluginSourceError(GITHUB_MSG.network)
  return r.body
}
