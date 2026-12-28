// NC21b: "Kênh chat của bạn": người dùng nối tài khoản Aris với bot Telegram/Zalo (mã 6 số), xem và gỡ nối.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import { isCodeLinkKind, isMemberKind, MEMBER_KINDS } from '@aris/contracts'
import { issueLinkCode, schema } from '@aris/db'
import type { AppDeps } from '../app.ts'

type Ctx = { deps: AppDeps; user: { id: string }; orgId: string }
type Row = { channelId: string; kind: (typeof MEMBER_KINDS)[number]; channelName: string; botHandle: string | null; linked: boolean; linkedAt: string | null; byCode: boolean }

const RATE_MAX = 5
const RATE_WINDOW_MS = 600_000
const RATE_MSG = 'Bạn lấy mã quá nhiều lần, thử lại sau ít phút.'
const NOT_FOUND = 'Không tìm thấy kênh chat này.'

/** Giới hạn lấy mã: bộ đếm trong bộ nhớ theo người, đủ cho một tiến trình API (nhiều tiến trình thì mỗi tiến trình đếm riêng; bảng channel_link_code upsert nên không đếm được theo created_at). */
const issued = new Map<string, number[]>()
function takeSlot(userId: string, now = Date.now()) {
  const recent = (issued.get(userId) ?? []).filter((t) => now - t < RATE_WINDOW_MS)
  if (recent.length >= RATE_MAX) { issued.set(userId, recent); throw new ORPCError('BAD_REQUEST', { message: RATE_MSG }) }
  recent.push(now)
  issued.set(userId, recent)
}

/** Kênh Thành viên đang nối của các space người gọi ở. Đọc bằng systemDb vì RLS channel chỉ cho chủ kênh; chỉ trả các cột công khai. */
async function visible(c: Ctx): Promise<Row[]> {
  const db = c.deps.systemDb
  const ch = schema.channel
  const rows = await db.select({ id: ch.id, kind: ch.kind, name: ch.name, externalRef: ch.externalRef }).from(ch)
    .innerJoin(schema.spaceMember, and(eq(schema.spaceMember.spaceId, ch.spaceId), eq(schema.spaceMember.userId, c.user.id)))
    .where(and(eq(ch.orgId, c.orgId), eq(ch.audience, 'member'), eq(ch.status, 'connected'), inArray(ch.kind, [...MEMBER_KINDS])))
    .orderBy(ch.createdAt)
  if (!rows.length) return []
  const links = await db.select({ channelId: schema.channelMemberLink.channelId, linkedAt: schema.channelMemberLink.linkedAt }).from(schema.channelMemberLink)
    .where(and(eq(schema.channelMemberLink.userId, c.user.id), inArray(schema.channelMemberLink.channelId, rows.map((r) => r.id))))
  const at = new Map(links.map((l) => [l.channelId, l.linkedAt]))
  return rows.filter((r) => isMemberKind(r.kind)).map((r) => ({
    channelId: r.id, kind: r.kind as Row['kind'], channelName: r.name,
    // Telegram lưu @username bot ở external_ref; kênh khác (Zalo cá nhân: uid) không đưa ra ngoài, dùng tên kênh.
    botHandle: r.kind === 'telegram' && r.externalRef ? r.externalRef : r.name,
    linked: at.has(r.id), linkedAt: at.get(r.id)?.toISOString() ?? null, byCode: isCodeLinkKind(r.kind),
  }))
}

export async function chatLinksList(c: Ctx) { return { links: await visible(c) } }

export async function chatLinksIssue(c: Ctx, i: { channelId: string }) {
  const row = (await visible(c)).find((r) => r.channelId === i.channelId)
  if (!row || !row.byCode) throw new ORPCError('NOT_FOUND', { message: NOT_FOUND })
  takeSlot(c.user.id)
  const { code, expiresAt } = await issueLinkCode(c.deps.systemDb, { orgId: c.orgId, channelId: i.channelId, userId: c.user.id })
  return { code, expiresAt: expiresAt.toISOString() }
}

/** Gỡ nối của chính người gọi; chưa nối thì vẫn ok (idempotent). */
export async function chatLinksUnlink(c: Ctx, i: { channelId: string }) {
  await c.deps.systemDb.delete(schema.channelMemberLink).where(and(eq(schema.channelMemberLink.channelId, i.channelId), eq(schema.channelMemberLink.userId, c.user.id)))
  return { ok: true as const }
}
