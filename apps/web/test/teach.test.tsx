import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { TeachBar, TeachPanel } from '../src/computer/TeachPanel.tsx'
import { RpcContext } from '../src/lib/rpc.ts'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { SkillDraftCard, type TeachCard } from '../src/shell/SkillDraftCard.tsx'
import { fakeRpc } from './fake-rpc.ts'

const draft = {
  name: 'xem-cong-no-an-phat', description: 'Dùng khi cần xem công nợ một tháng trên Cổng nhà cung cấp An Phát.',
  whenToUse: 'Khi cần xem công nợ theo tháng.', inputs: [{ key: 'thang', label: 'Tháng cần xem', example: '10' }],
  secrets: [{ label: 'Mật khẩu', how: 'fill_secret' as const, secretName: 'anphat/mat-khau' }],
  steps: [{ text: 'Mở ncc.anphat.test/dang-nhap', tool: 'browser_navigate', fromStep: 1 }, { text: 'Chọn "Tháng" = {{thang}}', tool: 'browser_act', fromStep: 3 }],
  check: 'Có dòng Tổng', output: 'Số tiền tổng', approval: 'Không bấm thanh toán', onError: 'Báo lại cho người dùng',
}
const steps = [
  { kind: 'navigate', url: 'https://ncc.anphat.test/dang-nhap', title: 'Đăng nhập', target: null, secret: false, frameFileId: 'f1' },
  { kind: 'input', url: 'https://ncc.anphat.test/dang-nhap', title: 'Đăng nhập', target: { role: 'textbox', name: 'Mật khẩu' }, secret: true },
  { kind: 'select', url: 'https://ncc.anphat.test/cong-no', title: 'Công nợ', target: { role: 'combobox', name: 'Tháng' }, value: '10', secret: false, note: 'Chọn tháng cần xem rồi đọc dòng Tổng.' },
]

function mount(state: string, ui: (f: ReturnType<typeof fakeRpc>) => React.ReactNode) {
  const f = fakeRpc()
  const r = f.rpc as unknown as Record<string, unknown>
  r.teach = {
    get: async (i: unknown) => { f.calls.push(['teach.get', i]); return { sessionId: 'ts1', botId: 'b1', state, error: null, draft, steps, trialRunId: null } },
    note: async (i: unknown) => { f.calls.push(['teach.note', i]); return { ok: true } },
    stop: async (i: unknown) => { f.calls.push(['teach.stop', i]); return { ok: true } },
    discard: async (i: unknown) => { f.calls.push(['teach.discard', i]); return { ok: true } },
    trial: async (i: unknown) => { f.calls.push(['teach.trial', i]); return { runId: 'r9' } },
    save: async (i: unknown) => { f.calls.push(['teach.save', i]); return { skillId: 'sk1', name: draft.name } },
  }
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui(f)}</RpcContext.Provider></QueryClientProvider>)
  return f
}

test('dải đỏ chỉ hiện khi phiên đang ghi; "Dừng và soạn skill" gọi teach.stop', async () => {
  const f = mount('recording', () => <TeachBar sessionId="ts1" botName="Aris" expiresAt={new Date(Date.now() + 18 * 60_000)} />)
  expect(await screen.findByText('Đang ghi thao tác để dạy Aris')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Dừng và soạn skill' }))
  await waitFor(() => expect(f.calls).toContainEqual(['teach.stop', { sessionId: 'ts1' }]))
})

test('phiên không còn ghi thì không có dải đỏ', async () => {
  const f = mount('drafting', () => <TeachBar sessionId="ts1" botName="Aris" expiresAt={new Date(Date.now() + 60_000)} />)
  await waitFor(() => expect(f.calls.some(([k]) => k === 'teach.get')).toBe(true))
  expect(screen.queryByText('Đang ghi thao tác để dạy Aris')).toBeNull()
})

test('ngăn dạy: bước theo tên phần tử, ô bí mật không lộ giá trị; gửi ghi chú gọi teach.note', async () => {
  const f = mount('recording', () => <TeachPanel sessionId="ts1" botName="Aris" />)
  expect(await screen.findByText('Nhập ô "Mật khẩu"')).toBeTruthy()
  expect(screen.getByText('••• bí mật, không ghi giá trị')).toBeTruthy()
  expect(screen.getByText('Chọn "Tháng" = 10')).toBeTruthy()
  expect(screen.getByText('Chọn tháng cần xem rồi đọc dòng Tổng.')).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Kể cho Aris bạn đang làm gì'), 'nếu không có đơn thì báo 0 đồng')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi ghi chú' }))
  await waitFor(() => expect(f.calls).toContainEqual(['teach.note', { sessionId: 'ts1', text: 'nếu không có đơn thì báo 0 đồng' }]))
})

const card = (over: Partial<TeachCard> = {}): TeachCard => ({ kind: 'teach', id: 'ts1', sessionId: 'ts1', botId: 'b1', userName: 'Minh Anh', steps: 6, state: 'draft', since: new Date(Date.now() - 3 * 60_000).toISOString(), ...over })

test('thẻ nháp hiện đủ mục; Lưu skill khoá tới khi chạy thử; chạy thử gửi đầu vào mới', async () => {
  const f = mount('draft', () => <SkillDraftCard card={card()} botName="Aris" botMascot="aris" />)
  expect(await screen.findByText('xem-cong-no-an-phat')).toBeTruthy()
  for (const h of ['Khi nào dùng', 'Đầu vào', 'Bí mật', 'Các bước', 'Kiểm tra và đầu ra', 'Cần duyệt và khi lỗi']) expect(screen.getByRole('button', { name: new RegExp(h) })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Lưu skill' })).toHaveProperty('disabled', true)
  const box = screen.getByRole('region', { name: 'Chạy thử với dữ liệu khác' })
  const input = within(box).getByLabelText('Tháng cần xem')
  expect((input as HTMLInputElement).value).toBe('')
  expect((input as HTMLInputElement).placeholder).toBe('Ví dụ: 10')
  await userEvent.type(input, '9')
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(f.calls).toContainEqual(['teach.trial', { sessionId: 'ts1', inputs: { thang: '9' } }]))
})

test('sau một lần chạy thử thì Lưu skill bật và có link xem lại phiên', async () => {
  mount('trial', () => <SkillDraftCard card={card({ state: 'trial', label: 'Chạy thử xong', trialRunId: 'r9', trialStatus: 'completed' })} botName="Aris" botMascot="aris" />)
  expect(await screen.findByText(/Chạy thử xong/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Xem lại phiên' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Lưu skill' })).toHaveProperty('disabled', false)
  expect(screen.getByRole('button', { name: /Chạy thử lại/ })).toBeTruthy()
})

test('Sửa rồi "Lưu không chạy thử" gửi đúng nháp đã sửa', async () => {
  const f = mount('draft', () => <SkillDraftCard card={card()} botName="Aris" botMascot="aris" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Sửa' }))
  const desc = screen.getByLabelText('Mô tả')
  await userEvent.clear(desc)
  await userEvent.type(desc, 'Dùng khi cần đọc tổng công nợ An Phát.')
  const step2 = screen.getByLabelText('Bước 2')
  await userEvent.clear(step2)
  await userEvent.type(step2, 'Chọn tháng {{{{thang}} rồi bấm Xem')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu không chạy thử' }))
  await waitFor(() => expect(f.calls).toContainEqual(['teach.save', { sessionId: 'ts1', draft: {
    ...draft, description: 'Dùng khi cần đọc tổng công nợ An Phát.',
    steps: [draft.steps[0], { ...draft.steps[1], text: 'Chọn tháng {{thang}} rồi bấm Xem' }],
  } }]))
})

test('đang ghi thì thẻ chỉ còn một dòng; đã lưu thì báo tên skill', async () => {
  mount('recording', () => <SkillDraftCard card={card({ state: 'recording' })} botName="Aris" botMascot="aris" />)
  expect(screen.getByText(/Minh Anh đang dạy Aris/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Lưu skill' })).toBeNull()
})

test('thẻ còn "đang dạy" nhưng phiên đã bị bỏ (runtime khởi động lại) thì báo đã dừng', async () => {
  mount('discarded', () => <SkillDraftCard card={card({ state: 'recording' })} botName="Aris" botMascot="aris" />)
  expect(await screen.findByText('Phiên dạy đã dừng giữa chừng, không có bản nháp')).toBeTruthy()
})

test('nháp skill khi xem thread của Lan: câu chờ đúng bản vẽ', async () => {
  mount('draft', () => <ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><SkillDraftCard card={card({ userName: 'Lan' })} botName="Aris" botMascot="aris" /></ThreadAccess.Provider>)
  expect(await screen.findByText('Chờ Lan chạy thử, lưu hoặc bỏ bản nháp.')).toBeTruthy()
})
