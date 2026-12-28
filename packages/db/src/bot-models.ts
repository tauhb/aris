import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import type { Db } from './client.ts'
import { credentialsForSpace } from './credential-scope.ts'
import { bot, botModel } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const CHAIN_MAX = 5
export type ChainEntry = { credentialId: string | null; modelId: string }
const same = (a: ChainEntry, b: ChainEntry) => a.credentialId === b.credentialId && a.modelId === b.modelId

/** Chuỗi model của bot: model đầu ở cột bot, các model sau theo position; bỏ trùng, tối đa CHAIN_MAX. */
export function chainOf(b: { modelProvider: string | null; modelId: string | null }, rows: Array<{ position: number; credentialId: string | null; modelId: string }>): ChainEntry[] {
  const head = b.modelProvider && b.modelId ? [{ credentialId: b.modelProvider, modelId: b.modelId }] : []
  const rest = [...rows].sort((x, y) => x.position - y.position).map(({ credentialId, modelId }) => ({ credentialId, modelId }))
  const out: ChainEntry[] = []
  for (const e of [...head, ...rest]) if (!out.some((o) => same(o, e))) out.push(e)
  return out.slice(0, CHAIN_MAX)
}

export async function readChain(db: Pick<Db, 'select'>, botId: string): Promise<ChainEntry[]> {
  const [b] = await db.select().from(bot).where(eq(bot.id, botId))
  if (!b) return []
  return chainOf(b, await db.select().from(botModel).where(eq(botModel.botId, botId)).orderBy(asc(botModel.position)))
}

/** Chuỗi chỉ gồm model còn dùng được cho space của bot, đúng thứ tự, dạng `<credentialId>/<model>`. */
export async function usableChain(db: Pick<Db, 'select'>, b: { id: string; orgId: string; spaceId: string; modelProvider: string | null; modelId: string | null }): Promise<string[]> {
  const creds = await credentialsForSpace(db, b.orgId, b.spaceId)
  return (await readChain(db, b.id))
    .filter((e) => creds.find((c) => c.id === e.credentialId)?.models.includes(e.modelId))
    .map((e) => `${e.credentialId}/${e.modelId}`)
}

/** usableChain cho nhiều bot (danh sách nhóm): một câu đọc chuỗi model, nhà cung cấp đọc một lần mỗi space. Bot không có trong Map thì chưa có model nào. */
export async function usableChains(db: Pick<Db, 'select'>, bots: Array<{ id: string; orgId: string; spaceId: string; modelProvider: string | null; modelId: string | null }>): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (!bots.length) return out
  const rows = await db.select().from(botModel).where(inArray(botModel.botId, bots.map((b) => b.id))).orderBy(asc(botModel.position))
  const credsOf = new Map<string, Awaited<ReturnType<typeof credentialsForSpace>>>()
  for (const b of bots) {
    const k = `${b.orgId}:${b.spaceId}`
    let creds = credsOf.get(k)
    if (!creds) { creds = await credentialsForSpace(db, b.orgId, b.spaceId); credsOf.set(k, creds) }
    const have = creds
    out.set(b.id, chainOf(b, rows.filter((r) => r.botId === b.id))
      .filter((e) => have.find((c) => c.id === e.credentialId)?.models.includes(e.modelId))
      .map((e) => `${e.credentialId}/${e.modelId}`))
  }
  return out
}

/** Thay các model dự phòng (từ position 1); model đầu không đụng tới. */
export async function writeRest(tx: Tx, botId: string, orgId: string, rest: ChainEntry[]): Promise<void> {
  await tx.delete(botModel).where(eq(botModel.botId, botId))
  if (rest.length) await tx.insert(botModel).values(rest.map((e, i) => ({ botId, orgId, position: i + 1, ...e })))
}

/** Model mới đã có trong chuỗi thì đổi chỗ với model đầu; chưa có thì thay model đầu, dự phòng giữ nguyên. Bot chưa có model đầu mà đủ CHAIN_MAX dòng thì bỏ dòng cuối. */
export function restAfterHeadChange(rest: ChainEntry[], oldHead: ChainEntry | null, newHead: ChainEntry | null): ChainEntry[] {
  if (!newHead) return rest
  if (!rest.some((e) => same(e, newHead))) return rest.length < CHAIN_MAX ? rest : rest.slice(0, CHAIN_MAX - 1)
  const without = rest.filter((e) => !same(e, newHead))
  return oldHead ? [oldHead, ...without] : without
}

/**
 * Bot chưa lưu trữ có trong chuỗi một model sắp bỏ khỏi nhà cung cấp. Chuỗi giữ nguyên: model đã bỏ thành không khả dụng, thêm lại là chạy tiếp.
 * runsOn: model bot chạy sau khi bỏ, null là không còn model nào.
 */
export async function botsUsingModels(db: Pick<Db, 'select'>, cred: { id: string; orgId: string }, removed: string[]): Promise<Array<{ bot: typeof bot.$inferSelect; runsOn: string | null }>> {
  if (!removed.length) return []
  const held = await db.select({ botId: botModel.botId }).from(botModel).where(and(eq(botModel.credentialId, cred.id), inArray(botModel.modelId, removed)))
  const bots = await db.select().from(bot).where(and(eq(bot.orgId, cred.orgId), isNull(bot.archivedAt),
    or(and(eq(bot.modelProvider, cred.id), inArray(bot.modelId, removed)), inArray(bot.id, held.map((r) => r.botId))))).orderBy(asc(bot.id))
  const gone = new Set(removed.map((m) => `${cred.id}/${m}`))
  const chains = await usableChains(db, bots)
  return bots.map((b) => {
    const next = chains.get(b.id)?.find((ref) => !gone.has(ref))
    return { bot: b, runsOn: next ? next.slice(next.indexOf('/') + 1) : null }
  })
}

/**
 * Nhà cung cấp sắp bị xoá: mọi bot có nó trong chuỗi, kể cả bot đã lưu trữ.
 * Model đầu thuộc nhà cung cấp này thì đưa model dùng được kế tiếp lên đầu; không có thì dòng còn khoá đầu tiên (đang tắt cũng được), để cột model đầu trống chỉ khi không dòng nào còn khoá.
 * Model đầu cũ luôn ở lại thành một dòng, sau khi xoá thành "Không khả dụng" (khoá ngoại về null). Trả về model mỗi bot chạy tiếp, null là chưa dùng được model nào.
 */
export async function detachCredential(tx: Tx, cred: { id: string; orgId: string }): Promise<Array<{ bot: typeof bot.$inferSelect; runsOn: string | null }>> {
  const held = await tx.select({ botId: botModel.botId }).from(botModel).where(eq(botModel.credentialId, cred.id))
  const bots = await tx.select().from(bot).where(and(eq(bot.orgId, cred.orgId), or(eq(bot.modelProvider, cred.id), inArray(bot.id, held.map((r) => r.botId))))).orderBy(asc(bot.id)).for('update')
  const out = []
  for (const b of bots) {
    const creds = (await credentialsForSpace(tx, b.orgId, b.spaceId)).filter((c) => c.id !== cred.id)
    const usable = (e: ChainEntry) => !!creds.find((c) => c.id === e.credentialId)?.models.includes(e.modelId)
    const rows = await tx.select().from(botModel).where(eq(botModel.botId, b.id)).orderBy(asc(botModel.position))
    const rest = rows.map(({ credentialId, modelId }) => ({ credentialId, modelId }))
    const chain = chainOf(b, rows)
    const next = chain.find(usable) ?? null
    if (b.modelProvider === cred.id) {
      const keep = next ?? chain.find((e) => e.credentialId !== null && e.credentialId !== cred.id) ?? null
      await tx.update(bot).set({ modelProvider: keep?.credentialId ?? null, modelId: keep?.modelId ?? null }).where(eq(bot.id, b.id))
      const gone = b.modelId ? [{ credentialId: cred.id, modelId: b.modelId }] : []
      await writeRest(tx, b.id, b.orgId, [...gone, ...rest.filter((e) => !(keep && same(e, keep)))].slice(0, keep ? CHAIN_MAX - 1 : CHAIN_MAX))
    }
    out.push({ bot: b, runsOn: next?.modelId ?? null })
  }
  return out
}
