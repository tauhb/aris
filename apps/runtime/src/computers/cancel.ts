import { HandError } from './hub.ts'

/** Đã bị huỷ thì dừng ngay bằng CANCELLED, để thao tác chưa chạy sẽ không chạy. */
export function throwIfCancelled(signal: AbortSignal | undefined, what: string): void {
  if (signal?.aborted) throw new HandError('CANCELLED', `${what} đã bị huỷ trước khi chạy`)
}
