// NC4 Kênh Email: lớp IMAP bọc imapflow. Quy tắc cứng: chỉ ĐỌC. Không đổi cờ, không chuyển, không xoá thư trên máy chủ.
// Thư lấy bằng BODY.PEEK[] (imapflow `source: true`), mọi thư mục mở chỉ-đọc (EXAMINE), nên INBOX không bao giờ có thêm \Seen.
import { isIP } from 'node:net'
import { ImapFlow } from 'imapflow'
import { EMAIL } from '@aris/contracts/channels'
import type { ChannelCredential } from '@aris/db'
import { resolvePublicHost } from './hosts.ts'

export type MailBoxClose = { kind: 'auth' | 'network'; code: string }

/** Dùng một lần; mất kết nối thì tạo openMailBox mới. `open()` lần hai (kể cả sau khi đóng hay rớt) ném lỗi REOPEN. */
/** Các lời gọi phải nối tiếp nhau (không gọi song song): `wait()` mở INBOX không qua khoá thư mục, một lời gọi khác chen vào sẽ cắt IDLE. */
/** Lô thư đọc được; `more`: còn UID chưa duyệt tới (do trần số thư hay trần dung lượng), không tính UID đã biến mất giữa SEARCH và FETCH. */
/** `receivedAt`: giờ máy chủ thư nhận (INTERNALDATE), người gửi không đặt được như Date. */
export interface FetchBatch { mails: Array<{ uid: bigint; raw: Buffer; receivedAt?: Date; skippedFiles?: string[] }>; more: boolean }

export interface MailBox {
  /** Mở, đăng nhập, tìm Đã gửi (theo cred.sentFolder, rồi \Sent, rồi các tên dự phòng). */
  open(): Promise<{ sentFolder: string | null; idle: boolean }>
  /** UIDVALIDITY/UIDNEXT của thư mục (STATUS). */
  status(folder: string): Promise<{ uidValidity: bigint; uidNext: bigint }>
  /** Thư UID > after, tối đa `limit`, UID tăng dần; đọc BODY.PEEK[] (thư > 30 MB: chỉ header + phần chữ). */
  fetchAfter(folder: string, after: bigint, limit: number, maxBytes?: number): Promise<FetchBatch>
  /** Chờ ở INBOX tới khi có thư mới hay hết `ms` (IDLE; không IDLE thì NOOP sau ms). */
  wait(ms: number): Promise<'exists' | 'timeout'>
  append(folder: string, raw: Buffer): Promise<void>
  onClose(fn: (e: MailBoxClose) => void): void
  close(): Promise<void>
}

export const SENT_FALLBACK = ['Sent', '[Gmail]/Sent Mail', 'Đã gửi', 'Sent Items', 'INBOX.Sent'] as const

/** Lỗi của lớp IMAP: `kind: 'auth'` khi máy chủ từ chối đăng nhập, còn lại `network`. Không chứa mật khẩu, nội dung hay địa chỉ đầy đủ. */
export class MailBoxError extends Error {
  constructor(readonly kind: 'auth' | 'network', readonly code: string) { super(`imap ${kind}: ${code}`); this.name = 'MailBoxError' }
}

type Err = { authenticationFailed?: boolean; serverResponseCode?: string; code?: string; name?: string }
function toError(e: unknown): MailBoxError {
  if (e instanceof MailBoxError) return e
  const x = (e ?? {}) as Err
  if (x.authenticationFailed || x.serverResponseCode === 'AUTHENTICATIONFAILED') return new MailBoxError('auth', x.serverResponseCode ?? 'AUTHENTICATIONFAILED')
  const code = String(x.code ?? x.name ?? 'UNKNOWN')
  // Lỗi chính sách máy chủ (APP_REJECTED...) giữ nguyên mã, vẫn xếp `network` (không phải sai mật khẩu).
  return new MailBoxError('network', code)
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost'])

interface PartNode { part?: string; type?: string; disposition?: string; parameters?: Record<string, string>; dispositionParameters?: Record<string, string>; encoding?: string; childNodes?: PartNode[] }

/** Các phần chữ (text/plain, text/html, không phải tệp đính kèm) của cây MIME; thư không chia phần thì là phần "1". */
export function textParts(root: PartNode): Array<{ id: string; type: string; charset: string | null; encoding: string }> {
  const out: Array<{ id: string; type: string; charset: string | null; encoding: string }> = []
  const walk = (n: PartNode) => {
    if (n.childNodes?.length) { n.childNodes.forEach(walk); return }
    const type = (n.type ?? '').toLowerCase()
    if ((type === 'text/plain' || type === 'text/html') && n.disposition !== 'attachment') {
      out.push({ id: n.part ?? '1', type, charset: n.parameters?.charset ?? null, encoding: (n.encoding ?? '7bit').toLowerCase() })
    }
  }
  walk(root)
  return out
}

/** Tên các tệp đính kèm (không phải phần chữ) của cây MIME: tham số filename của Content-Disposition, hay `name` của Content-Type. */
export function attachmentNames(root: PartNode): string[] {
  const out: string[] = []
  const walk = (n: PartNode) => {
    if (n.childNodes?.length) { n.childNodes.forEach(walk); return }
    const type = (n.type ?? '').toLowerCase()
    const name = (n.dispositionParameters?.filename ?? n.parameters?.name ?? '').trim()
    if ((type === 'text/plain' || type === 'text/html') && n.disposition !== 'attachment' && !name) return
    if (name || n.disposition === 'attachment') out.push(name || `tep-${out.length + 1}`)
  }
  walk(root)
  return out
}

/** Ghép thư tối thiểu cho `parseMail`: header gốc (bỏ các header mô tả nội dung) + chỉ các phần chữ đã tải (còn nguyên mã hoá truyền tải). */
export function buildMinimalMime(headers: Buffer, parts: Array<{ type: string; charset: string | null; encoding: string; body: Buffer }>): Buffer {
  const unfolded = headers.toString('latin1').replace(/\r?\n[ \t]+/g, ' ')
  const keep = unfolded.split(/\r?\n/).filter((l) => l && !/^(content-|mime-version:)/i.test(l))
  const boundary = `aris-${Math.random().toString(36).slice(2)}`
  const chunks: Buffer[] = [Buffer.from([...keep, 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`, '', ''].join('\r\n'), 'latin1')]
  for (const p of parts) {
    const cs = p.charset ? `; charset="${p.charset}"` : ''
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Type: ${p.type}${cs}\r\nContent-Transfer-Encoding: ${p.encoding}\r\n\r\n`, 'latin1'), p.body, Buffer.from('\r\n'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`))
  return Buffer.concat(chunks)
}

/** MailBox dùng một lần; mất kết nối thì tạo openMailBox mới. */
export function openMailBox(cred: Extract<ChannelCredential, { kind: 'email' }>, o: { allowPrivate?: boolean; tlsInsecure?: boolean } = {}): MailBox {
  const allowPrivate = o.allowPrivate === true
  const closers: Array<(e: MailBoxClose) => void> = []
  let client: ImapFlow | null = null
  let closing = false
  let notified = false
  let connected = false // chỉ báo onClose sau khi nối thành công; open() lỗi đã tự ném lỗi
  const waiters = new Set<() => void>() // wait() đang chờ: đánh thức khi kết nối đóng
  let lastErr: MailBoxError | null = null
  let hasIdle = false
  let gone = false
  const timers = new Set<() => void>()

  const notify = (e: MailBoxClose) => {
    if (notified || closing || !connected) return
    notified = true
    for (const fn of closers) { try { fn(e) } catch { /* người nghe lỗi không được làm sập lớp IMAP */ } }
  }
  const need = (): ImapFlow => { if (!client) throw new MailBoxError('network', 'NOT_OPEN'); return client }
  const guard = async <T>(f: () => Promise<T>): Promise<T> => { try { return await f() } catch (e) { throw toError(e) } }

  let opened = false
  async function open() {
    // Dùng một lần: mở lại sẽ để client cũ mở và trạng thái cũ (gone/closing) còn nguyên.
    if (opened) throw new MailBoxError('network', 'REOPEN')
    opened = true
    try {
      const { host, port, secure } = cred.imap
      const ip = await resolvePublicHost(host, allowPrivate)
      // Chỉ khi bật ARIS_MAIL_ALLOW_PRIVATE (dev/test) và host là vòng lặp cục bộ (máy chủ thư giả chạy TCP thường) mới nối không mã hoá.
      // Không bao giờ áp ở máy chủ thật: ngoài trường hợp đó luôn TLS hoặc STARTTLS.
      const plain = allowPrivate && LOOPBACK.has(host.trim().toLowerCase())
      const c = new ImapFlow({
        host: ip, port,
        // Nối thẳng IP đã kiểm; servername giữ tên máy chủ để TLS kiểm chứng chỉ đúng tên.
        ...(ip !== host && !isIP(host) ? { servername: host } : {}),
        secure: !plain && secure === 'tls',
        doSTARTTLS: plain ? false : secure === 'starttls' ? true : undefined,
        auth: { user: cred.username, pass: cred.password },
        tls: o.tlsInsecure ? { rejectUnauthorized: false } : undefined,
        logger: false, emitLogs: false, disableAutoIdle: true,
        connectionTimeout: EMAIL.verifyMs, greetingTimeout: EMAIL.verifyMs,
        // Mặc định 5 phút imapflow gửi NOOP làm IDLE dừng; nâng trên chu kỳ làm mới IDLE (wait() vẫn xử lý IDLE dừng sớm).
        socketTimeout: EMAIL.idleRenewMs + 5 * 60_000,
      })
      client = c
      c.on('error', (e: unknown) => { lastErr = toError(e) })
      c.on('close', () => { gone = true; for (const w of [...waiters]) w(); notify({ kind: lastErr?.kind ?? 'network', code: lastErr?.code ?? 'CLOSED' }) })
      await c.connect()
      connected = true
      hasIdle = c.capabilities.has('IDLE')
      return { sentFolder: await findSent(c), idle: hasIdle }
    } catch (e) {
      // Máy chủ chỉ cho OAuth (CAPABILITY có AUTH=XOAUTH2, không có PLAIN/LOGIN): không phải sai mật khẩu, web báo riêng.
      const caps = client?.capabilities
      const oauthOnly = !!caps && caps.has('AUTH=XOAUTH2') && !caps.has('AUTH=PLAIN') && !caps.has('AUTH=LOGIN')
      const raw = toError(e)
      const err = oauthOnly && raw.kind === 'auth' ? new MailBoxError('auth', 'OAUTH_ONLY') : raw
      lastErr = err
      try { client?.close() } catch { /* đã đóng */ }
      throw err
    }
  }

  async function findSent(c: ImapFlow): Promise<string | null> {
    const list = await c.list()
    const paths = list.map((l) => l.path)
    if (cred.sentFolder && paths.includes(cred.sentFolder)) return cred.sentFolder
    const special = list.find((l) => l.specialUse === '\\Sent')
    if (special) return special.path
    const lower = new Map(paths.map((p) => [p.toLowerCase(), p]))
    for (const n of SENT_FALLBACK) { const hit = lower.get(n.toLowerCase()); if (hit) return hit }
    return null
  }

  async function fetchAfter(folder: string, after: bigint, limit: number, maxBytes: number = EMAIL.batchBytes): Promise<FetchBatch> {
    const c = need()
    const lock = await c.getMailboxLock(folder, { readOnly: true })
    try {
      // Cặp "N:*" luôn trả cả thư cuối dù UID < N, nên lọc lại; chỉ lấy `limit` UID nhỏ nhất.
      const found = (await c.search({ uid: `${after + 1n}:*` }, { uid: true })) || []
      const all = found.filter((u) => BigInt(u) > after).sort((a, b) => a - b)
      const uids = all.slice(0, limit)
      const out: FetchBatch['mails'] = []
      let bytes = 0
      let consumed = 0
      for (const uid of uids) {
        const head = await c.fetchOne(String(uid), { uid: true, size: true, internalDate: true }, { uid: true })
        if (!head) { consumed++; continue } // UID đã biến mất: coi như đã duyệt
        const size = head.size ?? 0
        const receivedAt = head.internalDate ? new Date(head.internalDate) : undefined
        // Trần dung lượng cả lô (luôn nhận ít nhất một thư): dừng, phần còn lại đọc ở lượt sau.
        if (out.length > 0 && size <= EMAIL.bigMailBytes && bytes + size > maxBytes) break
        if (size > EMAIL.bigMailBytes) {
          const big = await bigMail(c, uid)
          if (big) { out.push({ uid: BigInt(uid), receivedAt, ...big }); bytes += big.raw.length }
        } else {
          const raw = (await c.fetchOne(String(uid), { source: true }, { uid: true }) || undefined)?.source
          if (raw) { out.push({ uid: BigInt(uid), raw, receivedAt }); bytes += raw.length }
        }
        consumed++
      }
      return { mails: out, more: consumed < all.length }
    } finally { lock.release() }
  }

  /** Thư quá lớn: chỉ header + các phần chữ, bỏ hết tệp đính kèm. */
  async function bigMail(c: ImapFlow, uid: number): Promise<{ raw: Buffer; skippedFiles: string[] } | undefined> {
    const st = await c.fetchOne(String(uid), { bodyStructure: true }, { uid: true })
    if (!st || !st.bodyStructure) return undefined
    const tree = st.bodyStructure as PartNode
    const parts = textParts(tree)
    const got = await c.fetchOne(String(uid), { headers: true, bodyParts: parts.map((p) => ({ key: p.id, maxLength: EMAIL.fullMax * 2 })) }, { uid: true })
    if (!got || !got.headers) return undefined
    return { raw: buildMinimalMime(got.headers, parts.map((p) => ({ ...p, body: got.bodyParts?.get(p.id) ?? Buffer.alloc(0) }))), skippedFiles: attachmentNames(tree) }
  }

  async function wait(ms: number): Promise<'exists' | 'timeout'> {
    const c = need()
    await c.mailboxOpen('INBOX', { readOnly: true })
    let hit = false
    let err = null as MailBoxError | null
    let finish: () => void = () => {}
    const done = new Promise<void>((r) => { finish = r })
    const timer = setTimeout(finish, ms)
    const cancel = () => { clearTimeout(timer); finish() }
    timers.add(cancel); waiters.add(finish)
    if (gone) finish()
    const onExists = (e: { count: number; prevCount: number }) => { if (e.count > e.prevCount) { hit = true; finish() } }
    let idling: Promise<void> = Promise.resolve()
    if (hasIdle) {
      c.on('exists', onExists)
      // IDLE tự dừng sớm (NOOP của socketTimeout, máy chủ ngắt): trả 'timeout' để người gọi hỏi lại ngay, không chờ hết giờ.
      idling = c.idle().then(() => finish(), (e: unknown) => { err = toError(e); finish() })
    }
    try {
      await done
    } finally {
      clearTimeout(timer); timers.delete(cancel); waiters.delete(finish); c.off('exists', onExists)
    }
    if (gone) throw err ?? lastErr ?? new MailBoxError('network', 'CLOSED')
    if (closing) return 'timeout'
    await c.noop() // lệnh bất kỳ làm IDLE dừng; không IDLE thì NOOP hỏi thư mới
    await idling
    if (err) throw err
    return hasIdle && hit ? 'exists' : 'timeout'
  }

  return {
    open,
    async status(folder) {
      return guard(async () => {
        const s = await need().status(folder, { uidValidity: true, uidNext: true })
        if (!s || s.uidValidity === undefined || s.uidNext === undefined) throw new MailBoxError('network', 'STATUS_FAILED')
        return { uidValidity: BigInt(s.uidValidity), uidNext: BigInt(s.uidNext) }
      })
    },
    fetchAfter: (folder, after, limit, maxBytes) => guard(() => fetchAfter(folder, after, limit, maxBytes)),
    wait: (ms) => guard(() => wait(ms)),
    // APPEND vào Đã gửi chỉ THÊM thư mới, không động tới thư có sẵn.
    async append(folder, raw) { await guard(() => need().append(folder, raw, ['\\Seen'])) },
    onClose(fn) { closers.push(fn) },
    async close() {
      closing = true
      for (const t of [...timers]) t()
      try { await client?.logout() } catch { try { client?.close() } catch { /* đã đóng */ } }
    },
  }
}

