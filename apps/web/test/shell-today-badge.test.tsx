import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { ADMIN_DATA } from './admin-helpers.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'

afterEach(() => { cleanup(); act(() => {}); resetWidth(); history.replaceState(null, '', '/'); localStorage.clear(); delete document.documentElement.dataset.theme })

test('mục Hôm nay không có số đếm: thanh bên không gọi today.badge hay today.overview', async () => {
  setWidth(1440)
  history.replaceState(null, '', '/app')
  const f = fakeRpc({ role: 'owner', admin: ADMIN_DATA, todayBadge: 4 })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Shell botId={null} /></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByRole('link', { name: 'Hôm nay' })).toBeTruthy()
  await waitFor(() => expect(f.calls.some(([n]) => n === 'waiting.count')).toBe(true))
  expect(f.calls.some(([n]) => n === 'today.badge')).toBe(false)
  expect(f.calls.some(([n]) => n === 'today.overview')).toBe(false)
})
