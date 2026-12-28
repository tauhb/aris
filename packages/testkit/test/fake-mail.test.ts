import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { afterEach, describe, expect, it } from 'vitest'
import { startFakeMail, type FakeMail } from '../src/fake-mail.ts'
let fm: FakeMail
afterEach(async () => { await fm?.close() })
const imap = (f: FakeMail, pass = f.pass) => new ImapFlow({ host: f.host, port: f.imapPort, secure: false, auth: { user: f.user, pass }, logger: false })
const raw = (subj: string) => `From: Chị Hạnh <hanh@x.vn>\r\nTo: hotro@anphat.vn\r\nSubject: ${subj}\r\nMessage-ID: <${subj}@x>\r\nDate: Sun, 06 Dec 2026 09:52:00 +0700\r\n\r\nNội dung ${subj}\r\n`
describe('máy chủ thư giả', () => {
  it('LIST có \\Sent, SELECT, UID FETCH không đặt \\Seen', async () => {
    fm = await startFakeMail(); fm.deliver('INBOX', raw('a'))
    const c = imap(fm); await c.connect()
    const list = await c.list(); expect(list.find((b) => b.specialUse === '\\Sent')?.path).toBe('Sent')
    const lock = await c.getMailboxLock('INBOX')
    const msgs = []; for await (const m of c.fetch('1:*', { uid: true, source: true, envelope: true }, { uid: true })) msgs.push(m)
    expect(msgs).toHaveLength(1); expect(msgs[0]!.envelope?.subject).toBe('a')
    lock.release(); await c.logout()
    expect(fm.folder('INBOX').messages[0]!.flags.has('\\Seen')).toBe(false)
  })
  it('IDLE nhận EXISTS khi thả thư', async () => {
    fm = await startFakeMail(); const c = imap(fm); await c.connect(); await c.mailboxOpen('INBOX')
    const got = new Promise<number>((r) => c.on('exists', (d) => r(d.count)))
    setTimeout(() => fm.deliver('INBOX', raw('b')), 50)
    expect(await got).toBe(1); await c.logout()
  })
  it('sai mật khẩu → lỗi đăng nhập', async () => {
    fm = await startFakeMail(); await expect(imap(fm, 'sai').connect()).rejects.toMatchObject({ authenticationFailed: true })
  })
  it('SMTP nhận thư, failNext trả mã, autoSent rơi vào Sent', async () => {
    fm = await startFakeMail(); fm.autoSent = true
    const t = nodemailer.createTransport({ host: fm.host, port: fm.smtpPort, secure: false, ignoreTLS: true, auth: { user: fm.user, pass: fm.pass } })
    await t.sendMail({ from: 'hotro@anphat.vn', to: 'hanh@x.vn', subject: 'Re: a', text: 'ok', messageId: '<ch-1@aris.channel>' })
    expect(fm.sent()).toHaveLength(1); expect(fm.folder('Sent').messages).toHaveLength(1)
    fm.failNext(550); await expect(t.sendMail({ from: 'hotro@anphat.vn', to: 'x@y', text: 'x' })).rejects.toMatchObject({ responseCode: 550 })
  })
  it('APPEND, noIdle, resetUidValidity', async () => {
    fm = await startFakeMail(); fm.noIdle = true
    const c = imap(fm); await c.connect()
    expect(c.capabilities.has('IDLE')).toBe(false)
    await c.append('Sent', raw('c'), ['\\Seen']); expect(fm.folder('Sent').messages).toHaveLength(1)
    const v = fm.folder('INBOX').uidValidity; fm.resetUidValidity('INBOX'); expect(fm.folder('INBOX').uidValidity).not.toBe(v)
    await c.logout()
  })
  it('IDLE tường minh: nhận EXISTS rồi DONE; STORE đặt cờ; UID SEARCH', async () => {
    fm = await startFakeMail(); const c = imap(fm); await c.connect(); await c.mailboxOpen('INBOX')
    const got = new Promise<number>((r) => c.on('exists', (d) => r(d.count)))
    const idle = c.idle(); setTimeout(() => fm.deliver('INBOX', raw('d')), 50)
    expect(await got).toBe(1); await c.noop(); await idle
    expect(await c.search({ seen: false }, { uid: true })).toEqual([1])
    await c.messageFlagsAdd('1', ['\\Seen'], { uid: true })
    expect(fm.folder('INBOX').messages[0]!.flags.has('\\Seen')).toBe(true)
    expect(await c.search({ all: true }, { uid: true })).toEqual([1]); await c.logout()
  })
  it('resetUidValidity giữ thư, đánh số lại từ 1, ngắt phiên; client nối lại thấy UIDVALIDITY mới', async () => {
    fm = await startFakeMail(); fm.deliver('INBOX', raw('e')); fm.deliver('INBOX', raw('f'))
    const m = fm.folder('INBOX').messages; m.shift(); m[0]!.uid = 7 // lệch UID để thấy việc đánh số lại
    const c = imap(fm); await c.connect(); const lock = await c.getMailboxLock('INBOX')
    const v = fm.folder('INBOX').uidValidity; const closed = new Promise((r) => c.on('close', r))
    fm.resetUidValidity('INBOX'); await closed; lock.release()
    const f = fm.folder('INBOX'); expect(f.uidValidity).not.toBe(v); expect(f.uidNext).toBe(2)
    const c2 = imap(fm); await c2.connect(); const mb = await c2.mailboxOpen('INBOX')
    expect(mb.uidValidity).toBe(BigInt(f.uidValidity)); expect(mb.exists).toBe(1)
    const uids = await c2.search({ all: true }, { uid: true }); expect(uids).toEqual([1]); await c2.logout()
  })
  it('noIdle: EXISTS không tự đẩy, NOOP mang tới', async () => {
    fm = await startFakeMail(); fm.noIdle = true
    const c = imap(fm); await c.connect(); await c.mailboxOpen('INBOX')
    let n = 0; c.on('exists', (d) => { n = d.count })
    fm.deliver('INBOX', raw('g')); await new Promise((r) => setTimeout(r, 150)); expect(n).toBe(0)
    await c.noop(); expect(n).toBe(1); await c.logout()
  })
  it('close() nhanh dù SMTP pool còn mở kết nối', async () => {
    fm = await startFakeMail()
    const t = nodemailer.createTransport({ host: fm.host, port: fm.smtpPort, secure: false, ignoreTLS: true, pool: true, auth: { user: fm.user, pass: fm.pass } })
    await t.sendMail({ from: 'hotro@anphat.vn', to: 'hanh@x.vn', subject: 's', text: 'ok' })
    const t0 = Date.now(); await fm.close(); expect(Date.now() - t0).toBeLessThan(2000); t.close()
  })
  it('STORE trên thư mục EXAMINE bị từ chối', async () => {
    fm = await startFakeMail(); fm.deliver('INBOX', raw('h'))
    const c = imap(fm); await c.connect(); await c.mailboxOpen('INBOX', { readOnly: true })
    expect(await c.messageFlagsAdd('1', ['\\Seen'], { uid: true })).toBe(false) // imapflow trả false khi máy chủ NO
    expect(fm.folder('INBOX').messages[0]!.flags.has('\\Seen')).toBe(false); await c.logout()
  })
})
