/**
 * Gói cước dùng khoá riêng (coding plan): khoá API thường nhưng trả tiền theo gói tháng, nhận ra theo tên miền và phần đầu đường dẫn.
 * Nguồn chung cho máy chủ (billing 'plan': tiền 0, không bị trần chặn, không nhắc thêm giá) và web (providers.ts lấy mã gói từ đây;
 * test web kiểm hosts/planPath khớp providers.gen.ts). Địa chỉ đã thử 05/11/2026.
 */
export interface KeyPlanEndpoint { id: string; hosts: string[]; planPath: string }

export const KEY_PLAN_ENDPOINTS: KeyPlanEndpoint[] = [
  { id: 'glm-plan', hosts: ['api.z.ai', 'open.bigmodel.cn'], planPath: '/api/coding/' },
  { id: 'kimi-plan', hosts: ['api.kimi.com'], planPath: '/coding/' },
  { id: 'minimax-plan', hosts: ['api.minimax.io', 'api.minimaxi.com'], planPath: '/' },
  { id: 'bailian-plan', hosts: ['coding.dashscope.aliyuncs.com'], planPath: '/' },
  { id: 'volcengine-plan', hosts: ['ark.cn-beijing.volces.com'], planPath: '/api/coding/' },
  { id: 'opencode-plan', hosts: ['opencode.ai'], planPath: '/zen/go/' },
]

/** Đường dẫn bắt đầu bằng `prefix` theo ranh giới đoạn: '/coding' và '/coding/v1' khớp '/coding/', '/coding-x' thì không. */
const underPath = (path: string, prefix: string) => {
  const p = prefix.endsWith('/') ? prefix : `${prefix}/`
  return `${path.replace(/\/+$/, '')}/`.startsWith(p)
}

/** Mã gói khoá riêng của `baseUrl` (tên miền đúng hoặc tên miền con, đường dẫn nằm dưới planPath, có hay không có dấu / cuối); không phải thì null. */
export function keyPlanOf(baseUrl: string | null | undefined): string | null {
  if (!baseUrl) return null
  let u: URL
  try { u = new URL(baseUrl.trim()) } catch { return null }
  const host = u.hostname.toLowerCase()
  return KEY_PLAN_ENDPOINTS.find((p) => p.hosts.some((h) => host === h || host.endsWith(`.${h}`)) && underPath(u.pathname, p.planPath))?.id ?? null
}
