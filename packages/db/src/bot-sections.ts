import { and, eq, sql } from 'drizzle-orm'
import { botSection } from './schema/app.ts'
import type { Tx } from './tenant.ts'

const NAME_MAX = 40
export class SectionError extends Error {
  constructor(readonly code: 'INVALID' | 'NOT_FOUND' | 'DUPLICATE', message: string) { super(message) }
}
function clean(raw: string) {
  const name = raw.replace(/\s+/g, ' ').trim()
  if (!name) throw new SectionError('INVALID', 'tên section không được rỗng')
  if (name.length > NAME_MAX) throw new SectionError('INVALID', `tên section tối đa ${NAME_MAX} ký tự`)
  return name
}
const byName = (tx: Tx, spaceId: string, name: string) => tx.select().from(botSection).where(and(eq(botSection.spaceId, spaceId), sql`lower(${botSection.name}) = lower(${name})`))

export async function createSection(tx: Tx, p: { spaceId: string; orgId: string; name: string }) {
  const name = clean(p.name)
  if ((await byName(tx, p.spaceId, name)).length) throw new SectionError('DUPLICATE', `đã có section "${name}"`)
  const [row] = await tx.insert(botSection).values({ orgId: p.orgId, spaceId: p.spaceId, name }).returning()
  return row!
}
/** Dùng lại section cùng tên (không phân biệt hoa thường), chưa có thì tạo. */
export async function ensureSection(tx: Tx, p: { spaceId: string; orgId: string; name: string }) {
  const [hit] = await byName(tx, p.spaceId, clean(p.name))
  return hit ?? createSection(tx, p)
}
export async function renameSection(tx: Tx, p: { id: string; name: string }) {
  const name = clean(p.name)
  const [cur] = await tx.select().from(botSection).where(eq(botSection.id, p.id))
  if (!cur) throw new SectionError('NOT_FOUND', 'không có section')
  const [dup] = await byName(tx, cur.spaceId, name)
  if (dup && dup.id !== p.id) throw new SectionError('DUPLICATE', `đã có section "${name}"`)
  const [row] = await tx.update(botSection).set({ name }).where(eq(botSection.id, p.id)).returning()
  return row!
}
/** Bot trong section tự về "chưa xếp" nhờ FK set null. */
export async function deleteSection(tx: Tx, id: string) { await tx.delete(botSection).where(eq(botSection.id, id)) }
