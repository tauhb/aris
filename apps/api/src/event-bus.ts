import { EventEmitter } from 'node:events'
import pg from 'pg'

export interface EventBus { waitFor(threadId: string, timeoutMs: number, signal?: AbortSignal): Promise<void>; close(): Promise<void> }

/** Một kết nối LISTEN cho cả tiến trình; mỗi subscriber chờ theo threadId. */
export async function createEventBus(url: string): Promise<EventBus> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  await client.query('LISTEN aris_events')
  const em = new EventEmitter(); em.setMaxListeners(0)
  client.on('notification', (n) => { if (n.payload) em.emit(n.payload) })
  return {
    waitFor(threadId, timeoutMs, signal) {
      return new Promise((resolve) => {
        const done = () => { clearTimeout(timer); em.off(threadId, done); signal?.removeEventListener('abort', done); resolve() }
        const timer = setTimeout(done, timeoutMs)
        em.on(threadId, done)
        signal?.addEventListener('abort', done)
      })
    },
    close: () => client.end(),
  }
}
