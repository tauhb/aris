// Tham chiếu biến {{...}} trong ô chữ. Tệp lá (không import gì) để workflows.ts và formula/ cùng dùng mà không nhập vòng.
export interface VarRef { raw: string; stepId: string | 'run'; path: string[] }

const splitPath = (rest: string) => (rest ? rest.slice(1).split('.').map((x) => x.trim()) : [])
const isWs = (ch: string) => /\s/.test(ch)

export interface VarMatch { index: number; raw: string; head: string; rest: string }

/** Phần trong `{{…}}` (không có `{` `}`): đầu biến (đã cắt khoảng trắng) và đường dẫn thô `.a.b` (giữ khoảng trắng thừa). Sai cú pháp thì null. */
function parseInner(c: string): { head: string; rest: string } | null {
  let k = 0
  while (k < c.length && isWs(c[k]!)) k++
  if (k >= c.length || c[k] === '.') return null
  const parts = c.slice(k).split('.')
  const segs = parts.slice(1)
  if (segs.some((x) => x.length === 0)) return null
  return { head: parts[0]!.trimEnd(), rest: segs.length ? `.${segs.join('.')}` : '' }
}

/**
 * Quét biến `{{ đầu . đường dẫn }}` trong thời gian tuyến tính (không dùng regex lùi): lấy đoạn tới `}}` đầu tiên không chứa `{` hay `}`
 * rồi tách bằng mã. Biến sai cú pháp thì bỏ qua (giữ nguyên chữ).
 */
export function scanVars(text: string): VarMatch[] {
  const out: VarMatch[] = []
  let i = text.indexOf('{{')
  while (i >= 0) {
    let j = i + 2
    while (j < text.length && text[j] !== '{' && text[j] !== '}') j++
    if (text[j] === '}' && text[j + 1] === '}') {
      const p = parseInner(text.slice(i + 2, j))
      if (p) { out.push({ index: i, raw: text.slice(i, j + 2), ...p }); i = text.indexOf('{{', j + 2); continue }
    }
    i = text.indexOf('{{', i + 1)
  }
  return out
}

/** Thay từng biến: `fn(chữ gốc, đầu, đường dẫn thô)`; trả lại chữ gốc thì giữ nguyên. */
export function replaceVars(text: string, fn: (all: string, head: string, rest: string) => string): string {
  let out = ''
  let at = 0
  for (const m of scanVars(text)) { out += text.slice(at, m.index) + fn(m.raw, m.head, m.rest); at = m.index + m.raw.length }
  return out + text.slice(at)
}

export function varsIn(text: string): VarRef[] {
  return scanVars(text).map((m) => ({ raw: m.raw, stepId: m.head, path: splitPath(m.rest) }))
}
