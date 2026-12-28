import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { pageListScreen, parseRoute, tablePath, tablesPath, useRoute } from '../src/lib/route.ts'

test('tablesPath và tablePath', () => {
  expect(tablesPath()).toBe('/app/tables')
  expect(tablePath('tb1')).toBe('/app/tables/tb1')
  expect(tablePath('tb1', 'v2')).toBe('/app/tables/tb1/v2')
  expect(tablePath('tb1', 'v2', 'r9')).toBe('/app/tables/tb1/v2?row=r9')
  expect(tablePath('tb1', null, 'r9')).toBe('/app/tables/tb1?row=r9')
})

test('parseRoute: danh sách bảng, một bảng, dạng xem, dòng', () => {
  expect(parseRoute('/app/tables')).toEqual({ name: 'app', botId: null, page: { kind: 'tables' } })
  expect(parseRoute('/app/tables/')).toEqual({ name: 'app', botId: null, page: { kind: 'tables' } })
  expect(parseRoute('/app/tables/tb1')).toEqual({ name: 'app', botId: null, page: { kind: 'table', tableId: 'tb1', viewId: null, rowId: null } })
  expect(parseRoute('/app/tables/tb1/v2')).toEqual({ name: 'app', botId: null, page: { kind: 'table', tableId: 'tb1', viewId: 'v2', rowId: null } })
  expect(parseRoute('/app/tables/tb1/v2?row=r9')).toEqual({ name: 'app', botId: null, page: { kind: 'table', tableId: 'tb1', viewId: 'v2', rowId: 'r9' } })
  expect(parseRoute('/app/tables/tb1?row=r9')).toEqual({ name: 'app', botId: null, page: { kind: 'table', tableId: 'tb1', viewId: null, rowId: 'r9' } })
  expect(parseRoute('/app/tables/tb1/v2/la')).toEqual({ name: 'app', botId: null, page: { kind: 'tables' } })
})

test('pageListScreen: danh sách bảng là màn danh sách, một bảng thì không', () => {
  expect(pageListScreen({ kind: 'tables' })).toBe(true)
  expect(pageListScreen({ kind: 'table', tableId: 'tb1', viewId: null, rowId: null })).toBe(false)
})

test('useRoute: chỉ /app/tables/* nhận location.search', () => {
  const Probe = () => { const r = useRoute(); return <span data-testid="r">{JSON.stringify(r)}</span> }
  history.replaceState(null, '', '/app/tables/t1?row=r1')
  const { unmount } = render(<Probe />)
  expect(JSON.parse(screen.getByTestId('r').textContent!).page).toEqual({ kind: 'table', tableId: 't1', viewId: null, rowId: 'r1' })
  unmount()
  history.replaceState(null, '', '/app/app-pages/x?dong=1')
  render(<Probe />)
  expect(JSON.parse(screen.getByTestId('r').textContent!).page).toEqual({ kind: 'app', pageId: 'x', tab: 'versions' })
  history.replaceState(null, '', '/')
})
