import { render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { pageListScreen, parseRoute, workflowPath, workflowsPath } from '../src/lib/route.ts'
import { BottomBar } from '../src/shell/BottomBar.tsx'
import { NavRail } from '../src/shell/NavRail.tsx'
import { userEvent } from '@testing-library/user-event'

afterEach(() => { history.replaceState(null, '', '/') })
const props = (o: Record<string, unknown> = {}) => ({
  area: 'bot' as const, arisBotId: 'b1', inbox: null, role: 'owner' as const,
  me: { id: 'u1', name: 'Minh Anh' }, theme: 'light' as const, onToggleTheme: vi.fn(), onSettings: vi.fn(), onSignOut: vi.fn(), ...o,
})

test('workflowsPath và workflowPath', () => {
  expect(workflowsPath()).toBe('/app/workflow')
  expect(workflowPath('w1')).toBe('/app/workflow/w1')
  expect(workflowPath('w1', 'canvas')).toBe('/app/workflow/w1')
  expect(workflowPath('w1', 'runs')).toBe('/app/workflow/w1/runs')
  expect(workflowPath('w1', 'runs', 'r1')).toBe('/app/workflow/w1/runs/r1')
})

test('parseRoute: danh sách, canvas, lịch sử, một lần chạy', () => {
  expect(parseRoute('/app/workflow')).toEqual({ name: 'app', botId: null, page: { kind: 'workflows' } })
  expect(parseRoute('/app/workflow/')).toEqual({ name: 'app', botId: null, page: { kind: 'workflows' } })
  expect(parseRoute('/app/workflow/w1')).toEqual({ name: 'app', botId: null, page: { kind: 'workflow', id: 'w1', tab: 'canvas', runId: null } })
  expect(parseRoute('/app/workflow/w1/runs')).toEqual({ name: 'app', botId: null, page: { kind: 'workflow', id: 'w1', tab: 'runs', runId: null } })
  expect(parseRoute('/app/workflow/w1/runs/r1')).toEqual({ name: 'app', botId: null, page: { kind: 'workflow', id: 'w1', tab: 'runs', runId: 'r1' } })
  expect(parseRoute('/app/workflow/w1/la')).toEqual({ name: 'app', botId: null, page: { kind: 'workflows' } })
  expect(parseRoute('/app/workflow/w1/runs/r1/x')).toEqual({ name: 'app', botId: null, page: { kind: 'workflows' } })
})

test('pageListScreen: danh sách workflow là màn danh sách, một workflow thì không', () => {
  expect(pageListScreen({ kind: 'workflows' })).toBe(true)
  expect(pageListScreen({ kind: 'workflow', id: 'w1', tab: 'canvas', runId: null })).toBe(false)
})

test('NavRail: link Workflow nằm sau Lịch việc tự động, ngay trước Bảng, đúng đường dẫn', () => {
  render(<NavRail {...props()} />)
  const nav = screen.getByRole('navigation', { name: 'Điều hướng chính' })
  const names = [...nav.querySelectorAll('a')].map((a) => a.getAttribute('aria-label'))
  const i = names.indexOf('Workflow')
  expect(i).toBeGreaterThan(names.indexOf('Lịch việc tự động'))
  expect(names[i + 1]).toBe('Bảng')
  const link = within(nav).getByRole('link', { name: 'Workflow' })
  expect(link.getAttribute('href')).toBe('/app/workflow')
  expect(link.getAttribute('data-tip')).toBe('Workflow')
  expect(link.getAttribute('aria-current')).toBeNull()
})

test('NavRail: đang ở khu workflow thì aria-current và bấm lại không đổi trang', async () => {
  history.replaceState(null, '', '/app/workflow/w1')
  render(<NavRail {...props({ area: 'workflows' })} />)
  const link = screen.getByRole('link', { name: 'Workflow' })
  expect(link.getAttribute('aria-current')).toBe('page')
  await userEvent.click(link)
  expect(location.pathname).toBe('/app/workflow/w1')
})

test('BottomBar: Thêm có Workflow, đánh dấu khi ở khu workflow, bấm đi tới danh sách', async () => {
  history.replaceState(null, '', '/app/memory')
  const { rerender } = render(<BottomBar {...props()} />)
  expect(screen.getByRole('button', { name: 'Thêm' }).getAttribute('aria-current')).toBeNull()
  rerender(<BottomBar {...props({ area: 'workflows' })} />)
  expect(screen.getByRole('button', { name: 'Thêm' }).getAttribute('aria-current')).toBe('page')
  rerender(<BottomBar {...props()} />)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Thêm' })).getByRole('button', { name: 'Workflow' }))
  expect(location.pathname).toBe('/app/workflow')
})
