/**
 * Mã của từng lần gọi model (GĐ 3 đợt 3): hook header của pi-ai không thấy `options`, nên mang qua AsyncLocalStorage
 * quanh việc kéo luồng của đúng lần gọi đó.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

const calls = new AsyncLocalStorage()
export const currentCall = () => calls.getStore()

export async function* inCall(call, stream) {
  const it = calls.run(call, () => stream[Symbol.asyncIterator]())
  let done = false
  try {
    for (;;) {
      const next = await calls.run(call, () => it.next())
      if (next.done) { done = true; return next.value }
      yield next.value
    }
  } finally {
    if (!done) await calls.run(call, () => it.return?.())
  }
}
