import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { createElement } from 'react'
import { App } from '../src/App.tsx'
import { HelperModelCard } from '../src/admin/HelperModelCard.tsx'
import { PolicyCard } from '../src/admin/PolicyCard.tsx'
import { parseRoute } from '../src/lib/route.ts'
import { TopBar } from '../src/shell/TopBar.tsx'
import { ADMIN_DATA, mountWith } from './admin-helpers.tsx'
import { fakeAuth } from './fake-auth.ts'
import { fakeRpc } from './fake-rpc.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

test('route /chia-se/<key> là trang công khai; dạng khác không bị nhầm', () => {
  expect(parseRoute('/share/abcdefghijklmnop1234')).toEqual({ name: 'shared', key: 'abcdefghijklmnop1234' })
  expect(parseRoute('/share/abcdefghijklmnop1234?x=1')).toEqual({ name: 'shared', key: 'abcdefghijklmnop1234' })
  expect(parseRoute('/app/app-pages/p1/share').name).toBe('app')
})

test('mở /chia-se/<key>: không kiểm phiên, không gọi oRPC, chỉ fetch trang công khai', async () => {
  const fetchMock = vi.fn(async () => new Response('{}', { status: 404 }))
  vi.stubGlobal('fetch', fetchMock)
  const session = vi.fn(async () => null)
  const f = fakeRpc()
  history.pushState(null, '', '/share/abcdefghijklmnop1234')
  render(<App rpc={f.rpc} auth={fakeAuth({ session })} />)
  expect(await screen.findByText('Link này không còn dùng được')).toBeTruthy()
  expect(session).not.toHaveBeenCalled()
  expect(f.calls).toEqual([])
  expect(location.pathname).toBe('/share/abcdefghijklmnop1234')
})

test('TopBar: nút Chia sẻ chỉ hiện khi có onShare', async () => {
  const onShare = vi.fn()
  const { rerender } = render(<TopBar bot={{ name: 'Tín', mascot: 'tron' }} spaceName="Cá nhân" onBack={() => {}} />)
  expect(screen.queryByRole('button', { name: 'Chia sẻ' })).toBeNull()
  rerender(<TopBar bot={{ name: 'Tín', mascot: 'tron' }} spaceName="Cá nhân" onBack={() => {}} onShare={onShare} />)
  await userEvent.click(screen.getByRole('button', { name: 'Chia sẻ' }))
  expect(onShare).toHaveBeenCalled()
})

test('Chính sách: công tắc chia sẻ hội thoại lưu ngay chatShare', async () => {
  const f = fakeRpc({ admin: { ...ADMIN_DATA, orgPolicy: { memberInstall: true, chatShare: true, internalAllow: [] } } } as never)
  mountWith(f, <PolicyCard />)
  const sw = await screen.findByRole('switch', { name: 'Cho phép chia sẻ hội thoại bằng link' })
  await waitFor(() => expect((sw as HTMLInputElement).checked).toBe(true))
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'admin.orgPolicy.set').at(-1)).toEqual(['admin.orgPolicy.set', { chatShare: false }]))
  await waitFor(() => expect((screen.getByRole('switch', { name: 'Cho phép chia sẻ hội thoại bằng link' }) as HTMLInputElement).checked).toBe(false))
})

test('Model phụ: công tắc gợi ý bước tiếp lưu ngay chatSuggest', async () => {
  const f = fakeRpc({ admin: { ...ADMIN_DATA, memoryReview: { on: true, chatSuggest: true, helperModel: null, helperUsable: true, models: [] } } } as never)
  mountWith(f, <HelperModelCard />)
  const card = await screen.findByRole('region', { name: 'Model phụ' })
  const sw = within(card).getByRole('switch', { name: 'Gợi ý bước tiếp sau mỗi câu trả lời' })
  await waitFor(() => expect((sw as HTMLInputElement).disabled).toBe(false))
  await userEvent.click(sw)
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'admin.memoryReview.set').at(-1)).toEqual(['admin.memoryReview.set', { chatSuggest: false }]))
})

test('Chính sách: gạt công tắc chia sẻ không xoá chữ đang gõ chưa lưu', async () => {
  const f = fakeRpc({ admin: { ...ADMIN_DATA, orgPolicy: { memberInstall: true, chatShare: true, internalAllow: ['a.local'] } } } as never)
  mountWith(f, <PolicyCard />)
  const box = (await screen.findByLabelText('Địa chỉ nội bộ được phép')) as HTMLTextAreaElement
  await waitFor(() => expect(box.value).toBe('a.local'))
  await userEvent.type(box, '{enter}b.local')
  await userEvent.click(screen.getByRole('switch', { name: 'Cho phép chia sẻ hội thoại bằng link' }))
  await waitFor(() => expect((screen.getByRole('switch', { name: 'Cho phép chia sẻ hội thoại bằng link' }) as HTMLInputElement).checked).toBe(false))
  expect((screen.getByLabelText('Địa chỉ nội bộ được phép') as HTMLTextAreaElement).value).toBe('a.local\nb.local')
})

test('Chính sách: set lỗi thì công tắc về giá trị cũ và báo lỗi', async () => {
  const f = fakeRpc({ admin: { ...ADMIN_DATA, orgPolicy: { memberInstall: true, chatShare: true, internalAllow: [] } } } as never)
  ;(f.rpc as unknown as { admin: { orgPolicy: { set: unknown } } }).admin.orgPolicy.set = async () => { throw new Error('Không lưu được') }
  mountWith(f, <PolicyCard />)
  const sw = await screen.findByRole('switch', { name: 'Cho phép chia sẻ hội thoại bằng link' })
  await waitFor(() => expect((sw as HTMLInputElement).checked).toBe(true))
  await userEvent.click(sw)
  expect((await screen.findByRole('alert')).textContent).toBe('Không lưu được')
  expect((screen.getByRole('switch', { name: 'Cho phép chia sẻ hội thoại bằng link' }) as HTMLInputElement).checked).toBe(true)
})

const signedIn = fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } }) })
test('Shell: nút Chia sẻ hiện khi tổ chức bật chatShare', async () => {
  history.pushState(null, '', '/app/b1')
  render(createElement(App, { rpc: fakeRpc({ chatShare: true }).rpc, auth: signedIn }))
  expect(await screen.findByRole('button', { name: 'Chia sẻ' })).toBeTruthy()
})
test('Shell: nút Chia sẻ ẩn khi tổ chức tắt chatShare', async () => {
  history.pushState(null, '', '/app/b1')
  render(createElement(App, { rpc: fakeRpc({ chatShare: false }).rpc, auth: signedIn }))
  await screen.findByRole('button', { name: /Phiên mới/ })
  expect(screen.queryByRole('button', { name: 'Chia sẻ' })).toBeNull()
})

test('Model phụ: chưa chọn hoặc không dùng được thì báo "Gợi ý bước tiếp cần chọn Model phụ ở trên.", công tắc vẫn gạt được', async () => {
  for (const mr of [{ helperModel: null, helperUsable: true }, { helperModel: 'c9/da-xoa', helperUsable: false }]) {
    const f = fakeRpc({ admin: { ...ADMIN_DATA, memoryReview: { on: true, chatSuggest: true, models: [], ...mr } } } as never)
    mountWith(f, <HelperModelCard />)
    const card = await screen.findByRole('region', { name: 'Model phụ' })
    expect(await within(card).findByText('Gợi ý bước tiếp cần chọn Model phụ ở trên.')).toBeTruthy()
    const sw = within(card).getByRole('switch', { name: 'Gợi ý bước tiếp sau mỗi câu trả lời' })
    await waitFor(() => expect((sw as HTMLInputElement).disabled).toBe(false))
    await userEvent.click(sw)
    await waitFor(() => expect(f.calls.filter(([k]) => k === 'admin.memoryReview.set').at(-1)).toEqual(['admin.memoryReview.set', { chatSuggest: false }]))
    cleanup()
  }
})

test('Model phụ: đã chọn Model phụ dùng được thì không có dòng "Cần chọn"', async () => {
  const f = fakeRpc({ admin: { ...ADMIN_DATA, memoryReview: { on: true, chatSuggest: true, helperModel: 'c1/a', helperUsable: true, models: [{ ref: 'c1/a', label: 'a' }] } } } as never)
  mountWith(f, <HelperModelCard />)
  const card = await screen.findByRole('region', { name: 'Model phụ' })
  await waitFor(() => expect((within(card).getByRole('combobox') as HTMLSelectElement).value).toBe('c1/a'))
  expect(within(card).queryByText('Gợi ý bước tiếp cần chọn Model phụ ở trên.')).toBeNull()
})

test('Model phụ: công tắc gợi ý tắt thì không hiện dòng nhắc chọn Model phụ', async () => {
  const f = fakeRpc({ admin: { ...ADMIN_DATA, memoryReview: { on: true, chatSuggest: false, helperModel: null, helperUsable: true, models: [] } } } as never)
  mountWith(f, <HelperModelCard />)
  const card = await screen.findByRole('region', { name: 'Model phụ' })
  await waitFor(() => expect((within(card).getByRole('switch') as HTMLInputElement).disabled).toBe(false))
  expect(within(card).queryByText('Gợi ý bước tiếp cần chọn Model phụ ở trên.')).toBeNull()
})
