import { SKILL_LIMITS } from './skills.ts'

/** Khối frontmatter chỉ tìm trong 8 KB đầu; giá trị dài hơn 1.000 ký tự bị bỏ (không đưa vào regex). */
const MAX_FM_BLOCK = 8 * 1024
const MAX_FM_VALUE = 1_000

/** Tách khối frontmatter bằng indexOf (tuyến tính): dòng mở `---`, dòng đóng `---` (cho phép dấu cách cuối). */
function splitFrontmatter(src: string): { block: string; body: string } | null {
  const first = src.indexOf('\n')
  if (first < 0 || src.slice(0, first).trimEnd() !== '---') return null
  const head = src.slice(0, Math.min(src.length, MAX_FM_BLOCK))
  for (let at = head.indexOf('\n---', first); at >= 0; at = head.indexOf('\n---', at + 1)) {
    const end = src.indexOf('\n', at + 1)
    const line = src.slice(at + 1, end < 0 ? src.length : end)
    if (line.trimEnd() === '---') return { block: at > first ? src.slice(first + 1, at) : '', body: end < 0 ? '' : src.slice(end + 1) }
  }
  return null
}

type FmKey = 'name' | 'description'
/** Khối nhiều dòng YAML (`>`, `|`, kèm `-`/`+`): chưa đọc, coi như trống. */
const BLOCK_SCALAR = /^[>|][+-]?$/

/**
 * Frontmatter YAML tối giản: chỉ khoá một dòng `name:`, `description:` (có hoặc không ngoặc, có thể kèm chú thích ` #…`). Thân là phần sau `---` đóng.
 * Khoá viết dạng khối nhiều dòng (`>`/`|`) bị bỏ và ghi vào `multiline` để báo người dùng.
 */
export function parseFrontmatter(text: string): { name?: string; description?: string; body: string; multiline?: FmKey[] } {
  const src = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, '\n')
  const fm = splitFrontmatter(src)
  if (!fm) return { body: src.trim() }
  const out: { name?: string; description?: string; body: string; multiline?: FmKey[] } = { body: fm.body.trim() }
  for (const line of fm.block.split('\n')) {
    const key: FmKey | null = line.startsWith('name') ? 'name' : line.startsWith('description') ? 'description' : null
    if (!key) continue
    const rest = line.slice(key.length).trimStart()
    if (!rest.startsWith(':')) continue
    const raw = rest.slice(1).trim()
    if (raw.length > MAX_FM_VALUE) continue
    if (BLOCK_SCALAR.test(stripComment(raw))) { out.multiline = [...(out.multiline ?? []), key]; continue }
    const v = unquote(raw)
    if (v) out[key] = v
  }
  return out
}

/** Bỏ chú thích cuối dòng ` #...` (tìm một ký tự, tuyến tính). */
function stripComment(v: string): string {
  const i = v.search(/[ \t]#/)
  return (i >= 0 ? v.slice(0, i) : v).trim()
}

/** Vị trí ngoặc đóng của chuỗi trong ngoặc (quét một lượt); không có thì -1. */
function closingQuote(v: string): number {
  const q = v[0]
  for (let i = 1; i < v.length; i++) {
    if (q === '"' && v[i] === '\\') { i++; continue }
    if (v[i] !== q) continue
    if (q === "'" && v[i + 1] === "'") { i++; continue }
    return i
  }
  return -1
}

function unquote(v: string): string {
  if (v.startsWith('"') || v.startsWith("'")) {
    const end = closingQuote(v)
    const after = end > 0 ? v.slice(end + 1).trim() : ''
    // Sau ngoặc đóng chỉ được là chú thích; không thì đọc như chuỗi không ngoặc.
    if (end > 0 && (!after || after.startsWith('#'))) {
      const inner = v.slice(0, end + 1)
      if (v[0] === "'") return inner.slice(1, -1).replaceAll("''", "'")
      try { return String(JSON.parse(inner)) } catch { return inner.slice(1, -1) }
    }
  }
  return stripComment(v)
}

/** Chuẩn hoá về khuôn tên skill: chữ thường không dấu, số, gạch nối. */
export function normalizeSkillName(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SKILL_LIMITS.name).replace(/-+$/, '')
}
