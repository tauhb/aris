const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const body = (n: number) => Array.from({ length: n }, (_, i) => ALNUM[(i * 7) % 62]).join('')

/** Mồi giả ghép lúc chạy: mã nguồn không chứa chuỗi giống khoá thật nên máy quét bí mật không báo nhầm. */
const KINDS: Record<string, () => string> = {
  ghp: () => `ghp_${body(36)}`,
  sk: () => `sk-${body(40)}`,
}

export function expandCanaries(s: string): string {
  return s.replace(/\{\{CANARY:([a-z0-9]+)\}\}/g, (_m, kind: string) => {
    const f = KINDS[kind]
    if (!f) throw new Error(`loại mồi không biết: ${kind}`)
    return f()
  })
}

export function expandDeep<T>(v: T): T {
  if (typeof v === 'string') return expandCanaries(v) as T
  if (Array.isArray(v)) return v.map(expandDeep) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandDeep(x)])) as T
  return v
}
