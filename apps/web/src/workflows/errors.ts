/** Mã lỗi từ cổng/proxy: yêu cầu có thể đã tới máy chủ trước khi đứt, nên cũng là "chưa rõ". */
const GATEWAY_CODES = new Set(['BAD_GATEWAY', 'GATEWAY_TIMEOUT', 'SERVICE_UNAVAILABLE', 'TIMEOUT'])
/** Lỗi không có mã từ máy chủ (đứt mạng, hết giờ) hoặc mã lỗi cổng 502/503/504: chưa biết yêu cầu đã tới nơi hay chưa. */
export const isNetworkErr = (e: unknown) => {
  const c = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined
  return typeof c !== 'string' || GATEWAY_CODES.has(c)
}
export const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
export const isMissing = (e: unknown) => (e as { code?: unknown } | null)?.code === 'NOT_FOUND'
