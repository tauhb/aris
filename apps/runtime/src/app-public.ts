// Thẻ duyệt mở link công khai trang App (NC8b, theo mẫu secret-request): bot gọi request_public_app, runtime đăng thẻ app-public và chờ.
// Người duyệt trả lời ở web → apps/api (kiểm quyền, băm mật khẩu, ghi app_page bằng db hệ thống) → POST /internal/apps/answer → answer().
// Mật khẩu không bao giờ tới runtime: thẻ chỉ có cờ needPassword, kết quả cho bot chỉ có `password: boolean`.
import { and, eq, isNull } from 'drizzle-orm'
import type { AppPublicCard } from '@aris/contracts/apps'
import type { StoredBinding } from '@aris/contracts/tables'
import { getTable, schema, type Db } from '@aris/db'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'
import { ASK_TIMEOUT_MS } from './human.ts'
import type { Projector } from './projector.ts'
import { privateSession, type SessionKey } from './session-key.ts'

export const isAppPublicCall = (tool: string) => tool === 'app.requestPublic'

type Outcome = { kind: 'approved' | 'denied'; userName: string } | { kind: 'expired' | 'cancelled' }
interface Waiting { session: SessionKey; runId?: string; botId: string; spaceId: string; card: AppPublicCard; resolve(o: Outcome): void }

class ArgError extends Error {}

export class AppPublicRequests {
  private waiting = new Map<string, Waiting>()
  constructor(private o: {
    db: Db; projector: Pick<Projector, 'postCard' | 'updateCard'>
    /** Gốc web (ARIS_BASE_URL); link công khai dùng khi chưa cài appOrigin. */
    baseUrl?: string
    /** Tên miền riêng của trang App (ARIS_APP_ORIGIN), ưu tiên hơn baseUrl. */
    appOrigin?: string
    timeoutMs?: number
  }) {}

  private args(a: Record<string, unknown>) {
    if (typeof a.slug !== 'string' || !a.slug) throw new ArgError('thiếu slug')
    for (const k of ['needPassword', 'pin'] as const) if (a[k] !== undefined && typeof a[k] !== 'boolean') throw new ArgError(`${k} phải là true hoặc false`)
    let expiresAt: string | null = null
    if (a.expiresAt !== undefined && a.expiresAt !== null) {
      const d = typeof a.expiresAt === 'string' ? new Date(a.expiresAt) : new Date(NaN)
      if (Number.isNaN(d.getTime())) throw new ArgError('expiresAt phải là ngày giờ ISO, vd 2026-12-31T17:00:00Z')
      if (d.getTime() <= Date.now()) throw new ArgError('expiresAt phải ở tương lai')
      expiresAt = d.toISOString()
    }
    return { slug: a.slug, needPassword: a.needPassword === true, pin: a.pin === true, expiresAt }
  }

  /** Bot xin mở link công khai: kiểm runner, tìm trang của chính bot, đăng thẻ và chờ người duyệt (tối đa 24 giờ). */
  async request(scope: string, m: Pick<BridgeCall, 'callId' | 'botId' | 'runId' | 'session' | 'args'>): Promise<BridgeResult> {
    const result = (ok: boolean, text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok, text })
    try {
      const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) return result(false, '[DENIED] bot không thuộc runner này')
      let a: ReturnType<AppPublicRequests['args']>
      try { a = this.args(m.args ?? {}) } catch (e) { if (e instanceof ArgError) return result(false, `[BAD_ARGS] ${e.message}`); throw e }
      const P = schema.appPage
      const [page] = await this.o.db.select({ id: P.id, title: P.title, latestVersionId: P.latestVersionId }).from(P)
        .where(and(eq(P.botId, m.botId), eq(P.slug, a.slug), isNull(P.archivedAt)))
      const [v] = page?.latestVersionId ? await this.o.db.select({ n: schema.appVersion.n, bindings: schema.appVersion.bindings }).from(schema.appVersion).where(eq(schema.appVersion.id, page.latestVersionId)) : []
      if (!page || !v) return result(false, `[NOT_FOUND] Không có trang "${a.slug}". Đăng trang bằng publish_app trước.`)
      const [run] = m.runId ? await this.o.db.select({ tainted: schema.run.tainted }).from(schema.run).where(eq(schema.run.id, m.runId)) : []
      const id = crypto.randomUUID()
      const card: AppPublicCard = { kind: 'app-public', id, botId: m.botId, pageId: page.id, title: page.title, version: v.n, pin: a.pin, needPassword: a.needPassword, expiresAt: a.expiresAt, tainted: run?.tainted === true, state: 'waiting', ...(await this.dataWarning(b.spaceId, v.bindings)) }
      const session = m.session ?? privateSession(m.botId)
      const outcome = new Promise<Outcome>((resolve) => {
        const timer = setTimeout(() => finish({ kind: 'expired' }), this.o.timeoutMs ?? ASK_TIMEOUT_MS)
        const finish = (x: Outcome) => { clearTimeout(timer); this.waiting.delete(id); resolve(x) }
        this.waiting.set(id, { session, runId: m.runId, botId: m.botId, spaceId: b.spaceId, card, resolve: finish })
      })
      // id thẻ cũng là id tin: api tìm thẻ đúng bằng cardId (khoá tin khi trả lời, chống bấm hai lần).
      let messageId: string
      try { messageId = await this.o.projector.postCard(session, m.runId, card as unknown as Record<string, unknown>, undefined, id) } catch (e) { this.waiting.get(id)?.resolve({ kind: 'cancelled' }); throw e }
      const out = await outcome
      const done: Partial<AppPublicCard> = out.kind === 'approved' || out.kind === 'denied' ? { state: out.kind, decidedBy: out.userName } : { state: 'expired' }
      // Cập nhật thẻ chỉ để hiển thị: lỗi ở đây không được làm bot mất kết quả khi link đã mở.
      try { await this.o.projector.updateCard(messageId, { ...card, ...done }) } catch (e) { console.warn(`[app-pages] cập nhật thẻ app-public lỗi ${(e as Error).name}`) }
      if (out.kind !== 'approved') return result(true, JSON.stringify({ ok: false, reason: out.kind }))
      return result(true, JSON.stringify(await this.published(page.id)))
    } catch (e) {
      console.warn(`[app-pages] request_public_app lỗi ${(e as Error).name}`)
      return result(false, '[INTERNAL] Xin mở link công khai lỗi, thử lại sau.')
    }
  }

  /** Bản mới nhất có dữ liệu bảng: liệt kê bảng và cột sẽ hiện cho bất kỳ ai có link. */
  private async dataWarning(spaceId: string, bindings: StoredBinding[] | null): Promise<{ dataWarning?: string }> {
    if (!bindings?.length) return {}
    const parts: string[] = []
    for (const b of bindings) {
      const t = await getTable(this.o.db, b.tableId)
      if (!t || t.spaceId !== spaceId) continue
      const name = (id: string) => t.columns.find((c) => c.id === id && !c.archived)?.name
      const names = b.columnIds.map(name).filter((n): n is string => !!n)
      const by = [...new Set(b.filters.map((f) => name(f.column)).filter((n): n is string => !!n))]
      parts.push(`${t.name} (${names.join(', ')}${by.length ? `; lọc theo ${by.join(', ')}` : ''})`)
    }
    return parts.length ? { dataWarning: `Trang này hiện dữ liệu bảng cho bất kỳ ai có link: ${parts.join('; ')}.` } : {}
  }

  /** Trạng thái link sau khi api đã ghi app_page: chỉ cờ có mật khẩu, không bao giờ băm hay mật khẩu. */
  private async published(pageId: string) {
    const P = schema.appPage
    const [p] = await this.o.db.select({ publicKey: P.publicKey, hasPassword: P.hasPassword, expiresAt: P.expiresAt, pinned: P.pinnedVersionId, latest: P.latestVersionId }).from(P).where(eq(P.id, pageId))
    const vid = p?.pinned ?? p?.latest
    const [v] = vid ? await this.o.db.select({ n: schema.appVersion.n }).from(schema.appVersion).where(eq(schema.appVersion.id, vid)) : []
    if (!p?.publicKey) return { ok: false as const, reason: 'not-public' }
    const origin = (this.o.appOrigin ?? this.o.baseUrl ?? '').replace(/\/+$/, '')
    return { ok: true as const, url: `${origin}/a/${p.publicKey}/`, version: v?.n ?? null, password: p.hasPassword, expiresAt: p.expiresAt?.toISOString() ?? null }
  }

  /** api đã kiểm quyền và ghi app_page; false khi thẻ không còn chờ (đã xử lý, hết hạn, runtime khởi động lại). */
  async answer(p: { cardId: string; decision: 'approved' | 'denied'; userName: string }): Promise<boolean> {
    const w = this.waiting.get(p.cardId)
    if (!w) return false
    w.resolve({ kind: p.decision, userName: p.userName })
    return true
  }

  hasWaitingOf(botId: string) { return [...this.waiting.values()].some((w) => w.botId === botId) }
  /** Dừng phiên hoặc tin mới: bỏ thẻ của phiên, bot nhận reason cancelled. */
  cancelBot(session: SessionKey, keep?: ReadonlySet<string>) { for (const w of [...this.waiting.values()]) if (w.session === session && !keep?.has(w.runId!)) w.resolve({ kind: 'cancelled' }) }
  runnerLost(spaceId: string) { for (const w of [...this.waiting.values()]) if (w.spaceId === spaceId) w.resolve({ kind: 'cancelled' }) }
}
