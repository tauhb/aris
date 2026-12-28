import { act, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { SourceTable } from '../src/kb/SourceTable.tsx'
import { FactsTab } from '../src/kb/FactsTab.tsx'
import type { KbCollection } from '../src/kb/types.ts'
import type { Rpc } from '../src/lib/rpc.ts'
import { fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'
import { mountWith } from './render-rpc.tsx'

const col = (over: Partial<KbCollection> = {}): KbCollection => ({ id: 'k1', scope: 'space', spaceId: 's1', name: 'Sổ tay nhân sự', description: '', forGuests: false, showSourcesToGuests: false, orgScope: null, sources: 3, chunks: 40, processing: 0, errors: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true, ...over } as KbCollection)
type Fact = Awaited<ReturnType<Rpc['kb']['facts']['list']>>[number]
const fact = (over: Partial<Fact> = {}): Fact => ({
  id: 'f1', collectionId: 'k1', question: 'Thời gian thử việc bao lâu?', expected: '2 tháng', keywords: [], status: 'covered', verdictBy: 'model', reason: 'Đoạn [1] nêu rõ thử việc 2 tháng.',
  evidence: [{ chunkId: 'c1', sourceId: 'src1', title: 'Sổ tay nhân sự', loc: { page: 4 } }], checkedAt: new Date().toISOString(), position: 0, ...over,
})
const err = (code: string, message: string) => Object.assign(new Error(message), { code })

/** rpc giả có kb.facts (hoặc admin.kb.facts* khi admin); facts đọc lại mỗi lần gọi nên đổi state là thấy ngay. */
function setup(s: { facts?: Fact[]; admin?: boolean; helperReady?: boolean; canEdit?: boolean; addError?: Error; checkError?: Error } = {}) {
  const f = fakeRpc()
  const st = { facts: s.facts ?? [fact()] }
  const impl = {
    list: async (i: unknown) => { f.calls.push([s.admin ? 'admin.kb.facts' : 'kb.facts.list', i]); return st.facts },
    add: async (i: { items: unknown[] }) => { f.calls.push([s.admin ? 'admin.kb.factsAdd' : 'kb.facts.add', i]); if (s.addError) throw s.addError; return { ids: i.items.map((_, n) => `n${n}`) } },
    update: async (i: unknown) => { f.calls.push([s.admin ? 'admin.kb.factsUpdate' : 'kb.facts.update', i]); return { ok: true as const } },
    delete: async (i: unknown) => { f.calls.push([s.admin ? 'admin.kb.factsDelete' : 'kb.facts.delete', i]); return { ok: true as const } },
    check: async (i: unknown) => { f.calls.push([s.admin ? 'admin.kb.factsCheck' : 'kb.facts.check', i]); if (s.checkError) throw s.checkError; return { queued: 1 } },
  }
  if (s.admin) {
    const a = (f.rpc.admin as unknown as { kb: Record<string, unknown> }).kb
    a.facts = impl.list; a.factsAdd = impl.add; a.factsUpdate = impl.update; a.factsDelete = impl.delete; a.factsCheck = impl.check
    ;(f.rpc.kb as unknown as Record<string, unknown>).facts = { list: () => { throw new Error('không được gọi kb.facts ở chế độ admin') } }
    a.gaps = async () => ({ topics: [], helperReady: s.helperReady ?? true })
  } else {
    ;(f.rpc.kb as unknown as Record<string, unknown>).facts = impl
    ;(f.rpc.kb as unknown as { gaps: unknown }).gaps = { list: async () => ({ topics: [], ungrouped: 0, helperReady: s.helperReady ?? true }) }
  }
  mountWith(f, <FactsTab collectionId="k1" {...(s.admin ? { admin: true } : { spaceId: 's1' })} collection={col({ canEdit: s.canEdit ?? true })} />)
  return { f, st }
}

afterEach(() => { vi.useRealTimers(); resetWidth() })

test('dải tóm tắt: x/y, thanh ba màu có aria-label, giờ kiểm và Model phụ', async () => {
  setup({ facts: [fact(), fact({ id: 'f2', status: 'partial' }), fact({ id: 'f3', status: 'missing' }), fact({ id: 'f4', status: 'covered' })] })
  expect(await screen.findByText('2/4')).toBeTruthy()
  expect(screen.getByText(/1 phủ một phần · 1 chưa phủ/)).toBeTruthy()
  expect(screen.getByRole('img', { name: '2 phủ, 1 phủ một phần, 1 chưa phủ' })).toBeTruthy()
  expect(screen.getByText(/chấm bằng Model phụ/)).toBeTruthy()
})

test('chấm theo từ khoá: dải hiện "chấm theo từ khoá", dòng hiện nhãn chấm thô', async () => {
  setup({ facts: [fact({ verdictBy: 'keywords', status: 'partial', reason: 'Chấm thô: chỉ biết có đoạn liên quan.' })] })
  expect(await screen.findByText(/chấm theo từ khoá/)).toBeTruthy()
  expect(screen.getByText('chấm thô')).toBeTruthy()
  expect(screen.getByText('Phủ một phần')).toBeTruthy()
})

test('chip trạng thái từng loại', async () => {
  setup({ facts: [
    fact({ id: 'a', question: 'Câu A', status: 'covered' }), fact({ id: 'b', question: 'Câu B', status: 'partial' }), fact({ id: 'c', question: 'Câu C', status: 'missing', evidence: [] }),
    fact({ id: 'd', question: 'Câu D', status: 'checking', evidence: [] }), fact({ id: 'e', question: 'Câu E', status: 'unchecked', evidence: [], verdictBy: null, reason: null }),
    fact({ id: 'g', question: 'Câu G', status: 'error', evidence: [], reason: 'Model phụ lỗi' }),
  ] })
  await screen.findByText('Câu A')
  for (const t of ['Phủ', 'Phủ một phần', 'Chưa phủ', 'Đang kiểm', 'Chưa kiểm', 'Lỗi kiểm']) expect(screen.getAllByText(t, { selector: '.tag' }).length).toBeGreaterThan(0)
})

test('thêm một dữ kiện: gọi kb.facts.add với từ khoá tách bằng dấu phẩy', async () => {
  const { f } = setup({ facts: [] })
  await userEvent.type(await screen.findByLabelText(/Câu hỏi bộ này phải trả lời được/), 'Giờ làm việc?')
  await userEvent.type(screen.getByLabelText(/Đáp án mong đợi/), '8:30 đến 17:30')
  await userEvent.type(screen.getByLabelText(/Từ khoá/), 'giờ làm, ca')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.facts.add', { collectionId: 'k1', items: [{ question: 'Giờ làm việc?', expected: '8:30 đến 17:30', keywords: ['giờ làm', 'ca'] }] }]))
})

test('trống: chữ bản vẽ; chưa khai Model phụ thì có ghi chú chấm theo từ khoá', async () => {
  setup({ facts: [], helperReady: false })
  expect(await screen.findByText(/Chưa có dữ kiện nào\. Liệt kê những câu bộ này bắt buộc phải trả lời được/)).toBeTruthy()
  expect(await screen.findByText('Chấm theo từ khoá vì công ty chưa có Model phụ. Kết quả có thể sai.')).toBeTruthy()
})

test('dán nhiều dòng: đọc 3 dữ kiện, nút Thêm 3 dữ kiện gọi add một lần', async () => {
  const { f } = setup({ facts: [] })
  await userEvent.click(await screen.findByRole('button', { name: 'Dán nhiều dòng' }))
  const ta = screen.getByLabelText(/Mỗi dòng: câu hỏi/)
  await userEvent.click(ta)
  await userEvent.paste('Giờ làm việc hằng ngày | 8:30 đến 17:30 | giờ làm\nCó được mang thú cưng không?\nPhụ cấp gửi xe | 200.000đ | gửi xe, phụ cấp')
  expect(screen.getByText('Đọc được 3 dữ kiện')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm 3 dữ kiện' }))
  await waitFor(() => expect(f.calls.filter((c) => c[0] === 'kb.facts.add').length).toBe(1))
  const call = f.calls.find((c) => c[0] === 'kb.facts.add')![1] as { items: Array<{ question: string; keywords: string[] }> }
  expect(call.items.map((i) => i.question)).toEqual(['Giờ làm việc hằng ngày', 'Có được mang thú cưng không?', 'Phụ cấp gửi xe'])
  expect(call.items[2]!.keywords).toEqual(['gửi xe', 'phụ cấp'])
})

test('dán nhiều dòng: lỗi của máy chủ hiện bằng tiếng Việt', async () => {
  setup({ facts: [], addError: err('BAD_REQUEST', 'Mỗi bộ tối đa 200 dữ kiện.') })
  await userEvent.click(await screen.findByRole('button', { name: 'Dán nhiều dòng' }))
  await userEvent.click(screen.getByLabelText(/Mỗi dòng: câu hỏi/))
  await userEvent.paste('Một câu')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm 1 dữ kiện' }))
  expect((await screen.findByRole('alert')).textContent).toContain('tối đa 200')
})

test('dòng phủ một phần, chưa phủ có Thêm nguồn mở khung Thêm nguồn; dòng phủ thì không', async () => {
  setup({ facts: [fact(), fact({ id: 'f2', question: 'Số ngày phép', status: 'partial' }), fact({ id: 'f3', question: 'Làm từ xa', status: 'missing', evidence: [] })] })
  await screen.findByText('Số ngày phép')
  expect(screen.getAllByRole('button', { name: 'Thêm nguồn' }).length).toBe(2)
  await userEvent.click(screen.getAllByRole('button', { name: 'Thêm nguồn' })[0]!)
  expect(await screen.findByRole('heading', { name: 'Thêm nguồn' })).toBeTruthy()
})

test('bằng chứng mở panel đoạn gốc qua kb.chunk', async () => {
  const { f } = setup()
  ;(f.rpc.kb as unknown as Record<string, unknown>).chunk = async (i: { chunkId: string }) => { f.calls.push(['kb.chunk', i]); return { id: 'c1', sourceId: 'src1', collectionId: 'k1', collectionName: 'Sổ tay nhân sự', title: 'Sổ tay nhân sự', loc: { page: 4 }, ord: 2, text: 'Thử việc 2 tháng.' } }
  await userEvent.click(await screen.findByRole('button', { name: /Sổ tay nhân sự · tr\.4/ }))
  expect(await screen.findByText('Thử việc 2 tháng.')).toBeTruthy()
  expect(f.calls).toContainEqual(['kb.chunk', { chunkId: 'c1' }])
})

test('menu ⋯: Kiểm lại gọi check theo id; Xoá phải qua hộp xác nhận', async () => {
  const { f, st } = setup()
  await userEvent.click(await screen.findByRole('button', { name: /Thao tác với dữ kiện Thời gian thử việc/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Kiểm lại' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.facts.check', { collectionId: 'k1', ids: ['f1'] }]))
  await userEvent.click(screen.getByRole('button', { name: /Thao tác với dữ kiện Thời gian thử việc/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá' }))
  expect(f.calls.some((c) => c[0] === 'kb.facts.delete')).toBe(false)
  const dlg = await screen.findByRole('alertdialog')
  st.facts = []
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.facts.delete', { id: 'f1' }]))
})

test('menu ⋯: Sửa mở hộp có sẵn chữ cũ và gọi update', async () => {
  const { f } = setup()
  await userEvent.click(await screen.findByRole('button', { name: /Thao tác với dữ kiện Thời gian thử việc/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Sửa' }))
  const dlg = await screen.findByRole('dialog')
  const q = within(dlg).getByLabelText(/Câu hỏi/) as HTMLInputElement
  expect(q.value).toBe('Thời gian thử việc bao lâu?')
  await userEvent.clear(q); await userEvent.type(q, 'Thử việc mấy tháng?')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.facts.update', { id: 'f1', question: 'Thử việc mấy tháng?', expected: '2 tháng', keywords: [] }]))
})

test('Kiểm độ phủ gọi check cả bộ; lỗi hiện tiếng Việt', async () => {
  const { f } = setup({ checkError: err('TOO_MANY_REQUESTS', 'Đang có lượt kiểm khác chạy. Thử lại sau ít phút.') })
  await userEvent.click(await screen.findByRole('button', { name: 'Kiểm độ phủ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.facts.check', { collectionId: 'k1' }]))
  expect((await screen.findByRole('alert')).textContent).toContain('Đang có lượt kiểm khác')
})

test('còn dòng đang kiểm thì hỏi lại mỗi 3 giây', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { f, st } = setup({ facts: [fact({ status: 'checking', evidence: [], verdictBy: null })] })
  await screen.findByText('Đang kiểm', { selector: '.tag' })
  const n = () => f.calls.filter((c) => c[0] === 'kb.facts.list').length
  const before = n()
  st.facts = [fact()]
  await act(async () => { await vi.advanceTimersByTimeAsync(3100) })
  await waitFor(() => expect(n()).toBeGreaterThan(before))
  expect(await screen.findByText('Phủ', { selector: '.tag' })).toBeTruthy()
})

test('chế độ admin (bộ công ty): đọc và ghi qua admin.kb.facts*, không gọi kb.facts', async () => {
  const { f } = setup({ admin: true })
  expect(await screen.findByText('Thời gian thử việc bao lâu?')).toBeTruthy()
  expect(f.calls).toContainEqual(['admin.kb.facts', { collectionId: 'k1' }])
  await userEvent.type(screen.getByLabelText(/Câu hỏi bộ này phải trả lời được/), 'Ai duyệt?')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kb.factsAdd', { collectionId: 'k1', items: [{ question: 'Ai duyệt?', expected: '', keywords: [] }] }]))
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm độ phủ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kb.factsCheck', { collectionId: 'k1' }]))
  await userEvent.click(screen.getByRole('button', { name: /Thao tác với dữ kiện/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá' }))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kb.factsDelete', { id: 'f1' }]))
})

test('bộ chỉ đọc: không có form thêm, nút kiểm, Dán nhiều dòng, ⋯, Thêm nguồn', async () => {
  setup({ canEdit: false, facts: [fact({ status: 'missing', evidence: [] })] })
  await screen.findByText('Thời gian thử việc bao lâu?')
  for (const n of ['Thêm', 'Kiểm độ phủ', 'Dán nhiều dòng', 'Thêm nguồn']) expect(screen.queryByRole('button', { name: n })).toBeNull()
  expect(screen.queryByRole('button', { name: /Thao tác với dữ kiện/ })).toBeNull()
})

test('nhãn tab ở trang bộ hiện Độ phủ x/y và mở được tab', async () => {
  const f = fakeRpc()
  ;(f.rpc.kb as unknown as Record<string, unknown>).facts = { list: async () => [fact(), fact({ id: 'f2', question: 'Làm từ xa', status: 'missing', evidence: [] })] }
  ;(f.rpc.kb as unknown as Record<string, unknown>).gaps = { list: async () => ({ topics: [], ungrouped: 0, helperReady: true }) }
  mountWith(f, <SourceTable collection={col()} spaceId="s1" />)
  await userEvent.click(await screen.findByRole('tab', { name: /Độ phủ 1\/2/ }))
  expect(await screen.findByText('Thời gian thử việc bao lâu?')).toBeTruthy()
})

test('điện thoại: thẻ xếp chưa phủ, phủ một phần, phủ; chân trang hai nút; Thêm dữ kiện mở form', async () => {
  setWidth(390)
  setup({ facts: [fact({ question: 'Câu phủ' }), fact({ id: 'b', question: 'Câu một phần', status: 'partial' }), fact({ id: 'c', question: 'Câu chưa phủ', status: 'missing', evidence: [] })] })
  const list = await screen.findByRole('list', { name: 'Dữ kiện' })
  expect(within(list).getAllByRole('listitem').map((li) => li.querySelector('.fact-card-q')?.textContent)).toEqual(['Câu chưa phủ', 'Câu một phần', 'Câu phủ'])
  expect(document.querySelector('table')).toBeNull()
  expect(screen.queryByLabelText(/Câu hỏi bộ này phải trả lời được/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Kiểm độ phủ' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm dữ kiện' }))
  expect(screen.getByLabelText(/Câu hỏi bộ này phải trả lời được/)).toBeTruthy()
})

test('đủ 200 dữ kiện: khoá nút Thêm; dán quá chỗ thì khoá và báo còn chỗ cho X', async () => {
  const many = Array.from({ length: 198 }, (_, i) => fact({ id: `m${i}`, question: `Câu ${i}`, evidence: [] }))
  setup({ facts: many })
  await screen.findByText('198/198')
  await userEvent.click(await screen.findByRole('button', { name: 'Dán nhiều dòng' }))
  await userEvent.click(screen.getByLabelText(/Mỗi dòng: câu hỏi/))
  await userEvent.paste('A\nB\nC')
  expect((screen.getByRole('button', { name: 'Thêm 3 dữ kiện' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toBe('Bộ chỉ giữ tối đa 200 dữ kiện, còn chỗ cho 2.')
})

test('đủ 200 dữ kiện: form thêm một dữ kiện bị khoá', async () => {
  setup({ facts: Array.from({ length: 200 }, (_, i) => fact({ id: `m${i}`, question: `Câu ${i}`, evidence: [] })) })
  await userEvent.type(await screen.findByLabelText(/Câu hỏi bộ này phải trả lời được/), 'Thêm một câu')
  expect((screen.getByRole('button', { name: 'Thêm' }) as HTMLButtonElement).disabled).toBe(true)
})

test('"Kiểm lúc" ra hôm nay; ghi chú chưa có Model phụ hiện cả khi bộ đã có dữ kiện', async () => {
  setup({ helperReady: false })
  expect(await screen.findByText(/Kiểm lúc \d\d:\d\d hôm nay/)).toBeTruthy()
  expect(await screen.findByText('Chấm theo từ khoá vì công ty chưa có Model phụ. Kết quả có thể sai.')).toBeTruthy()
})

test('admin: Thêm nguồn mở khung Thêm nguồn của bộ công ty (cùng AddSource với trang bộ)', async () => {
  setup({ admin: true, facts: [fact({ status: 'missing', evidence: [] })] })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nguồn' }))
  expect(await screen.findByRole('heading', { name: 'Thêm nguồn' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Soạn tay' })).toBeTruthy()
})
