import { ORPCError } from '@orpc/server'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { AGENT_TESTED, type AgentId } from '@aris/contracts'
import { personalProvidersAllowed, schema } from '@aris/db'
import type { AppDeps } from './app.ts'
import { versioned } from './bot-versions.ts'

/** CLI đã đo với bản thật. Cờ này chỉ để chạy test với CLI giả. */
const measured = (agent: AgentId) => AGENT_TESTED[agent] !== null || process.env.ARIS_AGENT_UNMEASURED === '1'

/** Khoá usage của model chạy bằng CLI trên một máy. */
export const agentUsageKey = (computerId: string, model: string) => `${computerId}/${model}`

interface Ctx { deps: AppDeps; orgId: string; user: { id: string } }

/**
 * Máy của người xem chạy được CLI cho bot riêng: máy device của chính họ, hoặc VPS ở space cá nhân của họ.
 * Admin không thấy máy của người khác: thẻ này gắn với tài khoản ChatGPT trên máy đó.
 */
export async function ownMachines(context: Ctx) {
  const c = schema.computer, d = schema.computerDevice, s = schema.space
  return context.deps.systemDb.select({ id: c.id, name: d.name, spaceId: c.spaceId, target: c.target }).from(c)
    .innerJoin(d, eq(d.computerId, c.id)).innerJoin(s, eq(s.id, c.spaceId))
    .where(and(
      eq(c.orgId, context.orgId), eq(c.provider, 'external'), isNull(d.revokedAt),
      or(and(eq(c.target, 'device'), eq(d.ownerUserId, context.user.id)), and(eq(c.target, 'remote'), eq(s.isPersonal, true), eq(s.ownerId, context.user.id))),
    ))
    .orderBy(d.pairedAt, c.id)
}

/** Một dòng cho mỗi CLI thấy trên máy của người xem; máy chưa thấy CLI nào có một dòng chưa thấy. Không có email hay token. */
export async function machineAgents(context: Ctx, allowPersonal: boolean, usage: Array<{ model: string; n: number }>) {
  const machines = await ownMachines(context)
  if (!machines.length) return []
  const sys = context.deps.systemDb, ids = machines.map((m) => m.id)
  const rows = await sys.select().from(schema.machineAgent).where(inArray(schema.machineAgent.computerId, ids))
  const bots = await sys.select({ id: schema.bot.id, name: schema.bot.name, mascot: schema.bot.mascot, agent: schema.bot.agent, computerId: schema.bot.agentComputerId, model: schema.bot.agentModel }).from(schema.bot)
    .where(and(eq(schema.bot.engine, 'agent'), inArray(schema.bot.agentComputerId, ids), isNull(schema.bot.archivedAt), eq(schema.bot.ownerId, context.user.id)))
  const live = await context.deps.runtime.computer<{ online?: string[] }>('online', { ids }).catch(() => ({ online: [] as string[] }))
  return machines.flatMap((m) => {
    const mine = rows.filter((x) => x.computerId === m.id)
    const found = mine.filter((x) => x.found)
    return (found.length ? found : [mine[0]]).map((r) => ({
      agent: (r?.agent ?? 'codex') as AgentId, computerId: m.id, machineName: m.name, online: (live.online ?? []).includes(m.id), active: allowPersonal, found: r?.found ?? false,
      version: r?.version ?? null, versionTested: !!r?.version && r.version === AGENT_TESTED[r.agent as AgentId], measured: measured((r?.agent ?? 'codex') as AgentId), accountType: r?.accountType ?? null, planType: r?.planType ?? null,
      rateLimits: r?.rateLimits ?? null, policyBlocks: r?.policyBlocks ?? false, checkedAt: r?.checkedAt ?? null,
      models: (r?.models ?? []).map((id) => ({
        id, tokensThisMonth: usage.find((u) => u.model === agentUsageKey(m.id, id))?.n ?? 0,
        bots: bots.filter((b) => b.agent === (r?.agent ?? 'codex') && b.computerId === m.id && b.model === id).map((b) => ({ id: b.id, name: b.name, mascot: b.mascot })),
      })),
    }))
  })
}

/** Máy có thuộc về người xem không; dùng cho dò lại, đăng nhập và chọn model. */
export async function ownMachine(context: Ctx, computerId: string) {
  return (await ownMachines(context)).find((m) => m.id === computerId) ?? null
}

/** Cột của bot khi về chạy bằng runner. */
export const BACK_TO_RUNNER = { engine: 'dsh', agent: null, agentComputerId: null, agentModel: null }

/** Cho bot chạy bằng CLI: chỉ bot của chính chủ máy, trong space cá nhân, model đúng là model máy đó báo. Bỏ chuỗi model: CLI không có dự phòng. */
export async function setAgentModel(context: Ctx, input: { id: string; agent: AgentId; computerId: string; model: string }) {
  const sys = context.deps.systemDb
  const [b] = await sys.select().from(schema.bot).where(and(eq(schema.bot.id, input.id), eq(schema.bot.orgId, context.orgId), isNull(schema.bot.archivedAt)))
  if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  if (b.ownerId !== context.user.id) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot mới cho bot chạy bằng CLI trên máy của mình' })
  const [sp] = await sys.select({ isPersonal: schema.space.isPersonal }).from(schema.space).where(eq(schema.space.id, b.spaceId))
  if (!sp?.isPersonal) throw new ORPCError('BAD_REQUEST', { message: 'Chỉ bot trong space Cá nhân mới chạy bằng CLI được' })
  if (!(await ownMachine(context, input.computerId))) throw new ORPCError('FORBIDDEN', { message: 'Máy này không phải của bạn' })
  if (!(await personalProvidersAllowed(sys, b.orgId))) throw new ORPCError('BAD_REQUEST', { message: 'Công ty đã tắt nhà cung cấp riêng' })
  const [a] = await sys.select().from(schema.machineAgent).where(and(eq(schema.machineAgent.computerId, input.computerId), eq(schema.machineAgent.agent, input.agent)))
  if (!measured(input.agent) || !a?.found || a.policyBlocks || !a.accountType || !a.models.includes(input.model)) throw new ORPCError('BAD_REQUEST', { message: 'Model này không dùng được trên máy đó' })
  await sys.transaction(async (tx) => {
    await tx.delete(schema.botModel).where(eq(schema.botModel.botId, b.id))
    await tx.update(schema.bot).set({ engine: 'agent', agent: input.agent, agentComputerId: input.computerId, agentModel: input.model, modelProvider: null, modelId: null }).where(eq(schema.bot.id, b.id))
    // Đổi máy hay đổi CLI thì phiên cũ không nối lại được.
    if (b.agentComputerId !== input.computerId || b.agent !== input.agent) await tx.delete(schema.botAgentSession).where(eq(schema.botAgentSession.botId, b.id))
  })
  await versioned(context, b.id)
}

/** Thu hồi máy: bỏ dòng dò và trả các bot đang chạy CLI trên máy đó về chưa có model. */
export async function forgetMachine(tx: Pick<AppDeps['systemDb'], 'delete' | 'update'>, computerId: string) {
  await tx.delete(schema.machineAgent).where(eq(schema.machineAgent.computerId, computerId))
  await tx.update(schema.bot).set(BACK_TO_RUNNER).where(eq(schema.bot.agentComputerId, computerId))
}
