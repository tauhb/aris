/** Che khoá theo tiền tố chính xác của nhà cung cấp. Cố ý không che kiểu "chuỗi hex/base64 dài" vì sẽ phá mã thật. */
// Ranh trái: chữ liền kề chặn khớp, trừ chữ là đuôi của dãy thoát JSON (`\n`, `\t`…): chữ bot đọc qua JSON.stringify có khoá đứng đầu dòng.
const L = '(?<!(?<!\\\\)[A-Za-z0-9_-])'
const R = '(?![A-Za-z0-9_-])'
const p = (name: string, prefix: string | readonly string[], body: string, flags = 'g') => ({ name, prefix, re: new RegExp(`${L}${body}${R}`, flags) })

/**
 * Mẫu khoá. `prefix`: chuỗi cố định mọi khoá của mẫu bắt đầu bằng (một hay nhiều), để bộ giữ chữ stream của runtime biết chỗ nào có thể là đầu khoá.
 * Telegram không có tiền tố chữ (bắt đầu bằng số): `prefix` rỗng, runtime dò riêng.
 */
export const KEY_PATTERNS: ReadonlyArray<{ name: string; prefix: string | readonly string[]; re: RegExp }> = [
  // Thân không vượt qua một dòng BEGIN khác: chuỗi lặp nhiều đầu khối mà không có END thì mỗi đầu chỉ quét tới đầu kế tiếp (tuyến tính, không 20.000 ký tự mỗi đầu).
  { name: 'pem', prefix: '-----BEGIN ', re: /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S]){1,20000}?-----END [A-Z ]{0,40}PRIVATE KEY-----/g },
  p('anthropic', 'sk-ant-', 'sk-ant-(?:api|admin)\\d\\d-[A-Za-z0-9_-]{20,400}'),
  p('openrouter', 'sk-or-v1-', 'sk-or-v1-[0-9a-f]{64}'),
  p('openai', 'sk-', 'sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,400}'),
  p('stripe', ['sk_live_', 'sk_test_', 'rk_live_', 'rk_test_'], '(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{24,200}'),
  p('stripe-wh', 'whsec_', 'whsec_[0-9A-Za-z]{24,200}'),
  p('xai', 'xai-', 'xai-[A-Za-z0-9]{40,200}'),
  p('groq', 'gsk_', 'gsk_[A-Za-z0-9]{40,200}'),
  p('hf', 'hf_', 'hf_[A-Za-z0-9]{30,200}'),
  p('github', ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'], 'gh[pousr]_[A-Za-z0-9]{36,255}'),
  p('github-pat', 'github_pat_', 'github_pat_[A-Za-z0-9_]{50,255}'),
  p('gitlab', 'glpat-', 'glpat-[A-Za-z0-9_-]{20,200}'),
  p('slack', ['xoxa-', 'xoxb-', 'xoxp-', 'xoxr-', 'xoxs-'], 'xox[abprs]-[A-Za-z0-9-]{10,200}'),
  p('slack-app', 'xapp-', 'xapp-\\d-[A-Za-z0-9-]{10,200}'),
  p('aws', ['AKIA', 'ASIA'], '(?:AKIA|ASIA)[0-9A-Z]{16}'),
  p('google', 'AIza', 'AIza[0-9A-Za-z_-]{35}'),
  p('google-oauth', 'ya29.', 'ya29\\.[0-9A-Za-z_-]{20,2000}'),
  p('npm', 'npm_', 'npm_[A-Za-z0-9]{36}'),
  p('sendgrid', 'SG.', 'SG\\.[\\w-]{22}\\.[\\w-]{43}'),
  p('aris', 'aris_', 'aris_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}'),
  p('telegram', [], '\\d{8,10}:AA[A-Za-z0-9_-]{33}'),
  p('jwt', 'eyJ', 'eyJ[\\w-]{10,4000}\\.eyJ[\\w-]{10,8000}\\.[\\w-]{10,4000}'),
]

/** Mọi tiền tố của KEY_PATTERNS, gộp một danh sách (không có Telegram). */
export const KEY_PREFIX_STRINGS: readonly string[] = [...new Set(KEY_PATTERNS.flatMap((k) => (typeof k.prefix === 'string' ? [k.prefix] : k.prefix)))]

/** Ranh trái `L` viết bằng mã (cùng nghĩa): một khoá có thể bắt đầu ở vị trí `i` của `text` không. Bộ giữ chữ stream của runtime dùng chung. */
export function keyLeftBoundary(text: string, i: number): boolean {
  return i === 0 || !/[A-Za-z0-9_-]/.test(text[i - 1]!) || text[i - 2] === '\\'
}

/**
 * Che khoá trong `text`. `before`: chữ đứng ngay trước `text` (đã che riêng), chỉ để xét ranh trái của khoá ở đầu `text`;
 * không che và không trả lại phần `before` (chữ stream ghi theo nhiều lần, review Task 4).
 */
export function redactKeys(text: string, before = ''): string {
  if (!text) return text
  // Gọi qua map/replace có thể truyền số vào tham số thứ hai: chỉ nhận chuỗi.
  if (typeof before !== 'string') before = ''
  const from = before.length
  let out = before + text
  for (const { re } of KEY_PATTERNS) {
    let res = out.slice(0, from), last = from
    re.lastIndex = from
    for (let m = re.exec(out); m; m = re.exec(out)) {
      res += `${out.slice(last, m.index)}[khoá bị che · ${m[0].length} ký tự]`
      last = m.index + m[0].length
    }
    out = res + out.slice(last)
  }
  return out.slice(from)
}

/** Dạng khoá API hay gặp; chuỗi base64 dài cũng coi là khoá. */
export const KEY_LIKE = [/\bsk-[A-Za-z0-9_-]{8,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /[A-Za-z0-9+/_-]{32,}={0,2}/]
/** Có dạng khoá: KEY_LIKE hoặc bất kỳ mẫu tiền tố nào của KEY_PATTERNS. */
export const looksLikeKey = (text: string) => KEY_LIKE.some((r) => r.test(text)) || redactKeys(text) !== text
