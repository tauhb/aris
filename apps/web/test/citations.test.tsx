import { cleanup, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { CitationPanel, citedMarkdown, SourcesLine } from '../src/shell/Citations.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const items = [
  { n: 1, sourceId: 's1', chunkId: 'c7', collectionId: 'k1', title: 'Chính sách đổi trả và bảo hành.docx', loc: { heading: 'Mục 3' } },
  { n: 2, sourceId: 's2', chunkId: 'mat', collectionId: 'k1', title: 'Câu hỏi giao hàng', loc: {} },
]

test('citedMarkdown tách số hợp lệ, giữ số lạ là chữ', () => {
  expect(citedMarkdown('Đổi được [1]. Phí [1, 2]. Mảng a[0] và [9].', items)).toEqual(['Đổi được ', { n: 1 }, '. Phí ', { n: 1 }, { n: 2 }, '. Mảng a[0] và [9].'])
})

test('citedMarkdown không biến code thành chip', () => {
  expect(citedMarkdown('Gọi `f [1]` rồi [2].', items)).toEqual(['Gọi `f [1]` rồi ', { n: 2 }, '.'])
})

test('dòng Nguồn liệt kê và mở panel', async () => {
  let opened = 0
  mountWith(fakeRpc(), <SourcesLine items={items} onOpen={(n) => { opened = n }} />)
  expect(screen.getByRole('button', { name: /\[1\] Chính sách đổi trả và bảo hành\.docx · Mục 3/ })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /\[2\] Câu hỏi giao hàng/ }))
  expect(opened).toBe(2)
})

test('panel đọc đoạn qua kb.chunk, có link mở tài liệu tới đúng đoạn', async () => {
  const f = mountWith(fakeRpc(), <CitationPanel item={items[0]!} onClose={() => {}} />)
  expect(await screen.findByText(/Trong 7 ngày kể từ ngày nhận hàng/)).toBeTruthy()
  expect(screen.getByRole('complementary', { name: 'Trích dẫn' })).toBeTruthy()
  expect(screen.getByText('Sản phẩm và bảng giá · Mục 3. Đổi trả trong 7 ngày · đoạn 7')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Mở tài liệu' }).getAttribute('href')).toBe('/app/knowledge/k1/s1#chunk-c7')
  expect(screen.getByText('Chữ đoạn được giải mã khi mở, theo quyền của người xem.')).toBeTruthy()
  expect(f.calls).toContainEqual(['kb.chunk', { chunkId: 'c7' }])
})

test('nút đóng gọi onClose', async () => {
  const onClose = vi.fn()
  mountWith(fakeRpc(), <CitationPanel item={items[0]!} onClose={onClose} />)
  await userEvent.click(screen.getByRole('button', { name: 'Đóng panel trích dẫn' }))
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('nguồn đã xoá báo rõ', async () => {
  mountWith(fakeRpc(), <CitationPanel item={items[1]!} onClose={() => {}} />)
  await waitFor(() => expect(screen.getByText('Nguồn đã xoá hoặc anh không có quyền xem.')).toBeTruthy())
})

test('điện thoại: màn toàn trang có nút quay lại và các nguồn khác', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), addEventListener() {}, removeEventListener() {} }))
  const onClose = vi.fn()
  let opened = 0
  mountWith(fakeRpc(), <CitationPanel item={items[0]!} others={items} onOpen={(n) => { opened = n }} onClose={onClose} />)
  expect(screen.queryByRole('button', { name: 'Đóng panel trích dẫn' })).toBeNull()
  expect(screen.getByText('Các nguồn khác trong câu trả lời')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /Câu hỏi giao hàng/ }))
  expect(opened).toBe(2)
  await userEvent.click(screen.getByRole('button', { name: 'Quay lại hội thoại' }))
  expect(onClose).toHaveBeenCalledTimes(1)
})
