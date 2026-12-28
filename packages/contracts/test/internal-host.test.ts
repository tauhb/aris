import { expect, test } from 'vitest'
import { internalHost } from '../src/internal-host.ts'

const key = (n: number) => 'k'.repeat(n)

test('mặc định chỉ nghe loopback; loopback không đòi khoá dài', () => {
  expect(internalHost({})).toBe('127.0.0.1')
  for (const h of ['127.0.0.1', '::1', 'localhost']) expect(internalHost({ ARIS_INTERNAL_HOST: h, ARIS_INTERNAL_SECRET: 'x' })).toBe(h)
})

test('nghe ngoài loopback thì khoá nội bộ phải từ 32 ký tự; lỗi không in khoá', () => {
  expect(() => internalHost({ ARIS_INTERNAL_HOST: '0.0.0.0' })).toThrow(/ARIS_INTERNAL_SECRET/)
  expect(() => internalHost({ ARIS_INTERNAL_HOST: '0.0.0.0', ARIS_INTERNAL_SECRET: key(31) })).toThrow(/ARIS_INTERNAL_HOST/)
  expect(() => internalHost({ ARIS_INTERNAL_HOST: '0.0.0.0', ARIS_INTERNAL_SECRET: 'bimat' })).not.toThrow(/bimat/)
  expect(internalHost({ ARIS_INTERNAL_HOST: '0.0.0.0', ARIS_INTERNAL_SECRET: key(32) })).toBe('0.0.0.0')
})
