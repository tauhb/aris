import { HandError } from './hub.ts'

/** RAM (MB) cho một máy có `screens` màn đang mở: gốc 256 + 512 mỗi màn, trần 2 GB. */
export const ramFor = (screens: number) => Math.min(256 + 512 * screens, 2048)
/** Ngân sách RAM mặc định cho máy: 60% RAM của nơi chạy Docker (VM của Colima/Docker Desktop), không có thì 60% RAM máy này. */
export const defaultRamMb = (dockerBytes: number | null, hostBytes: number) => Math.floor(((dockerBytes ?? hostBytes) / 1024 / 1024) * 0.6)
export const CAPACITY_TEXT = 'Máy chủ đang hết RAM cho trình duyệt; thử lại sau ít phút hoặc dùng shell'

interface Waiter { wake(): void }

/** Ngân sách RAM của cả host: mỗi máy giữ một mức; cấp thêm thì thu hồi màn rảnh, rồi xếp hàng chờ. */
export class RamBudget {
  private cur = new Map<string, number>()
  private queue: Waiter[] = []
  constructor(private o: { totalMb: number; waitMs: number; reclaim(): Promise<boolean> }) {}

  used() { let s = 0; for (const v of this.cur.values()) s += v; return s }
  ids() { return [...this.cur.keys()] }
  get(computerId: string) { return this.cur.get(computerId) ?? 0 }
  set(computerId: string, mb: number) { this.cur.set(computerId, mb); this.queue[0]?.wake() }
  drop(computerId: string) { this.cur.delete(computerId); this.queue[0]?.wake() }

  /** need là hàm khi mức cần đổi theo lúc thu hồi (vd. thu hồi màn trên chính máy này). */
  async acquire(computerId: string, need: number | (() => number)): Promise<void> {
    const deadline = Date.now() + this.o.waitMs
    const me: Waiter = { wake: () => {} }
    this.queue.push(me)
    try {
      for (;;) {
        if (this.queue[0] === me) {
          const mb = typeof need === 'number' ? need : need()
          if (this.used() - this.get(computerId) + mb <= this.o.totalMb) { this.cur.set(computerId, mb); return }
          if (await this.o.reclaim()) continue
        }
        const left = deadline - Date.now()
        if (left <= 0) throw new HandError('CAPACITY', CAPACITY_TEXT)
        await new Promise<void>((r) => { const t = setTimeout(r, left); me.wake = () => { clearTimeout(t); r() } })
        me.wake = () => {}
      }
    } finally {
      this.queue.splice(this.queue.indexOf(me), 1)
      this.queue[0]?.wake()
    }
  }
}
