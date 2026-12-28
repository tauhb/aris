import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { Connections } from '../src/settings/Connections.tsx'
import { OrgConnect } from '../src/settings/OrgConnect.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

// Chữ theo bản vẽ docs/design/ket-noi (K1, K2, K3).
const at = new Date(2025, 10, 5, 9, 0)
const mine = [
  { id: 'k1', connectorId: 'cn-gmail', kind: 'google_gmail' as const, label: 'Gmail', accountLabel: 'lan@anphat.vn', status: 'ok' as const, operations: 14, createdAt: at },
  { id: 'k2', connectorId: 'cn-cal', kind: 'google_calendar' as const, label: 'Lịch Google', accountLabel: 'lan@anphat.vn', status: 'revoked' as const, operations: 0, createdAt: at },
  { id: 'k3', connectorId: 'cn-notion', kind: 'composio_app' as const, label: 'Notion', accountLabel: 'notion', status: 'ok' as const, operations: 9, createdAt: at },
]
const available = [{ id: 'cn-linear', kind: 'mcp' as const, label: 'Linear', url: 'https://mcp.linear.app/mcp', company: true }]
const apps = [
  { slug: 'slack', name: 'Slack', logo: null, description: '', connected: false },
  { slug: 'hubspot', name: 'HubSpot', logo: null, description: '', connected: false },
  { slug: 'googlesheets', name: 'Google Sheets', logo: null, description: '', connected: false },
  { slug: 'notion', name: 'Notion', logo: null, description: '', connected: true },
]

/** Cửa sổ đăng nhập giả: ghi đường dẫn mở và đường dẫn chuyển sau. */
function spyWindow() {
  const opened: string[] = []
  const win = { location: { href: '' }, close: vi.fn() }
  vi.spyOn(window, 'open').mockImplementation(((url?: string | URL) => { opened.push(String(url)); return win as unknown as Window }) as typeof window.open)
  return { opened, win }
}
afterEach(() => vi.restoreAllMocks())

const lists = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([k]) => k === 'connections.list').length

test('thành viên, công ty chưa có khoá Composio (ketnoitrong): của bạn, thêm kết nối, câu nhờ quản trị, không có dòng công ty', async () => {
  mountWith(fakeRpc({ role: 'member', conn: { mine: mine.slice(0, 2), available, composioReady: false, canAddMcp: true } }), <Connections />)
  expect(await screen.findByRole('heading', { level: 1, name: 'Kết nối của tôi' })).toBeTruthy()
  expect(screen.getByText('Bot dùng kết nối của bạn khi làm việc trong thread của bạn. Mật khẩu và token không đi qua bot.')).toBeTruthy()
  expect(screen.getByText('Của bạn')).toBeTruthy()
  expect(await screen.findByText('lan@anphat.vn · nối 05/11 · 14 thao tác')).toBeTruthy()
  expect(screen.getByText('lan@anphat.vn · Google đã thu hồi quyền')).toBeTruthy()
  expect(screen.getAllByText('Cần nối lại').length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: 'Nối lại Lịch Google' }).textContent).toBe('Nối lại')
  expect(screen.getByRole('button', { name: 'Làm mới Gmail' }).textContent).toBe('Làm mới')
  expect(screen.getByRole('button', { name: 'Ngắt Gmail' }).textContent).toBe('Ngắt')
  expect(screen.getByText('Thêm kết nối')).toBeTruthy()
  expect(screen.getByText('Máy chủ MCP của công ty')).toBeTruthy()
  expect(screen.queryByPlaceholderText('Tìm app, ví dụ Slack, HubSpot')).toBeNull()
  expect(screen.getByText('Công ty chưa bật Composio nên chưa nối được Slack, HubSpot và các app khác. Nhờ quản trị thêm khoá Composio.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Thêm nguồn' })).toBeTruthy()
  expect(screen.getByText('Máy chủ bạn tự thêm chỉ bạn dùng.')).toBeTruthy()
  expect(screen.queryByText('Kết nối của công ty')).toBeNull()
})

test('kết nối Google Drive: có chữ Google Drive và lời giải thích chỉ dùng cho Kho kiến thức', async () => {
  const drive = { id: 'cn-drive', kind: 'google_drive' as const, label: 'Google Drive', url: null, company: true }
  mountWith(fakeRpc({ role: 'member', conn: { mine: [{ id: 'k9', connectorId: 'cn-drive', kind: 'google_drive' as const, label: 'Google Drive', accountLabel: 'lan@anphat.vn', status: 'ok' as const, operations: 0, createdAt: at }], available: [{ ...drive, id: 'cn-drive2' }], composioReady: false } }), <Connections />)
  expect((await screen.findAllByText('Google Drive')).length).toBeGreaterThan(1)
  expect(screen.getByText(/Chỉ dùng cho Kho kiến thức/)).toBeTruthy()
})

test('Nối mở cửa sổ /api/connect/start; tin aris-connected cùng origin thì làm mới danh sách, origin khác hay sai dạng thì bỏ qua', async () => {
  const { opened } = spyWindow()
  const f = mountWith(fakeRpc({ role: 'member', conn: { mine: [], available, composioReady: false } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nối Linear' }))
  expect(opened).toEqual(['/api/connect/start?connector=cn-linear'])
  const before = lists(f)
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: 'https://ke-xau.vn', data: { type: 'aris-connected', connectorId: 'cn-linear' } })) })
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, data: { type: 'khac' } })) })
  await new Promise((r) => setTimeout(r, 30))
  expect(lists(f)).toBe(before)
  f.data.conn!.mine = [{ id: 'k9', connectorId: 'cn-linear', kind: 'mcp', label: 'Linear', accountLabel: 'lan', status: 'ok', operations: 3, createdAt: new Date() }]
  f.data.conn!.available = []
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, data: { type: 'aris-connected', connectorId: 'cn-linear' } })) })
  await waitFor(() => expect(lists(f)).toBe(before + 1))
  expect(await screen.findByText('lan · nối hôm nay · 3 thao tác')).toBeTruthy()
})

test('Nối lại kết nối cần nối lại mở đúng nguồn; Làm mới gọi refreshTools; Ngắt hỏi lại rồi mới ngắt', async () => {
  const { opened } = spyWindow()
  const f = mountWith(fakeRpc({ conn: { mine: mine.slice(0, 2), available: [], composioReady: true } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nối lại Lịch Google' }))
  expect(opened).toEqual(['/api/connect/start?connector=cn-cal'])
  await userEvent.click(screen.getByRole('button', { name: 'Làm mới Gmail' }))
  expect(f.calls).toContainEqual(['connections.refreshTools', { id: 'k1' }])
  await userEvent.click(screen.getByRole('button', { name: 'Ngắt Gmail' }))
  expect(f.calls.some(([k]) => k === 'connections.disconnect')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Ngắt hẳn' }))
  expect(f.calls).toContainEqual(['connections.disconnect', { id: 'k1' }])
})

test('có khoá Composio: ô tìm, app chưa nối "qua Composio"; tìm lọc; Nối app mở cửa sổ rồi chuyển sang liên kết của Composio', async () => {
  const { opened, win } = spyWindow()
  const f = mountWith(fakeRpc({ conn: { mine: [mine[2]!], available, composioReady: true }, composioApps: apps }), <Connections />)
  const search = await screen.findByPlaceholderText('Tìm app, ví dụ Slack, HubSpot')
  expect(await screen.findByText('qua Composio · nối 05/11 · 9 thao tác')).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'Nối Slack' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Nối Google Sheets' })).toBeTruthy()
  // App đã nối (Notion) không hiện ở Thêm kết nối.
  expect(screen.queryByRole('button', { name: 'Nối Notion' })).toBeNull()
  expect(screen.getAllByText('qua Composio').length).toBe(3)
  await userEvent.type(search, 'hub')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Nối Slack' })).toBeNull())
  expect(f.calls).toContainEqual(['connections.composioApps', { q: 'hub' }])
  await userEvent.click(screen.getByRole('button', { name: 'Nối HubSpot' }))
  expect(opened).toEqual(['about:blank'])
  await waitFor(() => expect(win.location.href).toBe('https://composio.test/link/hubspot'))
  expect(f.calls).toContainEqual(['connections.connectComposio', { app: 'hubspot' }])
})

test('cửa sổ bị chặn thì báo cách cho phép', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null)
  mountWith(fakeRpc({ conn: { available, composioReady: true } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nối Linear' }))
  expect(screen.getByRole('alert').textContent).toBe('Trình duyệt chặn cửa sổ đăng nhập. Cho phép cửa sổ bật lên cho aris rồi bấm lại.')
})

test('thêm máy chủ MCP (K2): thử khi rời ô đường dẫn, câu kết quả thử, Thêm và nối mở cửa sổ đăng nhập của máy chủ mới', async () => {
  const { opened, win } = spyWindow()
  const f = mountWith(fakeRpc({ role: 'member', conn: { composioReady: false } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Máy chủ MCP' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm máy chủ MCP' })
  const add = within(dlg).getByRole('button', { name: 'Thêm và nối' }) as HTMLButtonElement
  expect(add.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText('Tên'), 'Giao hàng Nhanh')
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn'), 'https://mcp.giaohangnhanh.vn/mcp')
  fireEvent.blur(within(dlg).getByLabelText('Đường dẫn'))
  expect(await within(dlg).findByText('Kết nối được, máy chủ cần đăng nhập')).toBeTruthy()
  expect(within(dlg).getByText('Bấm Thêm và nối, cửa sổ đăng nhập của Giao hàng Nhanh sẽ mở ra.')).toBeTruthy()
  expect(within(dlg).getByText('Chỉ bạn dùng máy chủ này. Thao tác máy chủ không khai là chỉ đọc sẽ luôn hỏi trước khi chạy.')).toBeTruthy()
  expect(f.calls).toContainEqual(['connections.probeMcp', { url: 'https://mcp.giaohangnhanh.vn/mcp' }])
  await userEvent.click(add)
  expect(f.calls).toContainEqual(['connections.addMcp', { label: 'Giao hàng Nhanh', url: 'https://mcp.giaohangnhanh.vn/mcp' }])
  await waitFor(() => expect(win.location.href).toBe('/api/connect/start?connector=mcp-moi'))
  expect(opened).toEqual(['about:blank'])
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('thử máy chủ lỗi: báo lỗi, không thêm được', async () => {
  mountWith(fakeRpc({ role: 'member', probe: { status: 'error', message: 'Địa chỉ máy chủ MCP phải là https.' } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Máy chủ MCP' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm máy chủ MCP' })
  await userEvent.type(within(dlg).getByLabelText('Tên'), 'Kho')
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn'), 'http://kho.vn/mcp')
  fireEvent.blur(within(dlg).getByLabelText('Đường dẫn'))
  expect(await within(dlg).findByText('Địa chỉ máy chủ MCP phải là https.')).toBeTruthy()
  expect((within(dlg).getByRole('button', { name: 'Thêm và nối' }) as HTMLButtonElement).disabled).toBe(true)
})

test('K3 khoá Composio: chưa có (khoatrong), nhập dạng mật khẩu có Hiện (nhapkhoa), khoá sai viền đỏ và báo (khoasai), khoá đúng thì Đã lưu', async () => {
  const f = mountWith(fakeRpc({ role: 'admin', conn: { composioReady: false } }), <OrgConnect onBack={() => {}} />)
  expect(await screen.findByText('Ứng dụng Google cho Gmail và Lịch')).toBeTruthy()
  expect(screen.getByText('Composio')).toBeTruthy()
  expect(screen.getByText('Lấy khoá ở trang Settings → API Keys của Composio. Có khoá thì mọi người nối được Slack, HubSpot và nhiều app khác.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm khoá' }))
  const input = screen.getByLabelText('Khoá API') as HTMLInputElement
  expect(input.type).toBe('password')
  expect(screen.getByText('Bấm Lưu thì aris thử khoá ngay. Khoá được mã hoá và không hiện lại.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Hiện' }))
  expect(input.type).toBe('text')
  await userEvent.type(input, 'sai')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Composio không nhận khoá này. Kiểm lại khoá rồi lưu lại.')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(input.closest('.oc-input')!.classList.contains('bad')).toBe(true)
  await userEvent.type(input, 'ck-dung')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect(f.calls).toContainEqual(['orgConnect.set', { composioKey: 'ck-dung' }])
  expect(await screen.findByRole('button', { name: 'Thay khoá Composio' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Xoá khoá Composio' })).toBeTruthy()
})

test('K3 công ty: Google, máy chủ MCP của công ty (Gỡ hỏi lại), công tắc thành viên tự thêm', async () => {
  const org = {
    googleClientId: '482193640215-k3t9.apps.googleusercontent.com', hasGoogleSecret: true, hasComposioKey: true, allowMemberMcp: true, redirectUri: 'https://aris.anphat.vn/api/connect/callback',
    servers: [{ id: 'm1', label: 'Linear', url: 'https://mcp.linear.app/mcp', login: true, connected: 5 }, { id: 'm2', label: 'Kho nội bộ', url: 'https://mcp.kho.anphat.vn/mcp', login: false, connected: 2 }],
  }
  const f = mountWith(fakeRpc({ role: 'owner', org, conn: { composioReady: true } }), <OrgConnect onBack={() => {}} />)
  expect(await screen.findByText('482193640215-k3t9.apps.googleusercontent.com')).toBeTruthy()
  expect(screen.getByText('https://aris.anphat.vn/api/connect/callback')).toBeTruthy()
  expect(screen.getAllByText('Đã lưu').length).toBe(2)
  expect(screen.getByText('Máy chủ MCP của công ty')).toBeTruthy()
  expect(screen.getByText('https://mcp.linear.app/mcp · đăng nhập OAuth · 5 người đã nối')).toBeTruthy()
  expect(screen.getByText('https://mcp.kho.anphat.vn/mcp · không cần đăng nhập · 2 người đã nối')).toBeTruthy()
  expect(screen.getByText('Thành viên tự thêm máy chủ MCP')).toBeTruthy()
  expect(screen.getByText('Máy chủ thành viên tự thêm chỉ người đó dùng. Thao tác ghi vẫn phải duyệt.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ Linear' }))
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ hẳn' }))
  expect(f.calls).toContainEqual(['orgConnect.removeServer', { id: 'm1' }])
  await waitFor(() => expect(screen.queryByText('https://mcp.linear.app/mcp · đăng nhập OAuth · 5 người đã nối')).toBeNull())
  await userEvent.click(screen.getByRole('switch', { name: 'Thành viên tự thêm máy chủ MCP' }))
  expect(f.calls).toContainEqual(['orgConnect.set', { allowMemberMcp: false }])
  await userEvent.click(screen.getByRole('button', { name: 'Thay Client secret' }))
  await userEvent.type(screen.getByLabelText('Client secret'), 'gcs-moi')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect(f.calls).toContainEqual(['orgConnect.set', { googleClientSecret: 'gcs-moi' }])
})

// GĐ 5D B4, B5i (bản vẽ cd-ket-noi, cd-quan-tri).
const COMPANY = {
  shared: [
    { id: 's1', kind: 'composio_app' as const, label: 'Google Drive', account: 'ketoan@anphat.vn', permissions: ['read' as const], scopeText: 'Phòng Kế toán' },
    { id: 's2', kind: 'google_gmail' as const, label: 'Gmail hỗ trợ khách', account: 'hotro@anphat.vn', permissions: ['read' as const, 'write' as const, 'send' as const], scopeText: 'Toàn công ty' },
    { id: 's3', kind: 'google_calendar' as const, label: 'Lịch Google', account: 'lich@anphat.vn', permissions: ['read' as const, 'write' as const], scopeText: 'space Kế toán' },
  ],
  policies: [
    { appKey: 'slack', label: 'Slack', kind: 'composio_app' as const, blocked: false, companyOnly: false, noMemberConnect: true },
    { appKey: 'notion', label: 'Notion', kind: 'composio_app' as const, blocked: false, companyOnly: true, noMemberConnect: false },
    { appKey: 'hubspot', label: 'HubSpot', kind: 'composio_app' as const, blocked: true, companyOnly: false, noMemberConnect: false },
  ],
}

test('B4: tab Công ty có kết nối chung kèm quyền đậm và quy định có khoá', async () => {
  mountWith(fakeRpc({ role: 'member', conn: { mine: mine.slice(0, 1), available: [], composioReady: true }, company: COMPANY }), <Connections />)
  expect(await screen.findByRole('tab', { name: 'Của tôi 1' })).toBeTruthy()
  await userEvent.click(await screen.findByRole('tab', { name: 'Công ty 3' }))
  expect(screen.getByText('Kết nối chung bạn được dùng')).toBeTruthy()
  const gm = screen.getByText('Gmail hỗ trợ khách').closest('.kn-row') as HTMLElement
  expect(within(gm).getByText('Đọc, ghi, gửi').tagName).toBe('B')
  expect(gm.textContent).toContain('hotro@anphat.vn · Toàn công ty')
  expect(within(screen.getByText('Google Drive').closest('.kn-row') as HTMLElement).getByText('Chỉ đọc')).toBeTruthy()
  expect((screen.getByText('Lịch Google').closest('.kn-row') as HTMLElement).textContent).toContain('Đọc, ghi · lich@anphat.vn · space Kế toán')
  expect(screen.getByText('Quy định của công ty')).toBeTruthy()
  const slack = screen.getByText('Slack').closest('.kn-row') as HTMLElement
  expect(within(slack).getByText('Công ty không cho tự kết nối Slack').tagName).toBe('B')
  expect(slack.textContent).toContain('vẫn dùng được đến khi quản trị thu hồi')
  expect(within(screen.getByText('Notion').closest('.kn-row') as HTMLElement).getByText('Chỉ dùng kết nối của công ty')).toBeTruthy()
  expect(within(screen.getByText('HubSpot').closest('.kn-row') as HTMLElement).getByText('Admin chặn')).toBeTruthy()
  for (const n of ['Slack', 'Notion', 'HubSpot']) expect((screen.getByText(n).closest('.kn-row') as HTMLElement).querySelectorAll('svg').length).toBeGreaterThanOrEqual(3)
})

test('B5i: quản trị thấy dòng Quản trị công ty ở đầu Kết nối, bấm sang /admin/connections; Slack khoá trong Thêm kết nối', async () => {
  mountWith(fakeRpc({ role: 'owner', conn: { mine: mine.slice(0, 1), available: [], composioReady: true }, composioApps: [
    { slug: 'googledrive', name: 'Google Drive', logo: null, description: '', connected: false },
    { slug: 'slack', name: 'Slack', logo: null, description: '', connected: false, locked: 'no_member_connect' as const },
  ] }), <Connections />)
  const link = await screen.findByRole('button', { name: /Quản trị công ty/ })
  expect(within(link).getByText('Thành viên, kho skill và kết nối của công ty đã chuyển sang trang quản trị.')).toBeTruthy()
  const slack = (await screen.findByText('Slack')).closest('.kn-row') as HTMLElement
  expect(slack.getAttribute('title')).toBe('Công ty không cho tự kết nối Slack. Nhờ quản trị dùng kết nối của công ty.')
  expect(within(slack).queryByRole('button')).toBeNull()
  expect(screen.getByRole('button', { name: 'Nối Google Drive' })).toBeTruthy()
  await userEvent.click(link)
  expect(location.pathname).toBe('/admin/connections')
  history.replaceState(null, '', '/')
})

test('B5i: thành viên không thấy dòng Quản trị công ty', async () => {
  mountWith(fakeRpc({ role: 'member', conn: { mine: mine.slice(0, 1), available: [], composioReady: false } }), <Connections />)
  await screen.findByRole('heading', { level: 1, name: 'Kết nối của tôi' })
  await screen.findByText('Của bạn')
  expect(screen.queryByText('Quản trị công ty')).toBeNull()
})

test('B4: kết nối chung quyền Đọc và Gửi hiện "Đọc, gửi" (permText dùng chung từ contracts)', async () => {
  const company = { ...COMPANY, shared: [{ ...COMPANY.shared[0]!, permissions: ['read' as const, 'send' as const] }] }
  mountWith(fakeRpc({ role: 'member', conn: { mine: mine.slice(0, 1), available: [], composioReady: true }, company }), <Connections />)
  await userEvent.click(await screen.findByRole('tab', { name: /^Công ty/ }))
  const row = (await screen.findByText('Google Drive')).closest('.kn-row') as HTMLElement
  expect(within(row).getByText('Đọc, gửi').tagName).toBe('B')
})
