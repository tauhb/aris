import { and, eq, inArray } from 'drizzle-orm'
import { AGENT_TESTED } from '@aris/contracts'
import { schema, type Db } from '@aris/db'
import type { AgentId, AgentLogin, AgentStream } from './driver.ts'
import { driverOf } from './index.ts'

/** Thư mục làm việc của lần dò trên máy, không trùng id bot nào vì id bot không bắt đầu bằng gạch dưới. */
const DETECT_BOT = '_detect'
/** Mã của hãng hết hạn sau 15 phút. */
const LOGIN_MS = 15 * 60_000

export interface DetectHub {
  online(id: string): boolean
  call<T>(id: string, method: string, params: unknown, ms: number): Promise<T>
  openStream(id: string, params: { botId: string; kind: 'agent'; agent: AgentId }): Promise<AgentStream>
}

interface DetectResult { agents?: Array<{ id: string; found: boolean; version: string | null }>; policyBlocks?: boolean }

/** Dò CLI trên máy đã ghép khi máy lên mạng và định kỳ; lưu `machine_agent`. Máy tắt thì giữ kết quả cũ. */
export class AgentDetect {
  private timer?: NodeJS.Timeout
  private running = new Map<string, Promise<void>>()
  private queued = new Map<string, Promise<void>>()
  private logins = new Map<string, { login: AgentLogin; timer: NodeJS.Timeout }>()
  private sweeping: Promise<void> = Promise.resolve()

  constructor(private o: { db: Db; hub: DetectHub; everyMs?: number }) {}

  start() {
    this.timer = setInterval(() => { void this.sweep() }, this.o.everyMs ?? 10 * 60_000)
    this.timer.unref()
  }
  stop() { clearInterval(this.timer) }

  /** Chờ các lần dò đang chạy; dùng khi đóng và trong test. */
  async idle() { await this.sweeping; await Promise.all(this.queued.values()); await Promise.all(this.running.values()) }

  private sweep() {
    this.sweeping = (async () => {
      const c = schema.computer
      const rows = await this.o.db.select({ id: c.id }).from(c).where(inArray(c.target, ['device', 'remote']))
      await Promise.all(rows.filter((r) => this.o.hub.online(r.id)).map((r) => this.detect(r.id)))
    })().catch((e) => { console.error('dò CLI:', (e as Error).message) })
    return this.sweeping
  }

  /** Máy vừa nối vào: chỉ máy ngoài mới dò. */
  async online(computerId: string) {
    const [c] = await this.o.db.select({ target: schema.computer.target }).from(schema.computer).where(eq(schema.computer.id, computerId))
    if (c?.target === 'device' || c?.target === 'remote') await this.detect(computerId)
  }

  /**
   * Người dùng vừa đổi gì trên máy: phải đọc lại sau thời điểm này. Lần đang chạy có thể đã đọc xong trạng thái cũ,
   * nên chờ nó xong rồi dò thêm một lần; nhiều yêu cầu giữa chừng gộp thành một.
   */
  refresh(computerId: string): Promise<void> {
    const cur = this.running.get(computerId)
    if (!cur) return this.detect(computerId)
    const waiting = this.queued.get(computerId)
    if (waiting) return waiting
    const next = cur.then(() => { this.queued.delete(computerId); return this.detect(computerId) })
    this.queued.set(computerId, next)
    return next
  }

  /** Dò định kỳ và khi máy lên mạng: cùng máy đang dò thì dùng chung lần đó. */
  detect(computerId: string): Promise<void> {
    const cur = this.running.get(computerId)
    if (cur) return cur
    const p = this.run(computerId).catch((e) => { console.error(`dò CLI máy ${computerId}:`, (e as Error).message) }).finally(() => { this.running.delete(computerId) })
    this.running.set(computerId, p)
    return p
  }

  private async run(computerId: string) {
    const r = await this.o.hub.call<DetectResult>(computerId, 'agent.detect', {}, 15_000)
    const policyBlocks = !!r.policyBlocks
    await Promise.all((r.agents ?? []).map(async (info) => {
      const driver = driverOf(info.id)
      if (!driver) return
      const base = { found: info.found, version: info.version ?? null, policyBlocks, checkedAt: new Date() }
      // CLI chưa đo thì chưa chạy trên máy người dùng, kể cả chỉ để đọc gói.
      const measured = AGENT_TESTED[driver.id] !== null || process.env.ARIS_AGENT_UNMEASURED === '1'
      if (!info.found || !measured) return this.save(computerId, driver.id, { ...base, accountType: null, planType: null, models: [], rateLimits: null })
      // Máy chặn thì không mở được luồng; gói và model giữ theo lần đọc trước.
      if (policyBlocks) return this.save(computerId, driver.id, base)
      const read = await this.o.hub.openStream(computerId, { botId: DETECT_BOT, kind: 'agent', agent: driver.id })
        .then((s) => driver.probe(s)).catch((e) => { console.error(`đọc ${driver.name} máy ${computerId}:`, (e as Error).message); return null })
      await this.save(computerId, driver.id, read ? { ...base, ...read } : base)
    }))
  }

  private async save(computerId: string, agent: AgentId, v: Partial<typeof schema.machineAgent.$inferInsert>) {
    const [c] = await this.o.db.select({ orgId: schema.computer.orgId }).from(schema.computer).where(eq(schema.computer.id, computerId))
    if (!c) return
    await this.o.db.insert(schema.machineAgent).values({ computerId, agent, orgId: c.orgId, found: false, ...v })
      .onConflictDoUpdate({ target: [schema.machineAgent.computerId, schema.machineAgent.agent], set: v })
  }

  /** Máy xin mã từ hãng, người dùng xác nhận trên trang của hãng. Token ở lại trong CLI trên máy. Xong thì dò lại để thẻ tự cập nhật. */
  async login(computerId: string, agent: string) {
    const driver = driverOf(agent)
    if (!driver?.login) throw new Error('CLI này chưa đăng nhập được từ Aris.')
    const key = `${computerId}/${driver.id}`
    const cur = this.logins.get(key)
    if (cur) return { verificationUrl: cur.login.verificationUrl, userCode: cur.login.userCode }
    const finish = (l: AgentLogin) => {
      const entry = this.logins.get(key)
      if (entry?.login !== l) return
      clearTimeout(entry.timer); this.logins.delete(key); l.close()
    }
    const stream = await this.o.hub.openStream(computerId, { botId: DETECT_BOT, kind: 'agent', agent: driver.id })
    let started: AgentLogin | undefined
    const login = await driver.login(stream, () => { if (started) finish(started); void this.refresh(computerId) })
    started = login
    const timer = setTimeout(() => finish(login), LOGIN_MS)
    timer.unref()
    this.logins.set(key, { login, timer })
    return { verificationUrl: login.verificationUrl, userCode: login.userCode }
  }

  async loginCancel(computerId: string, agent: string) {
    const key = `${computerId}/${agent}`
    const l = this.logins.get(key)
    if (!l) return
    clearTimeout(l.timer); this.logins.delete(key)
    await l.login.cancel()
    l.login.close()
  }

  stopLogins() { for (const [, l] of this.logins) { clearTimeout(l.timer); l.login.close() } this.logins.clear() }

  /** Xoá dòng dò khi máy bị thu hồi. */
  async forget(computerId: string) {
    await this.o.db.delete(schema.machineAgent).where(and(eq(schema.machineAgent.computerId, computerId)))
  }
}
