import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { AdminPage } from '../src/admin/AdminPage.tsx'
import { AUDIT_VERB } from '../src/admin/util.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(() => history.replaceState(null, '', '/'))
const MR = { on: true, helperModel: 'c1/deepseek-flash', helperUsable: true, models: [{ ref: 'c1/deepseek-flash', label: 'deepseek-flash' }, { ref: 'c1/mock-a', label: 'mock-a' }] }

test('thẻ "Model phụ" và "Bot tự nhớ" cạnh "Cần bạn xử lý": Model phụ tách riêng, thẻ nhớ chỉ còn công tắc', async () => {
  const f = fakeRpc({ role: 'owner', admin: { ...ADMIN_DATA, memoryReview: MR } })
  mountWith(f, <AdminPage section="overview" />)
  const card = await screen.findByRole('region', { name: 'Bot tự nhớ' })
  const helper = await screen.findByRole('region', { name: 'Model phụ' })
  const titles = [...document.querySelectorAll('.adm-grid > section h2')].map((h) => h.textContent)
  expect(titles.slice(0, 6)).toEqual(['Cần bạn xử lý', 'Model phụ', 'Trợ lý chủ động', 'Kho kiến thức dùng', 'Bot tự nhớ', 'Giọng'])
  expect(within(card).queryByRole('combobox')).toBeNull()
  const sw = await within(card).findByRole('switch', { name: 'Bật cho cả công ty' }) as HTMLInputElement
  await waitFor(() => expect(sw.checked).toBe(true))
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['admin.memoryReview.set', { on: false }]))
  await waitFor(() => expect(sw.checked).toBe(false))
  const sel = within(helper).getByRole('combobox', { name: 'Dùng cho tóm tắt hội thoại và việc nền. Nên chọn model rẻ.' }) as HTMLSelectElement
  await waitFor(() => expect(sel.value).toBe('c1/deepseek-flash'))
  expect([...sel.options].map((o) => o.text)).toEqual(['Theo model của bot', 'deepseek-flash', 'mock-a'])
  await userEvent.selectOptions(sel, 'mock-a')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.memoryReview.set', { helperModel: 'c1/mock-a' }]))
  await userEvent.selectOptions(sel, 'Theo model của bot')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.memoryReview.set', { helperModel: null }]))
})

test('khoá của Model phụ hỏng: ô hiện "Không dùng được, đang theo model của bot"; chọn model khác thì ghi đè', async () => {
  const f = fakeRpc({ role: 'owner', admin: { ...ADMIN_DATA, memoryReview: { ...MR, helperModel: 'c9/da-xoa', helperUsable: false } } })
  mountWith(f, <AdminPage section="overview" />)
  const card = await screen.findByRole('region', { name: 'Model phụ' })
  const sel = await within(card).findByRole('combobox') as HTMLSelectElement
  await waitFor(() => expect(sel.selectedOptions[0]!.text).toBe('Không dùng được, đang theo model của bot'))
  await userEvent.selectOptions(sel, 'mock-a')
  await waitFor(() => expect(f.calls).toContainEqual(['admin.memoryReview.set', { helperModel: 'c1/mock-a' }]))
})

test('câu nhật ký cho hai thao tác mới', () => {
  expect(AUDIT_VERB['org.memory_review']).toBe('đổi công tắc bot tự nhớ')
  expect(AUDIT_VERB['org.helper_model']).toBe('đổi model phụ')
})
