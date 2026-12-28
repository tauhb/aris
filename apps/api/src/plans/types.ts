import type { Env } from '../env.ts'

export type PlanId = 'chatgpt' | 'supergrok' | 'copilot'
export interface PlanToken { access: string; refresh: string; expires: number; accountId: string }
export interface PlanModel { id: string; contextWindow: number; image: boolean }
/** Mã của hãng đang chờ người dùng xác nhận; chỉ giữ trong bộ nhớ. */
export type PlanDevice = Record<string, string>
export interface PlanStart { device: PlanDevice; userCode: string; verificationUrl: string; expiresInSeconds: number }

/** Hãng từ chối hẳn: chủ gói phải đăng nhập lại. */
export class PlanReloginNeeded extends Error {}
/** Refresh token không dùng được nữa. */
export class InvalidGrant extends Error {}

/** Một gói đăng nhập qua server. Mọi chỗ khác chỉ biết giao diện này. */
export interface PlanDriver {
  id: PlanId
  /** Tên trong nhãn "Dùng gói X của Y". */
  name: string
  /** Tên hãng trong câu báo lỗi. */
  vendor: string
  enabled(env: Env): boolean
  baseUrl(env: Env): string
  label(token: PlanToken): string
  start(env: Env): Promise<PlanStart>
  /** null: người dùng chưa xác nhận. */
  poll(env: Env, device: PlanDevice): Promise<PlanToken | null>
  models(env: Env, baseUrl: string, token: PlanToken): Promise<PlanModel[]>
  /** Ném InvalidGrant khi không làm mới được nữa. */
  refresh(env: Env, token: PlanToken): Promise<PlanToken>
  headers(token: PlanToken): Record<string, string>
}

/** Liên kết trên trang đăng nhập do hãng trả về: chỉ nhận http(s), không để hãng đưa `javascript:` vào giao diện. */
export function trustedUrl(raw: unknown, vendor: string): string {
  try {
    const u = new URL(String(raw))
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href
  } catch { /* báo lỗi chung bên dưới */ }
  throw new Error(`${vendor} trả liên kết không hợp lệ`)
}
