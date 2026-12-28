import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { BotConnections } from '../src/shell/BotConnections.tsx'
import { ConnectCard, type ConnectRequest } from '../src/shell/ConnectCard.tsx'
import { Connections } from '../src/settings/Connections.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

afterEach(() => vi.restoreAllMocks())
const kho = { id: 'cn-kho', kind: 'mcp' as const, label: 'Kho', url: 'https://mcp.kho.vn/mcp', company: true, keyHeader: 'X-API-Key' }
const noWindow = () => vi.spyOn(window, 'open').mockReturnValue(null)

async function openAdd() {
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Máy chủ MCP' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm máy chủ MCP' })
  await userEvent.type(within(dlg).getByLabelText('Tên'), 'Kho')
  return dlg
}

test('thêm máy chủ bằng khoá API: không thử kiểu tự nhận diện, ô khoá dạng mật khẩu, gửi khoá và tên header, không mở cửa sổ', async () => {
  const open = noWindow()
  const f = mountWith(fakeRpc({ role: 'member', probe: { status: 'ok_key', message: 'Kết nối được bằng khoá' }, conn: { composioReady: false } }), <Connections />)
  const dlg = await openAdd()
  await userEvent.selectOptions(within(dlg).getByLabelText('Cách đăng nhập'), 'Khoá API')
  await userEvent.type(within(dlg).getByLabelText('Đường dẫn'), 'https://mcp.kho.vn/mcp')
  const add = within(dlg).getByRole('button', { name: 'Thêm và nối' }) as HTMLButtonElement
  expect(add.disabled).toBe(true)
  const key = within(dlg).getByLabelText('Khoá') as HTMLInputElement
  expect(key.type).toBe('password')
  await userEvent.type(key, 'sk-bi-mat-1')
  await userEvent.type(within(dlg).getByLabelText('Tên header'), 'X-API-Key')
  await userEvent.click(add)
  expect(f.calls.some(([k]) => k === 'connections.probeMcp')).toBe(false)
  expect(f.calls).toContainEqual(['connections.addMcp', { label: 'Kho', url: 'https://mcp.kho.vn/mcp', apiKey: 'sk-bi-mat-1', headerName: 'X-API-Key' }])
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(open).not.toHaveBeenCalled()
})

test('Nối nguồn dùng khoá mở hộp nhập khoá (không mở cửa sổ); khoá sai thì báo, đúng thì đóng', async () => {
  const open = noWindow()
  const f = mountWith(fakeRpc({ role: 'member', conn: { available: [kho], composioReady: false } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nối Kho' }))
  const dlg = screen.getByRole('dialog', { name: 'Khoá cho Kho' })
  await userEvent.type(within(dlg).getByLabelText('Khoá'), 'sai')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Máy chủ không nhận khoá này.')
  await userEvent.clear(within(dlg).getByLabelText('Khoá'))
  await userEvent.type(within(dlg).getByLabelText('Khoá'), 'sk-bi-mat-2')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  expect(f.calls).toContainEqual(['connections.setMcpKey', { connectorId: 'cn-kho', apiKey: 'sk-bi-mat-2' }])
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(open).not.toHaveBeenCalled()
})

test('Nối lại kết nối dùng khoá mở hộp nhập khoá', async () => {
  const open = noWindow()
  const mine = [{ id: 'k1', connectorId: 'cn-kho', kind: 'mcp' as const, label: 'Kho', accountLabel: 'mcp.kho.vn', status: 'needs_reauth' as const, operations: 0, createdAt: new Date(), keyHeader: 'Authorization' }]
  mountWith(fakeRpc({ conn: { mine, composioReady: false } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nối lại Kho' }))
  expect(screen.getByRole('dialog', { name: 'Khoá cho Kho' })).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
})

test('thẻ Nối của nguồn dùng khoá: nút Nhập khoá, nhập xong thành Đã nối', async () => {
  noWindow()
  const card: ConnectRequest = { kind: 'connect', id: 'cc1', botId: 'b1', connectorId: 'cn-kho', personId: 'u1', label: 'Kho', connectorKind: 'mcp', state: 'waiting', since: new Date().toISOString() }
  mountWith(fakeRpc({ conn: { available: [kho] } }), <ConnectCard card={card} botName="Tín" botMascot="tin" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập khoá' }))
  await userEvent.type(within(screen.getByRole('dialog', { name: 'Khoá cho Kho' })).getByLabelText('Khoá'), 'sk-bi-mat-3')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect(await screen.findByText(/Đã nối/)).toBeTruthy()
})

test('ngăn bot: Nối nguồn dùng khoá mở hộp nhập khoá', async () => {
  const open = noWindow()
  const item = { connectorId: 'cn-kho', kind: 'mcp' as const, label: 'Kho', reason: 'none' as const, account: null, ownerName: null, permissions: null, status: null, connectable: true }
  mountWith(fakeRpc({ botCaps: { conns: { canEdit: true, only: false, items: [item] } }, conn: { available: [kho] } }), <BotConnections bot={{ id: 'tin', name: 'Tín' }} readOnly={false} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Nối Kho' }))
  expect(await screen.findByRole('dialog', { name: 'Khoá cho Kho' })).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
})

const keyedMine = (status: 'ok' | 'needs_reauth') => [{ id: 'k1', connectorId: 'cn-kho', kind: 'mcp' as const, label: 'Kho', accountLabel: 'mcp.kho.vn', status, operations: 2, createdAt: new Date(), keyHeader: 'X-API-Key' }]

test('kết nối dùng khoá đang ok: Đổi khoá (nút rộng và menu ba chấm) mở hộp khoá, không phải Ngắt', async () => {
  const f = mountWith(fakeRpc({ conn: { mine: keyedMine('ok'), composioReady: false } }), <Connections />)
  await userEvent.click(await screen.findByRole('button', { name: 'Đổi khoá Kho' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Khoá cho Kho' })).getByRole('button', { name: 'Huỷ' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thao tác với Kho' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Đổi khoá' }))
  expect(screen.getByRole('dialog', { name: 'Khoá cho Kho' })).toBeTruthy()
  expect(f.calls.some(([k]) => k === 'connections.disconnect')).toBe(false)
})

test('kết nối dùng khoá cần nối lại: nhãn nói cần nhập lại khoá', async () => {
  mountWith(fakeRpc({ conn: { mine: keyedMine('needs_reauth'), composioReady: false } }), <Connections />)
  expect(await screen.findByText('mcp.kho.vn · cần nhập lại khoá')).toBeTruthy()
  expect(screen.getAllByText('Cần nhập lại khoá').length).toBe(2)
  expect(screen.queryByText(/cần đăng nhập lại|Cần nối lại/)).toBeNull()
})

const waiting: ConnectRequest = { kind: 'connect', id: 'cc1', botId: 'b1', connectorId: 'cn-kho', personId: 'u1', label: 'Kho', connectorKind: 'mcp', state: 'waiting', since: new Date().toISOString() }
const item = { connectorId: 'cn-kho', kind: 'mcp' as const, label: 'Kho', reason: 'none' as const, account: null, ownerName: null, permissions: null, status: null, connectable: true }
const botView = { botCaps: { conns: { canEdit: true, only: false, items: [item] } } }
const botPanel = <BotConnections bot={{ id: 'tin', name: 'Tín' }} readOnly={false} />
/** Danh sách kết nối treo hay lỗi. */
const withList = (f: ReturnType<typeof fakeRpc>, list: () => Promise<never>) => { (f.rpc.connections as unknown as { list: () => Promise<never> }).list = list; return f }

test('thẻ Nối nguồn dùng khoá không nói đăng nhập bằng tài khoản', async () => {
  mountWith(fakeRpc({ conn: { available: [kho] } }), <ConnectCard card={waiting} botName="Tín" botMascot="tin" />)
  expect(await screen.findByText('Máy chủ MCP, đăng nhập bằng khoá API của bạn')).toBeTruthy()
  expect(screen.queryByText(/bằng tài khoản/)).toBeNull()
})

test('danh sách đang tải: nút Nối trên thẻ và ngăn bot bị khoá', async () => {
  const never = () => new Promise<never>(() => {})
  mountWith(withList(fakeRpc(botView), never), <><ConnectCard card={waiting} botName="Tín" botMascot="tin" />{botPanel}</>)
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Nối Kho' })).toHaveLength(2))
  for (const b of screen.getAllByRole('button', { name: 'Nối Kho' })) expect((b as HTMLButtonElement).disabled).toBe(true)
})

test.each([['lỗi', true], ['không có nguồn', false]])('danh sách %s: bấm Nối máy chủ MCP không mở cửa sổ sai, có câu chỉ chỗ nối', async (_, fails) => {
  const open = noWindow()
  const f = fakeRpc(botView)
  if (fails) withList(f, () => Promise.reject(new Error('hỏng')))
  mountWith(f, <><ConnectCard card={waiting} botName="Tín" botMascot="tin" />{botPanel}</>)
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Nối Kho' }).every((b) => !(b as HTMLButtonElement).disabled)).toBe(true))
  for (const b of screen.getAllByRole('button', { name: 'Nối Kho' })) await userEvent.click(b)
  expect(open).not.toHaveBeenCalled()
  expect(screen.getAllByText('Chưa biết cách nối nguồn này. Mở Skills và Kết nối → Kết nối của tôi để nối.')).toHaveLength(2)
})

test('ngăn bot tìm cả kết nối của mình: nguồn dùng khoá đã có trong mine vẫn mở hộp khoá', async () => {
  const open = noWindow()
  mountWith(fakeRpc({ ...botView, conn: { mine: keyedMine('needs_reauth') } }), botPanel)
  const b = await screen.findByRole('button', { name: 'Nối Kho' })
  await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(b)
  expect(screen.getByRole('dialog', { name: 'Khoá cho Kho' })).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
})
