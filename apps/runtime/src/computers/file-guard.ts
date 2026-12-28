import { createHash } from 'node:crypto'
import { HandError } from './hub.ts'

/**
 * Khoá theo khoá chuỗi (máy + đường dẫn thật): mỗi lúc chỉ một việc ghi tệp đó.
 * Hàng chờ nằm trong bộ nhớ; huỷ khi đang chờ thì rút khỏi hàng và báo CANCELLED, nên khoá không treo vì lượt đã dừng.
 * Khoá rảnh bị xoá khỏi Map: không phình theo số đường dẫn từng ghi.
 */
export class KeyedLock {
  private q = new Map<string, Array<() => void>>()

  /** Trả hàm nhả khoá; người gọi phải nhả trong finally. */
  async acquire(key: string, signal?: AbortSignal, waitMs?: number): Promise<() => void> {
    if (signal?.aborted) throw new HandError('CANCELLED', 'ghi tệp đã bị huỷ trước khi chạy')
    const waiters = this.q.get(key)
    if (!waiters) {
      this.q.set(key, [])
      return this.releaser(key)
    }
    await new Promise<void>((resolve, reject) => {
      const leave = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); const i = waiters.indexOf(go); if (i >= 0) waiters.splice(i, 1) }
      const go = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve() }
      const onAbort = () => { leave(); reject(new HandError('CANCELLED', 'ghi tệp đã bị huỷ khi đang chờ tệp rảnh')) }
      // Người giữ khoá có thể đang chờ người duyệt hàng chục phút: chờ quá hạn thì báo bận, không ghi.
      const timer = waitMs === undefined ? undefined : setTimeout(() => { leave(); reject(new HandError('BUSY', 'tệp này đang được một lượt khác ghi (có thể đang chờ người duyệt), chưa ghi gì. Thử lại sau ít phút.')) }, waitMs)
      waiters.push(go)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    return this.releaser(key)
  }

  private releaser(key: string) {
    let done = false
    return () => {
      if (done) return
      done = true
      const waiters = this.q.get(key)
      const next = waiters?.shift()
      // Còn người chờ thì giao thẳng khoá cho người kế; hết người chờ thì xoá khoá.
      if (next) next(); else this.q.delete(key)
    }
  }

  /** Số khoá đang giữ hoặc có người chờ (cho test rò rỉ). */
  get size() { return this.q.size }
}

export const hashOf = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

/**
 * Bản tệp mà từng người gọi (phiên) đã đọc hoặc ghi lần cuối: khoá `máy|người gọi|đường dẫn thật` → hash.
 * Chỉ ở bộ nhớ, giới hạn max khoá (bỏ cái lâu không dùng nhất). Mất khoản nào thì bot nhận [CONFLICT] một lần rồi đọc lại: hướng an toàn.
 */
export class SeenStore {
  private m = new Map<string, string>()
  constructor(private max = 20_000) {}
  get(key: string) {
    const v = this.m.get(key)
    if (v !== undefined) { this.m.delete(key); this.m.set(key, v) }
    return v
  }
  set(key: string, hash: string) {
    this.m.delete(key)
    this.m.set(key, hash)
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string)
  }
  get size() { return this.m.size }
}

export class FileGuard {
  readonly locks = new KeyedLock()
  readonly seen: SeenStore
  /** Đã đọc tới đâu của bản nào (`hash|số dòng đã phủ từ dòng 0`): read_file đọc từng trang chỉ thành "đã đọc" khi phủ hết tệp. */
  readonly partial: SeenStore
  /** Chờ khoá tối đa bao lâu (ms) trước khi báo bận; test hạ xuống. */
  waitMs = 60_000
  constructor(maxSeen?: number) { this.seen = new SeenStore(maxSeen); this.partial = new SeenStore(maxSeen) }
}

const guards = new WeakMap<object, FileGuard>()
/** Mỗi ComputerManager một bộ khoá và sổ đã đọc, để hai runtime trong cùng tiến trình (test) không lẫn nhau. */
export function guardOf(owner: object): FileGuard {
  let g = guards.get(owner)
  if (!g) { g = new FileGuard(); guards.set(owner, g) }
  return g
}
