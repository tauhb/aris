import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { setDensity } from '../src/lib/density.ts'
import { General } from '../src/settings/General.tsx'
import { Sidebar } from '../src/shell/Sidebar.tsx'

const bot = (id: string, name: string, extra = {}) => ({ id, spaceId: 's1', name, mascot: 'tron' as const, description: '', instructions: '', modelProvider: 'c', modelId: 'm', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all' as const, waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask' as const, modelUsable: true, canManage: true, ...extra })
const BOTS = [
  bot('b1', 'Tín', { waiting: { runId: 'r1', messageId: 'm1', kind: 'tool-approval' as const }, last: { text: 'Chờ anh duyệt', role: 'bot', at: new Date() } }),
  bot('b2', 'Aris', { last: { text: 'Đây là báo cáo tháng 10', role: 'bot', at: new Date() } }),
]
const side = (spaces = [{ id: 's1', name: 'Cá nhân' }]) => (
  <Sidebar spaces={spaces} bots={BOTS} activeId={null} runningBotId={null} me={{ name: 'Minh Anh' }} onCreate={() => {}} query="" onQuery={() => {}} />
)
afterEach(() => { localStorage.clear(); act(() => setDensity('normal')) })

test('GĐ 7 P1 Cài đặt › Chung: dòng Mật độ danh sách Thường / Gọn cùng kiểu Giao diện; chọn Gọn lưu aris.density', async () => {
  render(<General />)
  const seg = screen.getByRole('group', { name: 'Mật độ danh sách' })
  expect(seg.classList.contains('seg')).toBe(true)
  expect(screen.getByRole('button', { name: 'Thường' }).getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(screen.getByRole('button', { name: 'Gọn' }))
  expect(localStorage.getItem('aris.density')).toBe('compact')
  expect(screen.getByRole('button', { name: 'Gọn' }).getAttribute('aria-pressed')).toBe('true')
})

test('GĐ 7 P1 Gọn: cột Bot linh vật 20px, chỉ tên + giờ, bot chờ người có chấm thay giờ, không dòng tin cuối; đổi ở Cài đặt thì cột đổi ngay', async () => {
  render(<>{side()}<General /></>)
  const aside = document.querySelector('.sidebar') as HTMLElement
  expect(aside.hasAttribute('data-density')).toBe(false)
  expect(screen.getByText('Đây là báo cáo tháng 10')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gọn' }))
  expect(aside.getAttribute('data-density')).toBe('compact')
  expect(document.querySelectorAll('.sidebar .preview')).toHaveLength(0)
  const tin = screen.getByRole('link', { name: /Tín/ }), aris = screen.getByRole('link', { name: /Aris/ })
  expect((tin.querySelector('.mascot') as HTMLElement).style.width).toBe('20px')
  expect(tin.querySelector('.wait-dot')).toBeTruthy()
  expect(tin.querySelector('.time')).toBeNull()
  expect(aris.querySelector('.time')!.textContent).not.toBe('')
})

test('GĐ 7 P1 Gọn: dòng có tin chưa đọc chỉ vẽ số ở cột cuối (không giờ), một hàng 34px; bot đang mở và Thường giữ giờ', () => {
  localStorage.setItem('aris.density', 'compact')
  const g = { id: 'g1', threadId: 't', spaceId: 's1', name: 'Kế toán tháng 10', mainBotId: 'b2', people: [], helperReady: true, unread: 3, running: [], canManage: true,
    members: [{ botId: 'b2', name: 'Aris', mascot: 'tron', usable: true, autoReply: true }],
    last: { text: 'Đã gửi.', role: 'bot' as const, at: new Date(), botId: 'b2', authorId: null, authorName: null } }
  const bots = [...BOTS, bot('b3', 'Hà', { unread: 2, last: { text: 'Xong', role: 'bot', at: new Date() } })]
  const view = (activeId: string | null) => <Sidebar spaces={[{ id: 's1', name: 'Cá nhân' }]} bots={bots} groups={[g]} activeId={activeId} runningBotId={null} me={{ name: 'Minh Anh' }} onCreate={() => {}} query="" onQuery={() => {}} />
  // Phần tử sau tên (bỏ nút ghim nằm tuyệt đối) chiếm cột cuối của hàng 1: chỉ được một phần tử.
  const tail = (row: Element) => [...row.children].filter((e) => !e.matches('.mascot, .g-stack, .name, .pin')).map((e) => e.className)
  const { rerender } = render(view(null))
  const ha = screen.getByRole('link', { name: /Hà/ })
  expect(tail(ha)).toEqual(['unread num'])
  expect(tail(document.querySelector('.group-row')!)).toEqual(['unread num'])
  expect(tail(screen.getByRole('link', { name: /Aris/ }))).toEqual(['time'])
  rerender(view('b3'))
  expect(tail(screen.getByRole('link', { name: /Hà/ }))).toEqual(['time'])
  act(() => setDensity('normal'))
  expect(screen.getByRole('link', { name: /Hà/ }).querySelector('.time')).toBeTruthy()
})

test('GĐ 7 P1 Gọn: lưu sẵn thì mở app đã Gọn', () => {
  localStorage.setItem('aris.density', 'compact')
  render(side())
  expect(document.querySelector('.sidebar')!.getAttribute('data-density')).toBe('compact')
})

test('GĐ 7 P1 dọn sót 7A: một space thì không có nhãn space đầu cột (chân cột đã có chip); nhiều space giữ nhãn để phân biệt', () => {
  const { unmount } = render(side())
  expect([...document.querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual([])
  unmount()
  render(side([{ id: 's1', name: 'Cá nhân' }, { id: 's2', name: 'Kế toán' }]))
  expect([...document.querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Cá nhân', 'Kế toán'])
})

test('GĐ 7 P1 CSS Gọn: dòng 34px, bo --r-control, đệm 0 12px; linh vật cột 20px', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/frame.css'), 'utf8')
  const rule = css.match(/\n\.sidebar\[data-density="compact"\] :is\(\.bot-row, \.group-row\) \{[^}]*\}/)?.[0] ?? ''
  expect(rule).toMatch(/grid-template-columns:\s*20px minmax\(0, 1fr\) auto;/)
  expect(rule).toMatch(/height:\s*34px;/)
  expect(rule).toMatch(/padding:\s*0 12px;/)
  expect(rule).toMatch(/border-radius:\s*var\(--r-control\);/)
})
