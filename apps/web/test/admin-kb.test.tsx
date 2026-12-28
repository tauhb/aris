import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { KbEmbeddingCard } from '../src/admin/KbEmbeddingCard.tsx'
import { OrgKnowledge } from '../src/admin/OrgKnowledge.tsx'
import { Settings } from '../src/settings/Settings.tsx'

beforeEach(() => { history.replaceState(null, '', '/admin/knowledge') })
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const admin = () => fakeRpc({ role: 'owner', admin: { kbEmbedding: { ref: 'cred-oa/text-embedding-3-small', options: [{ ref: 'cred-oa/text-embedding-3-small', label: 'OpenAI công ty · text-embedding-3-small' }, { ref: 'cred-oa/text-embedding-3-large', label: 'OpenAI công ty · text-embedding-3-large' }], chunks: 2318 } } as never })

test('đổi model khi đã có đoạn: hỏi xác nhận, nêu số đoạn sẽ nạp lại', async () => {
  const f = mountWith(admin(), <KbEmbeddingCard />)
  await userEvent.selectOptions(await screen.findByLabelText('Model embedding cho Kho'), 'cred-oa/text-embedding-3-large')
  const dlg = await screen.findByRole('alertdialog', { name: 'Đổi model embedding?' })
  expect(within(dlg).getByText(/2\.318 đoạn/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đổi và nạp lại' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kbEmbedding.set', { ref: 'cred-oa/text-embedding-3-large' }]))
})

test('nút Kiểm hiện số chiều', async () => {
  mountWith(admin(), <KbEmbeddingCard />)
  await userEvent.click(await screen.findByRole('button', { name: 'Kiểm' }))
  expect(await screen.findByText(/1\.024 chiều/)).toBeTruthy()
})

test('tạo bộ công ty: phạm vi bắt buộc', async () => {
  const f = mountWith(admin(), <OrgKnowledge />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo bộ công ty' }))
  const dlg = screen.getByRole('dialog', { name: 'Tạo bộ công ty' })
  await userEvent.type(within(dlg).getByLabelText('Tên bộ'), 'Sổ tay onboarding')
  await userEvent.click(within(dlg).getByLabelText('Toàn công ty'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo bộ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kb.create', expect.objectContaining({ name: 'Sổ tay onboarding', scope: { all: true, spaceIds: [], departmentIds: [] } })]))
})

test('chưa khoá nào khai model embedding: nói cách thêm', async () => {
  mountWith(fakeRpc({ admin: { kbEmbedding: { ref: null, options: [], chunks: 0 } } }), <KbEmbeddingCard />)
  expect(await screen.findByText(/Chưa khoá công ty nào khai model embedding/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Kiểm' }) as HTMLButtonElement).disabled).toBe(true)
})

test('Kiểm lỗi: hiện câu lỗi', async () => {
  mountWith(fakeRpc({ admin: { kbEmbedding: { ref: 'c1/m', options: [{ ref: 'c1/m', label: 'A · m' }], chunks: 0 }, kbEmbeddingCheck: { ok: false, message: 'Model trả 1.536 chiều, Kho cần 1.024 chiều' } } }), <KbEmbeddingCard />)
  await userEvent.click(await screen.findByRole('button', { name: 'Kiểm' }))
  expect(await screen.findByText('Model trả 1.536 chiều, Kho cần 1.024 chiều')).toBeTruthy()
})

test('chưa có đoạn nào: đổi model lưu ngay, không hỏi', async () => {
  const f = mountWith(fakeRpc({ admin: { kbEmbedding: { ref: null, options: [{ ref: 'c1/m', label: 'A · m' }], chunks: 0 } } }), <KbEmbeddingCard />)
  await userEvent.selectOptions(await screen.findByLabelText('Model embedding cho Kho'), 'c1/m')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kbEmbedding.set', { ref: 'c1/m' }]))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

test('bảng bộ công ty và mở chi tiết bằng CollectionView', async () => {
  const kb = [{ id: 'ko1', scope: 'org' as const, spaceId: null, name: 'Quy chế công ty', description: '', forGuests: false, showSourcesToGuests: false, orgScope: { all: false, spaceIds: [], departmentIds: ['d1'] }, sources: 3, chunks: 9, processing: 0, errors: 0, bots: [{ id: 'b1', name: 'Aris' }], updatedAt: new Date(), canEdit: true, canArchive: true }]
  const f = mountWith(fakeRpc({ admin: { kb, departments: [{ id: 'd1', name: 'Kỹ thuật', members: 2 }] } as never }), <OrgKnowledge />)
  const row = (await screen.findByRole('button', { name: /Quy chế công ty/ })).closest('tr')!
  expect(within(row).getByText('Phòng Kỹ thuật')).toBeTruthy()
  expect(within(row).getByText('1 bot')).toBeTruthy()
  await userEvent.click(within(row).getByRole('button', { name: /Quy chế công ty/ }))
  expect(await screen.findByRole('heading', { name: 'Quy chế công ty' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Thêm nguồn' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xoá bộ' }))
  await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kb.archive', { id: 'ko1' }]))
  expect(await screen.findByText(/chưa có bộ tài liệu chung nào/)).toBeTruthy()
})

test('chọn space và phòng ban mà chưa tích gì thì chưa tạo được', async () => {
  mountWith(fakeRpc({ admin: { departments: [{ id: 'd1', name: 'Nhân sự', members: 1 }] } as never }), <OrgKnowledge />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo bộ công ty' }))
  const dlg = screen.getByRole('dialog', { name: 'Tạo bộ công ty' })
  await userEvent.type(within(dlg).getByLabelText('Tên bộ'), 'Sổ tay')
  await userEvent.click(within(dlg).getByLabelText('Chọn space và phòng ban'))
  expect((within(dlg).getByRole('button', { name: 'Tạo bộ' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(within(dlg).getByLabelText('Nhân sự'))
  expect((within(dlg).getByRole('button', { name: 'Tạo bộ' }) as HTMLButtonElement).disabled).toBe(false)
})

test('Cài đặt → Model: khoá DeepSeek không có embedding; khoá khác lưu model embedding; admin thấy thẻ Kho kiến thức dùng', async () => {
  const f = mountWith(fakeRpc({ models: [
    { id: 'c1', label: 'DeepSeek công ty', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat'] },
    { id: 'c2', label: 'OpenAI công ty', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini'] },
  ] }), <Settings section="models" onClose={() => {}} />)
  for (const b of await screen.findAllByRole('button', { name: /^Mở / })) await userEvent.click(b)
  expect(await screen.findByText('Nhà cung cấp này không có embedding')).toBeTruthy()
  expect(await screen.findByLabelText('Model embedding cho Kho')).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Model embedding'), 'text-embedding-3-small')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.setEmbedding', { credentialId: 'c2', embeddingModel: 'text-embedding-3-small' }]))
})

test('Cài đặt → Model: thành viên không thấy thẻ Kho kiến thức dùng', async () => {
  mountWith(fakeRpc({ role: 'member', models: [{ id: 'c2', label: 'OpenAI công ty', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini'] }] }), <Settings section="models" onClose={() => {}} />)
  expect(await screen.findByText(/model của công ty/)).toBeTruthy()
  expect(screen.queryByText('Kho kiến thức dùng')).toBeNull()
})

const deptCol = { id: 'ko1', scope: 'org' as const, spaceId: null, name: 'Bảo mật kỹ thuật', description: '', forGuests: false, showSourcesToGuests: false, orgScope: { all: false, spaceIds: [], departmentIds: ['d1'] }, sources: 1, chunks: 1, processing: 0, errors: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true }
const srcRow = { id: 'src1', collectionId: 'ko1', kind: 'note' as const, title: 'Mật khẩu', url: null, mime: null, status: 'ready' as const, error: null, chunkCount: 1, charCount: 20, addedByName: 'Minh Anh', createdAt: new Date(), processedAt: new Date(), size: null, syncId: null, externalUrl: null, externalPath: null }

test('chi tiết bộ công ty theo phòng ban (quản trị ngoài phạm vi): bảng nguồn có nguồn; tên nguồn mở trang nguồn trong /admin', async () => {
  mountWith(fakeRpc({ kbSources: { ko1: [srcRow] }, kbChunks: { src1: { total: 1, items: [{ id: 'ch1', ord: 0, loc: {}, text: 'Đổi 90 ngày một lần' }] } }, admin: { kb: [deptCol], departments: [{ id: 'd1', name: 'Kỹ thuật', members: 2 }] } as never }), <OrgKnowledge />)
  await userEvent.click(await screen.findByRole('button', { name: /Bảo mật kỹ thuật/ }))
  expect(location.pathname).toBe('/admin/knowledge/ko1')
  const link = await screen.findByRole('link', { name: 'Mật khẩu' })
  expect(link.getAttribute('href')).toBe('/admin/knowledge/ko1/src1')
  await userEvent.click(link)
  expect(location.pathname).toBe('/admin/knowledge/ko1/src1')
  expect(await screen.findByText('Đổi 90 ngày một lần')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Bảo mật kỹ thuật' }))
  expect(location.pathname).toBe('/admin/knowledge/ko1')
})

test('phạm vi hiện "…" cho tới khi tải xong phòng ban và space', async () => {
  const f = fakeRpc({ admin: { kb: [deptCol], departments: [{ id: 'd1', name: 'Kỹ thuật', members: 2 }] } as never })
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const list = f.rpc.admin.departments.list
  f.rpc.admin.departments.list = (async (i: never) => { await gate; return list(i) }) as never
  mountWith(f, <OrgKnowledge />)
  const row = (await screen.findByRole('button', { name: /Bảo mật kỹ thuật/ })).closest('tr')!
  expect(within(row).getByText('…')).toBeTruthy()
  release()
  expect(await within(row).findByText('Phòng Kỹ thuật')).toBeTruthy()
})

test('tạo bộ công ty trùng tên: hiện câu lỗi của máy chủ trong hộp', async () => {
  const f = fakeRpc()
  f.rpc.admin.kb.create = (async () => { throw Object.assign(new Error('Đã có bộ tài liệu tên này'), { code: 'CONFLICT' }) }) as never
  mountWith(f, <OrgKnowledge />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo bộ công ty' }))
  const dlg = screen.getByRole('dialog', { name: 'Tạo bộ công ty' })
  await userEvent.type(within(dlg).getByLabelText('Tên bộ'), 'Quy chế')
  await userEvent.click(within(dlg).getByLabelText('Toàn công ty'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo bộ' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Đã có bộ tài liệu tên này')
})

test('đổi model lỗi: câu lỗi hiện trong hộp xác nhận', async () => {
  const f = admin()
  f.rpc.admin.kbEmbedding.set = (async () => { throw Object.assign(new Error('Model này không dùng được'), { code: 'BAD_REQUEST' }) }) as never
  mountWith(f, <KbEmbeddingCard />)
  await userEvent.selectOptions(await screen.findByLabelText('Model embedding cho Kho'), 'cred-oa/text-embedding-3-large')
  const dlg = await screen.findByRole('alertdialog', { name: 'Đổi model embedding?' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đổi và nạp lại' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Model này không dùng được')
})

test('bỏ model khi đã có đoạn: hỏi trước, Kho sẽ chỉ tìm theo từ khoá', async () => {
  const f = mountWith(admin(), <KbEmbeddingCard />)
  await userEvent.selectOptions(await screen.findByLabelText('Model embedding cho Kho'), '')
  const dlg = await screen.findByRole('alertdialog', { name: 'Bỏ model embedding?' })
  expect(within(dlg).getByText('Kho sẽ chỉ tìm theo từ khoá.')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Bỏ model' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kbEmbedding.set', { ref: null }]))
})

test('Cài đặt → Model: lưu model embedding lỗi thì hiện câu lỗi ở thẻ khoá', async () => {
  const f = fakeRpc({ models: [{ id: 'c2', label: 'OpenAI công ty', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini'] }] })
  f.rpc.models.setEmbedding = (async () => { throw Object.assign(new Error('Khoá này không dùng được cho embedding'), { code: 'BAD_REQUEST' }) }) as never
  mountWith(f, <Settings section="models" onClose={() => {}} />)
  for (const b of await screen.findAllByRole('button', { name: /^Mở / })) await userEvent.click(b)
  await userEvent.type(await screen.findByLabelText('Model embedding'), 'x')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect(await screen.findByText('Khoá này không dùng được cho embedding')).toBeTruthy()
})

test('Cài đặt → Model: đổi model embedding của khoá đang dùng cho Kho (đã có đoạn) thì hỏi trước; Kho bỏ model, chọn lại ở thẻ Kho', async () => {
  const f = fakeRpc({ role: 'owner', models: [{ id: 'c2', label: 'OpenAI công ty', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini'], embeddingModel: 'text-embedding-3-small' }],
    admin: { kbEmbedding: { ref: 'c2/text-embedding-3-small', options: [{ ref: 'c2/text-embedding-3-small', label: 'OpenAI công ty · text-embedding-3-small' }], chunks: 2318 } } as never })
  mountWith(f, <Settings section="models" onClose={() => {}} />)
  for (const b of await screen.findAllByRole('button', { name: /^Mở / })) await userEvent.click(b)
  const input = await screen.findByLabelText('Model embedding')
  await userEvent.clear(input)
  await userEvent.type(input, 'text-embedding-3-large')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  const dlg = await screen.findByRole('alertdialog', { name: 'Đổi model embedding của khoá?' })
  expect(dlg.textContent).toContain('2.318 đoạn')
  expect(dlg.textContent).toContain('chỉ tìm theo từ khoá')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Giữ model cũ' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(f.calls.some(([k]) => k === 'models.setEmbedding')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await userEvent.click(within(await screen.findByRole('alertdialog', { name: 'Đổi model embedding của khoá?' })).getByRole('button', { name: 'Đổi model' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.setEmbedding', { credentialId: 'c2', embeddingModel: 'text-embedding-3-large' }]))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

const embed = (over: Record<string, unknown> = {}) => fakeRpc({ role: 'owner', admin: { kbEmbedding: { ref: null, options: [], chunks: 0, rerank: false, helperModel: 'c1/deepseek-chat', ...over }, memoryReview: { on: true, helperModel: 'c1/deepseek-chat', helperUsable: true, models: [{ ref: 'c1/deepseek-chat', label: 'DeepSeek công ty · deepseek-chat' }] } } as never })

test('rerank: công tắc có mô tả, nêu Model phụ hiện tại và bật gọi setRerank', async () => {
  const f = mountWith(embed(), <KbEmbeddingCard />)
  const sw = await screen.findByRole('switch', { name: 'Xếp hạng lại kết quả tìm bằng Model phụ' }) as HTMLInputElement
  expect(sw.checked).toBe(false)
  expect(screen.getByText(/Mỗi lần tìm chậm thêm 1–3 giây và tốn token của Model phụ\. Áp cho cả công ty\./)).toBeTruthy()
  expect(await screen.findByText('Model phụ hiện tại: DeepSeek công ty · deepseek-chat')).toBeTruthy()
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kbEmbedding.setRerank', { on: true }]))
  await waitFor(() => expect((screen.getByRole('switch', { name: 'Xếp hạng lại kết quả tìm bằng Model phụ' }) as HTMLInputElement).checked).toBe(true))
})

test('rerank: chưa chọn Model phụ thì công tắc khoá, có lời và link tới chỗ chọn', async () => {
  mountWith(embed({ helperModel: null }), <KbEmbeddingCard />)
  const sw = await screen.findByRole('switch', { name: 'Xếp hạng lại kết quả tìm bằng Model phụ' }) as HTMLInputElement
  expect(sw.disabled).toBe(true)
  expect(screen.getByText('Cần chọn Model phụ trước.')).toBeTruthy()
  await userEvent.click(screen.getByRole('link', { name: 'Chọn Model phụ' }))
  expect(location.pathname).toBe('/admin')
})

test('rerank: Model phụ đã bị gỡ khi công tắc đang bật thì cảnh báo và vẫn tắt được', async () => {
  const f = mountWith(embed({ helperModel: null, rerank: true }), <KbEmbeddingCard />)
  expect(await screen.findByText('Model phụ đã bị gỡ nên đang tìm theo thứ tự gốc. Chọn lại Model phụ để xếp hạng lại.')).toBeTruthy()
  const sw = screen.getByRole('switch', { name: 'Xếp hạng lại kết quả tìm bằng Model phụ' }) as HTMLInputElement
  expect(sw.disabled).toBe(false)
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kbEmbedding.setRerank', { on: false }]))
})

test('rerank: lỗi từ máy chủ hiện bằng tiếng Việt', async () => {
  const f = embed()
  ;(f.rpc.admin.kbEmbedding as { setRerank: unknown }).setRerank = async () => { throw Object.assign(new Error('Cần chọn Model phụ trước'), { code: 'BAD_REQUEST' }) }
  mountWith(f, <KbEmbeddingCard />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Xếp hạng lại kết quả tìm bằng Model phụ' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Cần chọn Model phụ trước')
})

test('admin xem nguồn tạo từ lỗ hổng: dòng có tên chủ đề nhưng không là link (không có tab trong /admin)', async () => {
  history.replaceState(null, '', '/admin/knowledge/ko1/src1')
  mountWith(fakeRpc({ kbSources: { ko1: [{ ...srcRow, gapTopicId: 'g1', gapTopicTitle: 'Đổi mật khẩu' }] }, kbChunks: { src1: { total: 1, items: [{ id: 'ch1', ord: 0, loc: {}, text: 'Đổi 90 ngày một lần' }] } }, admin: { kb: [deptCol], departments: [] } as never }), <OrgKnowledge />)
  expect(await screen.findByText('Đổi 90 ngày một lần')).toBeTruthy()
  expect(screen.getByText(/Thêm từ lỗ hổng: Đổi mật khẩu/)).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Đổi mật khẩu' })).toBeNull()
})

test('NC6b: tạo bộ công ty bắt buộc cho mọi bot trong phạm vi', async () => {
  const f = mountWith(admin(), <OrgKnowledge />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo bộ công ty' }))
  const dlg = screen.getByRole('dialog', { name: 'Tạo bộ công ty' })
  expect(within(dlg).queryByText(/Bỏ "Bắt buộc"/)).toBeNull()
  await userEvent.type(within(dlg).getByLabelText('Tên bộ'), 'Quy chế')
  await userEvent.click(within(dlg).getByLabelText('Toàn công ty'))
  await userEvent.click(within(dlg).getByLabelText('Bắt buộc cho mọi bot trong phạm vi'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo bộ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kb.create', expect.objectContaining({ name: 'Quy chế', required: true })]))
  expect(await screen.findByText('Bắt buộc')).toBeTruthy()
})

test('NC6b: sửa bộ đang bắt buộc: bỏ tích thì có cảnh báo và gửi required: false', async () => {
  const kb = [{ id: 'ko1', scope: 'org', spaceId: null, name: 'Quy chế', description: '', forGuests: false, showSourcesToGuests: false, orgScope: { all: true, spaceIds: [], departmentIds: [] }, sources: 1, chunks: 1, processing: 0, errors: 0, required: true, pages: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true }]
  const f = mountWith(fakeRpc({ role: 'owner', admin: { kb } as never }), <OrgKnowledge />)
  await userEvent.click(await screen.findByRole('button', { name: /Quy chế/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Sửa bộ' }))
  const dlg = await screen.findByRole('dialog', { name: 'Sửa bộ công ty' })
  const box = within(dlg).getByLabelText('Bắt buộc cho mọi bot trong phạm vi') as HTMLInputElement
  expect(box.checked).toBe(true)
  await userEvent.click(box)
  expect(within(dlg).getByText(/Bỏ "Bắt buộc": bot nào không tự gán bộ này sẽ mất nó/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.kb.update', expect.objectContaining({ id: 'ko1', required: false })]))
})

test('bảng bộ công ty đang tải thì ghi Đang tải…', () => {
  mountWith(fakeRpc({ admin: { kb: [] } as never }), <OrgKnowledge />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
})
