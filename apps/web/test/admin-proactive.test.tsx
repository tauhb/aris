import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { AdminPage } from '../src/admin/AdminPage.tsx'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(() => history.replaceState(null, '', '/'))
const PR = { enabled: false, verifierModel: null, helperModel: 'deepseek-chat', helperUsable: true, members: 42, models: [{ ref: 'c1/qwen-plus', label: 'qwen-plus' }, { ref: 'c1/mini', label: 'gpt-4.1-mini' }] }

test('thẻ Trợ lý chủ động: mô tả, công tắc lưu ngay, chọn model kiểm, dòng chi phí không ghi tiền', async () => {
  const f = fakeRpc({ role: 'owner', admin: { ...ADMIN_DATA, proactive: PR } })
  mountWith(f, <AdminPage section="overview" />)
  const card = await screen.findByRole('region', { name: 'Trợ lý chủ động' })
  expect(within(card).getByText(/Mỗi đêm sau 3:30, trợ lý viết báo cáo ngày và tối đa 5 đề xuất/)).toBeTruthy()
  expect(await within(card).findByText('Tối đa 3 lượt model mỗi người mỗi đêm · 42 người')).toBeTruthy()
  expect(within(card).getByText('Tính vào trần của từng người và của công ty. Ai chạm trần thì đêm đó bỏ qua.')).toBeTruthy()
  expect(card.textContent).not.toMatch(/\$/)
  const sel = within(card).getByRole('combobox', { name: 'Model kiểm đề xuất' }) as HTMLSelectElement
  expect([...sel.options].map((o) => o.text)).toEqual(['Dùng model phụ (deepseek-chat)', 'qwen-plus', 'gpt-4.1-mini'])
  const sw = within(card).getByRole('switch', { name: 'Bật trợ lý chủ động' })
  await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBeNull())
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.proactive.set', { enabled: true, verifierModel: null }]))
  await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
  await userEvent.selectOptions(sel, 'qwen-plus')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.proactive.set', { enabled: true, verifierModel: 'c1/qwen-plus' }]))
  await userEvent.selectOptions(sel, 'Dùng model phụ (deepseek-chat)')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.proactive.set', { enabled: true, verifierModel: null }]))
})

test('model phụ không dùng được: nhắc chọn model phụ trước và khoá công tắc', async () => {
  const f = fakeRpc({ role: 'owner', admin: { ...ADMIN_DATA, proactive: { ...PR, helperModel: null, helperUsable: false } } })
  mountWith(f, <AdminPage section="overview" />)
  const card = await screen.findByRole('region', { name: 'Trợ lý chủ động' })
  expect(await within(card).findByText('Cần chọn model phụ trước')).toBeTruthy()
  const sw = within(card).getByRole('switch', { name: 'Bật trợ lý chủ động' })
  expect(sw.getAttribute('aria-disabled')).toBe('true')
  await userEvent.click(sw)
  expect(f.calls.filter((c) => c[0] === 'admin.proactive.set')).toHaveLength(0)
})

test('model phụ chưa chọn: ô chọn ghi "Chưa chọn model phụ", không còn chữ theo model của bot', async () => {
  const f = fakeRpc({ role: 'owner', admin: { ...ADMIN_DATA, proactive: { ...PR, helperModel: null, helperUsable: false } } })
  mountWith(f, <AdminPage section="overview" />)
  const card = await screen.findByRole('region', { name: 'Trợ lý chủ động' })
  const sel = await within(card).findByRole('combobox', { name: 'Model kiểm đề xuất' }) as HTMLSelectElement
  expect([...sel.options].map((o) => o.text)[0]).toBe('Chưa chọn model phụ')
  expect(card.textContent).not.toMatch(/theo model của bot/)
})

test('đang bật mà model phụ không còn dùng được: vẫn tắt được, giờ bản tin lấy từ chính sách công ty', async () => {
  const f = fakeRpc({ role: 'owner', admin: { ...ADMIN_DATA, proactive: { ...PR, enabled: true, helperModel: null, helperUsable: false, digestHour: 17 } } })
  mountWith(f, <AdminPage section="overview" />)
  const card = await screen.findByRole('region', { name: 'Trợ lý chủ động' })
  expect(await within(card).findByText(/Bản tin sáng gửi lúc 17:00/)).toBeTruthy()
  const sw = within(card).getByRole('switch', { name: 'Bật trợ lý chủ động' })
  await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBeNull())
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.proactive.set', { enabled: false, verifierModel: null }]))
})
