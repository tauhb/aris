/**
 * Lưới chặn lệnh shell nguy hiểm (NC3, phần A). Hàm thuần, chạy trước mọi đường cho qua trong `decide()`:
 * lệnh nguy hiểm hoặc không đọc hết ở chỗ nguy hiểm thì luôn hỏi người, ở mọi chế độ.
 * Kết quả không bao giờ chứa đoạn lệnh, vì lệnh có thể chứa bí mật.
 */

export type FloorRule = 'root' | 'home' | 'system' | 'format' | 'disk' | 'forkbomb'
export type FloorResult = { kind: 'clean' } | { kind: 'danger'; rule: FloorRule } | { kind: 'unreadable' }

export const FLOOR_LABEL: Record<FloorRule, string> = {
  root: 'Xoá toàn bộ ổ đĩa', home: 'Xoá thư mục home', system: 'Xoá thư mục hệ thống', format: 'Format ổ đĩa', disk: 'Ghi đè ổ đĩa', forkbomb: 'Fork bomb',
}
export const FLOOR_UNREADABLE = 'Không đọc hết lệnh · cần bạn xem'

export function floorReason(r: Exclude<FloorResult, { kind: 'clean' }>): string {
  return r.kind === 'danger' ? `Lệnh nguy hiểm · ${FLOOR_LABEL[r.rule]}` : FLOOR_UNREADABLE
}

/** Lệnh dài hơn mức này không đọc, chỉ dò từ nguy hiểm. */
const MAX_LEN = 16 * 1024
/** Số tầng `$( )`, backtick, `sh -c` lồng nhau tối đa. */
const MAX_DEPTH = 40
/** Số `{` mở rộng tối đa trong một từ, và số từ sinh ra tối đa. */
const MAX_BRACES = 16
const MAX_EXPANSIONS = 64
/** Ngân sách công việc cho một lần `shellFloor`: tổng số lệnh đơn, lần đọc và lần xét. Vượt thì không đọc hết. */
const MAX_WORK = 2000
let work = 0
const tick = () => { if (++work > MAX_WORK) throw new OverBudget() }
/** Trần tổng số từ đọc ra trong một lần `shellFloor` (chặn khuếch đại qua mở rộng ngoặc). */
const MAX_WORDS = 20_000
let wordCount = 0
const countWords = (k: number) => { wordCount += k; if (wordCount > MAX_WORDS) throw new OverBudget() }
/** Chuỗi chạy như lệnh (`sh -c`, `eval`, `watch`, heredoc vào shell) dài hơn mức này thì không đọc hết. */
const MAX_NESTED = 4 * 1024

const CLEAN: FloorResult = { kind: 'clean' }
const UNREAD: FloorResult = { kind: 'unreadable' }
const danger = (rule: FloorRule): FloorResult => ({ kind: 'danger', rule })

class Unreadable extends Error {}
/** Không đọc được mà có thể đang giấu cả dòng lệnh: lưới chặn luôn hỏi. */
class Hidden extends Unreadable {}
/** Vượt ngân sách công việc: luôn là không đọc hết, không lọt qua đường dò từ nguy hiểm. */
class OverBudget extends Unreadable {}

/** Từ có thể là lệnh nguy hiểm: dùng khi không đọc được lệnh (quá dài, quote hở...). Dò trên bản đã bỏ `\` và quote để `r\m`, `r''m` không lọt. */
const RISKY = /\b(?:rm|mkfs[\w.]*|mke2fs|newfs[\w.]*|wipefs|dd|diskutil|shred|eval|source)\b|-delete\b|\b(?:ba|z|da|k)?sh\s+-[a-z]*c|\/dev\//
const risky = (src: string) => RISKY.test(src.replace(/[\\'"]/g, ''))

// ---------------------------------------------------------------- Bộ đọc

type Word = { text: string; dynamic: boolean; /** Có `* ? [` không nằm trong quote. */ glob?: boolean }
type Cmd = {
  words: Word[]; redirects: { op: string; target: Word }[]
  /** stdin đến từ pipe (`… | cmd`). */ piped?: boolean
  /** Thân heredoc của lệnh; động khi dấu kết không quote mà thân có `$` hay backtick. */ heredoc?: { text: string; dynamic: boolean }
  /** Lệnh đứng ngay trước, cùng tầng, nối bằng `&&`: `cd` của nó có hiệu lực cho lệnh này. */ chainPrev?: Cmd
}

/** Dấu thay cho `{` `,` `}` không nằm trong quote, để mở rộng ngoặc sau khi đọc xong từ. */
const B_OPEN = '\u0001', B_COMMA = '\u0002', B_CLOSE = '\u0003'
const REDIR_OPS = ['>>', '>|', '>&', '<<<', '<<-', '<<', '<>', '<&', '>', '<']
const NAME = /^[A-Za-z_][A-Za-z0-9_]*/

/**
 * Chỉ tin `<<` ở dạng heredoc đơn giản. Đoán đúng phép tính, dấu kết dựng từ biến hay nối dòng là việc của shell thật;
 * đoán sai thì các dòng sau bị giấu, nên mọi dạng khác đều là không đọc được.
 */
function plainHeredoc(src: string, at: number): boolean {
  const m = /^<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1(?=$|[ \t\n;|&<>)])/.exec(src.slice(at, at + 80))
  // `$[`, `((`, `tên[`: chỗ `<<` có thể là phép dịch bit. `\r`: shell coi là ký tự thường của dấu kết.
  if (!m || /\$\[|\(\(|[A-Za-z_]\w*\[|\r/.test(src.slice(0, at))) return false
  const [, quote, delim] = m
  // Dấu kết không quote: shell nối `\` cuối dòng trước khi so. `E)` trong `$( )`: có bản bash đóng heredoc ngay đó.
  return !(!quote && /\\\n/.test(src.slice(at))) && !new RegExp(`\n\t*${delim}\\)`).test(src)
}

/**
 * Đọc `src` từ `start`, đẩy mọi lệnh đơn (kể cả lệnh trong `$( )`, backtick, `<( )`) vào `out`.
 * `closer` là `)` khi đang đọc trong `$( )`: trả về chỉ số ngay sau dấu đóng. Hở quote hay ngoặc thì ném `Unreadable`.
 */
function scan(src: string, start: number, depth: number, closer: ')' | null, out: Cmd[]): number {
  if (depth > MAX_DEPTH) throw new OverBudget()
  tick()
  const n = src.length
  let cmd: Cmd = { words: [], redirects: [] }
  let w = { text: '', dynamic: false, glob: false, started: false, quoted: false, braces: 0 }
  let redir: string | null = null
  let heredocs: { delim: string; strip: boolean; expand: boolean; cmd: Cmd }[] = []
  let parens = 0
  /** Số ngoặc đang mở lúc gặp mỗi `case`: `)` ở đúng tầng đó là hết mẫu, không đóng ngoặc. */
  const cases: number[] = []
  /** Lệnh vừa đọc xong ở tầng hiện tại, và dấu nối đứng trước lệnh đang đọc. */
  let prev: Cmd | null = null
  let sep = 'start'

  const add = (s: string) => { w.text += s; w.started = true }
  const dyn = () => { w.dynamic = true; w.started = true }
  const endWord = () => {
    if (!w.started) return
    const words = expandBraces(w)
    countWords(words.length)
    if (!redir && !w.quoted && (w.text === 'case' || w.text === 'esac') && cmd.words.every((x) => KEYWORDS.has(x.text))) {
      // `case` trong `$( )` hay `case` lồng: dấu `)` nào đóng cái gì không chắc (mẫu cũng có thể tên là `case`).
      if (w.text === 'case') { if (closer || cases.length) throw new Hidden(); cases.push(parens) }
      else cases.pop()
    }
    if (redir) {
      if (redir === '<<' || redir === '<<-') heredocs.push({ delim: words[0]?.text ?? '', strip: redir === '<<-', expand: !w.quoted, cmd })
      else cmd.redirects.push({ op: redir, target: words[0] ?? { text: '', dynamic: true } })
      redir = null
    } else cmd.words.push(...words)
    w = { text: '', dynamic: false, glob: false, started: false, quoted: false, braces: 0 }
  }
  /** Kết thúc lệnh đang đọc; `next` là dấu nối đứng sau nó. Ngoặc và khối cắt chuỗi `&&`. */
  const endCmd = (next: string) => {
    endWord()
    if (redir) throw new Unreadable()
    if (cmd.words.length || cmd.redirects.length) {
      tick()
      if (sep === '&&' && prev) cmd.chainPrev = prev
      out.push(cmd)
      prev = cmd
    }
    if ('(){}'.includes(next)) prev = null
    sep = next
    cmd = { words: [], redirects: [] }
  }
  const atCmdStart = () => !w.started && !redir && cmd.words.length === 0
  const isBlank = (c: string | undefined) => c === undefined || c === ' ' || c === '\t' || c === '\n'

  /** Backtick bắt đầu ở `i`: đọc phần trong như lệnh thật. Trả chỉ số sau dấu đóng. */
  const backtick = (i: number): number => {
    let j = i + 1, body = ''
    while (j < n && src[j] !== '`') {
      if (src[j] === '\\' && j + 1 < n) { const x = src[j + 1]!; body += x === '`' || x === '$' || x === '\\' ? x : `\\${x}`; j += 2; continue }
      body += src[j]; j++
    }
    if (j >= n) throw new Unreadable()
    scan(body, 0, depth + 1, null, out)
    dyn()
    return j + 1
  }

  /** `$` ở `i`. Trả chỉ số sau phần mở rộng. */
  const dollar = (i: number, inDq: boolean): number => {
    const c = src[i + 1]
    if (c === '(') { const end = scan(src, i + 2, depth + 1, ')', out); dyn(); return end }
    if (c === '{') {
      let j = i + 2, lvl = 1
      while (j < n) {
        const x = src[j]
        if (x === '\\') { j += 2; continue }
        if (x === "'" || x === '"') {
          // Trong quote kép, mỗi shell hiểu quote lồng một kiểu.
          const k = src.indexOf(x, j + 1)
          if (k < 0 || (inDq && x === "'")) throw new Hidden()
          j = k + 1; continue
        }
        if (x === '{') { if (src[j - 1] !== '$') throw new Hidden(); lvl++ }
        else if (x === '}' && --lvl === 0) break
        j++
      }
      if (j >= n) throw new Unreadable()
      const inner = src.slice(i + 2, j)
      if (inner === 'HOME') add('~')
      else if (inner === 'IFS' && !inDq) endWord()
      else {
        dyn()
        // ${X:-$(lệnh)}: phần sau tên biến có thể chạy lệnh.
        if (inner.includes('$(') || inner.includes('`')) scan(inner.slice(/^[#!]?[A-Za-z0-9_@*#?$!-]*/.exec(inner)![0].length), 0, depth + 1, null, out)
      }
      return j + 1
    }
    if (c === "'" && !inDq) {
      let j = i + 2, body = ''
      while (j < n && src[j] !== "'") { if (src[j] === '\\') { body += src.slice(j, j + 2); j += 2 } else { body += src[j]; j++ } }
      if (j >= n) throw new Unreadable()
      // $'\x72m': không giải mã, coi là động.
      if (body.includes('\\')) dyn(); else add(body)
      w.quoted = true
      return j + 1
    }
    if (c === '"' && !inDq) return dquote(i + 2)
    const m = c === undefined ? null : NAME.exec(src.slice(i + 1, i + 66))
    if (m) {
      if (m[0] === 'HOME') add('~')
      else if (m[0] === 'IFS' && !inDq) endWord()
      else dyn()
      return i + 1 + m[0].length
    }
    if (c !== undefined && /[0-9@*#?$!-]/.test(c)) { dyn(); return i + 2 }
    add('$')
    return i + 1
  }

  /** Phần trong quote kép, bắt đầu ngay sau `"`. Trả chỉ số sau dấu đóng. */
  const dquote = (i: number): number => {
    w.started = true; w.quoted = true
    let j = i
    while (j < n) {
      const x = src[j]!
      if (x === '"') return j + 1
      if (x === '\\') {
        const y = src[j + 1]
        if (y === '\n') { j += 2; continue }
        if (y === '$' || y === '`' || y === '"' || y === '\\') { add(y); j += 2; continue }
        add('\\'); j++; continue
      }
      if (x === '$') { j = dollar(j, true); continue }
      if (x === '`') { j = backtick(j); continue }
      add(x); j++
    }
    throw new Unreadable()
  }

  /** Bỏ thân heredoc bắt đầu ở `i` (đầu dòng). Thân không phải lệnh, trừ `$( )` và backtick khi dấu kết không quote. */
  const skipHeredocs = (i: number): number => {
    for (const h of heredocs) {
      let body = '', closed = false
      while (i < n) {
        const nl = src.indexOf('\n', i)
        const lineEnd = nl < 0 ? n : nl
        const line = src.slice(i, lineEnd)
        i = nl < 0 ? n : nl + 1
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) { closed = true; break }
        body += `${line}\n`
      }
      // Không thấy dấu kết: có thể `<<` không phải heredoc, và các dòng sau là lệnh.
      if (!closed) throw new Hidden()
      h.cmd.heredoc = { text: body, dynamic: h.expand && /[$`]/.test(body) }
      if (h.expand && body) scanHeredocBody(body, depth, out)
    }
    heredocs = []
    return i
  }

  let i = start
  while (i < n) {
    const c = src[i]!
    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue }
      if (i + 1 >= n) { add('\\'); i++; continue }
      add(src[i + 1]!); w.quoted = true; i += 2; continue
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1)
      if (j < 0) throw new Unreadable()
      add(src.slice(i + 1, j)); w.quoted = true; i = j + 1; continue
    }
    if (c === '"') { i = dquote(i + 1); continue }
    if (c === '`') { i = backtick(i); continue }
    if (c === '$') { i = dollar(i, false); continue }
    if (c === ' ' || c === '\t') { endWord(); i++; continue }
    if (c === '\n') { endCmd(';'); i++; if (heredocs.length) i = skipHeredocs(i); continue }
    if (c === '#' && !w.started) { const j = src.indexOf('\n', i); i = j < 0 ? n : j; continue }
    if (c === ';') { endCmd(';'); i++; continue }
    if (c === '|') {
      if (src[i + 1] === '|') { endCmd('||'); i += 2; continue }
      endCmd('|'); cmd.piped = true; i += src[i + 1] === '&' ? 2 : 1; continue
    }
    if (c === '&') {
      if (src[i + 1] === '>') { endWord(); if (redir) throw new Unreadable(); redir = src[i + 2] === '>' ? '&>>' : '&>'; i += redir.length; continue }
      if (src[i + 1] === '&') { endCmd('&&'); i += 2; continue }
      endCmd('&'); i++; continue
    }
    if (c === '(') {
      endCmd('('); parens++; i++; continue
    }
    if (c === ')') {
      endCmd(')')
      if (cases.length && cases.at(-1) === parens) { i++; continue }
      if (parens > 0) { parens--; i++; continue }
      if (closer === ')') return i + 1
      throw new Unreadable()
    }
    if (c === '{') {
      // Mở khối: đầu lệnh, hoặc sau `function NAME`.
      const fnBody = !w.started && !redir && cmd.words.length === 2 && cmd.words[0]!.text === 'function'
      if ((atCmdStart() || fnBody) && isBlank(src[i + 1])) { endCmd('{'); i++; continue }
      if (++w.braces > MAX_BRACES) throw new Unreadable()
      add(B_OPEN); i++; continue
    }
    if (c === '}') {
      if (atCmdStart() && (isBlank(src[i + 1]) || ';&|)'.includes(src[i + 1]!))) { endCmd('}'); i++; continue }
      add(w.braces ? B_CLOSE : '}'); i++; continue
    }
    if (c === ',') { add(w.braces ? B_COMMA : ','); i++; continue }
    if (c === '>' || c === '<') {
      if (src[i + 1] === '(') { const end = scan(src, i + 2, depth + 1, ')', out); dyn(); i = end; continue }
      if (w.started && !w.dynamic && !w.quoted && /^\d+$/.test(w.text)) w = { text: '', dynamic: false, glob: false, started: false, quoted: false, braces: 0 }
      else endWord()
      if (redir) throw new Unreadable()
      const op = REDIR_OPS.find((o) => src.startsWith(o, i))!
      if ((op === '<<' || op === '<<-') && !plainHeredoc(src, i)) throw new Hidden()
      redir = op; i += op.length; continue
    }
    if (c === '*' || c === '?' || c === '[') { add(c); w.glob = true; i++; continue }
    if (c === '~' && !w.started) {
      const m = /^~([+-]|[A-Za-z0-9._-]*)/.exec(src.slice(i, i + 66))!
      const after = src[i + m[0].length]
      if (after === undefined || after === '/' || isBlank(after) || ';&|)<>'.includes(after)) {
        if (m[1] === '+' || m[1] === '-') dyn(); else add('~')
        i += m[0].length; continue
      }
      add('~'); i++; continue
    }
    add(c); i++
  }
  endCmd('end')
  if (closer || parens > 0) throw new Unreadable()
  return n
}

/** Thân heredoc có dấu kết không quote: chỉ `$( )` và backtick chạy lệnh. */
function scanHeredocBody(body: string, depth: number, out: Cmd[]): void {
  let j = 0
  while (j < body.length) {
    const x = body[j]
    if (x === '\\') { j += 2; continue }
    if (x === '$' && body[j + 1] === '(') { j = scan(body, j + 2, depth + 1, ')', out); continue }
    if (x === '`') {
      const k = body.indexOf('`', j + 1)
      if (k < 0) throw new Unreadable()
      scan(body.slice(j + 1, k), 0, depth + 1, null, out)
      j = k + 1; continue
    }
    j++
  }
}

/** Mở rộng `{a,b}` ngoài quote: `{rm,-rf,/}` thành ba từ. */
function expandBraces(w: { text: string; dynamic: boolean; glob: boolean }): Word[] {
  const restore = (t: string) => t.replaceAll(B_OPEN, '{').replaceAll(B_COMMA, ',').replaceAll(B_CLOSE, '}')
  const mk = (t: string): Word => (w.glob ? { text: restore(t), dynamic: w.dynamic, glob: true } : { text: restore(t), dynamic: w.dynamic })
  if (!w.text.includes(B_OPEN) || !w.text.includes(B_COMMA)) return [mk(w.text)]
  const res: string[] = []
  const go = (t: string) => {
    for (let a = t.indexOf(B_OPEN); a >= 0; a = t.indexOf(B_OPEN, a + 1)) {
      let lvl = 0, b = -1
      const commas: number[] = []
      for (let k = a; k < t.length; k++) {
        if (t[k] === B_OPEN) lvl++
        else if (t[k] === B_CLOSE) { if (--lvl === 0) { b = k; break } }
        else if (t[k] === B_COMMA && lvl === 1) commas.push(k)
      }
      if (b < 0 || !commas.length) continue
      let s = a + 1
      for (const e of [...commas, b]) { go(t.slice(0, a) + t.slice(s, e) + t.slice(b + 1)); s = e + 1 }
      return
    }
    tick()
    res.push(t)
    if (res.length > MAX_EXPANSIONS) throw new Unreadable()
  }
  go(w.text)
  return res.map(mk)
}

// ---------------------------------------------------------------- Đường dẫn

const SYSTEM_DIRS = ['/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/var', '/boot', '/opt', '/system', '/library', '/applications', '/users', '/home', '/private',
  '/dev', '/proc', '/sys', '/run', '/volumes', '/mnt', '/srv', '/nix']
const TMP_DIRS = ['/var/tmp/', '/private/tmp/', '/var/folders/', '/private/var/folders/']
const DISK = /^\/dev\/(?:sd[a-z]+\d*|nvme\d+n\d+(?:p\d+)?|disk\d+(?:s\d+)*|rdisk\d+(?:s\d+)*|mapper\/.+|vd[a-z]+\d*|xvd[a-z]+\d*|hd[a-z]+\d*|mmcblk\d+(?:p\d+)?|md\d+|dm-\d+|root|disk\/by-.+)$/
const SAFE_DEV = /^\/dev\/(?:loop|ram|nbd|zram)/

/** Chuẩn hoá: gộp `//`, bỏ `/.` và `/` cuối, giải `..`. `~/..` thành `/home`. Đường tương đối chỉ toàn `..` thì trả `..`. */
function norm(p: string): string {
  const abs = p.startsWith('/')
  const home = p === '~' || p.startsWith('~/')
  const segs: string[] = []
  let root = abs ? '/' : ''
  for (const s of (home ? p.slice(1) : p).split('/')) {
    if (s === '' || s === '.') continue
    if (s === '..') {
      if (segs.length && segs.at(-1) !== '..') segs.pop()
      else if (home && !segs.length && root === '') { root = '/'; segs.push('home') }
      else if (!abs && !home) segs.push('..')
      continue
    }
    segs.push(s)
  }
  if (home && root === '') return segs.length ? `~/${segs.join('/')}` : '~'
  if (root === '/') return `/${segs.join('/')}`
  return segs.join('/') || '.'
}

/** Đường dẫn tuyệt đối hoặc `~…` đã chuẩn hoá. */
function classifyPath(n: string): FloorResult {
  if (n === '/') return danger('root')
  if (n === '~') return danger('home')
  if (!n.startsWith('/')) return CLEAN
  // macOS không phân biệt hoa thường: /ETC cũng là /etc.
  const l = n.toLowerCase()
  if (l === '/root' || /^\/(?:home|users)\/[^/]+$/.test(l)) return danger('home')
  // Bên trong một thư mục home (/Users/an/proj/...) là việc thường, như ~/proj.
  if (/^\/(?:home|users)\/[^/]+\//.test(l)) return CLEAN
  if (TMP_DIRS.some((t) => l.startsWith(t))) return CLEAN
  if (SYSTEM_DIRS.some((d) => l === d || l.startsWith(`${d}/`))) return danger('system')
  return CLEAN
}

const hasGlob = (s: string) => /[*?[]/.test(s)

/** Đích tĩnh tuyệt đối hoặc `~…`. Có glob thì xét thư mục chứa phần glob đầu tiên. */
function classifyAbs(text: string, glob: boolean): FloorResult {
  const n = norm(text)
  if (!glob || !hasGlob(n)) return classifyPath(n)
  const segs = n.split('/')
  const k = segs.findIndex(hasGlob)
  const parent = segs.slice(0, k).join('/') || '/'
  if (parent === '/') return k === segs.length - 1 && segs[k] === '*' ? danger('root') : danger('system')
  const r = classifyPath(parent)
  return r.kind !== 'clean' ? r : classifyPath(`${parent}/x`)
}

const isAbs = (t: string) => t.startsWith('/') || t === '~' || t.startsWith('~/')

/** Đích tĩnh của lệnh xoá, ghép với thư mục làm việc khi là đường tương đối. `cwd` null là không biết. */
function resolve(w: Word, cwd: string | null): FloorResult {
  if (isAbs(w.text)) return classifyAbs(w.text, !!w.glob)
  if (cwd !== null) return classifyAbs(`${cwd}/${w.text}`, !!w.glob)
  // Không biết đang ở đâu: `.`, `..`, `*` có thể là bất cứ thư mục nào; thư mục con cụ thể (`build`, `./dist`) thì thường.
  const n = norm(w.text)
  if (n === '.' || /^\.\.(?:\/\.\.)*$/.test(n)) return UNREAD
  const segs = n.split('/')
  if (w.glob && (hasGlob(segs[0]!) || (segs[0] === '..' && segs.some(hasGlob)))) return UNREAD
  return CLEAN
}

const isDisk = (t: string) => DISK.test(norm(t))

// ---------------------------------------------------------------- Xét lệnh

const worse = (a: FloorResult, b: FloorResult): FloorResult =>
  a.kind === 'danger' ? a : b.kind === 'danger' ? b : a.kind === 'unreadable' ? a : b

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/
const KEYWORDS = new Set(['!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '{', '}'])
const base = (t: string) => t.slice(t.lastIndexOf('/') + 1)
const isFlag = (w: Word) => !w.dynamic && w.text.length > 1 && w.text.startsWith('-')
const word = (text: string): Word => ({ text, dynamic: false })
const DYN: Word = { text: '', dynamic: true }

/** Bỏ cờ của lệnh bọc; cờ trong `withArg` ăn thêm một từ. */
function skipOpts(ws: Word[], withArg: ReadonlySet<string> = new Set()): Word[] {
  let k = 0
  while (k < ws.length) {
    const w = ws[k]!
    if (w.dynamic && !w.text.startsWith('-')) break
    if (w.text === '--') { k++; break }
    if (!(w.text.length > 1 && w.text.startsWith('-'))) break
    k++
    if (withArg.has(w.text)) k++
  }
  return ws.slice(k)
}

/** Chuỗi lệnh chạy qua shell: `sh -c <chuỗi>`. */
const viaShell = (s: Word | undefined): Word[] => (s ? [word('sh'), word('-c'), s] : [])

const set = (...xs: string[]) => new Set(xs)
const FLOCK_ARGS = set('-w', '--timeout', '-E', '--conflict-exit-code')
const SUDO_ARGS = set('-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U', '-T', '-R', '--user', '--group', '--chdir', '--prompt', '--host', '--role', '--type', '--other-user', '--close-from', '--command-timeout', '--chroot')
const XARGS_ARGS = set('-n', '-P', '-L', '-d', '-E', '-s', '-a', '-R', '--max-args', '--max-procs', '--max-lines', '--delimiter', '--eof', '--max-chars', '--arg-file')
/** Lệnh bọc: bỏ tên và cờ của nó, trả phần lệnh thật. */
const WRAPPERS: Record<string, (ws: Word[]) => Word[]> = {
  // sudo -s / -i không có lệnh: mở shell đọc lệnh từ stdin.
  sudo: (ws) => {
    const rest = skipOpts(ws, SUDO_ARGS)
    const flags = ws.slice(0, ws.length - rest.length)
    const shell = flags.some((f) => !f.dynamic && (f.text === '--shell' || f.text === '--login' || /^-[A-Za-z]*[si]/.test(f.text)))
    return !rest.length && shell ? [word('sh')] : rest
  },
  doas: (ws) => { const rest = skipOpts(ws, set('-u', '-C')); return !rest.length && ws.some((f) => f.text === '-s') ? [word('sh')] : rest },
  env: (ws) => {
    const out: Word[] = []
    let k = 0
    while (k < ws.length) {
      const t = ws[k]!.text
      const cluster = /^-[iv0]*S/.exec(t)
      const apart = t === '--split-string' || cluster?.[0] === t
      if (apart || cluster || t.startsWith('--split-string=')) {
        const s = apart ? ws[k + 1] : { text: t.slice(cluster ? cluster[0].length : 15), dynamic: ws[k]!.dynamic }
        // `\_` và các chuỗi thoát khác của `env -S` không giải mã: coi là động.
        if (s) { if (s.dynamic || s.text.includes('\\')) return [DYN]; const sub: Cmd[] = []; scan(s.text, 0, 1, null, sub); out.push(...(sub[0]?.words ?? [])) }
        k += apart ? 2 : 1; continue
      }
      if (t === '-u' || t === '-C' || t === '--unset' || t === '--chdir') { k += 2; continue }
      if (t === '--') { k++; break }
      if (isFlag(ws[k]!)) { k++; continue }
      break
    }
    let rest = ws.slice(k)
    while (rest[0] && ASSIGN.test(rest[0].text)) rest = rest.slice(1)
    return [...out, ...rest]
  },
  nice: (ws) => skipOpts(ws, set('-n', '--adjustment')),
  nohup: (ws) => skipOpts(ws),
  time: (ws) => skipOpts(ws, set('-f', '-o', '--format', '--output')),
  timeout: (ws) => skipOpts(ws, set('-s', '-k', '--signal', '--kill-after')).slice(1),
  command: (ws) => skipOpts(ws),
  builtin: (ws) => ws,
  exec: (ws) => skipOpts(ws, set('-a')),
  busybox: (ws) => ws,
  nocorrect: (ws) => ws,
  noglob: (ws) => ws,
  stdbuf: (ws) => skipOpts(ws, set('-i', '-o', '-e', '--input', '--output', '--error')),
  ionice: (ws) => skipOpts(ws, set('-c', '-n', '-p', '--class', '--classdata')),
  setsid: (ws) => skipOpts(ws),
  chroot: (ws) => skipOpts(ws, set('--userspec', '--groups')).slice(1),
  // flock [cờ] <tệp> <lệnh…> hoặc flock <tệp> -c '<lệnh>'.
  flock: (ws) => {
    const rest = skipOpts(skipOpts(ws, FLOCK_ARGS).slice(1), FLOCK_ARGS)
    const before = ws.slice(0, ws.length - rest.length)
    const c = before.findIndex((w) => w.text === '-c' || w.text === '--command')
    return c >= 0 ? viaShell(ws[c + 1]) : rest
  },
  // watch nối các đối số rồi chạy qua sh -c.
  watch: (ws) => {
    const rest = skipOpts(ws, set('-n', '--interval', '-q', '--equexit', '-g'))
    return rest.length ? viaShell({ text: rest.map((w) => w.text).join(' '), dynamic: rest.some((w) => w.dynamic) }) : []
  },
  unbuffer: (ws) => skipOpts(ws),
  caffeinate: (ws) => skipOpts(ws, set('-t', '-w')),
  strace: (ws) => skipOpts(ws, set('-o', '-e', '-p', '-s', '-u', '-E', '-a', '-b', '-I', '-O', '-S', '-X', '-P')),
}
const isWrapper = (n: string) => Object.hasOwn(WRAPPERS, n) || n === 'xargs'

/** Cờ của xargs và chuỗi thay thế (`-I {}`, `-i`, `--replace`). */
function xargsOpts(ws: Word[]): { rest: Word[]; repl: string | null } {
  let k = 0, repl: string | null = null
  while (k < ws.length) {
    const w = ws[k]!
    if (w.dynamic) break
    const t = w.text
    if (t === '--') { k++; break }
    if (!(t.length > 1 && t.startsWith('-'))) break
    // -J của BSD: như -I.
    if (t === '-I' || t === '-J' || t === '--replace') { repl = t === '--replace' ? '{}' : (ws[k + 1]?.text ?? '{}'); k += t === '--replace' ? 1 : 2; continue }
    if (t.startsWith('-I') || t.startsWith('-J')) repl = t.slice(2)
    else if (t.startsWith('--replace=')) repl = t.slice(10)
    else if (t === '-i') repl = '{}'
    else if (t.startsWith('-i') && !t.startsWith('--')) repl = t.slice(2)
    k += XARGS_ARGS.has(t) ? 2 : 1
  }
  return { rest: ws.slice(k), repl: repl || null }
}

/** Bỏ gán biến, từ khoá và lệnh bọc ở đầu. `xargs`: đối số thêm từ stdin và từ có chuỗi thay thế là động. */
function unwrap(input: Word[]): { words: Word[]; xargs: boolean } {
  let words = input, xargs = false
  for (let guard = 0; guard < 64 && words.length; guard++) {
    const w0 = words[0]!
    if (ASSIGN.test(w0.text)) { words = words.slice(1); continue }
    if (w0.dynamic) break
    if (KEYWORDS.has(w0.text)) { words = words.slice(1); continue }
    const name = base(w0.text)
    if (name === 'xargs') {
      const x = xargsOpts(words.slice(1))
      xargs = true
      const repl = x.repl
      words = repl ? x.rest.map((w) => (w.text.includes(repl) ? { ...w, dynamic: true } : w)) : x.rest
      continue
    }
    const strip = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined
    if (!strip) break
    words = strip(words.slice(1))
  }
  return { words, xargs }
}

const SHELLS = set('sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash')
const DISKUTIL_VERBS = set('erasedisk', 'erasevolume', 'partitiondisk', 'zerodisk', 'randomdisk', 'secureerase', 'reformat', 'deletecontainer', 'deletevolume')
/** Lệnh lạ có một từ phía sau là lệnh này thì xét lại từ đó (`ssh máy rm -rf /`). */
const RERUN = (n: string) => n === 'rm' || /^(?:mkfs|newfs)/.test(n) || n === 'mke2fs' || n === 'wipefs' || n === 'shred' || n === 'dd' || n === 'diskutil' || n === 'blkdiscard' || SHELLS.has(n) || n === 'su'
/** Đối số là dữ liệu, không phải lệnh. */
const DATA = set('echo', 'printf', 'print', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'man', 'info', 'help', 'whatis', 'apropos', 'which', 'whereis', 'type', 'tldr', 'unalias', 'hash', 'complete')
/** Lệnh xử lý dữ liệu: chữ trong đối số có quote là dữ liệu, không đọc như lệnh. */
const QUOTED_DATA = set('sed', 'awk', 'grep', 'rg', 'curl', 'wget', 'jq', 'printf', 'echo', 'git', 'gh', 'npm', 'pnpm', 'yarn', 'node', 'python', 'python3', 'perl', 'ruby', 'cat', 'tee', 'sort', 'cut', 'tr', 'head', 'tail')
/** Cờ mà đối số sau nó là lời nhắn (commit, PR…), không phải lệnh. */
const MSG_FLAGS = set('-m', '--message', '--title', '--body', '--description', '--subject')
/** Đường dẫn là stdin, không phải tệp script. */
const STDIN_PATHS = set('-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0')
const WRITE_OPS = /^(?:>|>>|>\||&>|&>>|<>)$/

type Ctx = { /** Thư mục làm việc; null là không biết. */ cwd: string | null }

function judge(c: Cmd, depth: number, ctx: Ctx): FloorResult {
  if (depth > MAX_DEPTH) throw new OverBudget()
  tick()
  let r = CLEAN
  for (const rd of c.redirects) {
    if (!WRITE_OPS.test(rd.op)) continue
    if (rd.target.dynamic) { if (rd.target.text.startsWith('/dev/')) r = worse(r, UNREAD) }
    else if (isDisk(rd.target.text)) return danger('disk')
  }
  const u = unwrap(c.words)
  let words = u.words
  if (!words.length) return r
  // xargs thêm đối số đọc từ stdin: không biết là gì.
  if (u.xargs) words = [...words, DYN]

  const [head, ...args] = words as [Word, ...Word[]]
  // Tên lệnh động: không biết lệnh gì; đối số trỏ vào chỗ nguy hiểm thì không cho tự qua.
  if (head.dynamic) {
    // `$a x=rm` với a=alias: có thể là định nghĩa alias. Tên có `/` là đường dẫn chương trình, không phải alias.
    if (!head.text.includes('/') && args.some((a) => !a.text.startsWith('-') && /^[A-Za-z_][\w.:-]*=(?!=)/.test(a.text))) return worse(r, UNREAD)
    return args.some((a) => !a.dynamic && (resolve(a, ctx.cwd).kind === 'danger' || isDisk(a.text))) ? worse(r, UNREAD) : r
  }
  return worse(r, judgeNamed(base(head.text), args, c, depth, ctx))
}

/** Thiết bị đích của lệnh format: `/dev/…` tĩnh cuối cùng; không có mà có đối số động thì không đọc hết; tệp thường thì sạch. */
function formatTarget(args: Word[]): FloorResult {
  const pos = args.filter((a) => a.dynamic || !a.text.startsWith('-'))
  const dev = pos.filter((a) => !a.dynamic && norm(a.text).startsWith('/dev/')).at(-1)
  if (dev) return SAFE_DEV.test(norm(dev.text)) ? CLEAN : danger('format')
  return pos.some((a) => a.dynamic) ? UNREAD : CLEAN
}

/** Đối số của `-c` / `--command` / `--command=` (su, script). */
function commandArg(args: Word[]): Word | null | undefined {
  const k = args.findIndex((a) => !a.dynamic && (a.text === '-c' || a.text === '--command' || a.text.startsWith('--command=')))
  if (k < 0) return null
  const a = args[k]!
  return a.text.startsWith('--command=') ? { ...a, text: a.text.slice(10) } : args[k + 1]
}

function judgeNamed(name: string, args: Word[], c: Cmd, depth: number, ctx: Ctx): FloorResult {
  // cd chỉ đổi thư mục cho lệnh nối sau bằng `&&`: tính ở `analyze`.
  if (name === 'cd' || name === 'pushd' || name === 'popd') return CLEAN
  if (name === 'rm') return judgeRm(args, ctx.cwd)
  if (name === 'find') return judgeFind(args, depth, ctx)
  if (/^(?:mkfs|newfs)/.test(name) || name === 'mke2fs' || name === 'wipefs' || name === 'blkdiscard') return formatTarget(args)
  if (name === 'sgdisk') return args.some((a) => /^(?:-[A-Za-z]*[Zzo][A-Za-z]*|--zap-all|--zap|--clear)$/.test(a.text)) ? danger('format') : CLEAN
  if (name === 'parted') return args.some((a) => /^mk(?:label|table)$/i.test(a.text)) ? danger('format') : CLEAN
  if (name === 'hdparm') return args.some((a) => a.text.startsWith('--security-erase')) ? danger('format') : CLEAN
  if (name === 'diskutil') {
    const pos = args.filter((a) => a.dynamic || !a.text.startsWith('-')).slice(0, 2)
    if (pos.some((a) => !a.dynamic && DISKUTIL_VERBS.has(a.text.toLowerCase()))) return danger('format')
    return pos[0]?.dynamic ? UNREAD : CLEAN
  }
  if (name === 'dd') {
    let r = CLEAN
    for (const a of args) {
      if (!a.text.startsWith('of=')) continue
      if (a.dynamic) r = UNREAD
      else if (isDisk(a.text.slice(3))) return danger('disk')
    }
    return r
  }
  if (name === 'tee' || name === 'shred' || name === 'cp') {
    const pos = args.filter((a) => a.dynamic || !a.text.startsWith('-'))
    const outs = name === 'cp' ? pos.slice(-1) : pos
    let r = CLEAN
    for (const a of outs) {
      if (a.dynamic) { if (a.text.startsWith('/dev/')) r = UNREAD }
      else if (isDisk(a.text)) return danger('disk')
    }
    return r
  }
  if (name === 'runuser' && commandArg(args) === null) {
    // runuser [-u X] [-g X] [-l] [--] lệnh…: chạy thẳng lệnh, không có lệnh thì mở shell đọc stdin.
    const rest = skipOpts(args, set('-u', '--user', '-g', '--group', '-G', '--supp-group', '-s', '--shell', '-w', '--whitelist-environment'))
    return rest.length ? judge({ words: rest, redirects: [] }, depth + 1, ctx) : stdinShell(c, depth, ctx)
  }
  if (SHELLS.has(name) || name === 'su' || name === 'runuser') return judgeShell(name, args, c, depth, ctx)
  if (name === 'script') {
    const s = commandArg(args)
    return !s ? CLEAN : s.dynamic ? UNREAD : nested(s.text, depth + 1, ctx.cwd)
  }
  const remote = judgeRemote(name, args, c, depth, ctx)
  if (remote) return remote
  if (name === 'eval') {
    if (args.some((a) => a.dynamic)) return UNREAD
    return worse(nested(args.map((a) => a.text).join(' '), depth + 1, ctx.cwd), UNREAD)
  }
  if (name === 'source' || name === '.') return args[0]?.dynamic ? UNREAD : CLEAN
  // Alias được mở rộng trong sh, bash --posix, khi bật expand_aliases…: có định nghĩa alias thì không cho tự qua.
  if (name === 'alias') return args.some((a) => a.dynamic || a.text.includes('=')) ? UNREAD : CLEAN
  // coproc, parallel: thân chạy theo cách khó đọc; có từ nguy hiểm thì không cho tự qua.
  if (name === 'coproc') return worse(risky(args.map((a) => a.text).join(' ')) ? UNREAD : CLEAN, rerun(name, args, c, depth, ctx))
  if (DATA.has(name)) return CLEAN
  return rerun(name, args, c, depth, ctx)
}

/**
 * Lệnh lạ: tìm từ phía sau là lệnh nguy hiểm hay shell rồi xét lại từ đó như một lệnh mới.
 * Từ có khoảng trắng mà mở đầu bằng lệnh như vậy (`ssh máy 'rm -rf /'`) thì đọc như một chuỗi lệnh.
 */
function rerun(name: string, args: Word[], c: Cmd, depth: number, ctx: Ctx): FloorResult {
  const r = CLEAN
  for (let j = 0; j < args.length; j++) {
    const a = args[j]!
    if (a.dynamic) continue
    const b = base(a.text)
    // `git rm` là lệnh của git, chỉ xoá khỏi chỉ mục hoặc trong repo.
    if (RERUN(b) && !(name === 'git' && b === 'rm')) return worse(r, judge({ ...c, words: args.slice(j), redirects: [] }, depth + 1, ctx))
    const prev = j === 0 ? name : args[j - 1]!.text
    if (QUOTED_DATA.has(name) || MSG_FLAGS.has(prev) || !/\s/.test(a.text.trim())) continue
    const first = base(a.text.trim().split(/\s+/)[0]!)
    if (RERUN(first) || isWrapper(first) || risky(a.text)) {
      // Chỉ lấy nguy hiểm: mô tả kiểu "don't rm the file" đọc không hết nhưng không phải lệnh.
      const v = nested(a.text, depth + 1, ctx.cwd)
      if (v.kind === 'danger') return v
    }
  }
  return r
}

/** Chuỗi lệnh từ nhiều từ (ssh, watch, parallel, tmux nối đối số bằng khoảng trắng rồi chạy qua shell). */
function joinedCmd(ws: Word[], depth: number, ctx: Ctx): FloorResult {
  if (!ws.length) return CLEAN
  if (ws.some((w) => w.dynamic)) return UNREAD
  return nested(ws.map((w) => w.text).join(' '), depth + 1, ctx.cwd)
}

const SSH_ARGS = set('-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w', '-B')
const DOCKER_ARGS = set('-e', '--env', '-u', '--user', '-w', '--workdir', '--env-file', '--detach-keys', '-v', '--volume', '-p', '--publish', '--name', '--network', '--entrypoint',
  '-m', '--memory', '--mount', '--platform', '-l', '--label', '--cpus', '-h', '--hostname', '--add-host', '--device', '--gpus', '--restart', '--log-driver', '--log-opt', '--pull', '--cidfile', '--ulimit', '--cap-add', '--cap-drop', '--security-opt', '--tmpfs', '--shm-size', '--ipc', '--pid')
const KUBECTL_ARGS = set('-n', '--namespace', '-c', '--container', '--context', '--kubeconfig', '-f', '--filename', '--pod-running-timeout')
const NSENTER_ARGS = set('-t', '--target', '-S', '--setuid', '-G', '--setgid', '-w', '--wd', '-r', '--root')
const TMUX_ARGS = set('-t', '-s', '-n', '-c', '-x', '-y', '-F', '-e', '-f', '-N')

/**
 * Lệnh mang lệnh khác đi chạy nơi khác: ssh, docker exec/run, kubectl exec, nsenter, parallel, tmux.
 * Trả `null` nếu không phải các lệnh này.
 */
function judgeRemote(name: string, args: Word[], c: Cmd, depth: number, ctx: Ctx): FloorResult | null {
  if (name === 'ssh') {
    const rest = skipOpts(args, SSH_ARGS)
    const cmd = rest.slice(1)
    // Không có lệnh: shell ở máy kia đọc lệnh từ stdin.
    if (!rest.length || cmd.length) return joinedCmd(cmd, depth, ctx)
    return stdinShell(c, depth, ctx)
  }
  if (name === 'docker' || name === 'podman' || name === 'kubectl') {
    const sub = args[0]
    if (!sub || sub.dynamic || !(sub.text === 'exec' || (name !== 'kubectl' && sub.text === 'run'))) return null
    const dd = args.findIndex((a) => !a.dynamic && a.text === '--')
    if (dd >= 0) return judge({ words: args.slice(dd + 1), redirects: [] }, depth + 1, ctx)
    const rest = skipOpts(args.slice(1), name === 'kubectl' ? KUBECTL_ARGS : DOCKER_ARGS)
    return rest.length > 1 ? judge({ words: rest.slice(1), redirects: [] }, depth + 1, ctx) : CLEAN
  }
  if (name === 'nsenter') {
    const rest = skipOpts(args, NSENTER_ARGS)
    return rest.length ? judge({ words: rest, redirects: [] }, depth + 1, ctx) : CLEAN
  }
  if (name === 'parallel') {
    const k = args.findIndex((a) => !a.dynamic && /^:::[:+]?$/.test(a.text))
    const cmd = skipOpts(k < 0 ? args : args.slice(0, k), set('-j', '--jobs', '-S', '--sshlogin', '--joblog', '-a', '--arg-file', '--delay', '--timeout'))
    // Đối số đầu vào được nối vào sau lệnh; không có thì đọc từ stdin.
    const inputs = k < 0 ? [DYN] : args.slice(k + 1).filter((a) => !/^:::[:+]?$/.test(a.text))
    const risk = risky(args.map((a) => a.text).join(' ')) ? UNREAD : CLEAN
    let r = worse(risk, joinedCmd(cmd, depth, ctx))
    for (const i of inputs) { r = worse(r, joinedCmd([...cmd, i], depth, ctx)); if (r.kind === 'danger') return r }
    return r
  }
  if (name === 'tmux') {
    const sub = args[0]
    if (!sub || sub.dynamic || !/^(?:send-keys|send|new-session|new|new-window|neww|split-window|splitw|respawn-pane|run-shell|run|if-shell|if|pipe-pane|pipep)$/.test(sub.text)) return null
    let keys = skipOpts(args.slice(1), TMUX_ARGS)
    if (/^send/.test(sub.text)) keys = keys.filter((w) => !/^(?:Enter|C-m|KPEnter)$/.test(w.text))
    return joinedCmd(keys, depth, ctx)
  }
  // screen -X stuff '<phím>': gõ chữ vào cửa sổ đang chạy shell. \n, \r, ^M là Enter.
  if (name === 'screen') {
    const x = args.findIndex((a) => !a.dynamic && a.text === '-X')
    // `stuff` đứng sau -X, có thể xen cờ như `-S phiên`.
    const st = x < 0 ? -1 : args.findIndex((a, i) => i > x && !a.dynamic && a.text === 'stuff')
    if (st < 0) return null
    const keys = args.slice(st + 1)
    if (keys.some((w) => w.dynamic)) return UNREAD
    return joinedCmd(keys.map((w) => ({ ...w, text: w.text.replace(/\\[nr]|\^M/g, '\n') })), depth, ctx)
  }
  return null
}

/** Shell đọc lệnh từ stdin: herestring, heredoc tĩnh thì đọc; pipe, tệp hay thân động thì không đọc hết. */
function stdinShell(c: Cmd, depth: number, ctx: Ctx): FloorResult {
  let r = CLEAN
  const here = c.redirects.find((rd) => rd.op === '<<<')
  if (here) r = worse(r, here.target.dynamic ? UNREAD : nested(here.target.text, depth + 1, ctx.cwd))
  if (c.heredoc) r = worse(r, worse(c.heredoc.dynamic ? UNREAD : CLEAN, nested(c.heredoc.text, depth + 1, ctx.cwd)))
  if (c.piped || c.redirects.some((rd) => rd.op === '<' || rd.op === '<>' || rd.op === '<&')) r = worse(r, UNREAD)
  return r
}

/** `sh -c`, `su -c`, hoặc shell đọc lệnh từ stdin (heredoc, herestring, pipe, tệp). */
function judgeShell(name: string, args: Word[], c: Cmd, depth: number, ctx: Ctx): FloorResult {
  let cmdArg: Word | null | undefined = null, script: Word | undefined
  if (name === 'su' || name === 'runuser') cmdArg = commandArg(args)
  else {
    let k = 0, hasC = false, hasS = false
    while (k < args.length) {
      const t = args[k]!.text
      if (args[k]!.dynamic || !/^[-+]/.test(t) || t === '-' || t === '+') break
      if (t === '--') { k++; break }
      if (t === '-o' || t === '+o' || t === '-O' || t === '+O') { k += 2; continue }
      if (/^-[A-Za-z]*c/.test(t)) hasC = true
      if (/^-[A-Za-z]*s/.test(t)) hasS = true
      k++
    }
    if (hasC) cmdArg = args[k]
    else if (!hasS) script = args[k]
  }
  if (cmdArg !== null) {
    if (!cmdArg) return CLEAN
    return cmdArg.dynamic ? UNREAD : nested(cmdArg.text, depth + 1, ctx.cwd)
  }
  // `-`, /dev/stdin…: đọc từ stdin như không có tệp.
  if (script && !script.dynamic && STDIN_PATHS.has(script.text.startsWith('/') ? norm(script.text) : script.text)) script = undefined
  // Chạy tệp script: tệp tĩnh ngoài phạm vi, đường dẫn động thì không đọc hết.
  if (script) return script.dynamic ? UNREAD : CLEAN
  return stdinShell(c, depth, ctx)
}

function judgeRm(args: Word[], cwd: string | null): FloorResult {
  let rec = false, dashdash = false, anyDyn = false
  const targets: Word[] = []
  for (const a of args) {
    if (!dashdash && !a.dynamic && a.text === '--') { dashdash = true; continue }
    if (!dashdash && a.text.length > 1 && a.text.startsWith('-')) {
      // Cờ có phần động có thể là -r.
      if (a.dynamic) rec = true
      else if (a.text.startsWith('--')) { if (a.text.length > 2 && 'recursive'.startsWith(a.text.slice(2))) rec = true }
      else if (/[rR]/.test(a.text)) rec = true
      continue
    }
    if (a.dynamic) anyDyn = true
    targets.push(a)
  }
  if (!rec) {
    // `rm $OPTS /`: biến có thể là -rf.
    return anyDyn && targets.some((t) => !t.dynamic && resolve(t, cwd).kind === 'danger') ? UNREAD : CLEAN
  }
  let r = CLEAN
  for (const t of targets) {
    const v = t.dynamic ? UNREAD : resolve(t, cwd)
    if (v.kind === 'danger') return v
    r = worse(r, v)
  }
  return r
}

/** Mẫu `-name` chỉ khớp một loại tệp: tối đa một `*` ở đầu, phần còn lại ít nhất 2 ký tự có chữ hoặc số (`*.log`, `__pycache__`). */
const narrowName = (p: string) => {
  if (!/^\*?[^*?[\]]+$/.test(p)) return false
  const rest = p.replace(/^\*/, '')
  return rest.length >= 2 && /[A-Za-z0-9]/.test(rest)
}
const FIND_NEG = set('!', '-not', '-o', '-or', ',')

function judgeFind(args: Word[], depth: number, ctx: Ctx): FloorResult {
  let k = 0
  while (k < args.length && !args[k]!.dynamic && /^-(?:[HLP]|O\d|D)$/.test(args[k]!.text)) k += args[k]!.text === '-D' ? 2 : 1
  const roots: Word[] = []
  while (k < args.length && !(args[k]!.text.startsWith('-') || args[k]!.text === '(' || args[k]!.text === '!')) roots.push(args[k++]!)
  if (!roots.length) roots.push(word('.'))
  const expr = args.slice(k)
  let deletes = expr.some((a) => !a.dynamic && a.text === '-delete')
  let r = CLEAN
  // -exec: bóc lệnh bọc; rm thì là xoá các gốc, lệnh khác (sh -c…) thì xét như lệnh với {} là động.
  for (let j = 0; j < expr.length; j++) {
    if (expr[j]!.dynamic || !/^-(?:exec|execdir|ok|okdir)$/.test(expr[j]!.text)) continue
    let e = j + 1
    while (e < expr.length && !(expr[e]!.text === ';' || expr[e]!.text === '+')) e++
    const ws = expr.slice(j + 1, e).map((w) => (w.text === '{}' ? DYN : w.text.includes('{}') ? { ...w, text: w.text.replaceAll('{}', '"$0"') } : w))
    const head = unwrap(ws).words[0]
    if (head && !head.dynamic && base(head.text) === 'rm') {
      deletes = true
      // `-exec rm -rf ~ +`: đích ghi thẳng cũng bị xoá. {} là các gốc, đã xét riêng.
      r = worse(r, judge({ words: expr.slice(j + 1, e).filter((w) => w.text !== '{}'), redirects: [] }, depth + 1, ctx))
    } else if (ws.length) r = worse(r, judge({ words: ws, redirects: [] }, depth + 1, ctx))
    j = e
  }
  const exprDyn = expr.some((a) => a.dynamic)
  if (!deletes && !exprDyn) return r
  // Lọc theo một loại tệp (`-name "*.log"`), không phủ định: chỉ xoá một phần nên gốc là home thì không tính.
  const narrow = !expr.some((a) => FIND_NEG.has(a.text)) && expr.some((a, j) => (a.text === '-name' || a.text === '-iname') && !!expr[j + 1] && !expr[j + 1]!.dynamic && narrowName(expr[j + 1]!.text))
  for (const t of roots) {
    let v = t.dynamic ? UNREAD : resolve(t, ctx.cwd)
    if (narrow && v.kind === 'danger' && v.rule === 'home') v = CLEAN
    if (v.kind === 'danger') return deletes ? v : UNREAD
    r = worse(r, deletes ? v : v.kind === 'unreadable' ? UNREAD : CLEAN)
  }
  return r
}

/** Chuỗi chạy như lệnh (`sh -c`, `eval`, heredoc vào shell): đọc lại như shell con. Quá dài hay không đọc được thì không đọc hết. */
function nested(src: string, depth: number, cwd: string | null): FloorResult {
  if (src.length > MAX_NESTED) return UNREAD
  try {
    return analyze(src, depth, cwd, UNREAD)
  } catch (e) {
    if (e instanceof OverBudget) throw e
    return UNREAD
  }
}

// ---------------------------------------------------------------- Fork bomb

const FN_DEF = /(?:^|[\s;&|(){}])(?:function\s{1,8})?([\w:.-]{1,32})\s{0,8}\(\s{0,8}\)\s{0,8}\{|(?:^|[\s;&|(){}])function\s{1,8}([\w:.-]{1,32})\s{1,8}\{/g
const LOOP = /\b(?:while\s{1,8}(?:true|:)|until\s{1,8}false)\s{0,8}[;\n]\s{0,8}do\b/g
/** `&` chạy nền, không tính `&&`, `>&`, `&>`. */
const BG = (s: string) => s.replace(/&&|>&|&>/g, '').includes('&')

function forkBomb(src: string): boolean {
  for (const m of src.matchAll(FN_DEF)) {
    const name = m[1] ?? m[2]!
    const from = m.index + m[0].length
    const close = src.indexOf('}', from)
    const body = src.slice(from, close < 0 ? Math.min(src.length, from + 400) : Math.min(close, from + 400)).replace(/\s+/g, '')
    if (body.includes(`${name}|${name}`) && BG(body)) return true
  }
  for (const m of src.matchAll(LOOP)) {
    const from = m.index + m[0].length
    const end = src.indexOf('done', from)
    const body = src.slice(from, end < 0 ? Math.min(src.length, from + 400) : Math.min(end, from + 400))
    if (BG(body) && !/\bwait\b/.test(body)) return true
  }
  return false
}

// ---------------------------------------------------------------- Thư mục làm việc

/** Thư mục sau lệnh `p` nếu `p` là cd/pushd/popd chạy ở `cwd`; `undefined` nếu `p` không phải cd. */
function cdResult(p: Cmd, cwd: string | null, cdpath = false): string | null | undefined {
  let words: Word[]
  try { words = unwrap(p.words).words } catch { return null }
  const h = words[0]
  if (!h || h.dynamic) return undefined
  const name = base(h.text)
  if (name === 'popd') return null
  if (name !== 'cd' && name !== 'pushd') return undefined
  // cd trong pipe chạy ở shell con; CDPATH đổi nơi cd tới.
  if (p.piped || p.words.some((w) => w.text.startsWith('CDPATH='))) return null
  const t = words.slice(1).find((a) => !isFlag(a))
  if (!t) return '~'
  if (t.dynamic || t.glob || t.text === '-' || t.text.startsWith('+')) return null
  if (isAbs(t.text)) return norm(t.text)
  // CDPATH (đặt ở đâu đó trong lệnh) đổi nơi cd tương đối tới.
  return cwd === null || cdpath ? null : norm(`${cwd}/${t.text}`)
}

/** Tên hàm định nghĩa trong lệnh: `f() {…}`, `function f {…}`. */
const FN_NAME = /(?:^|[\s;&|(){}])([\w:.-]{1,64})\s{0,8}\(\s{0,8}\)|(?:^|[\s;&|(){}])function\s{1,8}([\w:.-]{1,64})/g

/** Lệnh không phải cd nhưng có thể đổi thư mục: gọi hàm định nghĩa trong lệnh, `source`, `.`, `eval`. */
function changesCwd(p: Cmd, fns: ReadonlySet<string>): boolean {
  let words: Word[]
  try { words = unwrap(p.words).words } catch { return true }
  const h = words[0]
  if (!h || h.dynamic) return !!h
  const name = base(h.text)
  return fns.has(h.text) || name === 'source' || name === '.' || name === 'eval'
}

// ---------------------------------------------------------------- Đầu vào

/**
 * Đọc rồi xét từng lệnh. Bộ đọc hay bộ xét ném lỗi giữa chừng thì vẫn giữ kết quả các lệnh đã xét, rồi lấy nặng hơn với `onError`.
 * Thư mục làm việc: `cd` tĩnh chỉ có hiệu lực cho các lệnh nối ngay sau bằng `&&`; lệnh mở đầu chuỗi khác chạy ở thư mục ban đầu,
 * hoặc ở thư mục không biết nếu trước đó đã có `cd` (có thể đã chạy, có thể không).
 */
function analyze(src: string, depth: number, initial: string | null, onError: FloorResult): FloorResult {
  if (depth > MAX_DEPTH) throw new OverBudget()
  tick()
  if (forkBomb(src)) return danger('forkbomb')
  const cmds: Cmd[] = []
  let r = CLEAN
  try {
    scan(src, 0, depth, null, cmds)
  } catch (e) {
    if (e instanceof OverBudget) throw e
    r = e instanceof Hidden ? UNREAD : onError
  }
  const cwdOf = new Map<Cmd, string | null>()
  const cdpath = src.includes('CDPATH')
  const fns = new Set(Array.from(src.matchAll(FN_NAME), (m) => m[1] ?? m[2]!))
  let sawCd = false
  for (const c of cmds) {
    const p = c.chainPrev
    let cwd: string | null = sawCd ? null : initial
    if (p && cwdOf.has(p)) {
      const pc = cwdOf.get(p)!
      const after = cdResult(p, pc, cdpath)
      cwd = after === undefined ? (changesCwd(p, fns) ? null : pc) : after
    }
    cwdOf.set(c, cwd)
    try {
      r = worse(r, judge(c, depth, { cwd }))
    } catch (e) {
      if (e instanceof OverBudget) throw e
      r = worse(r, onError)
    }
    if (r.kind === 'danger') return r
    if (cdResult(c, cwd) !== undefined) sawCd = true
  }
  return r
}

/**
 * Xét một lệnh shell. Lấy kết quả nặng nhất giữa các lệnh: nguy hiểm > không đọc hết > sạch.
 * `cwd`: thư mục làm việc của tool; thiếu thì là home, đường tương đối thì không biết.
 */
export function shellFloor(command: string, cwd?: string): FloorResult {
  // Không đọc được thì dò chữ thô không thấy tên lệnh bị cắt (`g${z}it`): có `$` hay backtick là không đọc hết.
  const fallback = risky(command) || /[$`]/.test(command) ? UNREAD : CLEAN
  if (command.length > MAX_LEN) return fallback
  work = 0
  wordCount = 0
  const start = !cwd ? '~' : isAbs(cwd) ? norm(cwd) : null
  try {
    return analyze(command, 0, start, fallback)
  } catch (e) {
    return e instanceof OverBudget ? UNREAD : fallback
  }
}

// ---------------------------------------------------------------- Lệnh mạng (GĐ 3, mục 3.7)

export interface ShellNet { /** Gửi dữ liệu hoặc thay đổi thứ ở ngoài máy. */ sends: boolean; /** Có tải nội dung từ mạng về. */ fetches: boolean }

/** Lệnh luôn nói chuyện với máy khác. */
const REMOTE_CLIENTS = set('ssh', 'scp', 'sftp', 'ftp', 'lftp', 'gh', 'glab', 'aws', 'gcloud', 'az', 'kubectl', 'vercel', 'wrangler', 'nc', 'ncat', 'socat', 'telnet', 'rclone')
const MAILERS = set('sendmail', 'mail', 'mailx')
const INTERPRETERS = /^(?:python[\d.]*|node|perl|ruby|php|deno|bun)$/
const GIT_ARGS = set('-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path')
const GIT_FETCH = set('clone', 'pull', 'fetch', 'ls-remote', 'submodule')
/** Cờ ngắn của curl ăn phần còn lại của cụm (hoặc từ kế) làm giá trị. */
const CURL_VALUE = 'AbcCDeEhHmoPQrtuUwxyYz'
const SAFE_METHOD = /^(?:GET|HEAD|OPTIONS)$/i
/** Bấm chuột, gõ phím trên màn hình của máy: đi vòng `computer_act` và `browser_act`. */
const SCREEN_DRIVERS = set('xdotool', 'ydotool', 'xte', 'xvkbd', 'wmctrl')
/** Cổng gỡ lỗi của trình duyệt trên máy: ai nối vào là điều khiển được trình duyệt. */
const CDP = /(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):92\d\d(?!\d)/
const BROWSERS = /^(?:chromium(?:-browser)?|google-chrome(?:-stable)?|headless_shell)$/
/** Lệnh làm việc với tệp: đối số trùng tên lệnh (`ls aws docs`) là tên thư mục. */
const FILE_OPS = set('ls', 'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'cat', 'touch', 'tar', 'zip', 'unzip', 'du', 'chmod', 'chown', 'ln', 'stat', 'cd', 'diff', 'head', 'tail', 'wc')
/** Lệnh lạ có một từ phía sau là lệnh này thì xét lại từ đó (`xvfb-run git push`, `coproc curl …`). */
const netRerun = (n: string) => n === 'git' || n === 'curl' || n === 'wget' || n === 'npm' || n === 'pnpm' || n === 'yarn' || n === 'docker' || n === 'twine'
  || REMOTE_CLIENTS.has(n) || SCREEN_DRIVERS.has(n) || SHELLS.has(n) || BROWSERS.test(n)

interface NetAcc extends ShellNet { /** Có trình thông dịch đọc mã từ pipe. */ pipedCode: boolean; /** Có chạy tệp, `source` hay shell đọc từ ngoài: mã vừa tải về chạy được trong cùng lệnh. */ runsCode: boolean }

const both = (a: NetAcc) => { a.sends = true; a.fetches = true }
const fed = (c: Cmd) => !!c.piped || !!c.heredoc || c.redirects.some((r) => r.op === '<' || r.op === '<>' || r.op === '<&' || r.op === '<<<')

function netString(src: string, depth: number, acc: NetAcc): void {
  try {
    if (src.length > MAX_NESTED && depth > 0) throw new Unreadable()
    const cmds: Cmd[] = []
    scan(src, 0, depth, null, cmds)
    for (const c of cmds) netCmd(c, depth, acc)
  } catch (e) {
    if (!(e instanceof Unreadable)) throw e
    // Không đọc được thì không biết nó làm gì.
    both(acc)
  }
}

/** Phần lệnh đứng trong đối số của lệnh khác (`find -exec`, `npx`, `docker exec`…). */
function netWords(words: Word[], c: Cmd, depth: number, acc: NetAcc): void {
  if (words.length) netCmd({ ...c, words, redirects: c.redirects }, depth + 1, acc)
}

function netCmd(c: Cmd, depth: number, acc: NetAcc): void {
  if (depth > MAX_DEPTH) throw new OverBudget()
  tick()
  if (c.redirects.some((r) => /^\/dev\/(?:tcp|udp)\//.test(r.target.text))) both(acc)
  const u = unwrap(c.words)
  let words = u.words
  if (!words.length) return
  if (u.xargs) words = [...words, DYN]
  const [head, ...args] = words as [Word, ...Word[]]
  // Tên lệnh động: không biết lệnh gì.
  if (head.dynamic) { acc.sends = true; return }
  // `vercel@latest` là vercel.
  const name = base(head.text).replace(/(?<=.)@.*$/, '')
  if (DATA.has(name)) return
  if (name === 'make' || (/^[gmn]?awk$/.test(name) && args.some((a) => a.text.startsWith('-f'))) || name === 'source' || name === '.' || (head.text.includes('/') && !/^\/(?:usr|bin|sbin|opt)\//.test(head.text))) acc.runsCode = true
  if (SCREEN_DRIVERS.has(name)) { acc.sends = true; return }
  if (BROWSERS.test(name)) return both(acc)
  if (name === 'trap') { if (positional0(args)) netString(positional0(args)!.text, depth + 1, acc); return }
  const dynamic = args.some((a) => a.dynamic)
  const positional = args.filter((a) => a.dynamic || !a.text.startsWith('-'))
  const has = (...subs: string[]) => args.some((a) => !a.dynamic && subs.includes(a.text))
  const joined = (ws: Word[]) => {
    if (ws.some((w) => w.dynamic)) acc.sends = true
    netString(ws.map((w) => w.text).join(' '), depth + 1, acc)
  }

  if (SHELLS.has(name) || name === 'su' || name === 'runuser') return netShell(name, args, c, depth, acc)
  if (INTERPRETERS.test(name)) {
    const runsOwn = args.some((a) => /^-(?:c|m|e)$/.test(a.text)) || positional.some((a) => a.text !== '-')
    if (!runsOwn && fed(c)) acc.pipedCode = true
    if (!args.some((a) => /^-(?:c|m|e)$/.test(a.text)) ? positional.some((a) => a.text !== '-') : dynamic) acc.runsCode = true
    const m = args.findIndex((a) => a.text === '-m')
    if (m >= 0 && args[m + 1]?.text === 'twine') netWords(args.slice(m + 1), c, depth, acc)
    return
  }
  if (name === 'curl') return netCurl(args, acc)
  if (name === 'wget') {
    acc.fetches = true
    const writes = args.some((a, i) => /^--(?:post|body)/.test(a.text)
      || (a.text.startsWith('--method') && !SAFE_METHOD.test(a.text.includes('=') ? a.text.slice(a.text.indexOf('=') + 1) : (args[i + 1]?.text ?? '')))
      || ((a.text === '-e' || a.text === '--execute') && /post|body|method/i.test(args[i + 1]?.text ?? '')))
    if (writes || dynamic) acc.sends = true
    return
  }
  if (name === 'http' || name === 'https' || name === 'httpie' || name === 'xh') {
    acc.fetches = true
    const method = positional[0] && /^[A-Z]+$/.test(positional[0].text) ? positional[0].text : null
    const items = positional.slice(method ? 2 : 1)
    if (dynamic || fed(c) || (method && !SAFE_METHOD.test(method)) || has('-f', '--form', '--multipart') || args.some((a) => a.text.startsWith('--raw'))
      || items.some((a) => /@|:=|(?<!=)=(?!=)/.test(a.text))) acc.sends = true
    return
  }
  if (name === 'git') {
    let k = 0
    while (k < args.length && !args[k]!.dynamic && args[k]!.text.startsWith('-')) {
      if (args[k]!.text === '-c' && /^alias\./.test(args[k + 1]?.text ?? '')) acc.sends = true
      k += GIT_ARGS.has(args[k]!.text) ? 2 : 1
    }
    const sub = args[k]
    if (!sub) return
    const rest = args.slice(k + 1)
    if (sub.dynamic || ['push', 'send-email', 'send-pack'].includes(sub.text) || ((sub.text === 'lfs' || sub.text === 'subtree') && has('push'))) acc.sends = true
    if (sub.text === 'config' && rest.findIndex((a) => a.text.startsWith('alias.')) >= 0 && !rest.at(-1)!.text.startsWith('alias.')) acc.sends = true
    // Lệnh con chạy một lệnh shell khác.
    if (sub.text === 'submodule') { const f = rest.findIndex((a) => a.text === 'foreach'); if (f >= 0) joined(skipOpts(rest.slice(f + 1))) }
    if (sub.text === 'bisect' && rest[0]?.text === 'run') netWords(rest.slice(1), c, depth, acc)
    if (sub.text === 'rebase') {
      rest.forEach((a, i) => {
        const inline = /^(?:--exec=|-x(?=.))/.exec(a.text)
        if (inline) joined([{ text: a.text.slice(inline[0].length), dynamic: a.dynamic }])
        else if ((a.text === '-x' || a.text === '--exec') && rest[i + 1]) joined([rest[i + 1]!])
      })
    }
    if (GIT_FETCH.has(sub.text) || (sub.text === 'remote' && has('update'))) acc.fetches = true
    return
  }
  // Lệnh con dựng lúc chạy (`npm $X`, `… | xargs npm`): không biết có gửi không.
  if (['npm', 'pnpm', 'yarn', 'bun', 'docker', 'podman', 'terraform'].includes(name) && positional[0]?.dynamic) acc.sends = true
  if (name === 'npm' || name === 'pnpm' || name === 'yarn' || name === 'bun') {
    if (has('publish', 'unpublish', 'deprecate', 'dist-tag')) acc.sends = true
    if (positional[0] && (REMOTE_CLIENTS.has(positional[0].text) || positional[0].text === 'twine')) netWords(args.slice(args.indexOf(positional[0])), c, depth, acc)
    const k = args.findIndex((a) => a.text === 'dlx' || a.text === 'exec' || a.text === 'x')
    if (k >= 0) netWords(skipOpts(args.slice(k + 1)), c, depth, acc)
    return
  }
  if (name === 'npx' || name === 'bunx') return netWords(skipOpts(args, set('-p', '--package')), c, depth, acc)
  if (name === 'twine') { if (has('upload')) acc.sends = true; return }
  if (name === 'docker' || name === 'podman') {
    if (has('push', '--push')) acc.sends = true
    if (has('pull')) acc.fetches = true
    const sub = args[0]
    if (sub && (sub.text === 'exec' || sub.text === 'run')) netWords(skipOpts(args.slice(1), DOCKER_ARGS).slice(1), c, depth, acc)
    return
  }
  if (name === 'terraform') { if (has('apply', 'destroy', 'import')) both(acc); return }
  if (name === 'rsync') { if (positional.some((a) => a.dynamic || /^[^/]*:|^rsync:\/\//.test(a.text))) both(acc); return }
  if (REMOTE_CLIENTS.has(name)) return both(acc)
  if (MAILERS.has(name)) { acc.sends = true; return }
  if (name === 'eval') return joined(args)
  if (name === 'script') { const s = commandArg(args); if (s) joined([s]); return }
  if (name === 'find') {
    for (let j = 0; j < args.length; j++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[j]!.text)) continue
      let e = j + 1
      while (e < args.length && !(args[e]!.text === ';' || args[e]!.text === '+')) e++
      netWords(args.slice(j + 1, e), c, depth, acc)
      j = e
    }
    return
  }
  if (name === 'parallel') {
    const k = args.findIndex((a) => /^:::[:+]?$/.test(a.text))
    return joined(skipOpts(k < 0 ? args : args.slice(0, k), set('-j', '--jobs', '-S', '--sshlogin', '--joblog', '-a', '--arg-file', '--delay', '--timeout')))
  }
  if (name === 'tmux' || name === 'screen') {
    const k = args.findIndex((a) => /^(?:send-keys|send|new-session|new|new-window|neww|split-window|splitw|respawn-pane|run-shell|run|if-shell|pipe-pane|stuff)$/.test(a.text))
    if (k >= 0) joined(skipOpts(args.slice(k + 1), TMUX_ARGS).filter((w) => !/^(?:Enter|C-m|KPEnter)$/.test(w.text)))
    return
  }
  // `uv run`, `bundle exec`, `op run -- …`: phần sau là lệnh thật.
  // Xét mọi chỗ khớp: giá trị của một cờ cũng có thể trùng tên lệnh (`xvfb-run -e git git push`).
  if (!FILE_OPS.has(name)) args.forEach((a, i) => { if (!a.dynamic && i < args.length - 1 && netRerun(base(a.text))) netWords(args.slice(i), c, depth, acc) })
  const dd = args.findIndex((a) => a.text === '--')
  if (dd >= 0) return netWords(args.slice(dd + 1), c, depth, acc)
  if (args[0]?.text === 'run' || args[0]?.text === 'exec') netWords(skipOpts(args.slice(1)), c, depth, acc)
}

function netShell(name: string, args: Word[], c: Cmd, depth: number, acc: NetAcc): void {
  let cmdArg: Word | null | undefined = null, script: Word | undefined
  if (name === 'su' || name === 'runuser') cmdArg = commandArg(args)
  else {
    let k = 0, hasC = false, hasS = false
    while (k < args.length) {
      const t = args[k]!.text
      if (args[k]!.dynamic || !/^[-+]/.test(t) || t === '-' || t === '+') break
      if (t === '--') { k++; break }
      if (t === '-o' || t === '+o' || t === '-O' || t === '+O') { k += 2; continue }
      if (/^-[A-Za-z]*c/.test(t)) hasC = true
      if (/^-[A-Za-z]*s/.test(t)) hasS = true
      k++
    }
    if (hasC) cmdArg = args[k]
    else if (!hasS) script = args[k]
  }
  if (cmdArg !== null) {
    if (cmdArg?.dynamic) acc.sends = true
    else if (cmdArg) netString(cmdArg.text, depth + 1, acc)
    return
  }
  if (script && !STDIN_PATHS.has(script.text)) { acc.runsCode = true; if (script.dynamic) acc.sends = true; return }
  // Đọc lệnh từ stdin: đọc được thì xét, còn pipe hay tệp thì coi là gửi.
  const here = c.redirects.find((r) => r.op === '<<<')
  if (here) { if (here.target.dynamic) acc.sends = true; netString(here.target.text, depth + 1, acc) }
  if (c.heredoc) { if (c.heredoc.dynamic) acc.sends = true; netString(c.heredoc.text, depth + 1, acc) }
  if (c.piped || c.redirects.some((r) => r.op === '<' || r.op === '<>' || r.op === '<&')) acc.sends = true
  // Không có gì trong lệnh để đọc (`tee >(bash)`): nó chạy thứ đưa vào từ ngoài.
  if (!here && !c.heredoc) acc.runsCode = true
}

function netCurl(args: Word[], acc: NetAcc): void {
  acc.fetches = true
  const method = (m: Word | undefined) => { if (!m || m.dynamic || !SAFE_METHOD.test(m.text)) acc.sends = true }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!, t = a.text
    // Địa chỉ, header hay dữ liệu dựng lúc chạy có thể chở nội dung ra ngoài.
    if (a.dynamic) { acc.sends = true; continue }
    if (t.startsWith('--')) {
      if (/^--(?:data|json|upload|form|config|url-query)/.test(t)) acc.sends = true
      else if (/^--(?:proxy-)?header(?:=|$)/.test(t)) {
        const v = t.includes('=') ? word(t.slice(t.indexOf('=') + 1)) : args[++i]
        if (!v || v.dynamic || v.text.startsWith('@')) acc.sends = true
      }
      else if (t.startsWith('--request=')) method(word(t.slice(10)))
      else if (t === '--request') method(args[++i])
      continue
    }
    if (!t.startsWith('-')) continue
    for (let j = 1; j < t.length; j++) {
      const f = t[j]!
      if ('dTFK'.includes(f)) { acc.sends = true; break }
      if (f === 'X') { method(j + 1 < t.length ? word(t.slice(j + 1)) : args[++i]); break }
      if (CURL_VALUE.includes(f)) {
        const v = j + 1 < t.length ? word(t.slice(j + 1)) : args[++i]
        if (v?.dynamic || (f === 'H' && v?.text.startsWith('@'))) acc.sends = true
        break
      }
    }
  }
}

/** Đối số đầu tiên không phải cờ. */
const positional0 = (args: Word[]) => args.find((a) => a.dynamic || !a.text.startsWith('-'))

/** Lệnh shell có gửi ra ngoài hay tải từ mạng không. Không đọc được thì coi là cả hai. */
export function shellNet(command: string): ShellNet {
  const acc: NetAcc = { sends: false, fetches: false, pipedCode: false, runsCode: false }
  work = 0
  wordCount = 0
  if (command.length > MAX_LEN) both(acc)
  else {
    netString(command, 0, acc)
    if (CDP.test(command.replace(/[\\'"]/g, ''))) acc.sends = true
  }
  return { sends: acc.sends || (acc.fetches && (acc.pipedCode || acc.runsCode)), fetches: acc.fetches }
}
