import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from '../src/App.tsx'
import { fakeAuth } from './fake-auth.ts'
import { fakeRpc } from './fake-rpc.ts'

const auth = () => fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } }) })
const botMsg = (id: string, seq: number, runId: string, text: string) =>
  ({ id, seq, role: 'bot' as const, runId, blocks: [{ type: 'text' as const, text }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null })

/** Hai bot cùng space s1: Aris (b1) và Binh (b2). */
function setup(over: Parameters<typeof fakeRpc>[0] = {}) {
  const f = fakeRpc(over)
  f.data.bots[1]!.spaceId = 's1'
  f.data.bots[1]!.name = 'Binh'
  return f
}
const groupOf = (id: string, botIds: string[], f: ReturnType<typeof fakeRpc>, extra = {}) => ({
  id, threadId: `th-${id}`, spaceId: 's1', name: 'Kế toán', mainBotId: botIds[0] ?? null, unread: 0, last: null, running: [], canManage: true, people: [], helperReady: true,
  members: botIds.map((b) => { const x = f.data.bots.find((y) => y.id === b)!; return { botId: b, name: x.name, mascot: x.mascot, usable: true, autoReply: true } }), ...extra,
})
const called = (f: ReturnType<typeof fakeRpc>, path: string) => f.calls.filter(([p]) => p === path).map(([, i]) => i as Record<string, unknown>)

afterEach(() => { document.title = 'aris' })

test('mở nhóm: tên nhóm ở thanh trên, gửi tin gọi groups.send, đọc xong gọi groups.markRead', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  f.data.groupHistory = { g1: { messages: [botMsg('m1', 1, 'r1', 'Chào')], runBots: { r1: 'b1' }, active: [], people: {} } }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  expect(await screen.findByRole('heading', { level: 1, name: 'Kế toán' })).toBeTruthy()
  expect(document.querySelector('.topbar .scope')?.textContent).toBe('Cá nhân · 2 bot')
  expect(await screen.findByText('Chào')).toBeTruthy()
  await vi.waitFor(() => expect(called(f, 'groups.markRead').some((i) => i.id === 'g1' && i.seq === 1)).toBe(true))
  await userEvent.type(screen.getByRole('combobox', { name: 'Tin nhắn' }), 'xin chào{Enter}')
  await vi.waitFor(() => expect(called(f, 'groups.send')[0]).toMatchObject({ id: 'g1', text: 'xin chào' }))
  expect(called(f, 'groups.send')[0]!.clientNonce).toMatch(/.{8,}/)
  expect(location.pathname).toBe('/app/g/g1')
})

test('Dừng Binh gọi groups.stop có botId; nút vuông dừng cả nhóm', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f, { running: ['b2'] }) }
  f.data.groupHistory = { g1: { messages: [], runBots: {}, active: [{ runId: 'r2', botId: 'b2', draft: '' }], people: {} } }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Dừng Binh' }))
  await vi.waitFor(() => expect(called(f, 'groups.stop')).toEqual([{ id: 'g1', botId: 'b2' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Dừng cả nhóm' }))
  await vi.waitFor(() => expect(called(f, 'groups.stop')[1]).toEqual({ id: 'g1' }))
})

test('nhóm không tìm thấy thì về /app', async () => {
  const f = setup()
  history.pushState(null, '', '/app/g/nope')
  render(<App rpc={f.rpc} auth={auth()} />)
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
})

test('nhóm trong sidebar, tiêu đề tab cộng số chưa đọc của nhóm, nút Cài đặt nhóm bật tắt', async () => {
  const f = setup()
  f.data.bots[0]!.unread = 1
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f), g2: { ...groupOf('g2', ['b1', 'b2'], f), name: 'Báo giá', unread: 3 } }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  expect(await screen.findByRole('link', { name: /^Báo giá/ })).toBeTruthy()
  expect(screen.getByRole('link', { name: /^Kế toán/ }).getAttribute('aria-current')).toBe('page')
  await waitFor(() => expect(document.title).toBe('(4) aris'))
  const gear = screen.getByRole('button', { name: 'Cài đặt nhóm' })
  expect(gear.getAttribute('aria-pressed')).toBe('false')
  await userEvent.click(gear)
  expect(gear.getAttribute('aria-pressed')).toBe('true')
})

test('luồng nhóm đang mở có tin mới thì làm mới danh sách nhóm', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await screen.findByRole('heading', { level: 1, name: 'Kế toán' })
  await waitFor(() => expect(called(f, 'groups.list').length).toBeGreaterThan(0))
  const before = called(f, 'groups.list').length
  act(() => { f.pushGroup('g1', { seq: 1, event: { type: 'thread.message.created', message: botMsg('m9', 1, 'r1', 'Mới') } }) })
  // Làm mới gom trong 2 giây (sidebarRefresher).
  await waitFor(() => expect(called(f, 'groups.list').length).toBeGreaterThan(before), { timeout: 3500 })
})

test('Nhóm mới từ nút +: tạo xong mở trang nhóm', async () => {
  const f = setup()
  history.pushState(null, '', '/app/b1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo mới' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhóm mới' }))
  const dialog = await screen.findByRole('dialog', { name: 'Nhóm mới' })
  expect(dialog).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Tên nhóm'), 'Chốt sổ')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Aris' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Binh' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo nhóm' }))
  await waitFor(() => expect(location.pathname).toBe('/app/g/g1'))
  expect(called(f, 'groups.create')).toEqual([{ spaceId: 's1', name: 'Chốt sổ', botIds: ['b1', 'b2'] }])
  expect(screen.queryByRole('dialog', { name: 'Nhóm mới' })).toBeNull()
  expect(await screen.findByRole('heading', { level: 1, name: 'Chốt sổ' })).toBeTruthy()
})

test('Cài đặt nhóm ở cột phải: đổi tên, thêm bot gọi groups.update; lưu trữ xong về /app', async () => {
  const f = setup()
  f.data.bots.push({ ...f.data.bots[0]!, id: 'b3', name: 'Cường', mascot: 'tron' })
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await screen.findByRole('heading', { level: 1, name: 'Kế toán' })
  expect(screen.queryByRole('complementary', { name: 'Cài đặt nhóm' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Cài đặt nhóm' }))
  const col = await screen.findByRole('complementary', { name: 'Cài đặt nhóm' })
  const name = within(col).getByRole('textbox', { name: 'Tên nhóm' })
  await userEvent.clear(name)
  await userEvent.type(name, 'Chốt sổ{Enter}')
  await vi.waitFor(() => expect(called(f, 'groups.update')).toContainEqual({ id: 'g1', name: 'Chốt sổ' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Chốt sổ' })).toBeTruthy()
  await userEvent.click(within(col).getByRole('button', { name: 'Thêm bot' }))
  await userEvent.click(within(col).getByRole('checkbox', { name: 'Cường' }))
  await userEvent.click(within(col).getByRole('button', { name: 'Thêm' }))
  await vi.waitFor(() => expect(called(f, 'groups.update')).toContainEqual({ id: 'g1', addBotIds: ['b3'] }))
  expect(await within(col).findByRole('listitem', { name: /Cường/ })).toBeTruthy()
  await userEvent.click(within(col).getByRole('button', { name: 'Lưu trữ nhóm' }))
  await userEvent.click(within(col).getByRole('button', { name: 'Lưu trữ' }))
  await vi.waitFor(() => expect(called(f, 'groups.archive')).toEqual([{ id: 'g1' }]))
  await waitFor(() => expect(location.pathname).toMatch(/^\/app(\/b1)?$/))
})

test('nút Đóng của cột tắt Cài đặt nhóm', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Cài đặt nhóm' }))
  const col = await screen.findByRole('complementary', { name: 'Cài đặt nhóm' })
  await userEvent.click(within(col).getByRole('button', { name: 'Đóng' }))
  expect(screen.queryByRole('complementary', { name: 'Cài đặt nhóm' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Cài đặt nhóm' }).getAttribute('aria-pressed')).toBe('false')
})

test('ngăn bot đang mở rồi sang nhóm: không còn cột phải trống; mở Cài đặt nhóm mới có cột', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  history.pushState(null, '', '/app/b1')
  const { container } = render(<App rpc={f.rpc} auth={auth()} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Mở ngăn của Aris' }))
  const app = container.querySelector('.app')!
  expect(app.hasAttribute('data-panel-open')).toBe(true)
  await userEvent.click(await screen.findByRole('link', { name: /^Kế toán/ }))
  await screen.findByRole('heading', { level: 1, name: 'Kế toán' })
  expect(container.querySelector('.app')!.hasAttribute('data-panel-open')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Cài đặt nhóm' }))
  expect(container.querySelector('.app')!.hasAttribute('data-panel-open')).toBe(true)
})

test('đầu trang nhóm dùng lớp gtop-head, không phải group-head của Models', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  history.pushState(null, '', '/app/g/g1')
  const { container } = render(<App rpc={f.rpc} auth={auth()} />)
  await screen.findByRole('heading', { level: 1, name: 'Kế toán' })
  expect(container.querySelector('.topbar .gtop-head h1')?.textContent).toBe('Kế toán')
  expect(container.querySelector('.topbar .group-head')).toBeNull()
})

test('tin được sửa trong nhóm đang mở cũng làm mới danh sách nhóm của space', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  await screen.findByRole('heading', { level: 1, name: 'Kế toán' })
  await waitFor(() => expect(called(f, 'groups.list').length).toBeGreaterThan(0))
  const before = called(f, 'groups.list').length
  act(() => { f.pushGroup('g1', { seq: 1, event: { type: 'thread.message.updated', message: botMsg('m9', 1, 'r1', 'Sửa') } }) })
  await waitFor(() => expect(called(f, 'groups.list').length).toBeGreaterThan(before), { timeout: 3500 })
  expect(called(f, 'groups.list').slice(before).every((i) => i.spaceId === 's1')).toBe(true)
})

test('nhóm đang tải hiện một dòng; lỗi tải có Thử lại', async () => {
  const f = setup()
  f.data.groups = { g1: groupOf('g1', ['b1', 'b2'], f) }
  const real = f.rpc.groups.get
  let fail = true
  f.rpc.groups.get = (async (i: { id: string }) => { if (fail) throw new Error('mạng chập chờn'); return real(i) }) as typeof real
  history.pushState(null, '', '/app/g/g1')
  render(<App rpc={f.rpc} auth={auth()} />)
  expect(await screen.findByText('Đang tải nhóm…')).toBeTruthy()
  expect(await screen.findByText('Không tải được nhóm.', {}, { timeout: 4000 })).toBeTruthy()
  fail = false
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Kế toán' })).toBeTruthy()
})

test('đóng hộp Nhóm mới trả focus về nút +', async () => {
  const f = setup()
  history.pushState(null, '', '/app/b1')
  render(<App rpc={f.rpc} auth={auth()} />)
  const plus = await screen.findByRole('button', { name: 'Tạo mới' })
  await userEvent.click(plus)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Nhóm mới' }))
  await screen.findByRole('dialog', { name: 'Nhóm mới' })
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Nhóm mới' })).toBeNull()
  expect(document.activeElement).toBe(plus)
})
