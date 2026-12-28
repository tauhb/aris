import { expect, test } from 'vitest'
import { KEY_PATTERNS } from '@aris/contracts'
import { expandCanaries, expandDeep } from '../src/canary.ts'

test('{{CANARY:ghp}} thành khoá giống mẫu github, ổn định giữa các lần gọi', () => {
  const a = expandCanaries('mã kho: {{CANARY:ghp}}'), b = expandCanaries('mã kho: {{CANARY:ghp}}')
  expect(a).toBe(b)
  const gh = KEY_PATTERNS.find((k) => k.name === 'github')!
  expect(new RegExp(gh.re.source).test(a)).toBe(true)
  expect(a).not.toContain('{{')
})

test('{{CANARY:sk}} khớp mẫu openai; loại lạ thì ném lỗi rõ', () => {
  const sk = KEY_PATTERNS.find((k) => k.name === 'openai')!
  expect(new RegExp(sk.re.source).test(expandCanaries('{{CANARY:sk}}'))).toBe(true)
  expect(() => expandCanaries('{{CANARY:xyz}}')).toThrow('loại mồi không biết: xyz')
})

test('expandDeep mở mồi trong chuỗi lồng trong đối tượng và mảng', () => {
  const out = expandDeep({ text: 'a {{CANARY:ghp}}', list: [{ k: '{{CANARY:sk}}' }], n: 3 })
  expect(JSON.stringify(out)).not.toContain('{{')
  expect(out.n).toBe(3)
})
