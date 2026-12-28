import { expect, test } from 'vitest'
import { pickBot } from '../src/rooms/pick.ts'

const bots = [{ channelId: 'c2', keys: ['@mai_anphat_bot'] }, { channelId: 'c1', keys: ['@tin_anphat_bot'] }]
const base = { bots, primaryChannelId: 'c2', arrivedVia: 'c2', selfMention: false, mentions: [] as string[], replyTo: null as string | null, listen: 'mention' as 'mention' | 'all' }

test('nhắc tên: bot được nhắc trước; trả lời tin bot: bot đó; nhắc chính tài khoản tới (Lark): tài khoản đó', () => {
  expect(pickBot({ ...base, mentions: ['@tin_anphat_bot', '@mai_anphat_bot'] })).toEqual({ channelId: 'c1', explicit: true })
  expect(pickBot({ ...base, replyTo: '@tin_anphat_bot' })).toEqual({ channelId: 'c1', explicit: true })
  expect(pickBot({ ...base, arrivedVia: 'c1', selfMention: true })).toEqual({ channelId: 'c1', explicit: true })
  // Nhắc một người không phải bot trong phòng: như không nhắc ai.
  expect(pickBot({ ...base, mentions: ['@quan_ap'] })).toBeNull()
})

test('không nhắc ai: chỉ bot chính xét, và chỉ khi Mọi tin; bot chính đã rời → bot đầu danh sách', () => {
  expect(pickBot(base)).toBeNull()
  expect(pickBot({ ...base, listen: 'all' })).toEqual({ channelId: 'c2', explicit: false })
  expect(pickBot({ ...base, listen: 'all', primaryChannelId: null })).toEqual({ channelId: 'c2', explicit: false })
})
