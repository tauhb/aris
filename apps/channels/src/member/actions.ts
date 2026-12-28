import { and, eq } from 'drizzle-orm'
import { channelSpaceKey, openChannelText, schema, type ChannelRow } from '@aris/db'
import type { InboundEvent } from '../adapters/types.ts'
import type { Deps } from '../deps.ts'
import type { MemberAnswerP } from './api.ts'
import type { StoredCard } from './cards.ts'

type Action = Extract<InboundEvent, { type: 'action' }>
export const CARD_NOT_WAITING = 'Thẻ không còn chờ.'

/**
 * Bấm nút: value `<id channel_message>|<lựa chọn>` không tin được. Tin phải là tin gửi ra (direction 'out') của ĐÚNG kênh này, có thẻ,
 * và (nếu đã gửi xong) đúng tin được bấm trên nền tảng. Người bấm phải đúng tài khoản Slack/Lark của lượt (thẻ trong nhóm ai cũng bấm được)
 * và vẫn gắn với đúng người của lượt. Thẻ được sửa thành "đã xử lý" bởi relay khi runtime phát `thread.message.updated` (một đường cho web và nút).
 * Hội thoại để trả lời riêng tra theo tin (callback Lark không cho biết riêng/nhóm).
 */
export async function memberAction(d: Deps, ch: ChannelRow, ev: Action): Promise<'answered' | 'not_owner' | 'stale' | 'ignored'> {
  const [msgId = '', choice = ''] = ev.value.split('|')
  const m = schema.channelMessage, r = schema.channelMemberRun, l = schema.channelMemberLink
  const [row] = await d.sys.select().from(m).where(and(eq(m.id, msgId), eq(m.channelId, ch.id), eq(m.direction, 'out')))
  if (!row?.card || row.replacesId) return 'ignored'
  if (row.externalId && ev.messageExternalId && row.externalId !== ev.messageExternalId) return 'ignored'
  const [th] = await d.sys.select().from(schema.channelThread).where(and(eq(schema.channelThread.id, row.threadId), eq(schema.channelThread.channelId, ch.id)))
  if (!th) return 'ignored'
  const reply = (text: string) => {
    if (ev.respond) { ev.respond(text); return }
    void d.adapters.forChannel(ch).answerAction?.({ thread: { kind: th.kind as 'direct' | 'group', externalId: th.externalId }, from: ev.from }, text).catch(() => {})
  }
  let card: StoredCard
  try {
    const key = await channelSpaceKey(d.sys, d.master, ch.spaceId)
    card = JSON.parse(openChannelText(key, row.id, row.card)) as StoredCard
  } catch (e) { console.error(`[channels] đọc thẻ lỗi: kênh ${ch.id} (${(e as Error).name})`); return 'ignored' }
  const [run] = await d.sys.select().from(r).where(and(eq(r.runId, card.runId), eq(r.channelId, ch.id)))
  const [link] = run ? await d.sys.select({ userId: l.userId }).from(l).where(and(eq(l.channelId, ch.id), eq(l.externalUserId, ev.from.externalId))) : []
  if (!run || run.externalUserId !== ev.from.externalId || !link || link.userId !== run.userId) {
    const [u] = run ? await d.sys.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, run.userId)) : []
    if (u?.name) reply(`Chỉ ${u.name} bấm được nút này.`)
    return 'not_owner'
  }
  if (card.state !== 'waiting') { reply(CARD_NOT_WAITING); return 'stale' }
  const base = { channelId: ch.id, externalUserId: ev.from.externalId, userId: run.userId, botId: card.botId, cardId: card.cardId, runId: run.runId }
  let p: MemberAnswerP
  if (card.cardKind === 'approval') {
    if (choice !== 'once' && choice !== 'deny') return 'ignored'
    p = { ...base, kind: 'approval', decision: choice }
  } else if (card.cardKind === 'ask') {
    const answer = /^\d$/.test(choice) ? card.options?.[Number(choice)] : undefined
    if (!answer) return 'ignored'
    p = { ...base, kind: 'ask', answer }
  } else return 'ignored'
  if (!d.member) return 'ignored'
  try { await d.member.answer(p) } catch (e) {
    console.error(`[channels] trả lời thẻ lỗi: kênh ${ch.id} (${(e as { code?: string }).code ?? (e as Error).name})`)
    reply(CARD_NOT_WAITING)
    return 'stale'
  }
  return 'answered'
}
