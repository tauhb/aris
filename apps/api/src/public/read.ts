// NC11: endpoint đọc của /v1 (bot, kênh, hội thoại, tin nhắn, tìm transcript, việc). Mức `read`; mọi tài nguyên bó trong space của khoá,
// hội thoại/tin nhắn/tìm kiếm chỉ trong thread chủ khoá sở hữu (kind 'bot' hoặc 'api'); ngoài phạm vi là 404.
import type { Hono } from 'hono'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { SESSION_REASON_TEXT, gaugeOf, type SessionDividerCard } from '@aris/contracts'
import { latestChatSession, listMessages, schema } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { ApiFail } from './errors.ts'
import { beforeCursor, decodeCursor, encodeCursor } from './cursor.ts'
import { botInKeySpace, needLevel, pubBot, reader, type V1Env } from './guards.ts'
import { searchTranscripts } from './search.ts'

const limitOf = (v: string | undefined) => Math.min(Math.max(Number(v ?? 50) || 50, 1), 100)
const textOf = (blocks: Array<{ type: string; text?: string }>) => blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
/** Tin vạch chia phiên (NC17): công khai trả dạng chữ "Phiên mới · lý do". */
const dividerText = (blocks: Array<{ type: string; card?: Record<string, unknown> }>): string | null => {
  const card = blocks.find((b) => b.type === 'card' && b.card?.kind === 'session_divider')?.card as SessionDividerCard | undefined
  return card ? `Phiên mới · ${SESSION_REASON_TEXT[card.reason] ?? SESSION_REASON_TEXT.route}` : null
}

export function registerRead(app: Hono<V1Env>, deps: AppDeps) {
  app.get('/bots', async (c) => {
    needLevel(c, 'read')
    const bots = await c.var.rpc.bots.list({ spaceId: c.var.principal.spaceId })
    return c.json({ bots: bots.filter((b) => b.spaceId === c.var.principal.spaceId).map((b) => pubBot(b)) })
  })

  app.get('/bots/:id', async (c) => {
    needLevel(c, 'read')
    const b = await botInKeySpace(c, deps, c.req.param('id'))
    const full = (await c.var.rpc.bots.list({ spaceId: c.var.principal.spaceId })).find((x) => x.id === b.id)
    if (!full) throw new ApiFail('not_found', 'Không tìm thấy bot')
    return c.json(pubBot(full, { withInstructions: true }))
  })

  app.get('/channels', async (c) => {
    needLevel(c, 'read')
    const v = await c.var.rpc.channels.list()
    const all = [...v.mine, ...v.staffed]
    // Dòng kênh của oRPC không có spaceId nên tra space ở bảng channel.
    const spaceOf = new Map<string, string>()
    if (all.length) for (const r of await deps.systemDb.select({ id: schema.channel.id, spaceId: schema.channel.spaceId }).from(schema.channel).where(inArray(schema.channel.id, all.map((x) => x.id)))) spaceOf.set(r.id, r.spaceId)
    const seen = new Set<string>()
    const rows = all.filter((ch) => spaceOf.get(ch.id) === c.var.principal.spaceId && !seen.has(ch.id) && seen.add(ch.id))
    return c.json({ channels: rows.map((ch) => ({ id: ch.id, kind: ch.kind, name: ch.name, status: ch.status, defaultBotId: ch.defaultBot?.id ?? null })) })
  })

  app.get('/conversations', async (c) => {
    needLevel(c, 'read')
    const p = c.var.principal
    const kind = c.req.query('kind')
    if (kind && kind !== 'bot' && kind !== 'api') throw new ApiFail('bad_request', 'kind chỉ nhận "bot" hoặc "api".')
    const botId = c.req.query('botId')
    if (botId) await botInKeySpace(c, deps, botId)
    const cur = c.req.query('cursor')
    const before = cur ? decodeCursor(cur) : null
    const limit = limitOf(c.req.query('limit'))
    const T = schema.thread
    const rows = await reader(c, deps)((tx) => tx.select({ id: T.id, botId: T.botId, kind: T.kind, createdAt: T.createdAt, at: sql<string>`${T.createdAt}::text` }).from(T)
      .where(and(eq(T.spaceId, p.spaceId), eq(T.userId, p.userId), inArray(T.kind, kind ? [kind] : ['bot', 'api']), botId ? eq(T.botId, botId) : undefined, before ? beforeCursor(T.createdAt, T.id, before) : undefined))
      .orderBy(desc(T.createdAt), desc(T.id)).limit(limit + 1))
    const page = rows.slice(0, limit)
    const gauges = await reader(c, deps)(async (tx) => Promise.all(page.map(async (r) => { const s = await latestChatSession(tx, r.id); return s ? gaugeOf(s) : null })))
    return c.json({ conversations: page.map((r, i) => ({ id: r.id, botId: r.botId, kind: r.kind, createdAt: r.createdAt.toISOString(), context: gauges[i] ?? null })), cursor: rows.length > limit ? encodeCursor(page.at(-1)!.at, page.at(-1)!.id) : null })
  })

  app.get('/conversations/:id/messages', async (c) => {
    needLevel(c, 'read')
    const p = c.var.principal, id = c.req.param('id')
    const limit = limitOf(c.req.query('limit'))
    const cur = c.req.query('cursor')
    const beforeSeq = cur ? Number(cur) : undefined
    if (cur && !Number.isSafeInteger(beforeSeq)) throw new ApiFail('bad_request', 'cursor không hợp lệ.')
    const out = await reader(c, deps)(async (tx) => {
      const [th] = await tx.select().from(schema.thread).where(eq(schema.thread.id, id))
      if (!th || th.spaceId !== p.spaceId || th.userId !== p.userId || (th.kind !== 'bot' && th.kind !== 'api')) return null
      const s = await latestChatSession(tx, id)
      return { list: await listMessages(tx, deps.env.masterKey, { threadId: id, beforeSeq, limit: limit + 1 }), context: s ? gaugeOf(s) : null }
    })
    if (!out) throw new ApiFail('not_found', 'Không tìm thấy hội thoại')
    // listMessages trả cũ trước; công khai trả mới nhất trước.
    const newestFirst = [...out.list].sort((x, y) => y.seq - x.seq)
    const page = newestFirst.slice(0, limit)
    return c.json({
      context: out.context,
      messages: page.map((m) => ({ id: m.id, seq: m.seq, role: m.role, text: m.role === 'system' ? (dividerText(m.blocks as never) ?? textOf(m.blocks)) : textOf(m.blocks), runId: m.runId, createdAt: m.createdAt.toISOString() })),
      cursor: newestFirst.length > limit ? String(page.at(-1)!.seq) : null,
    })
  })

  app.get('/search', async (c) => {
    needLevel(c, 'read')
    const q = (c.req.query('q') ?? '').trim()
    if (q.length < 2 || q.length > 200) throw new ApiFail('bad_request', 'q dài 2–200 ký tự.')
    const botId = c.req.query('botId')
    if (botId) await botInKeySpace(c, deps, botId)
    return c.json(await searchTranscripts(reader(c, deps), deps.env.masterKey, { userId: c.var.principal.userId, spaceId: c.var.principal.spaceId, botId, q, cursor: c.req.query('cursor'), signal: c.req.raw.signal }))
  })

  app.get('/tasks', async (c) => {
    needLevel(c, 'read')
    const botId = c.req.query('botId')
    if (!botId) throw new ApiFail('bad_request', 'Cần botId.')
    await botInKeySpace(c, deps, botId)
    const state = c.req.query('state')
    if (state && state !== 'open' && state !== 'done') throw new ApiFail('bad_request', 'state chỉ nhận "open" hoặc "done".')
    const r = await c.var.rpc.openWork.list({ botId })
    return c.json({ tasks: r.items.filter((w) => !state || w.state === state).map((w) => ({ id: w.id, title: w.title, note: w.note, state: w.state, createdAt: new Date(w.createdAt).toISOString(), doneAt: w.doneAt ? new Date(w.doneAt).toISOString() : null })) })
  })
}
