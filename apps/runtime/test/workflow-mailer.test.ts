// NC19 Task 14 (R32): mailer hệ thống của workflow chỉ dùng khi có SMTP hoặc file outbox; không thì từ chối rõ, không báo gửi giả.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createWorkflowMailer } from '../src/workflows/mailer.ts'
import { MailerRejected } from '../src/workflows/steps/send.ts'
import { captureSmtp } from './helpers/smtp.ts'

test('không cấu hình (không smtpUrl, không outboxFile) → MailerRejected, không đẩy vào bộ nhớ rồi báo thành công', async () => {
  for (const m of [createWorkflowMailer(undefined), createWorkflowMailer({ from: 'a@b.vn' })]) {
    await expect(m.send({ to: 'k@y.vn', subject: 's', text: 't' })).rejects.toBeInstanceOf(MailerRejected)
  }
})

test('có outboxFile (dev) → ghi file', async () => {
  const f = join(mkdtempSync(join(tmpdir(), 'wfmail-')), 'outbox.jsonl')
  await createWorkflowMailer({ from: 'a@b.vn', outboxFile: f }).send({ to: 'k@y.vn', subject: 's', text: 't' })
  expect(JSON.parse(readFileSync(f, 'utf8').trim())).toEqual({ to: 'k@y.vn', subject: 's', text: 't' })
})

test('NC25b: Message-ID người gọi đặt đi qua createWorkflowMailer tới header thư thật (SMTP) và outbox (dev)', async () => {
  const smtp = await captureSmtp()
  try {
    await createWorkflowMailer({ smtpUrl: smtp.url, from: 'a@b.vn' }).send({ to: 'k@y.vn', subject: 's', text: 't' }, { messageId: '<wf-abc@aris.workflow>' })
    expect(smtp.got).toHaveLength(1)
    expect(smtp.got[0]).toMatch(/^Message-ID: <wf-abc@aris\.workflow>$/mi)
  } finally { await smtp.close() }
  const f = join(mkdtempSync(join(tmpdir(), 'wfmail-')), 'outbox.jsonl')
  await createWorkflowMailer({ from: 'a@b.vn', outboxFile: f }).send({ to: 'k@y.vn', subject: 's', text: 't' }, { messageId: '<wf-def@aris.workflow>' })
  expect(JSON.parse(readFileSync(f, 'utf8').trim())).toEqual({ to: 'k@y.vn', subject: 's', text: 't', messageId: '<wf-def@aris.workflow>' })
})
