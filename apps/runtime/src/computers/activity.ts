export type HoldWhy = 'call' | 'stream' | 'lease' | 'turn'
interface Mark { holds: number; last: number }

/** Đếm "đang dùng" theo máy và theo bot trên máy: lệnh, người xem, lease, lượt bot. Bộ dọn dựa vào đây. */
export class Activity {
  now = () => Date.now()
  private marks = new Map<string, Mark>()

  private keys(computerId: string, botId?: string | null) { return botId ? [computerId, `${computerId}|${botId}`] : [computerId] }
  private mark(k: string) {
    let m = this.marks.get(k)
    if (!m) { m = { holds: 0, last: this.now() }; this.marks.set(k, m) }
    return m
  }

  hold(computerId: string, botId: string | null, _why: HoldWhy): () => void {
    const ms = this.keys(computerId, botId).map((k) => this.mark(k))
    for (const m of ms) { m.holds++; m.last = this.now() }
    let done = false
    return () => {
      if (done) return
      done = true
      for (const m of ms) { m.holds = Math.max(0, m.holds - 1); m.last = this.now() }
    }
  }

  touch(computerId: string, botId?: string) { for (const k of this.keys(computerId, botId)) this.mark(k).last = this.now() }

  busy(computerId: string, botId?: string): boolean { return (this.marks.get(botId ? `${computerId}|${botId}` : computerId)?.holds ?? 0) > 0 }

  idleMs(computerId: string, botId?: string, now = this.now()): number {
    const m = this.marks.get(botId ? `${computerId}|${botId}` : computerId)
    if (!m) return Infinity
    return m.holds > 0 ? 0 : now - m.last
  }
}
