import { EventEmitter } from 'node:events'
import { recordComputerEvent, schema, type Db } from '@aris/db'
import { and, eq, gt } from 'drizzle-orm'
import type { Activity } from './activity.ts'
import { HandError } from './hub.ts'
import type { ComputerManager } from './manager.ts'

export const LEASE_MS = 15 * 60_000
const FRAME_EVERY_MS = 3000

/** takeover: người cầm máy thường; teach: đang dạy việc (cùng cơ chế chờ). */
export type LeaseKind = 'takeover' | 'teach'
export interface Lease { botId: string; userId: string; userName: string; startedAt: Date; expiresAt: Date; kind: LeaseKind }
export interface Released { userName: string; minutes: number; note: string | null; frames: number }

/**
 * Takeover: người giữ máy của bot trong một lease (mặc định 15 phút). Trong lúc đó lệnh màn hình của bot chờ;
 * runtime chụp ảnh mốc khi màn đổi (không ghi phím). Một tiến trình runtime giữ vòng chụp và báo trả máy.
 */
export class Leases {
  private ev = new EventEmitter()
  private loops = new Map<string, { timer: NodeJS.Timeout; frames: number }>()
  private holds = new Map<string, () => void>()
  /** Loại và độ dài lease theo bot; chỉ tiến trình runtime này biết, đủ vì vòng dạy cũng ở đây. */
  private kinds = new Map<string, { kind: LeaseKind; ms: number }>()

  constructor(private o: { db: Db; master: Buffer; manager: Pick<ComputerManager, 'forBot' | 'call'>; saveFrame(botId: string, jpeg: Buffer): Promise<string>; leaseMs?: number; activity?: Activity }) {
    this.ev.setMaxListeners(0)
  }

  private async userName(userId: string) {
    const [u] = await this.o.db.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, userId))
    return u?.name ?? 'Người dùng'
  }

  async active(botId: string): Promise<Lease | null> {
    const [l] = await this.o.db.select().from(schema.computerLease).where(eq(schema.computerLease.botId, botId))
    if (!l) return null
    if (l.expiresAt.getTime() <= Date.now()) { await this.finish(botId, l.userId, null, true); return null }
    return { botId, userId: l.userId, userName: await this.userName(l.userId), startedAt: l.startedAt, expiresAt: l.expiresAt, kind: this.kinds.get(botId)?.kind ?? 'takeover' }
  }

  async take(botId: string, userId: string, opts: { kind?: LeaseKind; ms?: number } = {}): Promise<{ expiresAt: Date }> {
    const cur = await this.active(botId)
    if (cur && cur.userId !== userId) throw new HandError('SCREEN_BUSY', `${cur.userName} đang điều khiển máy`)
    const kind = opts.kind ?? 'takeover', ms = opts.ms ?? this.o.leaseMs ?? LEASE_MS
    // Đang dạy mà xin cầm máy thường: giữ nguyên lease dạy.
    if (cur && (cur.kind === kind || cur.kind === 'teach')) return { expiresAt: cur.expiresAt }
    if (cur) {
      this.kinds.set(botId, { kind, ms })
      // Đang cầm máy thường rồi bật dạy: đổi loại, tính lại hạn.
      const expiresAt = new Date(Date.now() + ms)
      await this.o.db.update(schema.computerLease).set({ expiresAt }).where(eq(schema.computerLease.botId, botId))
      return { expiresAt }
    }
    const computerId = await this.o.manager.forBot(botId)
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    const expiresAt = new Date(Date.now() + ms)
    await this.o.db.insert(schema.computerLease).values({ botId, orgId: b.orgId, spaceId: b.spaceId, computerId, userId, expiresAt })
      .onConflictDoUpdate({ target: schema.computerLease.botId, set: { userId, expiresAt, startedAt: new Date(), note: null, computerId } })
    this.kinds.set(botId, { kind, ms })
    await this.record(botId, computerId, 'human', { by: userId, start: true, ...(kind === 'teach' ? { teach: true } : {}) })
    this.startFrames(botId, computerId, userId)
    if (this.o.activity && !this.holds.has(botId)) this.holds.set(botId, this.o.activity.hold(computerId, botId, 'lease'))
    return { expiresAt }
  }

  async extend(botId: string, userId: string): Promise<{ expiresAt: Date }> {
    const expiresAt = new Date(Date.now() + (this.kinds.get(botId)?.ms ?? this.o.leaseMs ?? LEASE_MS))
    const r = await this.o.db.update(schema.computerLease).set({ expiresAt })
      .where(and(eq(schema.computerLease.botId, botId), eq(schema.computerLease.userId, userId), gt(schema.computerLease.expiresAt, new Date()))).returning()
    if (!r.length) throw new HandError('NOT_FOUND', 'bạn không giữ máy này')
    return { expiresAt }
  }

  async release(botId: string, userId: string, note?: string | null) {
    const [l] = await this.o.db.select().from(schema.computerLease).where(eq(schema.computerLease.botId, botId))
    if (!l || l.userId !== userId) throw new HandError('NOT_FOUND', 'bạn không giữ máy này')
    await this.finish(botId, userId, note ?? null, false)
  }

  private async finish(botId: string, userId: string, note: string | null, expired: boolean) {
    const [l] = await this.o.db.delete(schema.computerLease).where(eq(schema.computerLease.botId, botId)).returning()
    if (!l) return
    const loop = this.loops.get(botId)
    if (loop) clearInterval(loop.timer)
    this.loops.delete(botId)
    this.holds.get(botId)?.(); this.holds.delete(botId)
    this.kinds.delete(botId)
    await this.record(botId, l.computerId, 'human', { by: userId, end: true, expired, note })
    const released: Released = { userName: await this.userName(userId), minutes: Math.max(1, Math.round((Date.now() - l.startedAt.getTime()) / 60_000)), note, frames: loop?.frames ?? 0 }
    this.ev.emit(botId, released)
  }

  /** Chờ máy rảnh. Trả null nếu không ai giữ máy; trả thông tin lần trả máy nếu đã phải chờ. */
  async waitFree(botId: string, maxMs = 30 * 60_000): Promise<Released | null> {
    if (!(await this.active(botId))) return null
    return new Promise((resolve, reject) => {
      const done = (r: Released) => { clearInterval(poll); clearTimeout(cap); this.ev.off(botId, done); resolve(r) }
      // Phòng trường hợp lease hết hạn mà không ai gọi release.
      const poll = setInterval(() => { void this.active(botId) }, 5000)
      const cap = setTimeout(() => { clearInterval(poll); this.ev.off(botId, done); reject(new HandError('TIMEOUT', 'người dùng giữ máy quá lâu')) }, maxMs)
      this.ev.on(botId, done)
    })
  }

  /** Báo khi người trả máy (thẻ "Cần bạn" dùng). */
  onRelease(botId: string, cb: (r: Released) => void): () => void {
    this.ev.on(botId, cb)
    return () => this.ev.off(botId, cb)
  }

  private startFrames(botId: string, computerId: string, userId: string) {
    const prev = this.loops.get(botId)
    if (prev) clearInterval(prev.timer)
    const state = { frames: 0, timer: setInterval(async () => {
      try {
        if (!(await this.active(botId))) return
        const c = await this.o.manager.call<{ jpeg: string; same: boolean }>(botId, 'screen.capture', { botId }, 15_000)
        if (c.same) return
        const fileId = await this.o.saveFrame(botId, Buffer.from(c.jpeg, 'base64'))
        state.frames++
        await this.record(botId, computerId, 'human', { by: userId }, fileId)
      } catch { /* bỏ một nhịp chụp */ }
    }, FRAME_EVERY_MS) }
    state.timer.unref()
    this.loops.set(botId, state)
  }

  private async record(botId: string, computerId: string, kind: 'human', data: unknown, frameFileId?: string) {
    try {
      await this.o.db.transaction((tx) => recordComputerEvent(tx, this.o.master, { computerId, botId, kind, data, frameFileId }))
    } catch { /* nhật ký là phụ */ }
  }

  stopAll() {
    for (const [, l] of this.loops) clearInterval(l.timer)
    this.loops.clear()
    for (const [, d] of this.holds) d()
    this.holds.clear()
  }
}
