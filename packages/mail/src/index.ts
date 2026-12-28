import { appendFileSync } from 'node:fs'
import nodemailer from 'nodemailer'

export interface Mail { to: string; subject: string; text: string }
/** `messageId`: Message-ID (RFC 5322, dạng `<…@…>`) do người gọi đặt, để nhận ra thư này khi nó quay lại hộp thư (NC25b, Email tới). */
export interface SendOptions { messageId?: string }
export interface Mailer { send(m: Mail, o?: SendOptions): Promise<void>; outbox: Mail[] }

export function createMailer(o: { smtpUrl?: string; from: string; outboxFile?: string }): Mailer {
  const outbox: Mail[] = []
  if (o.smtpUrl) {
    const tx = nodemailer.createTransport(o.smtpUrl)
    return { outbox, async send(m, so) { await tx.sendMail({ from: o.from, to: m.to, subject: m.subject, text: m.text, ...(so?.messageId ? { messageId: so.messageId } : {}) }) } }
  }
  // Dev/test: không gửi thật; giữ thư trong bộ nhớ và (nếu có) ghi ra file để e2e đọc mã.
  return {
    outbox,
    async send(m, so) {
      outbox.push(m); if (outbox.length > 50) outbox.shift()
      if (o.outboxFile) appendFileSync(o.outboxFile, `${JSON.stringify(so?.messageId ? { ...m, messageId: so.messageId } : m)}\n`, { mode: 0o600 })
    },
  }
}
