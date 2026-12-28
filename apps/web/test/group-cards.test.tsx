import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { parseGroupPlan } from '../src/shell/GroupCards.tsx'
import { ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { subagentGroups } from '../src/shell/SubagentCard.tsx'
import type { Message } from '@aris/contracts'
import { renderCard } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(cleanup)
const renderWithRpc = (ui: ReactElement) => {
  const f = fakeRpc()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const card = (tool: string, summary: string, extra: Partial<ToolApproval> = {}): ToolApproval => ({ kind: 'tool-approval', id: 'c1', botId: 'b1', tool, summary, source: 'fleet', reason: null, state: 'waiting', since: new Date().toISOString(), ...extra })
const create = JSON.stringify({ action: 'group-create', name: 'Chốt sổ', main: 'Tín', members: [{ id: 'b1', name: 'Tín' }, { id: 'b2', name: 'Hà' }], order: ['b1', 'b2'] })
const update = (over: object = {}) => JSON.stringify({ action: 'group-update', groupId: 'g1', threadId: 't', group: 'Kế toán', added: ['Mai'], addIds: ['b3'], removed: [], removeIds: [], main: 'Hà', mainId: 'b2', mainBefore: 'Tín', ...over })

test('thẻ tạo nhóm liệt kê đủ thành viên, có bot chính, không có Luôn cho phép', async () => {
  renderWithRpc(<ToolApprovalCard card={card('create_group', create)} botName="Tín" />)
  expect(screen.getByText('Tín muốn tạo nhóm Chốt sổ')).toBeTruthy()
  expect(screen.getAllByRole('listitem').map((l) => l.textContent)).toEqual(['TínBot chính', 'Hà'])
  expect(await screen.findByRole('button', { name: 'Từ chối' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Luôn/ })).toBeNull()
})

test('thẻ sửa nhóm chỉ ghi phần có đổi', () => {
  renderWithRpc(<ToolApprovalCard card={card('update_group', update())} botName="Tín" />)
  expect(screen.getByText('Tín muốn sửa nhóm Kế toán')).toBeTruthy()
  // Bản vẽ dùng nhãn trái riêng cho từng dòng, nên nhãn và giá trị là hai phần tử.
  const main = screen.getByText('Bot chính').closest('li') as HTMLElement
  expect(main.textContent).toBe('Bot chínhTínđổi thànhHà')
  expect(within(screen.getByText('Thêm').closest('li') as HTMLElement).getByText('Mai')).toBeTruthy()
  expect(screen.queryByText('Gỡ')).toBeNull()
  expect(screen.queryByText('Đổi tên')).toBeNull()
})

test('thẻ sửa nhóm có đổi tên và gỡ bot', () => {
  renderWithRpc(<ToolApprovalCard card={card('update_group', update({ name: 'Sổ mới', added: [], addIds: [], removed: ['Lan'], removeIds: ['b2'] }))} botName="Tín" />)
  expect(within(screen.getByText('Đổi tên').closest('li') as HTMLElement).getByText('Sổ mới')).toBeTruthy()
  expect(within(screen.getByText('Gỡ').closest('li') as HTMLElement).getByText('Lan')).toBeTruthy()
  expect(screen.queryByText('Thêm')).toBeNull()
})

test('JSON sai dạng rơi về thẻ thường, không có Luôn cho phép', async () => {
  expect(parseGroupPlan('create_group', '{"action":"x"}')).toBeNull()
  expect(parseGroupPlan('update_group', 'không phải json')).toBeNull()
  renderWithRpc(<ToolApprovalCard card={card('create_group', 'không phải json')} botName="Tín" />)
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Luôn/ })).toBeNull()
})

test('thẻ sửa nhóm không đổi gì, hay đổi tên thành rỗng, rơi về thẻ thường', () => {
  expect(parseGroupPlan('update_group', update({ added: [], addIds: [], main: undefined, mainId: undefined, mainBefore: undefined }))).toBeNull()
  expect(parseGroupPlan('update_group', update({ name: '' }))).toBeNull()
  expect(parseGroupPlan('update_group', update({ name: '', added: [], addIds: [], main: undefined, mainId: undefined, mainBefore: undefined }))).toBeNull()
  expect(parseGroupPlan('update_group', update({ added: [], addIds: [], main: undefined, mainId: undefined, mainBefore: undefined, name: 'Sổ mới' }))).toMatchObject({ action: 'update', name: 'Sổ mới' })
})

test('thẻ đã xong không tải danh sách bot (chỉ thẻ đang chờ cần linh vật)', async () => {
  const f = fakeRpc()
  const list = vi.spyOn(f.rpc.bots, 'list')
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>
    <ToolApprovalCard card={card('create_group', create, { state: 'allowed' })} botName="Tín" />
  </RpcContext.Provider></QueryClientProvider>)
  expect(screen.getByText('Đã cho phép')).toBeTruthy()
  await new Promise((r) => setTimeout(r, 30))
  expect(list).not.toHaveBeenCalled()
})

test('thẻ xong: dòng gọn một dòng', () => {
  renderWithRpc(<ToolApprovalCard card={card('create_group', create, { state: 'allowed' })} botName="Tín" />)
  expect(screen.getByText('Đã cho phép')).toBeTruthy()
  expect(screen.getByText(/tạo nhóm Chốt sổ/)).toBeTruthy()
})

test('Mở nhóm trên thẻ đã tạo nhóm đi tới /app/g/<id>', async () => {
  const f = fakeRpc()
  const push = vi.spyOn(window.history, 'pushState')
  const m = { id: 'm1', role: 'system', blocks: [{ type: 'card', card: { kind: 'group-created', id: 'k', groupId: 'g9', name: 'Chốt sổ' } }] } as unknown as Message
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>
    {renderCard(m, { botName: 'Tín', botMascot: 'aris', answered: false, wf: subagentGroups([]) })}
  </RpcContext.Provider></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Mở nhóm' }))
  expect(String(push.mock.calls.at(-1)?.[2])).toBe('/app/g/g9')
})

test('thẻ đã tạo nhóm làm mới danh sách nhóm để sidebar có nhóm mới ngay', async () => {
  const f = fakeRpc()
  const qc = new QueryClient()
  const inv = vi.spyOn(qc, 'invalidateQueries')
  const m = { id: 'm1', role: 'system', blocks: [{ type: 'card', card: { kind: 'group-created', id: 'k', groupId: 'g9', name: 'Chốt sổ' } }] } as unknown as Message
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>
    {renderCard(m, { botName: 'Tín', botMascot: 'aris', answered: false, wf: subagentGroups([]) })}
  </RpcContext.Provider></QueryClientProvider>)
  await screen.findByRole('button', { name: 'Mở nhóm' })
  expect(inv).toHaveBeenCalledWith({ queryKey: ['groups'] })
})
