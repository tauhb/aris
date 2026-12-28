// NC19: mailer hệ thống của bước "Gửi tin" (email không có Gmail). Chỉ dùng khi có SMTP hoặc file outbox (dev/e2e):
// createMailer thiếu cả hai sẽ đẩy thư vào bộ nhớ rồi báo thành công giả, nên ở đó trả MailerRejected (CHANNEL_ERROR, thư chưa đi).
import { createMailer } from '@aris/mail'
import type { StepServices } from './types.ts'
import { MailerRejected } from './steps/send.ts'

export interface MailOptions { smtpUrl?: string; from: string; outboxFile?: string }

export function createWorkflowMailer(o?: MailOptions): StepServices['mailer'] {
  if (!o || (!o.smtpUrl && !o.outboxFile)) {
    return { send: async () => { throw new MailerRejected('Máy chủ chưa cấu hình gửi thư (SMTP); hãy nối Gmail cá nhân cho người chạy, thư chưa gửi') } }
  }
  const m = createMailer(o)
  return { send: (x, o) => m.send(x, o) }
}
