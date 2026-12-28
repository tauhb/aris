import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { desktop, waitingCount, type ArisDesktop } from '../src/lib/desktop.ts'
import { closePalette } from '../src/lib/palette.ts'
import { fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'

afterEach(() => { act(() => closePalette()); resetWidth(); history.replaceState(null, '', '/'); delete (window as { arisDesktop?: unknown }).arisDesktop })
const bots = (extra: Array<Record<string, unknown>>) => {
  const base = fakeRpc().data.bots
  return base.map((b, i) => ({ ...b, ...(extra[i] ?? {}) }))
}
function mount(over: Parameters<typeof fakeRpc>[0] = {}) {
  setWidth(1440)
  history.replaceState(null, '', '/app/b1')
  const f = fakeRpc(over)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId="b1" /></RpcContext.Provider></QueryClientProvider>)
  return { f, qc, view }
}
const waiting = { runId: 'r1', messageId: 'm1', kind: 'tool-approval' as const }
function fakeDesktop(update: ArisDesktop['update'] = null) {
  let cb: (u: ArisDesktop['update']) => void = () => {}
  const d: ArisDesktop = { version: '0.2.0', setBadge: vi.fn(), update, onUpdate: (c) => { cb = c; return () => {} } }
  ;(window as { arisDesktop?: ArisDesktop }).arisDesktop = d
  return { d, emit: (u: ArisDesktop['update']) => act(() => cb(u)) }
}

test('waitingCount cộng ba nguồn', () => { expect(waitingCount({ unread: 2, needs: 1, waitingBots: 3 })).toBe(6) })

test('không có window.arisDesktop: desktop() null, Shell dựng bình thường, không dải', async () => {
  expect(desktop()).toBeNull()
  mount()
  expect(await screen.findByRole('navigation', { name: 'Điều hướng chính' })).toBeTruthy()
  expect(screen.queryByText('Có bản aris desktop mới.')).toBeNull()
})

test('trong app desktop: setBadge theo số việc chờ, đổi thì gọi lại, không đổi không gọi lặp', async () => {
  const { d } = fakeDesktop()
  const { f, qc } = mount({ bots: bots([{ unread: 2, waiting }, { unread: 1 }]) as never, inboxSummary: { show: true, needs: 4 } })
  // unread 3 + needs 4 + 1 bot chờ
  await waitFor(() => expect((d.setBadge as ReturnType<typeof vi.fn>)).toHaveBeenLastCalledWith(8))
  const n = (d.setBadge as ReturnType<typeof vi.fn>).mock.calls.length
  await act(async () => { await qc.invalidateQueries({ queryKey: ['bots'] }) })
  expect((d.setBadge as ReturnType<typeof vi.fn>).mock.calls.length).toBe(n)
  f.data.bots = bots([{ unread: 0, waiting: null }, { unread: 1 }]) as never
  await act(async () => { await qc.invalidateQueries({ queryKey: ['bots'] }) })
  await waitFor(() => expect(d.setBadge).toHaveBeenLastCalledWith(5))
})

test('dải bản mới: có update thì role=status + link Tải về; onUpdate null thì biến mất', async () => {
  const { emit } = fakeDesktop({ version: '0.3.0', url: 'https://x.test/aris.dmg' })
  mount()
  const bar = await screen.findByRole('status')
  expect(bar.textContent).toContain('Có bản aris desktop mới.')
  expect((screen.getByRole('link', { name: 'Tải về' }) as HTMLAnchorElement).getAttribute('href')).toBe('https://x.test/aris.dmg')
  emit(null)
  expect(screen.queryByText('Có bản aris desktop mới.')).toBeNull()
})
