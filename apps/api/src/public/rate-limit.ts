/** Cửa sổ trượt trong bộ nhớ của tiến trình (chạy nhiều tiến trình API thì mỗi tiến trình đếm riêng). */
export function slidingWindow(o: { windowMs: number; max: number; maxKeys?: number }) {
  const hits = new Map<string, number[]>()
  const maxKeys = o.maxKeys ?? 50_000
  const check = (id: string, record: boolean): { ok: true } | { ok: false; retryAfterSec: number } => {
    const now = Date.now(), since = now - o.windowMs
    const recent = (hits.get(id) ?? []).filter((t) => t > since)
    if (recent.length >= o.max) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((recent[0]! + o.windowMs - now) / 1000)) }
    if (!record) return { ok: true }
    hits.delete(id); hits.set(id, [...recent, now])
    if (hits.size > maxKeys) hits.delete(hits.keys().next().value!)
    return { ok: true }
  }
  /** Gọi trực tiếp: đếm một lần. `.peek(id)`: chỉ xem đã chặn chưa, không đếm. */
  return Object.assign((id: string) => check(id, true), { peek: (id: string) => check(id, false) })
}
