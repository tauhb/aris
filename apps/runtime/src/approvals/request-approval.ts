/** `request_approval` (GĐ 3 đợt 2): bot xin người quyết một việc không gắn với tool nào. */
import { and, eq, inArray } from 'drizzle-orm'
import { schema, type Tx } from '@aris/db'
import { HandError } from '../computers/hub.ts'

export const REQUEST_APPROVAL_TOOL = 'request_approval'
export const REQUEST_APPROVAL_LIMITS = { title: 200, detail: 4000, approvers: 5, note: 2000, perRun: 5 } as const
export const TOO_MANY = `Lượt này đã xin duyệt ${REQUEST_APPROVAL_LIMITS.perRun} việc: gộp các việc còn lại hoặc chờ người trả lời.`

/** Ký tự điều khiển (trừ xuống dòng, tab), đổi hướng chữ và ký tự ẩn: người duyệt phải đọc đúng thứ mình duyệt. */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u2028\u2029\u3164\u115f\u1160\uffa0\u2800\u034f\u{e0000}-\u{e007f}]/u

const bad = (m: string) => new HandError('BAD_PARAMS', m)

export function parseRequest(args: unknown): { title: string; detail: string; approvers: string[] } {
  const a = (args ?? {}) as Record<string, unknown>
  const text = (v: unknown, name: string, max: number): string => {
    if (typeof v !== 'string' || !v.trim()) throw bad(`thiếu ${name}`)
    const s = v.trim()
    if (s.length > max) throw bad(`${name} dài quá ${max} ký tự: rút gọn lại`)
    if (HIDDEN.test(s)) throw bad(`${name} có ký tự điều khiển hoặc ký tự ẩn`)
    return s
  }
  const title = text(a.title, 'title', REQUEST_APPROVAL_LIMITS.title)
  if (title.includes('\n')) throw bad('title chỉ một dòng')
  const detail = text(a.detail, 'detail', REQUEST_APPROVAL_LIMITS.detail)
  if (a.approvers === undefined) return { title, detail, approvers: [] }
  if (!Array.isArray(a.approvers) || !a.approvers.length || a.approvers.length > REQUEST_APPROVAL_LIMITS.approvers || !a.approvers.every((x) => typeof x === 'string' && x.trim())) {
    throw bad(`approvers gồm 1 đến ${REQUEST_APPROVAL_LIMITS.approvers} tên hoặc email; bỏ trống thì không gửi trường này`)
  }
  return { title, detail, approvers: a.approvers as string[] }
}

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase()

/** Tên hoặc email khớp đúng một thành viên space. Bỏ người đứng sau lượt, trừ khi bỏ xong không còn ai. */
export async function resolveApprovers(tx: Tx, p: { spaceId: string; names: string[]; behind: ReadonlySet<string>; /** Người đã nhắn vào lượt mà không phải người của lượt: không bao giờ được tự duyệt. */ chimed?: ReadonlySet<string> }): Promise<{ ids: string[]; names: string[]; dropped: string[] }> {
  const M = schema.spaceMember, U = schema.user
  const members = await tx.select({ id: U.id, name: U.name, email: U.email }).from(M).innerJoin(U, eq(U.id, M.userId)).where(eq(M.spaceId, p.spaceId))
  const picked = p.names.map((n) => {
    const hit = members.filter((m) => norm(m.email) === norm(n) || norm(m.name) === norm(n))
    if (hit.length !== 1) throw bad(hit.length ? `"${n}" khớp nhiều người trong space: dùng email` : `"${n}" không phải thành viên space`)
    return hit[0]!
  })
  const listed = [...new Map(picked.map((m) => [m.id, m])).values()]
  const all = listed.filter((m) => !p.chimed?.has(m.id))
  if (!all.length) throw bad('người được nêu đã nhắn trong lượt này nên không tự duyệt được: nêu người khác hoặc bỏ approvers')
  const others = all.filter((m) => !p.behind.has(m.id))
  const use = others.length ? others : all
  return { ids: use.map((m) => m.id), names: use.map((m) => m.name), dropped: listed.filter((m) => !use.includes(m)).map((m) => m.name) }
}

/** Những người trong danh sách còn là thành viên space. */
export async function stillMembers(tx: Tx, spaceId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return []
  const M = schema.spaceMember
  const rows = await tx.select({ id: M.userId }).from(M).where(and(eq(M.spaceId, spaceId), inArray(M.userId, ids)))
  return ids.filter((i) => rows.some((r) => r.id === i))
}
