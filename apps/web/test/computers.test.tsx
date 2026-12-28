import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { PairDialog } from '../src/settings/PairDialog.tsx'
import { Settings } from '../src/settings/Settings.tsx'
import { fakeRpc } from './fake-rpc.ts'

const overview = (canManage: boolean) => ({
  spaceName: 'Phòng Kế toán', canManage, ram: { usedMb: 1331, totalMb: 9830 },
  machines: [
    { id: 'c1', kind: 'team', botId: null, state: 'running', stoppedReason: null, ramMb: 1280, memMb: 612, chromiumSandbox: true, screens: [{ botId: 'b1', lastActiveMs: 5_000 }], lastActiveAt: new Date(), canManage },
    { id: 'c2', kind: 'private', botId: 'b2', state: 'stopped', stoppedReason: 'idle', ramMb: null, memMb: null, chromiumSandbox: false, screens: [], lastActiveAt: new Date(), canManage },
  ],
  bots: [{ id: 'b1', name: 'Aris', mascot: 'aris', computerKind: 'team', canManage, computerId: null, offlineMode: 'wait', ownerId: 'u1' }, { id: 'b2', name: 'Lan', mascot: 'tron', computerKind: 'private', canManage, computerId: 'd1', offlineMode: 'sandbox', ownerId: 'u1' }],
})

const devices = (canManage: boolean) => ({
  canManage, policy: { allowDevice: true, allowRemote: false },
  devices: [{ id: 'd1', name: 'MacBook của Minh Anh', target: 'device', os: 'darwin', arch: 'arm64', root: '/Users/ma/aris', ownerUserId: 'u1', ownerName: 'Minh Anh', mine: canManage, canManage, online: true, paused: false, pairedAt: new Date(), lastActiveAt: new Date(), sharedBotIds: [], usedBy: ['b2'] }],
})

const mount = (canManage: boolean, ov = overview(canManage)) => {
  const f = fakeRpc()
  const c = f.rpc.computer as Record<string, unknown>
  c.overview = async (i: unknown) => { f.calls.push(['computer.overview', i]); return ov }
  c.reset = async (i: unknown) => { f.calls.push(['computer.reset', i]); return { ok: true } }
  c.restart = async (i: unknown) => { f.calls.push(['computer.restart', i]); return { ok: true } }
  c.setKind = async (i: unknown) => { f.calls.push(['computer.setKind', i]); return { ok: true } }
  c.devices = async (i: unknown) => { f.calls.push(['computer.devices', i]); return devices(canManage) }
  c.rules = async (i: unknown) => { f.calls.push(['computer.rules', i]); return [{ id: 'r1', botId: 'b2', kind: 'command', pattern: 'git status*', createdBy: 'u1', createdByName: 'Minh Anh', createdAt: new Date() }] }
  c.deleteRule = async (i: unknown) => { f.calls.push(['computer.deleteRule', i]); return { ok: true } }
  c.pause = async (i: unknown) => { f.calls.push(['computer.pause', i]); return { ok: true } }
  c.setBotMachine = async (i: unknown) => { f.calls.push(['computer.setBotMachine', i]); return { ok: true } }
  c.spacePolicy = { get: async () => ({ allowDevice: true, allowRemote: false, canManage }), set: async (i: unknown) => { f.calls.push(['computer.spacePolicy.set', i]); return { allowDevice: true, allowRemote: true } } }
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Settings section="computers" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('Máy tính: hiện máy; Đặt lại chỉ bật khi gõ đúng tên bot', async () => {
  const f = mount(true)
  expect(await screen.findByRole('heading', { name: 'Máy chung · Phòng Kế toán' })).toBeTruthy()
  expect(screen.getByText(/Đang ngủ/)).toBeTruthy()
  const m2 = screen.getByRole('article', { name: 'Máy riêng · Lan' })
  // Khối máy thu gọn mặc định; bấm tên máy để mở chi tiết.
  expect(screen.queryByText(/chế độ dự phòng/)).toBeNull()
  const t = within(m2).getByRole('button', { name: 'Máy riêng · Lan' })
  expect(t.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(t)
  expect(t.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText(/chế độ dự phòng/)).toBeTruthy()
  await userEvent.click(within(m2).getByRole('button', { name: 'Đặt lại…' }))
  const dlg = screen.getByRole('alertdialog')
  const go = within(dlg).getByRole('button', { name: 'Đặt lại máy' }) as HTMLButtonElement
  await userEvent.type(within(dlg).getByLabelText(/để xác nhận/), 'La')
  expect(go.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText(/để xác nhận/), 'n')
  expect(go.disabled).toBe(false)
  await userEvent.click(go)
  await waitFor(() => expect(f.calls).toContainEqual(['computer.reset', { computerId: 'c2', confirm: 'Lan' }]))
  await userEvent.click(within(m2).getByRole('button', { name: 'Đánh thức' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.restart', { computerId: 'c2' }]))
  await userEvent.selectOptions(screen.getByLabelText('Máy của Aris'), 'private')
  await waitFor(() => expect(f.calls).toContainEqual(['computer.setKind', { botId: 'b1', kind: 'private' }]))
})

test('Máy tính: bot lưu trữ vẫn đặt tên máy riêng của nó nhưng không có trong Bot dùng máy nào', async () => {
  const ov = overview(true)
  ov.machines.push({ ...ov.machines[1]!, id: 'c3', botId: 'b3' } as never)
  ov.bots.push({ id: 'b3', name: 'Kho Cũ', mascot: 'lam', computerKind: 'private', canManage: true, computerId: null, offlineMode: 'wait', ownerId: 'u1', archived: true } as never)
  mount(true, ov)
  expect(await screen.findByRole('article', { name: 'Máy riêng · Kho Cũ' })).toBeTruthy()
  expect(screen.getByLabelText('Máy của Lan')).toBeTruthy()
  expect(screen.queryByLabelText('Máy của Kho Cũ')).toBeNull()
})

test('Máy tính: thành viên thường chỉ xem, không có nút', async () => {
  mount(false)
  expect(await screen.findByRole('heading', { name: 'Máy chung · Phòng Kế toán' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Đặt lại…' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Khởi động lại/ })).toBeNull()
  expect((screen.getByLabelText('Máy của Aris') as HTMLSelectElement).disabled).toBe(true)
  expect(await screen.findByRole('heading', { name: 'MacBook của Minh Anh' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Ngắt máy' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Ghép máy mới' })).toBeTruthy()
  expect((screen.getByRole('switch', { name: 'Cho phép VPS' }) as HTMLButtonElement).disabled).toBe(true)
})

test('Máy ngoài: trạng thái, xoá luật gọi deleteRule, ngắt máy, chọn máy và bật VPS', async () => {
  const f = mount(true)
  const box = await screen.findByRole('article', { name: 'MacBook của Minh Anh' })
  expect(within(box).getByText(/Đang nối/)).toBeTruthy()
  expect(within(box).getByText(/Mac · của bạn · Lan đang dùng/)).toBeTruthy()
  await userEvent.click(within(box).getByRole('button', { name: 'MacBook của Minh Anh' }))
  expect(await within(box).findByText('git status*')).toBeTruthy()
  await userEvent.click(within(box).getByRole('button', { name: 'Xoá luật' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.deleteRule', { ruleId: 'r1' }]))
  await userEvent.click(within(box).getByRole('button', { name: 'Ngắt máy' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.pause', { computerId: 'd1' }]))
  await userEvent.selectOptions(screen.getByLabelText('Khi máy của Lan mất kết nối'), 'fail')
  await waitFor(() => expect(f.calls).toContainEqual(['computer.setBotMachine', { botId: 'b2', computerId: 'd1', offlineMode: 'fail' }]))
  await userEvent.selectOptions(screen.getByLabelText('Máy của Aris'), 'd1')
  await waitFor(() => expect(f.calls).toContainEqual(['computer.setBotMachine', { botId: 'b1', computerId: 'd1', offlineMode: 'wait' }]))
  await userEvent.click(screen.getByRole('switch', { name: 'Cho phép VPS' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.spacePolicy.set', { spaceId: 's1', allowRemote: true }]))
})

test('Hộp ghép: hiện mã và lệnh, tự chuyển "Đã nối" khi danh sách máy có máy mới', async () => {
  const f = fakeRpc()
  const c = f.rpc.computer as Record<string, unknown>
  let joined = false
  c.pairStart = async (i: unknown) => { f.calls.push(['computer.pairStart', i]); return { code: 'K7QM-4XRT', expiresAt: new Date(Date.now() + 600_000), command: 'aris-hand pair https://aris.anphat.vn K7QM-4XRT', baseUrl: 'https://aris.anphat.vn' } }
  c.devices = async () => {
    const d = { id: 'd9', name: 'Mac mới', target: 'device', os: 'darwin', arch: 'arm64', root: null, ownerUserId: 'u1', ownerName: 'Minh Anh', mine: true, canManage: true, online: false, paused: false, pairedAt: new Date(), lastActiveAt: null, sharedBotIds: [], usedBy: [] }
    return { canManage: true, policy: { allowDevice: true, allowRemote: true }, devices: joined ? [d] : [] }
  }
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>
    <PairDialog spaceId="s1" canDevice canRemote knownIds={[]} pollMs={30} onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByText('K7QM-4XRT', { selector: 'b' })).toBeTruthy()
  expect(f.calls).toContainEqual(['computer.pairStart', { spaceId: 's1', target: 'device' }])
  expect(screen.getByText(/curl -fsSL https:\/\/aris\.anphat\.vn\/api\/hand\/download\/darwin\/arm64 -o aris-hand && chmod \+x aris-hand/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Linux' }))
  await userEvent.click(screen.getByRole('button', { name: 'x86-64' }))
  expect(screen.getByText(/download\/linux\/amd64/)).toBeTruthy()
  expect(screen.getByText(/Đang chờ máy nối vào/)).toBeTruthy()
  joined = true
  expect(await screen.findByText(/Đã nối/, {}, { timeout: 3000 })).toBeTruthy()
  expect(screen.getByText(/Mac mới/)).toBeTruthy()
})

test('Hộp ghép: knownIds lấy từ danh sách đang cập nhật vẫn chuyển "Đã nối" khi máy mới xuất hiện', async () => {
  const f = fakeRpc()
  const c = f.rpc.computer as Record<string, unknown>
  c.pairStart = async () => ({ code: 'K7QM-4XRT', expiresAt: new Date(Date.now() + 600_000), command: 'aris-hand pair https://aris.anphat.vn K7QM-4XRT', baseUrl: 'https://aris.anphat.vn' })
  const d = { id: 'd9', name: 'Mac mới', target: 'device', os: 'darwin', arch: 'arm64', root: null, ownerUserId: 'u1', ownerName: 'Minh Anh', mine: true, canManage: true, online: false, paused: false, pairedAt: new Date(), lastActiveAt: null, sharedBotIds: [], usedBy: [] }
  c.devices = async () => ({ canManage: true, policy: { allowDevice: true, allowRemote: true }, devices: [d] })
  const qc = new QueryClient()
  const ui = (known: string[]) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>
    <PairDialog spaceId="s1" canDevice canRemote knownIds={known} pollMs={30} onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>
  const r = render(ui([]))
  // Trang cha dùng chung cache nên knownIds cũng có máy mới ngay sau đó.
  r.rerender(ui(['d9']))
  expect(await screen.findByText(/Đã nối/, {}, { timeout: 3000 })).toBeTruthy()
})

test('thẻ máy trong panel: máy ngoài ẩn Xem và Điều khiển, hiện tên máy và trạng thái', async () => {
  const { ComputerCard, ComputerScreen } = await import('../src/computer/ComputerCard.tsx')
  const f = fakeRpc()
  const c = f.rpc.computer as Record<string, unknown>
  c.status = async () => ({ computerId: 'd1', online: false, state: 'stopped', canControl: true, activity: null, frameFileId: null, lease: null, today: { actions: 0, frames: 0, minutes: 0 }, files: [], external: { name: 'MacBook của Minh Anh', target: 'device' } })
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ComputerCard botId="b1" botName="Aris" /><ComputerScreen botId="b1" botName="Aris" /></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByText('MacBook của Minh Anh')).toBeTruthy()
  expect(screen.getAllByText('Mất kết nối').length).toBe(2)
  expect(screen.queryByRole('button', { name: /Xem|Điều khiển|Đánh thức/ })).toBeNull()
})

test('màn máy: đổi sang máy ngoài thì không hiện ảnh của máy trước', async () => {
  const { ComputerCard, ComputerScreen } = await import('../src/computer/ComputerCard.tsx')
  const f = fakeRpc()
  const c = f.rpc.computer as Record<string, unknown>
  const base = { online: true, state: 'running', canControl: true, activity: null, lease: null, today: { actions: 1, frames: 1, minutes: 1 }, files: [] }
  let st: Record<string, unknown> = { ...base, computerId: 'sb1', frameFileId: 'anh-cu', frameComputerId: 'sb1', external: null }
  c.status = async () => st
  const qc = new QueryClient()
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><ComputerCard botId="b1" botName="Aris" /><ComputerScreen botId="b1" botName="Aris" /></RpcContext.Provider></QueryClientProvider>)
  await waitFor(() => expect(document.querySelector('img[src="/api/files/anh-cu"]')).toBeTruthy())
  // Dữ liệu cũ (ảnh của máy sandbox) còn đi kèm khi bot vừa đổi sang máy ngoài.
  st = { ...base, computerId: 'd1', frameFileId: 'anh-cu', frameComputerId: 'sb1', external: { name: 'Mac thử', target: 'device' } }
  await qc.invalidateQueries({ queryKey: ['computer', 'b1'] })
  expect(await screen.findByText('Mac thử')).toBeTruthy()
  expect(document.querySelector('img')).toBeNull()
  st = { ...st, frameFileId: 'anh-moi', frameComputerId: 'd1' }
  await qc.invalidateQueries({ queryKey: ['computer', 'b1'] })
  await waitFor(() => expect(document.querySelector('img[src="/api/files/anh-moi"]')).toBeTruthy())
})

test('máy của mình mỗi CLI một dòng; không có CLI nào thì một dòng chưa thấy', async () => {
  const f = fakeRpc()
  const c = f.rpc.computer as unknown as Record<string, unknown>
  const row = devices(true).devices[0]!
  c.overview = async () => overview(true)
  c.spacePolicy = { get: async () => ({ allowDevice: true, allowRemote: false, canManage: true }), set: async () => ({}) }
  c.devices = async () => ({ canManage: true, policy: { allowDevice: true, allowRemote: true }, devices: [
    { ...row, agents: [{ agent: 'codex', found: true, version: '0.160.0', accountType: 'chatgpt', planType: 'plus' }, { agent: 'claude', found: true, version: '2.1.260', accountType: 'plan', planType: 'Claude Max' }, { agent: 'grok', found: false, version: null, accountType: null, planType: null }] },
    { ...row, id: 'd2', name: 'VPS An Phát', agents: [{ agent: 'codex', found: false, version: null, accountType: null, planType: null }, { agent: 'claude', found: false, version: null, accountType: null, planType: null }] },
    { ...row, id: 'd3', name: 'Máy của Hà', agents: [] },
  ] })
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Settings section="computers" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByText('Codex 0.160.0 · ChatGPT Plus · đã đăng nhập')).toBeTruthy()
  expect(screen.getByText('Claude Code 2.1.260 · Claude Max · đã đăng nhập')).toBeTruthy()
  expect(screen.getByText('Chưa thấy CLI nào')).toBeTruthy()
  expect(document.querySelectorAll('.cmp-state.faint').length).toBe(3)
})
