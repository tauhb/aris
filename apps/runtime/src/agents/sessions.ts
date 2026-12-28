import { eq } from 'drizzle-orm'
import { personalProvidersAllowed, schema, type Db } from '@aris/db'
import { HandError } from '../computers/hub.ts'
import type { Ask } from '../computers/approvals.ts'
import type { BridgeMessage } from '../projector.ts'
import { agentErrors, ThreadGone, type AgentDriver, type AgentId, type AgentSession, type AgentStream, type ApprovalMode, type ApprovalOutcome, type OpenOptions } from './driver.ts'
import { driverOf } from './index.ts'

const IDLE_MS = 20 * 60_000
const LOST_THREAD = 'Không nối lại được phiên cũ trên máy nên bot bắt đầu lại từ đầu, không nhớ các tin trước.'

export interface AgentInput { botId: string; runId: string; text: string; images?: Array<{ data: string; mediaType: string }> }
export interface SessionDeps {
  db: Db
  hub: { online(id: string): boolean; openStream(id: string, p: { botId: string; kind: 'agent'; agent: AgentId; resume?: string }): Promise<AgentStream> }
  /** Tin đi cùng đường với tin từ runner. */
  deliver(m: BridgeMessage): unknown
  approvals: { ask(p: { computerId: string; botId: string; runId?: string; ask: Ask; agent: { name: string; plan: string } }): Promise<ApprovalOutcome> }
  idleMs?: number
}

interface Proc {
  session: AgentSession; driver: AgentDriver; computerId: string; idle?: NodeJS.Timeout; active: AgentInput | null; queue: AgentInput[]
  /** Tin vừa gửi đi: thẻ duyệt phải nằm sau lời giữa lượt đã đến trước nó. */
  delivered: Promise<unknown>
}
type BotRow = typeof schema.bot.$inferSelect

const approvalOf = (b: Pick<BotRow, 'approvalMode'>): ApprovalMode => (b.approvalMode === 'never' ? 'never' : 'ask')

/** Một bot một tiến trình CLI trên máy đã ghép; lượt chạy nối tiếp nhau. */
export class AgentSessions {
  private procs = new Map<string, Proc>()
  private lanes = new Map<string, Promise<unknown>>()

  constructor(private o: SessionDeps) {}

  /** Mỗi bot một làn: hai tin đến cùng lúc không mở hai tiến trình. Ném lỗi nếu chưa gửi được, kèm lời có hướng dẫn. */
  send(input: AgentInput): Promise<void> {
    const run = (this.lanes.get(input.botId) ?? Promise.resolve()).catch(() => {}).then(() => this.enqueue(input))
    this.lanes.set(input.botId, run)
    return run
  }

  private async enqueue(input: AgentInput) {
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, input.botId))
    const driver = driverOf(b?.agent)
    if (!b || !driver) throw new Error('Bot chưa chọn model trên máy.')
    const errors = agentErrors(driver.name)
    if (!b.agentComputerId || !b.agentModel) throw new Error(errors.cli_not_found)
    if (!(await personalProvidersAllowed(this.o.db, b.orgId))) throw new Error(errors.personal_off)
    if (!this.o.hub.online(b.agentComputerId)) throw new Error(errors.machine_offline)
    let p = this.procs.get(b.id)
    // Đổi máy hay đổi CLI thì phiên cũ không dùng tiếp được.
    if (p && (p.computerId !== b.agentComputerId || p.driver !== driver) && !p.active) { this.closeProc(b.id, p); p = undefined }
    p ??= await this.open(b, driver, input)
    clearTimeout(p.idle)
    if (p.active) { p.queue.push(input); return }
    await this.startTurn(b, p, input)
  }

  private async open(b: BotRow, driver: AgentDriver, input: AgentInput): Promise<Proc> {
    const computerId = b.agentComputerId!, errors = agentErrors(driver.name)
    const connect = (resume?: string) => this.o.hub.openStream(computerId, { botId: b.id, kind: 'agent', agent: driver.id, ...(resume ? { resume } : {}) }).catch((e) => {
      if (e instanceof HandError) {
        if (e.code === 'NOT_FOUND') throw new Error(errors.cli_not_found)
        if (e.code === 'DENIED') throw new Error(errors.policy_blocked)
        if (e.code === 'UNSUPPORTED') throw new Error(errors.unsupported)
        if (e.code === 'MACHINE_OFFLINE' || e.code === 'MACHINE_LOST') throw new Error(errors.machine_offline)
      }
      throw e
    })
    const s = schema.botAgentSession
    const [saved] = await this.o.db.select({ threadId: s.threadId }).from(s).where(eq(s.botId, b.id))
    const saveThread = (threadId: string) => this.o.db.insert(s).values({ botId: b.id, orgId: b.orgId, threadId })
      .onConflictDoUpdate({ target: s.botId, set: { threadId, updatedAt: new Date() } })
    let proc: Proc | undefined
    const options: OpenOptions = {
      botId: b.id, botName: b.name, instructions: b.instructions, model: b.agentModel!, approval: approvalOf(b), threadId: saved?.threadId ?? null,
      usageKey: (model) => `${computerId}/${model}`,
      hooks: {
        emit: (m) => { if (proc) proc.delivered = Promise.resolve(this.o.deliver(m)).catch(() => {}) },
        ask: async (ask) => {
          if (!proc) return 'cancelled'
          await proc.delivered
          return this.o.approvals.ask({ computerId, botId: b.id, runId: proc.active?.runId, ask, agent: { name: driver.name, plan: driver.plan } })
        },
        turnDone: () => { if (proc) { proc.active = null; void this.next(b.id, proc) } },
        ended: () => { if (proc) this.lost(b.id, proc) },
        threadChanged: (threadId) => { void saveThread(threadId).catch((e) => console.error(`lưu phiên ${driver.name} của bot ${b.id}:`, (e as Error).message)) },
      },
    }
    let session: AgentSession
    try {
      session = await driver.open(await connect(driver.resumeAtOpen ? saved?.threadId : undefined), options)
    } catch (e) {
      if (!(e instanceof ThreadGone)) throw e
      session = await driver.open(await connect(), { ...options, threadId: null })
      session.threadLost = true
    }
    if (session.threadLost) this.o.deliver({ type: 'agent.step', botId: b.id, runId: input.runId, text: LOST_THREAD })
    if (session.threadId && session.threadId !== saved?.threadId) await saveThread(session.threadId)
    proc = { session, driver, computerId, active: null, queue: [], delivered: Promise.resolve() }
    this.procs.set(b.id, proc)
    return proc
  }

  private async startTurn(b: BotRow, p: Proc, input: AgentInput) {
    p.active = input
    try {
      await p.session.turn({ runId: input.runId, text: input.text, images: input.images, model: b.agentModel!, approval: approvalOf(b) })
    } catch (e) {
      if (p.active === input) p.active = null
      throw e
    }
  }

  /** Lượt vừa xong: gửi lượt đang xếp hàng, hết hàng thì đếm giờ rảnh. */
  private async next(botId: string, p: Proc) {
    const input = p.queue.shift()
    if (!input) {
      p.idle = setTimeout(() => { if (!p.active) this.closeProc(botId, p) }, this.o.idleMs ?? IDLE_MS)
      p.idle.unref()
      return
    }
    try {
      const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
      if (!b) throw new Error('không còn bot')
      await this.startTurn(b, p, input)
    } catch (e) {
      this.o.deliver({ type: 'error', botId, runId: input.runId, message: (e as Error).message })
      void this.next(botId, p)
    }
  }

  /** Luồng tới máy đứt: lượt đang chạy và lượt đang xếp hàng đều báo lỗi. Lần gửi sau mở lại và nối lại phiên. */
  private lost(botId: string, p: Proc) {
    clearTimeout(p.idle)
    if (this.procs.get(botId) === p) this.procs.delete(botId)
    const message = this.o.hub.online(p.computerId) ? `${p.driver.name} trên máy đã dừng giữa chừng. Gửi lại tin để tiếp tục.` : agentErrors(p.driver.name).machine_offline
    const runs = [...(p.active ? [p.active] : []), ...p.queue]
    p.active = null; p.queue = []
    for (const r of runs) this.o.deliver({ type: 'error', botId, runId: r.runId, message })
  }

  /** Người dùng bấm Dừng hoặc lượt quá giờ. */
  async cancel(botId: string, runIds?: string[]) {
    const p = this.procs.get(botId)
    if (!p) return
    // `runIds`: mốc của lần Dừng, lượt tới sau đó không bị huỷ theo.
    const covered = (r: AgentInput) => !runIds || runIds.includes(r.runId)
    const dropped = p.queue.filter(covered)
    p.queue = p.queue.filter((r) => !covered(r))
    for (const r of dropped) this.o.deliver({ type: 'event.durable', botId, runId: r.runId, eventType: 'turn/end', data: { reason: { kind: 'cancelled' } } })
    if (runIds && !(p.active && covered(p.active))) return
    await p.session.interrupt().catch((e) => console.error(`dừng lượt ${p.driver.name} của bot ${botId}:`, (e as Error).message))
  }

  /** Bot đổi model, máy hay chỉ dẫn: tiến trình đang rảnh đóng lại để lượt sau mở theo cấu hình mới. */
  botUpdated(botId: string) {
    const p = this.procs.get(botId)
    if (p && !p.active) this.closeProc(botId, p)
  }

  private closeProc(botId: string, p: Proc) {
    clearTimeout(p.idle)
    if (this.procs.get(botId) === p) this.procs.delete(botId)
    p.session.close()
  }

  stopAll() { for (const [botId, p] of [...this.procs]) this.closeProc(botId, p) }
}
