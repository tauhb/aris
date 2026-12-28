import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { changedLabels, keepApprovalMode, widensPermissions } from '@aris/contracts'
import { MASCOT_IDS } from '@aris/contracts/models'
import { applyBotChange, botNameTaken, isReservedBotName, credentialsForSpace, BotRevisionError, claimDecisionApply, DEFAULT_TIMEZONE, ensureBotVersion, getBotVersion, listBotVersions, lockBotNames, readBotSpec, readDecision, readMessage, schema, undoBotChange, type BotChanges, type BotField, type Db } from '@aris/db'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'
import { HandError } from './computers/hub.ts'
import { canControl } from './computers/teach.ts'
import { versionBot } from './bot-versions.ts'
import type { Projector } from './projector.ts'
import { isGuestSession } from './session-key.ts'

export const SETTINGS_TOOL = 'update_bot_settings'
const CALL = 'bot.updateSettings'
export const isBotSettingsCall = (tool: string) => tool === CALL
/** NC16: xem lịch sử phiên bản và đề xuất quay về (bot không tự quay về, chỉ đăng thẻ chờ người duyệt). */
const VERSIONS_CALL = 'bot.versions'
const RESTORE_CALL = 'bot.proposeRestore'
export const isBotVersionsCall = (tool: string) => tool === VERSIONS_CALL || tool === RESTORE_CALL
export const isBotRestoreCall = (tool: string) => tool === RESTORE_CALL
const VERSIONS_LIMIT = 20

const NAME_MAX = 40
const DESCRIPTION_MAX = 200
const INSTRUCTIONS_MAX = 20_000
const FIELDS: readonly BotField[] = ['name', 'mascot', 'model', 'instructions', 'description']
const LABELS: Record<BotField, string> = { name: 'tên', mascot: 'linh vật', model: 'model', instructions: 'chỉ dẫn', description: 'mô tả' }

export interface SettingChange { field: BotField; before: string; after: string }
type BotRow = typeof schema.bot.$inferSelect
type BotChangeCard = { kind: 'bot-change'; botId: string; revisionIds: string[]; summary: string; state: 'applied' | 'undone' }
/** Thẻ đề xuất quay về một phiên bản (thẻ tự quản, khuôn app-public). `live` là số bản đang dùng lúc đề xuất. */
export type BotRestoreCard = { kind: 'bot-restore'; id: string; botId: string; version: number; live: number; reason: string; changes: string[]; widens: string[]; state: 'waiting' | 'applied' | 'dismissed'; resultVersion?: number }
class NewerChange extends Error {}

const bad = (message: string) => new HandError('BAD_PARAMS', message)
const nameTaken = (name: string) => bad(`Tên "${name}" trùng một bot trong space, vì message_bot tìm bot theo tên nên hãy chọn tên khác.`)
const parseChanges = (summary: string) => (JSON.parse(summary) as { changes: SettingChange[] }).changes
// Model lưu dạng <credential>/<model>; người đọc chỉ cần tên model.
const describe = (c: SettingChange) => (c.field === 'name' ? `tên thành ${c.after}` : c.field === 'model' ? `model thành ${c.after.slice(c.after.indexOf('/') + 1)}` : LABELS[c.field])
const restoredNote = (from: number, to: number) => `[aris] Người dùng đã quay về bản ${from} (thành bản ${to}).`
const fmtAt = (d: Date) => new Intl.DateTimeFormat('vi-VN', { timeZone: DEFAULT_TIMEZONE, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d).replace(',', '')
const undoneNote = (summary: string) => `[aris] Người dùng đã hoàn tác thay đổi cài đặt của bạn ("${summary}"). Cài đặt đã trở lại như trước; đừng làm theo thay đổi đó và đừng tự đổi lại nếu người dùng chưa yêu cầu.`
const currentOf = (b: BotRow, field: BotField) => field === 'model' ? (b.modelProvider && b.modelId ? `${b.modelProvider}/${b.modelId}` : '') : b[field]

/** Tool bot tự đổi cài đặt của chính nó. Chỉ áp dụng đúng nội dung người đã duyệt trên thẻ. */
export class BotSettings {
  constructor(private o: {
    db: Db; master: Buffer; projector: Pick<Projector, 'postCard' | 'updateCard' | 'updateCardIf'>
    /** Giá trị bí mật của space cũng bị che ở đây, nên chữ đổi sau khi che là có chứa bí mật. */
    redact(botId: string): Promise<(text: string) => string>
    updated(botId: string): Promise<void>
    /** Chèn ghi chú vào session của bot, không mở lượt mới. */
    inject(botId: string, text: string): Promise<void>
  }) {}

  private async bot(botId: string): Promise<BotRow> {
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new HandError('NOT_FOUND', 'không có bot')
    return b
  }

  /** Model viết `<model>` hoặc `<credential>/<model>`; chỉ nhận model mà space của bot dùng được. */
  private async model(b: BotRow, want: string): Promise<string> {
    const creds = await credentialsForSpace(this.o.db, b.orgId, b.spaceId)
    const all = creds.flatMap((c) => c.models.map((m) => ({ cred: c.id, model: m })))
    const full = (x: { cred: string; model: string }) => `${x.cred}/${x.model}`
    const hit = all.find((x) => full(x) === want) ?? all.find((x) => x.cred === b.modelProvider && x.model === want)
    if (hit) return full(hit)
    const same = all.filter((x) => x.model === want)
    if (same.length === 1) return full(same[0]!)
    throw bad(`model "${want}" không có hoặc không rõ trong các model bot này dùng được. Dùng một trong: ${all.map(full).join(', ') || '(chưa có)'}`)
  }

  async clean(b: BotRow, field: BotField, raw: string): Promise<string> {
    if (field === 'name') {
      const name = raw.replace(/\s+/g, ' ').trim()
      if (!name) throw bad('tên không được rỗng')
      if (name.length > NAME_MAX) throw bad(`tên tối đa ${NAME_MAX} ký tự`)
      if (isReservedBotName(name)) throw bad('Không đặt được tên "everyone" vì trong nhóm từ này gọi tất cả các bot.')
      return name
    }
    if (field === 'mascot' && !(MASCOT_IDS as readonly string[]).includes(raw)) throw bad(`linh vật "${raw}" không có. Dùng một trong: ${MASCOT_IDS.join(', ')}`)
    if (field === 'model') return this.model(b, raw)
    if (field === 'instructions' && raw.length > INSTRUCTIONS_MAX) throw bad(`instructions tối đa ${INSTRUCTIONS_MAX} ký tự`)
    if (field === 'description' && raw.length > DESCRIPTION_MAX) throw bad(`mô tả tối đa ${DESCRIPTION_MAX} ký tự`)
    return raw
  }

  /** Chữ tự do vào system prompt nên không được mang giá trị bí mật. Lỗi không nhắc lại giá trị. */
  async noSecret(botId: string, values: Array<[BotField, string]>) {
    const redact = await this.o.redact(botId)
    for (const [field, value] of values) if (field !== 'mascot' && field !== 'model' && redact(value) !== value) throw bad(`${LABELS[field]} chứa giá trị bí mật nên không lưu được; dùng tên bí mật thay cho giá trị`)
  }

  /** Trong các chữ này có giá trị bí mật nào của space không (NC16: API kiểm bản nháp trước khi lưu). */
  async hasSecret(botId: string, values: string[]): Promise<boolean> {
    const redact = await this.o.redact(botId)
    return values.some((v) => redact(v) !== v)
  }

  /** Kiểm tham số rồi trả JSON `{changes}` cho thẻ duyệt; ném HandError khi tham số sai. */
  async preview(botId: string, args: unknown): Promise<string> {
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
    for (const k of Object.keys(a)) if (!FIELDS.includes(k as BotField)) throw bad(`Không đổi được "${k}" bằng tool này; chỉ đổi được ${FIELDS.join(', ')}`)
    const b = await this.bot(botId)
    const changes: SettingChange[] = []
    for (const field of FIELDS) {
      const raw = a[field]
      if (raw === undefined) continue
      if (typeof raw !== 'string') throw bad(`${field} phải là chuỗi`)
      const after = await this.clean(b, field, raw)
      const before = currentOf(b, field)
      if (after !== before) changes.push({ field, before, after })
    }
    if (!changes.length) throw bad('không có gì thay đổi')
    const renamed = changes.find((c) => c.field === 'name')
    if (renamed && await botNameTaken(this.o.db, { spaceId: b.spaceId, name: renamed.after, exceptId: b.id })) throw nameTaken(renamed.after)
    await this.noSecret(botId, changes.map((c) => [c.field, c.after]))
    return JSON.stringify({ changes })
  }

  /** Người sửa instructions trên thẻ: kiểm lại như nội dung của bot. */
  async edit(botId: string, summary: string, edited: string): Promise<string> {
    const changes = parseChanges(summary)
    const target = changes.find((c) => c.field === 'instructions')
    if (!target) throw bad('thẻ này không đổi instructions')
    const after = await this.clean(await this.bot(botId), 'instructions', edited)
    await this.noSecret(botId, [['instructions', after]])
    return JSON.stringify({ changes: changes.map((c) => (c === target ? { ...c, after } : c)) })
  }

  /** Áp dụng nội dung trên quyết định người đã duyệt, không dùng tham số bot gửi lúc thực thi. */
  private async apply(botId: string, runId: string | undefined, toolCallId: unknown, session: string = botId) {
    const decision = runId && typeof toolCallId === 'string' && toolCallId ? await this.o.db.transaction((tx) => readDecision(tx, this.o.master, { runId, toolCallId })) : null
    if (!decision || decision.botId !== botId || decision.tool !== SETTINGS_TOOL || decision.verdict !== 'allow' || decision.source !== 'user') throw new HandError('DENIED', 'thay đổi này chưa được người duyệt')
    const approved = parseChanges(decision.summary)
    const result = (c: BotChanges) => ({ applied: c, ...(c.model ? { note: 'Model mới có hiệu lực từ lượt sau.' } : {}) })
    const recorded = () => result(Object.fromEntries(approved.map((c) => [c.field, c.after])))
    // Runner khởi động lại có thể gọi lại: không áp dụng lần nữa, kể cả khi người đã Hoàn tác.
    if (decision.appliedAt) return recorded()
    const b = await this.bot(botId)
    const changes: BotChanges = {}
    // Credential hoặc bí mật có thể đã đổi trong lúc thẻ chờ.
    for (const c of approved) changes[c.field] = await this.clean(b, c.field, c.after)
    await this.noSecret(botId, approved.map((c) => [c.field, c.after]))
    const applied = await this.o.db.transaction(async (tx) => {
      // Tên có thể đã bị bot khác lấy trong lúc thẻ chờ. Lỗi thì huỷ cả claim, quyết định chưa tính là đã áp dụng.
      if (changes.name !== undefined) await lockBotNames(tx, b.spaceId)
      if (!(await claimDecisionApply(tx, decision.id))) return null
      if (changes.name !== undefined && await botNameTaken(tx, { spaceId: b.spaceId, name: changes.name, exceptId: b.id })) throw nameTaken(changes.name)
      return applyBotChange(tx, this.o.master, { botId, changes, by: `bot:${botId}`, runId })
    })
    if (!applied) return recorded()
    const { revisionIds } = applied
    // Đã commit: ghi phiên bản (lỗi chỉ ghi log, không làm hỏng lần áp dụng).
    if (revisionIds.length) await versionBot(this.o, { botId, by: `bot:${botId}`, source: 'chat' })
    if (revisionIds.length) {
      await this.o.updated(botId)
      await this.o.projector.postCard(session, runId, { kind: 'bot-change', id: crypto.randomUUID(), botId, revisionIds, summary: `Đã đổi ${approved.map(describe).join(', ')}`, state: 'applied', at: new Date().toISOString() })
    }
    return result(changes)
  }

  /** Lịch sử phiên bản của chính bot: tóm tắt từng bản, không có nội dung chỉ dẫn hay skill. */
  private async versions(botId: string, rawLimit: unknown): Promise<string> {
    const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) ? Math.min(Math.max(Math.floor(rawLimit), 1), VERSIONS_LIMIT) : 10
    // Bản đầu và bản lệch (đổi bằng đường khác) cũng phải có mặt trước khi liệt kê.
    await ensureBotVersion(this.o.db, this.o.master, botId)
    const rows = await listBotVersions(this.o.db, this.o.master, { botId, limit })
    if (!rows.length) return 'Chưa có phiên bản nào.'
    return rows.map((v) => `Bản ${v.version} · ${fmtAt(v.createdAt)} · ${v.by} · ${v.source}${v.restoredFrom ? ` (từ bản ${v.restoredFrom})` : ''} · đổi: ${v.changes.join(', ') || '(không có)'} · ghi chú: ${v.note || '(không có)'}`).join('\n')
  }

  /** Đăng thẻ đề xuất quay về và trả lời ngay. Người duyệt bấm trên thẻ → API quay về → runtime đổi trạng thái thẻ. */
  private async proposeRestore(b: BotRow, runId: string | undefined, session: string | undefined, args: unknown): Promise<string> {
    if (b.createdByBotId) throw new HandError('DENIED', 'Bot con không tự đề xuất quay về phiên bản; bot cha hoặc người dùng làm việc này.')
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
    const version = a.version
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw bad('version phải là số nguyên từ 1')
    const reason = typeof a.reason === 'string' ? a.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
    if (!reason) throw bad('thiếu reason: nói ngắn gọn vì sao nên quay về bản này')
    const live = await ensureBotVersion(this.o.db, this.o.master, b.id)
    if (version === live) throw bad(`Bản ${version} đã là bản đang dùng.`)
    const target = await getBotVersion(this.o.db, this.o.master, { botId: b.id, version })
    if (!target) throw new HandError('NOT_FOUND', `Không có bản ${version}. Gọi list_bot_versions để xem các bản còn lại.`)
    const now = (await readBotSpec(this.o.db, this.o.master, b.id)).spec
    const restored = keepApprovalMode(target.spec, now)
    const changes = changedLabels(now, restored)
    if (!changes.length) throw bad(`Cài đặt hiện tại đã giống bản ${version}, không có gì để quay về.`)
    const card: BotRestoreCard = { kind: 'bot-restore', id: crypto.randomUUID(), botId: b.id, version, live, reason, changes, widens: widensPermissions(now, restored), state: 'waiting' }
    // id thẻ cũng là id tin: API tìm thẻ đúng bằng messageId khi người bấm.
    await this.o.projector.postCard(session ?? b.id, runId, card as unknown as Record<string, unknown>, undefined, card.id)
    return `Đã gửi đề xuất quay về bản ${version}, chờ người duyệt trên thẻ. Bạn không tự quay về được; đừng đổi cài đặt cho tới khi người duyệt.`
  }

  /** API báo người đã duyệt (quay về xong) hoặc bỏ đề xuất: đổi trạng thái thẻ; quay về thì chèn ghi chú cho bot. */
  async restoreCard(p: { messageId: string; userId: string; state: 'restored' | 'dismissed'; version?: number }): Promise<{ ok: true }> {
    // Không giữ kết nối trong lúc cần kết nối khác (pool hữu hạn): đọc và kiểm quyền trước, rồi một bước nguyên tử ngắn đổi thẻ
    // (khoá advisory + đọc + ghi trong cùng giao dịch), phát sự kiện sau commit; chỉ lần thắng mới chèn ghi chú.
    const m = await this.o.db.transaction((tx) => readMessage(tx, this.o.master, p.messageId))
    const block = m?.blocks.find((x) => x.type === 'card' && x.card.kind === 'bot-restore')
    const card = block?.type === 'card' ? block.card as unknown as BotRestoreCard : undefined
    if (!card) throw new HandError('NOT_FOUND', 'không tìm thấy thẻ quay về phiên bản')
    if (!(await canControl(this.o.db, card.botId, p.userId))) throw new HandError('FORBIDDEN', 'bạn không có quyền quay về phiên bản của bot này')
    // Thẻ đã xử lý rồi (bấm hai lần, API gọi lại): không đổi, không chèn ghi chú lần nữa.
    if (card.state !== 'waiting') return { ok: true as const }
    if (p.state === 'restored' && typeof p.version !== 'number') throw bad('thiếu version của bản mới')
    const won = await this.o.projector.updateCardIf(p.messageId, (cur) => cur.state !== 'waiting' ? undefined
      : p.state === 'dismissed' ? { ...cur, state: 'dismissed' } : { ...cur, state: 'applied', resultVersion: p.version })
    if (won && p.state === 'restored') await this.o.inject(card.botId, restoredNote(card.version, p.version!))
    return { ok: true as const }
  }

  async handleCall(scope: string, m: BridgeCall | (Omit<BridgeCall, 'tool'> & { tool: string })): Promise<BridgeResult> {
    try {
      const b = await this.bot(m.botId)
      if (`space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      if (m.tool === VERSIONS_CALL) return { type: 'computer.result', callId: m.callId, ok: true, text: await this.versions(m.botId, m.args?.limit) }
      if (m.tool === RESTORE_CALL) {
        if (m.session && isGuestSession(m.session)) throw new HandError('DENIED', 'Phiên khách không đề xuất quay về phiên bản được.')
        return { type: 'computer.result', callId: m.callId, ok: true, text: await this.proposeRestore(b, m.runId, m.session, m.args) }
      }
      const out = await this.apply(m.botId, m.runId, m.args?.toolCallId, m.session)
      return { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify(out) }
    } catch (e) {
      const code = e instanceof HandError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }

  /** Hoàn tác cả thẻ trong một transaction: một trường đã đổi tiếp thì không trường nào bị ghi đè. */
  async undo(p: { messageId: string; userId: string }): Promise<{ ok: true } | { ok: false; reason: 'NEWER_CHANGE' }> {
    const m = await this.o.db.transaction((tx) => readMessage(tx, this.o.master, p.messageId))
    const block = m?.blocks.find((x) => x.type === 'card' && x.card.kind === 'bot-change')
    const card = block?.type === 'card' ? block.card as unknown as BotChangeCard : undefined
    if (!card) throw new HandError('NOT_FOUND', 'không tìm thấy thẻ đổi cài đặt')
    if (!(await canControl(this.o.db, card.botId, p.userId))) throw new HandError('FORBIDDEN', 'bạn không có quyền hoàn tác thay đổi của bot này')
    if (card.state === 'undone') return { ok: true }
    try {
      await this.o.db.transaction(async (tx) => {
        for (const revisionId of [...card.revisionIds].reverse()) {
          const r = await undoBotChange(tx, this.o.master, { revisionId, by: `user:${p.userId}` })
          if (!r.ok) throw new NewerChange()
        }
      })
    } catch (e) {
      if (e instanceof NewerChange) return { ok: false, reason: 'NEWER_CHANGE' }
      if (e instanceof BotRevisionError && e.code === 'NOT_FOUND') throw new HandError('NOT_FOUND', 'bản ghi thay đổi không còn')
      if (e instanceof BotRevisionError && e.code === 'INVALID') throw bad(e.message)
      throw e
    }
    await versionBot(this.o, { botId: card.botId, by: `user:${p.userId}`, source: 'undo' })
    await this.o.updated(card.botId)
    await this.o.projector.updateCard(p.messageId, { ...card, state: 'undone', undoneBy: p.userId, undoneAt: new Date().toISOString() })
    await this.o.inject(card.botId, undoneNote(card.summary))
    return { ok: true }
  }
}

/** Route nội bộ cho API: bấm Hoàn tác. API kiểm đăng nhập; runtime kiểm quyền control. */
export function botSettingsRoutes(s: BotSettings): Hono {
  const app = new Hono()
  app.onError((e, c) => {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    const status = code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : code === 'BAD_PARAMS' ? 400 : 500
    return c.json({ code, message: e.message }, status)
  })
  /** API kiểm chữ tự do của bản nháp: ok=false nếu có giá trị bí mật. Không nhắc lại giá trị. */
  app.post('/check-secret', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { botId?: unknown; values?: unknown }
    if (typeof b.botId !== 'string' || !Array.isArray(b.values) || b.values.some((v) => typeof v !== 'string')) throw bad('thiếu botId hoặc values')
    return c.json({ ok: !(await s.hasSecret(b.botId, b.values as string[])) })
  })
  /** API báo kết quả bấm trên thẻ bot-restore. API kiểm đăng nhập và quyền; runtime kiểm lại quyền control. */
  app.post('/restore-card', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { messageId?: unknown; userId?: unknown; state?: unknown; version?: unknown }
    if (typeof b.messageId !== 'string' || typeof b.userId !== 'string') throw bad('thiếu messageId hoặc userId')
    if (b.state !== 'restored' && b.state !== 'dismissed') throw bad('state phải là restored hoặc dismissed')
    if (b.version !== undefined && typeof b.version !== 'number') throw bad('version phải là số')
    return c.json(await s.restoreCard({ messageId: b.messageId, userId: b.userId, state: b.state, version: b.version as number | undefined }))
  })
  app.post('/undo', async (c) => {
    const b = await c.req.json().catch(() => ({})) as { messageId?: unknown; userId?: unknown }
    if (typeof b.messageId !== 'string' || typeof b.userId !== 'string') throw bad('thiếu messageId hoặc userId')
    return c.json(await s.undo({ messageId: b.messageId, userId: b.userId }))
  })
  return app
}
