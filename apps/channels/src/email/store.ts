// NC4 Kênh Email: đọc ghi bảng channel_mail và con trỏ IMAP. Tiêu đề và toàn văn channel_mail niêm bằng khoá space của kênh với AAD `channel_mail:<message_id>`; newPart (channel_message.text) niêm với AAD là mã tin.
import { and, desc, eq } from 'drizzle-orm'
import { channelSpaceKey, open, openChannelText, seal, schema, type ChannelRow, type Db, type Tx } from '@aris/db'
import type { Deps } from '../deps.ts'

type Q = Db | Tx
const { channelMail, channelMailCursor, channelMessage, channelContact, channel } = schema

/** Tiêu đề và toàn văn channel_mail niêm với AAD riêng của bảng (không dùng chung AAD với channel_message). */
const mailAad = (messageId: string) => `channel_mail:${messageId}`
export const sealMailText = (key: Buffer, messageId: string, text: string) => seal(key, text, mailAad(messageId))
export const openMailText = (key: Buffer, messageId: string, sealed: string) => open(key, sealed, mailAad(messageId))

export interface MailSendCtx {
  to: string; subject: string | null
  prev: { rfcId: string; refs: string[]; at: Date; fromName: string; fromAddr: string; newPart: string }
  byBot: boolean; messageId: string; signature: string; tz: string; boxName: string
}

/** Thư khách mới nhất của hội thoại (folder inbox) → ngữ cảnh gửi; null nếu chưa có thư khách. */
export async function replyCtx(q: Q, d: Pick<Deps, 'master'>, ch: ChannelRow, threadId: string, msg: { id: string; sender: 'bot' | 'staff' }, tz: string): Promise<MailSendCtx | null> {
  const [r] = await q.select({ mail: channelMail, text: channelMessage.text, name: channelContact.displayName }).from(channelMail)
    .innerJoin(channelMessage, eq(channelMessage.id, channelMail.messageId))
    .leftJoin(channelContact, eq(channelContact.id, channelMessage.contactId))
    .where(and(eq(channelMail.threadId, threadId), eq(channelMail.folder, 'inbox')))
    .orderBy(desc(channelMail.createdAt), desc(channelMail.messageId)).limit(1)
  if (!r) return null
  const key = await channelSpaceKey(q, d.master, ch.spaceId)
  const m = r.mail
  return {
    // Bot luôn trả về địa chỉ From (Reply-To khác From là cách giả mạo chuyển hướng; trùng thì cũng là From); người trực vẫn theo Reply-To.
    to: msg.sender === 'bot' ? m.fromAddr : (m.replyTo || m.fromAddr),
    subject: m.subject ? openMailText(key, m.messageId, m.subject) : null,
    prev: {
      rfcId: m.rfcId, refs: m.refs, at: m.sentAt ?? m.createdAt,
      fromName: r.name || m.fromAddr.split('@')[0]!, fromAddr: m.fromAddr,
      newPart: r.text ? openChannelText(key, m.messageId, r.text) : '',
    },
    byBot: msg.sender === 'bot', messageId: `<ch-${msg.id}@aris.channel>`,
    signature: ch.signature ?? ch.name, tz, boxName: ch.name,
  }
}

export interface MailRow {
  messageId: string; orgId: string; channelId: string; threadId: string; folder: 'inbox' | 'sent' | 'outbox'; rfcId: string; inReplyTo: string | null; refs: string[]
  subject: string | null; fullText: string | null; replyTo: string | null; fromAddr: string; toAddrs: string[]; ccAddrs: string[]; ccOnly: boolean; sentAt: Date | null
}

/** Ghi một dòng channel_mail (tiêu đề, toàn văn niêm). false: trùng (channel_id, rfc_id) hoặc đã có dòng cho tin này. */
export async function saveMail(tx: Tx, d: Pick<Deps, 'master'>, row: MailRow): Promise<boolean> {
  const [c] = await tx.select({ spaceId: channel.spaceId }).from(channel).where(eq(channel.id, row.channelId))
  if (!c) return false
  const key = await channelSpaceKey(tx, d.master, c.spaceId)
  const seal = (s: string | null) => (s === null ? null : sealMailText(key, row.messageId, s))
  const r = await tx.insert(channelMail).values({ ...row, subject: seal(row.subject), fullText: seal(row.fullText) }).onConflictDoNothing().returning({ id: channelMail.messageId })
  return r.length > 0
}

export async function knownRfc(q: Q, channelId: string, rfcId: string): Promise<'inbox' | 'sent' | 'outbox' | null> {
  const [r] = await q.select({ folder: channelMail.folder }).from(channelMail).where(and(eq(channelMail.channelId, channelId), eq(channelMail.rfcId, rfcId)))
  return (r?.folder as 'inbox' | 'sent' | 'outbox' | undefined) ?? null
}

export async function readCursor(q: Q, channelId: string, folder: 'inbox' | 'sent'): Promise<{ uidValidity: bigint; lastUid: bigint } | null> {
  const [r] = await q.select().from(channelMailCursor).where(and(eq(channelMailCursor.channelId, channelId), eq(channelMailCursor.folder, folder)))
  return r ? { uidValidity: BigInt(r.uidvalidity), lastUid: BigInt(r.lastUid) } : null
}

export async function writeCursor(q: Q, channelId: string, folder: 'inbox' | 'sent', c: { uidValidity: bigint; lastUid: bigint }): Promise<void> {
  const v = { uidvalidity: Number(c.uidValidity), lastUid: Number(c.lastUid), updatedAt: new Date() }
  await q.insert(channelMailCursor).values({ channelId, folder, ...v }).onConflictDoUpdate({ target: [channelMailCursor.channelId, channelMailCursor.folder], set: v })
}
