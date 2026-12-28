import { Hono } from 'hono'
import { GuestTurnInputZ, type GuestTurnInput, type GuestTurnResult } from '@aris/contracts/channels'
import { parseKbFilter } from '@aris/contracts'
import { isRunIds } from './run-ids.ts'
import { SAFE_ID } from './session-dirs.ts'
import { tryAsSession, type SessionKey } from './session-key.ts'
import type { ProbeInput } from './kb/sync/index.ts'
import type { PromptInput, Supervisor } from './supervisor.ts'

const badSession = { code: 'BAD_PARAMS', message: 'botId phải là khoá phiên hợp lệ' }

/**
 * hooks.fleetOff: huỷ thẻ duyệt tool fleet đang chờ của bot khi tắt quản lý bot con. hooks.purge: xoá hẳn bot, dừng mọi phiên và dọn thư mục.
 * hooks.guestBrief: tóm tắt hội thoại khách cho người trực (NC4, một lần gọi Model phụ, không tool). hooks.guestTurn: chạy một lượt khách (GĐ 6D) và chờ tới khi xong (tối đa 5 phút). hooks.guestOn: cổng công tắc Chăm sóc khách của công ty (tắt thì turn/brief trả FEATURE_OFF, không chạy). hooks.guestPurge: dọn phiên khách của thread hệ thống đã xoá.
 * hooks.kbSearch: thử tìm trong Kho (NC6, trang Kho), không ghi nhật ký tìm; ghi sổ dùng embedding cho userId (người thử).
 * hooks.gapGroup: "Gom ngay" (NC6d): gom lỗ hổng tri thức của một space thành chủ đề, chờ lượt nền đang chạy; trả số dòng đã gom.
 * hooks.kbProbe: gọi thử model embedding của khoá công ty (NC6, trang quản trị); không trả, không ghi khoá.
 * hooks.kbSyncProbe: dò thử một nguồn đồng bộ Kho (NC6c): chỉ liệt kê, không ghi DB; token (nếu có) chỉ đi tới API của nguồn, không log.
 * hooks.appAnswer: api đã kiểm quyền và ghi app_page, báo thẻ app-public (NC8b) đã duyệt hay từ chối; thân không có mật khẩu.
 */
export function internalApp(sup: Supervisor, secret: string, hooks: { holdPrompt?(p: PromptInput): Promise<boolean>; fleetOff?(botId: string): Promise<void>; modulesChanged?(p: { orgId: string; botId?: string }): Promise<void>; purge?(botId: string): Promise<{ removed: number; stopped: boolean }>; sealedPurge?(threadId: string): Promise<string>; guestTurn?(p: GuestTurnInput): Promise<GuestTurnResult>; guestPurge?(refs: Array<{ botId: string; threadId: string }>): Promise<{ removed: number }>; guestBrief?(p: { botId: string; text: string }): Promise<{ summary: string | null; suggestedReply: string | null }>; guestOn?(p: { botId: string; channelThreadId?: string }): Promise<boolean>; kbSearch?(p: { orgId: string; collectionIds: string[]; query: string; limit?: number; userId?: string; spaceId?: string; filter?: { titleLike?: string[]; updatedAfter?: string } }): Promise<{ hits: unknown[]; reranked: boolean | null }>; kbProbe?(p: { orgId: string; credentialId: string; model: string }): Promise<unknown>; kbSyncProbe?(p: ProbeInput): Promise<unknown>; gapGroup?(p: { orgId: string; spaceId: string }): Promise<number>; skillDraft?(p: { orgId: string; spaceId: string; botId: string; threadId: string; messageId: string; userId: string }): Promise<{ draft: { name: string; description: string; body: string }; source: 'helper' | 'fallback' }>; appAnswer?(p: { cardId: string; decision: 'approved' | 'denied'; userName: string }): Promise<boolean>; sideAsk?(session: SessionKey, p: { entryId: string; chatId: string; question: string; pairs: Array<{ question: string; answer: string }>; userId: string }): Promise<void>; sideCancel?(entryId: string): Promise<void>; sideOwns?(session: SessionKey, p: { entryId: string; chatId: string; userId: string }): Promise<boolean> } = {}): Hono {
  const app = new Hono()
  app.use('/internal/*', async (c, next) => (c.req.header('x-aris-internal') === secret ? next() : c.json({ error: 'forbidden' }, 403)))
  app.post('/internal/prompt', async (c) => {
    const b = await c.req.json()
    const session = tryAsSession(b?.botId)
    if (!session) return c.json(badSession, 400)
    const p = { ...b, botId: session }
    // Chỉ lượt xếp hàng mới có thể phải chờ việc nền; lượt khác gửi ngay, không đổi thứ tự.
    if (p.mode === 'queue' && hooks.holdPrompt) void sup.promptFromApi(p, () => hooks.holdPrompt!(p))
    else void sup.promptFromApi(p)
    return c.json({ accepted: true }, 202)
  })
  app.post('/internal/cancel', async (c) => {
    const b = await c.req.json()
    const session = tryAsSession(b?.botId)
    if (!session) return c.json(badSession, 400)
    // `all`: phạm vi cả bot (lưu trữ, xoá bot), khoá `<bot>` dừng mọi phiên riêng của bot. Chỉ chuyển khi client gửi đúng `true`: lời gọi thường giữ nguyên tham số cũ.
    if (!isRunIds(b.runIds)) return c.json({ code: 'BAD_PARAMS', message: 'runIds phải là mảng id lượt' }, 400)
    return c.json({ ok: true, ...(await sup.cancel(session, { stop: b.stop === true, ...(b.all === true ? { all: true } : {}), ...(b.runIds ? { runIds: b.runIds } : {}) })) })
  })
  app.post('/internal/session/prewarm', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const session = tryAsSession(b?.botId)
    if (!session) return c.json(badSession, 400)
    void sup.prewarm(session).catch((e) => console.warn(`[runtime] mở sẵn ${session}:`, (e as Error).message))
    return c.json({ accepted: true }, 202)
  })
  app.post('/internal/session/renew', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const session = tryAsSession(b?.botId)
    if (!session) return c.json(badSession, 400)
    try { await sup.newSession(session); return c.json({ ok: true }) } catch (e) {
      const m = (e as Error).message
      if (m === 'BUSY') return c.json({ code: 'BUSY' }, 409)
      if (m === 'NOT_PRIVATE') return c.json({ code: 'NOT_PRIVATE' }, 400)
      throw e
    }
  })
  app.post('/internal/session/fork', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const session = tryAsSession(b?.botId)
    if (!session) return c.json(badSession, 400)
    if (typeof b?.messageId !== 'string' || !b.messageId) return c.json({ code: 'BAD_PARAMS' }, 400)
    try { await sup.fork(session, { messageId: b.messageId }); return c.json({ ok: true }) } catch (e) {
      const m = (e as Error).message
      if (m === 'BUSY') return c.json({ code: 'BUSY' }, 409)
      if (m === 'NOT_PRIVATE') return c.json({ code: 'NOT_PRIVATE' }, 400)
      if (m === 'NOT_FOUND') return c.json({ code: 'NOT_FOUND' }, 404)
      throw e
    }
  })
  // NC23b: hỏi ngang. botId là khoá phiên chat riêng. Trả 202 ngay, kết quả ghi qua DB và báo `side:<chatId>`.
  app.post('/internal/side/ask', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    const session = tryAsSession(b?.botId)
    if (!session) return c.json(badSession, 400)
    const str = (v: unknown) => typeof v === 'string' && v.length > 0
    const pairs = b?.pairs
    if (!str(b?.entryId) || !str(b?.chatId) || !str(b?.question) || !str(b?.userId) || !Array.isArray(pairs) || !pairs.every((x) => x && typeof x.question === 'string' && typeof x.answer === 'string') || !hooks.sideAsk) return c.json({ code: 'BAD_PARAMS' }, 400)
    if (hooks.sideOwns && !(await hooks.sideOwns(session, { entryId: b.entryId, chatId: b.chatId, userId: b.userId }))) return c.json({ code: 'BAD_PARAMS' }, 400)
    void hooks.sideAsk(session, { entryId: b.entryId, chatId: b.chatId, question: b.question, pairs: pairs.map((x: { question: string; answer: string }) => ({ question: x.question, answer: x.answer })), userId: b.userId })
    return c.json({ accepted: true }, 202)
  })
  app.post('/internal/side/cancel', async (c) => {
    const b = await c.req.json().catch(() => ({}))
    if (typeof b?.entryId !== 'string' || !b.entryId || !hooks.sideCancel) return c.json({ code: 'BAD_PARAMS' }, 400)
    await hooks.sideCancel(b.entryId)
    return c.json({ ok: true })
  })
  // NC23a: nháp skill từ một tin (api đã kiểm thread là của người gọi). Không lưu gì.
  app.post('/internal/skill-draft', async (c) => {
    const b = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const f = ['orgId', 'spaceId', 'botId', 'threadId', 'messageId', 'userId'] as const
    if (!b || !hooks.skillDraft || f.some((k) => typeof b[k] !== 'string' || !b[k])) return c.json({ code: 'BAD_PARAMS', message: 'thân nháp skill sai' }, 400)
    try { return c.json(await hooks.skillDraft(Object.fromEntries(f.map((k) => [k, b[k] as string])) as never)) } catch (e) {
      if ((e as Error).message === 'NOT_FOUND') return c.json({ code: 'NOT_FOUND' }, 404)
      throw e
    }
  })
  app.post('/internal/skip-model', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { runId?: unknown }
    if (typeof b.runId !== 'string' || !b.runId) return c.json({ error: 'thiếu runId' }, 400)
    return c.json({ skipped: await sup.skipModel(b.runId) })
  })
  app.post('/internal/bot-updated', async (c) => { await sup.botUpdated((await c.req.json()).botId); return c.json({ ok: true }) })
  app.post('/internal/bots/fleet-off', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { botId?: unknown }
    if (typeof b.botId !== 'string' || !b.botId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu botId' }, 400)
    await hooks.fleetOff?.(b.botId)
    return c.json({ ok: true })
  })
  app.post('/internal/bots/purge', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { botId?: unknown }
    if (typeof b.botId !== 'string' || !SAFE_ID.test(b.botId)) return c.json({ code: 'BAD_PARAMS', message: 'thiếu botId' }, 400)
    return c.json({ ok: true, ...(await hooks.purge?.(b.botId) ?? { removed: 0, stopped: true }) })
  })
  // GĐ 3 đợt 4: xoá một cuộc trò chuyện mật. API đã kiểm người gọi là chủ cuộc; runtime chỉ nhận thread loại 'sealed'.
  app.post('/internal/sealed/purge', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { threadId?: unknown }
    if (typeof b.threadId !== 'string' || !SAFE_ID.test(b.threadId) || !hooks.sealedPurge) return c.json({ code: 'BAD_PARAMS', message: 'thiếu threadId' }, 400)
    return c.json({ result: await hooks.sealedPurge(b.threadId) })
  })
  app.post('/internal/apps/answer', async (c) => {
    const b = await c.req.json().catch(() => null) as { cardId?: unknown; decision?: unknown; userName?: unknown } | null
    if (!b || typeof b.cardId !== 'string' || !b.cardId || (b.decision !== 'approved' && b.decision !== 'denied') || typeof b.userName !== 'string' || !hooks.appAnswer) return c.json({ code: 'BAD_PARAMS', message: 'thân trả lời thẻ sai' }, 400)
    if (!(await hooks.appAnswer({ cardId: b.cardId, decision: b.decision, userName: b.userName.slice(0, 200) }))) return c.json({ code: 'NOT_FOUND', message: 'Thẻ không còn chờ duyệt' }, 404)
    return c.json({ ok: true })
  })
  app.post('/internal/guest/turn', async (c) => {
    const b = GuestTurnInputZ.safeParse(await c.req.json().catch(() => null))
    if (!b.success || !hooks.guestTurn) return c.json({ code: 'BAD_PARAMS', message: 'thân lượt khách sai' }, 400)
    if (hooks.guestOn && !(await hooks.guestOn({ botId: b.data.botId, channelThreadId: b.data.channelThreadId }))) return c.json({ status: 'error', code: 'FEATURE_OFF' } satisfies GuestTurnResult, 200)
    return c.json(await hooks.guestTurn(b.data))
  })
  app.post('/internal/guest/brief', async (c) => {
    const b = await c.req.json().catch(() => null) as { botId?: unknown; text?: unknown } | null
    if (!b || typeof b.botId !== 'string' || !SAFE_ID.test(b.botId) || typeof b.text !== 'string' || !b.text || b.text.length > 60_000 || !hooks.guestBrief) return c.json({ code: 'BAD_PARAMS', message: 'thân tóm tắt sai' }, 400)
    if (hooks.guestOn && !(await hooks.guestOn({ botId: b.botId }))) return c.json({ status: 'error', code: 'FEATURE_OFF' }, 200)
    return c.json(await hooks.guestBrief({ botId: b.botId, text: b.text }))
  })
  // Dọn phiên khách của thread hệ thống đã xoá (apps/channels gọi sau khi xoá kênh, từ chối nhóm). Id lạ bị bỏ qua.
  app.post('/internal/guest/purge', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { sessions?: unknown }
    if (!Array.isArray(b.sessions) || b.sessions.length > 10_000) return c.json({ code: 'BAD_PARAMS', message: 'thiếu sessions' }, 400)
    const refs = b.sessions.filter((x): x is { botId: string; threadId: string } => !!x && typeof x === 'object' && typeof (x as { botId?: unknown }).botId === 'string' && typeof (x as { threadId?: unknown }).threadId === 'string'
      && SAFE_ID.test((x as { botId: string }).botId) && SAFE_ID.test((x as { threadId: string }).threadId))
    return c.json({ ok: true, ...(await hooks.guestPurge?.(refs) ?? { removed: 0 }) })
  })
  // NC6: thử tìm trong Kho cho trang quản trị (web đã kiểm quyền và chọn bộ). Không ghi nhật ký tìm.
  app.post('/internal/kb/search', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orgId?: unknown; collectionIds?: unknown; query?: unknown; limit?: unknown; userId?: unknown; spaceId?: unknown; filter?: unknown }
    if (typeof b.orgId !== 'string' || !Array.isArray(b.collectionIds) || b.collectionIds.length > 500 || typeof b.query !== 'string') return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId, collectionIds hoặc query' }, 400)
    const f = (b.filter ?? {}) as { titleLike?: unknown; updatedAfter?: unknown }
    const pf = parseKbFilter({ sources: f.titleLike, updated_after: f.updatedAfter })
    if (!pf.ok) return c.json({ code: 'BAD_PARAMS', message: pf.error }, 400)
    const r = await hooks.kbSearch?.({ orgId: b.orgId, collectionIds: b.collectionIds.map(String), query: b.query.slice(0, 1000), limit: typeof b.limit === 'number' ? b.limit : undefined,
      ...(typeof b.userId === 'string' ? { userId: b.userId } : {}), ...(typeof b.spaceId === 'string' ? { spaceId: b.spaceId } : {}), ...(Object.keys(pf.filter).length ? { filter: pf.filter } : {}) })
    return c.json({ hits: r?.hits ?? [], reranked: r?.reranked ?? null })
  })
  app.post('/internal/kb/gaps/group', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orgId?: unknown; spaceId?: unknown }
    if (typeof b.orgId !== 'string' || !b.orgId || typeof b.spaceId !== 'string' || !b.spaceId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId hoặc spaceId' }, 400)
    return c.json({ grouped: (await hooks.gapGroup?.({ orgId: b.orgId, spaceId: b.spaceId })) ?? 0 })
  })
  app.post('/internal/kb/probe', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orgId?: unknown; credentialId?: unknown; model?: unknown }
    if (typeof b.orgId !== 'string' || typeof b.credentialId !== 'string' || typeof b.model !== 'string' || !b.model || b.model.length > 200) return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId, credentialId hoặc model' }, 400)
    if (!hooks.kbProbe) return c.json({ ok: false, message: 'Không gọi được model embedding.' })
    return c.json(await hooks.kbProbe({ orgId: b.orgId, credentialId: b.credentialId, model: b.model }))
  })
  app.post('/internal/kb/sync/probe', async (c) => {
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>
    if (typeof b.orgId !== 'string' || !b.orgId || typeof b.kind !== 'string' || !['drive', 'github', 'website'].includes(b.kind)) return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId hoặc kind' }, 400)
    if (!hooks.kbSyncProbe) return c.json({ ok: false, message: 'Runtime chưa bật đồng bộ' })
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
    return c.json(await hooks.kbSyncProbe({ orgId: b.orgId, kind: b.kind as ProbeInput['kind'], link: str(b.link), connectionId: str(b.connectionId) ?? null, token: str(b.token) ?? null,
      config: b.config && typeof b.config === 'object' && !Array.isArray(b.config) ? b.config as ProbeInput['config'] : undefined }))
  })
  app.post('/internal/models-changed', async (c) => { const b = await c.req.json(); await sup.modelsChanged(b.orgId, b.spaceId); return c.json({ ok: true }) })
  app.post('/internal/helper-changed', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orgId?: unknown }
    if (typeof b.orgId !== 'string' || !b.orgId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId' }, 400)
    await sup.helperChanged(b.orgId)
    return c.json({ ok: true })
  })
  // Gateway thấy gói đã dùng hết: credential nghỉ tới giờ reset cho cả tổ chức.
  app.post('/internal/model-rest', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orgId?: unknown; credentialId?: unknown; until?: unknown }
    if (typeof b.orgId !== 'string' || typeof b.credentialId !== 'string' || typeof b.until !== 'number') return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId, credentialId hoặc until' }, 400)
    await sup.restFromGateway(b.orgId, b.credentialId, b.until)
    return c.json({ ok: true })
  })
  app.post('/internal/model-checked', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orgId?: unknown; credentialId?: unknown }
    if (typeof b.orgId !== 'string' || !b.orgId || typeof b.credentialId !== 'string' || !b.credentialId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId hoặc credentialId' }, 400)
    await sup.modelChecked(b.orgId, b.credentialId)
    return c.json({ ok: true })
  })
  app.post('/internal/modules-changed', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { orgId?: unknown; botId?: unknown }
    if (typeof b.orgId !== 'string' || !b.orgId) return c.json({ code: 'BAD_PARAMS', message: 'thiếu orgId' }, 400)
    await hooks.modulesChanged?.({ orgId: b.orgId, ...(typeof b.botId === 'string' && b.botId ? { botId: b.botId } : {}) })
    return c.json({ ok: true })
  })
  app.post('/internal/skills-changed', async (c) => { sup.skillsChanged((await c.req.json()).spaceId); return c.json({ ok: true }) })
  app.post('/internal/memory-changed', async (c) => { const b = await c.req.json(); sup.memoryChanged(b.spaceId, b.botId); return c.json({ ok: true }) })
  return app
}
