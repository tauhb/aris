import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { requestIntent } from '../src/lib/intent.ts'
import { useRoute } from '../src/lib/route.ts'
import { SkillsPage } from '../src/pages/SkillsPage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'
import { mountWith } from './render-rpc.tsx'

const d = (s: string) => new Date(s)
const MINE = [
  { id: 'k1', name: 'bao-cao-cong-no', description: 'Lập báo cáo công nợ', source: 'bot' as const, allSpaces: true, spaceIds: [], createdAt: d('2026-11-07T09:00:00'), updatedAt: d('2026-11-07T09:00:00'), bots: [] },
  { id: 'k2', name: 'viet-email-khach', description: 'Soạn email', source: 'manual' as const, allSpaces: true, spaceIds: [], createdAt: d('2026-11-01T09:00:00'), updatedAt: d('2026-11-01T09:00:00'), bots: [] },
]
const ORG = [{ id: 'o1', name: 'quy-dinh-hoa-don', description: 'Quy định hoá đơn', mandatory: true, scopeText: 'Toàn công ty', authorName: 'Minh', updatedAt: d('2026-11-05T09:00:00') }]
const OFFICE = ['office', 'office-docx', 'office-xlsx', 'office-pptx', 'office-render', 'office-recalculate', 'office-export-pdf'].map((name) => ({ name, description: `Mô tả ${name}`, body: `Thân của ${name}` }))
const f0 = () => fakeRpc({ skillList: MINE, orgSkills: ORG, builtinSkills: OFFICE, conn: { mine: [], apiSources: [], canInstall: true }, plugins: { list: [] } })
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'skills' ? <SkillsPage section={r.page.section} /> : null }
const at = (path: string, f = f0()) => { history.replaceState(null, '', path); return mountWith(f, <Routed />) }
afterEach(() => { resetWidth(); history.replaceState(null, '', '/') })
const col = () => screen.getByRole('region', { name: 'Mục skills và kết nối' })
const rows = () => [...col().querySelectorAll('.pg-row')].map((a) => `${a.querySelector('.name')!.textContent} ${a.querySelector('.n')?.textContent ?? ''}`.trim())
const top = () => document.querySelector('.pg-top') as HTMLElement

test('cột: nhóm Skills (Của tôi, Của công ty, Có sẵn) và Kết nối (Kết nối của tôi, Plugin đã cài) có số; /app/skills mở Của tôi', async () => {
  at('/app/skills')
  await waitFor(() => expect(location.pathname).toBe('/app/skills/mine'))
  expect([...col().querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Skills', 'Kết nối'])
  await waitFor(() => expect(rows()).toEqual(['Của tôi 2', 'Của công ty 1', 'Có sẵn 7', 'Kết nối của tôi 0', 'Plugin đã cài 0']))
  expect(within(col()).getByRole('link', { name: /^Của tôi/ }).getAttribute('aria-current')).toBe('page')
  expect(col().querySelectorAll('.pg-row > svg.i')).toHaveLength(5)
  expect(within(top()).getByRole('heading', { level: 1, name: 'Skills của tôi' })).toBeTruthy()
  expect(within(top()).getByRole('button', { name: 'Lấy từ GitHub' })).toBeTruthy()
  expect(within(top()).getByRole('button', { name: 'Skill mới' })).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'bao-cao-cong-no' })).toBeTruthy()
  expect(screen.queryByText(/Bộ Office · 7 skill/)).toBeNull()
})

test('Skill mới ở thanh trên mở trình soạn trong thân; thanh trên ẩn nút khi đang soạn', async () => {
  at('/app/skills/mine')
  await userEvent.click(await within(top()).findByRole('button', { name: 'Skill mới' }))
  expect(await screen.findByLabelText('Tên')).toBeTruthy()
  expect(within(top()).queryByRole('button', { name: 'Skill mới' })).toBeNull()
})

test('mục Của công ty, Có sẵn, Kết nối của tôi, Plugin đã cài: tên ở thanh trên, nút của mục, thân dùng lại màn cũ', async () => {
  at('/app/skills/company')
  expect(await within(top()).findByRole('heading', { level: 1, name: 'Của công ty' })).toBeTruthy()
  expect(await screen.findByText('quy-dinh-hoa-don')).toBeTruthy()
  await userEvent.click(within(col()).getByRole('link', { name: /^Có sẵn/ }))
  expect(location.pathname).toBe('/app/skills/builtin')
  expect(await screen.findByRole('heading', { name: 'Bộ Office' })).toBeTruthy()
  expect(await screen.findAllByRole('button', { expanded: false })).toHaveLength(7)
  await userEvent.click(within(col()).getByRole('link', { name: /^Kết nối của tôi/ }))
  expect(await within(top()).findByRole('heading', { level: 1, name: 'Kết nối của tôi' })).toBeTruthy()
  expect(within(top()).getByRole('button', { name: /Thêm nguồn/ })).toBeTruthy()
  expect(screen.getByText('Bot dùng kết nối của bạn khi làm việc trong thread của bạn. Mật khẩu và token không đi qua bot.')).toBeTruthy()
  expect(screen.queryByText('Plugin đã cài', { selector: 'h3' })).toBeNull()
  await userEvent.click(within(col()).getByRole('link', { name: /^Plugin đã cài/ }))
  expect(await within(top()).findByRole('heading', { level: 1, name: 'Plugin đã cài' })).toBeTruthy()
  expect(within(top()).getByRole('button', { name: 'Cài plugin' })).toBeTruthy()
  expect(await screen.findByText('Chưa cài plugin nào.')).toBeTruthy()
})

test('ô Tìm skill, kết nối… lọc mục ở cột không dấu; không khớp thì câu và Xoá tìm kiếm', async () => {
  at('/app/skills/mine')
  await waitFor(() => expect(rows()).toHaveLength(5))
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm skill, kết nối…' }), 'ket noi')
  expect(rows()).toEqual(['Kết nối của tôi 0'])
  expect([...col().querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Kết nối'])
  await userEvent.clear(screen.getByRole('searchbox', { name: 'Tìm skill, kết nối…' }))
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm skill, kết nối…' }), 'xyz')
  expect(within(col()).getByText('Không có mục nào khớp')).toBeTruthy()
  await userEvent.click(within(col()).getByRole('button', { name: 'Xoá tìm kiếm' }))
  expect(rows()).toHaveLength(5)
})

test('?skill= của skill có sẵn ở Của tôi chuyển sang Có sẵn và mở skill đó; mục lạ về Của tôi', async () => {
  at('/app/skills/mine?skill=office-xlsx')
  expect(await screen.findByLabelText('Nội dung office-xlsx')).toBeTruthy()
  expect(location.pathname).toBe('/app/skills/builtin')
  expect(location.search).not.toContain('skill=')
})

test('390: /app/skills là màn danh sách (tiêu đề Skills và Kết nối); chọn mục thì sang màn nội dung có Quay lại danh sách', async () => {
  setWidth(390)
  at('/app/skills')
  expect(await screen.findByRole('heading', { level: 1, name: 'Skills và Kết nối' })).toBeTruthy()
  expect(location.pathname).toBe('/app/skills')
  expect(document.querySelector('.pg-main')).toBeNull()
  await userEvent.click(within(col()).getByRole('link', { name: /^Plugin đã cài/ }))
  expect(await screen.findByRole('button', { name: 'Quay lại danh sách' })).toBeTruthy()
  expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Plugin đã cài'])
})

test('ý định Skill mới mở luồng Skill mới của mục Của tôi', async () => {
  requestIntent({ kind: 'new-skill' })
  at('/app/skills/mine')
  expect(await screen.findByLabelText('Tên')).toBeTruthy()
  expect(within(top()).queryByRole('button', { name: 'Skill mới' })).toBeNull()
})

test('ý định Skill mới kèm nháp từ tin: trình sửa điền sẵn tên, mô tả, nội dung', async () => {
  requestIntent({ kind: 'new-skill', draft: { name: 'tong-hop-cong-no', description: 'Khi cần tổng hợp công nợ', body: '1. Lọc khách', botId: 'b1' } })
  at('/app/skills/mine')
  expect(((await screen.findByLabelText('Tên')) as HTMLInputElement).value).toBe('tong-hop-cong-no')
  expect((screen.getByLabelText(/^Mô tả/) as HTMLInputElement).value).toBe('Khi cần tổng hợp công nợ')
  expect((screen.getByLabelText('Nội dung') as HTMLTextAreaElement).value).toBe('1. Lọc khách')
})

test('Skills của tôi tải lỗi thì có câu báo, không chỉ còn ô tìm', async () => {
  const f = f0()
  Object.assign(f.rpc.skills, { list: () => Promise.reject(new Error('Máy chủ đang bận.')) })
  at('/app/skills/mine', f)
  expect((await screen.findByRole('alert')).textContent).toBe('Máy chủ đang bận.')
})
