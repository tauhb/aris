import { Hono } from 'hono'
import { getImprovement } from '@aris/db'
import type { Db } from '@aris/db'
import type { BotImprover } from './analyze.ts'

/** POST /start { id }: chạy phân tích nền, trả 202. Id lạ: 404. API đã kiểm quyền. */
export function improveRoutes(d: { db: Db; master: Buffer; improver: Pick<BotImprover, 'start'> }): Hono {
  const app = new Hono()
  app.post('/start', async (c) => {
    const b = await c.req.json<{ id?: string }>().catch(() => ({} as { id?: string }))
    if (!b.id) return c.json({ code: 'BAD_PARAMS', message: 'thiếu id' }, 400)
    let rec: Awaited<ReturnType<typeof getImprovement>>
    try { rec = await getImprovement(d.db, d.master, b.id) } catch (e) {
      console.warn('[improve]', (e as Error).name)
      return c.json({ code: 'INTERNAL', message: 'Không đọc được phiên' }, 500)
    }
    if (!rec) return c.json({ code: 'NOT_FOUND', message: 'Không tìm thấy phiên' }, 404)
    d.improver.start(b.id)
    return c.json({ ok: true }, 202)
  })
  return app
}
