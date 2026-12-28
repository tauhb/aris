import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { GroupTranscript } from '../src/shell/GroupTranscript.tsx'
import { emptyGroup } from '../src/chat/groupReducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { fakeRpc } from './fake-rpc.ts'

const M = [{ botId: 'lan', name: 'Lan', mascot: 'tron' }, { botId: 'binh', name: 'Binh', mascot: 'vuong' }]
const t = (id: string, seq: number, role: 'user' | 'bot' | 'system', runId: string | null, text: string, authorId: string | null = null, at = new Date('2026-11-06T09:00:00Z')) =>
  ({ id, seq, role, runId, blocks: [{ type: 'text' as const, text }], createdAt: at, replyToId: null as string | null, reactions: [], via: null, rating: null, authorId })
const noop = () => {}
const view = (state: typeof emptyGroup) => render(<GroupTranscript state={state} members={M} meId="u1" onReply={noop} onReact={noop} onOpenBot={noop} onOpenGroup={noop} />)

test('tác giả từng tin; tin liền nhau của cùng bot chỉ có một đầu cụm', () => {
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan', r2: 'binh' }, people: { u1: 'Minh Anh', u2: 'Bảo' },
    messages: [t('a', 1, 'user', null, 'Chào cả nhóm', 'u1'), t('b', 2, 'bot', 'r1', 'Lan đây'), t('c', 3, 'bot', 'r1', 'Thêm một ý'), t('d', 4, 'bot', 'r2', 'Binh đây'), t('e', 5, 'user', null, 'Ok', 'u2')] })
  expect([...document.querySelectorAll('.msg-author')].map((e) => e.textContent)).toEqual(['Lan', 'Binh', 'Bảo'])
  expect(document.querySelector('#msg-a')?.classList.contains('user')).toBe(true)
  expect(document.querySelector('#msg-e')?.classList.contains('user')).toBe(false)
})

test('cùng bot cách hơn 5 phút thì mở cụm mới', () => {
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan' },
    messages: [t('b', 1, 'bot', 'r1', 'Một'), t('c', 2, 'bot', 'r1', 'Hai', null, new Date('2026-11-06T09:06:00Z'))] })
  expect([...document.querySelectorAll('.msg-author')].map((e) => e.textContent)).toEqual(['Lan', 'Lan'])
})

test('hai bot đang gõ: hai nháp có tên; bot chạy chưa có chữ thì "đang làm"', () => {
  view({ ...emptyGroup, loaded: true, running: { r1: 'lan', r2: 'binh' }, runBots: { r1: 'lan', r2: 'binh' }, drafts: { r1: 'Đang tính' } })
  expect(screen.getByText('Đang tính')).toBeTruthy()
  expect(screen.getByText('Binh đang làm…')).toBeTruthy()
  expect([...document.querySelectorAll('.msg-author')].map((e) => e.textContent)).toEqual(['Lan'])
})

test('lỗi gắn tên bot', () => {
  view({ ...emptyGroup, loaded: true, failures: [{ runId: 'r1', botId: 'binh', error: 'Không đánh thức được bot, hãy gửi lại' }] })
  expect(screen.getByText('Binh: Không đánh thức được bot, hãy gửi lại')).toBeTruthy()
})

test('thẻ chuyển lượt', () => {
  const card = { kind: 'handoff', chainId: 'c', fromBotId: 'lan', toBotId: 'binh', peers: [{ botId: 'lan', name: 'Lan', mascot: 'tron' }, { botId: 'binh', name: 'Binh', mascot: 'vuong' }], summary: 'Làm báo giá cho khách Phát' }
  view({ ...emptyGroup, loaded: true, messages: [{ ...t('h', 1, 'system', 'r1', ''), blocks: [{ type: 'card', card }] }] })
  expect(screen.getByText('Lan chuyển việc cho Binh')).toBeTruthy()
  expect(screen.getByText('Làm báo giá cho khách Phát')).toBeTruthy()
})

test('dòng hệ thống chữ thường nằm giữa luồng', () => {
  view({ ...emptyGroup, loaded: true, messages: [t('s', 1, 'system', null, 'Minh Anh đã thêm Binh')] })
  expect(screen.getByText('Minh Anh đã thêm Binh').classList.contains('sys-line')).toBe(true)
})

test('@Tên chỉ tô trong tin của người', () => {
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, messages: [t('a', 1, 'user', null, '@Binh xem giúp', 'u1'), t('b', 2, 'bot', 'r1', '@Binh nhờ bạn')] })
  expect(within(document.querySelector('#msg-a')!).getByText('@Binh').tagName).toBe('B')
  expect(within(document.querySelector('#msg-b')!).queryByText('@Binh', { selector: 'b' })).toBeNull()
})

test('@ người trong space cũng được tô, tên dài thắng tên bot', () => {
  render(<GroupTranscript state={{ ...emptyGroup, loaded: true, messages: [t('a', 1, 'user', null, '@Lan Anh xem giúp', 'u1')] }} members={M} people={[{ userId: 'u2', name: 'Lan Anh' }]} meId="u1" onReply={noop} onReact={noop} onOpenBot={noop} onOpenGroup={noop} />)
  expect(screen.getByText('@Lan Anh').tagName).toBe('B')
})

test('bot đã rời nhóm vẫn hiện tin với nhãn riêng, dấu tròn xám thay linh vật (không phải linh vật Aris)', () => {
  view({ ...emptyGroup, loaded: true, runBots: { r9: 'gone' }, messages: [t('a', 1, 'bot', 'r9', 'Tin cũ')] })
  expect(screen.getByText('Bot đã rời nhóm')).toBeTruthy()
  const head = document.querySelector('#msg-a .msg-head')!
  expect(head.querySelector('.mascot')).toBeNull()
  expect(head.querySelector('.gone-mark')).toBeTruthy()
})

test('bot đã rời nhóm: dòng lỗi và thẻ chuyển việc cũng dùng dấu tròn xám', () => {
  const card = { kind: 'handoff', chainId: 'c', fromBotId: 'lan', toBotId: 'cu', peers: [{ botId: 'lan', name: 'Lan', mascot: 'tron' }], summary: 'Việc cũ' }
  view({ ...emptyGroup, loaded: true, messages: [{ ...t('h', 1, 'system', 'r1', ''), blocks: [{ type: 'card', card }] }],
    failures: [{ runId: 'r2', botId: 'cu', error: 'Lỗi' }] })
  expect(screen.getByText('Lan chuyển việc cho Bot đã rời nhóm')).toBeTruthy()
  expect(document.querySelectorAll('.handoff .mascot')).toHaveLength(1)
  expect(document.querySelector('.handoff .gone-mark')).toBeTruthy()
  expect(document.querySelector('.g-error .mascot')).toBeNull()
  expect(document.querySelector('.g-error .gone-mark')).toBeTruthy()
})

test('trích dẫn trả lời ghi đúng tác giả', () => {
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, people: { u2: 'Bảo' },
    messages: [t('a', 1, 'bot', 'r1', 'Báo giá xong'), t('b', 2, 'user', null, 'Gửi khách nhé', 'u2'), t('c', 3, 'user', null, 'Ok', 'u1'),
      { ...t('x', 4, 'user', null, 'Cảm ơn', 'u1'), replyToId: 'a' }, { ...t('y', 5, 'user', null, 'Đã gửi', 'u1'), replyToId: 'b' }, { ...t('z', 6, 'user', null, 'Ừ', 'u2'), replyToId: 'c' }] })
  expect([...document.querySelectorAll('.reply-quote')].map((e) => e.textContent)).toEqual(['↩ Lan: Báo giá xong', '↩ Bảo: Gửi khách nhé', '↩ Bạn: Ok'])
})

test('thẻ đã tạo nhóm: linh vật và tên thành viên, Mở nhóm gọi onOpenGroup', async () => {
  const f = fakeRpc({ groups: { g1: { id: 'g1', threadId: 'th-g1', spaceId: 's1', name: 'Chốt sổ', mainBotId: 'lan', people: [], helperReady: true, members: [{ botId: 'lan', name: 'Lan', mascot: 'tron', usable: true, autoReply: true }, { botId: 'binh', name: 'Binh', mascot: 'vuong', usable: true, autoReply: true }], unread: 0, last: null, running: [], canManage: true } } })
  const open = vi.fn()
  const card = { kind: 'group-created', id: 'k', groupId: 'g1', name: 'Chốt sổ' }
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>
    <GroupTranscript state={{ ...emptyGroup, loaded: true, messages: [{ ...t('k', 1, 'system', 'r1', ''), blocks: [{ type: 'card', card }] }] }} members={M} meId="u1" onReply={noop} onReact={noop} onOpenBot={noop} onOpenGroup={open} />
  </RpcContext.Provider></QueryClientProvider>)
  expect(screen.getByText('Đã tạo nhóm Chốt sổ')).toBeTruthy()
  expect(await screen.findByText('Lan, Binh')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Mở nhóm' }))
  expect(open).toHaveBeenCalledWith('g1')
})

test('luồng trống mà tải lỗi thì vẫn hiện lỗi, không hiện màn bắt đầu', () => {
  view({ ...emptyGroup, loaded: true, error: 'Không tải được nhóm: mất mạng' })
  expect(screen.getByText('Không tải được nhóm: mất mạng')).toBeTruthy()
  expect(screen.queryByText('Nhắn cho cả nhóm để bắt đầu')).toBeNull()
})

test('dòng đang làm là status, dòng lỗi của bot là alert', () => {
  view({ ...emptyGroup, loaded: true, running: { r1: 'lan' }, runBots: { r1: 'lan' }, failures: [{ runId: 'r2', botId: 'binh', error: 'Hỏng' }] })
  expect(screen.getByRole('status').textContent).toBe('Lan đang làm…')
  expect(screen.getByRole('alert').textContent).toBe('Binh: Hỏng')
})

test('thẻ phối hợp của bot mở cụm của bot đó: đầu cụm nằm trên thẻ, tin chữ sau thẻ không lặp đầu cụm', () => {
  const card = { kind: 'bot-message', chainId: '', direction: 'out', peers: [{ botId: 'binh', name: 'Binh', mascot: 'vuong' }], summary: '' }
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, people: { u1: 'Minh Anh' },
    messages: [t('a', 1, 'user', 'r1', '@Lan nhờ Binh tính', 'u1'), { ...t('k', 2, 'system', 'r1', ''), blocks: [{ type: 'card', card }] }, t('c', 3, 'bot', 'r1', 'Đã nhắn Binh')] })
  const heads = [...document.querySelectorAll('.msg-head')]
  expect(heads.map((e) => e.querySelector('.msg-author')?.textContent)).toEqual(['Lan'])
  const line = document.querySelector('#msg-k')!
  expect(heads[0]!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('thẻ của bot đứng sau tin chữ cùng bot thì nối cụm, không thêm đầu cụm', () => {
  const card = { kind: 'bot-message', chainId: '', direction: 'out', peers: [{ botId: 'binh', name: 'Binh', mascot: 'vuong' }], summary: '' }
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan' },
    messages: [t('c', 1, 'bot', 'r1', 'Để mình hỏi Binh'), { ...t('k', 2, 'system', 'r1', ''), blocks: [{ type: 'card', card }] }, t('d', 3, 'bot', 'r1', 'Binh trả lời rồi')] })
  expect([...document.querySelectorAll('.msg-author')].map((e) => e.textContent)).toEqual(['Lan'])
})

test('bot đã xoá hẳn ghi "Bot đã xoá"; chưa xoá mà đã rời vẫn "Bot đã rời nhóm"', () => {
  const st = { ...emptyGroup, loaded: true, runBots: { r1: 'x' }, messages: [t('a', 1, 'bot', 'r1', 'Tin cũ')] }
  const { unmount } = view({ ...st, deletedBots: ['x'] })
  expect(screen.getByText('Bot đã xoá')).toBeTruthy()
  expect(document.querySelector('#msg-a .msg-head .gone-mark')).toBeTruthy()
  unmount()
  view({ ...st, deletedBots: [] })
  expect(screen.getByText('Bot đã rời nhóm')).toBeTruthy()
})

test('tệp của bot đã xoá hiện "Tệp không còn", không có liên kết', () => {
  const file = { type: 'file' as const, fileId: 'f1', name: 'bao-gia.pdf', mime: 'application/pdf', size: 10 }
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'x' }, deletedBots: ['x'], messages: [{ ...t('a', 1, 'bot', 'r1', 'Đây'), blocks: [{ type: 'text', text: 'Đây' }, file] }] })
  expect(screen.getByText('Tệp không còn')).toBeTruthy()
  expect(document.querySelector('a[href="/api/files/f1"]')).toBeNull()
})

test('NC15b: thẻ chạm trần trong nhóm hiện tiền theo đơn vị công ty và nút Nâng trần cho admin', () => {
  const card = { kind: 'budget_stop', scope: 'org', scopeId: 'o1', name: 'Công ty', spentUsd: 100, limitUsd: 100, resetsAt: '2026-12-01' }
  const msg = { id: 'k', seq: 1, role: 'system' as const, runId: 'r1', blocks: [{ type: 'card' as const, card }], createdAt: new Date('2026-11-06T09:00:00Z'), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  render(<GroupTranscript state={{ ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, messages: [msg] }} members={M} meId="u1" onReply={noop} onReact={noop} onOpenBot={noop} onOpenGroup={noop}
    money={{ currency: 'VND', vndPerUsd: 25_000 }} canRaiseBudget={() => true} />)
  const box = screen.getByRole('status')
  expect(box.textContent).toContain('2.500.000 đ')
  expect(within(box).getByRole('link', { name: 'Nâng trần' })).toBeTruthy()
})

test('hiện dòng đang chọn bot và lý do bot trả lời', async () => {
  const route = (messageId: string, o: object) => ({ messageId, status: 'decided', reason: 'fits_role', botIds: ['lan'], runIds: ['r1'], ...o }) as never
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, messages: [t('a', 1, 'user', 'r1', 'ai lo báo giá', 'u1'), t('b', 2, 'bot', 'r1', 'Tôi lo'), t('c', 3, 'user', null, 'còn hợp đồng', 'u1')],
    routes: { a: route('a', {}), c: route('c', { status: 'pending', botIds: [], runIds: [] }) } })
  expect(screen.getByText('Đang chọn bot…')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Vì sao bot này trả lời' }))
  expect(screen.getByText('Việc này hợp với phần việc của bot.')).toBeTruthy()
})

test('dòng chọn bot và câu giải thích hiện ra thì luồng cuộn tới, không nằm khuất dưới mép', async () => {
  const seen: string[] = []
  const old = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function () { seen.push(this.textContent ?? '') }
  try {
    const route = { messageId: 'a', status: 'pending' as const, reason: 'needs_model' as const, botIds: [], runIds: [] }
    const s = { ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, messages: [t('a', 1, 'user', 'r1', 'ai lo báo giá', 'u1')] }
    const ui = (state: typeof emptyGroup) => <GroupTranscript state={state} members={M} meId="u1" onReply={noop} onReact={noop} onOpenBot={noop} onOpenGroup={noop} />
    const { rerender } = render(ui(s))
    seen.length = 0
    rerender(ui({ ...s, routes: { a: route } }))
    expect(seen).toHaveLength(1)
    rerender(ui({ ...s, routes: { a: { ...route, status: 'decided', reason: 'fits_role', botIds: ['lan'], runIds: ['r1'] } }, messages: [...s.messages, t('b', 2, 'bot', 'r1', 'Tôi lo')] }))
    await userEvent.click(screen.getByRole('button', { name: 'Vì sao bot này trả lời' }))
    expect(seen.at(-1)).toBe('Việc này hợp với phần việc của bot.')
  } finally { Element.prototype.scrollIntoView = old }
})

test('luồng chỉ cuộn khi dòng chọn bot hiện ra, không cuộn khi dòng đó mất', () => {
  let scrolls = 0
  const old = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = () => { scrolls++ }
  try {
    const route = { messageId: 'a', status: 'pending' as const, reason: 'needs_model' as const, botIds: [], runIds: [] }
    const s = { ...emptyGroup, loaded: true, messages: [t('a', 1, 'user', null, 'ai lo báo giá', 'u1')] }
    const ui = (state: typeof emptyGroup) => <GroupTranscript state={state} members={M} meId="u1" onReply={noop} onReact={noop} onOpenBot={noop} onOpenGroup={noop} />
    const { rerender } = render(ui(s))
    scrolls = 0
    rerender(ui({ ...s, routes: { a: route } }))
    expect(scrolls).toBe(1)
    rerender(ui({ ...s, routes: { a: { ...route, status: 'decided', reason: 'fits_role', botIds: ['lan'], runIds: ['r1'] } } }))
    expect(screen.queryByText('Đang chọn bot…')).toBeNull()
    expect(scrolls).toBe(1)
  } finally { Element.prototype.scrollIntoView = old }
})

test('chỉ dòng dưới tin cuối được đọc lên (role status); bot chuyển việc rồi im lặng thì không có dòng', () => {
  const none = (messageId: string, runIds: string[] = []) => ({ messageId, status: 'decided' as const, reason: 'no_fit' as const, botIds: [], runIds })
  const card = { kind: 'handoff', chainId: 'c', fromBotId: 'lan', toBotId: 'binh', peers: M, summary: 'Làm báo giá' }
  view({ ...emptyGroup, loaded: true, runBots: { r1: 'lan' }, skippedRuns: ['r1'], routes: { a: none('a'), b: none('b', ['r1']), c: none('c') },
    messages: [t('a', 1, 'user', null, 'một', 'u1'), t('b', 2, 'user', 'r1', 'hai', 'u1'), { ...t('h', 3, 'system', 'r1', ''), blocks: [{ type: 'card', card }] }, t('c', 4, 'user', null, 'ba', 'u1')] })
  expect(screen.getAllByText('Không bot nào trả lời. @ bot nếu cần.').map((e) => [e.closest('.msg-row')!.id, e.getAttribute('role')])).toEqual([['msg-a', null], ['msg-c', 'status']])
})
