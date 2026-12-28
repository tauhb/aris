import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { SkillsPage } from '../src/pages/SkillsPage.tsx'
import { BuiltinSkills, MySkills } from '../src/settings/Skills.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const d = (s: string) => new Date(s)
const SPACES = [
  { id: 'kt', name: 'Kế toán', isPersonal: false }, { id: 'bh', name: 'Bán hàng', isPersonal: false }, { id: 'cn', name: 'Cá nhân', isPersonal: true },
]
const LIST = [
  { id: 'k1', name: 'bao-cao-cong-no', description: 'Lập báo cáo công nợ theo nhà cung cấp', source: 'bot' as const, allSpaces: false, spaceIds: ['kt'], createdAt: d('2026-11-07T09:00:00'), updatedAt: d('2026-11-07T09:00:00'), bots: ['b1'] },
  { id: 'k2', name: 'viet-email-khach', description: 'Soạn email trả lời khách', source: 'manual' as const, allSpaces: true, spaceIds: [], createdAt: d('2026-11-01T09:00:00'), updatedAt: d('2026-11-01T09:00:00'), bots: [] },
  { id: 'k3', name: 'tom-tat-hop-dong', description: 'Tóm tắt hợp đồng mua bán', source: 'github' as const, sourceUrl: 'https://github.com/a/b/tree/main/tom-tat-hop-dong', allSpaces: false, spaceIds: ['kt', 'bh'], createdAt: d('2026-11-01T09:00:00'), updatedAt: d('2026-11-01T09:00:00'), bots: [] },
  { id: 'k4', name: 'doi-soat-hoa-don', description: 'Đối soát hoá đơn đầu vào', source: 'taught' as const, allSpaces: false, spaceIds: ['kt'], createdAt: d('2026-11-01T09:00:00'), updatedAt: d('2026-11-01T09:00:00'), bots: [] },
]
const OFFICE = ['office', 'office-docx', 'office-xlsx', 'office-pptx', 'office-render', 'office-recalculate', 'office-export-pdf']
  .map((name) => ({ name, description: `Mô tả ${name}`, body: `Thân của ${name}\nDùng python3.` }))

function mount(over: Partial<ReturnType<typeof fakeRpc>['data']> = {}) {
  const f = fakeRpc({ spaces: SPACES, skillList: LIST, skillBodies: { k1: '1. Lấy sổ chi tiết.' }, builtinSkills: OFFICE, ...over })
  return mountWith(f, <MySkills />)
}
afterEach(() => history.replaceState(null, '', '/'))

test('đang tải: hiện "Đang tải…", không hiện câu chưa có skill', () => {
  const f = fakeRpc({ spaces: SPACES, builtinSkills: OFFICE })
  f.rpc.skills.list = (() => new Promise(() => {})) as never
  mountWith(f, <MySkills />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
  expect(screen.queryByText(/Bạn chưa có skill nào/)).toBeNull()
})

test('danh sách: câu mới, nguồn · phạm vi, không còn bot dùng', async () => {
  mount()
  expect(await screen.findByText('Skill là cách làm bot làm theo khi gặp việc phù hợp. Bot của bạn tự chọn skill có hiệu lực ở space của nó.')).toBeTruthy()
  const row = (n: string) => screen.getByRole('button', { name: n })
  expect((await screen.findByRole('button', { name: 'bao-cao-cong-no' })).textContent).toContain('Bot tạo · Kế toán')
  expect(row('viet-email-khach').textContent).toContain('Viết tay · Tất cả space')
  expect(row('tom-tat-hop-dong').textContent).toContain('GitHub · Kế toán, Bán hàng')
  expect(row('doi-soat-hoa-don').textContent).toContain('Dạy · Kế toán')
  expect(screen.queryByText(/chưa gán bot|Bot dùng skill/)).toBeNull()
  // Tìm lọc theo tên và mô tả.
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm skill' }), 'hợp đồng')
  expect(screen.queryByRole('button', { name: 'bao-cao-cong-no' })).toBeNull()
  expect(row('tom-tat-hop-dong')).toBeTruthy()
})

test('Skill mới: gợi ý /tên, kiểm tên, tạo với phạm vi và không gán bot; tên trùng báo lỗi máy chủ', async () => {
  const f = mount({ skillCreateError: Object.assign(new Error('Bạn đã có skill tên này'), { code: 'CONFLICT' }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Skill mới' }))
  expect(screen.getByRole('heading', { name: 'Skill mới' })).toBeTruthy()
  const name = screen.getByLabelText('Tên')
  await userEvent.type(name, 'Bảng Giá')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu skill' }))
  expect(screen.getByRole('alert').textContent).toBe('Tên chỉ gồm chữ thường, số và dấu gạch ngang, tối đa 64 ký tự.')
  await userEvent.clear(name); await userEvent.type(name, 'bang-gia-khach-si')
  expect(screen.getByText('Chữ thường, số và dấu gạch ngang. Gõ /bang-gia-khach-si để gọi.')).toBeTruthy()
  await userEvent.type(screen.getByLabelText(/^Mô tả/), 'Gửi bảng giá khách sỉ')
  await userEvent.type(screen.getByLabelText('Nội dung'), '1. Lấy bảng giá.')
  // Mặc định tích space cá nhân; đổi sang Bán hàng.
  expect((screen.getByRole('checkbox', { name: 'Cá nhân' }) as HTMLInputElement).checked).toBe(true)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Cá nhân' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Bán hàng' }))
  expect(screen.getByText('Mọi bot của bạn trong phạm vi này tự chọn dùng skill khi hợp việc.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Lưu skill' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.create', { name: 'bang-gia-khach-si', description: 'Gửi bảng giá khách sỉ', body: '1. Lấy bảng giá.', allSpaces: false, spaceIds: ['bh'] }]))
  expect((await screen.findByRole('alert')).textContent).toBe('Bạn đã có skill tên này')
  expect(screen.getByLabelText('Tên').getAttribute('aria-invalid')).toBe('true')
})

test('Skill mới: Chọn space mà không tích space nào thì báo, Tất cả space thì gửi allSpaces', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'Skill mới' }))
  await userEvent.type(screen.getByLabelText('Tên'), 'a-b')
  await userEvent.type(screen.getByLabelText(/^Mô tả/), 'x')
  await userEvent.type(screen.getByLabelText('Nội dung'), 'y')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Cá nhân' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu skill' }))
  expect(screen.getByRole('alert').textContent).toBe('Chọn ít nhất một space.')
  await userEvent.click(screen.getByRole('radio', { name: 'Tất cả space của bạn' }))
  expect((screen.getByRole('checkbox', { name: 'Kế toán' }) as HTMLInputElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Lưu skill' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.create', { name: 'a-b', description: 'x', body: 'y', allSpaces: true, spaceIds: [] }]))
})

test('sửa skill: dòng phụ nguồn, đổi phạm vi gửi update, không có khối gán bot; Lưu trữ', async () => {
  const f = mount()
  await userEvent.click(await screen.findByRole('button', { name: 'bao-cao-cong-no' }))
  const box = await screen.findByRole('region', { name: 'Sửa skill bao-cao-cong-no' })
  expect(within(box).getByText(/bot lưu 07\/11/)).toBeTruthy()
  await waitFor(() => expect((screen.getByLabelText('Nội dung') as HTMLTextAreaElement).value).toBe('1. Lấy sổ chi tiết.'))
  expect(within(box).queryByText(/Bot dùng skill|gán/)).toBeNull()
  expect((screen.getByRole('radio', { name: 'Chọn space' }) as HTMLInputElement).checked).toBe(true)
  expect((screen.getByRole('checkbox', { name: 'Kế toán' }) as HTMLInputElement).checked).toBe(true)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Bán hàng' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.update', { id: 'k1', name: 'bao-cao-cong-no', description: 'Lập báo cáo công nợ theo nhà cung cấp', body: '1. Lấy sổ chi tiết.', allSpaces: false, spaceIds: ['kt', 'bh'] }]))
  // Lưu xong về danh sách.
  await userEvent.click(await screen.findByRole('button', { name: 'viet-email-khach' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Lưu trữ' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.archive', { id: 'k2' }]))
  expect(f.calls.some(([k]) => k === 'skills.assign' || k === 'skills.unassign')).toBe(false)
})

test('Bộ Office: bảy skill, mở một skill xem nội dung, chỉ xem', async () => {
  mountWith(fakeRpc({ spaces: SPACES, skillList: LIST, builtinSkills: OFFICE }), <BuiltinSkills />)
  expect(await screen.findByRole('heading', { name: 'Bộ Office' })).toBeTruthy()
  expect(screen.getByText(/Mọi bot dùng được ở mọi space · aris cập nhật, bạn chỉ xem được/)).toBeTruthy()
  expect(await screen.findAllByRole('button', { expanded: false })).toHaveLength(7)
  await userEvent.click(screen.getByRole('button', { name: /office-docx/ }))
  expect(screen.getByLabelText('Nội dung office-docx').textContent).toContain('Thân của office-docx')
  expect(screen.getByText('Muốn bot làm khác đi, tạo skill riêng của bạn rồi gọi bằng /tên-skill trong ô nhắn.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Lưu/ })).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
})

test('Lấy từ GitHub: dán, Lấy, xem trước sửa được, Lưu skill gửi nguồn github', async () => {
  const f = mount({ githubPreview: { name: 'tom-tat-hd', description: 'Tóm tắt hợp đồng', body: 'Đọc hợp đồng.', sourceUrl: 'https://github.com/x/y/tree/main/tom-tat-hd', note: 'Chỉ lấy SKILL.md; các tệp khác trong thư mục được bỏ qua.' } })
  await userEvent.click(await screen.findByRole('button', { name: 'Lấy từ GitHub' }))
  expect(screen.getByText('Dán đường dẫn tới thư mục chứa SKILL.md, hoặc tới chính tệp đó, trên GitHub công khai. aris chỉ đọc chữ, không chạy mã.')).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Đường dẫn GitHub'), 'github.com/x/y/tree/main/tom-tat-hd')
  await userEvent.click(screen.getByRole('button', { name: 'Lấy' }))
  expect(await screen.findByText('Xem trước, sửa được trước khi lưu')).toBeTruthy()
  expect(screen.getByText('Chỉ lấy SKILL.md; các tệp khác trong thư mục được bỏ qua.')).toBeTruthy()
  const name = screen.getByLabelText('Tên') as HTMLInputElement
  expect(name.value).toBe('tom-tat-hd')
  await userEvent.type(name, '-mua-ban')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu skill' }))
  await waitFor(() => expect(f.calls).toContainEqual(['skills.create', {
    name: 'tom-tat-hd-mua-ban', description: 'Tóm tắt hợp đồng', body: 'Đọc hợp đồng.', allSpaces: false, spaceIds: ['cn'], source: 'github', sourceUrl: 'https://github.com/x/y/tree/main/tom-tat-hd',
  }]))
})

test('Lấy từ GitHub lỗi: viền đỏ, câu máy chủ, khối đường dẫn dùng được', async () => {
  mount({ githubError: Object.assign(new Error('Không tìm thấy SKILL.md ở đường dẫn này. Dán đường dẫn tới thư mục chứa SKILL.md hoặc tới chính tệp đó.'), { code: 'BAD_REQUEST' }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Lấy từ GitHub' }))
  await userEvent.type(screen.getByLabelText('Đường dẫn GitHub'), 'https://github.com/anphat-tools/skills{Enter}')
  expect((await screen.findByRole('alert')).textContent).toContain('Không tìm thấy SKILL.md ở đường dẫn này.')
  expect(screen.getByLabelText('Đường dẫn GitHub').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText('Đường dẫn dùng được')).toBeTruthy()
  expect(screen.getByText('Kho riêng tư và trang khác GitHub chưa lấy được.')).toBeTruthy()
  expect(screen.queryByText('Xem trước, sửa được trước khi lưu')).toBeNull()
})

test('?skill=tên mở thẳng skill đó (chip / dòng đã lưu)', async () => {
  history.replaceState(null, '', '/app/skills/mine?skill=tom-tat-hop-dong')
  mount()
  expect(await screen.findByRole('region', { name: 'Sửa skill tom-tat-hop-dong' })).toBeTruthy()
  expect(location.search).not.toContain('skill=')
})

// GĐ 5D B3: đề xuất lên công ty (bản vẽ cd-skills).
const ORG5 = ['quy-dinh-hoa-don', 'doi-soat-hoa-don', 'hach-toan-thue-gtgt', 'tra-loi-khieu-nai', 'bao-gia-chuan'].map((name, i) => ({
  id: `o${i}`, name, description: `Mô tả ${name}`, mandatory: i === 0, scopeText: i === 0 ? 'Toàn công ty' : 'Phòng Kế toán', authorName: 'Minh', updatedAt: d('2026-11-05T09:00:00'),
}))
const PROMO = (over: Record<string, unknown>) => ({ status: 'pending' as const, reason: null, decidedByName: null, decidedAt: null, createdAt: d('2026-11-08T09:00:00'), ...over })
const MY_SKILLS_WITH_PROMOTION = [
  { ...LIST[0]!, id: 'k-cong-no' },
  { ...LIST[1]!, id: 'k-viet', promotion: PROMO({}) },
  { ...LIST[2]!, id: 'k-tom', promotion: PROMO({ status: 'rejected' as const, reason: 'Trùng skill công ty tom-tat-hop-dong-mua-ban.', decidedByName: 'Minh', decidedAt: d('2026-11-07T09:00:00') }) },
  { ...LIST[3]!, id: 'k-lap', disabled: true },
]

test('B3: cột Của tôi 4, Của công ty 5; Chờ duyệt có Rút đề xuất; Bị từ chối có lý do và Đề xuất lại', async () => {
  const f = fakeRpc({ spaces: SPACES, skillList: MY_SKILLS_WITH_PROMOTION, orgSkills: ORG5, builtinSkills: OFFICE })
  mountWith(f, <SkillsPage section="mine" />)
  const col = await screen.findByRole('region', { name: 'Mục skills và kết nối' })
  await waitFor(() => expect(within(col).getByRole('link', { name: /^Của tôi/ }).querySelector('.n')?.textContent).toBe('4'))
  expect(within(col).getByRole('link', { name: /^Của công ty/ }).querySelector('.n')?.textContent).toBe('5')
  await screen.findByText('viet-email-khach')
  const wait = screen.getByText('viet-email-khach').closest('.sk-row') as HTMLElement
  expect(within(wait).getByText('Chờ duyệt')).toBeTruthy()
  expect(within(wait).getByText('bạn gửi 08/11')).toBeTruthy()
  expect(within(wait).queryByRole('button', { name: 'Đề xuất lên công ty' })).toBeNull()
  await userEvent.click(within(wait).getByRole('button', { name: 'Rút đề xuất' }))
  expect(f.calls.some(([k, a]) => k === 'skills.withdraw' && (a as { id: string }).id === 'k-viet')).toBe(true)
  const rej = screen.getByText('tom-tat-hop-dong').closest('.sk-row') as HTMLElement
  expect(within(rej).getByText('Bị từ chối')).toBeTruthy()
  expect(within(rej).getByText(/Trùng skill công ty tom-tat-hop-dong-mua-ban\. Minh, 07\/11/)).toBeTruthy()
  await userEvent.click(within(rej).getByRole('button', { name: 'Đề xuất lại' }))
  expect(f.calls.some(([k, a]) => k === 'skills.propose' && (a as { id: string }).id === 'k-tom')).toBe(true)
})

test('B3: skill chưa đề xuất có "Đề xuất lên công ty" gọi propose; skill bị quản trị tắt có "Quản trị đã tắt" và không có nút', async () => {
  const f = fakeRpc({ spaces: SPACES, skillList: MY_SKILLS_WITH_PROMOTION, orgSkills: ORG5, builtinSkills: OFFICE })
  mountWith(f, <MySkills />)
  const row = ((await screen.findByText('bao-cao-cong-no')).closest('.sk-row')) as HTMLElement
  await userEvent.click(within(row).getByRole('button', { name: 'Đề xuất lên công ty' }))
  expect(f.calls.some(([k, a]) => k === 'skills.propose' && (a as { id: string }).id === 'k-cong-no')).toBe(true)
  expect(await within(row).findByText('Chờ duyệt')).toBeTruthy()
  const off = screen.getByText('doi-soat-hoa-don').closest('.sk-row') as HTMLElement
  expect(within(off).getByText('Quản trị đã tắt')).toBeTruthy()
  expect(within(off).queryByRole('button', { name: /Đề xuất/ })).toBeNull()
})

test('skill plugin: chỉ đọc, không có Sửa, có Nhân bản để sửa', async () => {
  const plug = { id: 'k9', name: 'lap-bao-gia-b2b', description: 'Lập báo giá B2B', source: 'plugin' as const, pluginName: 'ban-hang-b2b', allSpaces: true, spaceIds: [], createdAt: d('2026-11-01T09:00:00'), updatedAt: d('2026-11-01T09:00:00'), bots: [] }
  const f = mount({ skillList: [...LIST, plug] })
  await screen.findByText('lap-bao-gia-b2b')
  expect(screen.queryByRole('button', { name: 'lap-bao-gia-b2b' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull()
  expect(screen.getByText('ban-hang-b2b', { exact: false }).textContent).toContain('Plugin')
  await userEvent.click(screen.getByRole('button', { name: 'Nhân bản để sửa' }))
  await waitFor(() => expect(f.calls).toContainEqual(['plugins.cloneSkill', { skillId: 'k9' }]))
})
