import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { BottomBar } from '../src/shell/BottomBar.tsx'
import { NavRail } from '../src/shell/NavRail.tsx'
import { TIP_DELAY, TipLayer } from '../src/shell/TipLayer.tsx'

afterEach(() => { history.replaceState(null, '', '/'); vi.useRealTimers() })
const props = (o: Record<string, unknown> = {}) => ({
  area: 'bot' as const, arisBotId: 'b1', inbox: { needs: 2 } as { needs: number } | null, role: 'owner' as const,
  me: { id: 'u1', name: 'Minh Anh' }, theme: 'light' as const, onToggleTheme: vi.fn(), onSettings: vi.fn(), onSignOut: vi.fn(), ...o,
})
const labels = (nav: HTMLElement) => [...nav.querySelectorAll('a, button')].map((e) => e.getAttribute('aria-label'))

test('7A dải icon: thứ tự mục, số Cần người, Quản trị cho chủ sở hữu, aria-current theo khu vực, tooltip bằng tên', () => {
  render(<NavRail {...props()} />)
  const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' })
  expect(labels(nav)).toEqual(['Về chat Aris', 'Hôm nay', 'Chờ bạn', 'Bot', 'Hội thoại khách, 2 cần người', 'Thông báo', 'Lịch việc tự động', 'Memory', 'Kho kiến thức', 'Workflow', 'Bảng', 'Trang App', 'Skills và Kết nối', 'Quản trị', 'Cài đặt', 'Tài khoản Minh Anh'])
  expect(within(nav).getByRole('link', { name: 'Bot' }).getAttribute('aria-current')).toBe('page')
  expect(within(nav).getByRole('link', { name: /Hội thoại khách/ }).querySelector('.rail-badge')?.textContent).toBe('2')
  expect(within(nav).getByRole('link', { name: 'Quản trị' }).getAttribute('href')).toBe('/admin')
  expect(within(nav).getByRole('link', { name: 'Về chat Aris' }).getAttribute('href')).toBe('/app/b1')
  for (const el of nav.querySelectorAll('.rail-btn, .rail-home')) expect(el.getAttribute('data-tip')).toBe(el.getAttribute('aria-label')!.replace(/, \d+ (cần người|việc chờ)$/, ''))
})

test('Vịnh dải icon: Hôm nay là mục đầu sau dấu Aris, dẫn tới /app/today, không có số đếm; số chỉ ở Chờ bạn', () => {
  render(<NavRail {...props({ waiting: 5 })} />)
  const link = screen.getByRole('link', { name: 'Hôm nay' })
  expect(link.getAttribute('href')).toBe('/app/today')
  expect(link.querySelector('.rail-badge')).toBeNull()
  expect(link.getAttribute('data-tip')).toBe('Hôm nay')
  expect(screen.getByRole('link', { name: 'Chờ bạn, 5 việc chờ' }).querySelector('.rail-badge')?.textContent).toBe('5')
})

test('7A dải icon: thành viên không có Quản trị; không có kênh thì không có Hội thoại khách; 0 việc thì không có số', () => {
  const { rerender } = render(<NavRail {...props({ role: 'member', inbox: null })} />)
  expect(screen.queryByRole('link', { name: 'Quản trị' })).toBeNull()
  expect(screen.queryByRole('link', { name: /Hội thoại khách/ })).toBeNull()
  rerender(<NavRail {...props({ inbox: { needs: 0 }, area: 'inbox' })} />)
  const inbox = screen.getByRole('link', { name: 'Hội thoại khách' })
  expect(inbox.getAttribute('aria-current')).toBe('page')
  expect(inbox.querySelector('.rail-badge')).toBeNull()
})

test('GĐ 7 P1 dải icon: Lịch việc, Memory, Skills và Kết nối là liên kết tới trang riêng; Cài đặt mở hộp Cài đặt', async () => {
  const p = props()
  render(<NavRail {...p} />)
  const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' })
  expect(within(nav).getByRole('link', { name: 'Lịch việc tự động' }).getAttribute('href')).toBe('/app/routines')
  expect(within(nav).getByRole('link', { name: 'Memory' }).getAttribute('href')).toBe('/app/memory')
  expect(within(nav).getByRole('link', { name: 'Skills và Kết nối' }).getAttribute('href')).toBe('/app/skills')
  await userEvent.click(within(nav).getByRole('link', { name: 'Memory' }))
  expect(location.pathname).toBe('/app/memory')
  await userEvent.click(within(nav).getByRole('button', { name: 'Cài đặt' }))
  expect(p.onSettings.mock.calls.map((c) => c[0])).toEqual(['account'])
  await userEvent.click(within(nav).getByRole('link', { name: /Hội thoại khách/ }))
  expect(location.pathname).toBe('/app/inbox')
})

test('GĐ 7 P1 dải icon: ở trang nào thì chỉ mục đó có aria-current; bấm lại không đổi trang; Quản trị là toà nhà, khác khiên', async () => {
  for (const [area, name] of [['today', 'Hôm nay'], ['routines', 'Lịch việc tự động'], ['memory', 'Memory'], ['kb', 'Kho kiến thức'], ['apps', 'Trang App'], ['skills', 'Skills và Kết nối']] as const) {
    history.replaceState(null, '', '/app/x/giu-nguyen')
    const { unmount } = render(<NavRail {...props({ area })} />)
    const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' })
    expect([...nav.querySelectorAll('[aria-current="page"]')].map((e) => e.getAttribute('aria-label'))).toEqual([name])
    await userEvent.click(within(nav).getByRole('link', { name }))
    expect(location.pathname).toBe('/app/x/giu-nguyen')
    unmount()
  }
  render(<NavRail {...props()} />)
  expect(screen.getByRole('link', { name: 'Quản trị' }).querySelector('svg')!.classList.contains('lucide-building-2')).toBe(true)
})

test('7A tooltip: hiện tên mục sau 400ms khi rê chuột, ẩn khi rời', () => {
  vi.useFakeTimers()
  render(<><NavRail {...props()} /><TipLayer /></>)
  const btn = screen.getByRole('link', { name: 'Memory' })
  fireEvent.mouseOver(btn)
  act(() => { vi.advanceTimersByTime(TIP_DELAY - 1) })
  expect(screen.queryByRole('tooltip')).toBeNull()
  act(() => { vi.advanceTimersByTime(1) })
  expect(screen.getByRole('tooltip').textContent).toBe('Memory')
  fireEvent.mouseOut(btn)
  expect(screen.queryByRole('tooltip')).toBeNull()
})

test('7A tooltip: đổi cỡ cửa sổ hay bấm thì tắt; phần tử bị gỡ trước 400ms thì không hiện', () => {
  vi.useFakeTimers()
  const { rerender } = render(<><NavRail {...props()} /><TipLayer /></>)
  fireEvent.mouseOver(screen.getByRole('link', { name: 'Memory' }))
  act(() => { vi.advanceTimersByTime(TIP_DELAY) })
  expect(screen.getByRole('tooltip')).toBeTruthy()
  act(() => { window.dispatchEvent(new Event('resize')) })
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.mouseOver(screen.getByRole('link', { name: 'Memory' }))
  act(() => { vi.advanceTimersByTime(TIP_DELAY) })
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.mouseOver(screen.getByRole('link', { name: 'Skills và Kết nối' }))
  rerender(<TipLayer />)
  act(() => { vi.advanceTimersByTime(TIP_DELAY) })
  expect(screen.queryByRole('tooltip')).toBeNull()
})

test('minor 3: avatar tài khoản trên dải có tooltip Tài khoản', () => {
  render(<NavRail {...props()} />)
  expect(screen.getByRole('button', { name: 'Tài khoản Minh Anh' }).getAttribute('data-tip')).toBe('Tài khoản')
})

test('minor 4: tooltip tắt bằng Esc; chạm (touch) không hiện tooltip', () => {
  vi.useFakeTimers()
  render(<><NavRail {...props()} /><TipLayer /></>)
  const btn = screen.getByRole('link', { name: 'Memory' })
  fireEvent.mouseOver(btn)
  act(() => { vi.advanceTimersByTime(TIP_DELAY) })
  expect(screen.getByRole('tooltip')).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  const other = screen.getByRole('link', { name: 'Skills và Kết nối' })
  fireEvent.pointerDown(other, { pointerType: 'touch' })
  fireEvent.mouseOver(other)
  fireEvent.focusIn(other)
  act(() => { vi.advanceTimersByTime(TIP_DELAY * 2) })
  expect(screen.queryByRole('tooltip')).toBeNull()
  // Chuột thật quay lại thì tooltip hiện như thường.
  fireEvent.pointerMove(btn, { pointerType: 'mouse' })
  fireEvent.mouseOver(btn)
  act(() => { vi.advanceTimersByTime(TIP_DELAY) })
  expect(screen.getByRole('tooltip').textContent).toBe('Memory')
})

test('7A tooltip: Esc khi tooltip đang hiện thì chặn mặc định (ngăn nổi không đóng cùng lượt); không có tooltip thì để Esc đi tiếp', () => {
  vi.useFakeTimers()
  render(<><NavRail {...props()} /><TipLayer /></>)
  fireEvent.mouseOver(screen.getByRole('link', { name: 'Memory' }))
  act(() => { vi.advanceTimersByTime(TIP_DELAY) })
  const shown = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { document.body.dispatchEvent(shown) })
  expect(shown.defaultPrevented).toBe(true)
  expect(screen.queryByRole('tooltip')).toBeNull()
  const idle = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  act(() => { document.body.dispatchEvent(idle) })
  expect(idle.defaultPrevented).toBe(false)
})

test('GĐ 7 P1 thanh dưới: đang ở Lịch việc bấm Lịch việc, đang ở Memory chọn Memory trong Thêm thì không thêm mục lịch sử; khu khác vẫn đổi trang', async () => {
  history.replaceState(null, '', '/app/routines')
  const len = history.length
  const { rerender } = render(<BottomBar {...props({ area: 'routines', inbox: null })} />)
  const bar = screen.getByRole('navigation', { name: 'Điều hướng chính' })
  await userEvent.click(within(bar).getByRole('link', { name: 'Lịch việc' }))
  expect(history.length).toBe(len)
  history.replaceState(null, '', '/app/memory')
  rerender(<BottomBar {...props({ area: 'memory', inbox: null })} />)
  await userEvent.click(within(bar).getByRole('button', { name: 'Thêm' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Thêm' })).getByRole('button', { name: 'Memory' }))
  expect(history.length).toBe(len)
  expect(location.pathname).toBe('/app/memory')
  await userEvent.click(within(bar).getByRole('link', { name: 'Lịch việc' }))
  expect(location.pathname).toBe('/app/routines')
  expect(history.length).toBe(len + 1)
})

test('Vịnh thanh dưới: đúng 5 mục; có kênh khách thì Khách lấy chỗ Lịch việc, Lịch việc vào Thêm', async () => {
  const names = () => [...screen.getByRole('navigation', { name: 'Điều hướng chính' }).children].map((e) => e.textContent)
  const { rerender } = render(<BottomBar {...props({ inbox: null })} />)
  expect(names()).toEqual(['Bot', 'Hôm nay', 'Chờ bạn', 'Lịch việc', 'Thêm'])
  rerender(<BottomBar {...props({ inbox: { needs: 0 } })} />)
  expect(names()).toEqual(['Bot', 'Hôm nay', 'Chờ bạn', 'Khách', 'Thêm'])
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  expect(within(screen.getByRole('dialog', { name: 'Thêm' })).getByRole('button', { name: 'Lịch việc' })).toBeTruthy()
})
