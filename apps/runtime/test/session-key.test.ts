import { expect, test } from 'vitest'
import { asSession, groupSession, guestSession, guestThreadOf, isGroupSession, isGuestSession, personSession, personThreadOf, privateSession, realBot, threadOfSession, tryAsSession } from '../src/session-key.ts'

test('phiên riêng là chính id bot, để session dsh cũ vẫn mở được', () => {
  const k = privateSession('b1')
  expect(k).toBe('b1')
  expect(realBot(k)).toBe('b1')
  expect(threadOfSession(k)).toBeUndefined()
  expect(isGroupSession(k)).toBe(false)
})

test('phiên nhóm tách lại được bot và thread', () => {
  const k = groupSession('b1', 't9')
  expect(realBot(k)).toBe('b1')
  expect(threadOfSession(k)).toBe('t9')
  expect(isGroupSession(k)).toBe(true)
})

test('khoá phiên riêng của người khác chủ bot: <bot>+<thread>', () => {
  const k = personSession('b1', 'th9')
  expect(k).toBe('b1+th9')
  expect(realBot(k)).toBe('b1')
  expect(personThreadOf(k)).toBe('th9')
  expect(isGroupSession(k)).toBe(false)
  expect(threadOfSession(k)).toBeUndefined()
  expect(tryAsSession('b1+th9')).toBe('b1+th9')
  for (const bad of ['b1+', '+th', 'b1+th~x', 'b1~th+x', 'b1+a+b']) expect(tryAsSession(bad)).toBeUndefined()
  expect(personThreadOf(privateSession('b1'))).toBeUndefined()
})

test('id bot hay thread có dấu phân tách thì báo lỗi, không tạo khoá mơ hồ', () => {
  expect(() => privateSession('a~b')).toThrow()
  expect(() => groupSession('a~b', 't')).toThrow()
  expect(() => groupSession('a', 't~1')).toThrow()
  expect(() => asSession('a~b~c')).toThrow()
})

test('khoá có phần rỗng bị từ chối: nếu lọt, isGroupSession và threadOfSession bất đồng (b1~ vừa là nhóm vừa không có thread)', () => {
  for (const k of ['', '~', 'b1~', '~t']) expect(() => asSession(k), `asSession(${JSON.stringify(k)})`).toThrow()
  expect(() => privateSession('')).toThrow()
  expect(() => groupSession('b1', '')).toThrow()
  expect(() => groupSession('', 't')).toThrow()
  expect(() => groupSession('', '')).toThrow()
})

test('tryAsSession trả undefined cho khoá rỗng, khoá có phần rỗng và giá trị không phải chuỗi; khoá đúng thì giữ nguyên', () => {
  for (const k of ['', '~', 'b1~', '~t', 'a~b~c', undefined, null, 7]) expect(tryAsSession(k), `tryAsSession(${JSON.stringify(k)})`).toBeUndefined()
  expect(tryAsSession('b1')).toBe(privateSession('b1'))
  expect(tryAsSession('b1~t9')).toBe(groupSession('b1', 't9'))
})

test('khoá phiên khách <bot>!<thread>: tách đúng, không lẫn với nhóm hay người', () => {
  const k = guestSession('b1', 't9')
  expect(String(k)).toBe('b1!t9')
  expect([realBot(k), guestThreadOf(k), isGuestSession(k), isGroupSession(k), threadOfSession(k), personThreadOf(k)]).toEqual(['b1', 't9', true, false, undefined, undefined])
  expect(isGuestSession(groupSession('b1', 't9'))).toBe(false)
  expect(isGuestSession(personSession('b1', 't9'))).toBe(false)
  expect(isGuestSession(privateSession('b1'))).toBe(false)
  for (const bad of ['b1!t9+x', 'b1!', '!t', 'b1!a!b', 'b1~t!x']) expect(tryAsSession(bad), bad).toBeUndefined()
  expect(() => guestSession('b!1', 't')).toThrow()
  expect(() => guestSession('b1', 't~1')).toThrow()
  expect(() => privateSession('b!1')).toThrow()
  expect(() => groupSession('b1', 't!1')).toThrow()
  expect(String(asSession('b1!t9'))).toBe('b1!t9')
})
