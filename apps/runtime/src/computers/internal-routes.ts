import { putFile, recordComputerEvent, schema, type Db } from '@aris/db'
import { asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { HandError, type ComputerHub } from './hub.ts'
import type { Approvals, Decision, Scope } from './approvals.ts'
import type { Leases } from './lease.ts'
import type { ComputerManager, OfflineMode } from './manager.ts'
import type { Needs } from './need.ts'
import { canDecide } from '../approvals/who.ts'
import { typeIntoFocused } from './secrets.ts'
import type { Teach } from './teach.ts'
import type { AgentDetect } from '../agents/detect.ts'

/** Route nội bộ cho API: takeover, thẻ Cần bạn, chỉ tay, trạng thái và tệp của máy. API đã kiểm quyền người dùng. */
export function computerRoutes(d: { db: Db; master: Buffer; hub: ComputerHub; manager: ComputerManager; leases: Leases; needs: Needs; approvals?: Approvals; teach?: Teach; agentDetect?: AgentDetect }): Hono {
  const app = new Hono()
  const body = async <T>(c: { req: { json(): Promise<unknown> } }) => (await c.req.json()) as T
  app.onError((e, c) => {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    const status = code === 'SCREEN_BUSY' ? 409 : code === 'NOT_FOUND' ? 404 : code === 'DENIED' || code === 'FORBIDDEN' ? 403 : code === 'BAD_PARAMS' ? 400 : code === 'MACHINE_OFFLINE' ? 503 : 500
    return c.json({ code, message: e.message }, status)
  })

  app.post('/take', async (c) => { const b = await body<{ botId: string; userId: string }>(c); return c.json(await d.leases.take(b.botId, b.userId)) })
  app.post('/extend', async (c) => { const b = await body<{ botId: string; userId: string }>(c); return c.json(await d.leases.extend(b.botId, b.userId)) })
  app.post('/release', async (c) => { const b = await body<{ botId: string; userId: string; note?: string }>(c); await d.leases.release(b.botId, b.userId, b.note?.trim() || null); return c.json({ ok: true }) })

  // Dạy việc: API đã kiểm quyền control; runtime kiểm lại theo bot.
  const teach = () => { if (!d.teach) throw new HandError('NOT_FOUND', 'chưa bật dạy việc'); return d.teach }
  app.post('/teach/start', async (c) => { const b = await body<{ botId: string; userId: string }>(c); return c.json(await teach().start(b)) })
  app.post('/teach/note', async (c) => { const b = await body<{ sessionId: string; userId: string; text: string }>(c); await teach().note({ ...b, text: String(b.text ?? '') }); return c.json({ ok: true }) })
  app.post('/teach/stop', async (c) => { const b = await body<{ sessionId: string; userId: string }>(c); await teach().stop(b); return c.json({ ok: true }) })
  app.post('/teach/discard', async (c) => { const b = await body<{ sessionId: string; userId: string }>(c); await teach().discard(b); return c.json({ ok: true }) })
  app.post('/teach/get', async (c) => { const b = await body<{ sessionId: string }>(c); const r = await teach().draftOf(b.sessionId); if (!r) throw new HandError('NOT_FOUND', 'không có phiên dạy'); return c.json(r) })
  app.post('/teach/trial', async (c) => { const b = await body<{ sessionId: string; userId: string; inputs?: Record<string, string> }>(c); return c.json(await teach().trial({ ...b, inputs: b.inputs ?? {} })) })
  app.post('/teach/save', async (c) => { const b = await body<{ sessionId: string; userId: string; draft: unknown }>(c); return c.json(await teach().save(b)) })
  app.post('/teach/steps', async (c) => { const b = await body<{ sessionId: string }>(c); return c.json({ steps: await teach().steps(b.sessionId) }) })

  app.post('/agent-refresh', async (c) => {
    const b = await body<{ computerId: string }>(c)
    if (!d.hub.online(b.computerId)) throw new HandError('MACHINE_OFFLINE', 'máy đang tắt')
    await d.agentDetect?.refresh(b.computerId)
    return c.json({ ok: true })
  })
  app.post('/agent-login', async (c) => {
    const b = await body<{ computerId: string; agent: string }>(c)
    if (!d.hub.online(b.computerId)) throw new HandError('MACHINE_OFFLINE', 'máy đang tắt')
    if (!d.agentDetect) throw new HandError('NOT_FOUND', 'chưa bật dò CLI')
    return c.json(await d.agentDetect.login(b.computerId, b.agent))
  })
  app.post('/agent-login-cancel', async (c) => {
    const b = await body<{ computerId: string; agent: string }>(c)
    await d.agentDetect?.loginCancel(b.computerId, b.agent)
    return c.json({ ok: true })
  })
  app.post('/need-answer', async (c) => {
    const b = await body<{ botId: string; cardId: string; userId: string; userName: string }>(c)
    // Thẻ không còn chờ thì không có gì để lộ hay đóng; thẻ của bot khác coi như không có.
    const w = d.needs.pending(b.cardId)
    if (w) {
      if (w.botId !== b.botId) throw new HandError('NOT_FOUND', 'không có thẻ này')
      if (!(await canDecide(d.db, { botId: w.botId, session: w.session, userId: b.userId }))) throw new HandError('FORBIDDEN', 'bạn không xử lý được thẻ của thread này')
    }
    return c.json({ ok: d.needs.answer(b.cardId, { kind: 'skipped', userName: b.userName }) })
  })
  app.post('/approve', async (c) => {
    const b = await body<{ cardId: string; userId: string; decision: Decision; scope?: Scope; pattern?: string }>(c)
    if (!d.approvals) throw new HandError('NOT_FOUND', 'chưa bật duyệt lệnh')
    if (!['once', 'always', 'deny'].includes(b.decision)) throw new HandError('BAD_PARAMS', 'decision không hợp lệ')
    await d.approvals.answer(b)
    return c.json({ ok: true })
  })
  app.post('/type-secret', async (c) => {
    const b = await body<{ botId: string; cardId?: string; value: string; submit?: boolean }>(c)
    if (!b.value) throw new HandError('BAD_PARAMS', 'mã trống')
    await typeIntoFocused(d, b.botId, b.value, b.submit !== false)
    if (b.cardId) d.needs.answer(b.cardId, { kind: 'typed' })
    return c.json({ ok: true })
  })
  app.post('/hint-frame', async (c) => {
    const b = await body<{ botId: string; userId: string; x: number; y: number; note?: string }>(c)
    const x = Math.round(b.x), y = Math.round(b.y)
    if (!(x >= 0 && x < 1024 && y >= 0 && y < 640)) throw new HandError('BAD_PARAMS', 'toạ độ nằm ngoài màn 1024×640')
    const r = await d.manager.call<{ jpeg: string }>(b.botId, 'screen.capture', { botId: b.botId, mark: { x, y } }, 15_000)
    const meta = await d.db.transaction((tx) => putFile(tx, d.master, { botId: b.botId, name: `chi-tay-${x}-${y}.jpg`, mime: 'image/jpeg', data: Buffer.from(r.jpeg, 'base64'), createdBy: b.userId }))
    const computerId = await d.manager.forBot(b.botId)
    await d.db.transaction((tx) => recordComputerEvent(tx, d.master, { computerId, botId: b.botId, kind: 'hint', data: { tool: 'hint', x, y, note: b.note ?? '', by: b.userId }, frameFileId: meta.id }))
    return c.json({ fileId: meta.id })
  })

  app.post('/status', async (c) => {
    const { botId } = await body<{ botId: string }>(c)
    const [bot] = await d.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!bot) throw new HandError('NOT_FOUND', 'không có bot')
    const cid = await d.manager.computerIdOf(botId)
    const [comp] = cid ? await d.db.select().from(schema.computer).where(eq(schema.computer.id, cid)) : []
    const online = !!comp && d.hub.online(comp.id)
    const lease = await d.leases.active(botId)
    let files: Array<{ path: string; size: number; mtime: number }> = []
    if (online && comp?.provider !== 'external') {
      try {
        const r = await d.manager.call<{ entries: Array<{ path: string; type: string; size: number; mtime: number }> }>(botId, 'fs.list', { path: '.', depth: 2 }, 5000, { asUser: true })
        files = r.entries.filter((e) => e.type === 'file' && !e.path.startsWith('.')).sort((a, b) => b.mtime - a.mtime).slice(0, 3).map(({ path, size, mtime }) => ({ path, size, mtime }))
      } catch { /* máy bận: bỏ danh sách tệp */ }
    }
    const [dev] = comp && comp.provider === 'external' ? await d.db.select({ name: schema.computerDevice.name }).from(schema.computerDevice).where(eq(schema.computerDevice.computerId, comp.id)) : []
    const external = comp && dev ? { name: dev.name, target: comp.target } : null
    return c.json({ computerId: comp?.id ?? null, online, state: comp?.state ?? 'stopped', lease: lease && { userId: lease.userId, userName: lease.userName, expiresAt: lease.expiresAt }, files, external })
  })
  app.post('/files', async (c) => {
    const b = await body<{ botId: string; path?: string }>(c)
    return c.json(await d.manager.call(b.botId, 'fs.list', { path: b.path || '.', depth: 1 }, 15_000, { asUser: true }))
  })
  app.post('/read', async (c) => {
    const b = await body<{ botId: string; path: string }>(c)
    return c.json(await d.manager.call(b.botId, 'fs.read', { path: b.path, encoding: 'base64' }, 60_000, { asUser: true }))
  })
  app.post('/kick', async (c) => {
    const b = await body<{ computerId: string; code: number }>(c)
    if (![4403, 4423, 4424].includes(b.code)) throw new HandError('BAD_PARAMS', 'mã đóng phải là 4403, 4423 hoặc 4424')
    d.hub.kick(b.computerId, b.code)
    return c.json({ ok: true })
  })
  app.post('/online', async (c) => {
    const b = await body<{ ids: string[] }>(c)
    const online = (b.ids ?? []).filter((id) => d.hub.online(id))
    return c.json({ online, roots: Object.fromEntries(online.map((id) => [id, d.hub.info(id)?.root ?? null]).filter(([, r]) => r)) })
  })
  app.post('/restart', async (c) => { await d.manager.restart((await body<{ computerId: string }>(c)).computerId); return c.json({ ok: true }) })
  app.post('/reset', async (c) => { await d.manager.reset((await body<{ computerId: string }>(c)).computerId); return c.json({ ok: true }) })
  app.post('/set-bot-machine', async (c) => { const b = await body<{ botId: string; computerId: string | null; offlineMode: OfflineMode; userId?: string }>(c); await d.manager.setBotMachine(b.botId, b.computerId, b.offlineMode, b.userId); return c.json({ ok: true }) })
  app.post('/set-kind', async (c) => { const b = await body<{ botId: string; kind: 'team' | 'private'; userId?: string }>(c); return c.json(await d.manager.setKind(b.botId, b.kind, b.userId)) })
  const overview = async (spaceId: string) => {
    // Thứ tự cố định theo lúc tạo: không có ORDER BY thì Postgres trả máy vừa cập nhật xuống cuối, thẻ nhảy chỗ.
    const rows = await d.db.select().from(schema.computer).where(eq(schema.computer.spaceId, spaceId)).orderBy(asc(schema.computer.createdAt), asc(schema.computer.id))
    return Promise.all(rows.map(async (r) => {
      const base = { id: r.id, kind: r.kind, target: r.target, botId: r.botId, state: r.state, stoppedReason: r.stoppedReason, ramMb: r.ramMb, lastActiveAt: r.lastActiveAt }
      if (!d.hub.online(r.id) || r.target !== 'sandbox') return base
      try {
        const [st, sc] = await Promise.all([
          d.hub.call<{ memCurrent: number; chromiumSandbox?: boolean }>(r.id, 'machine.stats', {}, 5000),
          d.hub.call<{ screens: Array<{ botId: string; lastActiveMs: number }> }>(r.id, 'screen.list', {}, 5000),
        ])
        return { ...base, memCurrent: st.memCurrent, chromiumSandbox: st.chromiumSandbox, screens: sc.screens.map((s) => ({ botId: s.botId, lastActiveMs: s.lastActiveMs })) }
      } catch { return base }
    }))
  }
  app.get('/overview', async (c) => c.json(await overview(c.req.query('spaceId') ?? '')))
  /** Bản cho API: thêm RAM ngân sách của host. */
  app.post('/overview', async (c) => {
    const { spaceId } = await body<{ spaceId: string }>(c)
    return c.json({ machines: await overview(spaceId), ram: { usedMb: d.manager.ramUsed(), totalMb: d.manager.ramTotal() } })
  })
  return app
}
