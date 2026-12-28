import { expect, test } from 'vitest'
import { cardFromBlock, cardOut } from '../src/member/cards.ts'

const base = { kind: 'tool-approval', id: 'c1', botId: 'b1', tool: 'shell', summary: 'sudo rm -rf /etc', source: 'shell_guard', state: 'waiting' }

test('thẻ lưới chặn ra kênh: không có nút duyệt, tiêu đề kèm nhãn, không lộ lệnh', () => {
  const c = cardFromBlock({ ...base, reason: 'Lệnh nguy hiểm · Xoá thư mục hệ thống', noAlways: true, guard: 'danger' }, 'Lan')!
  expect(c).toMatchObject({ cardKind: 'link', title: 'Lan muốn chạy lệnh · Lệnh nguy hiểm · Xoá thư mục hệ thống' })
  const out = cardOut(c, 'm1', 'https://aris.test')
  expect(out.buttons).toEqual([])
  expect(out.link).toEqual({ label: 'Mở aris', url: 'https://aris.test/app/b1' })
  expect(JSON.stringify(out)).not.toContain('rm -rf')
})

test('thẻ lưới chặn không đọc hết lệnh: cũng chỉ link', () => {
  const c = cardFromBlock({ ...base, reason: 'Không đọc hết lệnh · cần bạn xem', guard: 'unreadable' }, 'Lan')!
  expect(c).toMatchObject({ cardKind: 'link', title: 'Lan muốn chạy lệnh · Không đọc hết lệnh · cần bạn xem' })
  expect(cardOut(c, 'm1', 'https://aris.test').buttons).toEqual([])
})

test('thẻ duyệt tool thường vẫn có nút', () => {
  const c = cardFromBlock({ ...base, summary: 'ls -la', source: 'mode', reason: null }, 'Lan')!
  expect(c.cardKind).toBe('approval')
  expect(cardOut(c, 'm1', 'https://aris.test').buttons.map((b) => b.label)).toEqual(['Cho phép một lần', 'Từ chối'])
})

test('thẻ xin duyệt có nêu người chỉ có link, không có nút', () => {
  const card = { kind: 'tool-approval', id: 'c9', botId: 'b1', tool: 'request_approval', summary: 'Chốt giá', state: 'waiting', request: { title: 'Chốt giá', approvers: ['Bảo'], forwarded: false } }
  expect(cardFromBlock(card, 'Lan')!.cardKind).toBe('link')
  expect(cardFromBlock({ ...card, request: { approvers: [] } }, 'Lan')!.cardKind).toBe('approval')
})
