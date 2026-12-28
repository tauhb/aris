import { eq } from 'drizzle-orm'
import { recordComputerEvent, schema, type Db } from '@aris/db'
import type { Activity } from './activity.ts'
import type { ComputerHub } from './hub.ts'
import type { ComputerManager } from './manager.ts'
import type { ComputerProvider } from './provider.ts'

export interface IdleConfig { screenMs: number; machineMs: number; sweepMs: number }
export const DEFAULT_IDLE: IdleConfig = { screenMs: 10 * 60_000, machineMs: 20 * 60_000, sweepMs: 30_000 }

/** Bộ dọn: đóng màn rảnh, cho máy rảnh ngủ. Lần gọi sau máy tự thức (forBot). */
export class Reaper {
  private timer?: NodeJS.Timeout
  private running = false
  constructor(private o: { db: Db; master: Buffer; hub: ComputerHub; manager: ComputerManager; activity: Activity; idle: IdleConfig; provider?: Pick<ComputerProvider, 'currentImageId'> }) {}

  async sweep(now = Date.now()) {
    if (this.running) return
    this.running = true
    try {
      const rows = await this.o.db.select({ id: schema.computer.id, imageId: schema.computer.imageId }).from(schema.computer).where(eq(schema.computer.state, 'running'))
      const cur = rows.length ? await this.o.provider?.currentImageId().catch(() => null) : null
      for (const { id, imageId } of rows) {
        if (!this.o.hub.online(id)) continue
        try {
          // Image mới: thay máy ngay khi không bận, không chờ đủ thời gian rảnh. Home giữ nguyên.
          if (cur && imageId && imageId !== cur) { if (!this.o.activity.busy(id)) await this.o.manager.stopMachine(id, 'update', true); continue }
          await this.sweepOne(id, now)
        } catch (e) { console.error(`dọn máy ${id}:`, (e as Error).message) }
      }
    } finally { this.running = false }
  }

  private async sweepOne(id: string, now: number) {
    const { activity: a, idle } = this.o
    const { screens } = await this.o.hub.call<{ screens: Array<{ botId: string; lastActiveMs: number }> }>(id, 'screen.list', {}, 5000)
    let left = screens.length
    for (const s of screens) {
      if (a.busy(id, s.botId) || s.lastActiveMs < idle.screenMs || a.idleMs(id, s.botId, now) < idle.screenMs) continue
      await this.o.manager.closeScreen(id, s.botId)
      left--
      try {
        await this.o.db.transaction((tx) => recordComputerEvent(tx, this.o.master, { computerId: id, botId: s.botId, kind: 'screen.closed', data: { reason: 'idle' } }))
      } catch { /* nhật ký là phụ */ }
    }
    if (left === 0 && !a.busy(id) && a.idleMs(id, undefined, now) >= idle.machineMs) await this.o.manager.stopMachine(id, 'idle', true)
  }

  start() {
    this.stop()
    this.timer = setInterval(() => { void this.sweep() }, this.o.idle.sweepMs)
    this.timer.unref()
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined }
}
