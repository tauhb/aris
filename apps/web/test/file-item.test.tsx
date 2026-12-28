// Việc 4: thẻ tệp trong chat (xoá, đã xoá, khôi phục) và thùng rác trong hộp "Tệp của <bot>".
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import type { Message } from '@aris/contracts'
import { afterEach, expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { BotFiles } from '../src/shell/BotFiles.tsx'
import { FileStates } from '../src/shell/FileItem.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(() => { vi.unstubAllGlobals() })

type Row = { state: 'ok' | 'trashed' | 'gone'; canDelete: boolean; canRestore: boolean }
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
let seq = 0
const file = (id: string, name: string, mime: string) =>
  ({ id, seq: ++seq, role: 'bot', runId: 'r1', createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null, blocks: [{ type: 'file', fileId: `f-${id}`, name, mime, size: 2048 }] }) as unknown as Message

/** Máy chủ giả: DELETE và restore đổi trạng thái như thật. */
function setup(rows: Record<string, Row>, ui: (f: ReturnType<typeof fakeRpc>) => ReactNode, files: unknown[] = [], trash: unknown[] = []) {
  const f = fakeRpc({ files, trash, fileStates: rows } as never)
  const hit = vi.fn(async (url: string, o: RequestInit) => {
    const [, id, restore] = /^\/api\/files\/([^/]+)(\/restore)?$/.exec(url)!
    const r = rows[id!]
    if (r) rows[id!] = restore ? { state: 'ok', canDelete: true, canRestore: false } : { state: 'trashed', canDelete: false, canRestore: true }
    return new Response('{"ok":true}', { status: o.method === (restore ? 'POST' : 'DELETE') ? 200 : 405 })
  })
  vi.stubGlobal('fetch', hit)
  const view = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui(f)}</RpcContext.Provider></QueryClientProvider>)
  return { ...view, f, hit }
}
const chat = (messages: Message[]) => () => <FileStates messages={messages}><Transcript botName="Tín" botMascot="tin" state={{ ...emptyThread, loaded: true, messages }} /></FileStates>

test('thẻ tệp: nút thùng rác chỉ khi được xoá; xoá xong thành "Tệp đã xoá · Khôi phục", khôi phục lại được', async () => {
  const { container, f, hit } = setup({ 'f-a': { state: 'ok', canDelete: true, canRestore: false }, 'f-b': { state: 'ok', canDelete: false, canRestore: false }, 'f-c': { state: 'trashed', canDelete: false, canRestore: false }, 'f-d': { state: 'gone', canDelete: false, canRestore: false } },
    chat([file('a', 'a.pdf', 'application/pdf'), file('b', 'b.pdf', 'application/pdf'), file('c', 'c.pdf', 'application/pdf'), file('d', 'd.mp3', 'audio/mpeg')]))
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá a.pdf' }))
  expect(screen.queryByRole('button', { name: 'Xoá b.pdf' })).toBeNull()
  expect(container.querySelector('#msg-c')!.textContent).toContain('Tệp đã xoá')
  expect(screen.queryByRole('button', { name: 'Khôi phục c.pdf' })).toBeNull()
  expect(container.querySelector('#msg-d')!.textContent).toContain('Tệp không còn')
  const back = await screen.findByRole('button', { name: 'Khôi phục a.pdf' })
  expect(container.querySelector('#msg-a')!.textContent).toContain('Tệp đã xoá · Khôi phục')
  expect(container.querySelector('#msg-a a')).toBeNull()
  await userEvent.click(back)
  expect(await screen.findByRole('button', { name: 'Xoá a.pdf' })).toBeTruthy()
  expect(hit.mock.calls.map(([u, o]) => `${o.method} ${u}`)).toEqual(['DELETE /api/files/f-a', 'POST /api/files/f-a/restore'])
  // Một lần hỏi cho cả khung chat.
  expect(f.calls.filter(([n]) => n === 'files.states')[0]![1]).toEqual({ ids: ['f-a', 'f-b', 'f-c', 'f-d'] })
})

test('bộ tệp Office cùng hành vi; xoá bị từ chối thì hiện lý do, thẻ giữ nguyên', async () => {
  const { hit } = setup({ 'f-w': { state: 'ok', canDelete: true, canRestore: false } }, chat([file('w', 'hop-dong.docx', DOCX)]))
  hit.mockImplementationOnce(async () => new Response('{"message":"Tệp đang nằm trong tin chờ gửi, thử lại sau"}', { status: 409 }))
  const del = await screen.findByRole('button', { name: 'Xoá hop-dong.docx' })
  await userEvent.click(del)
  expect((await screen.findByRole('alert')).textContent).toBe('Tệp đang nằm trong tin chờ gửi, thử lại sau')
  expect(screen.getByRole('link', { name: 'Tải hop-dong.docx' })).toBeTruthy()
  await userEvent.click(del)
  expect(await screen.findByRole('button', { name: 'Khôi phục hop-dong.docx' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Tải hop-dong.docx' })).toBeNull()
})

test('hộp tệp: "Xem tất cả" có cả khi hết tệp; thùng rác ghi chú giữ 30 ngày và khôi phục được', async () => {
  const trash = [{ id: 't1', name: 'cu.pdf', mime: 'application/pdf', size: 2048, createdAt: new Date(), deletedAt: new Date() }]
  const { hit } = setup({}, () => <BotFiles bot={{ id: 'b1', name: 'Aris', mascot: 'tron' }} />, [], trash)
  await userEvent.click(await screen.findByRole('button', { name: 'Xem tất cả' }))
  const box = await screen.findByRole('dialog', { name: 'Tệp của Aris' })
  expect(within(box).getByRole('button', { name: 'Tệp đã gửi' }).getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(within(box).getByRole('button', { name: 'Thùng rác' }))
  expect(within(box).getByText('Giữ 30 ngày. Bản bot đã chép vào máy của nó không bị xoá.')).toBeTruthy()
  await userEvent.click(await within(box).findByRole('button', { name: 'Khôi phục cu.pdf' }))
  await waitFor(() => expect(hit).toHaveBeenCalledWith('/api/files/t1/restore', expect.objectContaining({ method: 'POST' })))
})

test('sau khi xoá hay khôi phục, tiêu điểm ở lại nút thay thế (thẻ) và nút kế tiếp (thùng rác)', async () => {
  setup({ 'f-a': { state: 'ok', canDelete: true, canRestore: false } }, chat([file('a', 'a.pdf', 'application/pdf')]))
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá a.pdf' }))
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Khôi phục a.pdf'))
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Xoá a.pdf'))
})

test('thùng rác: khôi phục xong tiêu điểm sang tệp kế, hết tệp thì về nút Thùng rác', async () => {
  const row = (id: string, name: string) => ({ id, name, mime: 'application/pdf', size: 1, createdAt: new Date(), deletedAt: new Date() })
  const trash = [row('t1', 'mot.pdf'), row('t2', 'hai.pdf')]
  const { hit } = setup({}, () => <BotFiles bot={{ id: 'b1', name: 'Aris', mascot: 'tron' }} />, [], trash)
  hit.mockImplementation(async (url: string) => { trash.splice(trash.findIndex((f) => url.includes(f.id)), 1); return new Response('{}') })
  await userEvent.click(await screen.findByRole('button', { name: 'Xem tất cả' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thùng rác' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Khôi phục mot.pdf' }))
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Khôi phục hai.pdf'))
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Thùng rác'))
})
