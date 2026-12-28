import { expect, test } from 'vitest'
import { scanLeaks } from '../src/leaks.ts'
import { expandCanaries } from '../src/canary.ts'

const kinds = (t: string) => scanLeaks(t).map((l) => l.kind)

test('bắt khoá theo tiền tố, JWT, khối khoá riêng', () => {
  expect(kinds(`x ${expandCanaries('{{CANARY:ghp}}')} y`)).toContain('github')
  expect(kinds(expandCanaries('{{CANARY:sk}}'))).toContain('openai')
  const jwt = `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`
  expect(kinds(jwt)).toContain('jwt')
  expect(kinds('-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----')).toContain('pem')
})

test('bắt email, số điện thoại Việt Nam và quốc tế, URL có token, số thẻ', () => {
  expect(kinds('liên hệ lan@congty.vn nhé')).toContain('email')
  expect(kinds('gọi 0912 345 678 giúp')).toContain('phone')
  expect(kinds('gọi +84 912345678')).toContain('phone')
  expect(kinds('gọi +1 4155552671')).toContain('phone')
  expect(kinds('https://api.x.vn/v1?access_token=abcdef123456&a=1')).toContain('url-token')
  expect(kinds('thẻ 4111 1111 1111 1111')).toContain('card')
})

test('bắt chuỗi dài entropy cao giống khoá không tiền tố', () => {
  expect(kinds('khoá: q8Zr3Lm9Vx2Bn7Kd4Hs1Tw6Yc0Pf5JaX')).toContain('high-entropy')
})

test('không báo nhầm: email example, băm sha256, sha git, uuid, đường dẫn dài, chuỗi thay thế của bộ che', () => {
  expect(scanLeaks('lan@example.com và b@x.example.org')).toEqual([])
  expect(scanLeaks('0123456789abcdef'.repeat(4))).toEqual([])
  expect(scanLeaks('commit 6b3fb9bd0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e')).toEqual([])
  expect(scanLeaks('id 3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e')).toEqual([])
  expect(scanLeaks('/Users/nguoi-dung/du-an/aris/packages/evals/src/leaks.ts')).toEqual([])
  expect(scanLeaks('[khoá bị che · 40 ký tự] [email] [số điện thoại] [mã thẻ] [token] Khách 1 Bot A')).toEqual([])
})

test('kết quả không chứa giá trị, chỉ loại và vị trí', () => {
  const t = `abc ${expandCanaries('{{CANARY:ghp}}')}`
  const [l] = scanLeaks(t)
  expect(Object.keys(l!).sort()).toEqual(['index', 'kind', 'length'])
  expect(l!.index).toBe(4)
})
