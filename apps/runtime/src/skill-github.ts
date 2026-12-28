import { normalizeSkillName, parseFrontmatter, SKILL_LIMITS } from '@aris/db'
import { HandError } from './computers/hub.ts'
import { httpsText, SearchSourceError, type SearchNet } from './web-search/net.ts'

/**
 * Lấy skill từ GitHub công khai: chỉ đọc chữ của một tệp SKILL.md, không chạy mã, không tải tệp khác.
 * Tải `raw.githubusercontent.com` qua bộ lọc mạng của runtime (https 443, chặn dải nội bộ, ghim IP, 30 giây, 1 MB).
 */
export interface GithubNet extends Omit<SearchNet, 'baseUrls' | 'budgetMs' | 'capMs'> {
  /** Chỉ test đặt: thay `https://raw.githubusercontent.com`. */
  rawBase?: string
}
export const GITHUB_NET: GithubNet = { timeoutMs: 30_000, maxBytes: 1_000_000 }
const RAW_BASE = 'https://raw.githubusercontent.com'

export const GITHUB_ERRORS = {
  url: 'Đường dẫn phải là thư mục hoặc tệp SKILL.md trên github.com',
  notFound: 'Không tìm thấy SKILL.md ở đường dẫn này',
  tooLarge: 'SKILL.md quá lớn (tối đa 1 MB)',
  network: 'Không tải được từ GitHub. Thử lại sau.',
} as const
export const GITHUB_TREE_NOTE = 'Chỉ lấy SKILL.md; các tệp khác trong thư mục được bỏ qua.'

export interface GithubRef { owner: string; repo: string; ref: string; path: string; kind: 'tree' | 'blob' }
export interface GithubSkill { name: string; description: string; body: string; sourceUrl: string; note?: string }

const SEG = /^[A-Za-z0-9._-]+$/
const hasControl = (p: string) => { for (let i = 0; i < p.length; i++) { const c = p.charCodeAt(i); if (c < 0x20 || c === 0x7f) return true } return false }

/** `https://github.com/<owner>/<repo>/(tree|blob)/<ref>/<path>`; `blob` phải là tệp SKILL.md. Sai khuôn thì null. */
export function parseGithubUrl(url: string): GithubRef | null {
  const raw = url.trim()
  let u: URL
  try { u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`) } catch { return null }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'github.com' || u.port || u.username || u.password) return null
  let parts: string[]
  try { parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent) } catch { return null }
  const [owner, repo, kind, ref, ...rest] = parts
  if (!owner || !repo || !ref || (kind !== 'tree' && kind !== 'blob')) return null
  if (!SEG.test(owner) || !SEG.test(repo) || /\s/.test(ref)) return null
  // Đoạn sau khi giải mã: không `.`/`..`, không `/` hay `\`, không ký tự điều khiển.
  if ([ref, ...rest].some((p) => p === '.' || p === '..' || /[/\\]/.test(p) || hasControl(p))) return null
  if (kind === 'blob' && rest.at(-1) !== 'SKILL.md') return null
  return { owner, repo, ref, path: rest.join('/'), kind }
}

/** Dạng chuẩn để lưu và hiện: `https://github.com/<owner>/<repo>/<kind>/<ref>[/<path>]`, mỗi đoạn được mã hoá; bỏ query, fragment. */
export function canonicalGithubUrl(g: GithubRef): string {
  return `https://github.com/${[g.owner, g.repo, g.kind, g.ref, ...(g.path ? g.path.split('/') : [])].map(encodeURIComponent).join('/')}`
}

/** Đường dẫn tới tệp SKILL.md thô; mỗi đoạn được mã hoá. */
function rawUrl(g: GithubRef, base: string): string {
  const file = g.kind === 'tree' ? [...(g.path ? g.path.split('/') : []), 'SKILL.md'] : g.path.split('/')
  return `${base.replace(/\/+$/, '')}/${[g.owner, g.repo, g.ref, ...file].map(encodeURIComponent).join('/')}`
}

/**
 * Giới hạn số lần tải GitHub chạy cùng lúc trong runtime (xem trước không có hạn mức theo người): quá `max` thì lần thêm nhận lỗi mạng ngay.
 */
export function githubCap(max: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0
  return async (fn) => {
    if (active >= max) throw new HandError('BAD_PARAMS', GITHUB_ERRORS.network)
    active++
    try { return await fn() } finally { active-- }
  }
}

export { normalizeSkillName, parseFrontmatter } from '@aris/db'

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Tải và bóc SKILL.md. Lỗi là HandError BAD_PARAMS có câu tiếng Việt cho người dùng. */
export async function fetchGithubSkill(url: string, net: GithubNet, signal: AbortSignal): Promise<GithubSkill> {
  const g = parseGithubUrl(url)
  if (!g) throw new HandError('BAD_PARAMS', GITHUB_ERRORS.url)
  let text: string
  try {
    // Chỉ theo chuyển hướng cùng origin; sang host khác thì httpsText từ chối.
    const r = await httpsText(rawUrl(g, net.rawBase ?? RAW_BASE), { maxRedirects: 3, headers: { accept: 'text/plain', 'user-agent': 'aris-skill-import/1.0' } }, net, signal)
    if (r.status === 404) throw new HandError('BAD_PARAMS', GITHUB_ERRORS.notFound)
    if (r.status < 200 || r.status >= 300) throw new HandError('BAD_PARAMS', GITHUB_ERRORS.network)
    text = r.text
  } catch (e) {
    if (e instanceof HandError) throw e
    if (e instanceof SearchSourceError && e.reason === 'too_large') throw new HandError('BAD_PARAMS', GITHUB_ERRORS.tooLarge)
    throw new HandError('BAD_PARAMS', GITHUB_ERRORS.network)
  }
  const fm = parseFrontmatter(text)
  const notes: string[] = []
  if (g.kind === 'tree') notes.push(GITHUB_TREE_NOTE)
  const dir = (g.kind === 'tree' ? g.path : g.path.split('/').slice(0, -1).join('/')).split('/').filter(Boolean).at(-1) ?? g.repo
  let name = fm.name ?? ''
  if (!name) {
    name = normalizeSkillName(dir) || 'skill-github'
    notes.push(`SKILL.md không có tên, đặt theo thư mục: "${name}".`)
  } else if (!NAME_RE.test(name) || name.length > SKILL_LIMITS.name) {
    const fixed = normalizeSkillName(name) || normalizeSkillName(dir) || 'skill-github'
    notes.push(`Tên "${name}" không hợp lệ, đã đổi thành "${fixed}".`)
    name = fixed
  }
  let description = fm.description ?? ''
  if (fm.multiline?.includes('description')) notes.push('Mô tả viết nhiều dòng trong SKILL.md chưa đọc được, hãy nhập mô tả.')
  if (description.length > SKILL_LIMITS.description) {
    description = description.slice(0, SKILL_LIMITS.description)
    notes.push(`Mô tả dài quá ${SKILL_LIMITS.description} ký tự, đã cắt bớt.`)
  }
  if (fm.body.length > SKILL_LIMITS.body) notes.push('Thân dài quá 20.000 ký tự, cần rút gọn trước khi lưu.')
  const sourceUrl = canonicalGithubUrl(g)
  return { name, description, body: fm.body, sourceUrl, ...(notes.length ? { note: notes.join(' ') } : {}) }
}
