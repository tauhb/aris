#!/usr/bin/env node
// Chặn định danh tiếng Việt không dấu (CLAUDE.md, Quy ước đặt tên). Quét tệp git đang theo dõi; ngoại lệ ở allowlist.txt.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..')
const lines = (f) => readFileSync(join(HERE, f), 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
const SYLLABLES = new Set(lines('syllables.txt'))
const KEY_EXTS = new Set(['ts', 'tsx', 'js', 'mjs', 'cjs', 'go', 'json', 'html'])
const EXTS = new Set(['ts', 'tsx', 'js', 'mjs', 'cjs', 'go', 'sql', 'json', 'yml', 'yaml', 'css', 'html', 'sh'])
/** Tệp test, eval, fake: nội dung chuỗi là dữ liệu mẫu (được viết tiếng Việt), chỉ kiểm tên biến, hàm. */
const DATA_PATH = /(^|\/)(test|tests|e2e|eval|evals|testdata|fixtures|testkit)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.go$/
const SKIP = [/^docs\//, /^design\//, /^spikes\//, /(^|\/)node_modules\//, /^pnpm-lock\.yaml$/, /^packages\/db\/drizzle\/meta\//, /^scripts\/check-identifiers\//]

export const partsOf = (tok) => tok.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/).filter((p) => p && !/^\d+$/.test(p))
/** Có từ 2 phần trở lên, và ít nhất một nửa số phần là âm tiết tiếng Việt. Token một phần (`loi`, `xong`) không bắt được: chấp nhận, để review lo. */
export function isVietnamese(tok, syl = SYLLABLES) {
  const ps = partsOf(tok)
  const vn = ps.filter((p) => syl.has(p)).length
  return ps.length >= 2 && vn >= 1 && vn * 2 >= ps.length
}
export function stripComments(text, ext) {
  const keepLines = (m) => m.replace(/[^\n]/g, '')
  let t = text
  if (['ts', 'tsx', 'js', 'mjs', 'cjs', 'go', 'css'].includes(ext)) t = t.replace(/\/\*[\s\S]*?\*\//g, keepLines).replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1')
  if (ext === 'sql') t = t.replace(/--.*$/gm, '')
  if (['yml', 'yaml', 'sh'].includes(ext)) t = t.replace(/(^|\s)#.*$/gm, '$1')
  if (ext === 'html') t = t.replace(/<!--[\s\S]*?-->/g, keepLines)
  return t
}
/** Xoá nội dung chuỗi '…', "…", `…` trên từng dòng (đủ dùng cho tệp test; chuỗi nhiều dòng thì phần sau dòng đầu vẫn bị quét). */
export const stripStrings = (t) => t.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (m) => m.replace(/[^\n]/g, ''))
/** Âm tiết trùng chữ tiếng Anh hay tên riêng: không tính khi đứng một mình. */
const ENGLISH = new Set(['ban', 'bang', 'cap', 'con', 'coi', 'cong', 'dam', 'dat', 'dau', 'dia', 'din', 'don', 'dot', 'gap', 'giu', 'gop', 'hang', 'hop', 'kem', 'lan', 'long', 'man', 'men', 'mot', 'sang', 'tab', 'tan', 'ten', 'than', 'thin', 'tin', 'tom', 'ton', 'tong', 'van', 'vat', 'vet', 'via', 'vim', 'xai'])
/** Chữ Việt viết đúng không cần dấu nên có mặt trong văn bản hiển thị ('trang', 'ghi'): chỉ tính khi làm key đánh số. */
const PLAIN_WORDS = new Set(['anh', 'cao', 'ghi', 'hai', 'khoa', 'kho', 'mua', 'nay', 'nhanh', 'sau', 'thu', 'trang', 'trong', 'trung', 'xanh', 'xem'])
/** Bắt thêm key một âm tiết nằm trong chuỗi (`truong_${n}`, 'muc', '-nhap'), điều luật hai phần ở trên bỏ sót. */
export function scanKeys(line, syl = SYLLABLES) {
  const hit = (w, numbered) => syl.has(w) && !ENGLISH.has(w) && (numbered || !PLAIN_WORDS.has(w))
  const out = []
  // Cả chuỗi là một key: từ đơn, có thể kèm số, `${…}`, tiền tố `s_` hay dấu nối.
  for (const m of line.matchAll(/(['"`])((?:\$\{[^}]*\}|[a-z0-9_:-])+)\1/g)) {
    const numbered = /\$\{|\d/.test(m[2])
    const words = m[2].replace(/\${[^}]*\}/g, '').replace(/^[a-z]+:/, '').split(/[_:-]+/).map((p) => p.replace(/\d+$/, '')).filter(Boolean)
    const word = words.length === 1 ? words[0] : words.length === 2 && words[0] === 's' ? words[1] : null
    if (word && hit(word, numbered)) out.push(word)
  }
  // Regex nhận key đánh số: /^truong_\d+$/.
  for (const m of line.matchAll(/([a-z]+)_\\d/g)) if (hit(m[1], true)) out.push(m[1])
  return out
}
export function scanText(text, ext, syl = SYLLABLES, { dataStrings = false } = {}) {
  const out = []
  const code = stripComments(text, ext)
  ;(dataStrings ? stripStrings(code) : code).split('\n').forEach((line, i) => {
    // Không bắt token ngay sau `\` (như `\nTrang` trong chuỗi) hay giữa một từ.
    for (const m of line.matchAll(/(?<![\\\w-])[A-Za-z][A-Za-z0-9_-]*[A-Za-z0-9]/g)) if (isVietnamese(m[0], syl)) out.push({ line: i + 1, token: m[0] })
    if (!dataStrings && KEY_EXTS.has(ext)) for (const token of scanKeys(line, syl)) out.push({ line: i + 1, token })
  })
  return out
}
export function scanPath(path, syl = SYLLABLES) {
  return path.split('/').flatMap((seg) => seg.replace(/\.[^.]+$/, '').replace(/\.(spec|test|e2e\.test)$/, '').split('.')).filter((s) => isVietnamese(s, syl)).map((token) => ({ line: 0, token }))
}

function main() {
  const allow = lines('allowlist.txt').map((l) => { const [path, token] = l.split(/\s+/); return { path, token, used: false } })
  const allowed = (file, token) => {
    const hit = allow.find((a) => (a.path.endsWith('/') ? file.startsWith(a.path) : file === a.path) && (a.token === '*' || a.token === token))
    if (hit) hit.used = true
    return !!hit
  }
  const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean).filter((f) => !SKIP.some((r) => r.test(f)))
  const bad = []
  for (const f of files) {
    for (const h of scanPath(f)) if (!allowed(f, h.token)) bad.push(`${f} (tên tệp): ${h.token}`)
    const ext = f.split('.').pop()
    if (!EXTS.has(ext)) continue
    for (const h of scanText(readFileSync(join(ROOT, f), 'utf8'), ext, SYLLABLES, { dataStrings: DATA_PATH.test(f) })) if (!allowed(f, h.token)) bad.push(`${f}:${h.line}: ${h.token}`)
  }
  if (process.argv.includes('--print-allowlist')) { console.log(bad.map((b) => b.replace(/(:\d+)?( \(tên tệp\))?: /, ' ')).sort().filter((x, i, a) => x !== a[i - 1]).join('\n')); return }
  const stale = allow.filter((a) => !a.used).map((a) => `${a.path} ${a.token}`)
  if (bad.length) console.error(`Định danh tiếng Việt không dấu (đặt tên tiếng Anh, xem CLAUDE.md):\n  ${bad.join('\n  ')}`)
  if (stale.length) console.error(`Dòng allowlist không còn dùng, hãy xoá khỏi scripts/check-identifiers/allowlist.txt:\n  ${stale.join('\n  ')}`)
  if (bad.length || stale.length) process.exit(1)
  console.log(`check-identifiers: ${files.length} tệp, không có vi phạm mới`)
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main()
