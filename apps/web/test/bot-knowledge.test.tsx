import { screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { BotKnowledge } from '../src/shell/BotKnowledge.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const cols = [
  { id: 'k1', scope: 'space' as const, spaceId: 's1', name: 'Sổ tay nhân sự', description: '', forGuests: false, showSourcesToGuests: false, orgScope: null, sources: 14, chunks: 1, processing: 0, errors: 0, required: false, pages: 0, bots: [], updatedAt: new Date(), canEdit: true, canArchive: true },
  { id: 'k3', scope: 'org' as const, spaceId: null, name: 'Quy chế công ty', description: '', forGuests: false, showSourcesToGuests: false, orgScope: { all: true, spaceIds: [], departmentIds: [] }, sources: 3, chunks: 1, processing: 0, errors: 0, required: false, pages: 0, bots: [], updatedAt: new Date(), canEdit: false, canArchive: false },
]
const bot = { id: 'b1', spaceId: 's1', name: 'Lan', canManage: true, engine: 'dsh' } as never

test('chưa có bộ: công tắc tắt và mờ; chọn bộ thì bật được, gọi bots.kb.set', async () => {
  const f = mountWith(fakeRpc({ kbCollections: cols }), <BotKnowledge bot={bot} />)
  const sw = await screen.findByRole('switch', { name: /Chỉ trả lời theo tài liệu/ })
  expect((sw as HTMLInputElement).disabled).toBe(true)
  expect(screen.getByText('Chọn ít nhất một bộ tài liệu để bật.')).toBeTruthy()
  await userEvent.click(screen.getByLabelText(/Sổ tay nhân sự/))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.kb.set', { botId: 'b1', collectionIds: ['k1'] }]))
  await waitFor(() => expect((screen.getByRole('switch', { name: /Chỉ trả lời theo tài liệu/ }) as HTMLInputElement).disabled).toBe(false))
  await userEvent.click(screen.getByRole('switch', { name: /Chỉ trả lời theo tài liệu/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.kb.set', { botId: 'b1', docsOnly: true }]))
  expect(screen.getByText(/Không đọc, không ghi memory/)).toBeTruthy()
})

test('bộ công ty nằm ở nhóm riêng', async () => {
  mountWith(fakeRpc({ kbCollections: cols }), <BotKnowledge bot={bot} />)
  expect(await screen.findByRole('group', { name: 'Của công ty (trong phạm vi của anh)' })).toBeTruthy()
})

test('không quản lý được bot: chỉ đọc theo kb.list, không gọi bots.kb.get, không có công tắc', async () => {
  const ro = { id: 'b1', spaceId: 's1', name: 'Lan', canManage: false, engine: 'dsh' } as never
  const used = cols.map((c) => (c.id === 'k1' ? { ...c, bots: [{ id: 'b1', name: 'Lan' }] } : c))
  const f = mountWith(fakeRpc({ kbCollections: used }), <BotKnowledge bot={ro} />)
  const box = await screen.findByLabelText(/Sổ tay nhân sự/) as HTMLInputElement
  expect(box.checked).toBe(true)
  expect(box.disabled).toBe(true)
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.getByText(/Chỉ người quản lý bot mới đổi được/)).toBeTruthy()
  expect(f.calls.some(([n]) => n === 'bots.kb.get')).toBe(false)
})

test('bots.kb.set lỗi: hiện câu lỗi tiếng Việt của máy chủ', async () => {
  const f = fakeRpc({ kbCollections: cols })
  f.rpc.bots.kb.set = (async () => { throw Object.assign(new Error('Có bộ tài liệu anh không dùng được cho bot này'), { code: 'FORBIDDEN' }) }) as never
  mountWith(f, <BotKnowledge bot={bot} />)
  await userEvent.click(await screen.findByLabelText(/Quy chế công ty/))
  expect((await screen.findByRole('alert')).textContent).toBe('Có bộ tài liệu anh không dùng được cho bot này')
})

test('bỏ bộ cuối khi đang bật chế độ: báo đã tắt "Chỉ trả lời theo tài liệu"', async () => {
  mountWith(fakeRpc({ kbCollections: cols, botKb: { b1: { collectionIds: ['k1'], docsOnly: true } } }), <BotKnowledge bot={bot} />)
  await userEvent.click(await screen.findByLabelText(/Sổ tay nhân sự/))
  expect((await screen.findByRole('status')).textContent).toMatch(/đã tắt "Chỉ trả lời theo tài liệu"/)
})

test('bật chế độ bị từ chối (BAD_REQUEST): hiện câu của máy chủ', async () => {
  const f = fakeRpc({ kbCollections: cols, botKb: { b1: { collectionIds: ['k1'], docsOnly: false } } })
  f.rpc.bots.kb.set = (async () => { throw Object.assign(new Error('Chọn ít nhất một bộ tài liệu để bật'), { code: 'BAD_REQUEST' }) }) as never
  mountWith(f, <BotKnowledge bot={bot} />)
  const sw = await screen.findByRole('switch', { name: /Chỉ trả lời theo tài liệu/ })
  await waitFor(() => expect((sw as HTMLInputElement).disabled).toBe(false))
  await userEvent.click(sw)
  expect((await screen.findByRole('alert')).textContent).toBe('Chọn ít nhất một bộ tài liệu để bật')
})

test('NC6b: bộ bắt buộc đã tích, khoá, ghi "Bắt buộc (công ty)"; công tắc docs-only bật được', async () => {
  const f = mountWith(fakeRpc({ kbCollections: cols, botKb: { b1: { collectionIds: [], docsOnly: false, required: ['k3'] } } }), <BotKnowledge bot={bot} />)
  const box = await screen.findByLabelText(/Quy chế công ty/) as HTMLInputElement
  expect(box.checked).toBe(true)
  expect(box.disabled).toBe(true)
  expect(screen.getByText('Bắt buộc (công ty)')).toBeTruthy()
  expect(screen.getByText(/Muốn bỏ, nhờ admin công ty/)).toBeTruthy()
  const sw = await screen.findByRole('switch', { name: /Chỉ trả lời theo tài liệu/ }) as HTMLInputElement
  expect(sw.disabled).toBe(false)
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls).toContainEqual(['bots.kb.set', { botId: 'b1', docsOnly: true }]))
  // chọn thêm một bộ khác: không gửi id bắt buộc, và dòng bắt buộc vẫn khoá
  await userEvent.click(screen.getByLabelText(/Sổ tay nhân sự/))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.kb.set', { botId: 'b1', collectionIds: ['k1'] }]))
  expect((screen.getByLabelText(/Quy chế công ty/) as HTMLInputElement).checked).toBe(true)
})

test('NC6b: người chỉ đọc thấy bộ bắt buộc theo cờ required của kb.list', async () => {
  const ro = { id: 'b1', spaceId: 's1', name: 'Lan', canManage: false, engine: 'dsh' } as never
  mountWith(fakeRpc({ kbCollections: cols.map((c) => (c.id === 'k3' ? { ...c, required: true } : c)) }), <BotKnowledge bot={ro} />)
  const box = await screen.findByLabelText(/Quy chế công ty/) as HTMLInputElement
  expect(box.checked).toBe(true)
  expect(screen.getByText('Bắt buộc (công ty)')).toBeTruthy()
})
