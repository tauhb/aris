import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { schema, type Db } from '@aris/db'
import type { Supervisor } from '../supervisor.ts'
import { personSession } from '../session-key.ts'
import type { BotTestRunner } from './runner.ts'
import type { TestSessions } from './spec-source.ts'

/**
 * Route nội bộ của phiên chạy thử (NC16). API đã kiểm quyền (control của bot).
 * POST /start { runId }: bắt đầu chạy bộ câu thử ở nền, trả ngay. POST /stop { runId }: dừng lần chạy và đóng các phiên đang chạy.
 * POST /close-thread { threadId, botId? }: đóng phiên `<bot>+<thread>` trong runner (nếu đang mở) và bỏ đệm spec. Thiếu botId thì lấy từ thread.
 */
export function botTestRoutes(d: { db: Db; supervisor: Pick<Supervisor, 'closeSession'>; tests: Pick<TestSessions, 'drop'>; runner: Pick<BotTestRunner, 'start' | 'stop'> }): Hono {
  const app = new Hono()
  app.post('/close-thread', async (c) => {
    const b = await c.req.json<{ threadId?: string; botId?: string }>().catch(() => ({} as { threadId?: string; botId?: string }))
    if (!b.threadId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu threadId' }, 400)
    const botId = b.botId ?? (await d.db.select({ botId: schema.thread.botId }).from(schema.thread).where(eq(schema.thread.id, b.threadId)))[0]?.botId
    // Thread đã xoá (bỏ nháp xoá thread trước khi gọi): không còn phiên nào để đóng.
    if (!botId) return c.json({ ok: true, closed: false })
    const key = personSession(botId, b.threadId)
    d.tests.drop(key)
    const closed = await d.supervisor.closeSession(key).catch(() => false)
    return c.json({ ok: true, closed })
  })
  app.post('/start', async (c) => {
    const b = await c.req.json<{ runId?: string }>().catch(() => ({} as { runId?: string }))
    if (!b.runId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu runId' }, 400)
    d.runner.start(b.runId)
    return c.json({ ok: true })
  })
  app.post('/stop', async (c) => {
    const b = await c.req.json<{ runId?: string }>().catch(() => ({} as { runId?: string }))
    if (!b.runId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu runId' }, 400)
    await d.runner.stop(b.runId)
    return c.json({ ok: true })
  })
  return app
}
