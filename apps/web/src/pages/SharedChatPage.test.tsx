import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { SharedChatPage } from './SharedChatPage.tsx'

const chat = {
  botName: 'Tín', mascot: 'tron', takenAt: '2026-12-06T09:20:00.000Z',
  messages: [
    { id: 'm1', role: 'user', at: '2026-12-06T08:57:00.000Z', text: 'Tổng hợp công nợ.', cards: [], files: [] },
    { id: 'm2', role: 'bot', at: '2026-12-06T08:58:00.000Z', text: 'Có **14** khách. Xem [báo cáo](https://example.com/x).\n\n```mermaid\ngraph TD; A-->B\n```', files: ['bao-cao.xlsx'], cards: [
      { kind: 'hidden' },
      { kind: 'search', id: 's1', queries: ['công nợ'], source: 'Brave', resultCount: 1, results: [{ title: 'Kết quả', url: 'https://example.com/r' }] },
      { kind: 'drafts', id: 'd1', type: 'post', platform: 'facebook', chosen: null, edited: {}, variants: [{ label: 'Vui', body: 'Đà Nẵng ơi' }, { label: 'Ngắn', body: 'Mở cửa' }] },
      { kind: 'citations', items: [{ title: 'Sổ công nợ' }] },
      { kind: 'plot', id: 'p1', title: 'Công nợ theo tuần', plotKind: 'bar', x: 'tuan', y: ['no'], rows: [{ tuan: 'T1', no: 3 }, { tuan: 'T2', no: 5 }], rowCount: 2 },
      { kind: 'tro-ly-la', foo: 1 },
      { kind: 'plot', id: 'bad' },
    ] },
  ],
}
const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

test('gọi /public/share/<key> không cookie; vẽ tin, dòng ẩn, thẻ chỉ đọc, đầu và chân trang', async () => {
  fetchMock.mockResolvedValue(res(200, chat))
  render(<SharedChatPage keyId="abcdefghijklmnop1234" />)
  expect((await screen.findAllByText('Một thẻ không được chia sẻ')).length).toBeGreaterThanOrEqual(3)
  const [url, init] = fetchMock.mock.calls[0]!
  expect(url).toBe('/public/share/abcdefghijklmnop1234')
  expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' })
  expect(screen.getByText(/^Bản chụp lúc \d\d:\d\d \d\d\/\d\d\/\d{4} · chỉ đọc$/)).toBeTruthy()
  expect(screen.getByText(/^Người dùng · /)).toBeTruthy()
  expect(screen.getByText('Tổng hợp công nợ.')).toBeTruthy()
  expect(screen.getByText('bao-cao.xlsx')).toBeTruthy()
  expect(screen.getByText('Sổ công nợ')).toBeTruthy()
  expect(screen.getByText('Tạo bằng aris')).toBeTruthy()
  // thẻ drafts chỉ đọc: giữ tab, không có nút nào
  expect(screen.getAllByRole('tab').length).toBe(2)
  expect(screen.queryByRole('button', { name: /Chép/ })).toBeNull()
  expect(screen.getByText('Công nợ theo tuần')).toBeTruthy()
  // thẻ lạ và thẻ plot hỏng đều thành dòng mờ, trang không sập
  expect(screen.getAllByText('Một thẻ không được chia sẻ').length).toBeGreaterThanOrEqual(3)
  // mermaid hiện dạng code, không dựng sơ đồ
  expect(screen.getByText(/graph TD/)).toBeTruthy()
  expect(document.querySelector('.mermaid, svg[id^="mmd"]')).toBeNull()
  expect(screen.queryByRole('button', { name: /Dùng bản này/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Sửa/ })).toBeNull()
  const a = screen.getByRole('link', { name: 'báo cáo' })
  expect(a.getAttribute('target')).toBe('_blank')
  expect(a.getAttribute('rel')).toContain('noreferrer')
  expect(a.getAttribute('rel')).toContain('noopener')
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('404 hiện đúng chữ "Link này không còn dùng được"', async () => {
  fetchMock.mockResolvedValue(res(404, { code: 'GONE' }))
  render(<SharedChatPage keyId="abcdefghijklmnop1234" />)
  expect(await screen.findByText('Link này không còn dùng được')).toBeTruthy()
})

test('429 và lỗi mạng hiện câu báo lỗi, không im lặng', async () => {
  fetchMock.mockResolvedValue(res(429))
  const { unmount } = render(<SharedChatPage keyId="abcdefghijklmnop1234" />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/quá nhiều/)
  unmount()
  fetchMock.mockRejectedValue(new TypeError('offline'))
  render(<SharedChatPage keyId="abcdefghijklmnop1234" />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/Không tải được/)
})

test('gắn meta referrer và robots khi mở, gỡ khi rời trang', async () => {
  fetchMock.mockResolvedValue(res(200, chat))
  const { unmount } = render(<SharedChatPage keyId="abcdefghijklmnop1234" />)
  await waitFor(() => expect(document.head.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe('no-referrer'))
  expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex')
  unmount()
  expect(document.head.querySelector('meta[name="referrer"]')).toBeNull()
  expect(document.head.querySelector('meta[name="robots"]')).toBeNull()
})
