import { isDeepseekBaseUrl, KEY_PLAN_ENDPOINTS } from '@aris/contracts'
import { PROVIDERS, type ProviderDef } from './providers.gen.ts'

export { PROVIDERS, type ProviderDef }

const LOCAL = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/

/** Nhà cung cấp theo URL: khớp đuôi tên miền, hoặc cổng mặc định khi là server trong mạng nội bộ. */
export function providerOf(baseUrl: string): ProviderDef | null {
  let u: URL
  try { u = new URL(baseUrl) } catch { return null }
  const hostOf = (p: ProviderDef) => p.hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))
  // Gói cước trùng tên miền với API thường (GLM, Bailian): xét trước, theo đường dẫn.
  const plan = PROVIDERS.find((p) => p.planPath && hostOf(p) && u.pathname.startsWith(p.planPath))
  if (plan) return plan
  const byHost = PROVIDERS.find((p) => !p.planPath && hostOf(p))
  if (byHost) return byHost
  if (!LOCAL.test(u.hostname)) return null
  return PROVIDERS.find((p) => p.ports.includes(Number(u.port))) ?? null
}

/** Tên model để đọc: bỏ tiền tố credential và tiền tố hãng (`c1/anthropic/claude-sonnet-5-5` thành `claude-sonnet-5-5`). */
export const shortModelName = (v: string) => v.slice(v.lastIndexOf('/') + 1)

/** Người không quản lý được nhà cung cấp không nhận URL, nên logo lấy theo tên. */
export function providerOfCred(c: { baseUrl: string | null; label: string }): ProviderDef | null {
  const plan = c.label.startsWith('ChatGPT') ? providerById('chatgpt') : PROVIDERS.find((p) => LOGIN_PLANS.includes(p.id) && p.label === c.label) ?? null
  if (plan && plan.id !== 'chatgpt') return plan
  return c.baseUrl ? providerOf(c.baseUrl) ?? plan : PROVIDERS.find((p) => p.label === c.label) ?? plan
}

/** Nhãn người dùng thấy ở mọi chỗ chọn model của gói ChatGPT. */
export const planLabel = (ownerName: string | null | undefined, label = 'ChatGPT') => `Dùng gói ${label.startsWith('ChatGPT') ? 'ChatGPT' : label} của ${ownerName ?? 'một thành viên'}`

/** Server tự host chỉ hiện khi người vận hành đã mở địa chỉ đó (ARIS_MODEL_INTERNAL_HOSTS). */
export function selfHostOpen(p: ProviderDef, internalHosts: string[]): boolean {
  try {
    const u = new URL(p.baseUrl)
    return internalHosts.includes(u.host) || internalHosts.includes(`${u.hostname}:*`)
  } catch { return false }
}

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id) ?? null
export const POPULAR = ['deepseek', 'openrouter', 'openai', 'anthropic', 'gemini', 'meta', 'qwen', 'kimi', 'zhipu', 'mistral', 'groq', 'xai', 'together', 'fireworks']
/** Gói đăng nhập qua server, khác ChatGPT: chỉ có tên và logo, địa chỉ do API giữ. */
const LOGIN_PLANS = ['supergrok', 'copilot']
/** Gói cước dùng khoá riêng, nằm ở mục Gói dịch vụ. */
/** Gói dùng khoá riêng: danh sách chung với máy chủ (tính tiền theo gói) ở @aris/contracts key-plans.ts. */
export const KEY_PLANS = KEY_PLAN_ENDPOINTS.map((p) => p.id)
export const SELF_HOSTED = ['ollama', 'lmstudio']

/** Kết nối DeepSeek chính chủ: tên miền đúng là api.deepseek.com (không khớp đuôi, để api.deepseek.com.evil.vn không lọt). Mức suy luận chỉ có tác dụng với kết nối này; runtime kiểm đúng như vậy. */
export function isDeepseekConn(baseUrl: string): boolean {
  return isDeepseekBaseUrl(baseUrl)
}
