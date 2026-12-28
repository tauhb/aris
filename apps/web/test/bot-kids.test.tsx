import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { RoutineList } from '../src/routines/RoutineList.tsx'
import { BotFrom, BotKids } from '../src/shell/BotKids.tsx'
import { BotPanel } from '../src/shell/BotPanel.tsx'
import { Shell } from '../src/shell/Shell.tsx'
import { fakeRpc } from './fake-rpc.ts'

const mount = (f: ReturnType<typeof fakeRpc>, ui: ReactNode) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const mk = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id, spaceId: 's1', name, mascot: 'tron' as const, description: `${name} làm việc`, instructions: '', modelProvider: 'c1', modelId: 'mock-a', thinking: null, pinned: false, unread: 0,
  notify: 'all' as const, waiting: null, assignedBy: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, approvalMode: 'ask', ...extra,
}) as never
const aris = (extra: Record<string, unknown> = {}) => mk('b1', 'Aris', { mascot: 'aris', fleetEnabled: true, ...extra })
const kids = () => [mk('k1', 'Tín', { parent: { id: 'b1', name: 'Aris', mascot: 'aris' }, linked: true, approvalMode: 'ask' }), mk('k2', 'Hà', { parent: { id: 'b1', name: 'Aris', mascot: 'aris' }, linked: true, approvalMode: 'auto' })]
const sw = () => screen.getByRole('switch', { name: 'Quản lý bot con' }) as HTMLInputElement

test('bot thường: công tắc và danh sách con 2/10, bấm con thì mở', async () => {
  const open = vi.fn()
  render(<BotKids bot={aris()} kids={kids()} onOpen={open} onPatch={async () => {}} />)
  expect(sw().checked).toBe(true)
  expect(screen.getByText('2/10')).toBeTruthy()
  // Mỗi dòng con hiện chế độ duyệt của con theo nhãn của Cài đặt.
  expect([...document.querySelectorAll('.kid .s')].map((e) => e.textContent)).toEqual(['Hỏi', 'Tự động'])
  await userEvent.click(screen.getByRole('button', { name: /Tín/ }))
  expect(open).toHaveBeenCalledWith('k1')
  // Linh vật của con là component Mascot, không tự vẽ.
  expect(document.querySelectorAll('.kid .mascot')).toHaveLength(2)
})

test('tắt công tắc: gọi patch fleetEnabled false, hiện câu "vẫn chạy bình thường" khi còn con', async () => {
  const patch = vi.fn(async (_p: Record<string, unknown>) => {})
  function Host() {
    const [on, setOn] = useState(true)
    return <BotKids bot={aris({ fleetEnabled: on })} kids={kids()} onOpen={() => {}} onPatch={async (p) => { await patch(p); setOn(!!p.fleetEnabled) }} />
  }
  render(<Host />)
  expect(screen.queryByText(/vẫn chạy bình thường/)).toBeNull()
  await userEvent.click(sw())
  expect(patch).toHaveBeenCalledWith({ fleetEnabled: false })
  expect(await screen.findByText('Bot con vẫn chạy bình thường, chỉ là Aris không tạo hay sửa được nữa.')).toBeTruthy()
  expect(sw().checked).toBe(false)
  expect(screen.getByText('2/10')).toBeTruthy()
})

test('tắt, không có con: hiện "Tắt", không có câu ghi chú', () => {
  render(<BotKids bot={aris({ fleetEnabled: false })} kids={[]} onOpen={() => {}} onPatch={async () => {}} />)
  expect(screen.getByText('Tắt')).toBeTruthy()
  expect(screen.queryByText(/vẫn chạy bình thường/)).toBeNull()
})

test('lỗi RPC của công tắc hiện cho người dùng, công tắc về đúng trạng thái máy chủ', async () => {
  const onPatch = vi.fn(async () => { throw new Error('Bot con không quản lý được bot khác') })
  render(<BotKids bot={aris({ fleetEnabled: false })} kids={[]} onOpen={() => {}} onPatch={onPatch} />)
  await userEvent.click(sw())
  expect((await screen.findByRole('alert')).textContent).toBe('Bot con không quản lý được bot khác')
  expect(sw().checked).toBe(false)
})

test('bot con: thấy dòng "Do Aris tạo", không có công tắc; bấm dòng mở bot cha', async () => {
  const open = vi.fn()
  const child = kids()[0]!
  const f = mount(fakeRpc(), <BotPanel bot={child} spaceName="S" onPatch={async () => {}} kids={[]} onOpenBot={open} />)
  void f
  const from = await screen.findByRole('button', { name: /Do Aris tạo/ })
  expect(from.className).toBe('from')
  expect(screen.queryByRole('switch', { name: 'Quản lý bot con' })).toBeNull()
  // Dòng này là phần tử đầu của tab Cài đặt.
  const tab = await screen.findByRole('tabpanel', { name: 'Cài đặt' })
  expect(tab.firstElementChild?.contains(from)).toBe(true)
  await userEvent.click(from)
  expect(open).toHaveBeenCalledWith('b1')
})

test('cha đã lưu trữ (parent null, linked): không có dòng, có công tắc tắt và không bật được', async () => {
  const onPatch = vi.fn(async () => {})
  const { rerender } = render(<><BotFrom bot={aris({ linked: true, parent: null })} onOpen={() => {}} /><BotKids bot={aris({ linked: true, parent: null })} kids={[]} onOpen={() => {}} onPatch={onPatch} /></>)
  expect(document.querySelector('.from')).toBeNull()
  expect(sw().checked).toBe(true); expect(sw().disabled).toBe(false)
  await userEvent.click(sw())
  expect(onPatch).toHaveBeenCalledWith({ fleetEnabled: false })
  rerender(<BotKids bot={aris({ linked: true, parent: null, fleetEnabled: false })} kids={[]} onOpen={() => {}} onPatch={onPatch} />)
  expect(sw().checked).toBe(false); expect(sw().disabled).toBe(true)
  expect(screen.getByText(/do bot khác tạo/i)).toBeTruthy()
})

test('ngăn bot: mục Quản lý bot con nằm sau Chỉ dẫn cho Agent, trước Duyệt thao tác', async () => {
  const f = fakeRpc()
  mount(f, <BotPanel bot={aris()} spaceName="S" onPatch={async () => {}} kids={kids()} onOpenBot={() => {}} />)
  const tab = await screen.findByRole('tabpanel', { name: 'Cài đặt' })
  await within(tab).findByRole('button', { name: 'Lịch việc tự động' })
  const order = [...tab.querySelectorAll('.psec > header')].map((h) => h.textContent ?? '')
  const at = (s: string) => order.findIndex((t) => t.includes(s))
  expect(at('Quản lý bot con')).toBeGreaterThan(at('Chỉ dẫn cho Agent'))
  expect(at('Quản lý bot con')).toBeLessThan(at('Duyệt thao tác'))
})

test('routine do bot tạo có nhãn "Do Aris đặt"; do người đặt thì không có', async () => {
  const base = { id: 'r1', botId: 'b1', botName: 'Tín', botMascot: 'tron', spaceId: 's1', name: 'Bảng công nợ sáng', enabled: true, trigger: { kind: 'schedule', every: 'day', at: '07:30' }, describe: 'Mỗi ngày lúc 07:30', notify: 'always', timezone: 'Asia/Ho_Chi_Minh', nextRunAt: null, failCount: 0, last: null, canEdit: true, instruction: 'Việc', model: null, hasKey: false }
  mount(fakeRpc({ routines: [{ ...base, createdByName: 'Aris' }, { ...base, id: 'r2', name: 'Tự đặt', createdByName: null }] as never }), <RoutineList scope={{ botId: 'b1' }} bot={{ id: 'b1', name: 'Tín', mascot: 'tron' }} />)
  expect(await screen.findByText('Do Aris đặt')).toBeTruthy()
  expect(screen.getAllByText(/^Do .* đặt$/)).toHaveLength(1)
})

test('Shell: đổi công tắc thì danh sách bot được tải lại, kể cả khi RPC lỗi', async () => {
  const f = fakeRpc()
  const list = vi.spyOn(f.rpc.bots, 'list')
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Shell botId="b1" /></RpcContext.Provider></QueryClientProvider>)
  const toggle = await screen.findByRole('switch', { name: 'Quản lý bot con' }) as HTMLInputElement
  expect(toggle.checked).toBe(false)
  await waitFor(() => expect(list).toHaveBeenCalled())
  let n = list.mock.calls.length
  await userEvent.click(toggle)
  await waitFor(() => expect(f.calls).toContainEqual(['bots.update', { id: 'b1', patch: { fleetEnabled: true } }]))
  await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(n))
  await waitFor(() => expect((screen.getByRole('switch', { name: 'Quản lý bot con' }) as HTMLInputElement).checked).toBe(true))
  // RPC lỗi: hiện lỗi và vẫn tải lại.
  vi.spyOn(f.rpc.bots, 'update').mockRejectedValueOnce(new Error('Chỉ chủ bot đổi được'))
  n = list.mock.calls.length
  await userEvent.click(screen.getByRole('switch', { name: 'Quản lý bot con' }))
  expect((await screen.findByText('Chỉ chủ bot đổi được')).closest('[role=alert]')).toBeTruthy()
  await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(n))
})

test('người xem không có quyền sửa: công tắc bị khoá; BotPanel khoá khi không phải chủ bot hay quản trị', async () => {
  render(<BotKids bot={aris()} kids={[]} onOpen={() => {}} onPatch={async () => {}} readOnly />)
  expect(sw().disabled).toBe(true)
  // Ghi chú bot là của riêng người xem nên canEdit của memory luôn đúng; quyền sửa bot là canManage.
  const f = fakeRpc()
  mount(f, <BotPanel bot={aris({ canManage: false })} spaceName="S" onPatch={async () => {}} kids={[]} onOpenBot={() => {}} />)
  await waitFor(() => expect((screen.getAllByRole('switch', { name: 'Quản lý bot con' }).at(-1) as HTMLInputElement).disabled).toBe(true))
})

test('bot người xem không quản lý được: chỉ dẫn chỉ đọc, không có nút Lưu chỉ dẫn', async () => {
  const f = fakeRpc()
  mount(f, <BotPanel bot={aris({ canManage: false, instructions: 'Luôn mở đầu bằng "Dạ,"' })} spaceName="S" onPatch={async () => {}} kids={[]} onOpenBot={() => {}} />)
  const box = await waitFor(() => document.getElementById('bp-ins') as HTMLTextAreaElement)
  expect(box.readOnly).toBe(true)
  expect(screen.queryByRole('button', { name: 'Lưu chỉ dẫn' })).toBeNull()
})
