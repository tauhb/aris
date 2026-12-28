import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { waitingText } from '../src/lib/activity.ts'
import { BotChangeCard } from '../src/shell/BotChangeCard.tsx'
import { mascotColor } from '../src/components/Mascot.tsx'
import { BotCreatedLine, BotSpawnedLine } from '../src/shell/FleetCards.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { fakeRpc } from './fake-rpc.ts'

const card = (tool: string, summary: unknown, extra: Partial<ToolApproval> = {}): ToolApproval => ({ kind: 'tool-approval', id: 'c', botId: 'b1', tool, summary: typeof summary === 'string' ? summary : JSON.stringify(summary), source: 'mode', reason: null, state: 'waiting', since: new Date().toISOString(), ...extra })
const spawn = { action: 'spawn', name: 'Tín', description: 'Lấy số liệu công nợ từ sổ.', mascot: 'tin', model: 'deepseek-flash', instructions: 'Dòng một\nDòng hai' }
const ins = { action: 'instructions', childId: 'k', childName: 'Tín', childMascot: 'aris', before: 'Dòng một\nDòng cũ', instructions: 'Dòng một\nDòng mới', version: 1 }
const mount = (ui: ReactElement, canEdit = true) => {
  const f = fakeRpc()
  const r = f.rpc.approvals as Record<string, unknown>
  const get = r.get as (i: { botId: string }) => Promise<Record<string, unknown>>
  r.get = async (i: { botId: string }) => ({ ...(await get(i)), canEdit })
  const qc = new QueryClient()
  const spy = vi.spyOn(qc, 'invalidateQueries')
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return { ...f, spy }
}
const editable = async () => { const ta = await screen.findByRole('textbox') as HTMLTextAreaElement; await waitFor(() => expect(ta.readOnly).toBe(false)); return ta }
const ui = (c: ToolApproval) => <ToolApprovalCard card={c} botName="Aris" botMascot="aris" />

test('thẻ tạo bot: đủ tên, mô tả, model, Máy chung của space, Hỏi, chỉ dẫn; không có Luôn cho phép', async () => {
  mount(ui(card('spawn_bot', spawn)))
  expect(screen.getByText('Aris muốn tạo bot con')).toBeTruthy()
  expect(screen.getByText('Tín')).toBeTruthy()
  expect(screen.getByText('Lấy số liệu công nợ từ sổ.')).toBeTruthy()
  expect(screen.getByText('deepseek-flash')).toBeTruthy()
  expect(screen.getByText('Máy chung của space')).toBeTruthy()
  expect(await screen.findByText('Hỏi')).toBeTruthy()
  expect((await screen.findByRole('textbox') as HTMLTextAreaElement).value).toBe('Dòng một\nDòng hai')
  expect(screen.getByText(/kể cả ở chế độ Không hỏi/)).toBeTruthy()
  expect(screen.queryByText('Luôn cho phép')).toBeNull()
})

test('thẻ nhiễm vẫn không có Luôn cho phép và giữ giải thích nhiễm', async () => {
  mount(ui(card('spawn_bot', spawn, { source: 'taint', reason: 'Lượt này đã đọc trang web' })))
  expect(screen.getByText(/Lượt này đã đọc trang web/)).toBeTruthy()
  await screen.findByRole('button', { name: 'Cho phép' })
  expect(screen.queryByText('Luôn cho phép')).toBeNull()
})

test('sửa chỉ dẫn trên thẻ rồi cho phép: gửi edited', async () => {
  const f = mount(ui(card('spawn_bot', spawn)))
  const ta = await editable()
  await userEvent.clear(ta); await userEvent.type(ta, 'mới')
  await userEvent.click(screen.getByRole('button', { name: 'Cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'c', decision: 'once', edited: 'mới' }]))
})

test('không sửa thì không gửi edited', async () => {
  const f = mount(ui(card('spawn_bot', spawn)))
  await userEvent.click(await screen.findByRole('button', { name: 'Cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'c', decision: 'once' }]))
})

test('thẻ đổi chỉ dẫn: dòng bỏ và dòng thêm, cập nhật khi gõ, ghi tên bot con', async () => {
  mount(ui(card('set_child_instructions', ins)))
  expect(screen.getByText('Aris muốn đổi chỉ dẫn của Tín')).toBeTruthy()
  const diff = screen.getByRole('region', { name: /Thay đổi/ })
  expect(diff.querySelector('.d')?.textContent).toBe('Dòng cũ')
  expect(diff.querySelector('.a')?.textContent).toBe('Dòng mới')
  const ta = await editable()
  await userEvent.clear(ta); await userEvent.type(ta, 'Dòng một')
  expect(diff.querySelector('.a')).toBeNull()
  expect(diff.querySelector('.d')?.textContent).toBe('Dòng cũ')
})

test('thẻ đổi model: deepseek-flash → deepseek-pro, không hiện phần trước dấu /', () => {
  mount(ui(card('set_child_bot_model', { action: 'model', childId: 'k', childName: 'Hà', childMascot: 'ha', before: 'cred1/deepseek-flash', model: 'cred1/deepseek-pro' })))
  expect(screen.getByText('deepseek-flash')).toBeTruthy()
  expect(screen.getByText('deepseek-pro')).toBeTruthy()
  expect(screen.queryByText(/cred1/)).toBeNull()
  expect(screen.getByText('Từ lượt sau của Hà')).toBeTruthy()
})

test('thẻ đặt lịch: tên, lịch đọc được, 0/3, việc, câu về lịch chạy khi vắng mặt', () => {
  mount(ui(card('create_child_routine', { action: 'routine', childId: 'k', childName: 'Tín', childMascot: 'tin', name: 'Bảng công nợ sáng', instruction: 'Lập bảng công nợ.', trigger: {}, describe: '07:30 hằng ngày, giờ Việt Nam', used: 0 })))
  expect(screen.getByText('Bảng công nợ sáng')).toBeTruthy()
  expect(screen.getByText('07:30 hằng ngày, giờ Việt Nam')).toBeTruthy()
  expect(screen.getByText('Tín có 0/3 lịch do Aris đặt')).toBeTruthy()
  expect(screen.getByText('Lập bảng công nợ.')).toBeTruthy()
  expect(screen.getByText(/Lịch vẫn chạy khi bạn không có mặt/)).toBeTruthy()
})

test('quản trị xem thread của Lan: chỉ đọc, thấy "đang chờ Lan", không có nút, ô chỉ dẫn không sửa được', async () => {
  const f = mount(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}>{ui(card('spawn_bot', spawn))}</ThreadAccess.Provider>)
  expect(await screen.findByText('Chờ Lan, chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.')).toBeTruthy()
  expect(screen.getByText(/^đang chờ Lan ·/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(true)
  expect(f.calls.some(([k]) => k === 'approvals.answer')).toBe(false)
})

test('người của thread không phải chủ bot: cho phép và từ chối được, ô chỉ dẫn không sửa được', async () => {
  const f = mount(ui(card('spawn_bot', spawn)), false)
  expect(await screen.findByRole('button', { name: 'Từ chối' })).toBeTruthy()
  await waitFor(() => expect(screen.getByText('Chỉ dẫn')).toBeTruthy())
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'c', decision: 'once' }]))
})

test('thẻ đã xong: dòng gọn, Đã từ chối hoặc Đã cho phép', () => {
  mount(ui(card('spawn_bot', spawn, { state: 'denied' })))
  expect(screen.getByText(/Đã từ chối/)).toBeTruthy()
  expect(screen.queryByRole('textbox')).toBeNull()
})

const line = () => document.querySelector('.apv-done')?.textContent
test('thẻ đã cho phép: dòng đủ nội dung, tên bot in đậm', () => {
  mount(ui(card('set_child_instructions', ins, { state: 'allowed' })))
  expect(line()).toBe('Đã cho phép đổi chỉ dẫn của Tín')
  expect(document.querySelector('.apv-done b')?.textContent).toBe('Tín')
  expect(document.querySelector('.apv-done code')).toBeNull()
})
test('đã cho phép đổi model và đặt lịch ghi nội dung', () => {
  mount(ui(card('set_child_bot_model', { action: 'model', childId: 'k', childName: 'Hà', childMascot: 'ha', before: 'c/deepseek-flash', model: 'c/deepseek-pro' }, { state: 'allowed' })))
  expect(line()).toBe('Đã cho phép đổi model của Hà sang deepseek-pro')
})
test('đã cho phép đặt lịch ghi lịch', () => {
  mount(ui(card('create_child_routine', { action: 'routine', childId: 'k', childName: 'Tín', childMascot: 'tin', name: 'x', instruction: 'y', trigger: {}, describe: '07:30 hằng ngày', used: 0 }, { state: 'allowed' })))
  expect(line()).toBe('Đã cho phép đặt lịch cho Tín: 07:30 hằng ngày')
})
test('thẻ spawn đã cho phép không hiện dòng riêng', () => {
  mount(ui(card('spawn_bot', spawn, { state: 'allowed' })))
  expect(document.body.textContent).toBe('')
})
test('spawn bị từ chối, hết giờ, bỏ thẻ vẫn có dòng', () => {
  for (const [state, text] of [['denied', 'Đã từ chối tạo Tín'], ['timeout', 'Hết giờ chờ, đã từ chối tạo Tín'], ] as const) {
    const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={fakeRpc().rpc}>{ui(card('spawn_bot', spawn, { state }))}</RpcContext.Provider></QueryClientProvider>)
    expect(line()).toBe(text)
    unmount()
  }
})
test('thẻ bị bỏ nói đúng lý do; không rõ lý do thì không đổ cho người dùng', () => {
  for (const [cancelReason, text] of [['new-message', 'vì bạn nhắn tin khác'], ['fleet-off', 'vì đã tắt quản lý bot con'], ['stopped', 'vì lượt đã dừng'], ['restart', 'vì hệ thống vừa khởi động lại']] as const) {
    mount(ui(card('spawn_bot', spawn, { state: 'cancelled', cancelReason })))
    expect(line()).toBe(`Đã bỏ thẻ duyệt tạo Tín· ${text}`)
    cleanup()
  }
  mount(ui(card('spawn_bot', spawn, { state: 'cancelled' })))
  expect(line()).toBe('Đã bỏ thẻ duyệt tạo Tín')
})
test('thẻ fleet hỏng dạng khi đã xong: dùng nhãn tool, không hiện JSON', () => {
  mount(ui(card('spawn_bot', '{"action":"spawn"}', { state: 'denied' })))
  expect(line()).toBe('Đã từ chối Tạo bot con')
})
test('đổi chỉ dẫn: sửa rồi cho phép gửi edited', async () => {
  const f = mount(ui(card('set_child_instructions', ins)))
  const ta = await editable()
  await userEvent.clear(ta); await userEvent.type(ta, 'mới')
  await userEvent.click(screen.getByRole('button', { name: 'Cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'c', decision: 'once', edited: 'mới' }]))
})
test('thẻ nhiễm không phải spawn cũng không có Luôn cho phép và giữ giải thích', async () => {
  mount(ui(card('set_child_bot_model', { action: 'model', childId: 'k', childName: 'Hà', childMascot: 'ha', before: 'c/a', model: 'c/b' }, { source: 'taint', reason: 'Lượt này đã đọc trang web' })))
  expect(screen.getByText(/Lượt này đã đọc trang web/)).toBeTruthy()
  await screen.findByRole('button', { name: 'Cho phép' })
  expect(screen.queryByText('Luôn cho phép')).toBeNull()
})

test('dòng Đã tạo Tín mở bot con khi bấm và làm mới danh sách bot', async () => {
  const f = mount(<BotSpawnedLine card={{ kind: 'bot-spawned', id: 'x', botId: 'k1', name: 'Tín', mascot: 'tin' }} />)
  expect(f.spy).toHaveBeenCalledWith({ queryKey: ['bots'] })
  expect(f.spy).toHaveBeenCalledWith({ queryKey: ['sections'] })
  await userEvent.click(screen.getByRole('button', { name: /Đã tạo Tín/ }))
  expect(location.pathname).toBe('/app/k1')
})

test('dòng bot-created ở luồng con', () => {
  mount(<BotCreatedLine card={{ kind: 'bot-created', id: 'y', byName: 'Aris' }} botName="Tín" at={new Date()} />)
  expect(screen.getByText('Aris')).toBeTruthy()
  expect(screen.getByText(/tạo Tín/)).toBeTruthy()
  // Mức của bot con theo mức của bot cha: thẻ không đoán.
  expect(screen.queryByText(/chế độ/)).toBeNull()
})

test('summary không phải JSON đúng dạng: hiện như thẻ thường, không vỡ, không Luôn cho phép', async () => {
  for (const s of ['không phải json', '{"action":"spawn"}', 'null', '[]']) {
    const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={fakeRpc().rpc}>{ui(card('spawn_bot', s))}</RpcContext.Provider></QueryClientProvider>)
    expect(screen.getByText('Aris muốn tạo bot con')).toBeTruthy()
    expect(screen.queryByText('Luôn cho phép')).toBeNull()
    unmount()
  }
})

test('nhãn chờ duyệt cho bốn tool fleet', () => {
  expect(waitingText('approval', 'spawn_bot')).toBe('Chờ duyệt tạo bot con')
  expect(waitingText('approval', 'set_child_instructions')).toBe('Chờ duyệt đổi chỉ dẫn')
  expect(waitingText('approval', 'set_child_bot_model')).toBe('Chờ duyệt đổi model')
  expect(waitingText('approval', 'create_child_routine')).toBe('Chờ duyệt đặt lịch')
})

// Sidebar không được hiện tên tool thô ("Chờ duyệt create_group").
test('nhãn chờ duyệt cho hai tool nhóm', () => {
  expect(waitingText('approval', 'create_group')).toBe('Chờ duyệt tạo nhóm')
  expect(waitingText('approval', 'update_group')).toBe('Chờ duyệt sửa nhóm')
})

test('bot-change "Aris đổi chỉ dẫn" ở luồng con có Hoàn tác', async () => {
  mount(<BotChangeCard card={{ kind: 'bot-change', botId: 'b1', revisionIds: ['v1'], summary: 'Aris đổi chỉ dẫn', state: 'applied' }} messageId="m1" />)
  expect(document.querySelector('.chg')?.textContent).toBe('Aris đổi chỉ dẫn')
  expect(await screen.findByRole('button', { name: 'Hoàn tác' })).toBeTruthy()
})

test('thẻ fleet ghi đúng tên và linh vật của bot cha, không ghi cứng Aris', () => {
  const lead = (c: ToolApproval) => <ToolApprovalCard card={c} botName="Trưởng nhóm" botMascot="mai" />
  mount(lead(card('spawn_bot', spawn)))
  expect(screen.getByText('Trưởng nhóm muốn tạo bot con')).toBeTruthy()
  const face = document.querySelector('.flt-card h2 .mascot') as HTMLElement
  expect(face.style.getPropertyValue('--bot')).toBe(mascotColor('mai'))
  cleanup()
  const kid = { childId: 'k', childName: 'Tín', childMascot: 'tin' }
  const cases: Array<[string, unknown, string]> = [
    ['set_child_instructions', ins, 'Trưởng nhóm muốn đổi chỉ dẫn của Tín'],
    ['set_child_bot_model', { action: 'model', ...kid, before: 'c/a', model: 'c/b' }, 'Trưởng nhóm muốn đổi model của Tín'],
    ['create_child_routine', { action: 'routine', ...kid, name: 'Lịch', instruction: 'làm', describe: 'mỗi giờ', used: 1 }, 'Trưởng nhóm muốn đặt lịch cho Tín'],
  ]
  for (const [tool, plan, title] of cases) {
    mount(lead(card(tool, plan)))
    expect(screen.getByText(title)).toBeTruthy()
    if (tool === 'create_child_routine') expect(screen.getByText('Tín có 1/3 lịch do Trưởng nhóm đặt')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Aris')
    cleanup()
  }
})

test('dòng "Đã tạo": ghi tên bot cha gửi kèm thẻ; thẻ cũ không có thì không đoán', () => {
  mount(<BotSpawnedLine card={{ kind: 'bot-spawned', id: 'y', botId: 'k', name: 'Tín', mascot: 'tin', byName: 'Trưởng nhóm' }} />)
  expect(document.querySelector('.flt-made')?.textContent).toContain('Đã tạo Tín, bot con của Trưởng nhóm')
  cleanup()
  mount(<BotSpawnedLine card={{ kind: 'bot-spawned', id: 'z', botId: 'k', name: 'Tín', mascot: 'tin' }} />)
  expect(document.querySelector('.flt-made')?.textContent).toContain('Đã tạo Tín')
  expect(document.querySelector('.flt-made')?.textContent).not.toContain('Aris')
})

test('thẻ tạo bot có Làm ở đây: gửi here, thu thành dòng; thẻ khác và lúc chỉ đọc thì không có', async () => {
  const f = mount(ui(card('spawn_bot', spawn)))
  await userEvent.click(await screen.findByRole('button', { name: 'Làm ở đây' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'c', decision: 'here' }]))
  expect(await screen.findByText(/tự làm/)).toBeTruthy()
  cleanup()
  mount(ui(card('set_child_instructions', ins)))
  await screen.findByRole('button', { name: 'Cho phép' })
  expect(screen.queryByRole('button', { name: 'Làm ở đây' })).toBeNull()
  cleanup()
  // Người của thread không phải chủ bot vẫn chọn được Làm ở đây (runtime cho người của thread mọi quyết định trừ luôn cho phép và sửa).
  mount(ui(card('spawn_bot', spawn)), false)
  expect(await screen.findByRole('button', { name: 'Làm ở đây' })).toBeTruthy()
  cleanup()
  mount(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}>{ui(card('spawn_bot', spawn))}</ThreadAccess.Provider>)
  expect(screen.queryByRole('button', { name: 'Làm ở đây' })).toBeNull()
})

test('thẻ đã chọn Làm ở đây hiện dòng khi xem lại lịch sử', () => {
  mount(ui(card('spawn_bot', spawn, { state: 'here' })))
  expect(screen.getByText(/tự làm/)).toBeTruthy()
  expect(screen.getByText(/Tín/)).toBeTruthy()
})

test('chủ bot (canControl) xem thread của Lan: thẻ tạo bot có Cho phép và Từ chối; không có canControl thì chỉ đọc', async () => {
  mount(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan', canControl: true }}>{ui(card('spawn_bot', spawn))}</ThreadAccess.Provider>)
  expect(await screen.findByRole('button', { name: 'Cho phép' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Từ chối' })).toBeTruthy()
  cleanup()
  const f = mount(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}>{ui(card('spawn_bot', spawn))}</ThreadAccess.Provider>)
  await waitFor(() => expect(f.calls.some(([k]) => k === 'approvals.get')).toBe(true))
  expect(screen.queryByRole('button', { name: 'Cho phép' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Từ chối' })).toBeNull()
})

test('thẻ tạo bot con ghi đúng mức bot con sẽ chạy: chặt hơn giữa "Chỉ việc rủi ro" và mức bot cha', async () => {
  for (const [parent, shown] of [['ask', 'Hỏi'], ['never', 'Chỉ việc rủi ro']] as const) {
    const f = fakeRpc(); f.data.approval.mode = parent
    const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui(card('spawn_bot', spawn))}</RpcContext.Provider></QueryClientProvider>)
    await waitFor(() => expect(screen.getByText('Chế độ duyệt').nextElementSibling?.textContent).toBe(shown))
    unmount()
  }
})
