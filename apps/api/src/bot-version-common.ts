// Phần dùng chung của RPC phiên bản, nháp, câu thử (NC16): quyền, đổi lỗi, nhãn.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray, ne } from 'drizzle-orm'
import { z } from 'zod'
import { BotApplyError, credentialsForSpace, DraftError, ImproveError, RatingError, readSkill, schema, TableError, TestCaseError, WorkflowError, withTenant, type Tx } from '@aris/db'
import type { BotSpec, PermissionRow } from '@aris/contracts'
import { botOf, fromRuntime } from './approvals.ts'
import type { AppDeps } from './app.ts'
import { RuntimeError } from './runtime-client.ts'

export type VCtx = Parameters<typeof botOf>[0] & { deps: AppDeps; role: 'owner' | 'admin' | 'member' }
export const log = (what: string) => (e: unknown) => console.error(`[phiên bản bot] ${what}:`, (e as Error).message)

/** Bot qua RLS + quyền; ghi cần control. */
export async function botFor(context: VCtx, botId: string, o: { write?: boolean } = {}) {
  const a = await botOf(context, botId)
  if (o.write && !a.control) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space' })
  return a
}

/** Mã lỗi chưa biết: ghi log, trả lỗi chung (không lộ chi tiết). */
function internal(e: Error): ORPCError<'INTERNAL_SERVER_ERROR', undefined> {
  console.error('[phiên bản bot] mã lỗi chưa biết:', e.name, (e as { code?: unknown }).code, e.message)
  return new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Có lỗi, anh thử lại sau.' })
}

/** Lỗi của db hay runtime thành lỗi RPC có lời nhắn tiếng Việt. */
export function rpcFail(e: unknown): never {
  if (e instanceof ORPCError) throw e
  if (e instanceof BotApplyError) {
    if (e.code === 'CONFLICT') throw new ORPCError('CONFLICT', { message: e.message })
    if (e.code === 'WIDEN_NOT_ACCEPTED') throw new ORPCError('BAD_REQUEST', { message: e.message, data: { code: 'WIDEN_NOT_ACCEPTED' } })
    if (e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: e.message })
    throw internal(e)
  }
  if (e instanceof DraftError) {
    if (e.code === 'DRAFT_EXISTS') throw new ORPCError('CONFLICT', { message: e.message, data: { code: e.code } })
    if (e.code === 'NOT_FOUND' || e.code === 'NO_DRAFT') throw new ORPCError('NOT_FOUND', { message: e.message, data: { code: e.code } })
    throw internal(e)
  }
  if (e instanceof TestCaseError) {
    if (e.code === 'LIMIT') throw new ORPCError('BAD_REQUEST', { message: 'Tối đa 30 câu thử mỗi bot' })
    if (e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: e.message })
    if (e.code === 'NO_DRAFT') throw new ORPCError('NOT_FOUND', { message: e.message, data: { code: 'NO_DRAFT' } })
    if (e.code === 'INVALID') throw new ORPCError('BAD_REQUEST', { message: e.message })
    throw internal(e)
  }
  if (e instanceof ImproveError) {
    if (e.code === 'OPEN_EXISTS') throw new ORPCError('CONFLICT', { message: e.message, data: { code: 'OPEN_EXISTS' } })
    if (e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: e.message })
    if (e.code === 'LIMIT') throw new ORPCError('BAD_REQUEST', { message: 'Đã thử đủ 3 lần', data: { code: 'LIMIT' } })
    throw new ORPCError('BAD_REQUEST', { message: e.message, data: { code: 'BAD_STATE' } })
  }
  if (e instanceof RatingError) {
    if (e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: e.message })
    throw new ORPCError('BAD_REQUEST', { message: e.message })
  }
  if (e instanceof TableError) {
    const data = { code: e.code, ...(e.data ?? {}) }
    if (e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: e.message })
    if (e.code === 'CONFLICT') throw new ORPCError('CONFLICT', { message: e.message, data })
    throw new ORPCError('BAD_REQUEST', { message: e.message, data })
  }
  if (e instanceof WorkflowError) {
    if (e.code === 'NOT_FOUND') throw new ORPCError('NOT_FOUND', { message: e.message })
    if (e.code === 'STALE' || e.code === 'CONFLICT') throw new ORPCError('CONFLICT', { message: e.message, data: { ...(e.data ?? {}), code: e.code } })
    if (e.code === 'FORBIDDEN') throw new ORPCError('FORBIDDEN', { message: e.message })
    throw new ORPCError('BAD_REQUEST', { message: e.message, data: { code: e.code, ...(e.data ?? {}) } })
  }
  if (e instanceof z.ZodError) throw new ORPCError('BAD_REQUEST', { message: e.issues[0]?.message ?? 'Dữ liệu không hợp lệ' })
  if (e instanceof RuntimeError) fromRuntime(e)
  throw e
}

/** Nhãn model, kết nối, máy cho văn bản so sánh và bảng quyền. */
export async function labelsFor(context: VCtx, bot: { orgId: string; spaceId: string }, specs: BotSpec[]) {
  const sys = context.deps.systemDb
  const creds = await credentialsForSpace(sys, bot.orgId, bot.spaceId)
  const conns = new Map(specs.flatMap((s) => s.connections.map((c) => [c.connectionId, c.label] as const)))
  const compIds = [...new Set(specs.flatMap((s) => (s.computerId ? [s.computerId] : [])))]
  const comps = compIds.length ? await sys.select({ id: schema.computer.id }).from(schema.computer).where(inArray(schema.computer.id, compIds)) : []
  return {
    modelLabel: (credentialId: string, modelId: string) => {
      const c = creds.find((x) => x.id === credentialId)
      return c ? `${modelId} · ${c.label}` : `${modelId} · (khoá đã xoá)`
    },
    connection: (id: string): string => conns.get(id) ?? 'Kết nối đã gỡ',
    computer: (id: string | null) => (id ? (comps.some((c) => c.id === id) ? `Máy ${id.slice(0, 6)}` : 'Máy đã xoá') : 'Team'),
  }
}

export type { PermissionRow }

/** Skill trong spec đang gắn với bot khác (để cảnh báo khi quay về sửa nội dung skill dùng chung). */
export async function sharedSkillsOf(context: VCtx, botId: string, skills: BotSpec['skills']) {
  const sys = context.deps.systemDb
  const out: Array<{ skillId: string; name: string; otherBots: string[] }> = []
  for (const s of skills) {
    const others = await sys.select({ name: schema.bot.name }).from(schema.skillBot).innerJoin(schema.bot, eq(schema.bot.id, schema.skillBot.botId)).where(and(eq(schema.skillBot.skillId, s.skillId), ne(schema.skillBot.botId, botId)))
    if (others.length) out.push({ skillId: s.skillId, name: s.name, otherBots: others.map((o) => o.name) })
  }
  return out
}

/** Chữ ghi người tạo bản: user:<id> → tên người, bot:<id> → tên bot, còn lại là hệ thống. */
export async function whoMap(context: VCtx, spaceId: string, bys: string[]) {
  const sys = context.deps.systemDb
  const userIds = [...new Set(bys.filter((b) => b.startsWith('user:')).map((b) => b.slice(5)))]
  const botIds = [...new Set(bys.filter((b) => b.startsWith('bot:')).map((b) => b.slice(4)))]
  const users = userIds.length ? await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, userIds)) : []
  const bots = botIds.length ? await sys.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(and(inArray(schema.bot.id, botIds), eq(schema.bot.spaceId, spaceId))) : []
  return (by: string): { kind: 'user' | 'bot' | 'system'; name: string; me: boolean } => {
    if (by.startsWith('user:')) return { kind: 'user', name: users.find((u) => u.id === by.slice(5))?.name ?? 'Người dùng', me: by.slice(5) === context.user.id }
    if (by.startsWith('bot:')) return { kind: 'bot', name: bots.find((b) => b.id === by.slice(4))?.name ?? 'Bot đã xoá', me: false }
    return { kind: 'system', name: 'aris', me: false }
  }
}

/** Thẻ phải nằm trong thread của bot này. */
export async function cardOfBot(context: VCtx, botId: string, messageId: string): Promise<void> {
  const rows = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select({ id: schema.message.id }).from(schema.message)
    .innerJoin(schema.thread, eq(schema.thread.id, schema.message.threadId)).where(and(eq(schema.message.id, messageId), eq(schema.thread.botId, botId))))
  if (!rows.length) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy thẻ' })
}

export const HIDDEN_SKILL = '(skill riêng của người khác)'

/** Chữ tự do không được mang giá trị bí mật: hỏi runtime (nơi có bộ che bí mật của space). Lỗi hay trả lời lạ coi như không an toàn. */
export async function secretOk(context: VCtx, botId: string, values: string[]): Promise<boolean> {
  if (!values.length) return true
  const r = await context.deps.runtime.internal<{ ok?: boolean } | undefined>('bots/check-secret', { botId, values }).catch(rpcFail)
  return r?.ok === true
}

/** Nội dung skill mà người gọi không thấy (RLS giấu skill riêng của người khác) được thay bằng một dòng; nguồn chuẩn là systemDb nên phải che ở đây. */
export async function maskHiddenBodies<T extends { name: string; description: string; body: string }>(context: VCtx, bodies: Record<string, T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {}
  for (const [id, b] of Object.entries(bodies)) {
    const seen = await withTenant(context.deps.appDb, context.tenant, (tx) => readSkill(tx as Tx, context.deps.env.masterKey, { id }))
    out[id] = seen ? b : { ...b, body: HIDDEN_SKILL }
  }
  return out
}
