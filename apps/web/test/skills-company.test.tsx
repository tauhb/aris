import { screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { SkillsCompany } from '../src/settings/SkillsCompany.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const ORG = [
  { id: 'o0', name: 'quy-dinh-hoa-don', description: 'Quy định nhận, kiểm và lưu hoá đơn', mandatory: true, scopeText: 'Toàn công ty', authorName: 'Minh', updatedAt: new Date('2026-11-05T09:00:00') },
  { id: 'o1', name: 'doi-soat-hoa-don', description: 'Đối soát hoá đơn đầu vào', mandatory: false, scopeText: 'Phòng Kế toán', authorName: 'Lan', updatedAt: new Date('2026-11-05T09:00:00') },
]
const BODY = { o0: 'Mọi hoá đơn phải có mã số thuế.' }
afterEach(() => history.replaceState(null, '', '/'))

test('B3b: tab Công ty chỉ xem, nguồn đậm, bấm dòng mở nội dung chỉ đọc, câu cuối của thành viên', async () => {
  const f = mountWith(fakeRpc({ role: 'member', orgSkills: ORG, skillBodies: BODY }), <SkillsCompany />)
  const first = (await screen.findByText('quy-dinh-hoa-don')).closest('.sk-row') as HTMLElement
  expect(within(first).getByText('Bắt buộc').closest('b')!.querySelector('svg')).toBeTruthy()
  expect(first.textContent).toContain('Toàn công ty · tác giả Minh')
  const second = screen.getByText('doi-soat-hoa-don').closest('.sk-row') as HTMLElement
  expect(within(second).getByText('Công ty').tagName).toBe('B')
  expect(second.textContent).toContain('Phòng Kế toán · tác giả Lan')
  expect(screen.queryByRole('button', { name: /Sửa/ })).toBeNull()
  await userEvent.click(within(first).getByRole('button', { name: 'quy-dinh-hoa-don' }))
  expect(f.calls.some(([k, a]) => k === 'skills.orgGet' && (a as { id: string }).id === 'o0')).toBe(true)
  const body = await screen.findByRole('region', { name: 'Nội dung quy-dinh-hoa-don' })
  expect(body.querySelector('pre')!.textContent).toContain('Mọi hoá đơn phải có mã số thuế.')
  expect(within(body).queryByRole('button')).toBeNull()
  expect(screen.getByText('Skill công ty chỉ xem được, quản trị sửa ở trang quản trị. Muốn đưa skill của bạn lên công ty, bấm Đề xuất lên công ty ở tab Của tôi.')).toBeTruthy()
})

test('B3c: quản trị thấy "Sửa ở trang quản trị" mỗi dòng, dẫn /admin/skill', async () => {
  mountWith(fakeRpc({ role: 'admin', orgSkills: ORG, skillBodies: BODY }), <SkillsCompany />)
  const btns = await screen.findAllByRole('button', { name: /ở trang quản trị/ })
  expect(btns.map((b) => b.textContent)).toEqual(['Sửa ở trang quản trị', 'Sửa ở trang quản trị'])
  expect(screen.getByText('Bạn là quản trị: sửa, tắt, đổi phạm vi skill công ty ở trang quản trị. Nhân sự chỉ xem được ở đây.')).toBeTruthy()
  await userEvent.click(btns[0]!)
  expect(location.pathname).toBe('/admin/skill')
})
