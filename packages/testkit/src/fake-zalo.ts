import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

/** Ảnh QR giả (PNG 1×1). */
export const FAKE_QR = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
export interface FakeZaloRaw { threadId: string; group: boolean; isSelf: boolean; msgId: string; fromUid: string; fromName: string; msgType: string; content: unknown; mentionUids: string[]; quoteOwnerUid: string | null; ts: number }
interface H { message(m: FakeZaloRaw): void; old(ms: FakeZaloRaw[], group: boolean): void; group(e: { type: 'join' | 'leave' | 'remove_member'; groupId: string; title: string; memberUids: string[] }): void; ready(): void; closed(code: number): void; error(e: unknown): void }
type Account = { uid: string; name: string; phone: string | null }
type QrEvent = { type: 'qr'; image: string } | { type: 'scanned'; name: string } | { type: 'expired' } | { type: 'declined' }
type Conn = ReturnType<FakeZalo['conn']>
interface Qr { id: number; imei: string; onEvent(e: QrEvent): void; resolve(c: Conn): void; reject(e: Error): void }
const err = (kind: string, message = 'Zalo giả') => Object.assign(new Error(message), { kind })
const DEFAULT: Account = { uid: '9000000001', name: 'An Phát Shop', phone: '84912345456' }

/**
 * CHỈ DÙNG CHO TEST. Zalo giả trong bộ nhớ, cùng hình ZaloClient của apps/channels. Giữ được nhiều tài khoản.
 * Tài khoản: `accounts`, `addAccount`; `account` là tài khoản mặc định (gán `account = …` thì thêm và đặt làm mặc định).
 * Điều khiển: showQr/scan/confirm/expire/decline cho lượt quét (nhiều lượt mở cùng lúc, mỗi lượt một id; mặc định lượt mở lâu nhất);
 * dm/groupMsg/selfMsg/addToGroup/removeFromGroup/kick/drop cho kết nối (`to`/`uid` chọn tài khoản nhận, mặc định tài khoản mặc định).
 */
export class FakeZalo {
  accounts = new Map<string, Account>([[DEFAULT.uid, { ...DEFAULT }]])
  /** Cookie theo tài khoản (mặc định sinh theo uid); `cookie` là cookie của tài khoản mặc định. */
  cookies = new Map<string, unknown[]>()
  /** Tin cũ (lấy bù) theo tài khoản; `old` là tin cũ của tài khoản mặc định. */
  olds = new Map<string, FakeZaloRaw[]>()
  sent: Array<{ to: string; fromUid: string; threadId: string; group: boolean; text?: string; fileName?: string; caption?: string; msgId: string }> = []
  left: string[] = []
  logins: Array<{ uid: string; imei: string }> = []
  qrStarts = 0
  groupNames = new Map<string, string>()
  failLogin: null | 'network' | 'auth' = null
  /** Hỏng đăng nhập của riêng một tài khoản (uid → loại lỗi). */
  failLoginFor = new Map<string, 'network' | 'auth'>()
  failSend: null | 'network' | 'upstream' = null
  /** Websocket không bao giờ sẵn sàng (không gọi ready): giả kết nối đóng ngay sau đăng nhập. */
  holdReady = false
  /** Như Zalo thật: xác nhận đăng nhập QR đá phiên đang mở của cùng tài khoản (đóng kết nối cũ với mã 3000) ngay lúc xác nhận. */
  kickOnQrLogin = false
  now = () => Date.now()
  private primary = DEFAULT.uid
  private qrs = new Map<number, Qr>()
  private lives = new Map<string, H>()
  private seq = 1

  get account(): Account { return this.accounts.get(this.primary) as Account }
  set account(a: Account) { this.accounts.set(a.uid, { ...a }); this.primary = a.uid }
  addAccount(a: Account): Account { this.accounts.set(a.uid, { ...a }); return a }
  cookieOf(uid: string): unknown[] { return this.cookies.get(uid) ?? [{ key: 'zpw_sek', value: `gia-bi-mat-${uid}` }] }
  get cookie(): unknown[] { return this.cookieOf(this.primary) }
  set cookie(c: unknown[]) { this.cookies.set(this.primary, c) }
  get old(): FakeZaloRaw[] { return this.olds.get(this.primary) ?? [] }
  set old(ms: FakeZaloRaw[]) { this.olds.set(this.primary, ms) }
  private pick(uid?: string): Account {
    const a = uid ? this.accounts.get(uid) : this.account
    if (!a) throw new Error(`FakeZalo: chưa có tài khoản ${uid}`)
    return a
  }

  loginQr(onEvent: (e: QrEvent) => void) {
    this.qrStarts++
    let resolve!: (c: Conn) => void, reject!: (e: Error) => void
    const done = new Promise<Conn>((a, b) => { resolve = a; reject = b })
    done.catch(() => {})
    // zca-js sinh imei mới cho mỗi lượt quét; lượt đầu giữ 'imei-gia' như bản một tài khoản.
    const me: Qr = { id: this.qrStarts, imei: this.qrStarts === 1 ? 'imei-gia' : `imei-gia-${this.qrStarts}`, onEvent, resolve, reject }
    this.qrs.set(me.id, me)
    queueMicrotask(() => { if (this.qrs.get(me.id) === me) onEvent({ type: 'qr', image: FAKE_QR }) })
    return {
      id: me.id,
      done,
      retry: () => { if (this.qrs.get(me.id) === me) queueMicrotask(() => onEvent({ type: 'qr', image: FAKE_QR })) },
      abort: () => { if (this.qrs.get(me.id) === me) this.qrs.delete(me.id); reject(err('aborted', 'Đã huỷ')) },
    }
  }
  /** Lượt quét đang mở: theo id, mặc định lượt mở lâu nhất. */
  private openQr(id?: number): Qr | undefined { return id !== undefined ? this.qrs.get(id) : this.qrs.values().next().value }
  /** Quét bằng tài khoản `uid` (mặc định tài khoản mặc định); `name` đè tên hiện trên điện thoại. */
  scan(uid?: string, o: { name?: string; qr?: number } = {}) { this.openQr(o.qr)?.onEvent({ type: 'scanned', name: o.name ?? this.pick(uid).name }) }
  expire(o: { qr?: number } = {}) { this.openQr(o.qr)?.onEvent({ type: 'expired' }) }
  decline(o: { qr?: number } = {}) { this.openQr(o.qr)?.onEvent({ type: 'declined' }) }
  /** Xác nhận đăng nhập trên điện thoại bằng tài khoản `uid`: lượt xong với kết nối của tài khoản đó. */
  confirm(uid?: string, o: { qr?: number } = {}) {
    const q = this.openQr(o.qr)
    if (!q) return
    const acc = this.pick(uid)
    this.qrs.delete(q.id)
    if (this.kickOnQrLogin && this.lives.has(acc.uid)) this.kick(3000, acc.uid)
    q.resolve(this.conn(acc, { imei: q.imei, userAgent: 'ua-gia' }))
  }
  get qrOpen() { return this.qrs.size > 0 }
  get qrIds() { return [...this.qrs.keys()] }

  async login(cred: { uid: string; cookie: unknown[]; imei: string; userAgent: string }) {
    const fail = this.failLogin ?? this.failLoginFor.get(cred.uid)
    if (fail) throw err(fail)
    const acc = this.accounts.get(cred.uid)
    if (!acc) throw err('auth', 'Phiên Zalo giả không khớp tài khoản nào')
    this.logins.push({ uid: cred.uid, imei: cred.imei })
    return this.conn(acc, { imei: cred.imei, userAgent: cred.userAgent })
  }

  private conn(account: Account, session: { imei: string; userAgent: string }) {
    const acc = { ...account }
    const self = this
    let mine: H | null = null
    const fromMe = () => self.lives.get(acc.uid) === mine
    return {
      async account() { return { ...acc } },
      credentials() { return { uid: acc.uid, cookie: self.cookieOf(acc.uid), imei: session.imei, userAgent: session.userAgent } },
      listen(h: H) { mine = h; self.lives.set(acc.uid, h); queueMicrotask(() => { if (!self.holdReady && self.lives.get(acc.uid) === h) h.ready() }) },
      requestOld(group: boolean, last: string | null) {
        const h = self.lives.get(acc.uid)
        queueMicrotask(() => h?.old(last ? [] : (self.olds.get(acc.uid) ?? []).filter((m) => m.group === group), group))
      },
      async groupName(id: string) { return self.groupNames.get(id) ?? 'Nhóm Zalo' },
      async sendText(threadId: string, group: boolean, text: string) {
        if (self.failSend) throw self.failSend === 'network' ? new TypeError('fetch failed') : Object.assign(new Error('Zalo từ chối'), { name: 'ZcaApiError', code: null })
        const msgId = String(800000 + self.seq++)
        self.sent.push({ to: acc.uid, fromUid: acc.uid, threadId, group, text, msgId })
        return { msgId }
      },
      async sendFile(threadId: string, group: boolean, f: { name: string; data: Buffer }, caption?: string) {
        if (self.failSend) throw new TypeError('fetch failed')
        const msgId = String(800000 + self.seq++)
        self.sent.push({ to: acc.uid, fromUid: acc.uid, threadId, group, fileName: f.name, ...(caption ? { caption } : {}), msgId })
        return { msgId }
      },
      async leaveGroup(id: string) { self.left.push(id) },
      // Chỉ gỡ listener của chính kết nối này (kết nối mới hơn của cùng tài khoản giữ nguyên).
      close() { if (fromMe()) self.lives.delete(acc.uid) },
    }
  }

  connected(uid = this.account.uid) { return this.lives.has(uid) }
  private live(uid?: string) { return this.lives.get(uid ?? this.account.uid) }
  private id() { return String(100000 + this.seq++) }
  raw(p: Partial<FakeZaloRaw> & { threadId: string }): FakeZaloRaw {
    return { group: false, isSelf: false, msgId: this.id(), fromUid: p.threadId, fromName: 'Khách', msgType: 'webchat', content: '', mentionUids: [], quoteOwnerUid: null, ts: this.now(), ...p }
  }
  /** `to`: uid tài khoản nhận (mặc định tài khoản mặc định). */
  dm(p: { fromUid: string; name: string; text: string; msgId?: string; ts?: number; to?: string }) {
    this.live(p.to)?.message(this.raw({ threadId: p.fromUid, fromUid: p.fromUid, fromName: p.name, content: p.text, ...(p.msgId ? { msgId: p.msgId } : {}), ...(p.ts ? { ts: p.ts } : {}) }))
  }
  /** `mention`/`quoteBot` nhắc hoặc trích tin của tài khoản nhận `to`; `mentionUids` nhắc đúng các uid đó (cùng một tin tới nhiều tài khoản trong nhóm chung). */
  groupMsg(p: { groupId: string; fromUid: string; name: string; text: string; mention?: boolean; quoteBot?: boolean; mentionUids?: string[]; msgId?: string; to?: string }) {
    const me = p.to ?? this.account.uid
    const mentionUids = p.mentionUids ?? (p.mention ? [me] : [])
    this.live(me)?.message(this.raw({ threadId: p.groupId, group: true, fromUid: p.fromUid, fromName: p.name, content: p.text, mentionUids, quoteOwnerUid: p.quoteBot ? me : null, ...(p.msgId ? { msgId: p.msgId } : {}) }))
  }
  /** Chủ gõ từ điện thoại (hoặc tin aris gửi quay lại nếu truyền msgId của tin đã gửi). */
  selfMsg(p: { threadId: string; text: string; group?: boolean; msgId?: string; to?: string }) {
    const me = p.to ?? this.account.uid
    this.live(me)?.message(this.raw({ threadId: p.threadId, group: !!p.group, isSelf: true, fromUid: me, fromName: this.pick(me).name, content: p.text, ...(p.msgId ? { msgId: p.msgId } : {}) }))
  }
  addToGroup(groupId: string, title: string, uid?: string) {
    const me = uid ?? this.account.uid
    this.groupNames.set(groupId, title); this.live(me)?.group({ type: 'join', groupId, title, memberUids: [me] })
  }
  removeFromGroup(groupId: string, uid?: string) {
    const me = uid ?? this.account.uid
    this.live(me)?.group({ type: 'remove_member', groupId, title: this.groupNames.get(groupId) ?? '', memberUids: [me] })
  }
  /** Bị đá ra (3000 đăng nhập nơi khác, 3003 bị đá) hoặc mất mạng (mã khác). Chỉ tài khoản `uid`. */
  kick(code = 3000, uid?: string) { const k = uid ?? this.account.uid; const h = this.lives.get(k); this.lives.delete(k); h?.closed(code) }
  drop(code = 1006, uid?: string) { this.kick(code, uid) }

  /** Cổng điều khiển cho e2e (tiến trình channels nạp FakeZalo): POST 127.0.0.1:<cổng>/_ctl/<lệnh>. */
  async serve(port = 0): Promise<{ url: string; close(): Promise<void> }> {
    const read = (req: IncomingMessage) => new Promise<Record<string, unknown>>((r) => { const cs: Buffer[] = []; req.on('data', (c: Buffer) => cs.push(c)); req.on('end', () => { try { r(JSON.parse(Buffer.concat(cs).toString() || '{}')) } catch { r({}) } }) })
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
    const qr = (b: Record<string, unknown>) => (typeof b.qr === 'number' ? { qr: b.qr } : {})
    const ops: Record<string, (b: Record<string, unknown>) => unknown> = {
      scan: (b) => this.scan(str(b.uid), { ...(str(b.name) ? { name: str(b.name) } : {}), ...qr(b) }),
      confirm: (b) => this.confirm(str(b.uid), qr(b)), expire: (b) => this.expire(qr(b)), decline: (b) => this.decline(qr(b)),
      kickOnQrLogin: (b) => { this.kickOnQrLogin = b.on !== false },
      account: (b) => { this.account = { uid: String(b.uid), name: String(b.name), phone: (b.phone as string) ?? null } },
      addAccount: (b) => { this.addAccount({ uid: String(b.uid), name: String(b.name), phone: (b.phone as string) ?? null }) },
      dm: (b) => this.dm(b as never), groupMsg: (b) => this.groupMsg(b as never), selfMsg: (b) => this.selfMsg(b as never),
      addToGroup: (b) => this.addToGroup(String(b.groupId), String(b.title), str(b.uid)), kick: (b) => this.kick(Number(b.code ?? 3000), str(b.uid)),
      drop: (b) => this.drop(Number(b.code ?? 1006), str(b.uid)), sent: () => this.sent,
      state: () => ({ qrOpen: this.qrOpen, qrIds: this.qrIds, accounts: [...this.accounts.keys()], connected: [...this.lives.keys()], logins: this.logins.length, left: this.left }),
    }
    const server = createServer(async (req, res) => {
      const op = /^\/_ctl\/(\w+)$/.exec(req.url ?? '')?.[1]
      if (req.method !== 'POST' || !op || !Object.hasOwn(ops, op)) { res.writeHead(404).end(); return }
      try {
        const out = ops[op]!(await read(req))
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out ?? { ok: true }))
      } catch (e) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: (e as Error)?.message ?? 'lỗi' }))
      }
    })
    await new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r()))
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) }
  }
}
