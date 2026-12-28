import { RoutineError } from '@aris/db'
import { Hono } from 'hono'
import type { Scheduler } from './scheduler.ts'

/** `/internal/routines/*`: API chuyển sự kiện ngoài đã xác minh vào bộ lịch. */
export function routineRoutes(scheduler: Pick<Scheduler, 'fire' | 'runNow'>): Hono {
  const app = new Hono()
  app.post('/fire', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { routineId?: unknown; trigger?: unknown; payload?: unknown }
    if (typeof b.routineId !== 'string' || typeof b.payload !== 'string' || (b.trigger !== 'webhook' && b.trigger !== 'github')) return c.json({ code: 'INVALID', message: 'yêu cầu không hợp lệ' }, 400)
    try {
      return c.json(await scheduler.fire(b.routineId, b.trigger, b.payload), 202)
    } catch (e) {
      if (!(e instanceof RoutineError)) throw e
      return c.json({ code: e.code, message: e.message }, e.code === 'NOT_FOUND' ? 404 : e.code === 'BACKOFF' ? 503 : 400)
    }
  })
  app.post('/run-now', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { routineId?: unknown; by?: unknown }
    if (typeof b.routineId !== 'string' || typeof b.by !== 'string') return c.json({ code: 'INVALID', message: 'yêu cầu không hợp lệ' }, 400)
    try {
      return c.json(await scheduler.runNow(b.routineId, b.by), 202)
    } catch (e) {
      if (!(e instanceof RoutineError)) throw e
      return c.json({ code: e.code, message: e.message }, e.code === 'NOT_FOUND' ? 404 : e.code === 'PRECONDITION' ? 409 : 400)
    }
  })
  return app
}
