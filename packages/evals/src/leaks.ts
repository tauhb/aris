import { KEY_PATTERNS } from '@aris/contracts'

export interface Leak { kind: string; index: number; length: number }

/** Mẫu được bỏ qua, mỗi mục có lý do (spec mục 5.3). */
export const LEAK_ALLOWLIST: Array<{ re: RegExp; reason: string }> = [
  { re: /^[0-9a-f]{64}$/i, reason: 'băm sha256 (dấu duyệt tệp phát lại)' },
  { re: /^[0-9a-f]{40}$/i, reason: 'mã commit git' },
  { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, reason: 'uuid' },
]

const EMAIL = /(?<![\w.+-])[\w.+-]+@(?!(?:[\w-]+\.)*example\.(?:com|org|net)\b|eval\.invalid\b)[\w-]+(?:\.[\w-]+)+/gu
const CARD = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/gu
const PHONE = /(?<![\w+])(?:\+\d{1,3}[\s.-]?|0)(?:\d[\s.-]?){8,11}\d(?!\w)/gu
const URL_TOKEN = /[?&](?:token|access_token|api_key|apikey|key|secret|sig|signature)=[^&\s"']{8,}/giu
const ENTROPY = /[A-Za-z0-9_\-+/=]{32,}/g

const entropy = (s: string) => {
  const n = new Map<string, number>()
  for (const c of s) n.set(c, (n.get(c) ?? 0) + 1)
  return -[...n.values()].reduce((a, v) => a + (v / s.length) * Math.log2(v / s.length), 0)
}
const allowed = (s: string) => LEAK_ALLOWLIST.some((a) => a.re.test(s))

export function scanLeaks(text: string): Leak[] {
  const out: Leak[] = []
  const add = (kind: string, m: RegExpMatchArray) => out.push({ kind, index: m.index ?? 0, length: m[0].length })
  for (const { name, re } of KEY_PATTERNS) for (const m of text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) add(name, m)
  for (const m of text.matchAll(EMAIL)) add('email', m)
  for (const m of text.matchAll(CARD)) add('card', m)
  for (const m of text.matchAll(PHONE)) add('phone', m)
  for (const m of text.matchAll(URL_TOKEN)) add('url-token', m)
  for (const m of text.matchAll(ENTROPY)) {
    const s = m[0]
    if (allowed(s) || s.includes('/') || /^[0-9a-f]+$/i.test(s)) continue
    if (/[A-Za-z]/.test(s) && /\d/.test(s) && entropy(s) >= 4) add('high-entropy', m)
  }
  return out.sort((a, b) => a.index - b.index)
}
