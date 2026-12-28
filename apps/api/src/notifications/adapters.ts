// apps/api/src/notifications/adapters.ts
import type { Mailer } from '@aris/mail'
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { channelSpaceKey, schema, sealChannelText, type Db, type NotificationRow } from '@aris/db'

export interface DeliveryItem { deliveryId: string; notification: NotificationRow; email: string | null; emailVerified: boolean }
export type DeliveryResult = 'ok' | 'retry' | 'drop'
/** NC15a: một kênh gửi. Thêm kênh (Zalo, Telegram...) = thêm một adapter và mã kênh ở @aris/contracts. */
export interface NotificationAdapter { channel: string; deliver(items: DeliveryItem[]): Promise<DeliveryResult[]> }

/** Thông báo đã nằm trong bảng và pg_notify đã gửi lúc tạo: chỉ đánh dấu xong. */
export const inAppAdapter = (): NotificationAdapter => ({ channel: 'in_app', deliver: async (items) => items.map(() => 'ok') })

const abs = (base: string, link: string | null) => (link ? `${base.replace(/\/$/, '')}${link.startsWith('/') ? link : `/${link}`}` : base)

export function emailAdapter(mailer: Mailer, baseUrl: string): NotificationAdapter {
  return {
    channel: 'email',
    async deliver(items) {
      const to = items[0]?.email
      if (!to || !items[0]!.emailVerified) return items.map(() => 'drop')
      const one = items.length === 1
      const subject = one ? `[Aris] ${items[0]!.notification.title}` : `[Aris] ${items.length} thông báo hôm nay`
      const text = one
        ? `${items[0]!.notification.body}\n\n${abs(baseUrl, items[0]!.notification.link)}`
        : items.map((i) => `• ${i.notification.title}\n  ${i.notification.body}\n  ${abs(baseUrl, i.notification.link)}`).join('\n\n')
      try { await mailer.send({ to, subject, text }); return items.map(() => 'ok') } catch (e) { console.error('[notify] gửi email lỗi:', (e as Error).message); return items.map(() => 'retry') }
    },
  }
}

/**
 * NC21b: tin nhắn riêng qua kênh Thành viên mà người dùng đã nối (Telegram, Zalo, Slack, Lark).
 * Ghi channel_message + channel_outbox; OutboxWorker của apps/channels gửi đi. Thread riêng tìm qua contact
 * (external_id = id người dùng trên nền tảng), vì Slack/Lark đặt externalId của thread DM là mã kênh/chat, không phải mã người.
 */
export function chatAdapter(o: { sys: Db; master: Buffer; baseUrl: string; now?: () => Date }): NotificationAdapter {
  const { sys, master } = o
  const { channel, channelContact, channelMemberLink, channelMessage, channelOutbox, channelThread } = schema
  async function one(n: NotificationRow): Promise<'ok' | 'drop'> {
    const targets = await sys.select({ ch: channel, threadId: channelThread.id, contactId: channelContact.id })
      .from(channelMemberLink)
      .innerJoin(channel, eq(channel.id, channelMemberLink.channelId))
      // Người đã rời space của kênh thì không còn nhận bản tin qua kênh đó.
      .innerJoin(schema.spaceMember, and(eq(schema.spaceMember.spaceId, channel.spaceId), eq(schema.spaceMember.userId, channelMemberLink.userId)))
      .innerJoin(channelContact, and(eq(channelContact.channelId, channelMemberLink.channelId), eq(channelContact.externalId, channelMemberLink.externalUserId)))
      .innerJoin(channelThread, and(eq(channelThread.channelId, channelMemberLink.channelId), eq(channelThread.contactId, channelContact.id), eq(channelThread.kind, 'direct')))
      .where(and(eq(channelMemberLink.userId, n.userId), eq(channelMemberLink.orgId, n.orgId), eq(channel.audience, 'member'), eq(channel.status, 'connected')))
    if (!targets.length) return 'drop'
    const text = `${n.title}\n${n.body}${n.link ? `\n${abs(o.baseUrl, n.link)}` : ''}`
    const at = (o.now ?? (() => new Date()))()
    const done = new Set<string>()
    await sys.transaction(async (tx) => {
      for (const t of targets) {
        if (done.has(t.ch.id)) continue
        done.add(t.ch.id)
        const id = randomUUID()
        const key = await channelSpaceKey(tx, master, t.ch.spaceId)
        await tx.insert(channelMessage).values({ id, orgId: t.ch.orgId, channelId: t.ch.id, threadId: t.threadId, direction: 'out', sender: 'bot', text: sealChannelText(key, id, text), createdAt: at })
        await tx.insert(channelOutbox).values({ orgId: t.ch.orgId, channelId: t.ch.id, messageId: id, nextAt: at })
      }
    })
    return 'ok'
  }
  return {
    channel: 'chat',
    async deliver(items) {
      const out: DeliveryResult[] = []
      for (const i of items) {
        try { out.push(await one(i.notification)) } catch (e) { console.error('[notify] gửi chat lỗi:', (e as Error).message); out.push('retry') }
      }
      return out
    },
  }
}
