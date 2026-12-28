import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { checkSecretInput, putSecret, schema, useSecret, type Db, type SecretField, type SecretKind, type UsableSecret } from '@aris/db'
import type { CancelReason } from '../approvals/texts.ts'
import type { BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'
import { canControl } from '../computers/teach.ts'
import { ASK_TIMEOUT_MS } from '../human.ts'
import type { Projector } from '../projector.ts'
import { privateSession, type SessionKey } from '../session-key.ts'
import type { NamedValue } from './redact.ts'

export const isSecretRequestCall = (tool: string) => tool === 'secrets.request'

export const SECRET_REQUEST_TEXT = {
  declined: 'Người dùng từ chối cung cấp bí mật. Đừng xin lại ngay; làm cách khác hoặc hỏi người dùng.',
  cancelled: 'Người dùng đã nhắn tin khác nên thẻ xin bí mật đã bị bỏ; đọc tin mới và xin lại nếu vẫn cần.',
  stopped: 'Lượt đã bị dừng nên thẻ xin bí mật đã bị bỏ; người dùng chưa cung cấp.',
  timeout: 'Người dùng chưa cung cấp bí mật trong 24 giờ. Dừng việc cần bí mật và báo lại ngắn gọn.',
  stale: 'Thẻ xin bí mật không còn hiệu lực vì hệ thống vừa khởi động lại. Xin lại nếu vẫn cần.',
} as const

/** Bí mật tạm theo lượt: chỉ trong bộ nhớ runtime, xoá khi lượt kết thúc hoặc lỗi. */
export class EphemeralSecrets {
  private runs = new Map<string, { botId: string; spaceId: string; secrets: Map<string, UsableSecret> }>()
  private version = 0
  /** Giá trị giữ tạm theo space tới hạn (vd mã 2 lớp vừa điền), không gắn lượt. */
  private held: Array<{ spaceId: string; name: string; value: string; until: number }> = []

  put(runId: string, botId: string, spaceId: string, s: UsableSecret) {
    let r = this.runs.get(runId)
    if (!r) { r = { botId, spaceId, secrets: new Map() }; this.runs.set(runId, r) }
    r.secrets.set(s.name, s)
    this.version++
  }
  get(runId: string, name: string): UsableSecret | undefined { return this.runs.get(runId)?.secrets.get(name) }
  endRun(runId: string) { if (this.runs.delete(runId)) this.version++ }
  /** Giữ một giá trị trong bộ che của space `ms` mili giây (mã 2 lớp vừa điền); thêm hay hết hạn đều đổi dấu. */
  hold(spaceId: string, name: string, value: string, ms: number) {
    this.prune()
    this.held.push({ spaceId, name, value, until: Date.now() + ms })
    this.version++
  }
  private prune() {
    const now = Date.now()
    const keep = this.held.filter((h) => h.until > now)
    if (keep.length !== this.held.length) { this.held = keep; this.version++ }
  }
  /** Dấu đổi mỗi khi thêm, xoá hay hết hạn: bộ che làm mới cache. */
  stamp(): number { this.prune(); return this.version }
  /** Mọi giá trị tạm của space (gồm từng trường login và giá trị đang giữ), để che. */
  values(spaceId: string): NamedValue[] {
    this.prune()
    return [...[...this.runs.values()].filter((r) => r.spaceId === spaceId).flatMap((r) => [...r.secrets.values()])
      .flatMap((s) => [...(s.value ? [{ name: s.name, value: s.value }] : []), ...(s.fields ?? []).map((f) => ({ name: s.name, value: f.value }))]),
    ...this.held.filter((h) => h.spaceId === spaceId).map((h) => ({ name: h.name, value: h.value }))]
  }
}

/** useSecret của runtime: bí mật tạm của lượt trước, rồi tới DB. */
export async function useSecretFor(d: { db: Db; master: Buffer; ephemeral?: EphemeralSecrets }, p: { runId?: string; botId: string; spaceId: string; name: string }): Promise<UsableSecret | null> {
  const tmp = p.runId ? d.ephemeral?.get(p.runId, p.name) : undefined
  if (tmp) return tmp
  return d.db.transaction((tx) => useSecret(tx, d.master, { spaceId: p.spaceId, botId: p.botId, name: p.name }))
}

interface Spec { name: string; kind: SecretKind; origins: string[]; headerName?: string; envName?: string; fields: Array<{ label: string; selectorHint?: string; type: 'text' | 'totp' }> }
type Outcome = { kind: 'provided'; saved: boolean; userId: string } | { kind: 'declined'; userId: string } | { kind: 'cancelled'; why: CancelReason } | { kind: 'timeout' | 'stale' }
interface Waiting { /** Phiên xin: Dừng hay tin mới ở phiên khác của cùng bot không bỏ thẻ này. */ session: SessionKey; botId: string; spaceId: string; runId?: string; spec: Spec; resolve(o: Outcome): void }
export interface ProvideValues { value?: string; username?: string; password?: string; fields?: Array<{ label: string; value: string }> }

/** Bot xin bí mật bằng thẻ; giá trị đi từ API thẳng vào DB hoặc bộ nhớ runtime, không qua bridge hay model. */
export class SecretRequests {
  private waiting = new Map<string, Waiting>()
  constructor(private o: { db: Db; master: Buffer; ephemeral: EphemeralSecrets; projector: Pick<Projector, 'postCard' | 'updateCard'>; changed(): void; timeoutMs?: number }) {}

  private spec(a: Record<string, unknown>): Spec {
    const fields = (Array.isArray(a.fields) ? a.fields : []).map((f) => {
      const x = f as { label?: unknown; selectorHint?: unknown; totp?: unknown }
      return { label: String(x.label ?? '').trim(), selectorHint: x.selectorHint == null ? undefined : String(x.selectorHint), type: x.totp === true ? 'totp' as const : 'text' as const }
    })
    const input = {
      name: String(a.name ?? ''), kind: String(a.kind ?? 'text') as SecretKind, origins: Array.isArray(a.origins) ? a.origins.map(String) : [],
      headerName: a.headerName == null ? undefined : String(a.headerName), envName: a.envName == null ? undefined : String(a.envName),
      fields: fields.map((f) => ({ ...f, value: '' })),
    }
    try {
      const c = checkSecretInput(input, false)
      return { name: input.name, kind: c.kind, origins: c.origins, headerName: c.kind === 'header' ? input.headerName : undefined, envName: c.kind === 'env' ? input.envName : undefined, fields: c.kind === 'login' ? fields : [] }
    } catch (e) { throw new HandError('BAD_PARAMS', (e as Error).message) }
  }

  /** `session` là phiên xin; thiếu thì là phiên riêng của bot. */
  async request(botId: string, runId: string | undefined, a: Record<string, unknown>, session: SessionKey = privateSession(botId)): Promise<Outcome & { name: string }> {
    const spec = this.spec(a)
    const reason = String(a.reason ?? '').trim()
    if (!reason) throw new HandError('BAD_PARAMS', 'thiếu reason')
    const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new HandError('NOT_FOUND', 'không có bot')
    const id = crypto.randomUUID()
    const cardFields = spec.fields.map((f) => ({ label: f.label, selectorHint: f.selectorHint, ...(f.type === 'totp' ? { totp: true as const } : {}) }))
    const card = { kind: 'secret-request', id, botId, name: spec.name, secretKind: spec.kind, origins: spec.origins, headerName: spec.headerName, envName: spec.envName, fields: cardFields, reason, state: 'waiting', since: new Date().toISOString() }
    const outcome = new Promise<Outcome>((resolve) => {
      const timer = setTimeout(() => finish({ kind: 'timeout' }), this.o.timeoutMs ?? ASK_TIMEOUT_MS)
      const finish = (o: Outcome) => { clearTimeout(timer); this.waiting.delete(id); resolve(o) }
      this.waiting.set(id, { session, botId, spaceId: b.spaceId, runId, spec, resolve: finish })
    })
    const messageId = await this.o.projector.postCard(session, runId, card)
    const out = await outcome
    const done = out.kind === 'provided' ? { state: 'provided', saved: out.saved, by: out.userId } : out.kind === 'declined' ? { state: 'declined', by: out.userId } : out.kind === 'cancelled' ? { state: out.kind, cancelReason: out.why } : { state: out.kind }
    await this.o.projector.updateCard(messageId, { ...card, ...done, doneAt: new Date().toISOString() })
    return { ...out, name: spec.name }
  }

  private async check(cardId: string, userId: string): Promise<Waiting> {
    const w = this.waiting.get(cardId)
    if (!w) throw new HandError('NOT_FOUND', 'thẻ xin bí mật không còn chờ')
    // Chỉ chủ bot, chủ hoặc quản trị space nhập hay từ chối: bí mật gắn với bot, kể cả khi thẻ nằm trong thread riêng của thành viên.
    if (!(await canControl(this.o.db, w.botId, userId))) throw new HandError('FORBIDDEN', 'chỉ chủ bot hoặc quản trị space cung cấp được bí mật cho bot này')
    return w
  }

  /** Người dùng cung cấp giá trị: lưu Vault (gắn bot, cần quyền control) hoặc giữ tạm trong lượt. */
  async provide(p: { cardId: string; userId: string; values: ProvideValues; save: boolean }): Promise<void> {
    const w = await this.check(p.cardId, p.userId)
    const { spec } = w
    const v = p.values ?? {}
    const value = spec.kind === 'login' ? '' : spec.kind === 'basic' && v.username != null ? `${v.username}:${v.password ?? ''}` : String(v.value ?? '')
    let fields: SecretField[] | undefined
    if (spec.kind === 'login') {
      const given = new Map((Array.isArray(v.fields) ? v.fields : []).map((f) => [String(f.label), String(f.value ?? '')]))
      fields = spec.fields.map((f) => ({ label: f.label, selectorHint: f.selectorHint, type: f.type, value: given.get(f.label) ?? '' }))
    }
    const input = { name: spec.name, kind: spec.kind, origins: spec.origins, headerName: spec.headerName, envName: spec.envName, value: value || undefined, fields }
    // checkSecretInput chuẩn hoá trường mã 2 lớp (link otpauth → khoá base32 kèm tham số); putSecret tự chuẩn hoá lại từ input gốc.
    let checked: SecretField[] | null
    try { checked = checkSecretInput(input).fields } catch (e) { throw new HandError('BAD_PARAMS', (e as Error).message) }
    if (p.save) {
      if (!(await canControl(this.o.db, w.botId, p.userId))) throw new HandError('FORBIDDEN', 'lưu bí mật gắn với bot cần quyền điều khiển bot; chọn dùng tạm trong lượt')
      const [old] = await this.o.db.select({ createdBy: schema.secret.createdBy }).from(schema.secret).where(and(eq(schema.secret.spaceId, w.spaceId), eq(schema.secret.name, spec.name)))
      if (old && old.createdBy !== p.userId) throw new HandError('FORBIDDEN', 'đã có bí mật cùng tên của người khác')
      await this.o.db.transaction((tx) => putSecret(tx, this.o.master, { ...input, spaceId: w.spaceId, createdBy: p.userId, botId: w.botId }))
    } else {
      if (!w.runId) throw new HandError('BAD_PARAMS', 'lượt chạy không xác định; hãy lưu vào Vault')
      this.o.ephemeral.put(w.runId, w.botId, w.spaceId, {
        id: `tmp:${p.cardId}`, name: spec.name, kind: spec.kind, value, origins: spec.origins, botId: w.botId,
        headerName: spec.headerName ?? null, envName: spec.envName ?? null, fields: checked,
      })
    }
    this.o.changed()
    w.resolve({ kind: 'provided', saved: p.save, userId: p.userId })
  }

  async decline(p: { cardId: string; userId: string }): Promise<void> {
    const w = await this.check(p.cardId, p.userId)
    w.resolve({ kind: 'declined', userId: p.userId })
  }

  hasWaitingOf(botId: string) { return [...this.waiting.values()].some((w) => w.botId === botId) }
  cancelBot(session: SessionKey, why: CancelReason = 'stopped', keep?: ReadonlySet<string>) { for (const w of [...this.waiting.values()]) if (w.session === session && !keep?.has(w.runId!)) w.resolve({ kind: 'cancelled', why }) }
  runnerLost(spaceId: string) { for (const w of [...this.waiting.values()]) if (w.spaceId === spaceId) w.resolve({ kind: 'stale' }) }

  async handleCall(scope: string, m: { callId: string; botId: string; session?: SessionKey; runId?: string; args?: Record<string, unknown> }): Promise<BridgeResult> {
    try {
      const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      const out = await this.request(m.botId, m.runId, m.args ?? {}, m.session)
      const text = out.kind === 'provided' ? JSON.stringify({ ok: true, name: out.name, saved: out.saved }) : out.kind === 'cancelled' && out.why !== 'new-message' ? SECRET_REQUEST_TEXT.stopped : SECRET_REQUEST_TEXT[out.kind]
      return { type: 'computer.result', callId: m.callId, ok: true, text }
    } catch (e) {
      const code = e instanceof HandError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }
}

/** Route nội bộ cho API: cung cấp hoặc từ chối bí mật. Không log thân yêu cầu. */
export function secretRoutes(r: SecretRequests): Hono {
  const app = new Hono()
  app.onError((e, c) => {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    const status = code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : code === 'BAD_PARAMS' ? 400 : 500
    return c.json({ code, message: e.message }, status)
  })
  app.post('/provide', async (c) => {
    const b = (await c.req.json()) as { cardId: string; userId: string; values: ProvideValues; save: boolean }
    await r.provide({ cardId: b.cardId, userId: b.userId, values: b.values, save: b.save === true })
    return c.json({ ok: true })
  })
  app.post('/decline', async (c) => {
    const b = (await c.req.json()) as { cardId: string; userId: string }
    await r.decline(b)
    return c.json({ ok: true })
  })
  return app
}
