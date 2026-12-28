import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Approvals, BotApprovalsSection } from '../src/settings/Approvals.tsx'
import { DecisionLog } from '../src/settings/DecisionLog.tsx'
import { AskCard, type Ask } from '../src/shell/AskCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { fakeRpc } from './fake-rpc.ts'

const mount = (ui: ReactNode, f = fakeRpc()) => {
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const tool: ToolApproval = {
  kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'write_file', summary: '/home/a/bao-cao/cong-no-10.xlsx',
  source: 'taint', reason: 'Lượt này đã đọc nội dung từ web', state: 'waiting', since: new Date().toISOString(),
}
const ask: Ask = { kind: 'ask', id: 'h1', botId: 'b1', question: 'Em lưu bảng nào?', options: ['Theo đơn hàng', 'Theo hoá đơn'], multiple: false, allowText: true, state: 'waiting', since: new Date().toISOString() }

test('lý do đã có dấu câu thì không thêm dấu chấm', () => {
  mount(<ToolApprovalCard card={{ ...tool, id: 'd1', source: 'bot', reason: 'Gửi báo giá đã duyệt hôm qua.' }} botName="Tín" />)
  expect(screen.getByText('Gửi báo giá đã duyệt hôm qua.')).toBeTruthy()
  mount(<ToolApprovalCard card={{ ...tool, id: 'd2', source: 'bot', reason: 'Gửi cho cả phòng?' }} botName="Tín" />)
  expect(screen.getByText('Gửi cho cả phòng?')).toBeTruthy()
  mount(<ToolApprovalCard card={{ ...tool, id: 'd3', source: 'bot', reason: 'Ghi tệp mới' }} botName="Tín" />)
  expect(screen.getByText('Ghi tệp mới.')).toBeTruthy()
})

test('thẻ duyệt: tên dễ đọc, lý do taint, cho phép một lần gửi once', async () => {
  const f = mount(<ToolApprovalCard card={tool} botName="Aris" />)
  expect(screen.getByRole('heading', { name: /Aris muốn ghi tệp/ })).toBeTruthy()
  expect(screen.getByText('/home/a/bao-cao/cong-no-10.xlsx')).toBeTruthy()
  expect(screen.getByText(/Lượt này đã đọc nội dung từ web/)).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: 'Cho phép một lần' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k1', decision: 'once' }]))
  expect(await screen.findByText(/Đã cho phép/)).toBeTruthy()
})

test('thẻ duyệt: "Luôn cho phép" gửi mẫu đã sửa; mặc định gợi ý thư mục', async () => {
  const f = mount(<ToolApprovalCard card={tool} botName="Aris" />)
  const input = await screen.findByLabelText('Luôn cho phép Aris với mẫu') as HTMLInputElement
  expect(input.value).toBe('/home/a/bao-cao')
  await userEvent.clear(input); await userEvent.type(input, '/home/a')
  await userEvent.click(screen.getByRole('button', { name: 'Luôn cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k1', decision: 'always', pattern: '/home/a' }]))
})

test('thẻ duyệt: lệnh nhiều dòng giữ nguyên xuống dòng trong mẫu "Luôn cho phép"', async () => {
  const cmd = 'ls -la /home/aris\nrm -v /home/aris/thu.txt'
  const f = mount(<ToolApprovalCard card={{ ...tool, id: 'k9', tool: 'shell', summary: cmd, source: 'auto', reason: 'xoá tệp' }} botName="Bin" />)
  const box = await screen.findByLabelText('Luôn cho phép Bin với mẫu') as HTMLTextAreaElement
  expect(box.value).toBe(cmd)
  await userEvent.click(screen.getByRole('button', { name: 'Luôn cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k9', decision: 'always', pattern: cmd }]))
})

test('thẻ shell có bí mật: không có nút "Luôn cho phép" lẫn ô mẫu, vẫn cho phép một lần và từ chối được', async () => {
  const card: ToolApproval = { ...tool, id: 'k7', tool: 'shell', summary: 'echo $X · bí mật api/env', source: 'mode', reason: 'Lệnh dùng bí mật luôn cần duyệt', noAlways: true }
  const f = mount(<ToolApprovalCard card={card} botName="Aris" />)
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Từ chối' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
  expect(screen.queryByLabelText(/Luôn cho phép Aris với mẫu/)).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Cho phép một lần' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k7', decision: 'once' }]))
})

test('thẻ shell không bí mật (không có cờ) vẫn có "Luôn cho phép"', async () => {
  mount(<ToolApprovalCard card={{ ...tool, id: 'k8', tool: 'shell', summary: 'ls -la /tmp', source: 'mode', reason: null }} botName="Aris" />)
  expect(await screen.findByRole('button', { name: 'Luôn cho phép' })).toBeTruthy()
  expect(screen.getByLabelText('Luôn cho phép Aris với mẫu')).toBeTruthy()
})

test('thẻ duyệt: từ chối gửi deny; người không có quyền không thấy nút; đã bỏ hiện lý do', async () => {
  const f = mount(<ToolApprovalCard card={{ ...tool, tool: 'shell', summary: 'rm -rf ~/tmp', source: 'mode', reason: null }} botName="Aris" />)
  expect(screen.getByRole('heading', { name: /Aris muốn chạy lệnh/ })).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k1', decision: 'deny' }]))
  expect(await screen.findByText(/Đã từ chối/)).toBeTruthy()
})

test('thẻ duyệt: người của thread không phải chủ bot vẫn cho phép một lần và từ chối, không có "Luôn cho phép"', async () => {
  const f = fakeRpc(); f.data.approval.canEdit = false
  mount(<ToolApprovalCard card={tool} botName="Tín" />, f)
  expect(await screen.findByText('Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Từ chối' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
  expect(screen.queryByLabelText(/Luôn cho phép Tín với mẫu/)).toBeNull()
  expect(screen.getByText(/đang chờ bạn/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Cho phép một lần' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k1', decision: 'once' }]))
})

test('thẻ không có "Luôn cho phép" sẵn (shell có bí mật): không ghi dòng chỉ chủ bot đặt được', async () => {
  const f = fakeRpc(); f.data.approval.canEdit = false
  mount(<ToolApprovalCard card={{ ...tool, tool: 'shell', summary: 'echo $X · bí mật api/env', noAlways: true }} botName="Tín" />, f)
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(screen.queryByText('Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được')).toBeNull()
})

test('thẻ duyệt ở thread nhóm: không phải chủ bot hay quản trị thì chỉ thấy lời chờ', async () => {
  const f = fakeRpc(); f.data.approval.canEdit = false
  mount(<ToolApprovalCard card={tool} botName="Aris" shared />, f)
  expect(await screen.findByText('Chờ chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cho phép một lần' })).toBeNull()
})

test('thẻ duyệt khi quản trị xem thread của Lan: chỉ đọc, không nút nào, chờ Lan', async () => {
  const f = mount(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><ToolApprovalCard card={tool} botName="Tín" /></ThreadAccess.Provider>)
  expect(await screen.findByText('Chờ Lan, chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.')).toBeTruthy()
  expect(screen.getByText(/đang chờ Lan ·/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(f.calls.some(([k]) => k === 'approvals.answer')).toBe(false)
})

test('thẻ duyệt đã bỏ: dòng gọn "vì bạn nhắn tin khác"', () => {
  mount(<ToolApprovalCard card={{ ...tool, state: 'cancelled', cancelReason: 'new-message' }} botName="Aris" />)
  expect(screen.getByText(/Đã bỏ thẻ duyệt/)).toBeTruthy()
  expect(screen.getByText(/vì bạn nhắn tin khác/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

test('AskCard: chọn một lựa chọn rồi Gửi; trả lời bằng chữ thắng lựa chọn', async () => {
  const f = mount(<AskCard card={ask} botName="Aris" botMascot="aris" />)
  expect(screen.getByRole('heading', { name: /Aris hỏi bạn/ })).toBeTruthy()
  const send = screen.getByRole('button', { name: 'Gửi' }) as HTMLButtonElement
  expect(send.disabled).toBe(true)
  await userEvent.click(screen.getByRole('radio', { name: 'Theo hoá đơn' }))
  await userEvent.click(send)
  await waitFor(() => expect(f.calls).toContainEqual(['human.answer', { botId: 'b1', cardId: 'h1', answer: 'Theo hoá đơn' }]))
  expect(await screen.findByText('đã trả lời')).toBeTruthy()
})

test('AskCard nhiều lựa chọn gửi mảng, kèm chữ nếu có', async () => {
  const f = mount(<AskCard card={{ ...ask, multiple: true }} botName="Aris" botMascot="aris" />)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Theo đơn hàng' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Theo hoá đơn' }))
  await userEvent.type(screen.getByLabelText('Trả lời khác'), 'mỗi bảng một sheet')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['human.answer', { botId: 'b1', cardId: 'h1', answer: ['Theo đơn hàng', 'Theo hoá đơn', 'mỗi bảng một sheet'] }]))
})

test('AskCard đã trả lời hiện câu trả lời, không còn nút', () => {
  mount(<AskCard card={{ ...ask, state: 'answered', answer: 'Theo đơn hàng' }} botName="Aris" botMascot="aris" />)
  expect(screen.getByText('Theo đơn hàng')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

test('Duyệt của bot trong ngăn: chế độ hiện khi thu gọn, mức tối thiểu của space khoá chế độ lỏng hơn, thêm và xoá luật', async () => {
  const f = fakeRpc(); f.data.approval.spaceMin = 'auto'
  f.data.approval.rules = [{ id: 'sr', effect: 'block', tool: 'shell', pattern: 'rm -rf *', scope: 'space', createdBy: 'u9', createdByName: 'Chị Lan', createdAt: new Date(), canRemove: false }]
  mount(<BotApprovalsSection bot={{ id: 'b1', name: 'Aris' }} />, f)
  const region = await screen.findByRole('region', { name: 'Duyệt thao tác' })
  expect(within(region).queryByRole('radio')).toBeNull()
  await userEvent.click(within(region).getByRole('button', { name: 'Duyệt thao tác' }))
  const never = await screen.findByRole('radio', { name: 'Không hỏi' }) as HTMLInputElement
  expect(never.disabled).toBe(true)
  expect(screen.getByText(/đặt tối thiểu là/)).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: 'Tự động' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.setMode', { botId: 'b1', mode: 'auto' }]))

  const list = await screen.findByRole('list', { name: 'Cho phép và chặn' })
  expect(within(list).getByText('rm -rf *')).toBeTruthy()
  expect(within(list).getByText(/^Space · Chị Lan/)).toBeTruthy()
  expect(within(list).queryByRole('button', { name: /Xoá luật/ })).toBeNull()
  expect(screen.queryByLabelText('Tool')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm luật' }))
  await userEvent.selectOptions(screen.getByLabelText('Tool'), 'write_file')
  await userEvent.type(screen.getByLabelText('Mẫu'), '/home/a/bao-cao')
  await userEvent.click(within(document.querySelector('.apb-add') as HTMLElement).getByRole('button', { name: 'Thêm luật' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.rules.add', { botId: 'b1', effect: 'allow', tool: 'write_file', pattern: '/home/a/bao-cao' }]))
  await userEvent.click(await within(list).findByRole('button', { name: /Xoá luật Ghi tệp/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.rules.remove', { id: 'r2' }]))
})

test('Cài đặt → Duyệt: đổi chế độ tối thiểu và thêm luật chặn của space', async () => {
  const f = mount(<Approvals />)
  await userEvent.click(await screen.findByRole('radio', { name: 'Hỏi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.space.set', { spaceId: 's1', minMode: 'ask' }]))
  const box = screen.getByRole('table', { name: 'Luật của space' }).closest('.apm-list') as HTMLElement
  await userEvent.type(within(box).getByLabelText('Mẫu'), '*chuyen-khoan*')
  await userEvent.click(within(box).getByRole('button', { name: 'Thêm luật' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.rules.add', { spaceId: 's1', effect: 'block', tool: '*', pattern: '*chuyen-khoan*' }]))
})

test('Cài đặt → Duyệt: thành viên thường chỉ xem', async () => {
  const f = fakeRpc(); f.data.approval.canEditSpace = false
  mount(<Approvals />, f)
  expect(((await screen.findByRole('radio', { name: 'Hỏi' })) as HTMLInputElement).disabled).toBe(true)
  expect(screen.queryByRole('button', { name: 'Thêm luật' })).toBeNull()
})

test('chủ bot (canControl) xem thread của Lan: thẻ duyệt vẫn đủ nút, có Luôn cho phép; người xem khác chỉ đọc', async () => {
  const f = mount(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan', canControl: true }}><ToolApprovalCard card={tool} botName="Tín" /></ThreadAccess.Provider>)
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'Luôn cho phép' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Từ chối' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Từ chối' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k1', decision: 'deny' }]))
})

test('thẻ hỏi khi xem thread của Lan: câu chờ đúng bản vẽ', () => {
  mount(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan', canControl: true }}><AskCard card={ask} botName="Tín" botMascot="tin" /></ThreadAccess.Provider>)
  expect(screen.getByText('Chờ Lan trả lời.')).toBeTruthy()
})

test('luật "Luôn cho phép" của use_tool hiện tên nguồn và thao tác, không hiện khoá thô', async () => {
  const f = fakeRpc()
  const key = '7f1c2d4e-0000-4000-8000-000000000001:send_message'
  f.data.approval.rules = [{ id: 'ut', effect: 'allow', tool: 'use_tool', pattern: key, patternLabel: 'Gmail · Gửi thư', scope: 'bot', createdBy: 'u1', createdByName: 'Minh Anh', createdAt: new Date(), canRemove: true }]
  mount(<BotApprovalsSection bot={{ id: 'b1', name: 'Aris' }} />, f)
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt thao tác' }))
  const list = await screen.findByRole('list', { name: 'Cho phép và chặn' })
  expect(within(list).getByText('Gmail · Gửi thư')).toBeTruthy()
  expect(within(list).queryByText(key)).toBeNull()
  expect(within(list).getByRole('button', { name: 'Xoá luật use_tool Gmail · Gửi thư' })).toBeTruthy()
})

const now = new Date()
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000)
type LogItem = Awaited<ReturnType<Rpc['approvals']['log']['list']>>['items'][number]
const logItem = (id: string, o: Partial<LogItem> = {}): LogItem => ({
  id, at: now, botId: 'b1', botName: 'Aris', botMascot: 'aris', tool: 'shell', summary: `echo ${id}`, verdict: 'allow', source: 'rule', reason: null, decidedByName: null, decidedForName: null, hasNote: false, ...o,
})
const LOG_BOTS = [{ id: 'b1', name: 'Aris', mascot: 'aris' }, { id: 'b2', name: 'Mai', mascot: 'mai' }]

test('Nhật ký: đủ cột, nhóm "Hôm nay", tên tool dễ đọc, dòng lưới chặn và người duyệt', async () => {
  const f = fakeRpc()
  f.data.approvalLog = { bots: LOG_BOTS, items: [
    logItem('d1', { summary: 'sudo rm -rf /var/lib/postgresql', verdict: 'deny', source: 'user', decidedByName: 'Minh Anh', reason: 'Lệnh nguy hiểm · Xoá thư mục hệ thống' }),
    logItem('d2', { summary: 'rm -rf "$BUILD_DIR"', verdict: 'ask', source: 'shell_guard', reason: 'Không đọc hết lệnh · cần bạn xem' }),
    logItem('d3', { tool: 'write_file', summary: '/home/tin/bao-cao.xlsx', source: 'rule', reason: 'Cho phép /home/tin' }),
  ] }
  mount(<DecisionLog spaceId="s1" />, f)
  const table = await screen.findByRole('table', { name: 'Nhật ký duyệt' })
  for (const h of ['Giờ', 'Bot', 'Thao tác', 'Kết quả', 'Vì sao']) expect(within(table).getByRole('columnheader', { name: h })).toBeTruthy()
  expect(await within(table).findByText('Hôm nay')).toBeTruthy()
  expect(within(table).getAllByText('Chạy lệnh').length).toBe(2)
  expect(within(table).getByText('Ghi tệp')).toBeTruthy()
  expect(within(table).getByText('Minh Anh từ chối')).toBeTruthy()
  // Dòng phụ một hàng, cắt bằng dấu ba chấm: toàn văn nằm ở title.
  expect(within(table).getByText('Lệnh nguy hiểm · Xoá thư mục hệ thống').getAttribute('title')).toBe('Lệnh nguy hiểm · Xoá thư mục hệ thống')
  expect(within(table).getByText('Lưới chặn')).toBeTruthy()
  expect(within(table).getByText('Đang chờ duyệt · Không đọc hết lệnh · cần bạn xem')).toBeTruthy()
  expect(within(table).getByText('Theo luật')).toBeTruthy()
  expect(within(table).getByText('Từ chối')).toBeTruthy()
  expect(within(table).getByText('Đã hỏi')).toBeTruthy()
  const sum = within(table).getByRole('button', { name: 'sudo rm -rf /var/lib/postgresql' })
  expect(sum.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(sum)
  expect(sum.getAttribute('aria-expanded')).toBe('true')
})

test('Nhật ký: nhóm theo ngày "Hôm qua" và ngày/tháng; rỗng thì hiện câu chưa có', async () => {
  const f = fakeRpc()
  const old = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 5, 9, 15)
  f.data.approvalLog = { bots: LOG_BOTS, items: [logItem('d1', { at: hoursAgo(0) }), logItem('d2', { at: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 17, 20) }), logItem('d3', { at: old })] }
  mount(<DecisionLog spaceId="s1" />, f)
  const table = await screen.findByRole('table', { name: 'Nhật ký duyệt' })
  expect(await within(table).findByText('Hôm qua')).toBeTruthy()
  expect(within(table).getByText(`${String(old.getDate()).padStart(2, '0')}/${String(old.getMonth() + 1).padStart(2, '0')}`)).toBeTruthy()
  expect(within(table).getByText('09:15')).toBeTruthy()

  const g = fakeRpc()
  mount(<DecisionLog spaceId="s2" />, g)
  expect(await screen.findByText('Chưa có quyết định nào.')).toBeTruthy()
})

test('Nhật ký: đổi bộ lọc gọi lại RPC với tham số mới; "Xem thêm" gửi cursor', async () => {
  const f = fakeRpc()
  f.data.approvalLog = { bots: LOG_BOTS, page: 2, items: [logItem('d1'), logItem('d2', { botId: 'b2', botName: 'Mai', botMascot: 'mai', verdict: 'deny' }), logItem('d3')] }
  mount(<DecisionLog spaceId="s1" />, f)
  await screen.findByText('echo d1')
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.log.list', { spaceId: 's1' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Xem thêm' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.log.list', { spaceId: 's1', cursor: '2' }]))
  expect(await screen.findByText('echo d3')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Xem thêm' })).toBeNull()

  await userEvent.selectOptions(screen.getByLabelText('Lọc theo bot'), 'b2')
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.log.list', { spaceId: 's1', botId: 'b2' }]))
  await userEvent.selectOptions(screen.getByLabelText('Lọc theo kết quả'), 'deny')
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.log.list', { spaceId: 's1', botId: 'b2', verdict: 'deny' }]))
  expect(within(screen.getByLabelText('Lọc theo kết quả')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Mọi kết quả', 'Cho phép', 'Từ chối', 'Đã hỏi'])
  expect(within(screen.getByLabelText('Lọc theo bot')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Mọi bot', 'Aris', 'Mai'])
})

test('Cài đặt → Duyệt: mục Nhật ký nằm dưới luật của space', async () => {
  mount(<Approvals />)
  expect(await screen.findByRole('heading', { name: 'Nhật ký' })).toBeTruthy()
})

test('Duyệt của bot: chọn được "Chỉ việc rủi ro"; space tối thiểu mức này thì khoá Tự động và Không hỏi', async () => {
  const f = fakeRpc(); f.data.approval.spaceMin = 'risky'
  mount(<BotApprovalsSection bot={{ id: 'b1', name: 'Aris' }} />, f)
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt thao tác' }))
  const radios = screen.getAllByRole('radio') as HTMLInputElement[]
  expect(radios.map((r) => [r.getAttribute('aria-label'), r.disabled])).toEqual([['Hỏi', false], ['Chỉ việc rủi ro', false], ['Tự động', true], ['Không hỏi', true]])
  await userEvent.click(screen.getByRole('radio', { name: 'Chỉ việc rủi ro' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.setMode', { botId: 'b1', mode: 'risky' }]))
})

test('Cài đặt → Duyệt: chế độ tối thiểu có "Chỉ việc rủi ro"', async () => {
  const f = mount(<Approvals />)
  await userEvent.click(await screen.findByRole('radio', { name: 'Chỉ việc rủi ro' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.space.set', { spaceId: 's1', minMode: 'risky' }]))
})

test('thẻ ở mức Chỉ việc rủi ro hiện lý do', () => {
  mount(<ToolApprovalCard card={{ ...tool, source: 'mode', reason: 'Lệnh shell gửi ra ngoài, nguy hiểm hoặc dùng bí mật' }} botName="Tín" />)
  expect(screen.getByText('Lệnh shell gửi ra ngoài, nguy hiểm hoặc dùng bí mật.')).toBeTruthy()
})
