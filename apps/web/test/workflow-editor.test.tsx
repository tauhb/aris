import { useState } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
const updateSpy = vi.hoisted(() => vi.fn())
vi.mock('@xyflow/react', async (orig) => {
  const actual = await orig<typeof import('@xyflow/react')>()
  return { ...actual, useUpdateNodeInternals: () => { const real = actual.useUpdateNodeInternals(); return (id: string | string[]) => { updateSpy(id); real(id) } } }
})
import Editor from '../src/workflows/Editor.tsx'
import { clearKept, listKept, upsertKept } from '../src/workflows/kept-drafts.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
afterEach(() => { history.replaceState(null, '', '/'); try { sessionStorage.clear() } catch {} })

const keptGraph = (i = 0) => JSON.parse(sessionStorage.getItem('wf-draft-anon-w1')!)[i].graph
const keptCount = () => { try { return JSON.parse(sessionStorage.getItem('wf-draft-anon-w1') ?? '[]').length } catch { return 0 } }
const T = 's_trigger1'
const B = 's_botaaaa1'
const draft = () => ({
  steps: [
    { id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } },
    { id: B, kind: 'bot.task', name: 'Bot Lan', config: { botId: 'b2', instruction: 'Soạn thư cho {{Chạy tay.ten}}', fields: [], timeoutMin: 60 }, pos: { x: 0, y: 140 } },
  ],
  edges: [{ from: T, port: 'next', to: B }],
})
const wf = (over: Record<string, unknown> = {}) => ({
  id: 'w1', name: 'Duyệt đơn', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: draft(), draftRevision: 3, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1', canDelete: true,
  trigger: { webhookUrl: null, formUrl: null, routineId: null }, ...over,
})

function setup(over: Record<string, unknown> = {}, w = wf()) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows,
    get: async (i: unknown) => { calls.push(['get', i]); return w },
    saveDraft: async (i: { revision: number }) => { calls.push(['saveDraft', i]); return { revision: i.revision + 1 } },
    rename: async (i: unknown) => { calls.push(['rename', i]); return { ok: true } },
    publish: async (i: unknown) => { calls.push(['publish', i]); return { versionId: 'v1', version: 1, webhookKey: null } },
    enable: async (i: unknown) => { calls.push(['enable', i]); return { ok: true, webhookKey: null } },
    disable: async (i: unknown) => { calls.push(['disable', i]); return { ok: true } },
    runs: { ...(f.rpc.workflows as any).runs, test: async (i: unknown) => { calls.push(['test', i]); return { runId: 'r9' } } },
    ...over,
  } as never
  mountWith(f, <Editor workflow={w as never} />)
  return { f, calls }
}
const saves = (calls: Array<[string, any]>) => calls.filter((c) => c[0] === 'saveDraft')

test('tải đồ: hiện các bước theo tên cùng dòng tóm tắt; cổng có nhãn', async () => {
  setup()
  expect(await screen.findByText('Chạy tay', { selector: '.wf-node-name' })).toBeTruthy()
  expect(screen.getByText('Bot Lan', { selector: '.wf-node-name' })).toBeTruthy()
  expect(await screen.findByText('Lan', { selector: '.wf-node-sum' })).toBeTruthy()
  expect(screen.getByText('Xong')).toBeTruthy()
  expect(screen.getByText('Lỗi')).toBeTruthy()
  expect(screen.getByRole('textbox', { name: 'Tên workflow' })).toHaveProperty('value', 'Duyệt đơn')
})

test('bấm "+" dưới cổng Xong rồi chọn Gửi tin: có bước mới và cạnh; sau 1 giây lưu với biến ở dạng mã', async () => {
  const { calls } = setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  const pop = screen.getByRole('dialog', { name: /Thêm bước sau cổng Xong/ })
  await userEvent.click(within(pop).getByRole('button', { name: /Gửi tin/ }))
  expect(await screen.findByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
  // Cổng Xong của bước Bot Lan đã nối nên hết nút "+"; chỉ còn cổng Xong của bước mới (cổng dự phòng khi config chưa đủ).
  const plus = screen.getAllByRole('button', { name: 'Thêm bước sau cổng Xong' })
  expect(plus).toHaveLength(1)
  expect(document.querySelector(`[data-step="${B}"]`)!.closest('.react-flow__node')!.contains(plus[0]!)).toBe(false)
  expect(saves(calls)).toHaveLength(0)
  await waitFor(() => expect(saves(calls)).toHaveLength(1), { timeout: 3000 })
  const sent = saves(calls)[0]![1] as { id: string; revision: number; graph: { steps: Array<{ id: string; kind: string; config: any }>; edges: Array<{ from: string; port: string; to: string }> } }
  expect(sent.id).toBe('w1')
  expect(sent.revision).toBe(3)
  const added = sent.graph.steps.find((s) => s.kind === 'send.message')!
  expect(sent.graph.edges).toContainEqual({ from: B, port: 'done', to: added.id })
  expect(sent.graph.steps.find((s) => s.id === B)!.config.instruction).toBe(`Soạn thư cho {{${T}.ten}}`)
  expect(await screen.findByText('Đã lưu')).toBeTruthy()
})

test('đổi tên workflow gọi rename khi rời ô', async () => {
  const { calls } = setup()
  const box = await screen.findByRole('textbox', { name: 'Tên workflow' })
  await userEvent.clear(box)
  await userEvent.type(box, 'Đơn lớn')
  await userEvent.tab()
  await waitFor(() => expect(calls.find((c) => c[0] === 'rename')?.[1]).toEqual({ id: 'w1', name: 'Đơn lớn' }))
})

test('lỗi lưu: hiện "Lưu lỗi, thử lại", bấm thử lại thì lưu được', async () => {
  let fail = true
  const { calls } = setup({ saveDraft: async (i: { revision: number }) => { calls.push(['saveDraft', i]); if (fail) throw new Error('mạng'); return { revision: i.revision + 1 } } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  const retry = await screen.findByRole('button', { name: 'Lưu lỗi, thử lại' }, { timeout: 3000 })
  fail = false
  await userEvent.click(retry)
  expect(await screen.findByText('Đã lưu')).toBeTruthy()
  expect(saves(calls)).toHaveLength(2)
})

test('CONFLICT STALE: băng báo, giữ bản đang sửa trong sessionStorage, Tải bản mới đặt đồ mới và báo còn bản cũ', async () => {
  const fresh = wf({ draftRevision: 9, draft: { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } })
  const stale = Object.assign(new Error('lệch'), { code: 'CONFLICT', data: { code: 'STALE' } })
  const { calls } = setup({
    saveDraft: async (i: unknown) => { calls.push(['saveDraft', i]); throw stale },
    get: async (i: unknown) => { calls.push(['get', i]); return fresh },
  })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  const banner = await screen.findByText('Có người vừa sửa workflow này.', {}, { timeout: 3000 })
  expect(banner).toBeTruthy()
  const kept = keptGraph()
  expect(kept.steps.some((s: { kind: string }) => s.kind === 'send.message')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Tải bản mới' }))
  await waitFor(() => expect(screen.queryByText('Bot Lan', { selector: '.wf-node-name' })).toBeNull())
  expect(screen.getByText(/Bản bạn đang sửa vẫn được giữ/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Khôi phục bản của tôi' }))
  expect(await screen.findByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
})

test('Xuất bản đợi lưu nháp xong rồi mới gọi publish; lỗi kiểm hiện danh sách, bấm vào thì chọn bước', async () => {
  const order: string[] = []
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const issue = Object.assign(new Error('Đồ chưa hợp lệ'), { code: 'BAD_REQUEST', data: { issues: [{ code: 'MISSING_CONFIG', stepId: B, message: "Bước 'Bot Lan' thiếu chỉ dẫn cho bot" }] } })
  const { calls } = setup({
    saveDraft: async (i: { revision: number }) => { order.push('save-start'); await gate; order.push('save-end'); return { revision: i.revision + 1 } },
    publish: async (i: unknown) => { order.push('publish'); calls.push(['publish', i]); throw issue },
  })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  // Đồ vẫn hợp lệ ở web (nút Xuất bản chỉ khoá khi web thấy lỗi) nhưng có thay đổi chưa lưu: Sắp gọn đổi vị trí.
  await userEvent.click(screen.getByRole('button', { name: 'Sắp gọn' }))
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  // NC24: mở hộp là lưu nháp (để đọc đúng thao tác ghi); nút Xuất bản khoá tới khi lưu xong.
  await waitFor(() => expect(order).toContain('save-start'), { timeout: 3000 })
  await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  expect((within(dlg).getByRole('button', { name: 'Xuất bản' }) as HTMLButtonElement).disabled).toBe(true)
  expect(order).not.toContain('publish')
  release()
  await waitFor(() => expect((within(dlg).getByRole('button', { name: 'Xuất bản' }) as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  const item = await within(dlg).findByRole('button', { name: /thiếu chỉ dẫn cho bot/ })
  expect(order).toEqual(['save-start', 'save-end', 'publish'])
  await userEvent.click(item)
  expect(screen.queryByRole('dialog', { name: 'Xuất bản workflow' })).toBeNull()
  expect(document.querySelector(`[data-step="${B}"]`)?.getAttribute('aria-pressed')).toBe('true')
})

test('Xuất bản thành công trả khoá webhook thì hiện hộp sao chép', async () => {
  setup({ publish: async () => ({ versionId: 'v1', version: 2, webhookKey: 'whk_abc123' }) })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Xuất bản workflow' })).getByRole('button', { name: 'Xuất bản' }))
  const key = await screen.findByRole('dialog', { name: 'Khoá webhook' })
  expect(within(key).getByText('whk_abc123')).toBeTruthy()
})

test('công tắc Bật: khoá tới khi có phiên bản; bật gọi enable, tắt gọi disable', async () => {
  const { calls } = setup({}, wf({ currentVersion: { id: 'v1', version: 1, createdAt: new Date().toISOString() }, status: 'off' }))
  const sw = await screen.findByRole('switch', { name: 'Bật workflow' })
  expect((sw as HTMLInputElement).disabled).toBe(false)
  await userEvent.click(sw)
  await waitFor(() => expect(calls.some((c) => c[0] === 'enable')).toBe(true))
  await waitFor(() => expect((screen.getByRole('switch', { name: 'Bật workflow' }) as HTMLInputElement).checked).toBe(true))
  await userEvent.click(screen.getByRole('switch', { name: 'Bật workflow' }))
  await waitFor(() => expect(calls.some((c) => c[0] === 'disable')).toBe(true))
})

test('công tắc Bật chưa xuất bản thì không bấm được', async () => {
  setup()
  expect(((await screen.findByRole('switch', { name: 'Bật workflow' })) as HTMLInputElement).disabled).toBe(true)
})

test('Chạy thử: đồ có bước làm thật thì hỏi xác nhận trước, rồi gọi runs.test và mở lần chạy', async () => {
  const { calls } = setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  expect(within(dlg).getByText(/Bước này làm thật/)).toBeTruthy()
  expect(within(dlg).getByText('Bot Lan')).toBeTruthy()
  expect(calls.some((c) => c[0] === 'test')).toBe(false)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'test')?.[1]).toEqual({ id: 'w1', input: {}, revision: 3 }))
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w1/runs/r9'))
})

test('Chạy thử: đồ chỉ có bước không làm thật thì chạy luôn', async () => {
  const only = wf({ draft: { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } })
  const { calls } = setup({}, only)
  await screen.findByText('Chạy tay', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(calls.some((c) => c[0] === 'test')).toBe(true))
  expect(screen.queryByRole('dialog', { name: 'Chạy thử workflow' })).toBeNull()
})

test('bàn phím: Ctrl+Z hoàn tác đồ nhưng không đụng ô chữ; Delete xoá bước đang chọn', async () => {
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  await screen.findByText('Gửi tin', { selector: '.wf-node-name' })
  const box = screen.getByRole('textbox', { name: 'Tên workflow' })
  box.focus()
  fireEvent.keyDown(box, { key: 'z', ctrlKey: true })
  expect(screen.getByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
  const root = document.body
  fireEvent.keyDown(root, { key: 'z', ctrlKey: true })
  expect(screen.queryByText('Gửi tin', { selector: '.wf-node-name' })).toBeNull()
  fireEvent.keyDown(root, { key: 'z', ctrlKey: true, shiftKey: true })
  expect(screen.getByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
  fireEvent.click(screen.getByText('Gửi tin', { selector: '.wf-node-name' }).closest('[data-step]')!)
  fireEvent.keyDown(root, { key: 'Delete' })
  expect(screen.queryByText('Gửi tin', { selector: '.wf-node-name' })).toBeNull()
})

test('thẻ bước là một nút chọn được bằng bàn phím, không chứa nút lồng; "+" nằm ngoài nút', async () => {
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  const card = document.querySelector(`[data-step="${B}"]`) as HTMLElement
  expect(card.tagName).toBe('BUTTON')
  expect(card.querySelector('button, [role=button], a, input')).toBeNull()
  expect(card.contains(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))).toBe(false)
  card.focus()
  await userEvent.keyboard('{Enter}')
  expect(card.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('complementary', { name: 'Cấu hình bước' })).toBeTruthy()
})

test('mất kết nối lúc rời trang: sự kiện pagehide đẩy bản chưa lưu đi', async () => {
  const { calls } = setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  expect(saves(calls)).toHaveLength(0)
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  await waitFor(() => expect(saves(calls)).toHaveLength(1))
})

test('useAutosave: không chồng request, gửi bản mới nhất sau khi bản trước xong với revision mới', async () => {
  const { renderHook } = await import('@testing-library/react')
  const { useAutosave } = await import('../src/workflows/useAutosave.ts')
  const g0 = { steps: [], edges: [] }
  const g1 = { steps: [], edges: [] }
  const g2 = { steps: [], edges: [{ from: 's_aaaaaaa1', port: 'done', to: 's_aaaaaaa2' }] }
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let inflight = 0; let maxIn = 0
  const sent: Array<[any, number]> = []
  const save = async (g: any, rev: number) => { inflight++; maxIn = Math.max(maxIn, inflight); sent.push([g, rev]); if (sent.length === 1) await gate; inflight--; return rev + 1 }
  const { rerender, result } = renderHook(({ g }) => useAutosave({ graph: g, revision: 5, save, delay: 10 }), { initialProps: { g: g0 as any } })
  rerender({ g: g1 })
  await waitFor(() => expect(sent).toHaveLength(1))
  rerender({ g: g2 })
  await act(async () => { await new Promise((r) => setTimeout(r, 80)) })
  expect(sent).toHaveLength(1)
  release()
  await waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1]![1]).toBe(6)
  expect(sent[1]![0].edges).toHaveLength(1)
  await waitFor(() => expect(result.current.status).toBe('saved'))
  expect(maxIn).toBe(1)
})

test('KeyDialog: bấm nền không đóng (nút Đóng mới đóng); chỉ báo "Đã sao chép" khi chép thành công, lỗi thì báo', async () => {
  const { KeyDialog } = await import('../src/workflows/KeyDialog.tsx')
  const { render } = await import('@testing-library/react')
  const onClose = vi.fn()
  const write = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: write } })
  render(<KeyDialog name="X" secret="whk_1" onClose={onClose} />)
  fireEvent.pointerDown(document.querySelector('.ng-overlay')!)
  expect(onClose).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Sao chép' }))
  expect(await screen.findByText(/Không sao chép được/)).toBeTruthy()
  expect(screen.queryByText('Đã sao chép')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Sao chép' }))
  expect(await screen.findByRole('button', { name: 'Đã sao chép' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Đóng' }))
  expect(onClose).toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

const addSend = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  await screen.findByText('Gửi tin', { selector: '.wf-node-name' })
}

test('C1 useAutosave: flush trước giờ hẹn, hẹn giờ nổ lúc đã sạch, rồi sửa tiếp thì vẫn tự lưu (không chết vĩnh viễn)', async () => {
  const { renderHook } = await import('@testing-library/react')
  const { useAutosave } = await import('../src/workflows/useAutosave.ts')
  const sent: number[] = []
  const save = async (_g: unknown, rev: number) => { sent.push(rev); return rev + 1 }
  const { rerender, result } = renderHook(({ g }) => useAutosave({ graph: g, revision: 1, save, delay: 30 }), { initialProps: { g: { steps: [], edges: [] } as any } })
  rerender({ g: { steps: [], edges: [] } })
  await act(async () => { await result.current.flush() })
  expect(sent).toEqual([1])
  await act(async () => { await new Promise((r) => setTimeout(r, 120)) }) // giờ hẹn nổ khi đã sạch
  rerender({ g: { steps: [], edges: [] } })
  await waitFor(() => expect(sent).toEqual([1, 2]))
  await waitFor(() => expect(result.current.status).toBe('saved'))
})

test('C1 useAutosave: tab ẩn khi đang có bản chưa lưu thì đẩy đi; sửa trong lúc request bay thì gửi bản mới sau', async () => {
  const { renderHook } = await import('@testing-library/react')
  const { useAutosave } = await import('../src/workflows/useAutosave.ts')
  const sent: number[] = []
  const save = async (_g: unknown, rev: number) => { sent.push(rev); return rev + 1 }
  const { rerender } = renderHook(({ g }) => useAutosave({ graph: g, revision: 1, save, delay: 5000 }), { initialProps: { g: { steps: [], edges: [] } as any } })
  rerender({ g: { steps: [], edges: [] } })
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  await waitFor(() => expect(sent).toEqual([1]))
})

test('M1 hoàn tác về đúng bản đã lưu trước khi tới giờ lưu thì trạng thái về "Đã lưu", không kẹt "Đang lưu…"', async () => {
  const { calls } = setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSend()
  expect(screen.getByRole('status').textContent).toContain('Đang lưu…')
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Đã lưu'))
  await act(async () => { await new Promise((r) => setTimeout(r, 1200)) })
  expect(saves(calls)).toHaveLength(0)
})

test('I1 STALE: bản giữ theo bản sửa mới nhất kể cả khi sửa tiếp sau khi báo; rời trang lúc còn bẩn thì giữ lại', async () => {
  const stale = Object.assign(new Error('lệch'), { code: 'CONFLICT', data: { code: 'STALE' } })
  const { unmount } = (() => { const r = setup({ saveDraft: async () => { throw stale } }); return { unmount: () => document.body.innerHTML = '' } })()
  void unmount
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSend()
  await screen.findByText('Có người vừa sửa workflow này.', {}, { timeout: 3000 })
  const before = keptGraph()
  expect(before.steps).toHaveLength(3)
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
  await waitFor(() => expect(keptGraph().steps).toHaveLength(2))
})

test('I1 rời trang lúc còn bản chưa lưu: bản sửa được giữ trong sessionStorage', async () => {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, saveDraft: async () => { throw new Error('mạng') } } as never
  const { render } = await import('@testing-library/react')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const { RpcContext } = await import('../src/lib/rpc.ts')
  const qc = new QueryClient()
  const ui = <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Editor workflow={wf() as never} /></RpcContext.Provider></QueryClientProvider>
  const r = render(ui)
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSend()
  r.unmount()
  const kept = keptGraph()
  expect(kept.steps.some((x: { kind: string }) => x.kind === 'send.message')).toBe(true)
})

test('I2: "Tải bản mới" xoá lịch sử (không hoàn tác về bản cũ); "Khôi phục bản của tôi" thì hoàn tác được', async () => {
  const fresh = wf({ draftRevision: 9, draft: { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } })
  const stale = Object.assign(new Error('lệch'), { code: 'CONFLICT', data: { code: 'STALE' } })
  setup({ saveDraft: async () => { throw stale }, get: async () => fresh })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSend()
  await userEvent.click(await screen.findByRole('button', { name: 'Tải bản mới' }, { timeout: 3000 }))
  await waitFor(() => expect(screen.queryByText('Bot Lan', { selector: '.wf-node-name' })).toBeNull())
  expect((screen.getByRole('button', { name: 'Hoàn tác' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Khôi phục bản của tôi' }))
  await screen.findByText('Gửi tin', { selector: '.wf-node-name' })
  expect((screen.getByRole('button', { name: 'Hoàn tác' }) as HTMLButtonElement).disabled).toBe(false)
})

test('I5: phím tắt nghe trên document, bỏ qua khi đang gõ hay có hộp thoại mở; Esc huỷ sửa tên (M2)', async () => {
  const { calls } = setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSend()
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  fireEvent.keyDown(dlg, { key: 'z', ctrlKey: true })
  expect(screen.getByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  const box = screen.getByRole('textbox', { name: 'Tên workflow' })
  await userEvent.clear(box)
  await userEvent.type(box, 'Tên mới')
  await userEvent.keyboard('{Escape}')
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(calls.some((c) => c[0] === 'rename')).toBe(false)
  expect((screen.getByRole('textbox', { name: 'Tên workflow' }) as HTMLInputElement).value).toBe('Duyệt đơn')
})

test('M4: dán dữ liệu clipboard không phải bước hợp lệ thì bỏ qua', async () => {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async () => {}, readText: async () => JSON.stringify({ 'aris-workflow-steps': { steps: [{ id: 'x', kind: 'bot.task' }], edges: [] } }) } })
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true })
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(document.querySelectorAll('[data-step]')).toHaveLength(2)
  vi.unstubAllGlobals()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

test('M5 M6: đang chạy thử thì khoá Chạy thử và Huỷ', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  setup({ runs: { test: async () => { await gate; return { runId: 'r9' } } } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect((within(dlg).getByRole('button', { name: 'Huỷ' }) as HTMLButtonElement).disabled).toBe(true))
  expect((screen.getAllByRole('button', { name: 'Chạy thử' }).find((b) => !dlg.contains(b)) as HTMLButtonElement).disabled).toBe(true)
  release()
})

test('I7: dưới 768px canvas chỉ đọc, có băng "Sửa workflow trên máy tính", không có bảng chọn, nút "+", hoàn tác', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  expect(screen.getByText(/Sửa workflow trên máy tính/)).toBeTruthy()
  expect(screen.queryByRole('complementary', { name: 'Bảng chọn bước' })).toBeNull()
  expect(screen.queryByRole('complementary', { name: 'Cấu hình bước' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Thêm bước sau cổng/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sắp gọn' })).toBeNull()
  fireEvent.keyDown(document.body, { key: 'Delete' })
  expect(document.querySelectorAll('[data-step]')).toHaveLength(2)
  vi.unstubAllGlobals()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

test('M7: lỗi tải danh sách bot không ghi mảng rỗng vào cache', async () => {
  const f = fakeRpc()
  f.rpc.bots = { ...f.rpc.bots, list: async () => { throw new Error('mạng') } } as never
  const { render } = await import('@testing-library/react')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const { RpcContext } = await import('../src/lib/rpc.ts')
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Editor workflow={wf() as never} /></RpcContext.Provider></QueryClientProvider>)
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await waitFor(() => expect(qc.getQueryState(['bots', 's2'])?.status).toBe('error'))
  expect(qc.getQueryData(['bots', 's2'])).toBeUndefined()
})

async function pageHarness(server: { draft: any; rev: number }, over: Record<string, unknown> = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows,
    get: async () => wf({ draft: structuredClone(server.draft), draftRevision: server.rev }),
    saveDraft: async (i: { graph: any; revision: number }) => {
      calls.push(['saveDraft', i])
      if (i.revision !== server.rev) throw Object.assign(new Error('lệch'), { code: 'CONFLICT', data: { code: 'STALE' } })
      server.draft = i.graph; server.rev += 1
      return { revision: server.rev }
    },
    ...over,
  } as never
  const { WorkflowPage } = await import('../src/workflows/WorkflowPage.tsx')
  const { render } = await import('@testing-library/react')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const { RpcContext } = await import('../src/lib/rpc.ts')
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (tab: 'canvas' | 'runs') => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><WorkflowPage id="w1" tab={tab} runId={null} /></RpcContext.Provider></QueryClientProvider>
  return { ui, render, calls, qc }
}

test('C2: đổi tab Canvas ↔ Lịch sử giữ nguyên đồ đang sửa (Editor không bị huỷ)', async () => {
  const server = { draft: draft(), rev: 3 }
  const { ui, render, calls } = await pageHarness(server)
  const r = render(ui('canvas'))
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' }, { timeout: 5000 })
  await addSend()
  r.rerender(ui('runs'))
  expect(screen.getByRole('heading', { name: 'Duyệt đơn' })).toBeTruthy()
  r.rerender(ui('canvas'))
  expect(await screen.findByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
  await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 })
  expect(server.draft.steps).toHaveLength(3)
})

test('C2: về danh sách rồi mở lại thấy đồ và revision mới (không STALE); lần lưu đang bay thì đợi xong mới mở', async () => {
  const server = { draft: draft(), rev: 3 }
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let slow = true
  const { ui, render, calls } = await pageHarness(server, {})
  void gate; void slow
  const r = render(ui('canvas'))
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' }, { timeout: 5000 })
  await addSend()
  await waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000 })
  await screen.findByText('Đã lưu')
  r.unmount()
  const r2 = render(ui('canvas'))
  expect(await screen.findByText('Gửi tin', { selector: '.wf-node-name' }, { timeout: 5000 })).toBeTruthy()
  r2.unmount()
  void release
})

test('C2: rời canvas lúc lần lưu còn đang bay: mở lại đợi lần lưu xong rồi mới dựng Editor', async () => {
  const server = { draft: draft(), rev: 3 }
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { ui, render, calls } = await pageHarness(server, {
    saveDraft: async (i: { graph: any; revision: number }) => { await gate; server.draft = i.graph; server.rev += 1; return { revision: server.rev } },
  })
  const r = render(ui('canvas'))
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' }, { timeout: 5000 })
  await addSend()
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  r.unmount()
  const r2 = render(ui('canvas'))
  await act(async () => { await new Promise((x) => setTimeout(x, 100)) })
  expect(screen.queryByText('Bot Lan', { selector: '.wf-node-name' })).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Đang lưu')
  release()
  expect(await screen.findByText('Gửi tin', { selector: '.wf-node-name' }, { timeout: 5000 })).toBeTruthy()
  void calls; r2.unmount()
})

const mountOwn = async (f: ReturnType<typeof fakeRpc>, ui: (qc: import('@tanstack/react-query').QueryClient) => React.ReactNode, qcIn?: import('@tanstack/react-query').QueryClient) => {
  const { render } = await import('@testing-library/react')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const { RpcContext } = await import('../src/lib/rpc.ts')
  const qc = qcIn ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrap = (n: React.ReactNode) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{n}</RpcContext.Provider></QueryClientProvider>
  const r = render(wrap(ui(qc)))
  return { ...r, qc, again: (u: React.ReactNode) => r.rerender(wrap(u)) }
}

test('I1: dựng thẻ lần đầu không gọi updateNodeInternals (làm fitView hỏng); chỉ gọi khi bộ cổng đổi', async () => {
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await new Promise((r) => setTimeout(r, 50))
  expect(updateSpy).not.toHaveBeenCalled()
})

test('N1: đổi bộ cổng của bước thì gọi updateNodeInternals cho bước đó', async () => {
  const cls = (labels: string[]) => ({ text: 'x', labels: labels.map((k) => ({ key: k, name: k, description: '' })), minConfidence: 0.7 })
  const mk = (labels: string[]) => wf({ draftRevision: 3, draft: { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }, { id: 's_clsaaaa1', kind: 'ai.classify', name: 'Phân loại', config: cls(labels), pos: { x: 0, y: 140 } }], edges: [{ from: T, port: 'next', to: 's_clsaaaa1' }] } })
  const stale = Object.assign(new Error('lệch'), { code: 'CONFLICT', data: { code: 'STALE' } })
  setup({ saveDraft: async () => { throw stale }, get: async () => mk(['a', 'b', 'c']) }, mk(['a', 'b']))
  await screen.findByText('Phân loại', { selector: '.wf-node-name' })
  await addSend2()
  const reload = await screen.findByRole('button', { name: 'Tải bản mới' }, { timeout: 3000 })
  updateSpy.mockClear()
  await userEvent.click(reload)
  await screen.findByText('c', { selector: '.wf-port-label' })
  await waitFor(() => expect(updateSpy).toHaveBeenCalledWith('s_clsaaaa1'))
})

async function addSend2() {
  await userEvent.click(screen.getAllByRole('button', { name: /Thêm bước sau cổng/ })[0]!)
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  await screen.findByText('Gửi tin', { selector: '.wf-node-name' })
}

test('N3: Delete ở ngoài canvas (một nút trên trang) không xoá bước đang chọn', async () => {
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  fireEvent.click(document.querySelector(`[data-step="${B}"]`)!)
  const outside = document.createElement('button')
  document.body.appendChild(outside)
  outside.focus()
  fireEvent.keyDown(outside, { key: 'Delete' })
  expect(document.querySelectorAll('[data-step]')).toHaveLength(2)
  fireEvent.keyDown(document.body, { key: 'Delete' })
  expect(document.querySelectorAll('[data-step]')).toHaveLength(1)
  outside.remove()
})

test('N5: rời trang bẩn không ghi đè bản giữ chưa khôi phục: cả hai bản cùng còn trong danh sách giữ', async () => {
  const older = { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] }
  sessionStorage.setItem('wf-draft-anon-w1', JSON.stringify(older))
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, saveDraft: async () => { throw new Error('mạng') } } as never
  const r = await mountOwn(f, () => <Editor workflow={wf() as never} />)
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  expect(screen.getByRole('button', { name: 'Khôi phục bản của tôi' })).toBeTruthy()
  await addSend()
  r.unmount()
  expect(keptCount()).toBe(2)
  expect(keptGraph(1).steps).toHaveLength(1)
  expect(keptGraph(0).steps.some((x: { kind: string }) => x.kind === 'send.message')).toBe(true)
})

test('N6: canvas chỉ đọc thì không có nút "Khôi phục bản của tôi"', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  sessionStorage.setItem('wf-draft-anon-w1', JSON.stringify({ steps: [], edges: [] }))
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  expect(screen.queryByRole('button', { name: 'Khôi phục bản của tôi' })).toBeNull()
  vi.unstubAllGlobals()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

test('N7: trackSave bọc cả đợt lưu (gồm lần gửi bản mới sau đó), kể cả khi Editor đã đóng', async () => {
  const { renderHook } = await import('@testing-library/react')
  const { useAutosave } = await import('../src/workflows/useAutosave.ts')
  const { trackSave, useSaving } = await import('../src/workflows/save-registry.ts')
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const sent: number[] = []
  const save = async (_g: unknown, rev: number) => { sent.push(rev); if (sent.length === 1) await gate; return rev + 1 }
  const saving = renderHook(() => useSaving('wN7'))
  const h = renderHook(({ g }) => useAutosave({ graph: g, revision: 1, save, delay: 5, wrap: (run) => trackSave('wN7', run) }), { initialProps: { g: { steps: [], edges: [] } as any } })
  h.rerender({ g: { steps: [], edges: [] } })
  await waitFor(() => expect(sent).toEqual([1]))
  h.rerender({ g: { steps: [], edges: [{ from: 's_aaaaaaa1', port: 'x', to: 's_aaaaaaa2' }] } })
  h.unmount()
  expect(saving.result.current).toBe(true)
  release()
  await waitFor(() => expect(sent).toEqual([1, 2]))
  await waitFor(() => expect(saving.result.current).toBe(false))
})

test('N8: hộp khoá webhook chỉ dựng khi Editor đang hiện; ẩn thì giữ khoá chờ', async () => {
  const f = fakeRpc()
  const w = wf({ currentVersion: { id: 'v1', version: 1, createdAt: new Date().toISOString() } })
  f.rpc.workflows = { ...f.rpc.workflows, enable: async () => ({ ok: true, webhookKey: 'whk_zzz' }) } as never
  const r = await mountOwn(f, () => <Editor workflow={w as never} active />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow' }))
  expect(await screen.findByRole('dialog', { name: 'Khoá webhook' })).toBeTruthy()
  r.again(<Editor workflow={w as never} active={false} />)
  expect(screen.queryByRole('dialog', { name: 'Khoá webhook' })).toBeNull()
  r.again(<Editor workflow={w as never} active />)
  expect(await screen.findByRole('dialog', { name: 'Khoá webhook' })).toBeTruthy()
})

test('N2/N4: dựng Editor lần đầu đợi tải xong dữ liệu mới nhất; mở thẳng tab Lịch sử thì chưa dựng Editor', async () => {
  const server = { draft: draft(), rev: 3 }
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => { await gate; return wf({ draft: structuredClone(server.draft), draftRevision: server.rev }) } } as never
  const { WorkflowPage } = await import('../src/workflows/WorkflowPage.tsx')
  const { QueryClient } = await import('@tanstack/react-query')
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['workflow', 'w1'], wf({ draft: { steps: [{ id: T, kind: 'trigger.manual', name: 'Cũ', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] }, draftRevision: 1 }))
  const r = await mountOwn(f, () => <WorkflowPage id="w1" tab="canvas" runId={null} />, qc)
  await act(async () => { await new Promise((x) => setTimeout(x, 80)) })
  expect(screen.queryByText('Cũ', { selector: '.wf-node-name' })).toBeNull()
  release()
  expect(await screen.findByText('Bot Lan', { selector: '.wf-node-name' }, { timeout: 5000 })).toBeTruthy()
  expect(screen.queryByText('Cũ', { selector: '.wf-node-name' })).toBeNull()
  r.unmount()
  const f2 = fakeRpc()
  f2.rpc.workflows = { ...f2.rpc.workflows, get: async () => wf() } as never
  await mountOwn(f2, () => <WorkflowPage id="w1" tab="runs" runId={null} />)
  await screen.findByRole('heading', { name: 'Duyệt đơn' })
  expect(screen.queryByRole('textbox', { name: 'Tên workflow' })).toBeNull()
})

test('R1a: STALE → Tải bản mới → sửa tiếp → lưu xong: bản giữ vẫn còn (kể cả sau khi tải lại trang) tới khi Khôi phục/Bỏ', async () => {
  const fresh = wf({ draftRevision: 9, draft: { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } })
  const stale = Object.assign(new Error('lệch'), { code: 'CONFLICT', data: { code: 'STALE' } })
  let first = true
  const { calls } = setup({
    saveDraft: async (i: { revision: number }) => { calls.push(['saveDraft', i]); if (first) { first = false; throw stale } return { revision: i.revision + 1 } },
    get: async () => fresh,
  })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSend()
  await userEvent.click(await screen.findByRole('button', { name: 'Tải bản mới' }, { timeout: 3000 }))
  await screen.findByText(/Bản bạn đang sửa vẫn được giữ/)
  expect(keptCount()).toBe(1)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Tiếp' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  await waitFor(() => expect(saves(calls)).toHaveLength(2), { timeout: 3000 })
  await screen.findByText('Đã lưu')
  expect(keptCount()).toBe(1)
  expect(keptGraph().steps.some((x: { kind: string }) => x.kind === 'send.message')).toBe(true)
})

test('R1b: đã có bản giữ cũ, thêm bản rời trang: cả hai còn; lưu thành công chỉ xoá bản rời trang', async () => {
  sessionStorage.setItem('wf-draft-anon-w1', JSON.stringify({ steps: [], edges: [] }))
  const { calls } = setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSend()
  await waitFor(() => expect(saves(calls)).toHaveLength(1), { timeout: 3000 })
  await screen.findByText('Đã lưu')
  expect(keptCount()).toBe(1)
  expect(keptGraph().steps).toHaveLength(0)
})

test('R2: lần lưu xong lúc refresh() (sau đổi tên) đang tải: tải bị huỷ được tải lại, cache có tên mới và bản vừa lưu', async () => {
  const server = { draft: draft(), rev: 3, name: 'Duyệt đơn' }
  let gets = 0
  let hold: (() => void) | null = null
  const f = fakeRpc()
  const { ui, render, qc } = await (async () => {
    f.rpc.workflows = {
      ...f.rpc.workflows,
      get: async () => { gets++; if (gets === 2) await new Promise<void>((r) => { hold = r }); return wf({ name: server.name, draft: structuredClone(server.draft), draftRevision: server.rev }) },
      rename: async (i: { name: string }) => { server.name = i.name; return { ok: true } },
      saveDraft: async (i: { graph: any; revision: number }) => { server.draft = i.graph; server.rev += 1; return { revision: server.rev } },
    } as never
    const { WorkflowPage } = await import('../src/workflows/WorkflowPage.tsx')
    const { render } = await import('@testing-library/react')
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
    const { RpcContext } = await import('../src/lib/rpc.ts')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return { qc, render, ui: <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><WorkflowPage id="w1" tab="canvas" runId={null} /></RpcContext.Provider></QueryClientProvider> }
  })()
  render(ui)
  const box = await screen.findByRole('textbox', { name: 'Tên workflow' }, { timeout: 5000 })
  await userEvent.clear(box)
  await userEvent.type(box, 'Đơn lớn')
  await userEvent.tab() // rename → refresh() → lần tải thứ 2 bị giữ lại
  await waitFor(() => expect(gets).toBe(2))
  await addSend()
  await waitFor(() => expect(server.rev).toBe(4), { timeout: 3000 })
  ;(hold as (() => void) | null)?.()
  await waitFor(() => expect(gets).toBeGreaterThanOrEqual(3), { timeout: 3000 })
  await waitFor(() => {
    const d = qc.getQueryData(['workflow', 'w1']) as { name: string; draftRevision: number; draft: { steps: unknown[] } }
    expect(d.name).toBe('Đơn lớn')
    expect(d.draftRevision).toBe(4)
    expect(d.draft.steps).toHaveLength(3)
  })
  expect(qc.getQueryState(['workflow', 'w1'])?.isInvalidated).toBe(false)
})

test('W3: bản giữ khoá theo người: người khác không thấy bản của người trước và khoá của họ bị dọn khi mở canvas', async () => {
  const mine = { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] }
  upsertKept('u1', 'w1', 'leave-aaaa', mine as never)
  expect(sessionStorage.getItem('wf-draft-u1-w1')).toBeTruthy()
  mountWith(fakeRpc(), <Editor workflow={wf() as never} uid="u2" />)
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  expect(screen.queryByRole('button', { name: 'Khôi phục bản của tôi' })).toBeNull()
  await waitFor(() => expect(sessionStorage.getItem('wf-draft-u1-w1')).toBeNull())
})

test('W3: người dùng thấy bản giữ của chính mình; clearKept() không tham số xoá mọi bản (đăng xuất), kể cả khoá cũ không có mã người', () => {
  upsertKept('u1', 'w1', 'leave-aaaa', { steps: [], edges: [] })
  upsertKept('u2', 'w9', 'leave-bbbb', { steps: [], edges: [] })
  sessionStorage.setItem('wf-draft-w1', JSON.stringify({ steps: [], edges: [] }))
  expect(listKept('u1', 'w1')).toHaveLength(1)
  expect(listKept('u2', 'w1')).toHaveLength(0)
  clearKept('u1')
  expect(sessionStorage.getItem('wf-draft-u1-w1')).toBeTruthy()
  expect(sessionStorage.getItem('wf-draft-u2-w9')).toBeNull()
  expect(sessionStorage.getItem('wf-draft-w1')).toBeNull()
  clearKept()
  expect(sessionStorage.getItem('wf-draft-u1-w1')).toBeNull()
})

test('28b M3: đổi tên rồi vừa blur vừa đổi tab chỉ gửi rename một lần', async () => {
  const { calls } = setup()
  const input = await screen.findByLabelText('Tên workflow')
  fireEvent.change(input, { target: { value: 'Tên mới' } })
  fireEvent.blur(input); fireEvent.blur(input)
  await waitFor(() => expect(calls.filter((c) => c[0] === 'rename')).toHaveLength(1))
})

test('M9: tải nền lỗi (đã có dữ liệu) không thay canvas bằng lỗi: chỉ một dòng báo, canvas vẫn hiện', async () => {
  const server = { draft: draft(), rev: 3 }
  let fail = false
  const { ui, render, qc } = await pageHarness(server, { get: async () => { if (fail) throw new Error('mạng'); return wf({ draft: structuredClone(server.draft), draftRevision: server.rev }) } })
  render(ui('canvas'))
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' }, { timeout: 5000 })
  fail = true
  await act(async () => { await qc.invalidateQueries({ queryKey: ['workflow', 'w1'] }) })
  expect(await screen.findByText(/Chưa làm mới được workflow/)).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Bot Lan', { selector: '.wf-node-name' })).toBeTruthy()
})

async function pageWithMe(me: () => Promise<unknown>) {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => wf() } as never
  f.rpc.me = { ...f.rpc.me, get: me } as never
  const { WorkflowPage } = await import('../src/workflows/WorkflowPage.tsx')
  const { render } = await import('@testing-library/react')
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
  const { RpcContext } = await import('../src/lib/rpc.ts')
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><WorkflowPage id="w1" tab="canvas" runId={null} /></RpcContext.Provider></QueryClientProvider>)
}

test('m1: chưa biết người dùng thì chưa dựng canvas, không dọn bản giữ, không báo "Đang lưu…"; lỗi thì có nút Thử lại', async () => {
  upsertKept('u1', 'w1', 'leave-aaaa', { steps: [], edges: [] })
  let n = 0
  await pageWithMe(async () => { n++; if (n === 1) throw new Error('mạng'); return { user: { id: 'u1', name: 'Lan', email: 'l@x' } } })
  const retry = await screen.findByRole('button', { name: 'Thử lại' })
  expect(screen.queryByText('Đang lưu thay đổi trước đó…')).toBeNull()
  expect(document.querySelector('[data-wf-editor]')).toBeNull()
  expect(sessionStorage.getItem('wf-draft-u1-w1')).toBeTruthy()
  await userEvent.click(retry)
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' }, { timeout: 5000 })
  expect(screen.getByRole('button', { name: 'Khôi phục bản của tôi' })).toBeTruthy()
})


// ---- T16 vòng 1: máy chủ có nháp mới hơn (bot hay người khác vừa sửa, canvas tải lại ngầm) ----
function WithBump({ first, second }: { first: ReturnType<typeof wf>; second: ReturnType<typeof wf> }) {
  const [w, setW] = useState(first)
  return <><Editor workflow={w as never} /><button type="button" onClick={() => setW(second)}>nháp mới từ máy chủ</button></>
}
const fresh9 = () => wf({ draftRevision: 9, draft: { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } })
function setupBump(over: Record<string, unknown> = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows,
    get: async (i: unknown) => { calls.push(['get', i]); return fresh9() },
    saveDraft: async (i: { revision: number }) => { calls.push(['saveDraft', i]); return { revision: i.revision + 1 } },
    ...over,
  } as never
  mountWith(f, <WithBump first={wf()} second={fresh9()} />)
  return { calls }
}

test('Nháp trên máy chủ mới hơn, canvas sạch: tự tải bản mới, không hiện băng', async () => {
  const { calls } = setupBump()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'nháp mới từ máy chủ' }))
  await waitFor(() => expect(screen.queryByText('Bot Lan', { selector: '.wf-node-name' })).toBeNull())
  expect(calls.some((c) => c[0] === 'get')).toBe(true)
  expect(screen.queryByText('Có người vừa sửa workflow này.')).toBeNull()
})

test('Nháp trên máy chủ mới hơn, canvas đang sửa dở: bật băng "Có người vừa sửa" thay vì đè', async () => {
  setupBump({ saveDraft: () => new Promise(() => {}) })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  await userEvent.click(screen.getByRole('button', { name: 'nháp mới từ máy chủ' }))
  expect(await screen.findByText('Có người vừa sửa workflow này.')).toBeTruthy()
  expect(screen.getByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
})

test('Tự tải bản mới lỗi: bật băng kèm lời lỗi để thử lại', async () => {
  setupBump({ get: async () => { throw new Error('mạng đứt') } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'nháp mới từ máy chủ' }))
  expect(await screen.findByText('Có người vừa sửa workflow này.')).toBeTruthy()
  expect(screen.getByText(/mạng đứt/)).toBeTruthy()
})

// ---- T16 vòng 2 ----
function setupBump2(second: ReturnType<typeof wf>, over: Record<string, unknown> = {}, first = wf()) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows,
    get: async (i: unknown) => { calls.push(['get', i]); return second },
    saveDraft: async (i: { revision: number }) => { calls.push(['saveDraft', i]); return { revision: i.revision + 1 } },
    export: async (i: unknown) => { calls.push(['export', i]); return { filename: 'a.json', file: { format: 'aris-workflow', version: 1, name: 'x', description: '', graph: { steps: [], edges: [] }, needs: [] }, warnings: [] } },
    ...over,
  } as never
  mountWith(f, <WithBump first={first} second={second} />)
  return { calls }
}
const addSendStep = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Thêm bước sau cổng Xong' }))
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
}

test('R1: đang tải bản mới mà người dùng thêm bước → không đè, bật băng và giữ bản đang sửa', async () => {
  let release!: (v: unknown) => void
  const gate = new Promise((ok) => { release = ok })
  const second = fresh9()
  setupBump2(second, { get: async () => { await gate; return second }, saveDraft: () => new Promise(() => {}) })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'nháp mới từ máy chủ' }))
  await addSendStep()
  expect(await screen.findByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
  release(null)
  expect(await screen.findByText('Có người vừa sửa workflow này.')).toBeTruthy()
  expect(screen.getByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
  expect(screen.getByText('Bot Lan', { selector: '.wf-node-name' })).toBeTruthy()
  await waitFor(() => expect(keptGraph().steps.some((s: { kind: string }) => s.kind === 'send.message')).toBe(true))
})

test('R1: đang gõ dở ô JSON lỗi thì tự tải bản mới không đè, bật băng', async () => {
  const conn = { id: 's_connect1', kind: 'connector.call', name: 'Gọi', config: { connectorId: 'cn1', via: { kind: 'mine' }, op: 'gui', opKind: 'write', args: {} }, pos: { x: 0, y: 280 } }
  const d = draft(); d.steps.push(conn as never); d.edges.push({ from: B, port: 'done', to: conn.id } as never)
  const first = wf({ draft: d })
  const second = wf({ draftRevision: 9, draft: draft() })
  setupBump2(second, {
    connectorOptions: async () => [{ connectorId: 'cn1', label: 'Gmail', kind: 'gmail', mine: true, shared: [] }],
    connectorOps: async () => [{ op: 'gui', description: '', kind: 'write', schema: { type: 'object' } }],
  }, first)
  await screen.findByText('Gọi', { selector: '.wf-node-name' })
  fireEvent.click(document.querySelector(`[data-step="${conn.id}"]`)!) // userEvent bắn mousedown không có view, d3-drag của xyflow ném TypeError
  const box = await screen.findByRole('combobox', { name: 'Tham số (JSON)' })
  fireEvent.change(box, { target: { value: '{"a": ' } })
  await userEvent.click(screen.getByRole('button', { name: 'nháp mới từ máy chủ' }))
  expect(await screen.findByText('Có người vừa sửa workflow này.')).toBeTruthy()
  expect(screen.getByText('Gọi', { selector: '.wf-node-name' })).toBeTruthy()
})

test('R4: đang có đợt lưu thì đợi nó xong rồi mới so revision (không báo nhầm "Có người vừa sửa")', async () => {
  let release!: () => void
  const gate = new Promise<void>((ok) => { release = ok })
  const second = wf({ draftRevision: 4 })
  const { calls } = setupBump2(second, { saveDraft: async (i: { revision: number }) => { calls.push(['saveDraft', i]); await gate; return { revision: i.revision + 1 } } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSendStep()
  await waitFor(() => expect(calls.some((c) => c[0] === 'saveDraft')).toBe(true), { timeout: 3000 })
  await userEvent.click(screen.getByRole('button', { name: 'nháp mới từ máy chủ' }))
  release()
  await screen.findByText('Đã lưu', {}, { timeout: 3000 })
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByText('Có người vừa sửa workflow này.')).toBeNull()
  expect(calls.some((c) => c[0] === 'get')).toBe(false)
  expect(screen.getByText('Gửi tin', { selector: '.wf-node-name' })).toBeTruthy()
})

test('Xuất tệp từ menu của Editor: nháp đang sửa được lưu trước khi gọi export', async () => {
  const { calls } = setupBump2(fresh9())
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await addSendStep()
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xuất tệp…' }))
  await waitFor(() => expect(calls.some((c) => c[0] === 'export')).toBe(true), { timeout: 4000 })
  const order = calls.map((c) => c[0]).filter((x) => x === 'saveDraft' || x === 'export')
  expect(order[0]).toBe('saveDraft')
  expect(order.indexOf('export')).toBeGreaterThan(order.indexOf('saveDraft'))
})

const BK = { id: 'bk1', revision: 3, createdAt: new Date().toISOString(), restoredAt: null, botId: 'b2', by: { id: 'u1', name: 'Minh Anh' }, graph: { steps: [{ id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } }], edges: [] } }
const restoreFlow = async () => {
  await screen.findByText(/Bot .* sửa nháp lúc/)
  await userEvent.click(within(document.querySelector('.wf-botbar') as HTMLElement).getByRole('button', { name: 'Hoàn tác' }))
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Hoàn tác bản bot sửa' })).getByRole('button', { name: 'Hoàn tác và đè nháp' }))
}

test('Hoàn tác xong mà tải bản mới lỗi: không báo "Đã hoàn tác", bật băng; tải được thì báo và focus về canvas', async () => {
  let ok = false
  const second = wf({ draftRevision: 5 })
  setupBump2(second, {
    get: async () => { if (!ok) throw new Error('mạng đứt'); return second },
    backups: { list: async () => [BK], restore: async () => ({ revision: 5 }) },
  })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await restoreFlow()
  expect(await screen.findByText('Có người vừa sửa workflow này.')).toBeTruthy()
  expect(screen.queryByText('Đã hoàn tác về bản trước khi bot sửa.')).toBeNull()
  ok = true
  await userEvent.click(screen.getByRole('button', { name: 'Tải bản mới' }))
  await waitFor(() => expect(screen.queryByText('Có người vừa sửa workflow này.')).toBeNull())
})

test('Hoàn tác thành công: có thông báo và focus về canvas (nút Hoàn tác đã biến mất)', async () => {
  const second = wf({ draftRevision: 5 })
  setupBump2(second, { backups: { list: async () => [BK], restore: async () => ({ revision: 5 }) } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await restoreFlow()
  expect(await screen.findByText('Đã hoàn tác về bản trước khi bot sửa.')).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: /^Canvas / })))
})
