import { describe, expect, test } from 'vitest'
import { KEY_PATTERNS, KEY_PREFIX_STRINGS, redactKeys } from '../src/key-prefixes.ts'

// Khoá giả ghép lúc chạy, không để nguyên chuỗi trong mã (tránh máy quét bí mật báo nhầm).
const r = (n: number, abc = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') => Array.from({ length: n }, (_, i) => abc[(i * 7) % abc.length]).join('')
const hex = (n: number) => r(n, '0123456789abcdef')
const POS: Array<[string, string]> = [
  ['anthropic', `sk-ant-api03-${r(40)}`], ['openai', `sk-proj-${r(48)}`], ['deepseek', `sk-${r(32)}`], ['openrouter', `sk-or-v1-${hex(64)}`],
  ['stripe', `sk_live_${r(24)}`], ['stripe-wh', `whsec_${r(32)}`], ['xai', `xai-${r(48)}`], ['groq', `gsk_${r(48)}`], ['hf', `hf_${r(34)}`],
  ['github', `ghp_${r(36)}`], ['github-pat', `github_pat_${r(60)}`], ['gitlab', `glpat-${r(20)}`], ['slack', `xoxb-${r(30)}`],
  ['aws', `AKIA${r(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')}`], ['google', `AIza${r(35)}`], ['npm', `npm_${r(36)}`],
  ['sendgrid', `SG.${r(22)}.${r(43)}`], ['telegram', `123456789:AA${r(33)}`], ['jwt', `eyJ${r(20)}.eyJ${r(30)}.${r(30)}`],
  ['pem', `-----BEGIN RSA PRIVATE KEY-----\n${r(64)}\n${r(64)}\n-----END RSA PRIVATE KEY-----`],
]
const NEG = [
  'a3f9c2e1b7d4058f6e2a1c9b3d7f0e8a4c6b2d1f', // hash git
  '550e8400-e29b-41d4-a716-446655440000', // uuid
  'const sk = task-manager', 'risk-assessment-2026', 'ask-ant-colony', 'https://example.com/?q=sk-1',
  'ghp_short', 'AKIAshort', 'eyJhbGciOi', 'SGVsbG8gd29ybGQgdGhpcyBpcyBiYXNlNjQgZW5jb2RlZA==', // base64 thường
]

describe('redactKeys', () => {
  test.each(POS)('%s bị che, giữ chữ quanh', (_n, key) => {
    const out = redactKeys(`token: ${key} hết`)
    expect(out).not.toContain(key); expect(out).toBe(`token: [khoá bị che · ${key.length} ký tự] hết`)
  })
  test.each(NEG)('%s không bị che', (s) => { expect(redactKeys(s)).toBe(s) })
  test('chạy lại vẫn như cũ', () => { const once = redactKeys(`a ${POS[0][1]} b`); expect(redactKeys(once)).toBe(once) })
  test('không ăn vào chữ liền kề', () => { const k = `xsk-proj-${r(48)}`; expect(redactKeys(k)).toBe(k) })
  test('khoá đầu dòng trong chuỗi JSON (sau `\\n`) vẫn bị che', () => {
    const k = `ghp_${r(36)}`
    const out = redactKeys(JSON.stringify({ text: `dòng 1\n${k}\tcuối` }))
    expect(out).not.toContain(k); expect(JSON.parse(out).text).toBe(`dòng 1\n[khoá bị che · 40 ký tự]\tcuối`)
  })
  test('before: chỉ để xét ranh trái, không che và không trả lại', () => {
    const k = `ghp_${r(36)}`
    expect(redactKeys(k, 'token')).toBe(k)
    expect(redactKeys(k, '\\n')).toBe('[khoá bị che · 40 ký tự]')
    expect(redactKeys(` ${k}`, `ghp_${r(10)}`)).toBe(' [khoá bị che · 40 ký tự]')
    expect(['x', k].map((s) => redactKeys(s))).toEqual(['x', '[khoá bị che · 40 ký tự]'])
  })
  test('nhanh với chuỗi lớn', () => { const t = Date.now(); redactKeys('sk-'.repeat(200_000)); expect(Date.now() - t).toBeLessThan(300) })
})

describe('tiền tố của mẫu', () => {
  const list = (p: string | readonly string[]) => (typeof p === 'string' ? [p] : [...p])
  // Thân thử: đủ các dạng mẫu cần (chữ số dài, hex 64, `NN-` của Anthropic và xapp, AWS 16 ký tự hoa, độ dài cố định, SendGrid, JWT, PEM).
  const BODIES = [
    r(60), hex(64), `03-${r(40)}`, `1-${r(40)}`, r(16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'), r(35), r(36),
    `${r(22)}.${r(43)}`, `${r(8)}_${r(43)}`, `${r(20)}.eyJ${r(30)}.${r(30)}`, `RSA PRIVATE KEY-----\n${r(64)}\n-----END RSA PRIVATE KEY-----`, `api03-${r(40)}`,
  ]
  test('mỗi mẫu có ít nhất một tiền tố (trừ Telegram, bắt đầu bằng số)', () => {
    for (const k of KEY_PATTERNS) if (k.name !== 'telegram') expect(list(k.prefix).length, k.name).toBeGreaterThan(0)
    expect(list(KEY_PATTERNS.find((k) => k.name === 'telegram')!.prefix)).toEqual([])
  })
  test('mỗi tiền tố khớp được mẫu của nó khi nối thêm thân đủ dài', () => {
    for (const k of KEY_PATTERNS) {
      for (const pre of list(k.prefix)) {
        const ok = BODIES.some((b) => { const re = new RegExp(k.re.source); const m = re.exec(pre + b); return m?.index === 0 && m[0] === pre + b })
        expect(ok, `${k.name} · ${pre}`).toBe(true)
      }
    }
  })
  test('KEY_PREFIX_STRINGS gộp đủ tiền tố, không trùng', () => {
    expect(KEY_PREFIX_STRINGS).toEqual([...new Set(KEY_PATTERNS.flatMap((k) => list(k.prefix)))])
    expect(KEY_PREFIX_STRINGS).toContain('-----BEGIN ')
    expect(KEY_PREFIX_STRINGS).toContain('eyJ')
  })
})
