export type PseudoKind = 'khach' | 'nguoi' | 'bot'
export interface RedactCounts { secrets: number; pii: number; names: number }

const LABEL: Record<PseudoKind, string> = { khach: 'Khách', nguoi: 'Người', bot: 'Bot' }

/** Ánh xạ tên thật sang mã ổn định. Chỉ ở bộ nhớ: không bao giờ ghi ra tệp. */
export class Pseudonyms {
  private map = new Map<string, string>()
  private count: Record<PseudoKind, number> = { khach: 0, nguoi: 0, bot: 0 }
  add(real: string, kind: PseudoKind): string {
    const key = real.trim().toLowerCase()
    const had = this.map.get(key)
    if (had) return had
    const n = ++this.count[kind]
    const code = kind === 'bot' ? `Bot ${String.fromCharCode(64 + n)}` : `${LABEL[kind]} ${n}`
    this.map.set(key, code)
    return code
  }
  /** [tên thật (chữ thường), mã], tên dài trước. */
  entries(): Array<[string, string]> { return [...this.map.entries()].sort((a, b) => b[0].length - a[0].length) }
}

export interface RedactCtx { redactSecrets(t: string): string; pseudo: Pseudonyms }

const CARD = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/gu
const EMAIL = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu
const PHONE = /(?<![\w+])(?:\+\d{1,3}[\s.-]?|0)(?:\d[\s.-]?){8,11}\d(?!\w)/gu
const URL_TOKEN = /([?&](?:token|access_token|api_key|apikey|key|secret|sig|signature)=)[^&\s"']{8,}/giu
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const MASK = /\[khoá bị che · \d+ ký tự\]/g

export function redactForCapture(text: string, ctx: RedactCtx): { text: string; counts: RedactCounts } {
  const counts: RedactCounts = { secrets: 0, pii: 0, names: 0 }
  let t = ctx.redactSecrets(text)
  counts.secrets = (t.match(MASK) ?? []).length - (text.match(MASK) ?? []).length
  const sub = (re: RegExp, to: string | ((m: string, ...g: string[]) => string)) => { t = t.replace(re, (...a) => { counts.pii++; return typeof to === 'string' ? to : to(...(a as [string, ...string[]])) }) }
  sub(CARD, '[mã thẻ]'); sub(EMAIL, '[email]'); sub(PHONE, '[số điện thoại]'); sub(URL_TOKEN, (_m, p) => `${p}[token]`)
  for (const [real, code] of ctx.pseudo.entries()) {
    t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(real)}(?![\\p{L}\\p{N}])`, 'giu'), () => { counts.names++; return code })
  }
  return { text: t, counts }
}
