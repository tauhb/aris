// NC19: bước "Gửi email và chờ trả lời" (spec 6.6): gửi thư bằng Gmail cá nhân của người chạy, rồi hỏi luồng thư mỗi 5 phút tới khi có trả lời hoặc hết hạn.
// Việc gửi nằm trong resume('due') ở phase 'send' (qua `call`, ngoài giao dịch): state.sending ghi cùng lúc dời hạn, nên khôi phục giữa chừng thấy
// sending mà chưa có threadId thì báo INTERRUPTED, không gửi lại thư.
import { and, desc, eq, lt } from 'drizzle-orm'
import { readStepState, recordMailSent, schema } from '@aris/db'
import { ConnectorError } from '../../connectors/client.ts'
import { GmailRejected } from '../gmail.ts'
import type { StepCtx, StepHandler, StepResult } from '../types.ts'
import { taintRun } from '../vars.ts'

type Cfg = { to: string; subject: string; body: string; hours: number }
export interface EmailState {
  phase: 'send' | 'wait'; connectionId: string; self: string
  sending?: boolean
  /** Phase 'wait': luồng thư đã gửi, mốc gửi và hạn chờ (ISO). */
  threadId?: string; messageId?: string; sentAt?: string; deadline?: string
}

const POLL_MS = 5 * 60_000
const EXPIRED_OUTPUT = { from: null, text: null, at: null }
const NOT_CONNECTED = 'Người chạy chưa nối Gmail cá nhân (hoặc không còn trong space)'
const notConnected = (message = NOT_CONNECTED): StepResult => ({ error: { code: 'GOOGLE_NOT_CONNECTED', message } })
export const isReauth = (e: unknown) => e instanceof ConnectorError && e.code === 'NEEDS_REAUTH'

/** Người chạy (run_as) nếu còn là thành viên của space, không thì null. */
async function stillMember(ctx: StepCtx): Promise<string | null> {
  const runAs = ctx.run.runAs
  if (!runAs) return null
  const [m] = await ctx.tx.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember)
    .where(and(eq(schema.spaceMember.spaceId, ctx.workflow.spaceId), eq(schema.spaceMember.userId, runAs)))
  return m ? runAs : null
}
/** Kết nối Gmail cá nhân dùng được của người chạy; null nếu họ không còn trong space hoặc chưa nối (không dùng kết nối của người khác). */
export async function gmailOf(ctx: StepCtx) {
  const runAs = await stillMember(ctx)
  return runAs ? ctx.svc.gmail.connectionOf(ctx.tx, { orgId: ctx.workflow.orgId, userId: runAs }) : null
}
/** Người chạy còn trong space và đúng kết nối đã dùng để gửi còn dùng được (của họ, ok, không disabled/shared, nguồn chưa lưu trữ). */
async function stillMine(ctx: StepCtx, connectionId: string): Promise<boolean> {
  const runAs = await stillMember(ctx)
  return !!runAs && ctx.svc.gmail.connectionUsable(ctx.tx, { orgId: ctx.workflow.orgId, userId: runAs, connectionId })
}

/** Thời hạn riêng cho một lần hỏi (nhỏ hơn hạn 120 giây của engine) để hàm áp luôn chạy và hết hạn chờ vẫn kết thúc được. Mutable để test. */
export const emailTuning = { pollTimeoutMs: 60_000 }
const withTimeout = <T,>(p: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout
  const limit = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('Hỏi Gmail quá hạn')), emailTuning.pollTimeoutMs) })
  p.catch(() => {})
  return Promise.race([p, limit]).finally(() => clearTimeout(timer))
}

const nextPoll = (now: Date, deadline: Date) => new Date(Math.min(now.getTime() + POLL_MS, deadline.getTime()))

export const email: StepHandler = {
  kind: 'wait.email',

  async run(ctx) {
    // Chạy lại (attempt > 1): bất kỳ lần trước nào đã gửi được (có threadId) thì không gửi lại, vào thẳng pha chờ với hạn mới (mốc gửi và mã thư cũ giữ nguyên).
    // Duyệt mọi lần trước theo attempt giảm dần (lần ở giữa có thể lỗi trước handler, không có state). Không lần nào có threadId (gửi không rõ kết quả):
    // người bấm Chạy lại là hành động có ý thức, cho gửi lại.
    if (ctx.stepRun.attempt > 1) {
      const prevs = await ctx.tx.select().from(schema.workflowStepRun)
        .where(and(eq(schema.workflowStepRun.runId, ctx.run.id), eq(schema.workflowStepRun.stepId, ctx.step.id), lt(schema.workflowStepRun.attempt, ctx.stepRun.attempt)))
        .orderBy(desc(schema.workflowStepRun.attempt))
      for (const prev of prevs) {
        const old = await readStepState<EmailState>(ctx.tx, ctx.master, prev)
        if (!old?.threadId || !old.sentAt) continue
        if (!(await stillMine(ctx, old.connectionId))) return notConnected()
        const deadline = new Date(ctx.now.getTime() + (ctx.config as Cfg).hours * 3_600_000)
        const state: EmailState = { ...old, phase: 'wait', sending: undefined, deadline: deadline.toISOString() }
        // NC25b: luồng cũ giờ do dòng bước này đợi (Email tới bỏ trả lời trong luồng khi đúng dòng này còn đợi).
        await recordMailSent(ctx.tx, { connectionId: old.connectionId, messageId: old.messageId || old.threadId, threadId: old.threadId, runId: ctx.run.id, stepRunId: ctx.stepRun.id, orgId: ctx.workflow.orgId, spaceId: ctx.workflow.spaceId, kind: 'wait', now: ctx.now })
        return { wait: { reason: 'email', dueAt: ctx.now, state } }
      }
    }
    const conn = await gmailOf(ctx)
    if (!conn) return notConnected()
    const state: EmailState = { phase: 'send', connectionId: conn.connectionId, self: conn.address }
    return { wait: { reason: 'email', dueAt: ctx.now, state } }
  },

  async resume(ctx, ev) {
    const cfg = ctx.config as Cfg
    if (ev.kind === 'skip') return { port: 'expired', output: EXPIRED_OUTPUT }
    const parked = (): StepResult => ({ wait: { reason: 'email', dueAt: ctx.stepRun.dueAt } })
    if (ev.kind !== 'due') return parked()
    const st = await readStepState<EmailState>(ctx.tx, ctx.master, ctx.stepRun)
    if (!st) return { error: { code: 'OTHER_ERROR', message: 'Bước mất dữ liệu trạng thái' } }

    if (st.phase === 'send') {
      // Đã bắt đầu gửi mà chưa biết kết quả (quá hạn gọi, tiến trình chết): không gửi lại.
      if (st.sending && !st.threadId) return { error: { code: 'INTERRUPTED', message: 'Không chắc thư đã gửi chưa (bị gián đoạn khi gửi). Kiểm tra mục Đã gửi của Gmail; chạy lại sẽ gửi lại thư' } }
      const conn = await gmailOf(ctx)
      if (!conn) return notConnected()
      const gmail = ctx.svc.gmail
      const next: EmailState = { phase: 'send', connectionId: conn.connectionId, self: conn.address, sending: true }
      return {
        state: next,
        call: async () => {
          let sent: { threadId: string; messageId: string }
          try { sent = await gmail.send({ connectionId: conn.connectionId, to: cfg.to, subject: cfg.subject, body: cfg.body }) } catch (e) {
            // Chắc chắn chưa gửi: bị yêu cầu nối lại, hoặc máy chủ báo lỗi rõ ràng (GmailRejected). Còn lại (mạng, kết quả đọc không ra, lỗi giao thức): không rõ đã gửi chưa.
            const error: StepResult = isReauth(e) ? notConnected('Gmail của người chạy cần nối lại')
              : e instanceof GmailRejected ? { error: { code: 'OTHER_ERROR', message: e.message } }
                : { error: { code: 'INTERRUPTED', message: 'Không chắc thư đã gửi chưa (gửi gặp lỗi). Kiểm tra mục Đã gửi của Gmail; chạy lại sẽ gửi lại thư' } }
            return () => error
          }
          return async (c) => {
            // NC25b: Email tới bỏ chính thư này, và bỏ trả lời trong luồng khi bước này còn đợi (trả lời về bước này).
            await recordMailSent(c.tx, { connectionId: conn.connectionId, messageId: sent.messageId || sent.threadId, threadId: sent.threadId, runId: c.run.id, stepRunId: c.stepRun.id, orgId: c.workflow.orgId, spaceId: c.workflow.spaceId, kind: 'wait', now: c.now })
            const deadline = new Date(c.now.getTime() + cfg.hours * 3_600_000)
            const state: EmailState = { phase: 'wait', connectionId: conn.connectionId, self: conn.address, threadId: sent.threadId, messageId: sent.messageId, sentAt: c.now.toISOString(), deadline: deadline.toISOString() }
            return { wait: { reason: 'email', dueAt: nextPoll(c.now, deadline), state } }
          }
        },
      }
    }

    // phase 'wait': hỏi luồng thư. Hạn gốc nằm sẵn trong state (engine dời dueAt +5 phút trong lúc gọi).
    const deadline = new Date(st.deadline!)
    const gmail = ctx.svc.gmail
    // Trước mỗi lần hỏi: người chạy còn trong space và đúng kết nối đã gửi còn dùng được, không thì không đọc thư bằng quyền của họ.
    if (!(await stillMine(ctx, st.connectionId))) return notConnected()
    return {
      state: st,
      call: Object.assign(async () => {
        let replies: Awaited<ReturnType<typeof gmail.replies>> = []
        let failure: unknown = null
        try { replies = await withTimeout(gmail.replies({ connectionId: st.connectionId, threadId: st.threadId!, after: new Date(st.sentAt!), self: st.self, messageId: st.messageId ?? '' })) } catch (e) { failure = e }
        return async (c: StepCtx): Promise<StepResult> => {
          if (failure && isReauth(failure)) return notConnected('Gmail của người chạy cần nối lại')
          if (failure instanceof ConnectorError && failure.code === 'SELF_UNKNOWN') return notConnected(failure.message)
          // Trước khi lưu nội dung thư vào lần chạy: quyền của người chạy còn nguyên (có thể đã mất trong lúc gọi).
          if (!(await stillMine(c, st.connectionId))) return notConnected()
          const first = replies[0]
          if (first) {
            await taintRun(c) // nội dung thư là dữ liệu từ ngoài
            return { port: 'replied', output: { from: first.from, text: first.text, at: first.at } }
          }
          const over = c.now.getTime() >= deadline.getTime()
          if (failure) {
            console.error('workflow: hỏi Gmail lỗi', failure instanceof Error ? failure.message : failure)
            if (over) return { error: { code: 'OTHER_ERROR', message: 'Không hỏi được Gmail tới hết hạn chờ, chưa biết có thư trả lời hay không' } }
          }
          if (over) return { port: 'expired', output: EXPIRED_OUTPUT }
          return { wait: { reason: 'email', dueAt: nextPoll(c.now, deadline), state: st } }
        }
      }, { pure: true }), // pha chỉ đọc: ghi kết quả hỏng không phải INTERRUPTED
    }
  },
}
