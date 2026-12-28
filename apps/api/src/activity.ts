import { ORPCError } from '@orpc/server'
import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm'
import { ActivityError, applyBotChange, canRestoreFile, canTrashFile, isAdminRole, listTrash, listActivity, listBotFiles, listBotRevisions, listFolderFiles, schema, withTenant, type ActivityStatus, type BotField, type Tx } from '@aris/db'
import { botOf, fromRuntime } from './approvals.ts'
import type { AppDeps } from './app.ts'
import { versioned } from './bot-versions.ts'

type Ctx = Parameters<typeof botOf>[0] & { deps: AppDeps; role: Parameters<typeof isAdminRole>[0] }
const invalid = (e: unknown): never => {
  if (e instanceof ActivityError) throw new ORPCError('BAD_REQUEST', { message: e.message })
  throw e
}

const WAITING: ActivityStatus[] = ['needs_input', 'needs_takeover']

/** Không lọc trạng thái thì lượt đang chờ người lên đầu trang đầu và không lặp lại ở các trang sau. */
async function page(tx: Tx, master: Buffer, input: Parameters<typeof listActivity>[2]) {
  if (input.status) return listActivity(tx, master, input)
  const waiting = []
  for (const status of WAITING) waiting.push(...(await listActivity(tx, master, { ...input, status, cursor: undefined, limit: 100 })).items)
  waiting.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  const seen = new Set(waiting.map((w) => w.runId))
  const rest = await listActivity(tx, master, input)
  const items = rest.items.filter((i) => !seen.has(i.runId))
  return { items: input.cursor ? items : [...waiting, ...items], ...(rest.next ? { next: rest.next } : {}) }
}

export async function activityList(context: Ctx, input: { botId: string; status?: ActivityStatus; trigger?: string; from?: Date; to?: Date; text?: string; cursor?: string; limit?: number }) {
  // Quản trị space thấy mọi lượt; người khác thấy lượt ở thread riêng của mình và lượt ở thread nhóm.
  const { admin } = await botOf(context, input.botId)
  return withTenant(context.deps.appDb, context.tenant, (tx) => page(tx, context.deps.env.masterKey, { ...input, limit: input.limit ?? 30, userId: admin ? undefined : context.user.id })).catch(invalid)
}

export async function filesList(context: Ctx, input: { botId: string; text?: string; from?: Date; folder?: 'guest-docs'; cursor?: string; limit?: number }) {
  await botOf(context, input.botId)
  if (input.folder) {
    const items = await withTenant(context.deps.appDb, context.tenant, (tx) => listFolderFiles(tx, { botId: input.botId, folder: input.folder! }))
    return { items, total: items.length }
  }
  return withTenant(context.deps.appDb, context.tenant, (tx) => listBotFiles(tx, { ...input, limit: input.limit ?? 30 })).catch(invalid)
}

export async function filesTrash(context: Ctx, input: { botId: string }) {
  const { bot } = await botOf(context, input.botId)
  const manager = bot.ownerId === context.user.id || isAdminRole(context.role)
  return { items: await withTenant(context.deps.appDb, context.tenant, (tx) => listTrash(tx, { botId: input.botId, userId: context.user.id, manager })) }
}

export async function fileStates(context: Ctx, input: { ids: string[] }) {
  const f = schema.file
  const rows = input.ids.length ? await withTenant(context.deps.appDb, context.tenant, (tx) => tx
    .select({ id: f.id, folder: f.folder, createdBy: f.createdBy, deletedBy: f.deletedBy, deletedAt: f.deletedAt, ownerId: schema.bot.ownerId })
    .from(f).leftJoin(schema.bot, eq(schema.bot.id, f.botId)).where(and(inArray(f.id, input.ids), eq(f.ready, true), or(isNull(f.folder), ne(f.folder, 'guest-uploads'))))) : []
  const byId = new Map(rows.map((r) => [r.id, r]))
  return input.ids.map((id) => {
    const r = byId.get(id)
    if (!r) return { id, state: 'gone' as const, canDelete: false, canRestore: false }
    const manager = r.ownerId === context.user.id || isAdminRole(context.role)
    // Không gắn bot (tệp ô bảng) thì không xoá được ở đây.
    return r.deletedAt
      ? { id, state: 'trashed' as const, canDelete: false, canRestore: !!r.ownerId && canRestoreFile(r, context.user.id, manager) }
      : { id, state: 'ok' as const, canDelete: !!r.ownerId && canTrashFile(r, context.user.id, manager), canRestore: false }
  })
}

export async function botRevisions(context: Ctx, input: { botId: string; field?: BotField; limit?: number }) {
  const { bot } = await botOf(context, input.botId)
  const rows = await withTenant(context.deps.appDb, context.tenant, (tx) => listBotRevisions(tx, context.deps.env.masterKey, { botId: input.botId, field: input.field, limit: input.limit ?? 50 }))
  const userIds = [...new Set(rows.filter((r) => r.by.startsWith('user:')).map((r) => r.by.slice(5)))]
  const users = userIds.length ? await context.deps.systemDb.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, userIds)) : []
  const nameOf = new Map(users.map((u) => [u.id, u.name]))
  // Bot cha cũng ghi revision lên bot con: tên phải là của bot đã đổi, gồm cả bot đã lưu trữ.
  const botIds = [...new Set(rows.filter((r) => r.by.startsWith('bot:')).map((r) => r.by.slice(4)))]
  const botRows = botIds.length ? await context.deps.systemDb.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot).where(and(inArray(schema.bot.id, botIds), eq(schema.bot.spaceId, bot.spaceId))) : []
  const botName = new Map(botRows.map((b) => [b.id, b.name]))
  return rows.map(({ by, runId: _runId, ...r }) => {
    const uid = by.startsWith('user:') ? by.slice(5) : null
    return { ...r, by: uid ? { kind: 'user' as const, name: nameOf.get(uid) ?? 'Người dùng', me: uid === context.user.id } : { kind: 'bot' as const, name: botName.get(by.slice(4)) ?? 'Bot đã xoá', me: false } }
  })
}

/** Bấm Hoàn tác trên thẻ. Thẻ phải thuộc thread của bot; runtime kiểm lại quyền theo bot thật của thẻ. */
export async function botUndo(context: Ctx, input: { botId: string; messageId: string }) {
  const a = await botOf(context, input.botId)
  if (!a.control) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để hoàn tác' })
  const [m] = await withTenant(context.deps.appDb, context.tenant, (tx) => tx.select({ id: schema.message.id }).from(schema.message)
    .innerJoin(schema.thread, eq(schema.thread.id, schema.message.threadId))
    .where(and(eq(schema.message.id, input.messageId), eq(schema.thread.botId, input.botId))))
  if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy thẻ' })
  const r = await context.deps.runtime.internal<{ ok: boolean; reason?: 'NEWER_CHANGE' }>('bots/undo', { messageId: input.messageId, userId: context.user.id }).catch(fromRuntime)
  return r.ok ? { ok: true } : { ok: false, reason: 'NEWER_CHANGE' as const }
}

/** Khôi phục tạo một revision mới, không xoá lịch sử. Chỉ instructions: tên hay model cũ có thể không còn hợp lệ. */
export async function botRestore(context: Ctx, input: { botId: string; revisionId: string; side?: 'before' | 'after' }) {
  const a = await botOf(context, input.botId)
  if (!a.control) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để khôi phục' })
  await withTenant(context.deps.appDb, context.tenant, async (tx) => {
    const revs = await listBotRevisions(tx, context.deps.env.masterKey, { botId: input.botId, field: 'instructions', limit: 50 })
    const r = revs.find((x) => x.id === input.revisionId)
    if (!r) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bản này' })
    await applyBotChange(tx, context.deps.env.masterKey, { botId: input.botId, changes: { instructions: input.side === 'before' ? r.before : r.after }, by: `user:${context.user.id}` })
  })
  await versioned(context, input.botId)
  await context.deps.runtime.botUpdated(input.botId)
  return { ok: true as const }
}
