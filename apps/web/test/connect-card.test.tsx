import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { BotConnections } from '../src/shell/BotConnections.tsx'
import { ConnectCard, type ConnectRequest } from '../src/shell/ConnectCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { parseUseTool, ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

// Chữ theo bản vẽ docs/design/ket-noi (K4, K5).
const since = () => new Date(Date.now() - 60_000).toISOString()
const card = (over: Partial<ConnectRequest> = {}): ConnectRequest => ({ kind: 'connect', id: 'cc1', botId: 'b1', connectorId: 'cn-gmail', personId: 'u1', label: 'Gmail', state: 'waiting', since: since(), ...over })
const gmailAvail = { conn: { available: [{ id: 'cn-gmail', kind: 'google_gmail' as const, label: 'Gmail', url: null, company: true }] } }
afterEach(() => vi.restoreAllMocks())

test('thẻ Nối Gmail của chính mình: chữ đúng bản vẽ; Nối Gmail mở cửa sổ; nối xong (aris-connected cùng origin) thành Đã nối', async () => {
  const opened: string[] = []
  vi.spyOn(window, 'open').mockImplementation(((u?: string) => { opened.push(String(u)); return { location: { href: '' }, close() {} } as unknown as Window }) as typeof window.open)
  mountWith(fakeRpc(gmailAvail), <ConnectCard card={card()} botName="Tín" botMascot="tin" />)
  expect(await screen.findByRole('heading', { name: /Tín cần Gmail của bạn/ })).toBeTruthy()
  expect(await screen.findByText('đang chờ bạn · 1 phút')).toBeTruthy()
  expect(await screen.findByText('Đọc, tìm và gửi thư từ hộp thư của bạn')).toBeTruthy()
  expect(screen.getByText('Kết nối là của bạn. Tín chỉ dùng nó trong thread của bạn, thư gửi đi luôn hỏi bạn trước.')).toBeTruthy()
  expect(screen.getByText('Nối xong Tín làm tiếp. Tín chờ tối đa 24 giờ.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Không nối' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Nối Gmail' }))
  expect(opened).toEqual(['/api/connect/start?connector=cn-gmail'])
  // Nguồn khác nối xong không đụng thẻ này.
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, data: { type: 'aris-connected', connectorId: 'cn-khac' } })) })
  expect(screen.getByRole('button', { name: 'Nối Gmail' })).toBeTruthy()
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: 'https://ke-xau.vn', data: { type: 'aris-connected', connectorId: 'cn-gmail' } })) })
  expect(screen.getByRole('button', { name: 'Nối Gmail' })).toBeTruthy()
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, data: { type: 'aris-connected', connectorId: 'cn-gmail' } })) })
  expect(await screen.findByText(/Đã nối/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Nối Gmail' })).toBeNull()
})

test('chỉ người của thẻ bấm được: quản trị xem thread của Lan thấy thẻ, không có nút', async () => {
  mountWith(fakeRpc(gmailAvail), <ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan', canControl: true }}><ConnectCard card={card({ personId: 'u2' })} botName="Tín" botMascot="tin" /></ThreadAccess.Provider>)
  expect(await screen.findByText('đang chờ Lan · 1 phút')).toBeTruthy()
  expect(screen.getByRole('heading', { name: /Tín cần Gmail của Lan/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Nối Gmail' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Không nối' })).toBeNull()
  expect(screen.getByText('Chỉ Lan nối được kết nối của mình. Tín chờ tối đa 24 giờ.')).toBeTruthy()
})

test('người khác trong thread của chính mình (thẻ không phải của mình) cũng không bấm được', async () => {
  mountWith(fakeRpc(gmailAvail), <ConnectCard card={card({ personId: 'u2' })} botName="Tín" botMascot="tin" />)
  await screen.findByText('Đọc, tìm và gửi thư từ hộp thư của bạn')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Nối Gmail' })).toBeNull())
})

test('Không nối gọi declineConnect; các trạng thái xong hiện thành một dòng', async () => {
  const f = mountWith(fakeRpc(gmailAvail), <ConnectCard card={card()} botName="Tín" botMascot="tin" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Không nối' }))
  expect(f.calls).toContainEqual(['connections.declineConnect', { botId: 'b1', cardId: 'cc1' }])
  expect(await screen.findByText(/Đã không nối/)).toBeTruthy()
})

test('thẻ đã nối hiện "Đã nối Gmail · tài khoản · giờ"; hết giờ hiện "Hết giờ, chưa nối"', async () => {
  const done = new Date(2026, 10, 7, 10, 11).toISOString()
  const mine = [{ id: 'k1', connectorId: 'cn-gmail', kind: 'google_gmail' as const, label: 'Gmail', accountLabel: 'lan@anphat.vn', status: 'ok' as const, operations: 14, createdAt: new Date() }]
  mountWith(fakeRpc({ conn: { mine } }), <><ConnectCard card={card({ state: 'connected', doneAt: done })} botName="Tín" botMascot="tin" /><ConnectCard card={card({ id: 'cc2', state: 'timeout' })} botName="Tín" botMascot="tin" /></>)
  const line = (await screen.findByText(/lan@anphat\.vn · 10:11/)).closest('p')!
  expect(line.textContent).toBe('Đã nối Gmail· lan@anphat.vn · 10:11')
  expect(screen.getByText(/Hết giờ, chưa nối/).closest('p')!.textContent).toBe('Hết giờ, chưa nối Gmail· quá 24 giờ')
})

const apv = (over: Partial<ToolApproval> = {}): ToolApproval => ({
  kind: 'tool-approval', id: 'ap1', botId: 'b1', tool: 'use_tool', source: 'taint', reason: 'Lượt này Tín đã đọc thư từ bên ngoài', state: 'waiting', since: since(),
  summary: 'Gmail · Gửi thư · từ lan@anphat.vn · tới hung.tran@anphat.com.vn · tiêu đề: Re: Hoá đơn GTGT tháng 10 · nội dung: Chào anh Hùng, bên em đã nhận hoá đơn tháng 10.',
  ruleKey: 'cn-gmail:send_message', ruleLabel: 'Gmail · Gửi thư', ...over,
})

test('tách tóm tắt use_tool: đầu thẻ, người nhận, tiêu đề, nội dung', () => {
  expect(parseUseTool(apv().summary, 'Gmail · Gửi thư')).toEqual({ head: 'Gmail · Gửi thư · từ lan@anphat.vn', to: 'hung.tran@anphat.com.vn', subject: 'Re: Hoá đơn GTGT tháng 10', body: 'Chào anh Hùng, bên em đã nhận hoá đơn tháng 10.', rest: [] })
  expect(parseUseTool('Linear · tao_issue · title: Lỗi', 'Linear · tao_issue').head).toBe('Linear · tao_issue')
})

test('thẻ duyệt Gmail · Gửi thư (K5): tới, tiêu đề, nội dung; Luôn cho phép lưu khoá thao tác, không lưu tóm tắt', async () => {
  const f = mountWith(fakeRpc(), <ToolApprovalCard card={apv()} botName="Tín" botMascot="tin" />)
  expect(screen.getByRole('heading', { name: /Gmail · Gửi thư · từ lan@anphat\.vn/ })).toBeTruthy()
  expect(screen.getByText('hung.tran@anphat.com.vn')).toBeTruthy()
  expect(screen.getByText('Re: Hoá đơn GTGT tháng 10')).toBeTruthy()
  expect(screen.getByText('Chào anh Hùng, bên em đã nhận hoá đơn tháng 10.')).toBeTruthy()
  expect(await screen.findByText('Gmail · Gửi thư', { selector: 'b' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Luôn cho phép' }))
  expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'ap1', decision: 'always', pattern: 'cn-gmail:send_message' }])
})

test('thành viên không đặt được Luôn cho phép: nút ẩn, câu nhắc chủ bot hoặc quản trị', async () => {
  mountWith(fakeRpc({ approval: { mode: 'ask', spaceMin: 'never', canEdit: false, canEditSpace: false, rules: [] } }), <ToolApprovalCard card={apv()} botName="Tín" botMascot="tin" />)
  expect(await screen.findByText('Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
})

test('nhóm chat: dòng Đã cho phép ghi đầu thẻ, ai duyệt, giờ', () => {
  const doneAt = new Date(2026, 10, 7, 10, 14).toISOString()
  mountWith(fakeRpc(), <ToolApprovalCard card={apv({ state: 'allowed', decidedBy: 'u2', doneAt })} botName="Tín" shared nameOf={(id) => (id === 'u2' ? 'Lan' : '?')} />)
  expect(screen.getByText(/Đã cho phép/).closest('p')!.textContent).toBe('Đã cho phép Gmail · Gửi thư · từ lan@anphat.vn· Lan duyệt · 10:14')
})

test('ngăn bot → Kết nối (B2): app chưa nối có Nối mở cửa sổ nối; thành viên chỉ xem không có Gán, Gỡ, Nối', async () => {
  const opened: string[] = []
  vi.spyOn(window, 'open').mockImplementation(((u?: string) => { opened.push(String(u)); return { location: { href: '' }, close() {} } as unknown as Window }) as typeof window.open)
  const items = [
    { connectorId: 'cn-notion', kind: 'composio_app' as const, label: 'Notion', reason: 'none' as const, account: null, ownerName: null, permissions: null, status: null, connectable: true },
    { connectorId: 'cn-gmail', kind: 'google_gmail' as const, label: 'Gmail', reason: 'assigned' as const, account: 'lan@anphat.vn', ownerName: 'Lan', permissions: null, status: 'ok' as const, connectable: false },
  ]
  mountWith(fakeRpc({ botCaps: { conns: { canEdit: true, only: false, items } } }), <BotConnections bot={{ id: 'b1', name: 'Tín' }} readOnly={false} />)
  expect(await screen.findByText('Bạn chưa nối')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Nối Notion' }))
  expect(opened).toEqual(['/api/connect/start?connector=cn-notion'])
})

test('ngăn bot: readOnly thì không có Gỡ, Gán kết nối, Nối', async () => {
  const items = [{ connectorId: 'cn-gmail', kind: 'google_gmail' as const, label: 'Gmail', reason: 'assigned' as const, account: 'lan@anphat.vn', ownerName: 'Lan', permissions: null, status: 'ok' as const, connectable: false }]
  mountWith(fakeRpc({ botCaps: { conns: { canEdit: true, only: false, items } } }), <BotConnections bot={{ id: 'b1', name: 'Tín' }} readOnly />)
  expect(await screen.findByText('Gmail của Lan · lan@anphat.vn')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Gỡ|Gán|Nối/ })).toBeNull()
})

test('thẻ cũ cùng nguồn (đã không nối, hết giờ) không đổi thành Đã nối khi nguồn vừa nối xong', async () => {
  mountWith(fakeRpc(gmailAvail), <><ConnectCard card={card({ state: 'declined', doneAt: since() })} botName="Tín" botMascot="tin" /><ConnectCard card={card({ id: 'cc2', state: 'timeout' })} botName="Tín" botMascot="tin" /></>)
  expect(await screen.findByText(/Đã không nối/)).toBeTruthy()
  act(() => { window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, data: { type: 'aris-connected', connectorId: 'cn-gmail' } })) })
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByText(/^Đã nối/)).toBeNull()
  expect(screen.getByText(/Đã không nối/)).toBeTruthy()
  expect(screen.getByText(/Hết giờ, chưa nối/)).toBeTruthy()
})

test('thẻ ghi trên kết nối riêng của Lan (R14): chủ bot, quản trị không có nút, câu chờ nói chỉ Lan duyệt', async () => {
  mountWith(fakeRpc(), <ToolApprovalCard card={apv({ onlyUserId: 'u2', onlyUserName: 'Lan' })} botName="Tín" botMascot="tin" />)
  expect(await screen.findByText('Thao tác chạy trên kết nối riêng của Lan: chỉ Lan duyệt được. Không ai bấm trong 24 giờ thì thao tác bị từ chối.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cho phép một lần' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Từ chối' })).toBeNull()
})

test('thẻ ghi trên kết nối riêng của chính mình trong nhóm: bấm được dù không điều khiển bot; không có Luôn cho phép', async () => {
  const f = mountWith(fakeRpc({ approval: { mode: 'ask', spaceMin: 'never', canEdit: false, canEditSpace: false, rules: [] } }), <ToolApprovalCard card={apv({ onlyUserId: 'u1', onlyUserName: 'Minh Anh' })} botName="Tín" botMascot="tin" shared />)
  await userEvent.click(await screen.findByRole('button', { name: 'Cho phép một lần' }))
  expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'ap1', decision: 'once' }])
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
})

test('chủ bot duyệt thẻ trên kết nối riêng của chính mình: Luôn cho phép nói rõ tài khoản của bạn, lưu khoá gắn tên chủ kết nối (R14)', async () => {
  const f = mountWith(fakeRpc(), <ToolApprovalCard card={apv({ onlyUserId: 'u1', onlyUserName: 'Minh Anh', ruleKey: 'cn-gmail:send_message@u1' })} botName="Tín" botMascot="tin" />)
  const line = (await screen.findByText('Gmail · Gửi thư', { selector: 'b' })).closest('p')!
  expect(line.textContent).toContain('Gmail · Gửi thư trên kết nối riêng của bạn')
  await userEvent.click(await screen.findByRole('button', { name: 'Luôn cho phép' }))
  expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'ap1', decision: 'always', pattern: 'cn-gmail:send_message@u1' }])
})

test('thành viên duyệt thẻ ghi trên kết nối riêng của chính mình: có Luôn cho phép dù không điều khiển bot, lưu khoá gắn tên mình', async () => {
  const f = mountWith(fakeRpc({ approval: { mode: 'ask', spaceMin: 'never', canEdit: false, canEditSpace: false, rules: [] } }), <ToolApprovalCard card={apv({ onlyUserId: 'u1', onlyUserName: 'Lan', ruleKey: 'cn-gmail:send_message@u1' })} botName="Tín" botMascot="tin" shared />)
  const btn = await screen.findByRole('button', { name: 'Luôn cho phép' })
  expect(screen.getByText('Gmail · Gửi thư', { selector: 'b' }).closest('p')!.textContent).toContain('trên kết nối riêng của bạn')
  expect(screen.queryByText('Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được')).toBeNull()
  await userEvent.click(btn)
  expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'ap1', decision: 'always', pattern: 'cn-gmail:send_message@u1' }])
})

test('thẻ Nối dùng loại nguồn runtime gửi kèm (connectorKind) khi danh sách kết nối chưa có nguồn đó, không đoán theo nhãn', async () => {
  mountWith(fakeRpc({ conn: { available: [] } }), <><ConnectCard card={card({ connectorId: 'cn-lich', label: 'Lịch công ty', connectorKind: 'google_calendar' })} botName="Tín" botMascot="tin" /><ConnectCard card={card({ id: 'cc2', connectorId: 'cn-x', label: 'Gmail', connectorKind: 'mcp' })} botName="Tín" botMascot="tin" /></>)
  expect(await screen.findByText('Xem và tạo lịch trên Lịch Google của bạn')).toBeTruthy()
  // Nhãn "Gmail" nhưng là máy chủ MCP: mô tả theo loại, không theo nhãn.
  expect(screen.getByText('Máy chủ MCP, đăng nhập bằng tài khoản của bạn')).toBeTruthy()
  expect(screen.queryByText('Đọc, tìm và gửi thư từ hộp thư của bạn')).toBeNull()
})

test('space đặt tối thiểu Hỏi: thành viên không thấy Luôn cho phép trên thẻ kết nối riêng của mình', async () => {
  mountWith(fakeRpc({ approval: { mode: 'ask', spaceMin: 'ask', canEdit: false, canEditSpace: false, rules: [] } }), <ToolApprovalCard card={apv({ onlyUserId: 'u1', onlyUserName: 'Lan', ruleKey: 'cn-gmail:send_message@u1' })} botName="Tín" botMascot="tin" shared />)
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(await screen.findByText('Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
})

test('thẻ Nối của nguồn API: câu phụ nguồn API, nút Nhập khoá mở hộp khoá, không mở cửa sổ đăng nhập', async () => {
  const open = vi.spyOn(window, 'open')
  mountWith(fakeRpc({ conn: { apiSources: [{ connectorId: 'cn-erp', kind: 'graphql', label: 'ERP An Phát', authType: 'bearer', keyHint: null, status: null, company: true, mine: false, operations: 5, reloadable: false, promotion: null }] } }),
    <ConnectCard card={card({ connectorId: 'cn-erp', label: 'ERP An Phát', connectorKind: 'graphql' })} botName="Tín" botMascot="tin" />)
  expect(await screen.findByText('Nguồn API, bấm Nhập khoá để dùng khoá của bạn')).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập khoá' }))
  expect(screen.getByRole('dialog', { name: 'Khoá cho ERP An Phát' })).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
})

test('thẻ Nối của nguồn API kiểu Basic: hộp khoá có Tên đăng nhập, Mật khẩu; không có dòng ở Kết nối thì hỏi kiểu đăng nhập từ chi tiết nguồn', async () => {
  const basicRow = { connectorId: 'cn-erp', kind: 'openapi' as const, label: 'ERP An Phát', authType: 'basic' as const, keyHint: null, status: null, company: true, mine: false, operations: 5, reloadable: false, promotion: null }
  mountWith(fakeRpc({ conn: { apiSources: [basicRow] } }), <ConnectCard card={card({ connectorId: 'cn-erp', label: 'ERP An Phát' })} botName="Tín" botMascot="tin" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập khoá' }))
  expect(screen.getByLabelText('Tên đăng nhập')).toBeTruthy()
  expect(screen.getByLabelText('Mật khẩu')).toBeTruthy()
  cleanup()
  const f = fakeRpc({ conn: { apiSources: [] }, sources: { detail: { 'cn-erp': { connectorId: 'cn-erp', kind: 'openapi', label: 'ERP An Phát', baseUrl: 'https://erp.test', auth: { type: 'basic' }, operations: [], specSourceUrl: null, specFetchedAt: null, company: true, canManage: false } } } })
  mountWith(f, <ConnectCard card={card({ connectorId: 'cn-erp', label: 'ERP An Phát', connectorKind: 'openapi' })} botName="Tín" botMascot="tin" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập khoá' }))
  expect(await screen.findByLabelText('Tên đăng nhập')).toBeTruthy()
  expect(f.calls).toContainEqual(['sources.get', { connectorId: 'cn-erp' }])
})
