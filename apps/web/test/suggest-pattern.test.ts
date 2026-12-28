import { expect, test } from 'vitest'
import { suggestPattern } from '../src/shell/ToolApprovalCard.tsx'

test('lệnh thường gợi ý đầu lệnh', () => {
  expect(suggestPattern('shell', 'ls -la /tmp')).toBe('ls -la*')
})

test('lệnh dùng bí mật chỉ gợi ý đúng nguyên văn, không mở rộng sang bí mật khác', () => {
  expect(suggestPattern('shell', 'echo $API_KEY · bí mật thu3c/api-key')).toBe('echo $API_KEY · bí mật thu3c/api-key')
  expect(suggestPattern('shell', 'curl -s https://a.vn -H x · bí mật a/b')).toBe('curl -s https://a.vn -H x · bí mật a/b')
})
