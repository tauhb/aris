// CHỈ DÙNG CHO TEST: chỉ phủ phần `imapflow` dùng (IMAP trên TCP thường) và SMTP nhận thư của `nodemailer`.
import { createServer, type Server, type Socket } from 'node:net'
import { simpleParser, type AddressObject } from 'mailparser'
import { SMTPServer } from 'smtp-server'

export interface FakeMailMsg { uid: number; raw: Buffer; flags: Set<string>; internalDate: Date }
export interface FakeMail {
  host: '127.0.0.1'; imapPort: number; smtpPort: number; user: string; pass: string
  /** Thư mục: 'INBOX', 'Sent' (thuộc tính \Sent). */
  folder(name: string): { uidValidity: number; uidNext: number; messages: FakeMailMsg[] }
  /** Thả thư vào thư mục (sinh EXISTS cho phiên đang IDLE ở thư mục đó). Trả UID. */
  deliver(folder: string, raw: string | Buffer, o?: { internalDate?: Date }): number
  /** Thư nhận qua SMTP: envelope + thô. */
  sent(): Array<{ from: string; to: string[]; raw: Buffer }>
  /** Lần gửi SMTP kế (hay `times` lần) trả mã này, ở bước DATA (kể cả 535). Muốn lỗi đăng nhập thật: dùng setPass. */
  failNext(code: 421 | 451 | 535 | 550 | 552, times?: number): void
  /** Mô phỏng Google: thư gửi qua SMTP tự rơi vào Sent. Mặc định false. */
  autoSent: boolean
  /** Tắt IDLE trong CAPABILITY (kiểm đường hỏi NOOP): khi bật, EXISTS chỉ báo ở cuối lệnh kế (NOOP...). */
  noIdle: boolean
  /** Đổi UIDVALIDITY, giữ thư và đánh số lại UID từ 1; phiên đang chọn thư mục này bị ngắt (`* BYE`). */
  resetUidValidity(folder: string): void
  /** Đá mọi phiên IMAP (đóng socket). */
  kick(): void
  /** Đặt mật khẩu IMAP/SMTP mới (mô phỏng bị thu hồi); KHÔNG ngắt phiên đang mở, muốn vậy gọi thêm kick(). */
  setPass(p: string): void
  /** Đặt riêng mật khẩu SMTP (khác IMAP): mô phỏng "IMAP đúng, SMTP sai" lúc kiểm đăng nhập. null: SMTP dùng chung mật khẩu IMAP. */
  setSmtpPass(p: string | null): void
  /** Mô phỏng máy chủ chỉ cho OAuth: CAPABILITY chỉ có AUTH=XOAUTH2 và mọi LOGIN bị từ chối. */
  oauthOnly: boolean
  close(): Promise<void>
}

interface Folder { uidValidity: number; uidNext: number; messages: FakeMailMsg[] }
type Tok = string | Buffer // '(' và ')' là token riêng; literal IMAP là Buffer

const FLAGS = '\\Seen \\Answered \\Flagged \\Deleted \\Draft'
const SENT_FOLDER = 'Sent'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const imapDate = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`
}
/** Chuỗi IMAP: NIL, chuỗi trích dẫn, hoặc literal khi có ký tự ngoài ASCII in được. */
const str = (s: string | undefined | null) => {
  if (!s) return 'NIL'
  if (/^[\x20-\x7e]*$/.test(s)) return `"${s.replace(/["\\]/g, '\\$&')}"`
  return `{${Buffer.byteLength(s)}}\r\n${s}`
}
const addrList = (a: AddressObject | AddressObject[] | undefined) => {
  const v = [a].flat().flatMap((x) => x?.value ?? [])
  if (!v.length) return 'NIL'
  return `(${v.map((x) => { const [m, h] = (x.address ?? '').split('@'); return `(${str(x.name)} NIL ${str(m)} ${str(h)})` }).join('')})`
}

/** Tách dòng lệnh đã gỡ literal (dấu \u0000i\u0000) thành token. */
function tokenize(text: string, lits: Buffer[]): Tok[] {
  const re = /\u0000(\d+)\u0000|"((?:[^"\\]|\\.)*)"|([()])|((?:[^\s()"\[\u0000]|\[[^\]]*\])+)/g
  const out: Tok[] = []
  for (const m of text.matchAll(re)) {
    if (m[1] !== undefined) out.push(lits[Number(m[1])]!)
    else if (m[2] !== undefined) out.push(m[2].replace(/\\(.)/g, '$1'))
    else out.push((m[3] ?? m[4])!)
  }
  return out
}
/** Danh sách trong ngoặc bắt đầu ở i (nếu không có ngoặc thì rỗng). */
function parens(t: Tok[], i: number): { items: string[]; next: number } {
  if (t[i] !== '(') return { items: [], next: i }
  const end = t.indexOf(')', i)
  return { items: t.slice(i + 1, end).map(String), next: end + 1 }
}
/** Tập số thứ tự/UID kiểu `1:*,5` → hàm kiểm tra. */
function inSet(set: string, max: number): (n: number) => boolean {
  const ranges = set.split(',').map((p) => {
    const [a, b = a] = p.split(':').map((x) => (x === '*' ? max : Number(x)))
    return [Math.min(a!, b!), Math.max(a!, b!)] as const
  })
  return (n) => ranges.some(([a, b]) => n >= a && n <= b)
}

export async function startFakeMail(o: { user?: string; pass?: string; noSentFolder?: boolean } = {}): Promise<FakeMail> {
  let pass = o.pass ?? 'mat-khau-gia'
  let smtpPass: string | null = null
  const user = o.user ?? 'hotro@anphat.vn'
  const folders = new Map<string, Folder>()
  const mk = (): Folder => ({ uidValidity: 1000 + folders.size, uidNext: 1, messages: [] })
  folders.set('INBOX', mk()); folders.set(SENT_FOLDER, mk())
  const getFolder = (name: string) => {
    const f = folders.get(name.toUpperCase() === 'INBOX' ? 'INBOX' : name)
    if (!f) throw new Error(`thư mục không tồn tại: ${name}`)
    return f
  }
  const visible = (name: string) => !(o.noSentFolder && name === SENT_FOLDER)
  const smtpSent: Array<{ from: string; to: string[]; raw: Buffer }> = []
  const fails: number[] = []
  const sessions = new Set<Session>()

  const fm: FakeMail = {
    host: '127.0.0.1', imapPort: 0, smtpPort: 0, user, pass,
    autoSent: false, noIdle: false, oauthOnly: false,
    folder: (name) => getFolder(name),
    deliver(name, raw, opt) {
      const f = getFolder(name)
      const uid = f.uidNext++
      f.messages.push({ uid, raw: Buffer.from(raw), flags: new Set(), internalDate: opt?.internalDate ?? new Date() })
      for (const s of sessions) s.notify(f)
      return uid
    },
    sent: () => smtpSent,
    failNext(code, times = 1) { for (let i = 0; i < times; i++) fails.push(code) },
    resetUidValidity(name) {
      const f = getFolder(name)
      f.uidValidity += 1; f.messages.forEach((m, i) => { m.uid = i + 1 }); f.uidNext = f.messages.length + 1
      // phiên đang chọn thư mục này không còn UID hợp lệ: ngắt để client kết nối lại
      for (const s of sessions) if (s.selected === f) { s.send('* BYE UIDVALIDITY da doi\r\n'); s.socket.destroy() }
    },
    kick() { for (const s of sessions) s.socket.destroy() },
    setPass(p) { pass = p; fm.pass = p },
    setSmtpPass(p) { smtpPass = p },
    async close() {
      fm.kick()
      await Promise.all([new Promise<void>((r) => imapServer.close(() => r())), new Promise<void>((r) => smtpServer.close(() => r()))])
    },
  }

  class Session {
    selected: Folder | null = null
    readOnly = false
    announced = 0 // số thư đã báo EXISTS cho phiên này
    authed = false
    idleTag: string | null = null
    private busy = 0 // số lệnh đang chờ hoặc đang chạy
    private buf = Buffer.alloc(0)
    private text = ''
    private lits: Buffer[] = []
    private need: number | null = null
    private awaiting: ((line: string) => void) | null = null
    private queue: Promise<void> = Promise.resolve()
    constructor(readonly socket: Socket) {
      sessions.add(this)
      socket.on('close', () => sessions.delete(this))
      socket.on('error', () => {})
      socket.on('data', (c) => { this.buf = Buffer.concat([this.buf, c]); this.pump() })
      this.send(`* OK [CAPABILITY ${fm.oauthOnly ? this.caps() : 'IMAP4rev1'}] Fake IMAP san sang\r\n`)
    }
    send(s: string | Buffer) { if (!this.socket.destroyed) this.socket.write(s) }
    /**
     * Có thư mới ở thư mục đang chọn: báo EXISTS ngay khi không có lệnh dở (imapflow chỉ vào IDLE sau 15 giây
     * rảnh, nên không thể đợi IDLE); nếu đang có lệnh thì báo ở cuối lệnh đó.
     */
    notify(f: Folder) { if (this.selected === f && this.busy === 0 && !fm.noIdle) this.flushExists() }
    private flushExists() {
      const n = this.selected?.messages.length ?? 0
      if (this.selected && n !== this.announced) { this.announced = n; this.send(`* ${n} EXISTS\r\n`) }
    }
    private pump() {
      for (;;) {
        if (this.need !== null) {
          if (this.buf.length < this.need) return
          this.lits.push(this.buf.subarray(0, this.need)); this.buf = this.buf.subarray(this.need)
          this.text += `\u0000${this.lits.length - 1}\u0000`; this.need = null
          continue
        }
        const i = this.buf.indexOf('\r\n')
        if (i < 0) return
        const line = this.buf.subarray(0, i).toString('utf8'); this.buf = this.buf.subarray(i + 2)
        if (this.awaiting) { const h = this.awaiting; this.awaiting = null; h(line); continue }
        if (this.idleTag && line.trim().toUpperCase() === 'DONE') {
          const tag = this.idleTag; this.idleTag = null; this.send(`${tag} OK IDLE ket thuc\r\n`); continue
        }
        const lit = /\{(\d+)(\+?)\}$/.exec(line)
        if (lit) {
          this.text += line.slice(0, lit.index); this.need = Number(lit[1])
          if (!lit[2]) this.send('+ san sang nhan\r\n')
          continue
        }
        const full = this.text + line, lits = this.lits
        this.text = ''; this.lits = []
        this.busy++
        this.queue = this.queue.then(() => this.run(full, lits)).catch((e) => { console.error(e); this.send(`${full.split(' ')[0]} BAD loi noi bo\r\n`) }).finally(() => { this.busy-- })
      }
    }
    private ok(tag: string, msg: string, code = '') { this.flushExists(); this.send(`${tag} OK ${code ? `[${code}] ` : ''}${msg}\r\n`) }
    private no(tag: string, msg: string, code = '') { this.send(`${tag} NO ${code ? `[${code}] ` : ''}${msg}\r\n`) }

    private async run(line: string, lits: Buffer[]) {
      const t = tokenize(line, lits)
      const tag = String(t[0]); let cmd = String(t[1] ?? '').toUpperCase(); let a = t.slice(2)
      let byUid = false
      if (cmd === 'UID') { byUid = true; cmd = String(a[0]).toUpperCase(); a = a.slice(1) }
      if (!this.authed && !['CAPABILITY', 'NOOP', 'LOGOUT', 'ID', 'LOGIN', 'AUTHENTICATE'].includes(cmd)) return this.send(`${tag} BAD chua dang nhap\r\n`)
      switch (cmd) {
        case 'CAPABILITY':
          this.send(`* CAPABILITY ${this.caps()}\r\n`); return this.ok(tag, 'CAPABILITY xong')
        case 'ID': this.send('* ID NIL\r\n'); return this.ok(tag, 'ID xong')
        case 'ENABLE': this.send('* ENABLED\r\n'); return this.ok(tag, 'ENABLE xong')
        case 'NAMESPACE': this.send('* NAMESPACE (("" "/")) NIL NIL\r\n'); return this.ok(tag, 'NAMESPACE xong')
        case 'NOOP': return this.ok(tag, 'NOOP xong')
        case 'LOGOUT': this.send('* BYE tam biet\r\n'); this.send(`${tag} OK LOGOUT xong\r\n`); this.socket.end(); return
        case 'LOGIN': return this.login(tag, String(a[0]), String(a[1]))
        case 'AUTHENTICATE': {
          const plain = (b64: string) => { const [, u, p] = Buffer.from(b64, 'base64').toString('utf8').split('\u0000'); this.login(tag, u ?? '', p ?? '') }
          if (a[1]) return plain(String(a[1]))
          this.awaiting = plain; return this.send('+ \r\n')
        }
        case 'LIST': case 'LSUB': return this.list(tag, cmd, String(a[1] ?? '*'))
        case 'SELECT': case 'EXAMINE': return this.select(tag, String(a[0]), cmd === 'EXAMINE')
        case 'STATUS': {
          const name = String(a[0]); if (!folders.has(name.toUpperCase() === 'INBOX' ? 'INBOX' : name)) return this.no(tag, 'khong co thu muc')
          const f = getFolder(name)
          return (this.send(`* STATUS ${str(name)} (MESSAGES ${f.messages.length} UIDNEXT ${f.uidNext} UIDVALIDITY ${f.uidValidity} UNSEEN ${f.messages.filter((m) => !m.flags.has('\\Seen')).length})\r\n`), this.ok(tag, 'STATUS xong'))
        }
        case 'SEARCH': return this.search(tag, a)
        case 'FETCH': return this.fetch(tag, a, byUid)
        case 'STORE': return this.store(tag, a, byUid)
        case 'IDLE':
          if (this.noIdleNow()) return this.send(`${tag} BAD IDLE khong ho tro\r\n`)
          this.idleTag = tag; this.send('+ idling\r\n'); this.flushExists(); return
        case 'APPEND': return this.append(tag, a)
        case 'CLOSE': this.selected = null; return this.ok(tag, 'CLOSE xong')
        default: return this.send(`${tag} BAD lenh la: ${cmd}\r\n`)
      }
    }
    private noIdleNow() { return fm.noIdle }
    private caps() { return fm.oauthOnly ? 'IMAP4rev1 AUTH=XOAUTH2' : `IMAP4rev1 ${fm.noIdle ? '' : 'IDLE '}UIDPLUS AUTH=PLAIN`.replace('  ', ' ') }
    private login(tag: string, u: string, p: string) {
      if (fm.oauthOnly || u !== user || p !== pass) return this.no(tag, 'Sai ten hoac mat khau', 'AUTHENTICATIONFAILED')
      this.authed = true; this.ok(tag, 'Da dang nhap', `CAPABILITY ${this.caps()}`)
    }
    private list(tag: string, cmd: string, pattern: string) {
      if (pattern === '') this.send(`* ${cmd} (\\Noselect) "/" ""\r\n`)
      else {
        const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/%/g, '[^/]*')}$`, 'i')
        for (const name of folders.keys()) {
          if (!visible(name) || !re.test(name)) continue
          this.send(`* ${cmd} (\\HasNoChildren${name === SENT_FOLDER ? ' \\Sent' : ''}) "/" ${str(name)}\r\n`)
        }
      }
      this.ok(tag, `${cmd} xong`)
    }
    private select(tag: string, name: string, readOnly: boolean) {
      const key = name.toUpperCase() === 'INBOX' ? 'INBOX' : name
      if (!folders.has(key) || !visible(key)) { this.selected = null; return this.no(tag, 'Khong co thu muc') }
      const f = getFolder(key)
      this.selected = f; this.readOnly = readOnly; this.announced = f.messages.length
      this.send(`* ${f.messages.length} EXISTS\r\n* 0 RECENT\r\n* FLAGS (${FLAGS})\r\n* OK [PERMANENTFLAGS (${FLAGS} \\*)] ok\r\n* OK [UIDVALIDITY ${f.uidValidity}] ok\r\n* OK [UIDNEXT ${f.uidNext}] ok\r\n`)
      this.ok(tag, `${readOnly ? 'EXAMINE' : 'SELECT'} xong`, readOnly ? 'READ-ONLY' : 'READ-WRITE')
    }
    /** Thư khớp tập (theo UID hoặc số thứ tự), kèm số thứ tự 1-based. */
    private pick(set: string, byUid: boolean) {
      const ms = this.selected!.messages
      const max = byUid ? (ms.at(-1)?.uid ?? 0) : ms.length
      const has = inSet(set, max)
      return ms.map((m, i) => ({ m, seq: i + 1 })).filter(({ m, seq }) => has(byUid ? m.uid : seq))
    }
    private search(tag: string, a: Tok[]) {
      if (!this.selected) return this.no(tag, 'chua chon thu muc')
      let hits = this.selected.messages.map((m, i) => ({ m, seq: i + 1 }))
      const c = a.map((x) => String(x).toUpperCase())
      for (let i = 0; i < c.length; i++) {
        if (c[i] === 'ALL') continue
        else if (c[i] === 'UID') { const u = new Set(this.pick(String(a[++i]), true).map((x) => x.seq)); hits = hits.filter((h) => u.has(h.seq)) }
        else if (c[i] === 'UNSEEN') hits = hits.filter((h) => !h.m.flags.has('\\Seen'))
        else if (c[i] === 'SEEN') hits = hits.filter((h) => h.m.flags.has('\\Seen'))
        else return this.send(`${tag} BAD tieu chi tim chua ho tro: ${c[i]}\r\n`)
      }
      this.send(`* SEARCH${hits.map((h) => ` ${h.m.uid}`).join('')}\r\n`)
      this.ok(tag, 'SEARCH xong')
    }
    private async fetch(tag: string, a: Tok[], byUid: boolean) {
      if (!this.selected) return this.no(tag, 'chua chon thu muc')
      const items = (a[1] === '(' ? parens(a, 1).items : [String(a[1])]).map((x) => x.toUpperCase())
      for (const { m, seq } of this.pick(String(a[0]), byUid)) {
        const parts: Array<string | Buffer> = [`UID ${m.uid}`] // mỗi phần là một cặp khoá-giá trị, literal gộp sẵn vào một Buffer
        let seenNow = false
        const wantsFlags = items.includes('FLAGS')
        for (const it of items) {
          if (it === 'FLAGS') parts.push(`FLAGS (${[...m.flags].join(' ')})`)
          else if (it === 'INTERNALDATE') parts.push(`INTERNALDATE "${imapDate(m.internalDate)}"`)
          else if (it === 'RFC822.SIZE') parts.push(`RFC822.SIZE ${m.raw.length}`)
          else if (it === 'ENVELOPE') parts.push(`ENVELOPE ${await this.envelope(m)}`)
          else if (it === 'BODYSTRUCTURE') parts.push(`BODYSTRUCTURE ("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "8BIT" ${m.raw.length} 0)`)
          else if (/^(BODY(\.PEEK)?|RFC822)(\[.*\])?$/.test(it)) {
            const sec = /\[(.*)\]/.exec(it)?.[1] ?? ''
            if (!it.includes('PEEK') && !this.readOnly && !m.flags.has('\\Seen')) { m.flags.add('\\Seen'); seenNow = true }
            const hdrEnd = m.raw.indexOf('\r\n\r\n')
            const body = sec.toUpperCase().startsWith('HEADER') && hdrEnd >= 0 ? m.raw.subarray(0, hdrEnd + 4) : m.raw
            parts.push(Buffer.concat([Buffer.from(`${it.startsWith('RFC822') && !sec ? 'RFC822' : `BODY[${sec}]`} {${body.length}}\r\n`), body]))
          }
        }
        if (seenNow && !wantsFlags) parts.push(`FLAGS (${[...m.flags].join(' ')})`)
        this.send(Buffer.concat([Buffer.from(`* ${seq} FETCH (`), ...parts.flatMap((p, i) => [Buffer.from(i ? ' ' : ''), Buffer.from(p)]), Buffer.from(')\r\n')]))
      }
      this.ok(tag, 'FETCH xong')
    }
    private async envelope(m: FakeMailMsg) {
      const p = await simpleParser(m.raw)
      const from = addrList(p.from)
      return `(${str(p.date?.toUTCString())} ${str(p.subject)} ${from} ${from} ${from} ${addrList(p.to)} ${addrList(p.cc)} ${addrList(p.bcc)} ${str(p.inReplyTo)} ${str(p.messageId)})`
    }
    private store(tag: string, a: Tok[], byUid: boolean) {
      if (!this.selected) return this.no(tag, 'chua chon thu muc')
      if (this.readOnly) return this.no(tag, 'thu muc chi doc', 'READ-ONLY')
      const mode = String(a[1]).toUpperCase()
      const flags = (a[2] === '(' ? parens(a, 2).items : [String(a[2])])
      for (const { m, seq } of this.pick(String(a[0]), byUid)) {
        if (mode.startsWith('+')) flags.forEach((f) => m.flags.add(f))
        else if (mode.startsWith('-')) flags.forEach((f) => m.flags.delete(f))
        else { m.flags.clear(); flags.forEach((f) => m.flags.add(f)) }
        if (!mode.endsWith('.SILENT')) this.send(`* ${seq} FETCH (UID ${m.uid} FLAGS (${[...m.flags].join(' ')}))\r\n`)
      }
      this.ok(tag, 'STORE xong')
    }
    private append(tag: string, a: Tok[]) {
      const name = String(a[0])
      const key = name.toUpperCase() === 'INBOX' ? 'INBOX' : name
      if (!folders.has(key) || !visible(key)) return this.no(tag, 'Khong co thu muc', 'TRYCREATE')
      const { items, next } = parens(a, 1)
      const raw = a[a.length - 1]
      const date = typeof a[next] === 'string' && next < a.length - 1 ? new Date(String(a[next]).replace(/^(\d+)-(\w+)-(\d+) /, '$1 $2 $3 ')) : undefined
      const f = getFolder(key)
      const uid = fm.deliver(key, raw as Buffer, date && !Number.isNaN(+date) ? { internalDate: date } : undefined)
      items.forEach((x) => f.messages.find((m) => m.uid === uid)!.flags.add(x))
      this.ok(tag, 'APPEND xong', `APPENDUID ${f.uidValidity} ${uid}`)
    }
  }

  const imapServer: Server = createServer((s) => { new Session(s) })
  const smtpServer = new SMTPServer({
    closeTimeout: 100, authOptional: false, disabledCommands: ['STARTTLS'], allowInsecureAuth: true,
    onAuth(auth, _session, cb) {
      if (auth.username === user && auth.password === (smtpPass ?? pass)) cb(null, { user })
      else cb(Object.assign(new Error('Sai ten hoac mat khau'), { responseCode: 535 }))
    },
    onData(stream, session, cb) {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => {
        const code = fails.shift()
        if (code) return cb(Object.assign(new Error(`Loi gia lap ${code}`), { responseCode: code }))
        const raw = Buffer.concat(chunks)
        smtpSent.push({ from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '', to: session.envelope.rcptTo.map((r) => r.address), raw })
        if (fm.autoSent) fm.deliver(SENT_FOLDER, raw)
        cb()
      })
    },
  })
  smtpServer.on('error', () => {})

  await Promise.all([
    new Promise<void>((r) => imapServer.listen(0, '127.0.0.1', r)),
    new Promise<void>((r) => smtpServer.listen(0, '127.0.0.1', r)),
  ])
  fm.imapPort = (imapServer.address() as { port: number }).port
  fm.smtpPort = (smtpServer.server.address() as { port: number }).port
  return fm
}
