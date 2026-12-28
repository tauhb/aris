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

/**
 * Trần luồng SSE đang mở (bộ nhớ tiến trình): tối đa `perContact` luồng mỗi khách (mở thêm thì đóng luồng cũ nhất)
 * và `perIp` luồng mỗi IP (quá trần thì từ chối). `acquire` trả hàm nhả chỗ (gọi nhiều lần vô hại) hoặc null khi IP đã đủ.
 */
export class StreamSlots {
  private byContact = new Map<string, Array<{ close: () => void }>>()
  private byIp = new Map<string, number>()
  constructor(private perContact: number, private perIp: number) {}
  ipCount(ip: string): number { return this.byIp.get(ip) ?? 0 }
  contactCount(contactId: string): number { return this.byContact.get(contactId)?.length ?? 0 }
  acquire(contactId: string, ip: string, close: () => void): (() => void) | null {
    if (this.ipCount(ip) >= this.perIp) return null
    this.byIp.set(ip, this.ipCount(ip) + 1)
    const slot = { close }
    const list = this.byContact.get(contactId) ?? []
    list.push(slot); this.byContact.set(contactId, list)
    // Luồng cũ nhất ngoài trần: bỏ khỏi danh sách ngay (mở dồn dập vẫn không quá trần) rồi đóng; IP nhả chỗ khi nó thật sự kết thúc.
    while (list.length > this.perContact) list.shift()!.close()
    let done = false
    return () => {
      if (done) return
      done = true
      const n = this.ipCount(ip) - 1
      if (n > 0) this.byIp.set(ip, n); else this.byIp.delete(ip)
      const l = this.byContact.get(contactId)
      if (!l) return
      const i = l.indexOf(slot)
      if (i >= 0) l.splice(i, 1)
      if (!l.length) this.byContact.delete(contactId)
    }
  }
}
