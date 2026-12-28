import { afterEach, describe, expect, it } from 'vitest'
import { startFakeMail, type FakeMail } from '@aris/testkit'
import { attachmentNames, buildMinimalMime, openMailBox, textParts, type MailBox } from '../src/email/imap.ts'
import { parseMail } from '../src/email/parse.ts'

const msg = (n: number, extra = '') => `From: a${n}@x.vn\r\nTo: hotro@anphat.vn\r\nSubject: thu ${n}\r\nMessage-ID: <m${n}@x>\r\n${extra}\r\nnoi dung ${n}\r\n`
let fm: FakeMail | null = null
let boxes: MailBox[] = []
const cred = (f: FakeMail, pass = f.pass, sentFolder: string | null = null) => ({
  kind: 'email' as const, address: f.user, username: f.user, password: pass, provider: 'other' as const,
  imap: { host: f.host, port: f.imapPort, secure: 'tls' as const }, smtp: { host: f.host, port: f.smtpPort, secure: 'tls' as const }, sentFolder,
})
const mk = (f: FakeMail, o: { pass?: string; sentFolder?: string | null } = {}) => {
  const b = openMailBox(cred(f, o.pass, o.sentFolder), { allowPrivate: true }); boxes.push(b); return b
}
afterEach(async () => { for (const b of boxes) await b.close(); boxes = []; await fm?.close(); fm = null })

describe('MailBox (máy chủ thư giả)', () => {
  it('open thấy thư mục Đã gửi, IDLE bật', async () => {
    fm = await startFakeMail()
    expect(await mk(fm).open()).toEqual({ sentFolder: 'Sent', idle: true })
  })
  it('theo sentFolder đã lưu nếu còn tồn tại', async () => {
    fm = await startFakeMail()
    expect((await mk(fm, { sentFolder: 'Sent' }).open()).sentFolder).toBe('Sent')
    expect((await mk(fm, { sentFolder: 'khong-co' }).open()).sentFolder).toBe('Sent')
  })
  it('không có thư mục Đã gửi: null', async () => {
    fm = await startFakeMail({ noSentFolder: true })
    expect((await mk(fm).open()).sentFolder).toBeNull()
  })
  it('status trả UIDVALIDITY/UIDNEXT', async () => {
    fm = await startFakeMail()
    fm.deliver('INBOX', msg(1))
    const b = mk(fm); await b.open()
    const s = await b.status('INBOX')
    expect(s.uidValidity).toBe(BigInt(fm.folder('INBOX').uidValidity)); expect(s.uidNext).toBe(2n)
  })
  it('fetchAfter đúng thứ tự UID, tôn trọng after và limit, KHÔNG đặt \\Seen', async () => {
    fm = await startFakeMail()
    for (let i = 1; i <= 5; i++) fm.deliver('INBOX', msg(i))
    const b = mk(fm); await b.open()
    const all = (await b.fetchAfter('INBOX', 0n, 50)).mails
    expect(all.map((m) => m.uid)).toEqual([1n, 2n, 3n, 4n, 5n])
    expect(all[2]!.raw.toString()).toContain('Subject: thu 3')
    expect(((await b.fetchAfter('INBOX', 2n, 2)).mails).map((m) => m.uid)).toEqual([3n, 4n])
    expect((await b.fetchAfter('INBOX', 5n, 50)).mails).toEqual([]) // "6:*" không được trả lại thư cuối
    for (const m of fm.folder('INBOX').messages) expect([...m.flags]).not.toContain('\\Seen')
    expect(fm.folder('INBOX').messages).toHaveLength(5) // không xoá, không chuyển
  })
  it('fetchAfter: more theo UID còn lại; trần dung lượng dừng lô nhưng luôn nhận ít nhất một thư', async () => {
    fm = await startFakeMail()
    for (let i = 1; i <= 5; i++) fm.deliver('INBOX', msg(i, `X-Pad: ${'a'.repeat(1000)}\r\n`))
    const b = mk(fm); await b.open()
    const a = await b.fetchAfter('INBOX', 0n, 50)
    expect(a.mails).toHaveLength(5); expect(a.more).toBe(false)
    const l = await b.fetchAfter('INBOX', 0n, 2)
    expect(l.mails.map((m) => m.uid)).toEqual([1n, 2n]); expect(l.more).toBe(true)
    const c = await b.fetchAfter('INBOX', 0n, 50, 2500) // ~1.1KB mỗi thư: nhận 2
    expect(c.mails.map((m) => m.uid)).toEqual([1n, 2n]); expect(c.more).toBe(true)
    const one = await b.fetchAfter('INBOX', 0n, 50, 1) // trần nhỏ hơn một thư: vẫn nhận một
    expect(one.mails.map((m) => m.uid)).toEqual([1n]); expect(one.more).toBe(true)
    const rest = await b.fetchAfter('INBOX', 4n, 50, 2500)
    expect(rest.mails.map((m) => m.uid)).toEqual([5n]); expect(rest.more).toBe(false)
  })
  it('đọc thư mục Đã gửi cũng không đổi cờ', async () => {
    fm = await startFakeMail()
    fm.deliver('Sent', msg(9))
    const b = mk(fm); await b.open()
    expect(((await b.fetchAfter('Sent', 0n, 10)).mails).map((m) => m.uid)).toEqual([1n])
    expect([...fm.folder('Sent').messages[0]!.flags]).toEqual([])
  })
  it('thư đọc ra parse được', async () => {
    fm = await startFakeMail()
    fm.deliver('INBOX', msg(1))
    const b = mk(fm); await b.open()
    const p = await parseMail(((await b.fetchAfter('INBOX', 0n, 1)).mails)[0]!.raw)
    expect(p.rfcId).toBe('<m1@x>'); expect(p.newPart).toBe('noi dung 1')
  })
  it('wait trả exists khi có thư mới', async () => {
    fm = await startFakeMail()
    const b = mk(fm); await b.open()
    const w = b.wait(5000)
    await new Promise((r) => setTimeout(r, 200))
    fm.deliver('INBOX', msg(1))
    expect(await w).toBe('exists')
  })
  it('mất kết nối giữa lúc wait: dừng ngay với lỗi network', async () => {
    fm = await startFakeMail()
    const b = mk(fm); await b.open()
    const t0 = Date.now()
    const w = b.wait(3000).catch((e: Error) => e)
    await new Promise((r) => setTimeout(r, 200))
    fm.kick()
    expect(await w).toMatchObject({ kind: 'network' })
    expect(Date.now() - t0).toBeLessThan(1000)
  })
  it('đóng hộp thư giữa lúc wait: wait dừng ngay', async () => {
    fm = await startFakeMail()
    const b = mk(fm); await b.open()
    const w = b.wait(5000)
    await new Promise((r) => setTimeout(r, 100))
    const t0 = Date.now()
    await b.close()
    expect(await w.catch(() => 'loi')).toBeDefined()
    expect(Date.now() - t0).toBeLessThan(1000)
  })
  it('MailBox dùng một lần: open lần hai ném lỗi, kể cả sau khi rớt hay đóng', async () => {
    fm = await startFakeMail()
    const b = mk(fm); await b.open()
    await expect(b.open()).rejects.toMatchObject({ code: 'REOPEN' })
    const gone = new Promise((r) => b.onClose(r)); fm.kick(); await gone
    await expect(b.open()).rejects.toMatchObject({ code: 'REOPEN' })
    const b2 = mk(fm); await b2.open() // hộp mới dùng bình thường
    expect(await b2.wait(100)).toBe('timeout')
  })
  it('wait hết giờ thì timeout', async () => {
    fm = await startFakeMail()
    const b = mk(fm); await b.open()
    expect(await b.wait(150)).toBe('timeout')
  })
  it('noIdle: wait(100) timeout, lần fetchAfter sau thấy thư mới', async () => {
    fm = await startFakeMail(); fm.noIdle = true
    const b = mk(fm)
    expect((await b.open()).idle).toBe(false)
    const w = b.wait(100)
    fm.deliver('INBOX', msg(1))
    expect(await w).toBe('timeout')
    expect(((await b.fetchAfter('INBOX', 0n, 10)).mails).map((m) => m.uid)).toEqual([1n])
  })
  it('append thêm thư vào Đã gửi', async () => {
    fm = await startFakeMail()
    const b = mk(fm); await b.open()
    await b.append('Sent', Buffer.from(msg(7)))
    expect(fm.folder('Sent').messages).toHaveLength(1)
  })
  it('kick gọi onClose kind network', async () => {
    fm = await startFakeMail()
    const b = mk(fm); await b.open()
    const got = new Promise<{ kind: string; code: string }>((r) => b.onClose(r))
    fm.kick()
    expect((await got).kind).toBe('network')
  })
  it('mật khẩu sai: open ném lỗi kind auth, không lộ mật khẩu', async () => {
    fm = await startFakeMail()
    const e = await mk(fm, { pass: 'sai-bet' }).open().catch((x: Error) => x)
    expect(e).toMatchObject({ kind: 'auth' })
    expect(JSON.stringify(e) + String((e as Error).message)).not.toContain('sai-bet')
  })
  it('máy chủ không nối được: kind network', async () => {
    fm = await startFakeMail()
    const c = cred(fm); c.imap.port = 1
    const b = openMailBox(c, { allowPrivate: true }); boxes.push(b)
    await expect(b.open()).rejects.toMatchObject({ kind: 'network' })
  })
  it('open lỗi (sai mật khẩu) không báo thêm onClose', async () => {
    fm = await startFakeMail()
    const b = mk(fm, { pass: 'sai-bet' })
    let n = 0
    b.onClose(() => { n++ })
    await expect(b.open()).rejects.toMatchObject({ kind: 'auth' })
    await new Promise((r) => setTimeout(r, 200))
    expect(n).toBe(0)
  })
  it('không bật allowPrivate thì chặn host nội bộ', async () => {
    fm = await startFakeMail()
    const b = openMailBox(cred(fm)); boxes.push(b)
    await expect(b.open()).rejects.toMatchObject({ code: 'APP_REJECTED' })
  })
})

describe('thư quá lớn', () => {
  const tree = { part: undefined, type: 'multipart/mixed', childNodes: [
    { part: '1', type: 'multipart/alternative', childNodes: [
      { part: '1.1', type: 'text/plain', parameters: { charset: 'utf-8' }, encoding: 'quoted-printable' },
      { part: '1.2', type: 'text/html', parameters: { charset: 'utf-8' }, encoding: '7bit' }] },
    { part: '2', type: 'application/zip', disposition: 'attachment', encoding: 'base64' },
    { part: '3', type: 'text/plain', disposition: 'attachment', encoding: '7bit' }] }
  it('chỉ chọn phần chữ, bỏ tệp đính kèm', () => {
    expect(textParts(tree).map((p) => p.id)).toEqual(['1.1', '1.2'])
    expect(textParts({ type: 'text/plain', encoding: '7bit' }).map((p) => p.id)).toEqual(['1'])
  })
  it('lấy tên tệp đính kèm từ BODYSTRUCTURE', () => {
    const t = { type: 'multipart/mixed', childNodes: [
      { part: '1', type: 'text/plain' },
      { part: '2', type: 'application/zip', disposition: 'attachment', dispositionParameters: { filename: 'video.zip' } },
      { part: '3', type: 'application/pdf', parameters: { name: 'bang-gia.pdf' } },
      { part: '4', type: 'application/octet-stream', disposition: 'attachment' },
      { part: '5', type: 'text/plain', disposition: 'attachment', dispositionParameters: { filename: 'ghi-chu.txt' } }] }
    expect(attachmentNames(t)).toEqual(['video.zip', 'bang-gia.pdf', 'tep-3', 'ghi-chu.txt'])
    expect(attachmentNames({ type: 'text/plain' })).toEqual([])
  })
  it('ghép MIME tối thiểu parse được, giữ header và mã hoá truyền tải', async () => {
    const head = Buffer.from('From: K <k@x.vn>\r\nSubject: Lon\r\nMessage-ID: <big@x>\r\nContent-Type: multipart/mixed; boundary="Z"\r\nMIME-Version: 1.0\r\n\r\n')
    const raw = buildMinimalMime(head, [{ type: 'text/plain', charset: 'utf-8', encoding: 'quoted-printable', body: Buffer.from('Xin ch=C3=A0o') }])
    const p = await parseMail(raw)
    expect(p.rfcId).toBe('<big@x>'); expect(p.from.address).toBe('k@x.vn'); expect(p.newPart).toBe('Xin chào'); expect(p.files).toEqual([])
  })
})
