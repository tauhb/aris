export interface PickInput {
  bots: Array<{ channelId: string; keys: string[] }>
  primaryChannelId: string | null
  /** Kênh (tài khoản) tin vừa tới. */
  arrivedVia: string
  /** Tài khoản tới báo tin nhắc chính nó hoặc trả lời tin của nó (Inbound.mentionsBot). */
  selfMention: boolean
  mentions: string[]
  replyTo: string | null
  listen: 'mention' | 'all'
}

/**
 * Chọn bot cho một tin người trong phòng (spec Phần 1, bước 3): bot được nhắc trước → bot có tin được trả lời → tài khoản tới nhắc chính nó
 * (Lark: open_id theo app nên chỉ biết được nhắc chính mình) → không nhắc ai thì bot chính, chỉ khi "Mọi tin". explicit: chọn vì nhắc/trả lời.
 */
export function pickBot(p: PickInput): { channelId: string; explicit: boolean } | null {
  const of = (k: string) => p.bots.find((b) => b.keys.includes(k))
  for (const k of p.mentions) { const b = of(k); if (b) return { channelId: b.channelId, explicit: true } }
  if (p.replyTo) { const b = of(p.replyTo); if (b) return { channelId: b.channelId, explicit: true } }
  if (p.selfMention && p.bots.some((b) => b.channelId === p.arrivedVia)) return { channelId: p.arrivedVia, explicit: true }
  if (p.listen !== 'all') return null
  const primary = p.bots.find((b) => b.channelId === p.primaryChannelId) ?? p.bots[0]
  return primary ? { channelId: primary.channelId, explicit: false } : null
}
