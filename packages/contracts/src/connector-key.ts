// Máy chủ MCP đăng nhập bằng khoá API: cách gắn khoá (lưu ở connector.oauth.keyAuth, không bí mật) và luật cho tên header, khoá.
// api kiểm lúc nhập, runtime kiểm lại lúc gửi.

export type McpKeyAuth = { kind: 'bearer' | 'header'; headerName: string }

export const MCP_KEY_MIN = 8
export const MCP_KEY_MAX = 4000

const BEARER: McpKeyAuth = { kind: 'bearer', headerName: 'Authorization' }
/** Token theo HTTP (RFC 9110), tối đa 64 ký tự. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/
/** Header do client HTTP, MCP hay proxy đặt, hoặc làm đổi nghĩa yêu cầu: không cho làm chỗ để khoá. */
const FORBIDDEN = new Set(['host', 'content-length', 'content-type', 'content-encoding', 'content-range', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer',
  'upgrade', 'expect', 'via', 'forwarded', 'cookie', 'cookie2', 'set-cookie', 'accept', 'accept-charset', 'accept-encoding', 'accept-language', 'origin', 'referer', 'range',
  'date', 'last-event-id', 'x-real-ip', 'user-agent', 'x-forwarded', 'x-http-method-override', 'x-original-url', 'true-client-ip', 'cf-connecting-ip'])
const FORBIDDEN_PREFIX = ['mcp-', 'proxy-', 'x-forwarded-', 'sec-', 'if-']

/** Cách gắn khoá theo tên header người dùng nhập: trống hay `Authorization` là Bearer. Tên sai cú pháp hay bị cấm: null. */
export function mcpKeyAuthOf(headerName?: string): McpKeyAuth | null {
  const name = headerName?.trim() ?? ''
  const low = name.toLowerCase()
  if (!name || low === 'authorization') return BEARER
  if (!TOKEN.test(name) || FORBIDDEN.has(low) || FORBIDDEN_PREFIX.some((p) => low.startsWith(p))) return null
  return { kind: 'header', headerName: name }
}

/** Khoá dùng được: một dòng ASCII in được. Với Bearer bỏ chữ "Bearer " người dùng dán kèm. Sai: null. */
export function cleanMcpKey(raw: string, auth: McpKeyAuth): string | null {
  if (/[\r\n]/.test(raw)) return null
  let key = raw.trim()
  if (auth.kind === 'bearer') key = key.replace(/^bearer\s+/i, '')
  return key.length >= MCP_KEY_MIN && key.length <= MCP_KEY_MAX && /^[\x20-\x7e]+$/.test(key) ? key : null
}

export const mcpKeyHeaders = (auth: McpKeyAuth, key: string): Record<string, string> =>
  auth.kind === 'bearer' ? { authorization: `Bearer ${key}` } : { [auth.headerName.toLowerCase()]: key }

/** Đọc `connector.oauth`: null nếu nguồn không dùng khoá; 'invalid' nếu cấu hình khoá hỏng (không được gửi gì). */
export function readMcpKeyAuth(oauth: unknown): McpKeyAuth | 'invalid' | null {
  const raw = (oauth as { keyAuth?: unknown } | null | undefined)?.keyAuth
  if (raw === undefined) return null
  const name = (raw as { headerName?: unknown } | null)?.headerName
  return (typeof name === 'string' && name ? mcpKeyAuthOf(name) : null) ?? 'invalid'
}
