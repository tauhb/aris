import { expect, test } from 'vitest'
import { cleanMcpKey, mcpKeyAuthOf, mcpKeyHeaders, readMcpKeyAuth } from '../src/connector-key.ts'

const bearer = { kind: 'bearer', headerName: 'Authorization' } as const

test('tên header: trống hay Authorization là Bearer; tên hợp lệ là header; tên cấm hay sai cú pháp thì null', () => {
  for (const h of [undefined, '', '  ', 'authorization', 'Authorization']) expect(mcpKeyAuthOf(h)).toEqual(bearer)
  for (const h of ['X-API-Key', 'api-key', 'X-Goog-Api-Key']) expect(mcpKeyAuthOf(h)).toEqual({ kind: 'header', headerName: h })
  for (const h of ['Host', 'content-length', 'Content-Type', 'Connection', 'Transfer-Encoding', 'Cookie', 'Set-Cookie', 'Accept', 'Accept-Encoding',
    'Mcp-Session-Id', 'MCP-Protocol-Version', 'Proxy-Authorization', 'X-Forwarded-For', 'X-Real-IP', 'Sec-Fetch-Site', 'Origin', 'Upgrade', 'TE', 'Trailer', 'Expect', 'Via', 'Keep-Alive',
    'User-Agent', 'X-Forwarded', 'X-HTTP-Method-Override', 'X-Original-URL', 'True-Client-IP', 'CF-Connecting-IP',
    'X Key', 'X-Key:', 'khoá', 'a\r\nb', 'x'.repeat(65)]) expect(mcpKeyAuthOf(h), h).toBeNull()
})

test('khoá: bỏ khoảng trắng đầu cuối và chữ Bearer thừa; cấm xuống dòng, ký tự ngoài ASCII, quá ngắn hay quá dài', () => {
  expect(cleanMcpKey('  Bearer sk-12345678 ', bearer)).toBe('sk-12345678')
  expect(cleanMcpKey('Token abcdefgh', { kind: 'header', headerName: 'X-Key' })).toBe('Token abcdefgh')
  for (const k of ['sk-1234\r\nX: y', 'sk-12345678\n', 'khoá-bí-mật-1', 'ngan', 'x'.repeat(4001), '        ']) expect(cleanMcpKey(k, bearer), k).toBeNull()
})

test('header gửi đi và đọc cấu hình đã lưu', () => {
  expect(mcpKeyHeaders(bearer, 'k')).toEqual({ authorization: 'Bearer k' })
  expect(mcpKeyHeaders({ kind: 'header', headerName: 'X-API-Key' }, 'k')).toEqual({ 'x-api-key': 'k' })
  expect(readMcpKeyAuth(null)).toBeNull()
  expect(readMcpKeyAuth({ tokenUrl: 'https://a' })).toBeNull()
  expect(readMcpKeyAuth({ keyAuth: bearer })).toEqual(bearer)
  expect(readMcpKeyAuth({ keyAuth: { kind: 'header', headerName: 'X-Key' } })).toEqual({ kind: 'header', headerName: 'X-Key' })
  expect(readMcpKeyAuth({ keyAuth: { kind: 'header', headerName: 'Host' } })).toBe('invalid')
  expect(readMcpKeyAuth({ keyAuth: 'x' })).toBe('invalid')
})
