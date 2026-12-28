// NC19 Task 27: điện thoại (canvas chỉ đọc, chạm 44px) và nút "Tạo workflow khi có dòng mới" ở trang bảng.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { Column } from '@aris/contracts/tables'
import Editor from '../src/workflows/Editor.tsx'
import { TablePage } from '../src/tables/TablePage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
const media = (phone: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: phone && q.includes('max-width: 767px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
afterEach(() => { history.replaceState(null, '', '/'); try { sessionStorage.clear() } catch {} vi.unstubAllGlobals(); vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 }) })

const T = 's_trigger1'
const B = 's_botaaaa1'
const wf = () => ({
  id: 'w1', name: 'Duyệt đơn', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: {
    steps: [
      { id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } },
      { id: B, kind: 'bot.task', name: 'Bot Lan', config: { botId: 'b2', instruction: 'Soạn thư', fields: [], timeoutMin: 60 }, pos: { x: 0, y: 140 } },
    ],
    edges: [{ from: T, port: 'next', to: B }],
  }, draftRevision: 3, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1', canDelete: true, trigger: { webhookUrl: null, formUrl: null, routineId: null },
})

function mountEditor() {
  const f = fakeRpc()
  const saves: unknown[] = []
  f.rpc.workflows = { ...f.rpc.workflows, saveDraft: async (i: unknown) => { saves.push(i); return { revision: 4 } } } as never
  mountWith(f, <Editor workflow={wf() as never} />)
  return { saves }
}

test('390px: canvas chỉ đọc, có băng "Sửa workflow trên máy tính", không bảng chọn bước, không bảng bên, nút kéo bị tắt', async () => {
  media(true)
  const { saves } = mountEditor()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  expect(screen.getByText(/Sửa workflow trên máy tính/)).toBeTruthy()
  expect(screen.queryByRole('complementary', { name: 'Bảng chọn bước' })).toBeNull()
  expect(screen.queryByRole('complementary', { name: 'Cấu hình bước' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Mở bảng chọn bước' })).toBeNull()
  expect((screen.getByRole('textbox', { name: 'Tên workflow' }) as HTMLInputElement).readOnly).toBe(true)
  const nodes = [...document.querySelectorAll('.react-flow__node')]
  expect(nodes).toHaveLength(2)
  for (const n of nodes) { expect(n.classList.contains('draggable')).toBe(false); expect(n.classList.contains('selectable')).toBe(false) }
  // bấm vào bước không mở bảng cấu hình, phím Delete không xoá, không có lần lưu nào
  fireEvent.click(nodes[1]!)
  fireEvent.keyDown(document.body, { key: 'Delete' })
  expect(screen.queryByRole('complementary', { name: 'Cấu hình bước' })).toBeNull()
  expect(document.querySelectorAll('[data-step]')).toHaveLength(2)
  // I2: bản đồ nhỏ không dựng khi canvas chỉ đọc
  expect(document.querySelector('.react-flow__minimap')).toBeNull()
  await new Promise((r) => setTimeout(r, 1300))
  expect(saves).toEqual([])
})

test('máy tính (đối chứng): cùng canvas có bảng chọn bước, kéo được, không có băng', async () => {
  media(false)
  mountEditor()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  expect(screen.queryByText(/Sửa workflow trên máy tính/)).toBeNull()
  expect(screen.getByRole('complementary', { name: 'Bảng chọn bước' })).toBeTruthy()
  expect([...document.querySelectorAll('.react-flow__node')].every((n) => n.classList.contains('draggable'))).toBe(true)
  const mini = document.querySelector('.react-flow__minimap')
  expect(mini).toBeTruthy()
  // I2: ~140x96 và tô thẻ theo màu nhóm (bước kích hoạt tím)
  expect(mini!.querySelector('svg')?.getAttribute('width')).toBe('140')
  expect(mini!.querySelector('svg')?.getAttribute('height')).toBe('96')
  expect([...mini!.querySelectorAll('.react-flow__minimap-node')].map((n) => n.getAttribute('style') ?? n.getAttribute('fill') ?? '').join('|')).toMatch(/--wf-trigger/)
})

const css = (f: string) => readFileSync(join(__dirname, '../src/styles', f), 'utf8')
const phoneBlock = (src: string) => [...src.matchAll(/@media \(max-width: 767px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n')

test('CSS điện thoại: thanh công cụ canvas, băng, nút điều khiển canvas, thẻ duyệt đều chạm tối thiểu 44px', () => {
  const wfc = phoneBlock(css('workflow.css'))
  expect(wfc).toMatch(/\.wf-bar [^{]*\.btn-text[^{]*\{[^}]*min-height: 44px/)
  expect(wfc).toMatch(/\.wf-banner \.btn-text[^{]*\{[^}]*min-height: 44px/)
  expect(wfc).toMatch(/react-flow__controls-button[^{]*\{[^}]*(width|height): 44px/)
  const td = phoneBlock(css('today.css'))
  expect(td).toMatch(/\.wfa-acts > button[^{]*\{[^}]*min-height: 44px/)
  expect(td).toMatch(/\.wfa-link[^{]*\{[^}]*min-height: 44px/)
})

test('M1/M6: thẻ duyệt workflow dùng kiểu thẻ chờ chung, không viền tím (Vịnh thay Ruling R57); nút lựa chọn dài xuống dòng, cao ít nhất 36px (44px trên điện thoại)', () => {
  const td = css('today.css')
  expect(td).toMatch(/\.wfa-card \{[^}]*background: var\(--card-raised\)[^}]*box-shadow: var\(--shadow-wait\)/)
  expect(td).not.toMatch(/--tb-purple/)
  expect(td).not.toMatch(/\.wfa-[^{]*\{[^}]*--mention/)
  expect(td).toMatch(/\.wfa-acts > button \{[^}]*max-width: 100%[^}]*white-space: normal[^}]*height: auto[^}]*min-height: 36px[^}]*overflow-wrap: anywhere/)
})

test('lớp wfa- của thẻ duyệt chỉ định nghĩa ở today.css (không trùng lớp có sẵn)', () => {
  const dir = join(__dirname, '../src/styles')
  const owners = readdirSync(dir).filter((f) => f.endsWith('.css') && /\.wfa-/.test(css(f)))
  expect(owners).toEqual(['today.css'])
})

// ---------- trang bảng: "Tạo workflow khi có dòng mới" ----------

const COLS: Column[] = [{ id: 'c_name', name: 'Khách', type: 'text' }]
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
type Over = { spaces?: Array<{ id: string; name: string }>; archived?: boolean; create?: (i: unknown) => Promise<{ id: string }> }
function mountTable(o: Over = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  const detail = {
    id: 't1', spaceId: 's1', name: 'Đơn hàng', description: null, rowCount: 1, columnCount: 1, updatedAt: new Date(), createdBy: user, archivedAt: o.archived ? new Date() : null, canDelete: true,
    columns: COLS, schemaRev: 1, views: [{ id: 'v1', name: 'Tất cả', kind: 'grid', config: { query: { filters: [], sort: [] }, hidden: [], order: [] }, position: 0 }],
  }
  spacesCalls.n = 0
  f.rpc.spaces = { list: async () => { spacesCalls.n += 1; return o.spaces ?? [{ id: 's1', name: 'Space 1' }] } } as never
  f.rpc.tables = {
    list: async () => [detail], get: async () => structuredClone(detail),
    members: async () => [], update: async () => ({ ok: true }),
    rows: { query: async () => ({ rows: [], nextCursor: null, total: 0 }), create: async () => ({}) },
    views: { update: async () => ({ ok: true }) },
  } as never
  f.rpc.workflows = { ...f.rpc.workflows, create: async (i: unknown) => { calls.push(['create', i]); return o.create ? o.create(i) : { id: 'wnew' } } } as never
  mountWith(f, <TablePage tableId="t1" viewId={null} rowId={null} />)
  return calls
}
const openMenu = async () => { await userEvent.click(await screen.findByRole('button', { name: 'Tác vụ khác' })); return screen.findByRole('menu') }
const ITEM = 'Tạo workflow khi có dòng mới'
/** Đợi spaces.list và chi tiết bảng trả về (mục menu có thể xuất hiện muộn), để ca vắng mục không xanh giả. */
const resolved = async () => { await waitFor(() => expect(spacesCalls.n).toBeGreaterThan(0)); await new Promise((r) => setTimeout(r, 50)) }
const spacesCalls = { n: 0 }

test('thành viên space của bảng thấy mục menu; bấm tạo workflow có kích hoạt "Dòng trong bảng" đúng bảng rồi mở canvas', async () => {
  const calls = mountTable()
  const menu = await openMenu()
  await userEvent.click(within(menu).getByRole('menuitem', { name: ITEM }))
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/wnew'))
  expect(calls).toHaveLength(1)
  const input = calls[0]![1]
  expect(input.spaceId).toBe('s1')
  expect(input.name).toContain('Đơn hàng')
  expect(input.graph.edges).toEqual([])
  expect(input.graph.steps).toHaveLength(1)
  expect(input.graph.steps[0]).toMatchObject({ kind: 'trigger.table_row', name: 'Dòng trong bảng', config: { tableId: 't1', filters: [] } })
  expect(input.graph.steps[0].id).toMatch(/^s_[a-z0-9]{8}$/)
})

test('không thuộc space của bảng (không tạo được workflow) hoặc bảng đã lưu trữ: không có mục menu', async () => {
  mountTable({ spaces: [{ id: 's9', name: 'Space khác' }] })
  const menu = await openMenu()
  await waitFor(() => expect(screen.queryByText('Đang tải bảng…')).toBeNull())
  await resolved()
  expect(within(menu).queryByRole('menuitem', { name: ITEM })).toBeNull()
  expect(within(menu).getByRole('menuitem', { name: 'Nhập CSV' })).toBeTruthy()
})

test('bảng đã lưu trữ không có mục menu', async () => {
  mountTable({ archived: true })
  const menu = await openMenu()
  await resolved()
  expect(within(menu).queryByRole('menuitem', { name: ITEM })).toBeNull()
})

test('trên điện thoại cũng tạo được, chạm mục menu cao 44px (CSS menu bảng)', async () => {
  media(true)
  const calls = mountTable()
  const menu = await openMenu()
  await userEvent.click(within(menu).getByRole('menuitem', { name: ITEM }))
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(phoneBlock(css('tables.css'))).toMatch(/\.tb-menu button \{ height: 44px/)
})

test('lỗi có mã (hết hạn mức): báo lời tiếng Việt, không điều hướng, bấm lại tạo được và không nhân đôi trước đó', async () => {
  let n = 0
  const calls = mountTable({ create: async () => { n += 1; if (n === 1) throw Object.assign(new Error('Mỗi space tối đa 100 quy trình'), { code: 'BAD_REQUEST' }); return { id: 'wnew' } } })
  await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: ITEM }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Mỗi space tối đa 100 quy trình')
  expect(location.pathname).not.toMatch(/workflow/)
  await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: ITEM }))
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/wnew'))
  expect(calls).toHaveLength(2)
})

test('lỗi mạng khi tạo là "chưa rõ": không tự tạo lại, mục menu khoá và có đường tới danh sách workflow để kiểm tra', async () => {
  const calls = mountTable({ create: async () => { throw new TypeError('Failed to fetch') } })
  await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: ITEM }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toMatch(/Chưa rõ/)
  expect(alert.textContent).not.toMatch(/Failed to fetch/)
  const link = within(alert.parentElement as HTMLElement).getByRole('link', { name: 'Mở danh sách Workflow' }) as HTMLAnchorElement
  expect(link.getAttribute('href')).toBe('/app/workflow')
  const item = within(await openMenu()).getByRole('menuitem', { name: ITEM }) as HTMLButtonElement
  expect(item.getAttribute('aria-disabled')).toBe('true')
  await userEvent.click(item)
  expect(calls).toHaveLength(1)
})

test('bấm đúp mục menu (hoặc mở lại menu khi đang tạo) chỉ tạo một workflow', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const calls = mountTable({ create: async () => { await gate; return { id: 'wnew' } } })
  await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: ITEM }))
  await waitFor(() => expect(calls).toHaveLength(1))
  const again = within(await openMenu()).getByRole('menuitem', { name: ITEM })
  await userEvent.click(again)
  expect(calls).toHaveLength(1)
  release()
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/wnew'))
  expect(calls).toHaveLength(1)
})

test('M8: báo "Đang tạo…" khi đang tạo; rời trang bảng giữa chừng thì không điều hướng; lỗi có nút Đóng', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const calls = mountTable({ create: async () => { await gate; return { id: 'wnew' } } })
  await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: ITEM }))
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(screen.getByRole('status').textContent).toMatch(/Đang tạo/)
  cleanup()
  release()
  await new Promise((r) => setTimeout(r, 50))
  expect(location.pathname).not.toMatch(/workflow/)
})

test('M8: lỗi có mã tắt được bằng nút Đóng', async () => {
  mountTable({ create: async () => { throw Object.assign(new Error('Mỗi space tối đa 100 quy trình'), { code: 'BAD_REQUEST' }) } })
  await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: ITEM }))
  await screen.findByRole('alert')
  await userEvent.click(screen.getByRole('button', { name: 'Đóng' }))
  expect(screen.queryByRole('alert')).toBeNull()
})

test('m5: lỗi mạng khi tạo (chưa rõ) không có nút Đóng, chỉ có đường tới danh sách', async () => {
  mountTable({ create: async () => { throw new TypeError('Failed to fetch') } })
  await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: ITEM }))
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: 'Đóng' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Mở danh sách Workflow' })).toBeTruthy()
})
