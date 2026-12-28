import { redactKeys } from '@aris/contracts'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { schema, type Db } from '@aris/db'
import type { BridgeResult } from './computers/bridge-calls.ts'
import type { CancelReason } from './approvals/texts.ts'
import { HandError } from './computers/hub.ts'
import { canDecide, canDecideAsPerson } from './approvals/who.ts'
import type { Projector } from './projector.ts'
import { isGroupSession, privateSession, type SessionKey } from './session-key.ts'

/** Thẻ hỏi người chờ tối đa 24 giờ. */
export const ASK_TIMEOUT_MS = 24 * 60 * 60_000
const MAX_OPTIONS = 8
const CALLS = ['human.ask', 'human.message'] as const
export const isHumanCall = (tool: string) => (CALLS as readonly string[]).includes(tool)

export const HUMAN_TEXT = {
  cancelled: 'Người dùng đã nhắn tin khác nên thẻ hỏi trước đã bị bỏ; đọc tin mới và hỏi lại nếu vẫn cần.',
  stopped: 'Lượt đã bị dừng nên thẻ hỏi đã bị bỏ; người dùng chưa trả lời.',
  timeout: 'Người dùng chưa trả lời trong 24 giờ. Dừng việc cần câu trả lời và báo lại ngắn gọn.',
  stale: 'Thẻ hỏi trước của bạn không còn hiệu lực vì hệ thống vừa khởi động lại; người dùng chưa trả lời. Thẻ đã chuyển sang "cần hỏi lại": nếu vẫn cần, hãy hỏi lại bằng ask_user.',
} as const

type Outcome = { kind: 'answered'; answer: string | string[]; userId: string } | { kind: 'cancelled'; why: CancelReason } | { kind: 'timeout' | 'stale' }
interface Waiting { runId?: string; /** Phiên hỏi: Dừng hay tin mới ở phiên khác của cùng bot không bỏ thẻ này. */ session: SessionKey; botId: string; spaceId: string; options: string[]; multiple: boolean; allowText: boolean; resolve(o: Outcome): void }
export interface AskInput { question: string; options?: string[]; multiple?: boolean; allowText?: boolean }

/** Người trả lời thẻ của bot: như thẻ duyệt, theo thread của phiên hỏi. Người của thread riêng (còn trong space), chủ bot, chủ hoặc quản trị space; thread nhóm chỉ chủ bot và quản trị. */
export async function canAnswerFor(db: Db, botId: string, _spaceId: string, userId: string, session: SessionKey): Promise<boolean> {
  return (await canDecide(db, { botId, session, userId })) !== null
}

/** Bot hỏi người bằng thẻ (ask_user) và báo tiến độ giữa lượt (message_user). */
export class Human {
  private waiting = new Map<string, Waiting>()
  /** Phiên có thẻ hỏi bị bỏ do runner khởi động lại: lần mở session sau chèn ghi chú. */
  private notes = new Set<SessionKey>()

  /** `redact`: bộ che chữ bot viết (Redactors.forBot). Không có thì chỉ che khoá theo tiền tố. */
  constructor(private o: { db: Db; projector: Pick<Projector, 'postCard' | 'updateCard' | 'postText'>; redact?: (botId: string) => Promise<(t: string) => string>; timeoutMs?: number }) {}

  /** `session` là phiên hỏi; thiếu thì là phiên riêng của bot. */
  async ask(botId: string, runId: string | undefined, a: AskInput, session: SessionKey = privateSession(botId)): Promise<Outcome> {
    // Câu hỏi và lựa chọn do bot viết: che trước khi lên thẻ (web, Slack/Lark). Lựa chọn lưu bản đã che để câu trả lời vẫn khớp.
    const redact = this.o.redact ? await this.o.redact(botId) : redactKeys
    const question = redact(String(a.question ?? '').trim())
    if (!question) throw new HandError('BAD_PARAMS', 'thiếu question')
    const options = (Array.isArray(a.options) ? a.options : []).map((x) => redact(String(x).trim())).filter(Boolean)
    if (options.length > MAX_OPTIONS) throw new HandError('BAD_PARAMS', `tối đa ${MAX_OPTIONS} lựa chọn`)
    const multiple = !!a.multiple && options.length > 0
    const allowText = a.allowText ?? options.length === 0
    const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new HandError('NOT_FOUND', 'không có bot')
    const id = crypto.randomUUID()
    const card = { kind: 'ask', id, botId, question, options, multiple, allowText, state: 'waiting', since: new Date().toISOString() }
    // Đăng ký chờ trước khi đăng thẻ để tin mới đến ngay lúc đó vẫn bỏ được thẻ.
    const outcome = new Promise<Outcome>((resolve) => {
      const timer = setTimeout(() => finish({ kind: 'timeout' }), this.o.timeoutMs ?? ASK_TIMEOUT_MS)
      const finish = (o: Outcome) => { clearTimeout(timer); this.waiting.delete(id); resolve(o) }
      this.waiting.set(id, { runId, session, botId, spaceId: b.spaceId, options, multiple, allowText, resolve: finish })
    })
    const messageId = await this.o.projector.postCard(session, runId, card)
    const out = await outcome
    const done = out.kind === 'answered' ? { state: 'answered', answer: out.answer, answeredBy: out.userId } : out.kind === 'cancelled' ? { state: out.kind, cancelReason: out.why } : { state: out.kind }
    await this.o.projector.updateCard(messageId, { ...card, ...done, doneAt: new Date().toISOString() })
    return out
  }

  /** Người trả lời thẻ: người của thread nơi thẻ hiện, chủ bot hoặc quản trị space. */
  /** `botId`: bot client nói thẻ thuộc về (khác bot của thẻ thì từ chối). `personOnly`: trả lời tới từ kênh Slack/Lark, chỉ người của thread. */
  async answer(p: { botId?: string; cardId: string; userId: string; answer: string | string[]; personOnly?: boolean }): Promise<void> {
    const w = this.waiting.get(p.cardId)
    if (!w) throw new HandError('NOT_FOUND', 'thẻ hỏi không còn chờ')
    if (p.botId !== undefined && p.botId !== w.botId) throw new HandError('FORBIDDEN', 'thẻ hỏi không thuộc bot này')
    const allowed = p.personOnly ? (await canDecideAsPerson(this.o.db, { botId: w.botId, session: w.session, userId: p.userId })) !== null : await canAnswerFor(this.o.db, w.botId, w.spaceId, p.userId, w.session)
    if (!allowed) throw new HandError('FORBIDDEN', 'bạn không trả lời được thẻ của bot này')
    const list = (Array.isArray(p.answer) ? p.answer : [p.answer]).map((x) => String(x).trim()).filter(Boolean)
    if (!list.length) throw new HandError('BAD_PARAMS', 'câu trả lời trống')
    if (list.length > 1 && !w.multiple) throw new HandError('BAD_PARAMS', 'thẻ này chỉ chọn một')
    if (!w.allowText && list.some((x) => !w.options.includes(x))) throw new HandError('BAD_PARAMS', 'câu trả lời không nằm trong các lựa chọn')
    // Lời của người khác người khởi động vào lượt nhóm: lượt mất quyền dùng thứ riêng của người khởi động.
    if (w.runId && isGroupSession(w.session)) await this.o.db.update(schema.run).set({ othersJoined: true }).where(and(eq(schema.run.id, w.runId), sql`${schema.run.startedBy} is distinct from ${p.userId}`))
    w.resolve({ kind: 'answered', answer: w.multiple ? list : list[0], userId: p.userId })
  }

  hasWaitingOf(botId: string) { return [...this.waiting.values()].some((w) => w.botId === botId) }

  /** Tin người dùng mới hoặc huỷ lượt: bỏ thẻ hỏi đang chờ của phiên. */
  cancelBot(session: SessionKey, why: CancelReason = 'stopped', keep?: ReadonlySet<string>) {
    for (const w of [...this.waiting.values()]) if (w.session === session && !keep?.has(w.runId!)) w.resolve({ kind: 'cancelled', why })
  }

  /** Runner của space dừng bất thường: thẻ hỏi đang chờ chuyển "cần hỏi lại", lần sau bot được nhắc. */
  runnerLost(spaceId: string) {
    for (const w of [...this.waiting.values()]) {
      if (w.spaceId !== spaceId) continue
      this.notes.add(w.session)
      w.resolve({ kind: 'stale' })
    }
  }

  /** Ghi chú cần chèn vào session của phiên (một lần), nếu có. */
  takeNote(session: SessionKey): string | undefined {
    if (!this.notes.delete(session)) return undefined
    return HUMAN_TEXT.stale
  }

  async handleCall(scope: string, m: { callId: string; botId: string; session?: SessionKey; runId?: string; tool: string; args?: Record<string, unknown> }): Promise<BridgeResult> {
    const ok = (text: string): BridgeResult => ({ type: 'computer.result', callId: m.callId, ok: true, text })
    try {
      const [b] = await this.o.db.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
      if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      const a = m.args ?? {}
      if (m.tool === 'human.message') {
        const text = String(a.text ?? '').trim()
        if (!text) throw new HandError('BAD_PARAMS', 'thiếu text')
        // Đi qua hàng đợi projector theo khoá phiên: truyền bot thật thì tin của phiên nhóm vào hàng của phiên riêng, chen trước đoạn chữ model viết trước đó.
        await this.o.projector.postText(m.session ?? m.botId, m.runId, text)
        return ok('Đã gửi tin cho người dùng.')
      }
      const out = await this.ask(m.botId, m.runId, a as unknown as AskInput, m.session)
      return ok(out.kind === 'answered' ? JSON.stringify({ answer: out.answer }) : out.kind === 'cancelled' && out.why !== 'new-message' ? HUMAN_TEXT.stopped : HUMAN_TEXT[out.kind])
    } catch (e) {
      const code = e instanceof HandError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }
}

/** Route nội bộ cho API: trả lời thẻ hỏi. API kiểm đăng nhập; runtime kiểm quyền. */
export function humanRoutes(human: Human): Hono {
  const app = new Hono()
  app.onError((e, c) => {
    const code = e instanceof HandError ? e.code : 'INTERNAL'
    const status = code === 'NOT_FOUND' ? 404 : code === 'FORBIDDEN' ? 403 : code === 'BAD_PARAMS' ? 400 : 500
    return c.json({ code, message: e.message }, status)
  })
  app.post('/answer', async (c) => {
    const b = (await c.req.json()) as { botId?: string; cardId: string; userId: string; answer: string | string[]; personOnly?: boolean }
    if (b.botId !== undefined && typeof b.botId !== 'string') throw new HandError('BAD_PARAMS', 'botId phải là chuỗi')
    if (b.personOnly !== undefined && typeof b.personOnly !== 'boolean') throw new HandError('BAD_PARAMS', 'personOnly phải là boolean')
    await human.answer(b)
    return c.json({ ok: true })
  })
  return app
}
