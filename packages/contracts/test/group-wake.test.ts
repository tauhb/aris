// packages/contracts/test/group-wake.test.ts
import { expect, test } from 'vitest'
import { decideGroupWake, fallbackBot, isAck, isThanks, withCardWaitNote, type GroupWakeInput } from '../src/group-wake.ts'

const bot = (botId: string, name: string, o: { usable?: boolean; autoReply?: boolean } = {}) => ({ botId, name, usable: true, autoReply: true, ...o })
const members = [bot('a', 'An'), bot('b', 'Binh'), bot('c', 'Cam')]
const people = [{ userId: 'u1', name: 'Minh Anh' }, { userId: 'u2', name: 'Lan' }]
const decide = (text: string, o: Partial<GroupWakeInput> = {}) => decideGroupWake({ text, members, people, meId: 'u1', replyTo: null, floor: null, askingBotIds: [], ...o })
const floor = (botId: string, asked = false) => ({ botId, asked })

test('luật 1: @everyone gọi mọi bot dùng được, kể cả bot tắt tự trả lời', () => {
  const r = decide('@everyone họp', { members: [bot('a', 'An', { autoReply: false }), bot('b', 'Binh', { usable: false }), bot('c', 'Cam')] })
  expect(r).toEqual({ kind: 'wake', botIds: ['a', 'c'], reason: 'everyone', direct: true, mayPass: true, note: 'Binh chưa nhận việc được.' })
})
test('luật 2: gọi đúng một bot thì không được pass', () => {
  expect(decide('@Binh ơi')).toEqual({ kind: 'wake', botIds: ['b'], reason: 'direct', direct: true, mayPass: false, note: null })
  expect(decide('ừ', { replyTo: { botId: 'c' } })).toMatchObject({ botIds: ['c'], reason: 'direct' })
  expect(decide('@Binh xem', { replyTo: { botId: 'b' } })).toMatchObject({ botIds: ['b'], reason: 'direct' })
})
test('luật 2: bot được gọi không dùng được thì báo, không ai thay', () => {
  expect(decide('@Binh ơi', { members: [bot('a', 'An'), bot('b', 'Binh', { usable: false })] }))
    .toEqual({ kind: 'silent', reason: 'no_candidate', note: 'Binh chưa nhận việc được.' })
})
test('luật 3: gọi từ hai bot', () => {
  expect(decide('@An gửi số cho @Binh')).toEqual({ kind: 'model', reason: 'multi_direct', candidateIds: ['a', 'b'], note: null })
})
test('luật 4: @ người hoặc trả lời tin của người thì im lặng', () => {
  expect(decide('@Lan xem giúp nhé')).toEqual({ kind: 'silent', reason: 'person_addressed', note: null })
  expect(decide('đúng rồi', { replyTo: { userId: 'u2' } })).toMatchObject({ kind: 'silent', reason: 'person_addressed' })
  expect(decide('@Lan xem giúp', { floor: floor('a') })).toMatchObject({ kind: 'silent' })
})
test('luật 4: có cả bot lẫn người thì bot thắng; trùng tên thì bot thắng', () => {
  expect(decide('@Lan nhờ @Binh gửi số')).toMatchObject({ kind: 'wake', botIds: ['b'] })
  expect(decide('@An ơi', { people: [...people, { userId: 'u3', name: 'An' }] })).toMatchObject({ kind: 'wake', botIds: ['a'] })
})
test('luật 4: tự @ mình hay trả lời tin của mình thì bỏ qua', () => {
  expect(decide('@Minh Anh ghi chú: chốt giá')).toMatchObject({ kind: 'model', reason: 'needs_model' })
  expect(decide('bổ sung thêm', { replyTo: { userId: 'u1' } })).toMatchObject({ kind: 'model', reason: 'needs_model' })
})
test('luật 5: câu xã giao im lặng, trừ khi bot giữ lượt vừa hỏi', () => {
  expect(decide('Cảm ơn em nhé!', { floor: floor('a') })).toMatchObject({ kind: 'silent', reason: 'ack' })
  expect(decide('ok')).toMatchObject({ kind: 'silent', reason: 'ack' })
  expect(decide('ok', { floor: floor('a', true) })).toMatchObject({ kind: 'wake', botIds: ['a'], reason: 'floor' })
})
test('luật 6: floor, trừ khi bot đó tắt tự trả lời hoặc không dùng được', () => {
  expect(decide('còn tháng trước?', { floor: floor('b') })).toEqual({ kind: 'wake', botIds: ['b'], reason: 'floor', direct: false, mayPass: true, note: null })
  expect(decide('còn tháng trước?', { floor: floor('b'), members: [bot('a', 'An'), bot('b', 'Binh', { autoReply: false })] })).toMatchObject({ kind: 'model' })
})
test('luật 7: không còn ứng viên', () => {
  expect(decide('có ai không', { members: members.map((m) => ({ ...m, autoReply: false })) })).toEqual({ kind: 'silent', reason: 'no_candidate', note: null })
  expect(decide('có ai không', { members: members.map((m) => ({ ...m, usable: false })) })).toEqual({ kind: 'silent', reason: 'no_candidate', note: 'Chưa có bot nào trong nhóm nhận việc được.' })
})
test('luật 8: còn lại hỏi model, ứng viên chỉ gồm bot bật tự trả lời', () => {
  expect(decide('ai lo báo giá?', { members: [bot('a', 'An'), bot('b', 'Binh', { autoReply: false }), bot('c', 'Cam')] }))
    .toEqual({ kind: 'model', reason: 'needs_model', candidateIds: ['a', 'c'], note: null })
})
test('isAck chỉ khớp cả tin', () => {
  for (const t of ['ok', 'OK.', 'Cảm ơn!', 'vâng ạ', '👍', '🙏🙏']) expect(isAck(t)).toBe(true)
  for (const t of ['ok gửi báo giá đi', 'cảm ơn, còn tháng 11?', '', '?', '123']) expect(isAck(t)).toBe(false)
})
test('fallbackBot: bot chính, không được thì ứng viên kế tiếp', () => {
  expect(fallbackBot(members, 'b')).toEqual({ botId: 'b', note: null })
  expect(fallbackBot([bot('a', 'An', { usable: false }), bot('b', 'Binh')], 'a')).toEqual({ botId: 'b', note: 'An chưa nhận việc được nên Binh trả lời thay.' })
  expect(fallbackBot([bot('a', 'An', { autoReply: false }), bot('b', 'Binh')], 'a')).toEqual({ botId: 'b', note: null })
  expect(fallbackBot([bot('a', 'An', { autoReply: false })], 'a')).toBeNull()
})
test('tin có dấu hỏi không phải xã giao: không ai giữ lượt thì hỏi model', () => {
  for (const t of ['được?', 'rõ?', 'ok?', 'ok？']) expect(decide(t)).toMatchObject({ kind: 'model', reason: 'needs_model' })
  for (const t of ['được', 'rõ rồi', 'ok 👍']) expect(decide(t)).toMatchObject({ kind: 'silent', reason: 'ack' })
})
test('ghi chú chờ thẻ: nối tên trong một câu, đi chung tin với ghi chú khác', () => {
  const wait = 'An, Binh đang chờ duyệt hoặc trả lời một việc khác, xong sẽ trả lời bạn.'
  expect(withCardWaitNote(null, [])).toBeNull()
  expect(withCardWaitNote('Cam chưa nhận việc được.', [])).toBe('Cam chưa nhận việc được.')
  expect(withCardWaitNote(null, ['An', 'Binh'])).toBe(wait)
  expect(withCardWaitNote('Cam chưa nhận việc được.', ['An', 'Binh'])).toBe(`Cam chưa nhận việc được. ${wait}`)
})
test('isThanks: cả tin chỉ là lời cảm ơn', () => {
  for (const t of ['cảm ơn', 'Cám ơn!', 'thanks', 'Thank you so much', 'tks bạn', 'cảm ơn em nhiều', 'Cảm ơn mọi người nhé ạ', '🙏', '🙏🏻 🙏']) expect(isThanks(t), t).toBe(true)
  for (const t of ['ok cảm ơn', 'vâng cảm ơn', 'không, cảm ơn', 'cảm ơn, gửi cho Lan', 'cảm ơn?', 'cảm ơn 2', 'ok', 'được', 'vâng', 'tuyệt', 'tốt', '👍', '🙏👍', 'em', '', '!']) expect(isThanks(t), t).toBe(false)
})
test('isThanks: thêm từ xưng hô, tiền tố và emoji không mang nghĩa trả lời', () => {
  for (const t of ['cảm ơn các bạn', 'cảm ơn các em', 'cảm ơn cậu', 'em cảm ơn ạ', 'anh cảm ơn nhé', 'chị cảm ơn', 'mình cảm ơn', 'xin cảm ơn', 'Em xin cảm ơn ạ', 'thanks a lot', '🙏❤️', 'cảm ơn ❤️']) expect(isThanks(t), t).toBe(true)
  for (const t of ['ok cảm ơn', 'dạ cảm ơn', 'vâng cảm ơn', 'không, cảm ơn', 'thôi em cảm ơn', 'em', '❤️']) expect(isThanks(t), t).toBe(false)
})
test('isThanks: emoji mang nghĩa trả lời thì không phải cảm ơn thuần', () => {
  for (const e of ['👍', '👎', '👌', '✅', '❌', '🆗', '👍🏽', '👎🏿', '👌🏻']) for (const t of [`cảm ơn ${e}`, `${e} cảm ơn`, `🙏${e}`]) expect(isThanks(t), t).toBe(false)
})
test('isThanks: gọi tên thành viên không có @', () => {
  const names = ['An', 'Kế toán', 'Bot 2', 'C++ (thử)', '[QA] *Lý*?']
  for (const t of ['cảm ơn An', 'Cảm ơn an nhé', 'cảm ơn KẾ  TOÁN nhiều', 'cảm ơn Bot 2', 'cảm ơn C++ (thử) ạ', 'cảm ơn bạn An 🙏']) expect(isThanks(t, names), t).toBe(true)
  for (const t of ['cảm ơn, gửi cho An', 'An cảm ơn', 'cảm ơn Anh Tú', 'cảm ơn Ann', 'cảm ơn Bot 3', 'cảm ơn An 2', 'cảm ơn An?', 'An']) expect(isThanks(t, names), t).toBe(false)
  expect(isThanks('cảm ơn An')).toBe(false)
})
test('cảm ơn gọi tên không @ lúc bot đang hỏi: im lặng', () => {
  const asking = { askingBotIds: ['a'], floor: floor('a', true) }
  for (const t of ['cảm ơn An', 'cảm ơn An nhé', '@An cảm ơn Binh', 'cảm ơn Lan nhé']) expect(decide(t, asking), t).toEqual({ kind: 'silent', reason: 'ack', note: null })
  expect(decide('cảm ơn 👍', asking)).toMatchObject({ kind: 'wake', botIds: ['a'], reason: 'floor' })
})
test('cảm ơn lúc bot đang hỏi mình bằng thẻ: không đánh thức bot đó', () => {
  const ack = { kind: 'silent', reason: 'ack', note: null }
  const asking = { askingBotIds: ['a'], floor: floor('a', true) }
  // Floor, gọi tên, trả lời tin, @everyone, và câu không có trong ACKS.
  for (const t of ['cảm ơn', '@An cảm ơn', '@everyone cảm ơn cả nhà', 'cảm ơn em nhiều', '🙏']) expect(decide(t, asking), t).toEqual(ack)
  expect(decide('cảm ơn', { ...asking, replyTo: { botId: 'a' } })).toEqual(ack)
  expect(decide('cảm ơn em nhiều', { askingBotIds: ['a'] })).toEqual(ack)
  expect(decide('@Binh @An thanks', asking)).toEqual(ack)
  expect(decide('@Lan cảm ơn', asking)).toMatchObject({ reason: 'person_addressed' })
})
test('cảm ơn bot không hỏi gì, hay câu trả lời thật: như cũ', () => {
  expect(decide('@Binh cảm ơn', { askingBotIds: ['a'] })).toMatchObject({ kind: 'wake', botIds: ['b'], reason: 'direct' })
  expect(decide('@An cảm ơn')).toMatchObject({ kind: 'wake', botIds: ['a'], reason: 'direct' })
  expect(decide('cảm ơn em nhiều')).toMatchObject({ kind: 'model', reason: 'needs_model' })
  expect(decide('cảm ơn', { floor: floor('a', true) })).toMatchObject({ kind: 'wake', botIds: ['a'], reason: 'floor' })
  const asking = { askingBotIds: ['a'], floor: floor('a', true) }
  for (const t of ['ok', 'được', 'vâng', 'tuyệt', 'tốt', '👍', 'ok cảm ơn', 'không, cảm ơn']) expect(decide(t, asking), t).toMatchObject({ kind: 'wake', botIds: ['a'], reason: 'floor' })
  expect(decide('@An ok', asking)).toMatchObject({ kind: 'wake', botIds: ['a'], reason: 'direct' })
})
