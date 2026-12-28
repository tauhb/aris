import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'
import { SearchLine, type SearchCardData } from '../src/shell/SearchLine.tsx'

const results = [
  { title: 'Hướng dẫn mới về hoá đơn điện tử cho doanh nghiệp', url: 'https://www.gdt.gov.vn/a' },
  { title: 'Những điểm cần chuẩn bị khi đổi phần mềm hoá đơn', url: 'https://thuvienphapluat.vn/b' },
  { title: 'Hỏi đáp: thời điểm áp dụng quy định hoá đơn mới', url: 'http://mof.gov.vn/c' },
  { title: 'Doanh nghiệp nhỏ cần làm gì trước kỳ khai thuế quý 1', url: 'https://vnexpress.net/d' },
  { title: 'Kết quả năm', url: 'https://e.vn/5' },
  { title: '<b>Kết quả sáu</b>', url: 'javascript:alert(1)' },
]
const card = (o: Partial<SearchCardData> = {}): SearchCardData => ({ kind: 'search', id: 's1', queries: ['quy định hoá đơn điện tử mới thời điểm áp dụng', 'hướng dẫn chuẩn bị hoá đơn điện tử doanh nghiệp'], source: 'Brave', resultCount: 8, results, ...o })

test('thu gọn: "Đã tìm 2 câu · Brave · 8 kết quả"; một câu ghi "Đã tìm 1 câu"', () => {
  const { unmount } = render(<SearchLine card={card()} />)
  const head = screen.getByRole('button', { name: 'Đã tìm 2 câu · Brave · 8 kết quả' })
  expect(head.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('Câu tìm')).toBeNull()
  unmount()
  render(<SearchLine card={card({ queries: ['giá vàng'], source: 'DuckDuckGo', resultCount: 6, results: [] })} />)
  expect(screen.getByRole('button', { name: 'Đã tìm 1 câu · DuckDuckGo · 6 kết quả' })).toBeTruthy()
})

test('mở ra: câu tìm, bốn kết quả có tên miền, liên kết an toàn, "Và 4 kết quả khác"; không có câu "Bot chỉ đọc trang…"', async () => {
  const { container } = render(<SearchLine card={card()} />)
  await userEvent.click(screen.getByRole('button', { name: /Đã tìm 2 câu/ }))
  expect(screen.getAllByText('Câu tìm')).toHaveLength(2)
  expect(screen.getByText('quy định hoá đơn điện tử mới thời điểm áp dụng')).toBeTruthy()
  const links = screen.getAllByRole('link')
  expect(links.map((a) => a.textContent)).toEqual(results.slice(0, 4).map((r) => r.title))
  for (const a of links) {
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer nofollow')
  }
  expect([...container.querySelectorAll('.sl-host')].map((h) => h.textContent)).toEqual(['gdt.gov.vn', 'thuvienphapluat.vn', 'mof.gov.vn', 'vnexpress.net'])
  expect(container.textContent).not.toContain('Bot chỉ đọc trang')
  // Còn kết quả đã lưu: bấm để xem thêm; phần runtime không lưu thì chỉ đếm.
  await userEvent.click(screen.getByRole('button', { name: 'Và 4 kết quả khác' }))
  expect(screen.getAllByRole('link')).toHaveLength(5)
  expect(screen.getByText('Và 2 kết quả khác').tagName).toBe('SPAN')
  // Đường dẫn không phải http/https: chữ thường, không bấm được; tiêu đề hiện nguyên văn.
  const bad = screen.getByText('<b>Kết quả sáu</b>')
  expect(bad.closest('a')).toBeNull()
  expect(container.querySelector('a[href^="javascript"]')).toBeNull()
  expect(container.querySelector('b b')).toBeNull()
})

test('Transcript vẽ thẻ search thành dòng tìm kiếm', () => {
  const m = { id: 'm1', seq: 1, role: 'system' as const, runId: 'r1', blocks: [{ type: 'card' as const, card: card() as unknown as Record<string, unknown> }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  const { container } = render(<Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: [m] }} />)
  expect(container.querySelector('#msg-m1 .search-line')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Đã tìm 2 câu · Brave · 8 kết quả' })).toBeTruthy()
})
