import { and, asc, desc, eq, gt, lte, max } from 'drizzle-orm'
import { botNameTaken, lockBotNames } from './bot-names.ts'
import { type ChainEntry, restAfterHeadChange, writeRest } from './bot-models.ts'
import { open, seal, unwrapSpaceKey } from './crypto.ts'
import { bot, botModel, botRevision, spaceKey } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const BOT_REVISION_KEEP = 50
/** Chỉ các trường này: bot không tự nới quyền qua đường đổi cài đặt. */
const FIELDS = ['name', 'mascot', 'model', 'instructions', 'description'] as const
export type BotField = typeof FIELDS[number]
/** model dạng '<credential>/<model>'; chuỗi rỗng là chưa chọn. */
export type BotChanges = Partial<Record<BotField, string>>
export interface BotRevisionInfo {
  id: string; revision: number; field: BotField; before: string; after: string; by: string
  runId: string | null; undoOf: string | null; createdAt: Date
}
export class BotRevisionError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'INVALID', message: string) { super(message) }
}

type BotRow = typeof bot.$inferSelect
const aad = (id: string, side: 'before' | 'after', spaceId: string) => `bot_revision:${id}:${side}:${spaceId}`

function fieldValue(b: BotRow, field: BotField): string {
  if (field === 'model') return b.modelProvider && b.modelId ? `${b.modelProvider}/${b.modelId}` : ''
  return b[field]
}

function patchOf(field: BotField, value: string): Partial<BotRow> {
  if (field !== 'model') return { [field]: value }
  if (!value) return { modelProvider: null, modelId: null }
  const at = value.indexOf('/')
  if (at <= 0 || at === value.length - 1) throw new BotRevisionError('INVALID', 'model phải có dạng <credential>/<model>')
  return { modelProvider: value.slice(0, at), modelId: value.slice(at + 1) }
}

/** Đổi model đầu thì chuỗi dự phòng đi theo (model mới đã có trong chuỗi thì đổi chỗ); gọi trước khi ghi cột model của bot. */
export async function moveChainHead(tx: Tx, b: BotRow, patch: Partial<BotRow>): Promise<void> {
  const entry = (credentialId: string | null | undefined, modelId: string | null | undefined): ChainEntry | null => credentialId && modelId ? { credentialId, modelId } : null
  const rows = await tx.select().from(botModel).where(eq(botModel.botId, b.id)).orderBy(asc(botModel.position))
  const rest = rows.map(({ credentialId, modelId }) => ({ credentialId, modelId }))
  const next = restAfterHeadChange(rest, entry(b.modelProvider, b.modelId), entry(patch.modelProvider, patch.modelId))
  if (next !== rest) await writeRest(tx, b.id, b.orgId, next)
}

/** Khoá dòng bot để số revision không trùng khi đổi cùng lúc. */
async function lockBot(tx: Tx, botId: string): Promise<BotRow> {
  const [b] = await tx.select().from(bot).where(eq(bot.id, botId)).for('update')
  if (!b) throw new BotRevisionError('NOT_FOUND', 'không tìm thấy bot')
  return b
}

async function keyOf(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

async function nextRevision(tx: Tx, botId: string): Promise<number> {
  const [r] = await tx.select({ n: max(botRevision.revision) }).from(botRevision).where(eq(botRevision.botId, botId))
  return (r?.n ?? 0) + 1
}

function revisionRow(key: Buffer, b: BotRow, p: { revision: number; field: BotField; before: string; after: string; by: string; runId?: string; undoOf?: string }): typeof botRevision.$inferInsert {
  const id = crypto.randomUUID()
  return {
    id, orgId: b.orgId, spaceId: b.spaceId, botId: b.id, revision: p.revision, field: p.field, by: p.by, runId: p.runId ?? null, undoOf: p.undoOf ?? null,
    before: seal(key, p.before, aad(id, 'before', b.spaceId)), after: seal(key, p.after, aad(id, 'after', b.spaceId)),
  }
}

const prune = (tx: Tx, botId: string, latest: number) =>
  tx.delete(botRevision).where(and(eq(botRevision.botId, botId), lte(botRevision.revision, latest - BOT_REVISION_KEEP)))

/** Mỗi trường đổi thật sự là một revision; bot và revision ghi trong cùng transaction của tx. */
export async function applyBotChange(tx: Tx, master: Buffer, p: { botId: string; changes: BotChanges; by: string; runId?: string }): Promise<{ revisionIds: string[] }> {
  for (const k of Object.keys(p.changes)) if (!FIELDS.includes(k as BotField)) throw new BotRevisionError('INVALID', `không đổi được trường ${k}`)
  const b = await lockBot(tx, p.botId)
  const key = await keyOf(tx, master, b.spaceId)
  let revision = await nextRevision(tx, b.id)
  let patch: Partial<BotRow> = {}
  const rows: Array<typeof botRevision.$inferInsert> = []
  for (const field of FIELDS) {
    const after = p.changes[field]
    if (after === undefined) continue
    const before = fieldValue(b, field)
    if (after === before) continue
    patch = { ...patch, ...patchOf(field, after) }
    rows.push(revisionRow(key, b, { revision: revision++, field, before, after, by: p.by, runId: p.runId }))
  }
  if (!rows.length) return { revisionIds: [] }
  if ('modelProvider' in patch) await moveChainHead(tx, b, patch)
  await tx.update(bot).set(patch).where(eq(bot.id, b.id))
  await tx.insert(botRevision).values(rows)
  await prune(tx, b.id, revision - 1)
  return { revisionIds: rows.map((r) => r.id!) }
}

/** Trả trường về giá trị trước revision này bằng một revision mới; trường đã đổi tiếp thì không ghi đè. */
export async function undoBotChange(tx: Tx, master: Buffer, p: { revisionId: string; by: string }): Promise<{ ok: true; revisionId: string } | { ok: false; reason: 'NEWER_CHANGE' }> {
  const [r] = await tx.select().from(botRevision).where(eq(botRevision.id, p.revisionId))
  if (!r) throw new BotRevisionError('NOT_FOUND', 'không tìm thấy bản ghi')
  // Cùng thứ tự với chỗ đặt tên khác: khoá tên trước, khoá dòng bot sau.
  if (r.field === 'name') await lockBotNames(tx, r.spaceId)
  const b = await lockBot(tx, r.botId)
  const field = r.field as BotField
  const [newer] = await tx.select({ id: botRevision.id }).from(botRevision)
    .where(and(eq(botRevision.botId, r.botId), eq(botRevision.field, r.field), gt(botRevision.revision, r.revision))).limit(1)
  if (newer) return { ok: false, reason: 'NEWER_CHANGE' }
  const key = await keyOf(tx, master, b.spaceId)
  const before = open(key, r.before, aad(r.id, 'before', r.spaceId))
  const after = open(key, r.after, aad(r.id, 'after', r.spaceId))
  // Sửa thẳng ở màn bot không có revision nên phải so cả giá trị hiện tại.
  if (fieldValue(b, field) !== after) return { ok: false, reason: 'NEWER_CHANGE' }
  if (field === 'name' && await botNameTaken(tx, { spaceId: b.spaceId, name: before, exceptId: b.id })) throw new BotRevisionError('INVALID', `Tên "${before}" trùng một bot khác đang dùng nên không hoàn tác được.`)
  const revision = await nextRevision(tx, b.id)
  const row = revisionRow(key, b, { revision, field, before: after, after: before, by: p.by, undoOf: r.id })
  const patch = patchOf(field, before)
  if (field === 'model') await moveChainHead(tx, b, patch)
  await tx.update(bot).set(patch).where(eq(bot.id, b.id))
  await tx.insert(botRevision).values(row)
  await prune(tx, b.id, revision)
  return { ok: true, revisionId: row.id! }
}

export async function listBotRevisions(tx: Tx, master: Buffer, p: { botId: string; field?: BotField; limit: number }): Promise<BotRevisionInfo[]> {
  const rows = await tx.select().from(botRevision)
    .where(and(eq(botRevision.botId, p.botId), p.field ? eq(botRevision.field, p.field) : undefined))
    .orderBy(desc(botRevision.revision)).limit(Math.min(Math.max(p.limit, 1), BOT_REVISION_KEEP))
  if (!rows.length) return []
  const key = await keyOf(tx, master, rows[0]!.spaceId)
  return rows.map((r) => ({
    id: r.id, revision: r.revision, field: r.field as BotField, by: r.by, runId: r.runId, undoOf: r.undoOf, createdAt: r.createdAt,
    before: open(key, r.before, aad(r.id, 'before', r.spaceId)), after: open(key, r.after, aad(r.id, 'after', r.spaceId)),
  }))
}

/** Số revision mới nhất của trường chỉ dẫn; 0 nếu chưa từng đổi. */
export async function instructionsVersion(tx: Tx, botId: string): Promise<number> {
  const [r] = await tx.select({ n: max(botRevision.revision) }).from(botRevision).where(and(eq(botRevision.botId, botId), eq(botRevision.field, 'instructions')))
  return r?.n ?? 0
}
