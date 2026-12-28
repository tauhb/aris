import { Hono } from 'hono'
import type { BudgetParking } from './budget-parking.ts'

/** Route nội bộ cho API: huỷ việc đang chờ ngân sách hay chờ model, và thử lại ngay lượt chờ model. API đã kiểm người bấm thấy thẻ. */
export function budgetRoutes(parking: BudgetParking): Hono {
  const app = new Hono()
  app.post('/cancel', async (c) => {
    const b = (await c.req.json()) as { runId?: unknown; userId?: unknown }
    if (typeof b.runId !== 'string' || typeof b.userId !== 'string') return c.json({ code: 'BAD_PARAMS', message: 'thiếu runId hoặc userId' }, 400)
    if (!(await parking.cancel(b.runId, { userId: b.userId }))) return c.json({ code: 'CONFLICT', message: 'Việc này đã được xử lý' }, 409)
    return c.json({ ok: true })
  })
  app.post('/retry', async (c) => {
    const b = (await c.req.json()) as { runId?: unknown }
    if (typeof b.runId !== 'string') return c.json({ code: 'BAD_PARAMS', message: 'thiếu runId' }, 400)
    if (!(await parking.retry(b.runId))) return c.json({ code: 'CONFLICT', message: 'Chưa thử lại được việc này: có thể nó đã chạy, đã dừng, hoặc bot còn đang làm việc khác' }, 409)
    return c.json({ ok: true })
  })
  return app
}
