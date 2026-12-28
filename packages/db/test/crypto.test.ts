import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { newWrappedSpaceKey, open, openJson, parseMasterKey, seal, sealJson, unwrapSpaceKey } from '../src/index.ts'

const master = parseMasterKey(randomBytes(32).toString('base64'))

test('bọc/mở data key của space', () => {
  const wrapped = newWrappedSpaceKey(master, 's1')
  expect(unwrapSpaceKey(master, wrapped, 's1')).toHaveLength(32)
  expect(() => unwrapSpaceKey(master, wrapped, 's2')).toThrow()
})

test('seal/open giữ nguyên tiếng Việt, ciphertext có dạng v1', () => {
  const key = randomBytes(32)
  const s = seal(key, 'Đơn DH-20931 giao ngày 03/11', 'message:m1:s1')
  expect(s.startsWith('v1.')).toBe(true)
  expect(s).not.toContain('DH-20931')
  expect(open(key, s, 'message:m1:s1')).toBe('Đơn DH-20931 giao ngày 03/11')
})

test('đổi AAD (dời ciphertext sang dòng khác) thì không mở được', () => {
  const key = randomBytes(32)
  const s = sealJson(key, [{ type: 'text', text: 'bí mật' }], 'message:m1:s1')
  expect(openJson(key, s, 'message:m1:s1')).toEqual([{ type: 'text', text: 'bí mật' }])
  expect(() => open(key, s, 'message:m2:s1')).toThrow()
})

test('master key sai độ dài bị từ chối', () => {
  expect(() => parseMasterKey(randomBytes(16).toString('base64'))).toThrow(/32/)
})
