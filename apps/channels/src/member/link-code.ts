import { and, eq, ne } from 'drizzle-orm'
import { LINK_HOWTO, LINK_OK } from '@aris/contracts/channels'
import { redeemLinkCode, schema, type ChannelRow } from '@aris/db'
import type { Inbound } from '../adapters/types.ts'
import type { Deps } from '../deps.ts'
import { enqueue, insertMessage, upsertContact, upsertThread } from '../store.ts'
import { refuse } from './ingest.ts'

/** Tên hiện trong câu báo nối xong: tên tài khoản, rỗng thì phần trước @ của email. */
const displayName = (u: { name: string | null; email: string }) => u.name?.trim() || u.email.split('@')[0]!

/**
 * Người chưa nối nhắn kênh Telegram/Zalo Thành viên: 6 số khớp mã → tạo link và báo; không → câu hướng dẫn (refuse, một lần mỗi giờ);
 * bị chặn dò mã → im. Mã đúng nhưng người cấp mã đã rời space của kênh thì coi như mã sai.
 */
export async function linkByCode(d: Deps, ch: ChannelRow, m: Inbound): Promise<'linked' | 'howto' | 'blocked'> {
  // Tin phát lại khi lấy bù (Zalo cá nhân vừa nối lại) không phải lời nhắn mới: không đổi mã (tính sai lần dò), không gửi hướng dẫn.
  if (m.catchUp) return 'blocked'
  const r = await redeemLinkCode(d.sys, { channelId: ch.id, externalUserId: m.from.externalId, text: m.text ?? '', now: d.now() })
  if (!r.ok) {
    if (r.reason === 'blocked') return 'blocked'
    await refuse(d, ch, m, LINK_HOWTO); return 'howto'
  }
  const sm = schema.spaceMember, u = schema.user, l = schema.channelMemberLink
  const [who] = await d.sys.select({ name: u.name, email: u.email }).from(u).innerJoin(sm, and(eq(sm.userId, u.id), eq(sm.spaceId, ch.spaceId)))
    .where(and(eq(u.id, r.userId), eq(sm.orgId, ch.orgId)))
  if (!who) { await refuse(d, ch, m, LINK_HOWTO); return 'howto' }
  const now = d.now()
  await d.sys.transaction(async (tx) => {
    // Mỗi người một tài khoản gắn trên một kênh: tài khoản cũ của người này nhường chỗ. Mã không mang email nên email để rỗng.
    await tx.delete(l).where(and(eq(l.channelId, ch.id), eq(l.userId, r.userId), ne(l.externalUserId, m.from.externalId)))
    await tx.insert(l).values({ channelId: ch.id, externalUserId: m.from.externalId, userId: r.userId, orgId: ch.orgId, email: '', linkedAt: now })
      .onConflictDoUpdate({ target: [l.channelId, l.externalUserId], set: { userId: r.userId, email: '', linkedAt: now } })
    // Câu báo gửi cùng transaction với link; không qua mốc refused_at (người vừa nối xong luôn được báo).
    const contact = await upsertContact(tx, ch, m.from, now)
    const th = await upsertThread(tx, ch, m.thread, contact.id, now, 'bot')
    const id = await insertMessage(tx, d.master, { ch, threadId: th.id, direction: 'out', sender: 'bot', text: LINK_OK(displayName(who)), at: now })
    if (id) await enqueue(tx, ch, id, now)
  })
  return 'linked'
}
