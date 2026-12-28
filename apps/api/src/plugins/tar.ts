import { gunzipSync } from 'node:zlib'

/** Giới hạn tarball (spec Phần 4): 20 MB nén, 50 MB giải nén, 2.000 mục. */
export const TAR_LIMITS = { gz: 20 * 1024 * 1024, raw: 50 * 1024 * 1024, files: 2000 }
export const TAR_MSG = {
  gzTooBig: 'Repo quá lớn (tối đa 20 MB nén)', rawTooBig: 'Repo quá lớn khi giải nén (tối đa 50 MB)', tooMany: 'Repo có quá 2.000 tệp',
  bad: 'Tệp nén của repo bị hỏng', unsafe: 'Repo có đường dẫn không an toàn',
} as const
export class TarError extends Error {}
export interface TarEntry { path: string; type: 'file' | 'dir' | 'symlink' | 'other'; size: number; data?: Buffer }

const READABLE = /\.(md|json)$/i
const cstr = (b: Buffer) => { const i = b.indexOf(0); return (i < 0 ? b : b.subarray(0, i)).toString('utf8') }

/** Bản ghi pax: "<độ dài> <khoá>=<giá trị>\n". */
function paxOf(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let off = 0
  while (off < buf.length) {
    const sp = buf.indexOf(0x20, off)
    if (sp < 0) break
    const len = Number(buf.subarray(off, sp).toString())
    if (!Number.isInteger(len) || len <= 0 || off + len > buf.length) break
    const rec = buf.subarray(sp + 1, off + len - 1).toString('utf8')
    const eq = rec.indexOf('=')
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1)
    off += len
  }
  return out
}

/** Đọc .tar.gz trong bộ nhớ, không ghi đĩa, không theo symlink. Chỉ giữ thân của tệp .md và .json. */
export function readTarGz(gz: Buffer, limits = TAR_LIMITS): TarEntry[] {
  if (gz.length > limits.gz) throw new TarError(TAR_MSG.gzTooBig)
  let raw: Buffer
  try { raw = gunzipSync(gz, { maxOutputLength: limits.raw }) } catch (e) {
    if (e instanceof RangeError || (e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new TarError(TAR_MSG.rawTooBig)
    throw new TarError(TAR_MSG.bad)
  }
  const out: TarEntry[] = []
  let off = 0, count = 0, longName: string | null = null, paxPath: string | null = null
  while (off + 512 <= raw.length) {
    const h = raw.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    const size = parseInt(cstr(h.subarray(124, 136)).trim() || '0', 8)
    if (!Number.isInteger(size) || size < 0) throw new TarError(TAR_MSG.bad)
    const flag = h[156] === 0 ? '0' : String.fromCharCode(h[156]!)
    const start = off + 512, end = start + size
    if (end > raw.length) throw new TarError(TAR_MSG.bad)
    const data = raw.subarray(start, end)
    off = start + Math.ceil(size / 512) * 512
    if (flag === 'L') { longName = cstr(data); continue }
    if (flag === 'x') { paxPath = paxOf(data).path ?? null; continue }
    if (flag === 'g') continue
    const name = cstr(h.subarray(0, 100)), prefix = cstr(h.subarray(345, 500))
    const path = paxPath ?? longName ?? (prefix ? `${prefix}/${name}` : name)
    paxPath = null; longName = null
    const type = flag === '0' || flag === '7' ? 'file' : flag === '5' ? 'dir' : flag === '1' || flag === '2' ? 'symlink' : 'other'
    // Giới hạn 2.000 tính trên tệp (mọi mục không phải thư mục); thư mục vẫn bị chặn gián tiếp bởi giới hạn 50 MB (mỗi mục ít nhất 512 byte).
    if (type !== 'dir' && ++count > limits.files) throw new TarError(TAR_MSG.tooMany)
    out.push({ path, type, size, ...(type === 'file' && READABLE.test(path) ? { data: Buffer.from(data) } : {}) })
  }
  return out
}

/** Có ký tự điều khiển (U+0000–U+001F, U+007F). */
export const hasCtl = (s: string) => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < 0x20 || c === 0x7f) return true } return false }
/** Đường dẫn an toàn: không tuyệt đối, không đoạn `.`/`..`/rỗng, không `\`, không ký tự điều khiển. */
const unsafe = (p: string) => p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || hasCtl(p) || p.split('/').some((s) => s === '..' || s === '.' || s === '')

/**
 * Tệp đọc được (.md, .json) theo đường dẫn tính từ gốc repo (bỏ thư mục `<owner>-<repo>-<sha>/` của GitHub).
 * Một đường dẫn không an toàn, hay một mục nằm ngoài thư mục gốc chung, là từ chối cả repo.
 */
export function filesFromTar(entries: TarEntry[]): { files: Map<string, string>; others: string[]; symlinks: string[] } {
  const files = new Map<string, string>(), others: string[] = [], symlinks: string[] = []
  let top: string | null = null
  for (const e of entries) {
    const clean = e.path.replace(/\/+$/, '')
    if (unsafe(clean)) throw new TarError(TAR_MSG.unsafe)
    const [head, ...tail] = clean.split('/')
    if (top === null) top = head!
    else if (head !== top) throw new TarError(TAR_MSG.unsafe)
    const rel = tail.join('/')
    if (!rel || e.type === 'dir') continue
    if (e.type === 'symlink') { symlinks.push(rel); continue }
    if (e.type === 'file' && e.data) files.set(rel, e.data.toString('utf8'))
    else others.push(rel)
  }
  return { files, others: others.sort(), symlinks: symlinks.sort() }
}
