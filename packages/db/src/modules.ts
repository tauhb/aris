import { eq } from 'drizzle-orm'
import { effectiveBotModules, resolveModules, type ModuleKey } from '@aris/contracts/modules'
import type { Db } from './client.ts'
import { featureRows } from './features.ts'
import { bot, botModule } from './schema/app.ts'
import type { Tx } from './tenant.ts'

type Q = Db | Tx

export async function orgModules(q: Q, orgId: string): Promise<Record<ModuleKey, boolean>> {
  return resolveModules(await featureRows(q, orgId))
}

export async function botModuleRows(q: Q, botId: string): Promise<Array<{ moduleKey: string; enabled: boolean }>> {
  return q.select({ moduleKey: botModule.moduleKey, enabled: botModule.enabled }).from(botModule).where(eq(botModule.botId, botId))
}

/** Bộ module của bot: công ty bật và bot được gán (mặc định theo botDefault). Bot không có thì rỗng. */
export async function botModules(q: Q, botId: string): Promise<Set<ModuleKey>> {
  const [b] = await q.select({ orgId: bot.orgId }).from(bot).where(eq(bot.id, botId))
  if (!b) return new Set()
  return effectiveBotModules(await orgModules(q, b.orgId), await botModuleRows(q, botId))
}

/** Đệm trạng thái module cho tiến trình dài (runtime, channels): không đọc DB mỗi lời gọi. Hết hạn sau ttlMs theo đồng hồ tiêm vào. */
export class ModuleGate {
  private orgs = new Map<string, { at: number; v: Record<ModuleKey, boolean> }>()
  private bots = new Map<string, { at: number; orgId: string; v: Set<ModuleKey> }>()
  /** Tăng mỗi lần invalidate: lần đọc bắt đầu trước đó có thể là bản cũ nên không được đệm. */
  private gen = 0
  constructor(private sys: Db, private now: () => Date, private ttlMs = 5_000) {}
  async org(orgId: string): Promise<Record<ModuleKey, boolean>> {
    const t = this.now().getTime(), hit = this.orgs.get(orgId)
    if (hit && t - hit.at < this.ttlMs) return hit.v
    const gen = this.gen
    const v = await orgModules(this.sys, orgId)
    if (gen === this.gen) this.orgs.set(orgId, { at: t, v })
    return v
  }
  async on(orgId: string, key: ModuleKey): Promise<boolean> { return (await this.org(orgId))[key] }
  async bot(botId: string): Promise<Set<ModuleKey>> {
    const t = this.now().getTime(), hit = this.bots.get(botId)
    if (hit && t - hit.at < this.ttlMs) return hit.v
    const gen = this.gen
    const [b] = await this.sys.select({ orgId: bot.orgId }).from(bot).where(eq(bot.id, botId))
    if (!b) return new Set()
    const v = effectiveBotModules(await this.org(b.orgId), await botModuleRows(this.sys, botId))
    if (gen === this.gen) this.bots.set(botId, { at: t, orgId: b.orgId, v })
    return v
  }
  /** Không truyền orgId: xoá hết. */
  invalidate(orgId?: string): void {
    this.gen++
    for (const k of [...this.orgs.keys()]) if (!orgId || k === orgId) this.orgs.delete(k)
    for (const [k, x] of [...this.bots]) if (!orgId || x.orgId === orgId) this.bots.delete(k)
  }
}
