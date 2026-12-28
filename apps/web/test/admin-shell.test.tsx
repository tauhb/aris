import { screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { AdminPage } from '../src/admin/AdminPage.tsx'
import { Overview } from '../src/admin/Overview.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'

afterEach(() => history.replaceState(null, '', '/'))

test('thành viên vào /admin chỉ thấy câu chặn và Về aris', async () => {
  const f = fakeRpc({ role: 'member' })
  mountWith(f, <AdminPage section="overview" />)
  expect(await screen.findByText('Chỉ chủ sở hữu và quản trị mới vào trang quản trị.')).toBeTruthy()
  expect(screen.queryByRole('navigation', { name: 'Mục quản trị' })).toBeNull()
  expect(f.calls.some(([n]) => n.startsWith('admin.'))).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Về aris' }))
  expect(location.pathname).toBe('/app')
})

test('7A khung: cột "Quản trị" có ô tìm, mười bốn mục đúng thứ tự, số đếm; không còn Về aris và tên người ở cột', async () => {
  mountWith(fakeRpc({ role: 'owner', admin: ADMIN_DATA }), <AdminPage section="members" />)
  const nav = await screen.findByRole('navigation', { name: 'Mục quản trị' })
  const col = nav.closest('section')!
  expect(col.getAttribute('aria-label')).toBe('Quản trị')
  expect(within(col).getByRole('searchbox', { name: 'Tìm trong quản trị…' })).toBeTruthy()
  const links = within(nav).getAllByRole('link')
  expect(links.map((a) => a.textContent?.replace(/\d+$/, ''))).toEqual(['Tổng quan', 'Module', 'Thành viên và phòng ban', 'Skill công ty', 'Kho kiến thức', 'Kết nối công ty', 'Plugin và API', 'Đồ của nhân sự', 'Usage theo người', 'Đánh giá', 'Ngân sách', 'Bảng giá', 'Thông báo', 'Nhật ký quản trị'])
  await within(nav).findByText('3')
  expect(links[2]!.getAttribute('aria-current')).toBe('page')
  expect(within(col).queryByRole('link', { name: 'Về aris' })).toBeNull()
  expect(within(col).queryByText('Minh Anh')).toBeNull()
  await userEvent.click(links[6]!)
  expect(location.pathname).toBe('/admin/plugin-api')
})

test('7A ô tìm trong quản trị: lọc mục theo tên không dấu; không khớp thì có câu và Xoá tìm kiếm', async () => {
  mountWith(fakeRpc({ role: 'owner', admin: ADMIN_DATA }), <AdminPage section="overview" />)
  const nav = await screen.findByRole('navigation', { name: 'Mục quản trị' })
  const box = screen.getByRole('searchbox', { name: 'Tìm trong quản trị…' })
  await userEvent.type(box, 'nhat ky')
  expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Nhật ký quản trị'])
  await userEvent.clear(box); await userEvent.type(box, 'xyz')
  expect(screen.getByText('Không có mục nào khớp')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xoá tìm kiếm' }))
  expect(within(nav).getAllByRole('link')).toHaveLength(14)
})
test('điện thoại: nút tiêu đề hai dòng mở danh sách mười bốn mục và Về aris', async () => {
  mountWith(fakeRpc({ role: 'admin', admin: ADMIN_DATA }), <AdminPage section="skill" />)
  const btn = await screen.findByRole('button', { name: /Quản trị An Phát/ })
  expect(btn.textContent).toBe('Quản trị An PhátSkill công ty')
  await userEvent.click(btn)
  const menu = screen.getByRole('menu', { name: 'Các mục quản trị' })
  expect(within(menu).getAllByRole('menuitem').map((a) => a.textContent?.replace(/\d+$/, ''))).toEqual(['Tổng quan', 'Module', 'Thành viên và phòng ban', 'Skill công ty', 'Kho kiến thức', 'Kết nối công ty', 'Plugin và API', 'Đồ của nhân sự', 'Usage theo người', 'Đánh giá', 'Ngân sách', 'Bảng giá', 'Thông báo', 'Nhật ký quản trị', 'Về aris'])
  await userEvent.click(within(menu).getByRole('menuitem', { name: 'Tổng quan' }))
  expect(location.pathname).toBe('/admin')
  expect(screen.queryByRole('menu', { name: 'Các mục quản trị' })).toBeNull()
})

test('Tổng quan: dải số, việc cần xử lý dẫn đúng mục, thao tác gần đây, chi phí theo người, phòng ban', async () => {
  mountWith(fakeRpc({ role: 'owner', admin: ADMIN_DATA }), <AdminPage section="overview" />)
  expect(await screen.findByRole('heading', { name: 'Tổng quan' })).toBeTruthy()
  expect((await screen.findByText('4.820.000'))).toBeTruthy()
  expect(screen.getByText('Cần bạn xử lý')).toBeTruthy()
  expect(screen.getByText('4 việc')).toBeTruthy()
  const todo = screen.getByRole('link', { name: /đề xuất skill chờ duyệt/ })
  await userEvent.click(todo)
  expect(location.pathname).toBe('/admin/skill')
  expect(screen.getByRole('link', { name: /3 kết nối Slack cá nhân còn chạy/ }).getAttribute('href')).toBe('/admin/member-assets')
  expect(screen.getByRole('link', { name: /1 đề xuất plugin và nguồn API chờ duyệt/ }).getAttribute('href')).toBe('/admin/plugin-api')
  expect(screen.getByRole('link', { name: /1 kết nối chung cần nối lại/ }).getAttribute('href')).toBe('/admin/connections')
  expect(screen.getByText('Thao tác quản trị gần đây')).toBeTruthy()
  expect(screen.getByText('tom-tat-hop-dong')).toBeTruthy()
  expect(screen.getByText('Chi phí theo người')).toBeTruthy()
  expect(screen.getByText('1.186.000')).toBeTruthy()
  const row = screen.getByRole('cell', { name: 'Kế toán' }).closest('tr')!
  expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['Kế toán', '2', '3'])
})

test('Tổng quan: thao tác gần đây dùng chung câu với Nhật ký cho mọi mã (thu hồi, chính sách, chuyển chủ, mời, thiết lập)', async () => {
  const rows = ([['connection.revoke', 'Gmail · lan@anphat.vn'], ['policy.set', 'Slack'], ['bot.transfer', 'Tín'], ['member.invite', 'moi@anphat.vn'], ['org.connect', 'An Phát']] as const)
    .map(([action, targetName], i) => ({ id: `x${i}`, at: new Date('2026-11-07T10:02:00'), actorName: 'Minh', action, targetKind: 'org', targetName }))
  mountWith(fakeRpc({ role: 'owner', admin: { ...ADMIN_DATA, overview: { ...ADMIN_DATA.overview, recent: rows } } }), <AdminPage section="overview" />)
  const card = (await screen.findByText('Thao tác quản trị gần đây')).closest('section')!
  const texts = within(card).getAllByRole('listitem').map((li) => li.querySelector('.adm-li-t > span')!.textContent)
  expect(texts).toEqual(['Thu hồi kết nối Gmail · lan@anphat.vn', 'Đổi chính sách app Slack', 'Chuyển chủ bot Tín', 'Mời moi@anphat.vn vào công ty', 'Đổi thiết lập kết nối công ty'])
  expect(card.textContent).not.toMatch(/connection\.revoke|policy\.set|bot\.transfer/)
})

test('Tổng quan đang tải thì ghi Đang tải…', () => {
  mountWith(fakeRpc({ role: 'owner', admin: ADMIN_DATA }), <Overview org="An Phát" />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
})
