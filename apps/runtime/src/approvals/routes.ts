import { Hono } from 'hono'
import { HandError } from '../computers/hub.ts'
import type { Gate, GateDecision } from './gate.ts'

/** Route nội bộ cho API: bấm thẻ duyệt thao tác. API kiểm đăng nhập và bot thấy được; runtime đối chiếu bot với thẻ và kiểm quyền duyệt (chủ bot, quản trị, người của thread riêng). */
export function approvalRoutes(gate: Gate): Hono {
  const app = new Hono()
  app.onError((e, c) => {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    const status = code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : code === 'BAD_PARAMS' ? 400 : code === 'ALREADY_DECIDED' || code === 'ALREADY_FORWARDED' || code === 'ROUTINE_CHANGED' ? 409 : code === 'LIMIT' ? 400 : 500
    return c.json({ code, message: e.message }, status)
  })
  app.post('/answer', async (c) => {
    const b = (await c.req.json()) as { botId: string; cardId: string; userId: string; decision: GateDecision; pattern?: string; edited?: string; personOnly?: boolean; note?: string }
    if (typeof b.botId !== 'string' || !b.botId) throw new HandError('BAD_PARAMS', 'thiếu botId')
    if (!['once', 'always', 'deny', 'here', 'routine'].includes(b.decision)) throw new HandError('BAD_PARAMS', 'decision không hợp lệ')
    if (b.edited !== undefined && typeof b.edited !== 'string') throw new HandError('BAD_PARAMS', 'edited phải là chuỗi')
    if (b.personOnly !== undefined && typeof b.personOnly !== 'boolean') throw new HandError('BAD_PARAMS', 'personOnly phải là boolean')
    if (b.note !== undefined && typeof b.note !== 'string') throw new HandError('BAD_PARAMS', 'note phải là chuỗi')
    await gate.answer(b)
    return c.json({ ok: true })
  })
  app.post('/forward', async (c) => {
    const b = (await c.req.json()) as { botId: string; cardId: string; userId: string }
    if (typeof b.botId !== 'string' || !b.botId || typeof b.cardId !== 'string' || typeof b.userId !== 'string') throw new HandError('BAD_PARAMS', 'thiếu botId, cardId hoặc userId')
    await gate.forward(b)
    return c.json({ ok: true })
  })
  return app
}
