import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { DeleteBot } from '../src/shell/DeleteBot.tsx'
import { DuplicateBot } from '../src/shell/DuplicateBot.tsx'
import { ImportBot } from '../src/shell/ImportBot.tsx'
import { NewGroup } from '../src/shell/NewGroup.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const never = () => new Promise<never>(() => {})
const bin = { id: 'b2', name: 'Bin', mascot: 'lam' }
const overlay = () => document.querySelector('.ng-overlay, .settings-overlay')!

/** Nút mở hộp ở ngoài, để soi focus trả về khi đóng. */
function Opener({ dialog }: { dialog: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return <><button type="button" onClick={() => setOpen(true)}>Mở hộp</button>{open && dialog(() => setOpen(false))}</>
}
function mountOpener(f: ReturnType<typeof fakeRpc>, dialog: (close: () => void) => ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Opener dialog={dialog} /></RpcContext.Provider></QueryClientProvider>)
}

test('Nhân bản: Tab đi vòng trong hộp, Shift+Tab từ đầu về cuối', async () => {
  mountWith(fakeRpc({ copyInfo: { copyName: 'Bin (bản sao)', notes: 0, skills: 0, routines: 0 } }), <DuplicateBot bot={bin} onClose={() => {}} onDone={() => {}} />)
  await screen.findByDisplayValue('Bin (bản sao)')
  const go = screen.getByRole('button', { name: 'Nhân bản' })
  go.focus()
  await userEvent.tab()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Đóng' }))
  await userEvent.tab({ shift: true })
  expect(document.activeElement).toBe(go)
})

test('Nhân bản: đóng hộp trả focus về nút đã mở', async () => {
  mountOpener(fakeRpc(), (close) => <DuplicateBot bot={bin} onClose={close} onDone={() => {}} />)
  const open = screen.getByRole('button', { name: 'Mở hộp' })
  await userEvent.click(open)
  await screen.findByRole('dialog', { name: 'Nhân bản Bin' })
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(open)
})

test('Nhân bản: đang gửi thì Esc và bấm nền không đóng hộp', async () => {
  const f = fakeRpc({ copyInfo: { copyName: 'Bin (bản sao)', notes: 0, skills: 0, routines: 0 } })
  f.rpc.bots.duplicate = never as never
  const close = vi.fn()
  mountWith(f, <DuplicateBot bot={bin} onClose={close} onDone={() => {}} />)
  await screen.findByDisplayValue('Bin (bản sao)')
  await userEvent.click(screen.getByRole('button', { name: 'Nhân bản' }))
  await userEvent.keyboard('{Escape}')
  fireEvent.pointerDown(overlay())
  expect(close).not.toHaveBeenCalled()
})

test('Xoá: Esc đóng khi rảnh; Tab đi vòng; đóng trả focus về nút đã mở', async () => {
  mountOpener(fakeRpc(), (close) => <DeleteBot bot={{ ...bin, spaceName: 'Kế toán' }} onClose={close} onDeleted={() => {}} onArchive={() => {}} />)
  const open = screen.getByRole('button', { name: 'Mở hộp' })
  await userEvent.click(open)
  const del = await screen.findByRole('button', { name: 'Xoá Bin' })
  await waitFor(() => expect((del as HTMLButtonElement).disabled).toBe(false))
  del.focus()
  await userEvent.tab()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Lưu trữ' }))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(document.activeElement).toBe(open)
})

test('Xoá: đang xoá thì Esc không đóng, Huỷ và Lưu trữ mờ', async () => {
  const f = fakeRpc()
  f.rpc.bots.remove = never as never
  const close = vi.fn()
  mountWith(f, <DeleteBot bot={{ ...bin, spaceName: 'Kế toán' }} onClose={close} onDeleted={() => {}} onArchive={() => {}} />)
  const del = await screen.findByRole('button', { name: 'Xoá Bin' })
  await waitFor(() => expect((del as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(del)
  await waitFor(() => expect((screen.getByRole('button', { name: 'Huỷ' }) as HTMLButtonElement).disabled).toBe(true))
  expect((screen.getByRole('button', { name: 'Lưu trữ' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.keyboard('{Escape}')
  expect(close).not.toHaveBeenCalled()
})

test('Nhập bot: đang xem trước thì Esc và bấm nền không đóng hộp', async () => {
  const f = fakeRpc()
  f.rpc.bots.importPreview = never as never
  const close = vi.fn()
  mountWith(f, <ImportBot spaces={[{ id: 's1', name: 'Kế toán' }]} defaultSpaceId="s1" onClose={close} onDone={() => {}} />)
  const text = JSON.stringify({ format: 'aris.bot', version: 1, exportedAt: '2026-11-05T10:00:00.000Z',
    bot: { name: 'Tín', mascot: 'aris', description: '', instructions: '', thinking: null, approvalMode: 'ask', disabledTools: [] }, models: [], skills: [], routines: [], memory: [] })
  await userEvent.upload(screen.getByLabelText('Chọn tệp bot'), new File([text], 'tin.aris.json', { type: 'application/json' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Tiếp' }))
  await userEvent.keyboard('{Escape}')
  fireEvent.pointerDown(overlay())
  expect(close).not.toHaveBeenCalled()
})

test('Nhóm mới: đang tạo thì Esc không đóng; Tab đi vòng', async () => {
  const close = vi.fn()
  const bots = fakeRpc().data.bots.map((b) => ({ ...b, spaceId: 's1' }))
  render(<NewGroup spaces={[{ id: 's1', name: 'Kế toán' }]} defaultSpaceId="s1" bots={bots as never} onCreate={never} onClose={close} />)
  await userEvent.type(screen.getByLabelText('Tên nhóm'), 'Báo cáo')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Aris' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Lan' }))
  const go = screen.getByRole('button', { name: 'Tạo nhóm' })
  go.focus()
  await userEvent.tab()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Đóng' }))
  await userEvent.click(go)
  await userEvent.keyboard('{Escape}')
  fireEvent.pointerDown(overlay())
  expect(close).not.toHaveBeenCalled()
})
