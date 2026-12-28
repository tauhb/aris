import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { BackupCard } from '../src/admin/BackupCard.tsx'
import { RpcContext } from '../src/lib/rpc.ts'
import { fakeRpc } from './fake-rpc.ts'

const show = (backupStatus: unknown) => {
  const { rpc } = fakeRpc({ admin: { backup: backupStatus as never } })
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={rpc}><BackupCard /></RpcContext.Provider></QueryClientProvider>)
}
const ok = { enabled: true, offsite: false, stale: false, lastOk: { at: new Date(), bytes: 5_500_000, destination: 'local' as const }, lastRun: { at: new Date(), ok: true, errorCode: null } }

test('chưa có kho ngoài: lần cuối, dung lượng và cảnh báo thường trực', async () => {
  show(ok)
  expect(await screen.findByText(/Hôm nay/)).toBeTruthy()
  expect(screen.getByText(/5,2 MB/)).toBeTruthy()
  expect(screen.getByText('Bản sao lưu chỉ nằm trên máy này: hỏng ổ đĩa là mất cả.')).toBeTruthy()
})

test('quá hạn và lỗi được nói ra; chưa có bản nào', async () => {
  show({ ...ok, offsite: true, stale: true, lastOk: null, lastRun: { at: new Date(), ok: false, errorCode: 'DUMP_FAILED' } })
  expect(await screen.findByText('Chưa có bản nào')).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('DUMP_FAILED')
  expect(screen.queryByText(/hỏng ổ đĩa/)).toBeNull()
})

test('bản không có dịch vụ sao lưu thì không hiện thẻ', async () => {
  const { container } = show({ ...ok, enabled: false })
  await new Promise((r) => setTimeout(r, 20))
  expect(container.textContent).toBe('')
})
