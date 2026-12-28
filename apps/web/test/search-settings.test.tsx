import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { Connections } from '../src/settings/Connections.tsx'
import { OrgConnect } from '../src/settings/OrgConnect.tsx'
import { fmtHm } from '../src/lib/time.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

// Bản vẽ docs/design/tim-kiem-bieu-do B1 (timkiem-*, nhapkhoa-*, khoasai-*): chữ nguyên văn.
const AT = '2026-11-08T02:58:00.000Z'
const drawing = () => ({
  chain: (['brave', 'tavily', 'deepseek', 'duckduckgo'] as const).map((source) => ({ source, enabled: true })),
  hasBraveKey: true, hasTavilyKey: false, deepseekReady: true,
  errors: { brave: { at: AT, message: 'Brave báo hết hạn mức tháng này' } },
})
const block = async () => { const ws = within(await screen.findByRole('region', { name: 'Tìm kiếm web' })); await ws.findByText('DuckDuckGo'); return ws }
const names = (ws: Awaited<ReturnType<typeof block>>) => ws.getAllByText(/^(Brave|Tavily|DeepSeek|DuckDuckGo)$/).map((e) => e.textContent)
const chainCalls = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([k]) => k === 'orgSearch.setChain').map(([, v]) => (v as { chain: unknown }).chain)

test('thành viên không thấy khối Tìm kiếm web, không gọi orgSearch', async () => {
  const f = mountWith(fakeRpc({ role: 'member', conn: { composioReady: false } }), <Connections />)
  expect(await screen.findByText(/Công ty chưa bật Composio/)).toBeTruthy()
  expect(screen.queryByText('Tìm kiếm web')).toBeNull()
  expect(screen.queryByText('Kết nối của công ty')).toBeNull()
  expect(f.calls.some(([k]) => String(k).startsWith('orgSearch'))).toBe(false)
})

test('quản trị: khối nằm dưới Composio, bốn nguồn theo thứ tự với trạng thái như bản vẽ', async () => {
  mountWith(fakeRpc({ role: 'admin', search: drawing() }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  expect(ws.getByText('Bot tìm theo thứ tự dưới đây. Nguồn tắt, chưa có khoá hay đang lỗi thì aris tự chuyển sang nguồn kế tiếp.')).toBeTruthy()
  // Dưới Composio, trên Máy chủ MCP của công ty.
  const heads = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
  expect(heads.indexOf('Tìm kiếm web')).toBe(heads.indexOf('Composio') + 1)
  expect(heads.indexOf('Máy chủ MCP của công ty')).toBe(heads.indexOf('Tìm kiếm web') + 1)
  expect(names(ws)).toEqual(['Brave', 'Tavily', 'DeepSeek', 'DuckDuckGo'])
  expect(ws.getByText(`Lỗi lần gần nhất: Brave báo hết hạn mức tháng này · ${fmtHm(AT)}`)).toBeTruthy()
  expect(ws.getByText('Khoá đã lưu')).toBeTruthy()
  expect(ws.getByText('Chưa có khoá')).toBeTruthy()
  expect(ws.getByText('Lấy khoá ở app.tavily.com')).toBeTruthy()
  expect(ws.queryByText(/mục API Keys/)).toBeNull()
  expect(ws.getAllByText('Dùng được')).toHaveLength(2)
  expect(ws.getByText('Dùng key DeepSeek trong Models')).toBeTruthy()
  expect(ws.getByText('Không cần khoá · hay bị DuckDuckGo chặn, nên tắt sẵn')).toBeTruthy()
  expect(ws.getByRole('button', { name: 'Thay khoá Brave' })).toBeTruthy()
  expect(ws.getByRole('button', { name: 'Xoá khoá Brave' })).toBeTruthy()
  expect(ws.getByRole('button', { name: 'Thêm khoá Tavily' }).textContent).toBe('Thêm khoá')
  // Nguồn chưa có khoá: công tắc mờ, tắt.
  const tav = ws.getByRole('switch', { name: 'Bật Tavily' }) as HTMLInputElement
  expect(tav.disabled).toBe(true); expect(tav.checked).toBe(false)
  for (const n of ['Brave', 'DeepSeek', 'DuckDuckGo']) expect((ws.getByRole('switch', { name: `Bật ${n}` }) as HTMLInputElement).checked).toBe(true)
  // Nút lên của dòng đầu và nút xuống của dòng cuối mờ.
  expect((ws.getByRole('button', { name: 'Đưa Brave lên' }) as HTMLButtonElement).disabled).toBe(true)
  expect((ws.getByRole('button', { name: 'Đưa DuckDuckGo xuống' }) as HTMLButtonElement).disabled).toBe(true)
})

test('quản trị đổi thứ tự và tắt nguồn: luôn gửi đủ bốn nguồn', async () => {
  const f = mountWith(fakeRpc({ role: 'owner', search: drawing() }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Đưa DuckDuckGo lên' }))
  await waitFor(() => expect(names(ws)).toEqual(['Brave', 'Tavily', 'DuckDuckGo', 'DeepSeek']))
  expect(chainCalls(f).at(-1)).toEqual([
    { source: 'brave', enabled: true }, { source: 'tavily', enabled: true }, { source: 'duckduckgo', enabled: true }, { source: 'deepseek', enabled: true },
  ])
  await userEvent.click(ws.getByRole('button', { name: 'Đưa Brave xuống' }))
  await waitFor(() => expect(names(ws)).toEqual(['Tavily', 'Brave', 'DuckDuckGo', 'DeepSeek']))
  await userEvent.click(ws.getByRole('switch', { name: 'Bật DeepSeek' }))
  await waitFor(() => expect((ws.getByRole('switch', { name: 'Bật DeepSeek' }) as HTMLInputElement).checked).toBe(false))
  expect(chainCalls(f).at(-1)).toEqual([
    { source: 'tavily', enabled: true }, { source: 'brave', enabled: true }, { source: 'duckduckgo', enabled: true }, { source: 'deepseek', enabled: false },
  ])
  expect(chainCalls(f).every((c) => (c as unknown[]).length === 4)).toBe(true)
})

test('khoá Tavily: chưa có, đang nhập (Hiện, Lưu, Huỷ), lưu thì xoá khoá khỏi ô và bật được công tắc', async () => {
  const f = mountWith(fakeRpc({ role: 'admin', search: drawing() }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Thêm khoá Tavily' }))
  const box = ws.getByLabelText('Khoá Tavily') as HTMLInputElement
  expect(box.type).toBe('password')
  expect(ws.getByText('Bấm Lưu thì aris thử khoá với Tavily ngay. Khoá được mã hoá và không hiện lại.')).toBeTruthy()
  expect(ws.queryByRole('button', { name: 'Thêm khoá Tavily' })).toBeNull()
  await userEvent.type(box, 'tvly-khoa-dung')
  await userEvent.click(ws.getByRole('button', { name: 'Hiện' }))
  expect(box.type).toBe('text')
  expect(ws.getByRole('button', { name: 'Ẩn' })).toBeTruthy()
  // Huỷ: đóng ô, không gửi.
  await userEvent.click(ws.getByRole('button', { name: 'Huỷ' }))
  expect(ws.queryByLabelText('Khoá Tavily')).toBeNull()
  expect(f.calls.some(([k]) => k === 'orgSearch.setKey')).toBe(false)
  await userEvent.click(ws.getByRole('button', { name: 'Thêm khoá Tavily' }))
  const box2 = ws.getByLabelText('Khoá Tavily') as HTMLInputElement
  expect(box2.value).toBe('')
  await userEvent.type(box2, 'tvly-khoa-dung')
  await userEvent.click(ws.getByRole('button', { name: 'Lưu' }))
  // Khoá rời state ngay khi gửi, trước khi máy chủ trả lời.
  expect(box2.value).toBe('')
  expect(f.calls.find(([k]) => k === 'orgSearch.setKey')?.[1]).toEqual({ source: 'tavily', key: 'tvly-khoa-dung' })
  await waitFor(() => expect(ws.queryByLabelText('Khoá Tavily')).toBeNull())
  expect(document.body.innerHTML).not.toContain('tvly-khoa-dung')
  const sw = ws.getByRole('switch', { name: 'Bật Tavily' }) as HTMLInputElement
  expect(sw.disabled).toBe(false); expect(sw.checked).toBe(true)
  expect(ws.getAllByText('Khoá đã lưu')).toHaveLength(2)
})

test('khoá Brave sai: viền đỏ và câu của máy chủ, ô vẫn mở và trống', async () => {
  mountWith(fakeRpc({ role: 'admin', search: drawing() }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Thay khoá Brave' }))
  expect(ws.queryByRole('button', { name: 'Thay khoá Brave' })).toBeNull()
  const box = ws.getByLabelText('Khoá Brave') as HTMLInputElement
  await userEvent.type(box, 'sai')
  await userEvent.click(ws.getByRole('button', { name: 'Lưu' }))
  expect((await ws.findByRole('alert')).textContent).toBe('Brave không nhận khoá này. Kiểm lại khoá rồi lưu lại.')
  expect(box.getAttribute('aria-invalid')).toBe('true')
  expect(box.closest('.oc-input')?.classList.contains('bad')).toBe(true)
  expect(box.value).toBe('')
  expect(ws.queryByText(/Bấm Lưu thì aris thử khoá/)).toBeNull()
  // Huỷ: lỗi đi cùng ô, không còn ở đâu khác; mở lại ô thì sạch.
  await userEvent.click(ws.getByRole('button', { name: 'Huỷ' }))
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.click(ws.getByRole('button', { name: 'Thay khoá Brave' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(ws.getByLabelText('Khoá Brave').getAttribute('aria-invalid')).toBe('false')
})

test('không gọi được nhà cung cấp: câu chung, không viền đỏ, không lộ chữ của máy chủ', async () => {
  mountWith(fakeRpc({ role: 'admin', search: drawing() }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Thêm khoá Tavily' }))
  const box = ws.getByLabelText('Khoá Tavily') as HTMLInputElement
  await userEvent.type(box, 'mang')
  await userEvent.click(ws.getByRole('button', { name: 'Lưu' }))
  expect((await ws.findByRole('alert')).textContent).toBe('Chưa thử được khoá với Tavily. Thử lại sau.')
  expect(box.getAttribute('aria-invalid')).toBe('false')
  expect(box.closest('.oc-input')?.classList.contains('bad')).toBe(false)
  expect(screen.queryByText(/Không gọi được/)).toBeNull()
})

test('xoá khoá Brave phải bấm Xoá hẳn', async () => {
  const f = mountWith(fakeRpc({ role: 'admin', search: drawing() }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Xoá khoá Brave' }))
  expect(f.calls.some(([k]) => k === 'orgSearch.setKey')).toBe(false)
  await userEvent.click(ws.getByRole('button', { name: 'Xoá hẳn' }))
  await waitFor(() => expect(f.calls.find(([k]) => k === 'orgSearch.setKey')?.[1]).toEqual({ source: 'brave', key: null }))
  await waitFor(() => expect((ws.getByRole('switch', { name: 'Bật Brave' }) as HTMLInputElement).disabled).toBe(true))
  expect(ws.getByRole('button', { name: 'Thêm khoá Brave' })).toBeTruthy()
})

test('đổi thứ tự liên tiếp: gửi tuần tự, không chồng lời gọi, thứ tự cuối cùng thắng', async () => {
  // Lời gọi đầu giữ ở cổng tới khi ba thao tác xong: không phụ thuộc máy nhanh hay chậm.
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const f = mountWith(fakeRpc({ role: 'admin', search: drawing(), searchChainGate: gate }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Đưa DuckDuckGo lên' }))
  await userEvent.click(ws.getByRole('button', { name: 'Đưa DuckDuckGo lên' }))
  await userEvent.click(ws.getByRole('switch', { name: 'Bật Brave' }))
  expect(names(ws)).toEqual(['Brave', 'DuckDuckGo', 'Tavily', 'DeepSeek'])
  // Lời gọi đầu đang chạy: hai thao tác sau chưa gửi.
  await waitFor(() => expect(chainCalls(f)).toHaveLength(1))
  open()
  await waitFor(() => expect(chainCalls(f).at(-1)).toEqual([
    { source: 'brave', enabled: false }, { source: 'duckduckgo', enabled: true }, { source: 'tavily', enabled: true }, { source: 'deepseek', enabled: true },
  ]))
  await new Promise((r) => setTimeout(r, 150))
  expect(f.data.searchChainMax).toBe(1)
  // Hai thao tác sau gộp thành một lời gọi.
  expect(chainCalls(f)).toHaveLength(2)
  expect(names(ws)).toEqual(['Brave', 'DuckDuckGo', 'Tavily', 'DeepSeek'])
  expect((ws.getByRole('switch', { name: 'Bật Brave' }) as HTMLInputElement).checked).toBe(false)
})

test('lưu thứ tự lỗi: trả về thứ tự cũ và báo một dòng', async () => {
  mountWith(fakeRpc({ role: 'admin', search: drawing(), searchChainError: new TypeError('Failed to fetch') }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Đưa DuckDuckGo lên' }))
  expect((await ws.findByRole('alert')).textContent).toBe('Không lưu được thứ tự nguồn. Thử lại sau.')
  expect(names(ws)).toEqual(['Brave', 'Tavily', 'DeepSeek', 'DuckDuckGo'])
  expect(screen.queryByText(/Failed to fetch/)).toBeNull()
})

test('đổi thứ tự giữ focus ở nút vừa bấm của dòng đó và đọc vị trí mới', async () => {
  mountWith(fakeRpc({ role: 'admin', search: drawing() }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  await userEvent.click(ws.getByRole('button', { name: 'Đưa Tavily lên' }))
  await waitFor(() => expect(names(ws)).toEqual(['Tavily', 'Brave', 'DeepSeek', 'DuckDuckGo']))
  expect(screen.getByText('Tavily lên vị trí 1').getAttribute('aria-live') ?? screen.getByText('Tavily lên vị trí 1').closest('[aria-live]')?.getAttribute('aria-live')).toBe('polite')
  // Tavily đã ở đầu, nút lên mờ: focus sang nút xuống của chính dòng đó.
  await waitFor(() => expect(document.activeElement).toBe(ws.getByRole('button', { name: 'Đưa Tavily xuống' })))
  await userEvent.click(ws.getByRole('button', { name: 'Đưa Brave xuống' }))
  await waitFor(() => expect(names(ws)).toEqual(['Tavily', 'DeepSeek', 'Brave', 'DuckDuckGo']))
  expect(screen.getByText('Brave xuống vị trí 3')).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(ws.getByRole('button', { name: 'Đưa Brave xuống' })))
})

test('công tắc mờ có lý do đọc được; DeepSeek chưa có khoá chỉ sang Models; Brave gợi ý không kèm tên miền', async () => {
  mountWith(fakeRpc({ role: 'admin', search: { ...drawing(), hasBraveKey: false, deepseekReady: false, errors: {} } }), <OrgConnect onBack={() => {}} />)
  const ws = await block()
  const tav = ws.getByRole('switch', { name: 'Bật Tavily' })
  expect(document.getElementById(tav.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Chưa có khoá')
  expect(ws.getByText('Chưa có khoá DeepSeek')).toBeTruthy()
  expect(ws.getByText('Thêm khoá DeepSeek ở mục Models để dùng nguồn này')).toBeTruthy()
  expect(ws.queryByText('Dùng key DeepSeek trong Models')).toBeNull()
  expect(document.getElementById(ws.getByRole('switch', { name: 'Bật DeepSeek' }).getAttribute('aria-describedby') ?? '')?.textContent).toBe('Chưa có khoá DeepSeek')
  expect(ws.getByText('Lấy khoá trong trang quản lý Brave Search API')).toBeTruthy()
  expect(ws.getByRole('switch', { name: 'Bật DuckDuckGo' }).getAttribute('aria-describedby')).toBeNull()
})

test('đang tải rồi lỗi tải: có Thử lại, bấm thì tải lại được', async () => {
  mountWith(fakeRpc({ role: 'admin', searchGetFails: 1 }), <OrgConnect onBack={() => {}} />)
  const region = within(await screen.findByRole('region', { name: 'Tìm kiếm web' }))
  expect(region.getByText('Đang tải…')).toBeTruthy()
  expect((await region.findByRole('alert')).textContent).toContain('Không tải được cài đặt tìm kiếm.')
  expect(screen.queryByText(/Failed to fetch/)).toBeNull()
  await userEvent.click(region.getByRole('button', { name: 'Thử lại' }))
  expect(await region.findByText('DuckDuckGo')).toBeTruthy()
  expect(region.queryByRole('alert')).toBeNull()
})
