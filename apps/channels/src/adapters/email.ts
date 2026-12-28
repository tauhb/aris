// NC4 Kênh Email: bộ nối gửi thư (SMTP). Nhận thư do driver của LiveHub làm (Task 7). Chỉ ĐỌC hộp thư; APPEND chỉ thêm bản đã gửi vào Đã gửi.
import { isIP } from 'node:net'
import nodemailer, { type Transporter } from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import type SMTPTransport from 'nodemailer/lib/smtp-transport'
import type { MailHold } from '@aris/contracts/automation-paused'
import { EMAIL } from '@aris/contracts/channels'
import { MAX_FILE_BYTES, type ChannelCredential, type ChannelRow, type Db } from '@aris/db'
import { classifyInbound } from '../email/classify.ts'
import { buildReply } from '../email/compose.ts'
import { resolvePublicHost } from '../email/hosts.ts'
import { MailBoxError, openMailBox, type MailBox } from '../email/imap.ts'
import { parseMail, SKIPPED_FILE_NOTE, type ParsedMail } from '../email/parse.ts'
import { knownRfc, readCursor, writeCursor } from '../email/store.ts'
import type { LiveDriver } from '../live/hub.ts'
import { smtpSendError } from '../email/smtp-error.ts'
import { SendError, type ChannelAdapter, type OutMessage, type SendOpts, type ThreadRef } from './types.ts'

type Cred = Extract<ChannelCredential, { kind: 'email' }>
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => {
  let t: NodeJS.Timeout
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('hết giờ'), { code: 'ETIMEDOUT' })), ms) })]).finally(() => clearTimeout(t))
}

export class EmailAdapter implements ChannelAdapter {
  readonly kind = 'email' as const
  private channelId: string
  private cred: Cred
  private allowPrivate: boolean
  private mk: (opts: SMTPTransport.Options) => Transporter
  constructor(o: { channelId: string; cred: Cred; allowPrivate: boolean; transport?: (opts: SMTPTransport.Options) => Transporter }) {
    this.channelId = o.channelId; this.cred = o.cred; this.allowPrivate = o.allowPrivate
    this.mk = o.transport ?? ((opts) => nodemailer.createTransport(opts))
  }

  /** Nối thẳng IP đã kiểm (chống DNS đổi đáp án), servername giữ tên máy chủ. Nối không mã hoá chỉ khi allowPrivate và host là vòng lặp cục bộ (dev/test). */
  private async transporter(): Promise<Transporter> {
    const { host, port, secure } = this.cred.smtp
    const ip = await resolvePublicHost(host, this.allowPrivate)
    const plain = this.allowPrivate && LOOPBACK.has(host.trim().toLowerCase())
    const t = EMAIL.sendMs
    return this.mk({
      host: ip, port, secure: !plain && secure === 'tls', requireTLS: !plain && secure === 'starttls', ignoreTLS: plain,
      ...(ip !== host && !isIP(host) ? { tls: { servername: host } } : {}),
      auth: { user: this.cred.username, pass: this.cred.password },
      connectionTimeout: t, greetingTimeout: t, socketTimeout: t,
    })
  }

  /** IMAP mở được và SMTP đăng nhập được. IMAP lỗi: ném MailBoxError; SMTP lỗi: ném SendError (code 'auth' khi sai mật khẩu). Trả thêm thư mục Đã gửi tìm được (null: không có). */
  async verify(): Promise<{ externalRef: string; name: string; sentFolder: string | null }> {
    const box = openMailBox(this.cred, { allowPrivate: this.allowPrivate })
    let sentFolder: string | null
    try { sentFolder = (await withTimeout(box.open(), EMAIL.verifyMs)).sentFolder ?? null } finally { await box.close().catch(() => {}) }
    const t = await this.transporter().catch((e) => { throw smtpSendError(e) })
    try { await withTimeout(t.verify(), EMAIL.verifyMs) } catch (e) { throw smtpSendError(e) } finally { t.close() }
    const address = this.cred.address.trim().toLowerCase()
    return { externalRef: address, name: address, sentFolder }
  }
  async start(): Promise<void> { /* nhận thư do driver LiveHub làm */ }
  async stop(): Promise<void> { /* không giữ kết nối */ }
  async leave(): Promise<void> { /* email không có nhóm */ }

  async send(_thread: ThreadRef, m: OutMessage, opts?: SendOpts): Promise<{ externalId: string }> {
    const ctx = opts?.mail
    if (!ctx) throw new SendError('permanent', 'bad_request', 'Chưa có thư khách để trả lời')
    if ('card' in m) throw new SendError('permanent', 'bad_request', 'Email không gửi được thẻ')
    const file = 'file' in m ? m.file : null
    if (file && file.data.length > EMAIL.fileOutMax) throw new SendError('permanent', 'bad_request', 'Tệp quá lớn để gửi qua email')
    const body = 'file' in m ? (m.caption?.trim() ?? '') : m.text
    const mail = buildReply({
      from: { name: ctx.boxName, address: this.cred.address }, to: ctx.to, subject: ctx.subject, prev: ctx.prev, body,
      signature: ctx.signature, tz: ctx.tz, messageId: ctx.messageId, byBot: ctx.byBot,
      ...(file ? { attachments: [{ filename: file.name, content: file.data, contentType: file.mime }] } : {}),
    })
    // Dựng thư thô một lần: cùng một bản để gửi và để APPEND vào Đã gửi.
    const raw = await new MailComposer(mail).compile().build()
    try {
      const t = await this.transporter()
      try { await t.sendMail({ raw, envelope: { from: this.cred.address, to: [ctx.to] } }) } finally { t.close() }
    } catch (e) {
      const err = smtpSendError(e)
      // 421/451/452 (xám hoá, quá tải) là lỗi tạm có hạn lượt: hàng đợi 'rate' không đếm lượt thử nên đổi thành 'upstream' để đếm và có lúc dừng.
      throw err.kind === 'temporary' && err.code === 'rate' ? new SendError('temporary', 'upstream', err.message, err.retryAfterMs, err.detail) : err
    }
    // Google tự lưu thư gửi qua SMTP vào Đã gửi; hộp thư khác thì ta thêm bản của mình (chỉ thêm, không động thư có sẵn). Lỗi chỉ ghi log.
    if (this.cred.provider !== 'google' && this.cred.sentFolder) await this.appendSent(raw)
    return { externalId: ctx.messageId }
  }

  private async appendSent(raw: Buffer): Promise<void> {
    const box = openMailBox(this.cred, { allowPrivate: this.allowPrivate })
    try {
      await withTimeout(box.open().then(() => box.append(this.cred.sentFolder!, raw)), EMAIL.verifyMs)
    } catch { console.warn(`[channels] email APPEND lỗi: kênh ${this.channelId}`) } finally { await box.close().catch(() => {}) }
  }
}

export { mailCapReached } from '../email/cap.ts'

/** Mã thư do aris dựng (thư trả lời của kênh): thư Đã gửi mang đuôi này là của ta, kể cả khi dòng outbox chưa hiện (chỉ hiện sau khi cam kết, sau lúc gửi SMTP). */
/** Số lần xử lý một thư trước khi bỏ. */
const MAIL_TRIES = 3
const OWN_ID = /@aris\.channel>$/i

export interface EmailDriverOptions {
  allowPrivate: boolean
  /** Địa chỉ hệ thống gửi thư thông báo (ARIS_MAIL_FROM): thư từ đó không phải khách. */
  systemFrom: string | null
  /** Địa chỉ của các kênh email khác trong công ty (thư giữa hai hộp aris không phải khách). */
  otherAddrs(orgId: string, channelId: string): Promise<string[]>
  /** Đọc/ghi con trỏ và tra thư đã biết. */
  db: Db
  /** Sau khôi phục: thư đến trong khoảng này chuyển người xem, bot không trả lời. */
  hold?: MailHold | null
  /** Nhịp (ms) cho test; mặc định theo EMAIL. */
  pollMs?: number; sentPollMs?: number; idleRenewMs?: number
}

const toClose = (e: unknown): { kind: 'auth' } | { kind: 'network'; code: string } =>
  e instanceof MailBoxError && e.kind === 'auth' ? { kind: 'auth' } : { kind: 'network', code: e instanceof MailBoxError ? e.code : String((e as { code?: unknown })?.code ?? (e as Error)?.name ?? 'UNKNOWN') }

/**
 * Nhận thư: một MailBox IMAP mỗi kênh, vòng nền đọc INBOX (khách) và Đã gửi (người trực trả lời từ hộp thư). Chỉ đọc; con trỏ chỉ tiến sau khi tin đã vào ingest.
 * Log chỉ có mã kênh, thư mục, UID, mã lỗi và số thư bỏ theo lý do (địa chỉ qua maskAddress), không bao giờ mật khẩu, tiêu đề hay nội dung.
 */
export function emailDriver(o: EmailDriverOptions): LiveDriver {
  /** Số lần xử lý lỗi của một thư (kênh, thư mục, UID), giữ trong bộ nhớ qua các phiên: đủ MAIL_TRIES thì bỏ thư để không chặn hộp. */
  const fails = new Map<string, number>()
  const pollMs = o.pollMs ?? EMAIL.pollMs, sentPollMs = o.sentPollMs ?? EMAIL.sentPollMs, idleRenewMs = o.idleRenewMs ?? EMAIL.idleRenewMs
  return {
    kind: 'email', lockClass: 0x454d, startGapMs: 500, onAuth: { status: 'disconnected', detail: 'auth' },
    errorKind: (e) => (e instanceof MailBoxError && e.kind === 'auth' ? 'auth' : 'network'),
    async open(ch: ChannelRow, cred, h) {
      const c = cred as Cred
      const box: MailBox = openMailBox(c, { allowPrivate: o.allowPrivate })
      let stopped = false, closed = false
      const fail = (e: unknown) => {
        if (stopped || closed) return
        closed = true
        const x = toClose(e)
        console.warn(`[channels] email ${ch.id} mất kết nối: ${x.kind === 'auth' ? 'auth' : x.code}`)
        h.closed(x)
      }
      box.onClose((e) => fail(new MailBoxError(e.kind, e.code)))
      const info = await box.open().catch(async (e) => { await box.close().catch(() => {}); throw e })
      const sentName = info.sentFolder
      if (!sentName) console.warn(`[channels] email ${ch.id}: không tìm thấy thư mục Đã gửi, không đọc thư người trực trả lời`)
      const adapter = new EmailAdapter({ channelId: ch.id, cred: c, allowPrivate: o.allowPrivate })

      const mailBoxOf = async () => ({ address: c.address, aliases: ch.mailAliases ?? [], otherChannelAddrs: await o.otherAddrs(ch.orgId, ch.id), systemFrom: o.systemFrom })

      /** Đọc một thư mục từ con trỏ tới cuối (tối đa batchPerFolder thư): true nếu còn thư chưa đọc. */
      const readFolder = async (folder: 'inbox' | 'sent', name: string, each: (p: ParsedMail, skipped: string[], receivedAt?: Date) => Promise<'ok' | string>): Promise<boolean> => {
        const st = await box.status(name)
        const cur = await readCursor(o.db, ch.id, folder)
        const head = st.uidNext - 1n
        // Kênh mới nối: bắt đầu từ cuối thư mục (thư có sẵn không tạo hội thoại). UIDVALIDITY đổi: UID cũ vô nghĩa, đặt lại, không đọc lại thư cũ.
        if (!cur || cur.uidValidity !== st.uidValidity) {
          if (cur) console.warn(`[channels] email ${ch.id} ${folder}: UIDVALIDITY đổi, đặt lại con trỏ`)
          await writeCursor(o.db, ch.id, folder, { uidValidity: st.uidValidity, lastUid: head })
          return false
        }
        if (head <= cur.lastUid) return false
        const { mails, more } = await box.fetchAfter(name, cur.lastUid, EMAIL.batchPerFolder)
        const dropped: Record<string, number> = {}
        let last = cur.lastUid
        let broke = false
        for (const m of mails) {
          const p = await parseMail(m.raw).catch(() => null)
          const key = `${ch.id}:${folder}:${m.uid}`
          let why: string
          try {
            why = p ? await each(p, m.skippedFiles ?? [], m.receivedAt) : 'parse'
            fails.delete(key)
          } catch (e) {
            // Thư xử lý lỗi (vd. DB từ chối): thử lại ở lượt sau; đủ MAIL_TRIES lần thì bỏ và tiến con trỏ, thư tốt phía sau mới tới được.
            const n = (fails.get(key) ?? 0) + 1
            if (n < MAIL_TRIES) { fails.set(key, n); console.warn(`[channels] email ${ch.id} ${folder} uid ${m.uid}: xử lý lỗi lần ${n} (${(e as Error)?.name ?? 'Error'}), thử lại`); broke = true; break }
            fails.delete(key)
            console.warn(`[channels] email ${ch.id} ${folder} uid ${m.uid}: bỏ qua thư sau ${MAIL_TRIES} lần ghi lỗi (${(e as Error)?.name ?? 'Error'})`)
            why = 'ingest'
          }
          if (why !== 'ok') dropped[why] = (dropped[why] ?? 0) + 1
          last = m.uid
          await writeCursor(o.db, ch.id, folder, { uidValidity: st.uidValidity, lastUid: last })
        }
        const summary = Object.entries(dropped).map(([k, v]) => `${k}=${v}`).join(' ')
        console.info(`[channels] email ${ch.id} ${folder}: đọc ${mails.length} thư, uid ${cur.lastUid + 1n}..${last}${summary ? `, bỏ ${summary}` : ''}`)
        // Vừa dừng vì lỗi: không đọc lại liền (thử dồn trong một tích tắc sẽ cạn lượt vì lỗi thoáng qua), chờ nhịp wait/poll thường.
        // Lô không lấy được thư nào (máy chủ không trả UID nào) thì con trỏ không tiến: đọc lại liền sẽ quay vòng, nên chờ nhịp thường.
        return !broke && more && mails.length > 0
      }

      const readInbox = () => readFolder('inbox', 'INBOX', async (p0, skipped, receivedAt) => {
        let p = p0
        if (!p.from.address) return 'nofrom'
        const v = classifyInbound({ headers: p.headers, from: p.from.address, to: p.to, rfcId: p.rfcId }, await mailBoxOf())
        if (v.kind === 'drop') return v.why
        const restored = !!o.hold?.(receivedAt ?? p.date)
        const hold = v.kind === 'hold' ? v.reason : restored ? 'stale' as const : null
        // Tệp quá trần lưu trữ (MAX_FILE_BYTES, như Slack/Lark): ghi tên cho người trực thay vì mất lặng lẽ.
        const big = p.files.filter((f) => f.data.length > MAX_FILE_BYTES)
        const skippedAll = [...p.skippedFiles, ...skipped, ...big.map((f) => f.name)]
        p = { ...p, files: p.files.filter((f) => f.data.length <= MAX_FILE_BYTES) }
        const mail = { ...p, skippedFiles: skippedAll, folder: 'inbox' as const, ccOnly: hold === 'cc_only', hold, restored }
        const note = skippedAll.length ? `\n\n${skippedAll.map((n) => `[${n} ${SKIPPED_FILE_NOTE}]`).join('\n')}` : ''
        // `at` là giờ nhận (thứ tự hội thoại, lastMessageAt); Date của thư chỉ vào channel_mail.sent_at (qua `mail`).
        await h.sink({ type: 'message', message: {
          thread: { kind: 'direct', externalId: p.from.address, ...(p.from.name ? { title: p.from.name } : {}) },
          from: { externalId: p.from.address, name: p.from.name || p.from.address.split('@')[0]! },
          externalId: p.rfcId, text: p.newPart + note, mentionsBot: true, at: new Date(),
          attachments: p.files.map((f) => ({ data: f.data, kind: f.kind, name: f.name, mime: f.mime })), mail } })
        return 'ok'
      })

      const readSent = async (): Promise<boolean> => {
        if (!sentName) return false
        return readFolder('sent', sentName, async (p, _skipped, receivedAt) => {
          // Thư do chính aris gửi (mã @aris.channel, kể cả khi dòng outbox chưa hiện) hay đã biết: bỏ.
          if (OWN_ID.test(p.rfcId.trim()) || p.headers['x-aris-channel'] !== undefined) return 'own'
          if (await knownRfc(o.db, ch.id, p.rfcId)) return 'known'
          let sunk = 0
          for (const to of new Set([...p.to, ...p.cc])) {
            await h.sink({ type: 'own_message', thread: { kind: 'direct', externalId: to }, externalId: p.rfcId, text: p.newPart, at: new Date(), mail: p, restored: !!o.hold?.(receivedAt ?? p.date) })
            sunk++
          }
          return sunk ? 'ok' : 'no_to'
        })
      }

      let nextSent = 0
      const loop = async () => {
        try {
          // Đọc bù lần đầu (kênh mới: chỉ đặt con trỏ), rồi mới báo sẵn sàng.
          while (await readInbox()) { /* còn thư: đọc tiếp */ }
          while (await readSent()) { /* như trên */ }
          nextSent = Date.now() + sentPollMs
          h.ready()
          let more = false
          while (!stopped) {
            if (!more) {
              const ms = Math.max(1, Math.min(info.idle ? idleRenewMs : pollMs, nextSent - Date.now()))
              const r = await box.wait(ms)
              if (stopped) return
              if (r === 'exists') nextSent = 0
            }
            more = await readInbox()
            if (stopped) return
            if (Date.now() >= nextSent) { more = (await readSent()) || more; nextSent = Date.now() + sentPollMs }
          }
        } catch (e) { fail(e) }
      }
      const running = loop()
      return {
        adapter,
        // Hub ghi lại phiên khi khác (thư mục Đã gửi mới tìm ra), để lần sau không phải dò.
        credentials: () => (sentName !== (c.sentFolder ?? null) ? { ...c, sentFolder: sentName } : c),
        stop: async () => { stopped = true; await box.close().catch(() => {}); await running.catch(() => {}) },
      }
    },
  }
}
