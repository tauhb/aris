// NC23b Hỏi ngang: nhận lệnh hỏi/huỷ từ API, chuyển xuống bridge qua hub, ghi câu trả lời vào DB, báo người đăng ký và dọn.
import { SIDE_ERRORS } from '@aris/contracts'
import { checkBudget, readChain, schema, setSideAnswer, type Db } from '@aris/db'
import type { Tx } from '@aris/db'
import { and, eq } from 'drizzle-orm'
import type { RunnerHub } from './hub.ts'
import { realBot, type SessionKey } from './session-key.ts'

export type SidePair = { question: string; answer: string }
export type SideRunnerMsg = { type: 'side.chunk' | 'side.done' | 'side.failed'; entryId: string; text?: string; partial?: string; error?: string; model?: string; message?: string }
type Flight = { chatId: string; botId: string; scopeId: string | null; timer?: ReturnType<typeof setTimeout> }

const NO_CONNECT = 'Không kết nối được bot.'
const FAILED = 'Không trả lời được.'
/** Lỗi thô của mạng, gateway hay nhà cung cấp không hiện cho người dùng: chỉ ghi log, người dùng nhận câu chung hoặc câu theo nhóm lỗi. */
function friendlyFailure(raw: string): string {
  if (/ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EPIPE|fetch failed|socket|network|\b(?:\d{1,3}\.){3}\d{1,3}\b|localhost/i.test(raw)) return SIDE_ERRORS.model
  if (/insufficient|quota|credit|billing|balance|\b402\b/i.test(raw)) return SIDE_ERRORS.quota
  if (/unauthori[sz]ed|invalid[^a-z]*(api[^a-z]*)?(key|token)|api[^a-z]*key|\b40[13]\b/i.test(raw)) return SIDE_ERRORS.auth
  return SIDE_ERRORS.model
}
const TOO_LONG = 'Câu trả lời quá lâu, hỏi lại nhé.'
export const SIDE_MAX_MS = 600_000

export class SideDesk {
  private flights = new Map<string, Flight>()
  constructor(private d: { db: Db; master: Buffer; hub: RunnerHub; ensureBot(session: SessionKey): Promise<{ scopeId: string }>; redact(botId: string): Promise<(t: string) => string>; notify(channel: string): Promise<void>; maxMs?: number }) {}

  inFlight(): Set<string> { return new Set(this.flights.keys()) }

  private async write(entryId: string, p: { answer?: string; status?: 'answering' | 'done' | 'failed' | 'cancelled'; error?: string; model?: string }): Promise<void> {
    const closing = !!p.status && p.status !== 'answering'
    try {
      const r = await this.d.db.transaction((tx) => setSideAnswer(tx as Tx, this.d.master, { entryId, ...p }))
      if (r) await this.d.notify(`side:${r.chatId}`).catch(() => {})
    } finally { if (closing) this.drop(entryId) }
  }

  private drop(entryId: string) {
    const f = this.flights.get(entryId)
    if (f?.timer) clearTimeout(f.timer)
    this.flights.delete(entryId)
  }

  /** Mục thuộc chatId, cuộc thuộc userId và chat riêng của đúng bot của phiên: phòng API truyền nhầm. */
  async owns(session: SessionKey, p: { entryId: string; chatId: string; userId: string }): Promise<boolean> {
    const [r] = await this.d.db.select({ id: schema.sideEntry.id }).from(schema.sideEntry)
      .innerJoin(schema.sideChat, eq(schema.sideChat.id, schema.sideEntry.sideChatId))
      .innerJoin(schema.thread, eq(schema.thread.id, schema.sideChat.threadId))
      .where(and(eq(schema.sideEntry.id, p.entryId), eq(schema.sideEntry.sideChatId, p.chatId), eq(schema.sideChat.userId, p.userId), eq(schema.thread.botId, realBot(session))))
    return !!r
  }

  /** Runner của scope đóng hoặc bị thay: mọi mục hỏi ngang đã gửi tới scope đó không còn ai trả lời. */
  async runnerClosed(scope: string): Promise<void> {
    const ids = [...this.flights].filter(([, f]) => f.scopeId === scope).map(([id]) => id)
    await Promise.all(ids.map((id) => this.write(id, { status: 'failed', error: SIDE_ERRORS.restart }).catch(() => {})))
  }

  close() { for (const id of [...this.flights.keys()]) this.drop(id) }

  /** Runner của scope còn câu hỏi ngang chưa trả lời xong. */
  busy(scopeId: string) { return [...this.flights.values()].some((f) => f.scopeId === scopeId) }

  /**
   * Trần chi tiêu. Hỏi ngang gọi model hiện tại của phiên, có thể là model dự phòng (lượt trước đã rơi xuống) mà runtime không biết trước.
   * Chọn an toàn: kiểm mọi model trong chuỗi dùng khoá API (khoá gói không bao giờ bị chặn); một model chạm trần là chặn.
   */
  private async overBudget(botId: string, userId: string): Promise<boolean> {
    const [b] = await this.d.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) return false
    for (const e of await readChain(this.d.db, botId)) {
      if (!e.credentialId) continue
      const [cred] = await this.d.db.select({ authKind: schema.modelCredential.authKind }).from(schema.modelCredential).where(eq(schema.modelCredential.id, e.credentialId))
      if (cred?.authKind !== 'api_key') continue
      const v = await checkBudget(this.d.db, { orgId: b.orgId, botId, userId, model: `${e.credentialId}/${e.modelId}` })
      if (!v.ok) return true
    }
    return false
  }

  async ask(session: SessionKey, p: { entryId: string; chatId: string; question: string; pairs: SidePair[]; userId: string }): Promise<void> {
    const botId = realBot(session)
    const f: Flight = { chatId: p.chatId, botId, scopeId: null }
    this.flights.set(p.entryId, f)
    // Huỷ (hoặc dọn) giữa các await làm flight bị gỡ: không gửi, không ghi đè trạng thái đã khép.
    const alive = () => this.flights.get(p.entryId) === f
    try {
      if (await this.overBudget(botId, p.userId)) return await this.write(p.entryId, { answer: '', status: 'failed', error: SIDE_ERRORS.budget })
      if (!alive()) return
      // Bridge không mở phiên cho hỏi ngang (trả 'never'): phải đảm bảo phiên đã sống trước.
      let scopeId: string
      try { scopeId = (await this.d.ensureBot(session)).scopeId } catch { return await this.write(p.entryId, { answer: '', status: 'failed', error: NO_CONNECT }) }
      if (!alive()) return
      f.scopeId = scopeId
      f.timer = setTimeout(() => void this.timeout(p.entryId), this.d.maxMs ?? SIDE_MAX_MS)
      f.timer.unref?.()
      if (!this.d.hub.send(scopeId, { type: 'side.ask', botId: session, entryId: p.entryId, question: p.question, pairs: p.pairs, userId: p.userId })) {
        await this.write(p.entryId, { answer: '', status: 'failed', error: NO_CONNECT })
      }
    } catch (e) {
      console.warn(`[hỏi ngang] ask lỗi ${(e as Error).name}`)
      await this.write(p.entryId, { answer: '', status: 'failed', error: FAILED }).catch(() => {})
    }
  }

  private async timeout(entryId: string): Promise<void> {
    const f = this.flights.get(entryId)
    if (!f) return
    if (f.scopeId) this.d.hub.send(f.scopeId, { type: 'side.cancel', entryId })
    await this.write(entryId, { status: 'failed', error: TOO_LONG }).catch(() => {})
  }

  async cancel(entryId: string): Promise<void> {
    const f = this.flights.get(entryId)
    if (!f) return
    // Runner không còn kết nối thì không ai báo lại: tự đóng mục (phần dở chưa biết, giữ chuỗi rỗng).
    // Chưa gửi xuống bridge (đang kiểm trần / mở phiên): đóng ngay, ask thấy flight bị gỡ thì dừng.
    if (!f.scopeId || !this.d.hub.send(f.scopeId, { type: 'side.cancel', entryId })) await this.write(entryId, { status: 'cancelled' })
  }

  async onRunner(m: SideRunnerMsg, scope?: string): Promise<void> {
    const f = this.flights.get(m.entryId)
    if (!f || (scope !== undefined && f.scopeId !== scope)) return
    const redact = await this.d.redact(f.botId)
    if (m.type === 'side.chunk') return this.write(m.entryId, { answer: redact(m.text ?? ''), status: 'answering' })
    if (m.type === 'side.done') return this.write(m.entryId, { answer: redact(m.text ?? ''), status: 'done', ...(m.model ? { model: m.model } : {}) })
    const partial = redact(m.partial ?? '')
    if (m.error === 'cancelled') return this.write(m.entryId, { answer: partial, status: 'cancelled' })
    const known = m.error && m.error !== 'failed' ? (SIDE_ERRORS as Record<string, string>)[m.error] : undefined
    if (!known && m.message) console.warn(`[hỏi ngang] model lỗi: ${redact(m.message).slice(0, 300)}`)
    return this.write(m.entryId, { answer: partial, status: 'failed', error: known ?? friendlyFailure(m.message ?? '') })
  }
}
