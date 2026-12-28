// Trần runner và chia công bằng giữa các space (GĐ 1, spec §6). Chỉ ở bộ nhớ: khởi động lại thì không còn runner nào.

export type Priority = 'person' | 'background'
/** Nửa RAM máy, mỗi runner 400 MB (đỉnh đo được 418 MB), ít nhất 2. */
export const defaultMaxRunners = (totalBytes: number) => Math.max(2, Math.floor((totalBytes * 0.5) / (400 * 1024 * 1024)))
export const MAX_TURNS_PER_SPACE = 48
/** Trần lượt cùng chạy của một space: có space khác đang chờ chỗ thì chia nhỏ lại. */
export const fairTurns = (contended: boolean) => (contended ? Math.max(2, Math.ceil(MAX_TURNS_PER_SPACE / 4)) : MAX_TURNS_PER_SPACE)

export const STOPPING = 'runtime đang tắt'

export class RunnerSlots {
  private held = new Set<string>()
  private line: Array<{ spaceId: string; priority: Priority; go: () => void; stop: () => void; done: Promise<void> }> = []
  private freeing = false
  private again = false
  private closed = false
  constructor(private max: number, /** Nhường được một chỗ thì trả true. */ private free: () => Promise<boolean>) {}

  get contended() { return this.line.length > 0 }

  /** Mở runner cho space lúc này thì không phải chờ. */
  open(spaceId: string): boolean { return this.held.has(spaceId) || (!this.closed && this.held.size < this.max && !this.line.length) }

  /** Không xếp hàng, không nhường chỗ (bật sẵn). */
  tryAcquire(spaceId: string): boolean {
    if (!this.open(spaceId)) return false
    this.held.add(spaceId)
    return true
  }

  /** Người đang đợi cùng space: nâng ưu tiên của chỗ đang xếp hàng, không xếp thêm. */
  raise(spaceId: string) { const cur = this.line.find((x) => x.spaceId === spaceId); if (cur) cur.priority = 'person' }

  /** Runtime đang tắt: không cấp chỗ nữa, người đang chờ nhận lỗi ngay (chờ tiếp sẽ giữ cả việc tắt). */
  close() { this.closed = true; for (const x of this.line.splice(0)) x.stop() }

  /** Mỗi space một chỗ trong hàng; lượt của người vào trước việc nền. */
  acquire(spaceId: string, priority: Priority): Promise<void> {
    if (this.tryAcquire(spaceId)) return Promise.resolve()
    const cur = this.line.find((x) => x.spaceId === spaceId)
    if (cur) { if (priority === 'person') cur.priority = 'person'; return cur.done }
    if (this.closed) return Promise.reject(new Error(STOPPING))
    let go!: () => void, stop!: () => void
    const done = new Promise<void>((ok, no) => { go = ok; stop = () => no(new Error(STOPPING)) })
    this.line.push({ spaceId, priority, go, stop, done })
    void this.makeRoom()
    return done
  }

  release(spaceId: string) { if (this.held.delete(spaceId)) this.next() }

  private next() {
    if (this.closed) return
    while (this.held.size < this.max && this.line.length) {
      const at = Math.max(0, this.line.findIndex((x) => x.priority === 'person'))
      const [x] = this.line.splice(at, 1)
      this.held.add(x!.spaceId)
      x!.go()
    }
  }

  /** Gọi khi có lượt xong và mỗi lần sweep: chỗ có thể nhường được sau đó. */
  async makeRoom() {
    if (this.closed || !this.line.length) return
    // Lần đang tìm có thể đã xem runner vừa rảnh này lúc nó còn bận: bảo nó tìm lại.
    if (this.freeing) { this.again = true; return }
    this.freeing = true
    try {
      do { this.again = false; while (this.line.length && (await this.free())) { /* nhường tiếp tới khi hết hàng hoặc hết chỗ nhường được */ } } while (this.again && this.line.length)
    } catch (e) { console.error('[runner-slots] nhường chỗ:', (e as Error).message) } finally { this.freeing = false }
  }
}
