import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NewBot } from '../src/shell/NewBot.tsx'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { useRoute } from '../src/lib/route.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { memView } from './render-rpc.tsx'

function mount(botId: string | null, f = fakeRpc()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId={botId} /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('sidebar nhóm bot theo space; tiêu đề là tên bot đang mở', async () => {
  mount('b2')
  await screen.findByRole('heading', { level: 1 })
  const heads = await waitFor(() => { const h = [...document.querySelectorAll('.space-head')].map((e) => e.textContent); expect(h).toHaveLength(2); return h })
  expect(heads).toEqual(['Cá nhân', 'Chăm sóc khách hàng'])
  expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Lan')
})

test('vào chat riêng thì bảo máy chủ mở sẵn runner đúng một lần; không mở chat thì không gọi', async () => {
  const prewarms = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([k]) => k === 'threads.prewarm')
  const f = mount('b1')
  await screen.findByRole('heading', { name: 'Aris' })
  expect(prewarms(f)).toEqual([['threads.prewarm', { botId: 'b1' }]])
  cleanup()
  const none = mount(null, fakeRpc())
  await new Promise((r) => setTimeout(r, 30))
  expect(prewarms(none)).toEqual([])
})

test('gửi tin gọi threads.send có clientNonce; stream hiện nháp rồi tin bot', async () => {
  const f = mount('b1')
  await screen.findByRole('heading', { name: 'Nhắn cho Aris để bắt đầu' })
  await userEvent.type(screen.getByLabelText('Tin nhắn'), 'xin chào{Enter}')
  await waitFor(() => expect(f.calls.find(([k]) => k === 'threads.send')).toBeTruthy())
  const sent = f.calls.find(([k]) => k === 'threads.send')![1] as { botId: string; text: string; clientNonce: string }
  expect(sent).toMatchObject({ botId: 'b1', text: 'xin chào' })
  expect(sent.clientNonce).toMatch(/.{8,}/)
  act(() => {
    f.push('b1', { seq: 1, event: { type: 'thread.message.created', message: { id: 'm1', seq: 1, role: 'user', runId: 'r', blocks: [{ type: 'text', text: 'xin chào' }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null } } })
    f.push('b1', { seq: 2, event: { type: 'thread.progress', runId: 'r', delta: 'Dạ, chào' } })
  })
  expect(await screen.findByText('Dạ, chào')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Dừng' })).toBeTruthy()
  act(() => {
    f.push('b1', { seq: 3, event: { type: 'thread.message.created', message: { id: 'm2', seq: 2, role: 'bot', runId: 'r', blocks: [{ type: 'text', text: 'Dạ, chào chị' }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null } } })
    f.push('b1', { seq: 4, event: { type: 'run.completed', runId: 'r' } })
  })
  expect(await screen.findByText('Dạ, chào chị')).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Dừng' })).toBeNull())
})

const waitingCard = (id: string, seq: number, runId: string) => ({ id, seq, role: 'bot' as const, runId, blocks: [{ type: 'card' as const, card: { kind: 'tool-approval', id, botId: 'b1', tool: 'write_file', summary: 'Ghi tệp', state: 'waiting', since: new Date().toISOString() } }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null })

test('lỗi 2: lượt đang chờ thẻ có nút Dừng, và thẻ không làm mất nút', async () => {
  const f = mount('b1')
  await screen.findByRole('heading', { name: 'Nhắn cho Aris để bắt đầu' })
  act(() => {
    f.push('b1', { seq: 1, event: { type: 'run.started', runId: 'r' } })
    f.push('b1', { seq: 2, event: { type: 'thread.message.created', message: waitingCard('c1', 1, 'r') } })
  })
  await userEvent.click(await screen.findByRole('button', { name: 'Dừng' }))
  await waitFor(() => expect(f.calls.find(([k]) => k === 'threads.stop')).toEqual(['threads.stop', { botId: 'b1' }]))
})

test('lỗi 2: lượt đã xong được mở lại rồi chờ thẻ: nút Dừng hiện lại', async () => {
  const f = mount('b1')
  await screen.findByRole('heading', { name: 'Nhắn cho Aris để bắt đầu' })
  act(() => {
    f.push('b1', { seq: 1, event: { type: 'run.started', runId: 'r' } })
    f.push('b1', { seq: 2, event: { type: 'run.completed', runId: 'r' } })
  })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Dừng' })).toBeNull())
  act(() => {
    f.push('b1', { seq: 3, event: { type: 'run.started', runId: 'r' } })
    f.push('b1', { seq: 4, event: { type: 'thread.message.created', message: waitingCard('c2', 2, 'r') } })
  })
  expect(await screen.findByRole('button', { name: 'Dừng' })).toBeTruthy()
})

test('panel bot: lưu instructions', async () => {
  const f = mount('b2')
  const box = await screen.findByRole('textbox', { name: 'Chỉ dẫn cho Agent' })
  await userEvent.type(box, 'Luôn mở đầu bằng "Dạ"')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu chỉ dẫn' }))
  await waitFor(() => {
    const ups = f.calls.filter(([k]) => k === 'bots.update').map(([, v]) => v)
    expect(ups).toContainEqual({ id: 'b2', patch: { instructions: 'Luôn mở đầu bằng "Dạ"' } })
  })
})

test('cột phải ẩn mặc định, icon máy trên header mở và đóng; không còn nút sáng tối ở hàng logo', async () => {
  mount('b1')
  const app = document.querySelector('.app')!
  const open = await screen.findByRole('button', { name: /^Mở ngăn của/ })
  expect(app.hasAttribute('data-panel-open')).toBe(false)
  await userEvent.click(open)
  expect(app.hasAttribute('data-panel-open')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: /^Đóng ngăn của/ }))
  expect(app.hasAttribute('data-panel-open')).toBe(false)
  expect(screen.queryByRole('button', { name: /^Chuyển sang giao diện/ })).toBeNull()
})

test('bấm khối bot trên header: mở cột phải ở dạng linh vật, không phải màn máy; icon máy đổi về màn máy', async () => {
  mount('b1')
  const app = document.querySelector('.app')!
  await userEvent.click(await screen.findByRole('button', { name: /^Mở thông tin/ }))
  expect(app.hasAttribute('data-panel-open')).toBe(true)
  const panel = document.querySelector('.panel') as HTMLElement
  expect(panel.querySelector('.identity')).toBeTruthy()
  // Đang ở dạng linh vật, icon máy không đóng cột mà đổi sang màn máy.
  await userEvent.click(screen.getByRole('button', { name: /^Mở ngăn của/ }))
  expect(app.hasAttribute('data-panel-open')).toBe(true)
  // Đang ở màn máy, bấm khối bot đổi về linh vật; bấm lần nữa thì đóng.
  await userEvent.click(screen.getByRole('button', { name: /^Mở thông tin/ }))
  expect(app.hasAttribute('data-panel-open')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: /^Đóng thông tin/ }))
  expect(app.hasAttribute('data-panel-open')).toBe(false)
})

test('icon khiên: mở cột phải, về tab Cài đặt, mở khối Duyệt thao tác; không còn modal', async () => {
  mount('b1')
  await userEvent.click(await screen.findByRole('tab', { name: /^Hoạt động/ }))
  await userEvent.click(await screen.findByRole('button', { name: /^Chế độ duyệt:/ }))
  expect(document.querySelector('.app')!.hasAttribute('data-panel-open')).toBe(true)
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Cài đặt' }).getAttribute('aria-selected')).toBe('true'))
  expect(await screen.findByRole('radio', { name: 'Hỏi' })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('tạo bot mới trong space đã chọn', async () => {
  const f = mount('b1')
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo mới' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bot mới' }))
  await userEvent.type(screen.getByLabelText('Tên bot'), 'Tín')
  await userEvent.selectOptions(screen.getByLabelText('Space'), 's2')
  await userEvent.click(screen.getByRole('button', { name: 'Tạo' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.create', { spaceId: 's2', name: 'Tín', mascot: 'lam' }]))
})

test('tạo bot trùng tên: hiện lý do của máy chủ ngay trên form', async () => {
  render(<NewBot spaces={[{ id: 's1', name: 'Một' }]} defaultSpaceId="s1" onCreate={() => Promise.reject(new Error('Tên "Tín" trùng một bot trong space, hãy chọn tên khác.'))} onClose={() => {}} />)
  await userEvent.type(screen.getByLabelText('Tên bot'), 'Tín')
  await userEvent.click(screen.getByRole('button', { name: 'Tạo' }))
  expect((await screen.findByRole('alert')).textContent).toContain('trùng')
})

test('mở /app?settings=models: chuyển sang bot đầu tiên mà vẫn giữ tham số settings', async () => {
  history.replaceState(null, '', '/app?settings=models')
  mount(null)
  await waitFor(() => expect(location.pathname).toMatch(/^\/app\/.+/))
  expect(location.search).toBe('?settings=models')
  history.replaceState(null, '', '/')
})

test('GĐ 7 P1: /app?settings=skills khi danh sách bot đã có trong cache: chuyển sang trang Skills, không bị đè về bot đầu', async () => {
  const f = fakeRpc()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['bots'], await f.rpc.bots.list({}))
  history.replaceState(null, '', '/app?settings=skills')
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId={null} /></RpcContext.Provider></QueryClientProvider>)
  await waitFor(() => expect(location.pathname).toBe('/app/skills/mine'))
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(location.pathname).toBe('/app/skills/mine')
  history.replaceState(null, '', '/')
})

test('trả lời một tin: composer hiện thanh trả lời, gửi kèm replyToId', async () => {
  const f = fakeRpc({ history: { b1: [{ id: 'h1', seq: 1, role: 'bot', runId: null, blocks: [{ type: 'text', text: 'Dạ, đơn đã giao' }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }] } })
  mount('b1', f)
  await userEvent.click(await screen.findByRole('button', { name: 'Trả lời' }))
  expect(screen.getByText(/Đang trả lời/)).toBeTruthy()
  await userEvent.type(screen.getByLabelText('Tin nhắn'), 'ok em{Enter}')
  await waitFor(() => expect(f.calls.some(([k, v]) => k === 'threads.send' && (v as { replyToId?: string }).replyToId === 'h1')).toBe(true))
  await waitFor(() => expect(screen.queryByText(/Đang trả lời/)).toBeNull())
})

describe('thông báo trình duyệt', () => {
  const shown: Array<{ title: string; options: NotificationOptions; close: () => void; onclick: (() => void) | null }> = []
  beforeEach(() => {
    shown.length = 0
    class FakeNotification {
      static permission = 'granted'
      onclick: (() => void) | null = null
      close = vi.fn()
      constructor(public title: string, public options: NotificationOptions) { shown.push(this) }
    }
    vi.stubGlobal('Notification', FakeNotification)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.title = 'aris' })

  test('bot đang mở xong lúc tab không focus: có thông báo, không chứa chữ của tin; bấm thì mở chat của bot', async () => {
    const f = mount('b1')
    await screen.findByRole('heading', { name: 'Nhắn cho Aris để bắt đầu' })
    act(() => {
      f.push('b1', { seq: 1, event: { type: 'thread.message.created', message: { id: 'm1', seq: 1, role: 'bot', runId: 'r', blocks: [{ type: 'text', text: 'mật khẩu kho' }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null } } })
      f.push('b1', { seq: 2, event: { type: 'run.completed', runId: 'r' } })
    })
    await waitFor(() => expect(shown).toHaveLength(1))
    expect(shown[0]!.title).toBe('Aris đã xong')
    expect(JSON.stringify(shown[0]!.options)).not.toContain('mật khẩu')
    window.history.pushState({}, '', '/app/b2')
    shown[0]!.onclick!()
    expect(location.pathname).toBe('/app/b1')
    expect(shown[0]!.close).toHaveBeenCalled()
  })

  test('tab đang focus đúng bot đó: không báo', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const f = mount('b1')
    await screen.findByRole('heading', { name: 'Nhắn cho Aris để bắt đầu' })
    act(() => { f.push('b1', { seq: 1, event: { type: 'run.completed', runId: 'r' } }) })
    await new Promise((r) => setTimeout(r, 50))
    expect(shown).toHaveLength(0)
  })

  test('tiêu đề tab đếm số chưa đọc, kể cả khi không có quyền thông báo', async () => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    const f = fakeRpc()
    f.data.bots[1]!.unread = 2
    mount('b1', f)
    await waitFor(() => expect(document.title).toBe('(2) aris'))
  })
})

test('header: chế độ duyệt chỉ còn icon, dropdown đổi model của bot', async () => {
  const f = fakeRpc()
  ;(f.rpc.models as Record<string, unknown>).list = async () => [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-pro'] }]
  mount('b1', f)
  const mode = await screen.findByRole('button', { name: /^Chế độ duyệt:/ })
  expect(mode.textContent).toBe('')
  await userEvent.click(await screen.findByRole('button', { name: /^(Model:|Chọn model)/ }))
  await userEvent.click(await screen.findByRole('option', { name: 'deepseek-pro' }))
  await waitFor(() => expect(f.calls.some(([m, i]) => m === 'bots.update' && (i as { patch: { modelId?: string } }).patch.modelId === 'deepseek-pro')).toBe(true))
})

test('header: model DeepSeek có mục Suy luận, chọn mức lưu thinking qua bots.update; đổi model không đụng mức đã nhớ', async () => {
  const f = fakeRpc()
  ;(f.rpc.models as Record<string, unknown>).list = async () => [
    { id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash'], deepseek: true },
    { id: 'c2', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini'] },
  ]
  mount('b1', f)
  const updates = () => f.calls.filter(([m]) => m === 'bots.update').map(([, i]) => (i as { patch: Record<string, unknown> }).patch)
  await userEvent.click(await screen.findByRole('button', { name: /^(Model:|Chọn model)/ }))
  await userEvent.click(await screen.findByRole('option', { name: 'Cao' }))
  await waitFor(() => expect(updates()).toContainEqual({ thinking: 'high' }))
  // Sang model khác: menu mất mục Suy luận, thinking không bị ghi đè.
  await userEvent.click(await screen.findByRole('button', { name: /^Model:/ }))
  await userEvent.click(await screen.findByRole('option', { name: 'gpt-5-mini' }))
  await waitFor(() => expect(updates()).toContainEqual({ modelProvider: 'c2', modelId: 'gpt-5-mini' }))
  expect(updates().filter((p) => 'thinking' in p)).toEqual([{ thinking: 'high' }])
  await userEvent.click(await screen.findByRole('button', { name: /^Model:/ }))
  expect(screen.queryByRole('listbox', { name: 'Suy luận' })).toBeNull()
})

test('header: đổi model lỗi thì báo lỗi, không im lặng đóng menu', async () => {
  const f = fakeRpc()
  ;(f.rpc.models as Record<string, unknown>).list = async () => [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-pro'] }]
  ;(f.rpc.bots as Record<string, unknown>).update = async () => { throw new Error('không đổi được model') }
  mount('b1', f)
  await userEvent.click(await screen.findByRole('button', { name: /^(Model:|Chọn model)/ }))
  await userEvent.click(await screen.findByRole('option', { name: 'deepseek-pro' }))
  expect((await screen.findByRole('alert')).textContent).toBe('không đổi được model')
})

describe('section ở sidebar: lỗi quyền và trùng tên', () => {
  const failing = (e: Error) => async () => { throw e }
  const openMenu = async () => {
    await screen.findByRole('heading', { level: 1 })
    fireEvent.contextMenu(await within(await screen.findByRole('complementary', { name: 'Nhóm và bot của bạn' })).findByText('Lan').then((e) => e.closest('.bot-row')!))
  }

  test('CONFLICT khi tạo section: báo lỗi, danh sách vẫn được làm mới', async () => {
    const f = fakeRpc()
    f.rpc.sections.create = failing(new Error('đã có section "Kho"')) as never
    const list = vi.spyOn(f.rpc.sections, 'list')
    mount('b2', f)
    await openMenu()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Section mới' }))
    const before = list.mock.calls.length
    await userEvent.type(screen.getByLabelText('Tên section'), 'Kho{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('đã có section "Kho"')
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before))
  })

  test('FORBIDDEN khi chuyển bot: báo lỗi; tạo được section mà setSection lỗi thì vẫn làm mới', async () => {
    const f = fakeRpc()
    f.rpc.sections.create = (async (i: { spaceId: string; name: string }) => ({ id: 'sec9', spaceId: i.spaceId, name: i.name })) as never
    f.rpc.bots.setSection = failing(new Error('FORBIDDEN')) as never
    const list = vi.spyOn(f.rpc.sections, 'list')
    mount('b2', f)
    await openMenu()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Section mới' }))
    const before = list.mock.calls.length
    await userEvent.type(screen.getByLabelText('Tên section'), 'Kho{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('FORBIDDEN')
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before))
  })
})

describe('quản lý bot từ menu chuột phải', () => {
  const openMenu = async (name: string) => {
    fireEvent.contextMenu(await within(await screen.findByRole('complementary', { name: 'Nhóm và bot của bạn' })).findByText(name).then((e) => e.closest('.bot-row')!))
  }

  test('lưu trữ từ menu: bot biến mất, có thông báo, Hoàn tác đưa bot về', async () => {
    const f = mount('b1')
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    expect(await screen.findByRole('status')).toHaveProperty('textContent', expect.stringContaining('Đã lưu trữ Lan'))
    await waitFor(() => expect(within(screen.getByRole('complementary', { name: 'Nhóm và bot của bạn' })).queryByText('Lan')).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
    expect(await within(screen.getByRole('complementary', { name: 'Nhóm và bot của bạn' })).findByText('Lan')).toBeTruthy()
    expect(f.calls.filter(([k]) => k === 'bots.archive' || k === 'bots.restore').map(([k]) => k)).toEqual(['bots.archive', 'bots.restore'])
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  test('lưu trữ bot đang mở thì sang bot kế; Hoàn tác đưa bot về đúng section cũ', async () => {
    const f = fakeRpc()
    f.data.sections.push({ id: 'sec1', spaceId: 's2', name: 'Kho' })
    f.data.bots[1]!.sectionId = 'sec1'
    history.replaceState(null, '', '/app/b2')
    mount('b2', f)
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    await waitFor(() => expect(location.pathname).toBe('/app/b1'))
    await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
    await within(screen.getByRole('complementary', { name: 'Nhóm và bot của bạn' })).findByText('Lan')
    expect(f.data.bots.find((b) => b.id === 'b2')?.sectionId).toBe('sec1')
    history.replaceState(null, '', '/')
  })

  test('lưu trữ lỗi: thông báo là lời của lỗi, không có Hoàn tác', async () => {
    const f = fakeRpc()
    f.rpc.bots.archive = (async () => { throw new Error('Không lưu trữ được bot mặc định.') }) as never
    mount('b1', f)
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    expect((await screen.findByRole('status')).textContent).toContain('Không lưu trữ được bot mặc định.')
    expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
  })

  test('Aris (bot mặc định) không có Lưu trữ, Xoá', async () => {
    mount('b1')
    await screen.findByRole('heading', { level: 1 })
    // Chờ onboarding.get trả arisBotId rồi mới mở menu.
    await waitFor(async () => {
      await openMenu('Aris')
      const items = within(screen.getByRole('menu', { name: 'Menu của Aris' })).getAllByRole('menuitem').map((m) => m.textContent)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(items).not.toContain('Lưu trữ')
    })
  })

  test('Xoá từ menu mở hộp xoá; xoá xong bot biến mất', async () => {
    const f = mount('b1')
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá Lan' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Xoá Lan?' })
    await userEvent.click(await within(dlg).findByRole('button', { name: 'Xoá Lan' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(within(screen.getByRole('complementary', { name: 'Nhóm và bot của bạn' })).queryByText('Lan')).toBeNull())
    expect(f.calls.some(([k]) => k === 'bots.remove')).toBe(true)
  })

  test('xoá lỗi sau khi bot đã rời danh sách (bots làm mới giữa chừng): hộp xoá vẫn mở và hiện lỗi', async () => {
    const f = fakeRpc()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    // Như máy chủ: bots.remove lưu trữ trước (bot rời danh sách), danh sách làm mới, rồi bước sau lỗi.
    f.rpc.bots.remove = (async () => {
      f.data.bots = f.data.bots.filter((b) => b.id !== 'b2')
      await qc.invalidateQueries({ queryKey: ['bots'] })
      throw new Error('Runtime không dọn được bot, thử lại sau.')
    }) as never
    render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId="b1" /></RpcContext.Provider></QueryClientProvider>)
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá Lan' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Xoá Lan?' })
    const del = await within(dlg).findByRole('button', { name: 'Xoá Lan' })
    await waitFor(() => expect((del as HTMLButtonElement).disabled).toBe(false))
    await userEvent.click(del)
    expect((await within(screen.getByRole('alertdialog', { name: 'Xoá Lan?' })).findByRole('alert')).textContent).toBe('Runtime không dọn được bot, thử lại sau.')
    expect(within(screen.getByRole('complementary', { name: 'Nhóm và bot của bạn' })).queryByText('Lan')).toBeNull()
  })

  test('Hoàn tác lưu trữ mà tên đã có bot khác dùng: báo tên mới', async () => {
    const f = fakeRpc()
    const restore = f.rpc.bots.restore
    f.rpc.bots.restore = (async (i: { id: string }) => { await restore(i as never); return { name: 'Lan (2)' } }) as never
    mount('b1', f)
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Đã khôi phục với tên Lan (2)'))
  })

  test('Hoàn tác lưu trữ giữ nguyên tên: không báo đổi tên', async () => {
    mount('b1')
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
    await within(screen.getByRole('complementary', { name: 'Nhóm và bot của bạn' })).findByText('Lan')
    expect(screen.queryByText(/Đã khôi phục với tên/)).toBeNull()
  })

  test('Nhân bản từ menu mở hộp; xong thì mở bot mới và báo lịch không chép', async () => {
    const f = fakeRpc({ copyInfo: { copyName: 'Lan (bản sao)', notes: 0, skills: 0, routines: 1, skippedRoutines: 1 }, duplicateSkipped: 1 })
    history.replaceState(null, '', '/app/b1')
    mount('b1', f)
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Nhân bản' }))
    const dlg = await screen.findByRole('dialog', { name: 'Nhân bản Lan' })
    await within(dlg).findByDisplayValue('Lan (bản sao)')
    await userEvent.click(within(dlg).getByRole('button', { name: 'Nhân bản' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nhân bản Lan' })).toBeNull())
    const made = f.data.bots.find((b) => b.name === 'Lan (bản sao)')!
    await waitFor(() => expect(location.pathname).toBe(`/app/${made.id}`))
    expect((await screen.findByRole('status')).textContent).toContain('1 lịch chạy một lần đã quá giờ nên không chép.')
    history.replaceState(null, '', '/')
  })

  test('Nhập bot từ tệp ở nút +: hai bước, xong thì mở bot mới', async () => {
    const preview = { bot: { name: 'Tín', mascot: 'aris' as const, description: '' }, name: 'Tín', exportedAt: new Date('2026-11-05T10:00:00Z'),
      instructions: { chars: 10 }, models: [], available: [], skills: [], routines: [], memory: { count: 0, skipped: 0 } }
    const f = fakeRpc({ importPreview: preview })
    history.replaceState(null, '', '/app/b1')
    mount('b1', f)
    await screen.findByRole('heading', { level: 1 })
    await userEvent.click(screen.getByRole('button', { name: 'Tạo mới' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Nhập bot từ tệp' }))
    const dlg = await screen.findByRole('dialog', { name: 'Nhập bot từ tệp' })
    const text = JSON.stringify({ format: 'aris.bot', version: 1, exportedAt: '2026-11-05T10:00:00.000Z',
      bot: { name: 'Tín', mascot: 'aris', description: '', instructions: 'Chỉ dẫn 10', thinking: null, approvalMode: 'ask', disabledTools: [] }, models: [], skills: [], routines: [] })
    await userEvent.upload(within(dlg).getByLabelText('Chọn tệp bot'), new File([text], 'tin.aris.json', { type: 'application/json' }))
    await userEvent.click(await within(dlg).findByRole('button', { name: 'Tiếp' }))
    await userEvent.click(await within(dlg).findByRole('button', { name: 'Nhập bot' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nhập bot từ tệp' })).toBeNull())
    await waitFor(() => expect(location.pathname).toBe('/app/b-imp'))
    expect(f.calls.find(([k]) => k === 'bots.import')?.[1]).toMatchObject({ spaceId: 's1' })
    history.replaceState(null, '', '/')
  })

  /** Shell theo đường dẫn như App: navigate đổi botId. */
  function Routed() { const r = useRoute(); return <Shell botId={r.name === 'app' ? r.botId : null} /> }
  const mountRouted = (f = fakeRpc()) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Routed /></RpcContext.Provider></QueryClientProvider>)
    return f
  }
  // Lan đứng đầu danh sách: trước đây về /app rồi hiệu ứng "mở bot đầu" bật ngược lại chính Lan.
  const lanFirst = () => { const f = fakeRpc(); f.data.bots.reverse(); history.replaceState(null, '', '/app/b2'); return f }

  test('lưu trữ bot đang mở mà bot đó đứng đầu: sang bot kế, không bật lại bot vừa lưu trữ', async () => {
    mountRouted(lanFirst())
    await screen.findByRole('heading', { level: 1, name: 'Lan' })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    await waitFor(() => expect(location.pathname).toBe('/app/b1'))
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Aris')
    history.replaceState(null, '', '/')
  })

  test('xoá bot đang mở mà bot đó đứng đầu: sang bot kế, không bật lại bot vừa xoá', async () => {
    const f = mountRouted(lanFirst())
    await screen.findByRole('heading', { level: 1, name: 'Lan' })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá Lan' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Xoá Lan?' })
    const del = await within(dlg).findByRole('button', { name: 'Xoá Lan' })
    await waitFor(() => expect((del as HTMLButtonElement).disabled).toBe(false))
    await userEvent.click(del)
    await waitFor(() => expect(location.pathname).toBe('/app/b1'))
    expect(f.calls.some(([k]) => k === 'bots.remove')).toBe(true)
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Aris')
    history.replaceState(null, '', '/')
  })

  test('Lưu trữ trong hộp xoá: lưu trữ như menu, có Hoàn tác, không xoá', async () => {
    const f = mount('b1')
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá Lan' }))
    const dlg = await screen.findByRole('alertdialog', { name: 'Xoá Lan?' })
    await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu trữ' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect((await screen.findByRole('status')).textContent).toContain('Đã lưu trữ Lan')
    expect(screen.getByRole('button', { name: 'Hoàn tác' })).toBeTruthy()
    expect(f.calls.some(([k]) => k === 'bots.archive')).toBe(true)
    expect(f.calls.some(([k]) => k === 'bots.remove')).toBe(false)
  })

  test('lưu trữ từ sidebar rồi mở Cài đặt → Đã lưu trữ: bot có trong danh sách dù danh sách đã tải trước đó', async () => {
    const f = fakeRpc()
    // staleTime như App: danh sách đã tải mà không bị làm mất hiệu lực thì không tải lại.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } })
    history.replaceState(null, '', '/app/b1?settings=archived')
    render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId="b1" /></RpcContext.Provider></QueryClientProvider>)
    const openArchived = async () => {
      const dlg = await screen.findByRole('dialog', { name: 'Cài đặt' })
      await userEvent.selectOptions(await within(dlg).findByLabelText('Space'), 's2')
      return dlg
    }
    let dlg = await openArchived()
    expect(await within(dlg).findByText('Chưa có bot nào lưu trữ.')).toBeTruthy()
    await userEvent.click(within(dlg).getByRole('button', { name: 'Đóng cài đặt' }))
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    expect((await screen.findByRole('status')).textContent).toContain('Đã lưu trữ Lan')
    await userEvent.click(screen.getByRole('button', { name: /^Tài khoản/ }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Cài đặt' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Cài đặt' })).getByRole('button', { name: 'Đã lưu trữ' }))
    dlg = await openArchived()
    expect(await within(dlg).findByText('Lan', { selector: '.arc-name' })).toBeTruthy()
    history.replaceState(null, '', '/')
  })

  test('Hoàn tác lưu trữ làm mới cả danh sách nhóm', async () => {
    const f = mount('b1')
    await screen.findByRole('heading', { level: 1 })
    await openMenu('Lan')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
    const restoreAt = f.calls.findIndex(([k]) => k === 'bots.restore')
    expect(restoreAt).toBeGreaterThan(-1)
    await waitFor(() => expect(f.calls.slice(restoreAt).some(([k]) => k === 'groups.list')).toBe(true))
  })
})

describe('menu ⋯ ở đầu ngăn bot', () => {
  const more = async (panel: HTMLElement, name: string) => {
    await userEvent.click(await within(panel).findByRole('button', { name: `Thêm thao tác với ${name}` }))
    return screen.getByRole('menu', { name: `Thao tác với ${name}` })
  }

  test('Lưu trữ: thông báo Đã lưu trữ có Hoàn tác; Xoá mở hộp xoá; Nhân bản mở hộp; tab Cài đặt không còn khối cũ', async () => {
    const f = mount('b2')
    const panel = await screen.findByRole('complementary', { name: 'Ngăn của Lan' })
    await userEvent.click(within(await more(panel, 'Lan')).getByRole('menuitem', { name: 'Xoá Lan…' }))
    expect(await screen.findByRole('alertdialog', { name: 'Xoá Lan?' })).toBeTruthy()
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Huỷ' }))
    await userEvent.click(within(await more(panel, 'Lan')).getByRole('menuitem', { name: 'Nhân bản…' }))
    expect(await screen.findByRole('dialog', { name: 'Nhân bản Lan' })).toBeTruthy()
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Nhân bản Lan' })).getByRole('button', { name: 'Huỷ' }))
    expect(within(panel).queryByRole('region', { name: 'Quản lý bot' })).toBeNull()
    await userEvent.click(within(await more(panel, 'Lan')).getByRole('menuitem', { name: /Lưu trữ/ }))
    expect((await screen.findByRole('status')).textContent).toContain('Đã lưu trữ Lan')
    expect(f.calls.some(([k]) => k === 'bots.archive')).toBe(true)
  })

  test('sang bot khác thì ô Kèm ghi chú trong hộp Export không mang theo', async () => {
    const f = fakeRpc({ memory: { 'bot:b1': memView(['a', 'b']), 'bot:b2': memView(['c', 'd'], 's2') } })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (id: string) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId={id} /></RpcContext.Provider></QueryClientProvider>
    const { rerender } = render(ui('b1'))
    let panel = await screen.findByRole('complementary', { name: 'Ngăn của Aris' })
    await userEvent.click(within(await more(panel, 'Aris')).getByRole('menuitem', { name: 'Export cấu hình…' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: /Kèm 2 ghi chú riêng/ }))
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Export cấu hình Aris' })).getByRole('button', { name: 'Huỷ' }))
    rerender(ui('b2'))
    panel = await screen.findByRole('complementary', { name: 'Ngăn của Lan' })
    await userEvent.click(within(await more(panel, 'Lan')).getByRole('menuitem', { name: 'Export cấu hình…' }))
    expect((await screen.findByRole('checkbox', { name: /Kèm 2 ghi chú riêng/ }) as HTMLInputElement).checked).toBe(false)
  })

  test('Aris: menu có Nhân bản, Export nhưng không có Lưu trữ, Xoá', async () => {
    mount('b1')
    const panel = await screen.findByRole('complementary', { name: 'Ngăn của Aris' })
    const menu = await more(panel, 'Aris')
    expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Nhân bản…', 'Export cấu hình…'])
  })
})

test('?tab=ratings mở ngăn phải ở tab Đánh giá rồi xoá query, kể cả ở màn hẹp', async () => {
  const f = fakeRpc()
  const ratings = {
    summary: async () => ({ total: 0, up: 0, down: 0, withComment: 0, satisfaction: null, failed: 0, byDay: [], byBot: [], bySurface: [], needsReviewBots: 0 }),
    list: async () => ({ rows: [], next: null }), clear: async () => ({ ok: true as const }), prefill: async () => ({ message: '', rubric: '', testCaseId: null }),
  }
  Object.assign(f.rpc.bots, { ratings, improve: { get: async () => null, history: async () => [] } })
  const mm = window.matchMedia
  window.matchMedia = ((q: string) => ({ matches: q.includes('max-width: 1279px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never
  window.history.pushState({}, '', '/app/b1?tab=ratings')
  try {
    mount('b1', f)
    expect((await screen.findByRole('tab', { name: 'Đánh giá' })).getAttribute('aria-selected')).toBe('true')
    await waitFor(() => expect(location.search).toBe(''))
    expect(await screen.findByText('Chưa có đánh giá nào trong 30 ngày.')).toBeTruthy()
  } finally { window.matchMedia = mm; window.history.pushState({}, '', '/') }
})

test('mở hộp Bot mới ngay khi vào /app: tự chuyển sang bot đầu không đóng hộp; tự tay đổi bot thì đóng', async () => {
  history.replaceState(null, '', '/app')
  const f = fakeRpc()
  const list = f.rpc.bots.list
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  f.rpc.bots.list = (async (...a: Parameters<typeof list>) => { await gate; return list(...a) }) as typeof list
  const Routed = () => { const r = useRoute(); return <Shell botId={r.name === 'app' ? r.botId : null} /> }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Routed /></RpcContext.Provider></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo mới' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bot mới' }))
  await userEvent.type(await screen.findByLabelText('Tên bot'), 'Tín')
  act(() => release())
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  expect(screen.getByLabelText<HTMLInputElement>('Tên bot').value).toBe('Tín')
  act(() => { history.pushState(null, '', '/app/b2'); dispatchEvent(new PopStateEvent('popstate')) })
  await waitFor(() => expect(screen.queryByLabelText('Tên bot')).toBeNull())
})

test('?work= (GĐ 4): đầu trang có tên issue và nút về bảng; gửi đúng cuộc; ẩn chia sẻ và phiên mới; đổi bot thì bỏ', async () => {
  history.replaceState(null, '', '/app/b1?work=th9')
  const f = fakeRpc()
  const base = f.rpc.threads.history
  f.rpc.threads.history = (async (i: any) => ({ ...(await base(i)), ...(i.workThreadId ? { work: { tableId: 't1', rowId: 'r1', title: 'Sửa máy in' } } : {}) })) as never
  mount('b1', f)
  expect(await screen.findByText('Việc nền: Sửa máy in')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Về bảng' })).toBeTruthy()
  for (const name of [/Chia sẻ/, /Phiên mới/]) expect(screen.queryByRole('button', { name })).toBeNull()
  await userEvent.type(screen.getByLabelText('Tin nhắn'), 'thêm ý{Enter}')
  await waitFor(() => expect(f.calls.find(([k]) => k === 'threads.send')?.[1]).toMatchObject({ botId: 'b1', workThreadId: 'th9' }))
  await userEvent.click(screen.getByRole('button', { name: 'Về bảng' }))
  expect(location.pathname + location.search).toBe('/app/tables/t1?row=r1')
  history.replaceState(null, '', '/')
})
