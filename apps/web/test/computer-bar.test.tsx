import { readFileSync } from 'node:fs'
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { Replay } from '../src/computer/Replay.tsx'
import { Viewer } from '../src/computer/Viewer.tsx'
import { RpcContext } from '../src/lib/rpc.ts'
import { fakeRpc } from './fake-rpc.ts'

// noVNC không chạy được trong jsdom.
vi.mock('../src/computer/rfb.ts', () => ({ RFB: class {} }))

const wrap = (f: ReturnType<typeof fakeRpc>, ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)

function mount(status: Record<string, unknown>, computer: Record<string, unknown> = {}) {
  const f = fakeRpc()
  Object.assign(f.rpc.computer, {
    status: async () => ({ online: true, external: false, canControl: true, computerId: 'c1', lease: null, teach: null, ...status }),
    session: () => new Promise(() => {}),
    restart: async () => { throw new Error('Không đánh thức được máy.') },
    ...computer,
  })
  wrap(f, <Viewer botId="b1" botName="Aris" mascot="tron" />)
}

test('đánh thức hỏng: lỗi hiện một lần, ngoài nhật ký bên (ẩn ở ≤820px)', async () => {
  mount({ online: false })
  await userEvent.click(await screen.findByRole('button', { name: 'Đánh thức' }))
  const alerts = await screen.findAllByRole('alert')
  expect(alerts.map((a) => a.textContent)).toEqual(['Không đánh thức được máy.'])
  expect(alerts[0]!.closest('.pc-log')).toBeNull()
})

const failTake = async () => { throw new Error('Không điều khiển được máy.') }
const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }))

test('lỗi cũ mất khi thao tác bấm sau chạy được', async () => {
  mount({ online: false }, { take: failTake, restart: async () => ({ ok: true }) })
  await press('Điều khiển')
  await screen.findByRole('alert')
  await press('Đánh thức')
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})

test('hai thao tác cùng lỗi: hiện lỗi của thao tác bấm sau cùng', async () => {
  mount({ online: false }, { take: failTake })
  await press('Điều khiển')
  await screen.findByText('Không điều khiển được máy.')
  await press('Đánh thức')
  expect((await screen.findByText('Không đánh thức được máy.')).getAttribute('role')).toBe('alert')
  expect(screen.queryByText('Không điều khiển được máy.')).toBeNull()
})

test('trang Xem lại: nút dạy mang class để ẩn ở ≤820px', () => {
  wrap(fakeRpc(), <Replay botId="b1" botName="Aris" mascot="tron" />)
  expect(screen.getByRole('button', { name: 'Dạy thành việc mẫu' }).classList.contains('pc-bar-teach')).toBe(true)
})

test('chỉ nút Dạy việc mang class để ẩn ở ≤820px', async () => {
  mount({})
  expect((await screen.findByRole('button', { name: 'Dạy việc' })).classList.contains('pc-bar-teach')).toBe(true)
  for (const name of ['Chỉ tay', 'Xem lại', 'Điều khiển']) expect(screen.getByRole('button', { name }).classList.contains('pc-bar-teach')).toBe(false)
})

test('≤820px: chỉ ẩn Dạy việc, thanh được xuống hàng, tên bot và nút trả máy cắt gọn', () => {
  const css = readFileSync('src/styles/computer.css', 'utf8')
  const from = css.indexOf('@media (max-width: 820px)')
  const narrow = css.slice(from, css.indexOf('\n}', from))
  expect(narrow).toMatch(/\.pc-bar-end \.pc-bar-teach \{ display: none; \}/)
  expect(narrow).not.toContain('.ghost:not([aria-pressed])')
  expect(narrow).toMatch(/\.pc-bar \{[^}]*flex-wrap: wrap;/)
  expect(narrow).toMatch(/\.pc-bar h1 \{[^}]*text-overflow: ellipsis;/)
  expect(narrow).toMatch(/\.pc-lease-btn \{[^}]*text-overflow: ellipsis;/)
})
