// NC19: bước "Gửi tin" (spec 5, 7.2): thông báo cho thành viên, tin vào kênh, trả lời đúng cuộc trò chuyện đã kích hoạt, hoặc email.
// member/channel/reply ghi trong giao dịch của bước (tin kênh mã hoá bằng khoá space, kèm một dòng outbox) nên cùng commit với kết quả bước.
// email gửi qua `call` ngoài giao dịch; state.sending ghi trước khi gọi, nên tiến trình chết giữa chừng thì bước running thành INTERRUPTED (không gửi lại).
// Chạy thử cũng gửi thật (cửa xác nhận "Bước này làm thật" ở web, spec 7.2). `reply`: lần chạy thật phải có trigger 'channel'; chạy thử xét theo đồ (kích hoạt kênh) và đầu vào/dữ liệu ghim có kênh + cuộc trò chuyện.
// R60: thông báo workflow.message GIỮ nguyên nội dung (tối đa 500 ký tự): người nhận cần đọc tin; người nhận do người soạn chọn trong space và phải còn là thành viên lúc gửi. Dữ liệu khách chỉ vào thông báo qua biến người soạn tự đặt vào chữ.
// Kênh approve_before_send: tin ghi dạng draft, không vào outbox (như turns.ts), đầu ra { sent: false, draft: true }.
import { randomUUID } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { MAILER_BOX, queueChannelText, recordMailSent, schema, staffedChannels } from '@aris/db'
import { ConnectorError } from '../../connectors/client.ts'
import { GmailRejected } from '../gmail.ts'
import type { StepCtx, StepHandler, StepResult } from '../types.ts'
import { gmailOf, isReauth } from './email.ts'

type Cfg =
  | { to: 'member'; userIds: string[]; text: string }
  | { to: 'channel'; channelId: string; threadId: string; text: string }
  | { to: 'reply'; text: string }
  | { to: 'email'; address: string; subject: string; text: string }
type Failure = Extract<StepResult, { error: unknown }>

/** Hệ thống từ chối rõ ràng, thư chưa đi (khác lỗi mạng/không rõ kết quả). */
export class MailerRejected extends Error { constructor(message: string) { super(message); this.name = 'MailerRejected' } }

const fail = (code: Failure['error']['code'], message: string, retryable?: boolean): Failure => ({ error: { code, message, ...(retryable ? { retryable } : {}) } })
const channelFail = (why: string): Failure => fail('CHANNEL_ERROR', `Không gửi được vào kênh: ${why}`)
const EMPTY = fail('OTHER_ERROR', 'Nội dung tin trống sau khi điền biến')
const UNSURE: Failure = { error: { code: 'INTERRUPTED', message: 'Không chắc thư đã gửi chưa (gửi gặp lỗi). Kiểm tra hộp thư nhận hoặc mục Đã gửi; chạy lại sẽ gửi lại thư' } }
/** Lệnh SMTP đứng trước DATA (AUTH* xét riêng): máy chủ từ chối ở đây thì thư chưa nhận. */
const BEFORE_DATA: ReadonlySet<string> = new Set(['EHLO', 'HELO', 'STARTTLS', 'MAIL FROM', 'RCPT TO'])
const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/

/**
 * Phân loại lỗi mailer. Chắc chắn chưa gửi: hệ thống từ chối (MailerRejected), SMTP 5xx/EENVELOPE/EAUTH, hoặc chưa kết nối được (EDNS, hoặc syscall connect/getaddrinfo: nodemailer giữ syscall của lỗi gốc) -> CHANNEL_ERROR.
 * Không dùng command 'CONN': nodemailer gắn nó cho mọi lỗi socket/timeout kể cả sau DATA (thư có thể đã đi).
 * Hai loại "chắc chắn chưa gửi" mà lần sau có thể được thì đặt `retryable` (engine thử lại): chưa kết nối được, và SMTP 4xx tạm ở các lệnh TRƯỚC DATA.
 * Còn lại (timeout lúc gửi, mất kết nối giữa chừng, 4xx sau DATA hoặc không rõ lệnh) -> INTERRUPTED, không thử lại. Lời SMTP gốc chỉ vào log, không lên bước (có thể lộ tên máy chủ nội bộ).
 */
function mailFailure(e: unknown): Failure {
  if (e instanceof MailerRejected) return fail('CHANNEL_ERROR', e.message)
  const x = (e ?? {}) as { responseCode?: unknown; code?: unknown; syscall?: unknown }
  const code = typeof x.code === 'string' ? x.code : null
  // 4xx ở lệnh TRƯỚC DATA xét trước EAUTH/EENVELOPE (nodemailer gắn EAUTH cho cả AUTH 454): thư chưa nhận, lần sau có thể được.
  const command = typeof (e as { command?: unknown } | null)?.command === 'string' ? (e as { command: string }).command : ''
  if (typeof x.responseCode === 'number' && x.responseCode >= 400 && x.responseCode < 500 && (BEFORE_DATA.has(command) || command.startsWith('AUTH'))) {
    return fail('CHANNEL_ERROR', `Máy chủ thư báo bận tạm thời (mã ${x.responseCode}), thư chưa gửi`, true)
  }
  if ((typeof x.responseCode === 'number' && x.responseCode >= 500 && x.responseCode < 600) || code === 'EENVELOPE' || code === 'EAUTH') {
    return fail('CHANNEL_ERROR', `Máy chủ thư từ chối (mã ${typeof x.responseCode === 'number' ? x.responseCode : code}), thư chưa gửi`)
  }
  if (code === 'EDNS' || x.syscall === 'connect' || x.syscall === 'getaddrinfo') {
    return fail('CHANNEL_ERROR', `Không kết nối được máy chủ thư (${code ?? String(x.syscall)}), thư chưa gửi`, true)
  }
  console.error('workflow: gửi email không rõ kết quả', e instanceof Error ? e.message : e)
  return UNSURE
}

async function toChannel(ctx: StepCtx, channelId: string, threadId: string, text: string): Promise<StepResult> {
  const [ch] = await ctx.tx.select({ id: schema.channel.id, spaceId: schema.channel.spaceId, orgId: schema.channel.orgId, status: schema.channel.status, approveBeforeSend: schema.channel.approveBeforeSend, audience: schema.channel.audience }).from(schema.channel)
    .where(eq(schema.channel.id, channelId))
  if (!ch || ch.spaceId !== ctx.workflow.spaceId || ch.orgId !== ctx.workflow.orgId) return channelFail('kênh không còn hoặc không thuộc space của workflow')
  // C1: gửi tin vào kênh là quyền của người nối/trực kênh, kiểm lại lúc chạy (kể cả chạy thử, thử bước, chạy tay, trả lời): người chạy có thể đã bị bỏ khỏi kênh hoặc space.
  const staffed = ctx.run.runAs ? await staffedChannels(ctx.tx, { orgId: ctx.workflow.orgId, userId: ctx.run.runAs, channelIds: [channelId] }) : new Set<string>()
  if (!staffed.has(channelId)) return channelFail('người chạy không phải người nối hoặc trực kênh này')
  if (ch.status !== 'connected') return channelFail('kênh đang không kết nối')
  const [th] = await ctx.tx.select({ id: schema.channelThread.id, state: schema.channelThread.state, contactId: schema.channelThread.contactId }).from(schema.channelThread)
    .where(and(eq(schema.channelThread.id, threadId), eq(schema.channelThread.channelId, channelId)))
  if (!th) return channelFail('cuộc trò chuyện không còn hoặc không thuộc kênh')
  // Như inbox (nhóm chờ duyệt không trả lời được) và turns (khách bị chặn không nhận tin của bot). human/needs_human vẫn gửi được.
  if (th.state === 'pending_group') return channelFail('nhóm chưa được duyệt, hãy duyệt nhóm trước')
  if (th.contactId) {
    const [k] = await ctx.tx.select({ state: schema.channelContact.state }).from(schema.channelContact).where(eq(schema.channelContact.id, th.contactId))
    if (k?.state === 'blocked') return channelFail('khách này đã bị chặn')
  }
  // Hộp thư duyệt tin chỉ phục vụ kênh Khách: kênh Thành viên gửi thẳng dù approve_before_send bật.
  const draft = ch.approveBeforeSend && ch.audience === 'guest'
  await queueChannelText(ctx.tx, ctx.master, { channelId, threadId, text, at: ctx.now, draft })
  return { port: 'done', output: draft ? { sent: false, draft: true } : { sent: true } }
}

const idOf = (v: unknown, key: string): string | null => {
  const x = v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : null
  return typeof x === 'string' && x ? x : null
}

export const send: StepHandler = {
  kind: 'send.message',

  async run(ctx) {
    const c = ctx.config as Cfg
    if (!c.text.trim()) return EMPTY
    switch (c.to) {
      case 'member': {
        const rows = await ctx.tx.select({ userId: schema.spaceMember.userId }).from(schema.spaceMember)
          .where(and(eq(schema.spaceMember.spaceId, ctx.workflow.spaceId), inArray(schema.spaceMember.userId, c.userIds)))
        const still = new Set(rows.map((r) => r.userId))
        const userIds = [...new Set(c.userIds)].filter((u) => still.has(u))
        if (!userIds.length) return { error: { code: 'OTHER_ERROR', message: 'Không còn người nhận' } }
        await ctx.svc.notify(ctx.tx, {
          orgId: ctx.stepRun.orgId, userIds, type: 'workflow.message',
          title: `Tin từ workflow "${ctx.workflow.name}"`, body: c.text.slice(0, 500),
          link: '/app/today', dedupeKey: `workflow-msg:${ctx.stepRun.id}`, now: ctx.now,
        })
        return { port: 'done', output: { sent: true } }
      }
      case 'channel': return toChannel(ctx, c.channelId, c.threadId, c.text)
      case 'reply': {
        const channelId = idOf((ctx.input as Record<string, unknown> | null)?.channel, 'id')
        const threadId = idOf((ctx.input as Record<string, unknown> | null)?.conversation, 'threadId')
        const trig = ctx.graph.steps.find((s) => s.kind.startsWith('trigger.'))
        const fromChannel = ctx.run.mode === 'real' ? ctx.run.trigger === 'channel' : trig?.kind === 'trigger.channel'
        if (!fromChannel || !channelId || !threadId) return channelFail('Chỉ trả lời được khi workflow kích hoạt từ tin kênh')
        return toChannel(ctx, channelId, threadId, c.text)
      }
      case 'email': {
        if (!ADDRESS.test(c.address)) return fail('CHANNEL_ERROR', 'Địa chỉ email không hợp lệ')
        const conn = await gmailOf(ctx)
        const svc = ctx.svc
        // NC25b: thư qua mailer hệ thống mang Message-ID do Aris đặt, để Email tới nhận ra nó (và trả lời của nó) nếu nó về hộp thư người bật.
        const rfcId = conn ? null : `<wf-${randomUUID()}@aris.workflow>`
        return {
          state: { sending: true, via: conn ? 'gmail' : 'mailer' },
          call: async () => {
            let error: Failure | null = null
            let sent: { threadId: string; messageId: string } | null = null
            try {
              if (conn) sent = await svc.gmail.send({ connectionId: conn.connectionId, to: c.address, subject: c.subject, body: c.text })
              else await svc.mailer.send({ to: c.address, subject: c.subject, text: c.text }, { messageId: rfcId! })
            } catch (e) {
              if (conn) {
                if (isReauth(e)) error = fail('GOOGLE_NOT_CONNECTED', 'Gmail của người chạy cần nối lại')
                // 429 của Gmail (yêu cầu bị từ chối) và REFRESH_UNAVAILABLE (làm mới token thất bại TRƯỚC khi gọi Gmail): chắc chắn chưa gửi, theo mã chứ không đoán lời.
                else if (e instanceof GmailRejected) error = fail('CHANNEL_ERROR', e.message, e.status === 429)
                // 429 theo mã HTTP của máy chủ nối (ConnectorError.status), chỉ khi chưa qua chuyển hướng (passed: chặng trước có thể đã gửi).
                else if (e instanceof ConnectorError && e.status === 429 && !e.passed) error = fail('CHANNEL_ERROR', 'Gmail báo quá tần suất (HTTP 429), thư chưa gửi', true)
                else if (e instanceof ConnectorError && e.code === 'REFRESH_UNAVAILABLE') error = fail('CHANNEL_ERROR', 'Chưa làm mới được quyền Gmail của người chạy, thư chưa gửi', true)
                else { console.error('workflow: gửi Gmail không rõ kết quả', e instanceof Error ? e.message : e); error = UNSURE }
              } else error = mailFailure(e)
            }
            return async (x: StepCtx): Promise<StepResult> => {
              if (error) return error
              // NC25b: thư do Gửi tin gửi: Email tới bỏ chính thư này; trả lời trong luồng vẫn kích hoạt nhưng nối chuỗi của lần chạy này.
              if (conn && sent) await recordMailSent(x.tx, { connectionId: conn.connectionId, messageId: sent.messageId || sent.threadId, threadId: sent.threadId, runId: x.run.id, orgId: x.workflow.orgId, spaceId: x.workflow.spaceId, kind: 'send', now: x.now })
              if (rfcId) await recordMailSent(x.tx, { connectionId: MAILER_BOX, messageId: rfcId, threadId: rfcId, runId: x.run.id, orgId: x.workflow.orgId, spaceId: x.workflow.spaceId, kind: 'send', now: x.now })
              return { port: 'done', output: { sent: true } }
            }
          },
        }
      }
    }
  },
}
