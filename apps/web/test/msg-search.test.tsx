import { afterEach, expect, test, vi } from 'vitest'
import type { MessageHit } from '@aris/contracts'
import { cleanup, render } from '@testing-library/react'
import { highlight } from '../src/lib/fold.ts'
import { hitPath } from '../src/lib/palette-items.ts'
import { MsgGoneToast } from '../src/shell/MsgGoneToast.tsx'
import { msgHash, parseMsgHash, revealMessage } from '../src/lib/msg-hash.ts'

const marks = (t: string, q: string) => highlight(t, q).filter((p) => p.hit).map((p) => p.text)

test('highlight: so bỏ dấu, tô đúng chỗ trong chuỗi gốc có dấu', () => {
  expect(marks('Hợp đồng Minh Phát ký lại tháng 9', 'minh phat')).toEqual(['Minh Phát'])
  expect(marks('Đông Á và đông á', 'dong a')).toEqual(['Đông Á', 'đông á'])
  expect(highlight('Viết đề xuất', 'xuat').map((p) => p.text)).toEqual(['Viết đề ', 'xuất'])
  expect(marks('không có gì', 'zzz')).toEqual([])
})

test('highlight: chỉ số theo code point, emoji không lệch vị trí', () => {
  const p = highlight('😀😀 Hà Nội 😀', 'ha noi')
  expect(p.map((x) => x.text).join('')).toBe('😀😀 Hà Nội 😀')
  expect(p.find((x) => x.hit)?.text).toBe('Hà Nội')
})

test('highlight: dạng tổ hợp NFD khớp dạng dựng sẵn', () => {
  expect(marks('Hà Nội', 'ha noi')).toEqual(['Hà Nội'])
})

test('neo #msg-<id>@<seq>', () => {
  expect(msgHash('m1', 7)).toBe('#msg-m1@7')
  expect(parseMsgHash('#msg-m1@7')).toEqual({ id: 'm1', seq: 7 })
  expect(parseMsgHash('#msg-m1')).toEqual({ id: 'm1', seq: null })
  expect(parseMsgHash('#khac')).toBeNull()
})

const base = { messageId: 'm1', seq: 7, threadId: 'th1', snippet: 's', at: '2026-12-03T10:00:00Z', title: 'Tín' }
test('đường tới tin theo loại', () => {
  expect(hitPath({ ...base, kind: 'bot', botId: 'b1', groupId: null, mascot: 'tin' } as MessageHit)).toBe('/app/b1#msg-m1@7')
  expect(hitPath({ ...base, kind: 'group', botId: null, groupId: 'g1', mascot: null } as MessageHit)).toBe('/app/g/g1#msg-m1@7')
  expect(hitPath({ ...base, kind: 'api', botId: 'b1', groupId: null, mascot: 'tin' } as MessageHit)).toBe('/app/b1?api=th1#msg-m1@7')
})

test('revealMessage: thêm .msg-flash 2 giây rồi gỡ; tin chưa có thì trả false', () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="msg-m1"></div>'
  expect(revealMessage('m2')).toBe(false)
  expect(revealMessage('m1')).toBe(true)
  const el = document.getElementById('msg-m1')!
  expect(el.classList.contains('msg-flash')).toBe(true)
  vi.advanceTimersByTime(2000)
  expect(el.classList.contains('msg-flash')).toBe(false)
  vi.useRealTimers()
})

test('highlight: kéo dấu tổ hợp và keycap đứng sau chữ khớp vào cùng vùng tô', () => {
  expect(marks('Ha\u0300 Nội', 'ha')).toEqual(['Ha\u0300'])
  expect(marks('1\uFE0F\u20E3 đơn', '1')).toEqual(['1\uFE0F\u20E3'])
})

test('revealMessage gọi lại: timer mới thay timer cũ, class được thêm lại', () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="msg-m1"></div>'
  revealMessage('m1')
  vi.advanceTimersByTime(1500)
  revealMessage('m1')
  vi.advanceTimersByTime(1000)
  expect(document.getElementById('msg-m1')!.classList.contains('msg-flash')).toBe(true)
  vi.advanceTimersByTime(1000)
  expect(document.getElementById('msg-m1')!.classList.contains('msg-flash')).toBe(false)
  vi.useRealTimers()
})

afterEach(() => cleanup())
test('toast "Tin này không còn": hiện khi bộ đếm tăng; mount lại với bộ đếm cũ thì không hiện lại', () => {
  const a = render(<MsgGoneToast n={1} />)
  expect(document.body.textContent).not.toContain('Tin này không còn')
  a.rerender(<MsgGoneToast n={2} />)
  expect(document.body.textContent).toContain('Tin này không còn')
  a.unmount()
  render(<MsgGoneToast n={2} />)
  expect(document.body.textContent).not.toContain('Tin này không còn')
})
