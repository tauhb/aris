import { posix } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { recordComputerEvent, schema, type Db } from '@aris/db'
import type { Projector } from '../projector.ts'
import { privateSession, type SessionKey } from '../session-key.ts'
import { CANCELLED, EXTERNAL_DENIED, type CancelReason } from '../approvals/texts.ts'
import { floorReason as guardReason, shellFloor } from '../approvals/shell-floor.ts'
import { HandError } from './hub.ts'

export type Ask = { kind: 'command'; command: string; cwd: string; /** Lệnh shell thật (không phải tool lạ ghi dạng lệnh): lưới chặn xét lệnh này. */ shell?: true } | { kind: 'write' | 'read'; path: string } | { kind: 'site'; origin: string }
export type Decision = 'once' | 'always' | 'deny'
export type Scope = 'command' | 'dir' | 'site'
type Outcome = { decision: Decision | 'timeout' | 'cancelled'; userId?: string; why?: CancelReason }

/** Lệnh không cần hỏi trên máy ngoài. */
const FREE = /^(screen\.(list|open|close|capture)|browser\.(snapshot|act)|input\.act|machine\.stats|stream\.)/
/** Nối lệnh, thay thế lệnh, chuyển hướng: lệnh có các ký tự này không bao giờ khớp mẫu `*`. */
const CHAIN = /[;&|`<>\n\r]|\$\(/

const norm = (s: string) => s.trim().replace(/\s+/g, ' ')
const abs = (root: string, p: unknown) => posix.resolve(root, typeof p === 'string' && p ? p : '.')
const inside = (root: string, p: string) => { const r = posix.resolve(root); return p === r || p.startsWith(r === '/' ? '/' : `${r}/`) }

/** Việc cần người duyệt của một lệnh; null là không cần hỏi. */
export function askOf(method: string, params: Record<string, unknown>, root: string): Ask | null {
  if (FREE.test(method)) return null
  switch (method) {
    case 'shell.exec': return { kind: 'command', command: String(params.command ?? ''), cwd: abs(root, params.cwd), shell: true }
    case 'fs.write': case 'fs.writeChunk': return { kind: 'write', path: abs(root, params.path) }
    // Liệt kê tên trong root không hỏi; đọc nội dung thì hỏi.
    case 'fs.list': { const path = abs(root, params.path); return inside(root, path) ? null : { kind: 'read', path } }
    case 'fs.read': case 'fs.search': case 'fs.resolve': return { kind: 'read', path: abs(root, params.path) }
    case 'browser.navigate': {
      const url = String(params.url ?? '')
      try { return { kind: 'site', origin: new URL(url).origin } } catch { return { kind: 'site', origin: url } }
    }
    // Lệnh lạ (kể cả screen.launch): hỏi như một lệnh.
    default: return { kind: 'command', command: `${method} ${JSON.stringify(params)}`, cwd: root }
  }
}

/** Lưới chặn shell (NC3) cho lệnh trên máy người dùng: lệnh nguy hiểm hay không đọc hết thì luôn hỏi, thẻ không có "Luôn cho phép". */
export type Guard = { guard: 'danger' | 'unreadable'; reason: string }
export function guardOf(ask: Ask): Guard | null {
  if (ask.kind !== 'command' || !ask.shell) return null
  const f = shellFloor(ask.command, ask.cwd || undefined)
  return f.kind === 'clean' ? null : { guard: f.kind, reason: guardReason(f) }
}

/** Luật "luôn cho phép" có khớp việc cần hỏi không. */
export function matches(rule: { kind: string; pattern: string }, ask: Ask): boolean {
  if (rule.kind === 'command' && ask.kind === 'command') {
    // Lệnh có toán tử chỉ khớp đúng nguyên văn; không gộp khoảng trắng hay xuống dòng.
    if (!rule.pattern.endsWith('*')) return CHAIN.test(ask.command) ? rule.pattern === ask.command.trim() : norm(rule.pattern) === norm(ask.command)
    const head = norm(rule.pattern.slice(0, -1)), cmd = norm(ask.command)
    if (!head || CHAIN.test(ask.command)) return false
    // Hết phần đầu phải là hết lệnh hoặc khoảng trắng: "git status*" không khớp "git statusx".
    return cmd === head || cmd.startsWith(`${head} `)
  }
  // 'dir' (từ thẻ đọc) chỉ cho đọc; 'write' (từ thẻ ghi) cho ghi và đọc. Đọc được không có nghĩa là ghi được.
  if ((rule.kind === 'dir' && ask.kind === 'read') || (rule.kind === 'write' && (ask.kind === 'write' || ask.kind === 'read'))) {
    if (!posix.isAbsolute(rule.pattern) || !posix.isAbsolute(ask.path)) return false
    const dir = posix.resolve(rule.pattern), p = posix.resolve(ask.path)
    return p === dir || p.startsWith(dir === '/' ? '/' : `${dir}/`)
  }
  if (rule.kind === 'site' && ask.kind === 'site') {
    try { return new URL(rule.pattern).origin === ask.origin && ask.origin !== 'null' } catch { return false }
  }
  return false
}

interface Waiting { /** Tin của thẻ, để CardSweeper tìm theo `message_id`. */ messageId?: string; /** Phiên gọi lệnh: Dừng hay tin mới ở phiên khác của cùng bot không bỏ thẻ này. */ session: SessionKey; computerId: string; botId: string; runId?: string; ask: Ask; noAlways?: boolean; resolve(o: Outcome): void }

/** Bộ duyệt lệnh tới máy ngoài: luật "luôn cho phép", thẻ duyệt trong chat, hết giờ thì từ chối. */
export class Approvals {
  private waiting = new Map<string, Waiting>()

  constructor(private o: {
    /** Phiên chạy thử (NC16): thẻ không mời tạo luật "luôn cho phép" lên bot thật. */
    tests?: { get(session: SessionKey): Promise<unknown> }
    db: Db; master: Buffer; projector: Pick<Projector, 'postCard' | 'updateCard'>; timeoutMs?: number
    /** Đường thật trên máy (giải symlink, phía hand) để so luật thư mục. */
    resolve?(computerId: string, path: string): Promise<string>
  }) {}

  /** `session` là phiên gọi lệnh (thẻ đăng vào thread của phiên đó); thiếu thì là phiên riêng của bot. Luật "luôn cho phép" và máy vẫn theo bot thật. */
  async check(p: { computerId: string; botId: string; session?: SessionKey; runId?: string; method: string; params: Record<string, unknown>; root: string }): Promise<void> {
    let ask = askOf(p.method, p.params, p.root)
    if (!ask) return
    const session = p.session ?? privateSession(p.botId)
    if ((ask.kind === 'write' || ask.kind === 'read') && this.o.resolve) {
      try { ask = { ...ask, path: await this.o.resolve(p.computerId, ask.path) } } catch (e) {
        // Máy đã từ chối chắc chắn (chính sách trên máy, ngoài thư mục làm việc): trả luôn, không bắt người duyệt một việc không thể chạy.
        if (e instanceof HandError && (e.code === 'DENIED' || e.code === 'PATH_OUTSIDE_ROOT')) throw e
      }
    }
    // Đường viết khác root (ví dụ /var và /private/var) nhưng máy giải ra trong root.
    if (p.method === 'fs.list' && ask.kind === 'read' && inside(p.root, ask.path)) return
    // Lưới chặn: luật "luôn cho phép" của máy không cho qua lệnh shell nguy hiểm hay không đọc hết.
    const guard = guardOf(ask)
    if (!guard) {
      const r = schema.computerRule
      const rules = await this.o.db.select({ kind: r.kind, pattern: r.pattern }).from(r).where(and(eq(r.computerId, p.computerId), eq(r.botId, p.botId)))
      if (rules.some((x) => matches(x, ask))) return
    }

    const { state, why } = await this.decide({ session, computerId: p.computerId, botId: p.botId, runId: p.runId, root: p.root, ask, ...(guard ? { guard, noAlways: true } : {}) })
    if (state === 'cancelled') throw new HandError('DENIED', CANCELLED[why ?? 'stopped'])
    if (state === 'timeout') throw new HandError('DENIED', EXTERNAL_DENIED.timeout)
    if (state === 'denied') throw new HandError('DENIED', EXTERNAL_DENIED.user)
  }

  /** Thẻ duyệt lệnh của CLI: một lần hoặc từ chối, không có luật "luôn cho phép" vì Aris không nới luật của CLI. */
  async ask(p: { computerId: string; botId: string; runId?: string; ask: Ask; agent: { name: string; plan: string } }): Promise<'allowed' | 'denied' | 'timeout' | 'cancelled'> {
    const guard = guardOf(p.ask)
    return (await this.decide({ ...p, session: privateSession(p.botId), noAlways: true, ...(guard ? { guard } : {}) })).state
  }

  private async decide(p: { session: SessionKey; computerId: string; botId: string; runId?: string; root?: string; ask: Ask; noAlways?: boolean; guard?: Guard; agent?: { name: string; plan: string } }) {
    const { ask, session } = p
    const noAlways = p.noAlways || !!(await this.o.tests?.get(session))
    const [d] = await this.o.db.select({ name: schema.computerDevice.name, spaceId: schema.computerDevice.spaceId }).from(schema.computerDevice).where(eq(schema.computerDevice.computerId, p.computerId))
    const id = crypto.randomUUID()
    const card = { kind: 'approval', id, botId: p.botId, computerId: p.computerId, spaceId: d?.spaceId ?? null, computerName: d?.name ?? 'máy ngoài', ...(p.root ? { root: p.root } : {}), ...(p.agent ? { agentName: p.agent.name, agentPlan: p.agent.plan } : {}), ...(noAlways ? { noAlways: true } : {}), ...(p.guard ? { guard: p.guard.guard, reason: p.guard.reason } : {}), ask, state: 'waiting', since: new Date().toISOString() }
    // Đăng ký trước khi đăng thẻ: huỷ trong lúc đang đăng vẫn có hiệu lực.
    const decided = new Promise<Outcome>((resolve) => {
      // Hạn 24 giờ do CardSweeper tính từ DB; bộ đếm này chỉ còn khi test truyền `timeoutMs`.
      const timer = this.o.timeoutMs === undefined ? undefined : setTimeout(() => finish({ decision: 'timeout' }), this.o.timeoutMs)
      const finish = (o: Outcome) => { clearTimeout(timer); this.waiting.delete(id); resolve(o) }
      this.waiting.set(id, { session, computerId: p.computerId, botId: p.botId, runId: p.runId, ask, noAlways, resolve: finish })
    })
    let messageId: string
    try {
      messageId = await this.o.projector.postCard(session, p.runId, card)
      const w = this.waiting.get(id)
      if (w) w.messageId = messageId
    } catch (e) {
      this.waiting.get(id)?.resolve({ decision: 'cancelled' })
      throw e
    }
    const out = await decided
    const state = out.decision === 'timeout' || out.decision === 'cancelled' ? out.decision : out.decision === 'deny' ? 'denied' : 'allowed'
    await this.o.projector.updateCard(messageId, { ...card, state, decidedBy: out.userId, doneAt: new Date().toISOString(), ...(out.why ? { cancelReason: out.why } : {}) })
    try {
      await this.o.db.transaction((tx) => recordComputerEvent(tx, this.o.master, { computerId: p.computerId, botId: p.botId, runId: p.runId ?? null, kind: 'approval', data: { ask, decision: out.decision, by: out.userId ?? null } }))
    } catch { /* nhật ký là phụ */ }
    return { state: state as 'allowed' | 'denied' | 'timeout' | 'cancelled', why: out.why }
  }

  /** Hết hạn: trả kết quả `timeout` cho lời chờ của thẻ nằm ở tin này. False nếu thẻ không còn chờ trong bộ nhớ. */
  expire(messageId: string): boolean {
    for (const w of this.waiting.values()) if (w.messageId === messageId) { w.resolve({ decision: 'timeout' }); return true }
    return false
  }

  /** Bot (thật) đang có thẻ duyệt máy ngoài chờ người, ở phiên nào cũng vậy. */
  waitingBots(): string[] {
    return [...new Set([...this.waiting.values()].map((w) => w.botId))]
  }

  /** Tin người dùng mới hoặc Dừng: bỏ thẻ máy ngoài đang chờ của phiên. */
  cancelBot(session: SessionKey, why: CancelReason = 'stopped', keep?: ReadonlySet<string>): void {
    for (const w of [...this.waiting.values()]) if (w.session === session && !keep?.has(w.runId!)) w.resolve({ decision: 'cancelled', why })
  }

  /** Người bấm thẻ: chủ máy (device) hoặc owner/admin space (remote). pattern tuỳ chọn cho "luôn cho phép". */
  async answer(p: { cardId: string; userId: string; decision: Decision; scope?: Scope; pattern?: string }): Promise<void> {
    const w = this.waiting.get(p.cardId)
    if (!w) throw new HandError('NOT_FOUND', 'thẻ duyệt không còn chờ')
    if (!(await this.canDecide(w.computerId, p.userId))) throw new HandError('FORBIDDEN', 'bạn không có quyền duyệt lệnh trên máy này')
    if (p.decision === 'always' && w.noAlways) throw new HandError('BAD_PARAMS', 'thẻ này không có luôn cho phép')
    if (p.decision === 'always') {
      const rule = ruleFor(w.ask, p.scope, p.pattern)
      const [c] = await this.o.db.select({ orgId: schema.computer.orgId, spaceId: schema.computer.spaceId }).from(schema.computer).where(eq(schema.computer.id, w.computerId))
      await this.o.db.insert(schema.computerRule).values({ orgId: c!.orgId, spaceId: c!.spaceId, computerId: w.computerId, botId: w.botId, ...rule, createdBy: p.userId }).onConflictDoNothing()
    }
    w.resolve({ decision: p.decision, userId: p.userId })
  }

  private async canDecide(computerId: string, userId: string): Promise<boolean> {
    const [c] = await this.o.db.select({ target: schema.computer.target, spaceId: schema.computer.spaceId }).from(schema.computer).where(eq(schema.computer.id, computerId))
    if (!c) return false
    if (c.target === 'device') {
      const [d] = await this.o.db.select({ owner: schema.computerDevice.ownerUserId }).from(schema.computerDevice).where(eq(schema.computerDevice.computerId, computerId))
      return !!d?.owner && d.owner === userId
    }
    const [s] = await this.o.db.select({ owner: schema.space.ownerId }).from(schema.space).where(eq(schema.space.id, c.spaceId))
    if (s?.owner === userId) return true
    const [m] = await this.o.db.select({ role: schema.spaceMember.role }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, c.spaceId), eq(schema.spaceMember.userId, userId)))
    return m?.role === 'owner' || m?.role === 'admin'
  }
}

/** Luật tạo từ "luôn cho phép"; mẫu người chọn phải khớp chính việc đang hỏi. */
function ruleFor(ask: Ask, scope?: Scope, pattern?: string): { kind: Scope | 'write'; pattern: string } {
  const card: Scope = ask.kind === 'command' ? 'command' : ask.kind === 'site' ? 'site' : 'dir'
  const kind: Scope | 'write' = ask.kind === 'write' ? 'write' : card
  if (scope && scope !== card) throw new HandError('BAD_PARAMS', 'phạm vi không hợp với lệnh đang duyệt')
  const def = ask.kind === 'command' ? (CHAIN.test(ask.command) ? ask.command.trim() : norm(ask.command)) : ask.kind === 'site' ? ask.origin : ask.kind === 'write' ? posix.dirname(ask.path) : ask.path
  const rule = { kind, pattern: pattern?.trim() || def }
  if (kind === 'command' && rule.pattern.endsWith('*') && !norm(rule.pattern.slice(0, -1))) throw new HandError('BAD_PARAMS', 'mẫu lệnh trống')
  if (kind === 'site' && (ask.kind !== 'site' || ask.origin === 'null' || !ask.origin.startsWith('http'))) throw new HandError('BAD_PARAMS', 'chỉ luôn cho phép site http(s)')
  if (!matches(rule, ask)) throw new HandError('BAD_PARAMS', 'mẫu không khớp lệnh đang duyệt')
  return rule
}
