import { Hono } from 'hono'
import type { GroupRouter } from './group-router.ts'
import type { Groups, Wake } from './groups.ts'
import { isRunIds } from '../run-ids.ts'

export function groupRoutes(g: Pick<Groups, 'wake' | 'stop' | 'stopBot' | 'changed'>, router: Pick<GroupRouter, 'route'>): Hono {
  const app = new Hono()
  app.post('/wake', async (c) => { const b = await c.req.json() as { threadId: string; seq: number; wakes: Wake[] }; void g.wake(b).catch((e) => console.error('[group] wake:', (e as Error).message)); return c.json({ accepted: true }, 202) })
  app.post('/route', async (c) => { const { messageId } = await c.req.json() as { messageId: string }; void router.route(messageId).catch((e) => console.error('[group] route:', (e as Error).message)); return c.json({ accepted: true }, 202) })
  app.post('/stop', async (c) => {
    const b = await c.req.json() as { threadId: string; botId?: string; runIds?: string[] }
    if (!isRunIds(b.runIds)) return c.json({ code: 'BAD_PARAMS', message: 'runIds phải là mảng id lượt' }, 400)
    return c.json(await g.stop(b))
  })
  app.post('/stop-bot', async (c) => { await g.stopBot((await c.req.json()).botId); return c.json({ ok: true }) })
  app.post('/changed', async (c) => { await g.changed(await c.req.json()); return c.json({ ok: true }) })
  return app
}
