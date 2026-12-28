import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { ApprovalCard, type Approval } from '../src/shell/ApprovalCard.tsx'
import { ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { fakeRpc } from './fake-rpc.ts'

const card: Approval = {
  kind: 'approval', id: 'a1', botId: 'b1', computerId: 'd1', spaceId: 's1', computerName: 'MacBook của Minh Anh', root: '/Users/ma/aris',
  ask: { kind: 'command', command: 'python3 gop_bang.py --vao bao-cao', cwd: '/Users/ma/aris/bao-cao' }, state: 'waiting', since: new Date().toISOString(),
}

const mount = (canManage: boolean, c: Approval = card) => {
  const f = fakeRpc()
  const r = f.rpc.computer as Record<string, unknown>
  r.devices = async () => ({ canManage, policy: { allowDevice: true, allowRemote: true }, devices: [{ id: 'd1', name: 'MacBook của Minh Anh', target: 'device', canManage, online: true, paused: false }] })
  r.approve = async (i: unknown) => { f.calls.push(['computer.approve', i]); return { ok: true } }
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ApprovalCard card={c} botName="Aris" /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('cho phép một lần gửi decision once', async () => {
  const f = mount(true)
  expect(screen.getByText('python3 gop_bang.py --vao bao-cao')).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: 'Cho phép một lần' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.approve', { botId: 'b1', computerId: 'd1', cardId: 'a1', decision: 'once' }]))
})

test('luôn cho phép gửi scope và mẫu đã chọn', async () => {
  const f = mount(true)
  await userEvent.click(await screen.findByRole('radio', { name: /Lệnh bắt đầu bằng/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Luôn cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.approve', { botId: 'b1', computerId: 'd1', cardId: 'a1', decision: 'always', scope: 'command', pattern: 'python3 gop_bang.py*' }]))
  expect(await screen.findByText(/Đã cho phép/)).toBeTruthy()
})

test('từ chối gửi deny', async () => {
  const f = mount(true)
  await userEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.approve', { botId: 'b1', computerId: 'd1', cardId: 'a1', decision: 'deny' }]))
  expect(await screen.findByText(/Đã từ chối/)).toBeTruthy()
})

test('site: luôn cho phép theo origin', async () => {
  const f = mount(true, { ...card, ask: { kind: 'site', origin: 'https://tct.gov.vn' } })
  await userEvent.click(await screen.findByRole('button', { name: 'Luôn cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['computer.approve', { botId: 'b1', computerId: 'd1', cardId: 'a1', decision: 'always', scope: 'site', pattern: 'https://tct.gov.vn' }]))
})

test('người không có quyền không thấy nút', async () => {
  mount(false)
  expect(await screen.findByText(/Chờ chủ máy duyệt/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cho phép một lần' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Từ chối' })).toBeNull()
})

test('sau khi bấm: hiện trạng thái', () => {
  mount(true, { ...card, state: 'denied' })
  expect(screen.getByText(/Đã từ chối/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

test.each([['Codex', 'ChatGPT'], ['Claude Code', 'Claude'], ['Grok Build', 'SuperGrok']])('lệnh của %s: ghi máy này, nói đúng CLI và gói, không có Luôn cho phép', async (agentName, agentPlan) => {
  const f = mount(true, { ...card, noAlways: true, agentName, agentPlan })
  expect(await screen.findByText(/muốn chạy lệnh trên máy này/)).toBeTruthy()
  expect(screen.getByText(`Chạy bằng ${agentName}`)).toBeTruthy()
  expect(screen.getByText(`Sẽ tính vào hạn mức gói ${agentPlan} của bạn`)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
  expect(screen.queryByText('MacBook của Minh Anh')).toBeNull()
  await waitFor(() => expect((screen.getByRole('button', { name: 'Cho phép một lần' }) as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(screen.getByRole('button', { name: 'Cho phép một lần' }))
  await waitFor(() => expect(f.calls.some(([k, v]) => k === 'computer.approve' && (v as { decision: string }).decision === 'once')).toBe(true))
})

test('lưới chặn trên máy ngoài: nhãn đỏ dưới lệnh, không có Luôn cho phép, vẫn ghi tên máy', async () => {
  mount(true, { ...card, ask: { kind: 'command', command: 'rm -rf /etc', cwd: '/' }, noAlways: true, guard: 'danger', reason: 'Lệnh nguy hiểm · Xoá thư mục hệ thống' })
  expect(await screen.findByText(/muốn chạy lệnh trên MacBook của Minh Anh/)).toBeTruthy()
  const why = screen.getByText('Lệnh nguy hiểm').closest('.apv-why')!
  expect(why.classList.contains('no')).toBe(true)
  expect(screen.getByText('rm -rf /etc').compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
})

test('lưới chặn trên thẻ CLI: không đọc hết lệnh hiện vàng', async () => {
  mount(true, { ...card, noAlways: true, agentName: 'Claude Code', agentPlan: 'Claude', guard: 'unreadable', reason: 'Không đọc hết lệnh · cần bạn xem' })
  expect(await screen.findByText(/muốn chạy lệnh trên máy này/)).toBeTruthy()
  expect(screen.getByText('Không đọc hết lệnh').closest('.apv-why')!.classList.contains('warn')).toBe(true)
})

const guardCard = (reason: string, guard?: 'danger' | 'unreadable'): ToolApproval => ({
  kind: 'tool-approval', id: 'f1', botId: 'b1', tool: 'shell', summary: 'sudo rm -rf /var/lib/postgresql', source: 'shell_guard', reason, noAlways: true, ...(guard ? { guard } : {}),
  state: 'waiting', since: new Date().toISOString(),
})
const mountTool = (c: ToolApproval) => {
  const f = fakeRpc()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ToolApprovalCard card={c} botName="Aris" /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('lưới chặn: lệnh nguy hiểm hiện nhãn đỏ, không có "Luôn cho phép"', async () => {
  mountTool(guardCard('Lệnh nguy hiểm · Xoá thư mục hệ thống', 'danger'))
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  const why = screen.getByText('Lệnh nguy hiểm').closest('.apv-why')!
  expect(why.classList.contains('no')).toBe(true)
  expect(why.textContent).toContain('Xoá thư mục hệ thống')
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Từ chối' })).toBeTruthy()
})

test('lưới chặn: không đọc hết lệnh hiện nhãn vàng', async () => {
  mountTool(guardCard('Không đọc hết lệnh · cần bạn xem', 'unreadable'))
  const why = (await screen.findByText('Không đọc hết lệnh')).closest('.apv-why')!
  expect(why.classList.contains('warn')).toBe(true)
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
})

test('lưới chặn: màu theo trường guard, không theo chữ của nhãn', async () => {
  mountTool(guardCard('Nhãn lạ · không theo mẫu', 'unreadable'))
  const why = (await screen.findByText('Nhãn lạ')).closest('.apv-why')!
  expect(why.classList.contains('warn')).toBe(true)
})

test('lưới chặn: thẻ cũ không có guard thì đoán theo nhãn', async () => {
  mountTool(guardCard('Lệnh nguy hiểm · Xoá thư mục home'))
  const why = (await screen.findByText('Lệnh nguy hiểm')).closest('.apv-why')!
  expect(why.classList.contains('no')).toBe(true)
})
