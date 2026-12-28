import { act, cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { useRoute } from '../src/lib/route.ts'
import { closePalette } from '../src/lib/palette.ts'
import { ADMIN_DATA } from './admin-helpers.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'

afterEach(() => { cleanup(); act(() => closePalette()); resetWidth(); history.replaceState(null, '', '/'); localStorage.clear() })

function Routed() {
  const r = useRoute()
  return <Shell botId={r.name === 'app' ? r.botId : null} groupId={r.name === 'app' ? r.groupId : undefined} inbox={r.name === 'app' ? r.inbox : undefined} admin={r.name === 'admin' ? r.section : undefined} page={r.name === 'app' ? r.page : undefined} />
}
function mountRouted(path: string, w: number, over: Partial<FakeData> = {}) {
  setWidth(w)
  history.replaceState(null, '', path)
  const f = fakeRpc({ role: 'owner', admin: ADMIN_DATA, inboxSummary: { show: true }, ...over })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Routed /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('390: màn danh sách Bot, Lịch việc, Memory, Hội thoại khách có nút Tìm nhanh ở tiêu đề; bấm mở bảng toàn màn có Quay lại', async () => {
  for (const [path, title] of [['/app', 'Bot'], ['/app/routines', 'Lịch việc'], ['/app/memory', 'Memory'], ['/app/inbox', 'Hội thoại khách']] as const) {
    mountRouted(path, 390)
    const h = await screen.findByRole('heading', { level: 1, name: title })
    const head = h.closest('.list-bar') as HTMLElement
    expect(head, title).toBeTruthy()
    expect(within(head).getByRole('button', { name: 'Tìm nhanh' }).classList.contains('cmdk-open')).toBe(true)
    cleanup()
  }
  mountRouted('/app', 390)
  const h = await screen.findByRole('heading', { level: 1, name: 'Bot' })
  await userEvent.click(within(h.closest('.list-bar') as HTMLElement).getByRole('button', { name: 'Tìm nhanh' }))
  const dlg = await screen.findByRole('dialog', { name: 'Tìm nhanh' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Quay lại' }))
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
})

test('1440: không vẽ nút Tìm nhanh ở tiêu đề (chỉ gợi ý ⌘K trong ô tìm)', async () => {
  mountRouted('/app', 1440)
  await screen.findByRole('searchbox', { name: 'Tìm bot, nhóm…' })
  expect(document.querySelector('.cmdk-open')).toBeNull()
  cleanup()
  mountRouted('/app/inbox', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Hội thoại khách' })
  expect(document.querySelector('.cmdk-open')).toBeNull()
})
