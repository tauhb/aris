import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { GapsTab } from '../src/kb/GapsTab.tsx'
import type { KbCollection } from '../src/kb/types.ts'
import type { Rpc } from '../src/lib/rpc.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const col = (over: Partial<KbCollection> = {}): KbCollection => ({ id: 'k1', scope: 'space', spaceId: 's1', name: 'Sổ tay nhân sự', description: '', forGuests: false, showSourcesToGuests: false, orgScope: null, sources: 3, chunks: 40, processing: 0, errors: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true, ...over } as KbCollection)
type Topic = Awaited<ReturnType<Rpc['kb']['gaps']['list']>>['topics'][number]
const topic = (over: Partial<Topic> = {}): Topic => ({
  id: 't1', spaceId: 's1', title: 'Nghỉ phép năm có được cộng dồn sang năm sau không?', status: 'open', collectionIds: ['k1'], questionCount: 14, runCount: 9, botIds: ['b1'],
  lastAskedAt: new Date(Date.now() - 2 * 3600_000).toISOString(), createdAt: new Date().toISOString(), examples: ['phép tồn năm ngoái còn dùng được không'], guest: false,
  coveredSourceId: null, draftState: 'none', newSinceCovered: 0, ...over,
})
type Detail = { draftError: string | null; canEdit: boolean; spaceName: string | null; draft: null | { title: string; body: string; note: string | null; error: string | null; edited: boolean; at: string | null; model: string | null }; blanks: string[]; questions: unknown[] }
const BODY = 'Có, tối đa {{cần điền: số ngày phép}} ngày.\n\n- Dùng trước {{cần điền: hạn dùng}}.'
const draft = (body = BODY, note: string | null = null) => ({ title: 'Phép năm chưa dùng có được chuyển không?', body, note, error: null, edited: false, at: new Date().toISOString(), model: 'c1/m' })
const q = (over: Record<string, unknown> = {}) => ({ logId: 'l1', runId: 'r1', botId: 'b1', query: 'phép tồn năm ngoái', hits: 0, topSimilarity: null, answerCited: false, guest: false, createdAt: new Date().toISOString(), collectionIds: ['k1'], ...over })

/** Dựng rpc giả có kb.gaps; topics và detail đọc lại mỗi lần gọi nên đổi state là thấy ngay. */
function setup(s: { topics?: Topic[]; detail?: Partial<Detail>; helperReady?: boolean; addError?: unknown; groupError?: unknown; admin?: boolean; cols?: KbCollection[] } = {}) {
  const f = fakeRpc()
  const st = { topics: s.topics ?? [topic()], detail: { draft: null, draftError: null, canEdit: true, spaceName: null, blanks: [], questions: [q()], ...s.detail } as Detail, addError: s.addError }
  ;(f.rpc.kb as unknown as Record<string, unknown>).gaps = {
    list: async (i: unknown) => { f.calls.push(['kb.gaps.list', i]); return { topics: st.topics, ungrouped: 6, helperReady: s.helperReady ?? true } },
    get: async (i: { id: string }) => { f.calls.push(['kb.gaps.get', i]); return { topic: st.topics.find((t) => t.id === i.id)!, ...st.detail } },
    rename: async (i: unknown) => { f.calls.push(['kb.gaps.rename', i]); return { ok: true } },
    setStatus: async (i: { id: string; status: 'open' | 'dismissed' }) => { f.calls.push(['kb.gaps.setStatus', i]); st.topics = st.topics.map((t) => (t.id === i.id ? { ...t, status: i.status } : t)); return { ok: true } },
    draft: async (i: unknown) => { f.calls.push(['kb.gaps.draft', i]); return { queued: true } },
    saveDraft: async (i: unknown) => { f.calls.push(['kb.gaps.saveDraft', i]); return { ok: true } },
    addToCollection: async (i: { confirmPersonal?: boolean }) => { f.calls.push(['kb.gaps.addToCollection', i]); if (st.addError && !i.confirmPersonal) throw st.addError; return { sourceId: 'sx' } },
    group: async (i: unknown) => { f.calls.push(['kb.gaps.group', i]); if (s.groupError) throw s.groupError; return { grouped: 4 } },
  }
  if (s.cols) (f.data as { kbCollections?: KbCollection[] }).kbCollections = s.cols
  if (s.admin) {
    const adm = (f.rpc.admin as unknown as { kb: Record<string, unknown> }).kb
    adm.gaps = async (i: unknown) => { f.calls.push(['admin.kb.gaps', i]); return { topics: st.topics.map((t) => ({ spaceName: 'Chăm sóc', ...t })), helperReady: s.helperReady ?? true } }
    adm.gap = async (i: { id: string }) => { f.calls.push(['admin.kb.gap', i]); return { topic: st.topics.find((t) => t.id === i.id)!, ...st.detail } }
  }
  mountWith(f, <GapsTab collectionId="k1" {...(s.admin ? { admin: true } : { spaceId: 's1' })} collection={col()} />)
  return f
}
const err = (code: string, message: string, data?: unknown) => Object.assign(new Error(message), { code, data })

test('tab Lỗ hổng hiện chủ đề, đếm theo trạng thái và chuyển lọc', async () => {
  setup({ topics: [topic(), topic({ id: 't2', title: 'Đồng phục nhân viên mới', status: 'covered' }), topic({ id: 't3', title: 'Giờ làm thứ Bảy', status: 'dismissed' })] })
  expect(await screen.findByText(/14 lần hỏi · 9 lượt · Aris/)).toBeTruthy()
  expect(screen.getByText('6 câu chưa gom')).toBeTruthy()
  const radios = within(screen.getByRole('radiogroup', { name: 'Lọc trạng thái' }))
  expect(radios.getByRole('radio', { name: /Mở 1/ }).getAttribute('aria-checked')).toBe('true')
  await userEvent.click(radios.getByRole('radio', { name: /Đã phủ 1/ }))
  expect(screen.getByText('Đồng phục nhân viên mới')).toBeTruthy()
  expect(screen.queryByText('Nghỉ phép năm có được cộng dồn sang năm sau không?')).toBeNull()
})

test('trống: lọc Mở hiện chữ H, Bỏ qua và Đã phủ có câu riêng; Gom ngay gọi group', async () => {
  const f = setup({ topics: [] })
  expect(await screen.findByText('Chưa có câu nào bot không trả lời được')).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: /Bỏ qua/ }))
  expect(screen.getByText('Chưa bỏ qua chủ đề nào.')).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: /Đã phủ/ }))
  expect(screen.getByText('Chưa có chủ đề nào được phủ.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gom ngay' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.group', { spaceId: 's1' }]))
  expect(await screen.findByText('Đã gom 4 câu.')).toBeTruthy()
})

test('Gom ngay hết giờ thì hiện lời của máy chủ', async () => {
  setup({ topics: [], groupError: err('TIMEOUT', 'Hệ thống đang gom lỗ hổng, chưa xong kịp. Anh thử lại sau ít phút.') })
  await userEvent.click(await screen.findByRole('button', { name: 'Gom ngay' }))
  expect((await screen.findByRole('alert')).textContent).toContain('chưa xong kịp')
})

test('mở chủ đề: câu hỏi ghi Không trích nguồn hoặc Lượt dừng giữa chừng; đổi tên khi rời ô; Bỏ qua trong menu', async () => {
  const f = setup({ detail: { questions: [q(), q({ logId: 'l2', query: 'chuyển phép', answerCited: null })] } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText(/Không trích nguồn/)).toBeTruthy()
  expect(screen.getByText(/Lượt dừng giữa chừng/)).toBeTruthy()
  const name = screen.getByLabelText('Chủ đề')
  await userEvent.clear(name); await userEvent.type(name, 'Phép tồn'); await userEvent.tab()
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.rename', { id: 't1', title: 'Phép tồn' }]))
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bỏ qua' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.setStatus', { id: 't1', status: 'dismissed' }]))
})

test('draftState none: A và nút Viết nháp FAQ gọi draft', async () => {
  const f = setup()
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  await userEvent.click(await screen.findByRole('button', { name: 'Viết nháp FAQ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.draft', { id: 't1' }]))
})
test('chưa khai Model phụ: nút khoá, có lời F và ô soạn tay', async () => {
  setup({ helperReady: false })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect((await screen.findByRole('button', { name: 'Viết nháp FAQ' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/Cần chọn Model phụ cho công ty để viết nháp/)).toBeTruthy()
  expect(screen.getByLabelText('Nội dung (Markdown)')).toBeTruthy()
})

test('draftState drafting hiện "Đang viết nháp…"', async () => {
  setup({ topics: [topic({ draftState: 'drafting' })] })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  const st = await screen.findAllByText('Đang viết nháp…')
  expect(st.length).toBeGreaterThanOrEqual(2)
  expect(screen.getByText(/Thường mất 10–30 giây/)).toBeTruthy()
})

test('draftState error: C có Thử lại gọi lại draft', async () => {
  const f = setup({ topics: [topic({ draftState: 'error' })] })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText('Chưa viết được nháp')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.draft', { id: 't1' }]))
})

test('nháp còn chỗ trống thì khoá Thêm vào bộ và liệt kê chỗ cần điền; điền hết thì mở khoá', async () => {
  const f = setup({ topics: [topic({ draftState: 'ready' })], detail: { draft: draft(BODY, 'Tài liệu «Quy chế.pdf» có vẻ đã trả lời. Cân nhắc Bỏ qua.') } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  const add = await screen.findByRole('button', { name: 'Thêm vào bộ' }) as HTMLButtonElement
  expect(add.disabled).toBe(true)
  expect(screen.getByText('Còn 2 chỗ cần điền trước khi thêm vào bộ')).toBeTruthy()
  expect(screen.getByText('· số ngày phép')).toBeTruthy()
  expect(screen.getByText('· hạn dùng')).toBeTruthy()
  expect(screen.getByText(/Tài liệu «Quy chế.pdf» có vẻ đã trả lời/)).toBeTruthy()
  const body = screen.getByLabelText('Nội dung (Markdown)')
  await userEvent.clear(body); await userEvent.type(body, 'Tối đa 5 ngày, dùng trước 31/3.')
  expect(screen.queryByText(/chỗ cần điền trước/)).toBeNull()
  expect(add.disabled).toBe(false)
  await userEvent.click(add)
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.addToCollection', { id: 't1', collectionId: 'k1', title: 'Phép năm chưa dùng có được chuyển không?', body: 'Tối đa 5 ngày, dùng trước 31/3.' }]))
})

test('CONFLICT personal mở hộp xác nhận, tick rồi gửi lại confirmPersonal', async () => {
  const f = setup({ topics: [topic({ draftState: 'ready' })], detail: { draft: draft('Gọi 0903123112 hoặc hr@cty.vn') }, addError: err('CONFLICT', 'Nháp có thể chứa thông tin cá nhân', { personal: ['0903 ••• 112', 'hr@…'] }) })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm vào bộ' }))
  const dlg = await screen.findByRole('dialog')
  expect(within(dlg).getByText('Nội dung có thể chứa thông tin cá nhân')).toBeTruthy()
  expect(within(dlg).getByText('Số: 0903 ••• 112')).toBeTruthy()
  expect(within(dlg).getByText('Email: hr@…')).toBeTruthy()
  const ok = within(dlg).getByRole('button', { name: 'Thêm vào bộ' }) as HTMLButtonElement
  expect(ok.disabled).toBe(true)
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(ok)
  await waitFor(() => expect(f.calls.filter((c) => c[0] === 'kb.gaps.addToCollection').map((c) => (c[1] as { confirmPersonal?: boolean }).confirmPersonal)).toEqual([undefined, true]))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('chủ đề đã phủ: E có Mở lại và dòng câu mới', async () => {
  const f = setup({ topics: [topic({ status: 'covered', newSinceCovered: 2 })] })
  await userEvent.click(await screen.findByRole('radio', { name: /Đã phủ/ }))
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText('Có 2 câu mới sau khi phủ. Xem lại xem mục đã đủ chưa.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Mở lại' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.setStatus', { id: 't1', status: 'open' }]))
})

test('admin ngoài space: chủ đề chỉ đọc, ẩn menu và nút ghi, hiện dòng giải thích', async () => {
  setup({ admin: true, topics: [topic({ draftState: 'ready' })], detail: { canEdit: false, spaceName: 'Chăm sóc', draft: draft('Nội dung đủ') } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText('Chỉ thành viên space Chăm sóc sửa được nháp của chủ đề này.')).toBeTruthy()
  expect((screen.getByLabelText('Chủ đề') as HTMLInputElement).readOnly).toBe(true)
  expect(screen.queryByRole('button', { name: /Thêm thao tác/ })).toBeNull()
  for (const n of ['Viết lại', 'Lưu nháp', 'Thêm vào bộ']) expect(screen.queryByRole('button', { name: n })).toBeNull()
})

test('admin: chưa khai Model phụ thì hiện F theo helperReady thật', async () => {
  setup({ admin: true, helperReady: false, topics: [topic()], detail: { canEdit: true } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText(/Cần chọn Model phụ cho công ty để viết nháp/)).toBeTruthy()
})

test('error chưa từng có nháp vẫn hiện lý do ở cấp chủ đề', async () => {
  setup({ topics: [topic({ draftState: 'error' })], detail: { draft: null, draftError: 'Đã chạm trần ngân sách.' } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText('Đã chạm trần ngân sách.')).toBeTruthy()
})

test('Viết lại nháp đã sửa hoặc còn chữ chưa lưu thì hỏi xác nhận; nháp sạch thì viết thẳng', async () => {
  const clean = setup({ topics: [topic({ draftState: 'ready' })], detail: { draft: draft('Nội dung đủ') } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText(/Model phụ viết lúc/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Viết lại' }))
  await waitFor(() => expect(clean.calls).toContainEqual(['kb.gaps.draft', { id: 't1' }]))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})
test('Viết lại có chữ chưa lưu: hộp xác nhận, Huỷ không ghi đè, Viết lại thì gọi draft', async () => {
  const f = setup({ topics: [topic({ draftState: 'ready' })], detail: { draft: draft('Nội dung đủ') } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  await userEvent.type(await screen.findByLabelText('Nội dung (Markdown)'), ' thêm')
  await userEvent.click(screen.getByRole('button', { name: 'Viết lại' }))
  let dlg = await screen.findByRole('alertdialog')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  expect(f.calls.some((c) => c[0] === 'kb.gaps.draft')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Viết lại' }))
  dlg = await screen.findByRole('alertdialog')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Viết lại' }))
  await waitFor(() => expect(f.calls).toContainEqual(['kb.gaps.draft', { id: 't1' }]))
})
test('nháp đã sửa ghi "Đã sửa lúc" và Viết lại phải xác nhận', async () => {
  setup({ topics: [topic({ draftState: 'ready' })], detail: { draft: { ...draft('Nội dung đủ'), edited: true } } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  expect(await screen.findByText(/^Đã sửa lúc/)).toBeTruthy()
  expect(screen.queryByText(/Model phụ viết lúc/)).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Viết lại' }))
  expect(await screen.findByRole('alertdialog')).toBeTruthy()
})

test('bộ đích mặc định là bộ xuất hiện nhiều nhất trong câu hỏi mà mình sửa được', async () => {
  const cols = [col({ id: 'k1', name: 'Sổ tay nhân sự' }), col({ id: 'k2', name: 'Quy định chung' }), col({ id: 'k3', name: 'Chỉ đọc', canEdit: false })]
  setup({ cols, topics: [topic({ draftState: 'ready', collectionIds: ['k1', 'k2', 'k3'] })], detail: { draft: draft('Nội dung đủ'), questions: [q({ collectionIds: ['k1', 'k2'] }), q({ logId: 'l2', collectionIds: ['k2', 'k3'] }), q({ logId: 'l3', collectionIds: ['k3'] })] } })
  await userEvent.click(await screen.findByText('Nghỉ phép năm có được cộng dồn sang năm sau không?'))
  const sel = await screen.findByLabelText('Thêm vào bộ', { selector: 'select' }) as HTMLSelectElement
  await waitFor(() => expect(sel.value).toBe('k2'))
})

const A_NOTE = 'Chủ đề gom từ câu hỏi của nhân viên ở mọi space có bot dùng bộ này. Chỉ owner và admin xem được trang này. Nháp viết ở đây chỉ thêm được vào bộ công ty.'
const two = () => [
  { ...topic({ id: 'ta', title: 'Công tác phí khi đi tỉnh', botIds: ['b1'] }), spaceName: 'Kinh doanh' },
  { ...topic({ id: 'tb', title: 'Mua thiết bị cá nhân', botIds: ['b2', 'b3'] }), spaceName: 'Vận hành' },
  { ...topic({ id: 'tc', title: 'Báo mất thẻ', status: 'covered' }), spaceName: 'Vận hành' },
] as unknown as Topic[]

test('admin: ghi chú quyền đúng chữ bản vẽ, mỗi chủ đề ghi space, không có Gom ngay', async () => {
  setup({ admin: true, topics: two() })
  expect(await screen.findByText(A_NOTE)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Gom ngay' })).toBeNull()
  const cards = screen.getAllByRole('button', { name: /Công tác phí|Mua thiết bị/ })
  expect(within(cards[0]!).getByText('Kinh doanh')).toBeTruthy()
  expect(within(cards[1]!).getByText('Vận hành')).toBeTruthy()
  expect(within(cards[1]!).getByText(/2 bot/)).toBeTruthy()
})

test('admin: bộ lọc Space lọc danh sách và số đếm theo trạng thái; Tất cả space trả lại đủ', async () => {
  setup({ admin: true, topics: two() })
  const sel = await screen.findByLabelText('Space') as HTMLSelectElement
  expect([...sel.options].map((o) => o.text)).toEqual(['Tất cả space', 'Kinh doanh', 'Vận hành'])
  const radios = within(screen.getByRole('radiogroup', { name: 'Lọc trạng thái' }))
  expect(radios.getByRole('radio', { name: /Mở 2/ })).toBeTruthy()
  await userEvent.selectOptions(sel, 'Vận hành')
  expect(radios.getByRole('radio', { name: /Mở 1/ })).toBeTruthy()
  expect(radios.getByRole('radio', { name: /Đã phủ 1/ })).toBeTruthy()
  expect(screen.queryByText('Công tác phí khi đi tỉnh')).toBeNull()
  expect(screen.getByText('Mua thiết bị cá nhân')).toBeTruthy()
  await userEvent.selectOptions(sel, 'Tất cả space')
  expect(screen.getByText('Công tác phí khi đi tỉnh')).toBeTruthy()
})

test('trang Kho của space: không có bộ lọc Space và không có ghi chú quyền của admin', async () => {
  setup({ topics: two() })
  expect(await screen.findByText('Công tác phí khi đi tỉnh')).toBeTruthy()
  expect(screen.queryByLabelText('Space')).toBeNull()
  expect(screen.queryByText(A_NOTE)).toBeNull()
})
