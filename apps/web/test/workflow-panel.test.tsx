// NC19 Task 24: bảng bên cấu hình bước (form theo loại, kích hoạt) và gợi ý biến khi gõ `{{`.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useReducer, useState } from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { Graph, Step } from '@aris/contracts/workflows'
import { useRpc } from '../src/lib/rpc.ts'
import { KeyDialog } from '../src/workflows/KeyDialog.tsx'
import { reduce, type EditorState } from '../src/workflows/graph-state.ts'
import { StepPanel } from '../src/workflows/StepPanel.tsx'
import { varOptions } from '../src/workflows/vars.ts'
import Editor from '../src/workflows/Editor.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
afterEach(() => { history.replaceState(null, '', '/'); try { sessionStorage.clear() } catch {} })

const actor = { kind: 'user' as const, id: 'u1', name: 'Lan' }
const table = (id: string, name: string, columns: unknown[]) => ({
  id, name, description: null, rowCount: 3, columnCount: columns.length, updatedAt: new Date(), createdBy: actor, archivedAt: null, canDelete: true, columns, schemaRev: 1, views: [],
})
const COLS = [
  { id: 'c_customer', name: 'Khách', type: 'text' },
  { id: 'c_total', name: 'Tổng', type: 'number', number: { decimals: 0 } },
  { id: 'c_cu', name: 'Cũ', type: 'text', archived: true },
]
const dataTables = [table('t1', 'Đơn hàng', COLS), table('t2', 'Khách hàng', [{ id: 'c_ten', name: 'Tên', type: 'text' }])] as never
const spaceMembers = { s2: [
  { userId: 'u1', name: 'Lan', email: 'lan@a.vn', role: 'admin', bots: [] },
  { userId: 'u2', name: 'Minh', email: 'minh@a.vn', role: 'member', bots: [] },
] }

const mk = (id: string, kind: Step['kind'], name: string, config: unknown, y = 0): Step => ({ id, kind, name, config, pos: { x: 0, y } })
const T = 's_trigger1', LAN = 's_botlan01', IF = 's_ifelse01', NEXT = 's_botnext1', MSG = 's_message1'
/** Chạy tay (có trường ten) → Bot Lan (trường so_tien) → Nếu → Đúng: Bot Tín, Sai: Gửi tin. */
const branchy = (): Graph => ({
  steps: [
    mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }] }),
    mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: 'Làm', fields: [{ key: 'so_tien', name: 'Số tiền', type: 'number', description: '', required: true }], timeoutMin: 60 }, 140),
    mk(IF, 'logic.if', 'Nếu', { mode: 'all', conditions: [{ left: '{{Bot Lan.so_tien}}', op: 'gt', right: '10' }] }, 280),
    mk(NEXT, 'bot.task', 'Bot Tín', { botId: 'b2', instruction: '', fields: [], timeoutMin: 60 }, 420),
    mk(MSG, 'send.message', 'Gửi tin', { to: 'member', userIds: [], text: 'ok' }, 420),
  ],
  edges: [
    { from: T, port: 'next', to: LAN }, { from: LAN, port: 'done', to: IF },
    { from: IF, port: 'true', to: NEXT }, { from: IF, port: 'false', to: MSG },
  ],
})
const solo = (step: Step): Graph => ({ steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), { ...step, pos: { x: 0, y: 140 } }], edges: [{ from: T, port: 'next', to: step.id }] })
const trig = (step: Step): Graph => ({ steps: [step], edges: [] })

const WF = (over: Record<string, unknown> = {}) => ({
  id: 'w1', spaceId: 's2', name: 'Duyệt đơn', status: 'on', trigger: { webhookUrl: null, formUrl: null, routineId: null }, ...over,
})

interface Probe { graph: Graph; keyShown: string | null; past: number }
/** Khung dựng StepPanel với reducer thật của Editor; `probe.graph` luôn là đồ mới nhất. */
function Harness({ graph, sel, probe }: { graph: Graph; sel: string; probe: Probe }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [state, dispatch] = useReducer(reduce, { graph, past: [], future: [], selected: [sel] } as EditorState)
  const [key, setKey] = useState<string | null>(null)
  const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
  const [cur, setCur] = useState(sel)
  probe.graph = state.graph
  probe.past = state.past.length
  const step = state.graph.steps.find((s) => s.id === cur)!
  if (!wf.data) return null
  return (
    <>
      <button type="button" onClick={() => setCur(NEXT)}>sang bước khác</button>
      <button type="button" onClick={() => dispatch({ t: 'undo' })}>hoàn tác</button>
      <button type="button" onClick={() => void qc.invalidateQueries({ queryKey: ['workflow', 'w1'] })}>làm mới</button>
      <StepPanel key={step.id} step={step} graph={state.graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}}
        onConfig={(config) => dispatch({ t: 'config', id: step.id, config, at: Date.now() })} onSettle={() => dispatch({ t: 'cfgBreak' })} onRename={(name) => dispatch({ t: 'rename', id: step.id, name })} onKey={(k) => { probe.keyShown = k; setKey(k) }} pins={{}} onPins={() => {}} beforeRun={async () => true} />
      {key && <KeyDialog name="Duyệt đơn" secret={key} onClose={() => setKey(null)} />}
    </>
  )
}

function setup(graph: Graph, sel: string, opt: { wf?: Record<string, unknown>; rpc?: (f: ReturnType<typeof fakeRpc>) => void } = {}) {
  const f = fakeRpc({ dataTables, spaceMembers: spaceMembers as never })
  const probe: Probe = { graph, keyShown: null, past: 0 }
  let gets = 0
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => { gets += 1; return WF(opt.wf) } } as never
  opt.rpc?.(f)
  mountWith(f, <Harness graph={graph} sel={sel} probe={probe} />)
  return { f, probe, gets: () => gets }
}
const cfgOf = (probe: Probe, id: string) => probe.graph.steps.find((s) => s.id === id)!.config as any

// ---------- gợi ý biến ----------

test('varOptions: chỉ bước luôn đứng trước, kèm Lần chạy; nhánh khác không có', () => {
  const labels = varOptions(branchy(), NEXT, new Map()).map((o) => o.label)
  expect(labels).toEqual(expect.arrayContaining(['Chạy tay.ten', 'Bot Lan.so_tien', 'Bot Lan.text', 'Nếu.result', 'Lần chạy.resume_link', 'Lần chạy.id']))
  expect(labels.some((l) => l.startsWith('Gửi tin.') || l.startsWith('Bot Tín.'))).toBe(false)
  const o = varOptions(branchy(), NEXT, new Map()).find((x) => x.label === 'Bot Lan.so_tien')!
  expect(o.insert).toBe('{{Bot Lan.so_tien}}')
})

test('varOptions: thêm khoá từ đầu ra lần thử và cột của dòng bảng', () => {
  const g: Graph = { steps: [mk(T, 'trigger.table_row', 'Dòng mới', { tableId: 't1', filters: [] }), mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: 'x', fields: [], timeoutMin: 60 }, 140)], edges: [{ from: T, port: 'next', to: LAN }] }
  const out = varOptions(g, LAN, new Map([[T, { kenh: { ten: 'A' }, so: 3 }]]), new Map([['t1', ['Khách', 'Tổng']]])).map((o) => o.label)
  expect(out).toEqual(expect.arrayContaining(['Dòng mới.rowId', 'Dòng mới.values.Khách', 'Dòng mới.values.Tổng', 'Dòng mới.so', 'Dòng mới.kenh.ten']))
})

test('gõ {{ trong lời giao: hiện danh sách đúng bước trước, chọn thì chèn đúng chuỗi', async () => {
  const { probe } = setup(branchy(), NEXT)
  const box = await screen.findByRole('combobox', { name: 'Lời giao' })
  await userEvent.click(box)
  await userEvent.type(box, '{{{{')
  const list = await screen.findByRole('listbox')
  const labels = within(list).getAllByRole('option').map((o) => o.textContent)
  expect(labels).toEqual(expect.arrayContaining(['Bot Lan.so_tien', 'Chạy tay.ten', 'Lần chạy.resume_link', 'Lần chạy.id']))
  expect(labels.some((l) => l!.startsWith('Gửi tin.'))).toBe(false)
  await userEvent.click(within(list).getByRole('option', { name: 'Bot Lan.so_tien' }))
  expect((box as HTMLTextAreaElement).value).toBe('{{Bot Lan.so_tien}}')
  expect(cfgOf(probe, NEXT).instruction).toBe('{{Bot Lan.so_tien}}')
  expect(screen.queryByRole('listbox')).toBeNull()
})

test('gợi ý biến: lọc theo chữ gõ, ↑↓ Enter chọn, Esc đóng, rời ô thì đóng; aria combobox/listbox', async () => {
  setup(branchy(), NEXT)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  expect(box.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(box)
  await userEvent.type(box, 'a {{{{')
  const list = await screen.findByRole('listbox')
  expect(box.getAttribute('aria-expanded')).toBe('true')
  expect(box.getAttribute('aria-controls')).toBe(list.id)
  const opts = within(list).getAllByRole('option')
  expect(opts[0]!.getAttribute('aria-selected')).toBe('true')
  expect(box.getAttribute('aria-activedescendant')).toBe(opts[0]!.id)
  await userEvent.keyboard('{ArrowDown}')
  expect(box.getAttribute('aria-activedescendant')).toBe(opts[1]!.id)
  await userEvent.keyboard('{ArrowUp}{ArrowUp}')
  expect(box.getAttribute('aria-activedescendant')).toBe(opts.at(-1)!.id)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('listbox')).toBeNull()
  expect(box.value).toBe('a {{')
  // Sau Esc, gõ tiếp không mở lại cho tới khi gõ `{{` mới.
  await userEvent.type(box, 'tien')
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.type(box, ' {{{{tien')
  const filtered = within(await screen.findByRole('listbox')).getAllByRole('option')
  expect(filtered.map((o) => o.textContent)).toEqual(['Bot Lan.so_tien'])
  await userEvent.keyboard('{Enter}')
  expect(box.value).toBe('a {{tien {{Bot Lan.so_tien}}')
  await userEvent.type(box, ' {{{{')
  await screen.findByRole('listbox')
  await userEvent.tab()
  expect(screen.queryByRole('listbox')).toBeNull()
})

test('gợi ý biến: con trỏ trong biến đã đóng thì thay cả biến; vượt maxLength thì không chèn; danh sách luôn có trong cây (ẩn khi đóng)', async () => {
  const g = branchy()
  g.steps.find((s) => s.id === NEXT)!.config = { botId: 'b2', instruction: 'Chào {{Chạy tay.ten}} nhé', fields: [], timeoutMin: 60 }
  setup(g, NEXT)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  expect(box.getAttribute('aria-controls')).toBeTruthy()
  await userEvent.type(box, ' ', { initialSelectionStart: 11, initialSelectionEnd: 11 }) // gõ giữa "{{Chạy| tay.ten}}"
  const opt = await screen.findByRole('option', { name: 'Lần chạy.id' })
  await userEvent.click(opt)
  expect(box.value).toBe('Chào {{Lần chạy.id}} nhé')
})

test('gợi ý biến: chèn vượt giới hạn ký tự thì không chèn và báo', async () => {
  const g = solo(mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: '', fields: [], timeoutMin: 60 }))
  setup(g, LAN)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  const max = box.maxLength
  expect(max).toBeGreaterThan(0)
  await userEvent.click(box)
  await userEvent.paste('x'.repeat(max - 4))
  await userEvent.type(box, '{{{{')
  const opts = within(await screen.findByRole('listbox')).getAllByRole('option')
  await userEvent.click(opts[0]!)
  expect(box.value.length).toBe(max - 2)
  expect(await screen.findByText(/vượt giới hạn/)).toBeTruthy()
})

test('gợi ý biến: chèn đúng vị trí con trỏ giữa câu và đặt con trỏ sau biến', async () => {
  const g = branchy()
  g.steps.find((s) => s.id === NEXT)!.config = { botId: 'b2', instruction: 'Chào  nhé', fields: [], timeoutMin: 60 }
  setup(g, NEXT)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  await userEvent.type(box, '{{{{', { initialSelectionStart: 5, initialSelectionEnd: 5 })
  expect(box.value).toBe('Chào {{ nhé')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chạy tay.ten' }))
  expect(box.value).toBe('Chào {{Chạy tay.ten}} nhé')
  expect(box.selectionStart).toBe('Chào {{Chạy tay.ten}}'.length)
})

test('chữ đang gõ không mất khi workflow refetch giữa chừng', async () => {
  const { probe, gets } = setup(branchy(), NEXT)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  await userEvent.type(box, 'Xin chào')
  const before = gets()
  await userEvent.click(screen.getByRole('button', { name: 'làm mới' }))
  await waitFor(() => expect(gets()).toBeGreaterThan(before))
  await userEvent.type(box, ' anh')
  expect(box.value).toBe('Xin chào anh')
  expect(cfgOf(probe, NEXT).instruction).toBe('Xin chào anh')
})

test('đổi bước thì form theo bước mới (key theo id), không giữ chữ của bước cũ', async () => {
  const g = branchy()
  setup(g, LAN)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  expect(box.value).toBe('Làm')
  await userEvent.type(box, ' thêm')
  await userEvent.click(screen.getByRole('button', { name: 'sang bước khác' }))
  expect(((await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement).value).toBe('')
})

// ---------- bot.task ----------

test('thêm trường kết quả "Số tiền": mã tự sinh so_tien, bỏ dấu; trùng thì thêm số', async () => {
  const { probe } = setup(solo(mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: 'x', fields: [], timeoutMin: 60 })), LAN)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm trường kết quả' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Tên trường 1' }), 'Số tiền')
  expect(cfgOf(probe, LAN).fields[0]).toMatchObject({ key: 'so_tien', name: 'Số tiền', type: 'text', required: true })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm trường kết quả' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Tên trường 2' }), 'Số tiền')
  expect(cfgOf(probe, LAN).fields.map((f: { key: string }) => f.key)).toEqual(['so_tien', 'so_tien_2'])
  expect(screen.getByText('Mã: so_tien_2')).toBeTruthy()
})

test('trường kiểu lựa chọn luôn có ít nhất một lựa chọn', async () => {
  const { probe } = setup(solo(mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: 'x', fields: [{ key: 'muc_do', name: 'Mức độ', type: 'text', description: '', required: true }], timeoutMin: 60 })), LAN)
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Kiểu của Mức độ' }), 'choice')
  expect(cfgOf(probe, LAN).fields[0].choices.length).toBeGreaterThanOrEqual(1)
  const del = screen.getByRole('button', { name: 'Xoá lựa chọn 1 của Mức độ' })
  expect(del).toHaveProperty('disabled', true)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm lựa chọn cho Mức độ' }))
  expect(cfgOf(probe, LAN).fields[0].choices).toHaveLength(2)
})

test('thời hạn bot: kẹp 1–1440, ô trống không thành NaN', async () => {
  const { probe } = setup(solo(mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: 'x', fields: [], timeoutMin: 60 })), LAN)
  const n = (await screen.findByRole('spinbutton', { name: 'Thời hạn (phút)' })) as HTMLInputElement
  await userEvent.clear(n)
  expect(cfgOf(probe, LAN).timeoutMin).toBe(60)
  await userEvent.tab()
  expect(n.value).toBe('60')
  await userEvent.clear(n)
  await userEvent.type(n, '5000')
  await userEvent.tab()
  expect(cfgOf(probe, LAN).timeoutMin).toBe(1440)
  expect(n.value).toBe('1440')
  expect(Number.isNaN(cfgOf(probe, LAN).timeoutMin)).toBe(false)
})

// ---------- ai.classify ----------

test('AI phân loại: đổi ngưỡng ghi config.minConfidence, thanh 0–1 bước 0,05', async () => {
  const { probe } = setup(solo(mk(LAN, 'ai.classify', 'AI phân loại', { text: 'x', labels: [{ key: 'a', name: 'A', description: '' }, { key: 'b', name: 'B', description: '' }], minConfidence: 0.7 })), LAN)
  const s = (await screen.findByRole('slider', { name: /Ngưỡng/ })) as HTMLInputElement
  expect([s.min, s.max, s.step]).toEqual(['0', '1', '0.05'])
  fireEvent.change(s, { target: { value: '0.85' } })
  expect(cfgOf(probe, LAN).minConfidence).toBe(0.85)
  expect(screen.getByText('0,85')).toBeTruthy()
  expect(screen.getByText(/nhánh Khác/)).toBeTruthy()
  expect(screen.getByText(/nhánh Không chắc/)).toBeTruthy()
})

test('AI phân loại: thêm nhãn có mã tự sinh từ tên, nhãn đã nối cổng thì giữ mã khi đổi tên', async () => {
  const g = solo(mk(LAN, 'ai.classify', 'AI phân loại', { text: 'x', labels: [{ key: 'khieu_nai', name: 'Khiếu nại', description: '' }, { key: 'b', name: 'B', description: '' }], minConfidence: 0.7 }))
  g.steps.push(mk(MSG, 'send.message', 'Gửi tin', { to: 'reply', text: 'a' }, 280))
  g.edges.push({ from: LAN, port: 'khieu_nai', to: MSG })
  const { probe } = setup(g, LAN)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhãn' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Tên nhãn 3' }), 'Hỏi giá')
  expect(cfgOf(probe, LAN).labels[2].key).toBe('hoi_gia')
  const first = screen.getByRole('textbox', { name: 'Tên nhãn 1' })
  await userEvent.type(first, ' mới')
  expect(cfgOf(probe, LAN).labels[0].key).toBe('khieu_nai')
  expect(probe.graph.edges).toContainEqual({ from: LAN, port: 'khieu_nai', to: MSG })
})

// ---------- wait.* ----------

test('chờ duyệt: chọn nhiều người, hạn giờ kẹp 720 và có "tối đa 30 ngày"', async () => {
  const { probe } = setup(solo(mk(LAN, 'wait.approval', 'Chờ duyệt', { approvers: [], proposal: '', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 })), LAN)
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Lan' }))
  await userEvent.click(screen.getByRole('checkbox', { name: 'Minh' }))
  expect(cfgOf(probe, LAN).approvers).toEqual(['u1', 'u2'])
  const h = screen.getByRole('spinbutton', { name: 'Hạn duyệt (giờ)' }) as HTMLInputElement
  await userEvent.clear(h)
  await userEvent.type(h, '9999')
  await userEvent.tab()
  expect(cfgOf(probe, LAN).hours).toBe(720)
  expect(screen.getByText(/tối đa 30 ngày/)).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'Đề xuất' })).toBeTruthy()
})

test('gửi email chờ trả lời: có dòng Gmail của người bật workflow', async () => {
  setup(solo(mk(LAN, 'wait.email', 'Gửi email và chờ trả lời', { to: '', subject: '', body: '', hours: 72 })), LAN)
  expect(await screen.findByText('Gửi bằng Gmail của người bật workflow')).toBeTruthy()
  for (const l of ['Người nhận', 'Tiêu đề', 'Nội dung']) expect(screen.getByRole('combobox', { name: l })).toBeTruthy()
  expect(screen.getByRole('spinbutton', { name: 'Hạn chờ trả lời (giờ)' })).toBeTruthy()
})

test('chờ một khoảng: số và đơn vị đổi ra phút; "Tới lúc" nhận ngày giờ hoặc biến', async () => {
  const { probe } = setup(solo(mk(LAN, 'wait.delay', 'Chờ', { mode: 'for', minutes: 60 })), LAN)
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Đơn vị' }), 'hour')
  const n = screen.getByRole('spinbutton', { name: 'Chờ trong' }) as HTMLInputElement
  expect(n.value).toBe('1')
  await userEvent.clear(n)
  await userEvent.type(n, '2')
  expect(cfgOf(probe, LAN)).toEqual({ mode: 'for', minutes: 120 })
  await userEvent.click(screen.getByRole('radio', { name: 'Tới lúc' }))
  expect(cfgOf(probe, LAN).mode).toBe('until')
  fireEvent.change(screen.getByLabelText('Chọn ngày giờ'), { target: { value: '2026-12-05T09:00' } })
  expect(cfgOf(probe, LAN).at).toBe('2026-12-05T02:00:00.000Z')
  expect(screen.getByRole('combobox', { name: 'Thời điểm' })).toBeTruthy()
})

test('chờ link: ô chỉ đọc có biến link, nút chép và lời nhắc', async () => {
  const w = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: w }, configurable: true })
  setup(solo(mk(LAN, 'wait.link', 'Chờ link tiếp tục', { hours: 72 })), LAN)
  const ro = (await screen.findByLabelText('Biến link tiếp tục')) as HTMLInputElement
  expect(ro.value).toBe('{{Lần chạy.resume_link}}')
  expect(ro.readOnly).toBe(true)
  expect(screen.getByText('Gửi link này ở một bước trước')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Chép biến link' }))
  expect(w).toHaveBeenCalledWith('{{Lần chạy.resume_link}}')
})

// ---------- table.write, send.message, logic ----------

test('ghi vào bảng: chọn bảng thì mỗi cột (bỏ cột đã lưu trữ) một ô giá trị; theo chế độ hiện ô mã dòng hoặc cột đối chiếu', async () => {
  const { probe } = setup(solo(mk(LAN, 'table.write', 'Ghi vào bảng', { tableId: '', mode: 'add', values: {} })), LAN)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  expect(cfgOf(probe, LAN).tableId).toBe('t1')
  const khach = await screen.findByRole('combobox', { name: 'Khách' })
  expect(screen.queryByRole('combobox', { name: 'Cũ' })).toBeNull()
  await userEvent.type(khach, 'Anh {{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Lần chạy.id' }))
  expect(cfgOf(probe, LAN).values).toEqual({ c_customer: 'Anh {{Lần chạy.id}}' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Chế độ' }), 'update_by_id')
  expect(await screen.findByRole('combobox', { name: 'Mã dòng cần sửa' })).toBeTruthy()
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Chế độ' }), 'update_by_match')
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Cột đối chiếu' }), 'c_total')
  expect(cfgOf(probe, LAN).match.columnId).toBe('c_total')
  expect(screen.getByRole('combobox', { name: 'Giá trị đối chiếu' })).toBeTruthy()
})

test('gửi tin: đổi đích thì ô theo đích; email không đòi Gmail', async () => {
  const { probe } = setup(solo(mk(LAN, 'send.message', 'Gửi tin', { to: 'member', userIds: [], text: '' })), LAN)
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Minh' }))
  expect(cfgOf(probe, LAN).userIds).toEqual(['u2'])
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Gửi tới' }), 'email')
  expect(cfgOf(probe, LAN)).toMatchObject({ to: 'email', address: '', subject: '' })
  expect(await screen.findByRole('combobox', { name: 'Địa chỉ email' })).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'Tiêu đề' })).toBeTruthy()
  expect(screen.queryByText(/Gmail/)).toBeNull()
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Gửi tới' }), 'reply')
  expect(screen.getByText(/Tin nhắn trong kênh/)).toBeTruthy()
})

test('Nếu: thêm và xoá hàng điều kiện, đổi phép so; "để trống" ẩn ô bên phải', async () => {
  const { probe } = setup(solo(mk(LAN, 'logic.if', 'Nếu', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'b' }] })), LAN)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm điều kiện' }))
  expect(cfgOf(probe, LAN).conditions).toHaveLength(2)
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Phép so của điều kiện 2' }), 'empty')
  expect(cfgOf(probe, LAN).conditions[1].op).toBe('empty')
  expect(screen.queryByRole('combobox', { name: 'Giá trị phải của điều kiện 2' })).toBeNull()
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kiểu ghép' }), 'any')
  expect(cfgOf(probe, LAN).mode).toBe('any')
  await userEvent.click(screen.getByRole('button', { name: 'Xoá điều kiện 2' }))
  expect(cfgOf(probe, LAN).conditions).toHaveLength(1)
})

test('Theo giá trị: thêm nhánh có mã hợp lệ', async () => {
  const { probe } = setup(solo(mk(LAN, 'logic.switch', 'Theo giá trị', { value: '', cases: [{ key: 'nhanh_1', equals: 'a' }] })), LAN)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhánh' }))
  expect(cfgOf(probe, LAN).cases.map((c: { key: string }) => c.key)).toEqual(['nhanh_1', 'branch_2'])
  const key = screen.getByRole('textbox', { name: 'Tên nhánh 2' })
  await userEvent.clear(key)
  await userEvent.type(key, 'Đã Xong')
  expect(cfgOf(probe, LAN).cases[1].key).toMatch(/^[a-z][a-z0-9_]{0,39}$/)
})

// ---------- kích hoạt ----------

test('webhook: hiện URL, ví dụ curl có x-aris-key; "Tạo khoá mới" hiện khoá một lần và vô hiệu cache workflow', async () => {
  const rotate = vi.fn(async () => ({ key: 'khoa-moi-123' }))
  const { gets } = setup(trig(mk(T, 'trigger.webhook', 'Webhook', {})), T, {
    wf: { trigger: { webhookUrl: 'https://aris.test/hooks/routines/r1', formUrl: null, routineId: 'r1' } },
    rpc: (f) => { (f.rpc.workflows as any).rotateKey = rotate },
  })
  expect(await screen.findByText('https://aris.test/hooks/routines/r1')).toBeTruthy()
  expect(screen.getByText(/x-aris-key/)).toBeTruthy()
  const before = gets()
  await userEvent.click(screen.getByRole('button', { name: 'Tạo khoá mới' }))
  expect(screen.getByText(/Khoá cũ sẽ ngừng dùng được/)).toBeTruthy()
  expect(rotate).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(rotate).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Tạo khoá mới' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo khoá mới' }))
  expect(await screen.findByText('khoa-moi-123')).toBeTruthy()
  expect(rotate).toHaveBeenCalledWith({ id: 'w1' })
  await waitFor(() => expect(gets()).toBeGreaterThan(before))
})

test('webhook chưa có URL (chưa xuất bản và bật): báo cách có URL, nút tạo khoá bị khoá', async () => {
  setup(trig(mk(T, 'trigger.webhook', 'Webhook', {})), T)
  expect(await screen.findByText(/Xuất bản và bật workflow/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Tạo khoá mới' })).toHaveProperty('disabled', true)
})

const FORM_CFG = { title: 'Đăng ký', intro: '', fields: [{ key: 'ho_ten', label: 'Họ tên', type: 'text', required: true }], thanks: 'Cảm ơn anh/chị, đã nhận thông tin.' }

test('biểu mẫu: link formUrl, "Đổi link" gọi rotateForm và dùng link mới, "Xem trước" mở link', async () => {
  const rotate = vi.fn(async () => ({ formUrl: 'https://aris.test/f/moi' }))
  setup(trig(mk(T, 'trigger.form', 'Biểu mẫu', FORM_CFG)), T, {
    wf: { trigger: { webhookUrl: null, formUrl: 'https://aris.test/f/cu', formUrlPlaceholder: 0, routineId: null } },
    rpc: (f) => { (f.rpc.workflows as any).rotateForm = rotate },
  })
  expect(await screen.findByText('https://aris.test/f/cu')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Xem trước' }).getAttribute('href')).toBe('https://aris.test/f/cu')
  await userEvent.click(screen.getByRole('button', { name: 'Đổi link' }))
  expect(rotate).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Đổi link' }))
  expect(await screen.findByText('https://aris.test/f/moi')).toBeTruthy()
  expect(rotate).toHaveBeenCalledWith({ id: 'w1' })
})

test('biểu mẫu: sửa tiêu đề, thêm trường kiểu lựa chọn có sẵn một lựa chọn, lời cảm ơn', async () => {
  const { probe } = setup(trig(mk(T, 'trigger.form', 'Biểu mẫu', FORM_CFG)), T)
  const title = await screen.findByRole('textbox', { name: 'Tiêu đề biểu mẫu' })
  await userEvent.clear(title)
  await userEvent.type(title, 'Nhận tư vấn')
  expect(cfgOf(probe, T).title).toBe('Nhận tư vấn')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm trường' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Nhãn trường 2' }), 'Nhu cầu')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kiểu của Nhu cầu' }), 'choice')
  expect(cfgOf(probe, T).fields[1]).toMatchObject({ key: 'nhu_cau', label: 'Nhu cầu', type: 'choice' })
  expect(cfgOf(probe, T).fields[1].choices.length).toBeGreaterThanOrEqual(1)
  expect(screen.getByRole('button', { name: 'Xoá lựa chọn 1 của Nhu cầu' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('textbox', { name: 'Lời cảm ơn' })).toBeTruthy()
})

const chan = (id: string, name: string, space: string, audience = 'guest') => ({ id, kind: 'telegram', name, externalRef: null, externalLabel: null, audience, status: 'connected', defaultBot: null, spaceId: space, role: 'owner' })

test('tin kênh: chỉ kênh của space, chọn phòng (id phòng), mặc định mọi phòng, kiểu khớp, chỉ khách, ghi chú bot', async () => {
  const { probe } = setup(trig(mk(T, 'trigger.channel', 'Tin nhắn trong kênh', { channelId: '', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true })), T, {
    rpc: (f) => {
      f.rpc.channels = {
        ...f.rpc.channels,
        list: async () => ({ mine: [chan('ch1', 'Zalo CSKH', 's2'), chan('ch2', 'Kênh cá nhân', 's1')], staffed: [] }),
      } as never
      f.rpc.workflows = { ...f.rpc.workflows, channelTargets: async (i: unknown) => { f.calls.push(['workflows.channelTargets', i]); return { rooms: [{ id: 'room_1', name: 'Nhóm VIP' }], threads: [{ id: 'th1', name: 'Nhóm VIP', kind: 'group' }, { id: 'th2', name: 'Khách A', kind: 'direct' }] } } } as never
    },
  })
  const sel = await screen.findByRole('combobox', { name: 'Kênh' })
  await within(sel).findByRole('option', { name: 'Zalo CSKH' })
  expect(within(sel).queryByRole('option', { name: 'Kênh cá nhân' })).toBeNull()
  await userEvent.selectOptions(sel, 'ch1')
  expect(cfgOf(probe, T)).toMatchObject({ channelId: 'ch1', roomId: null })
  const room = await screen.findByRole('combobox', { name: 'Phòng' })
  await waitFor(() => expect(within(room).getByRole('option', { name: 'Nhóm VIP' })).toBeTruthy())
  expect(within(room).getAllByRole('option').map((o) => o.textContent)).toEqual(['Mọi phòng', 'Nhóm VIP'])
  await userEvent.selectOptions(room, 'room_1')
  expect(cfgOf(probe, T).roomId).toBe('room_1')
  await userEvent.selectOptions(room, '')
  expect(cfgOf(probe, T).roomId).toBeNull()
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kiểu khớp' }), 'keywords')
  await userEvent.type(screen.getByRole('textbox', { name: 'Từ khoá' }), 'giá')
  expect(cfgOf(probe, T).match).toEqual({ mode: 'keywords', value: 'giá' })
  await userEvent.click(screen.getByRole('checkbox', { name: 'Chỉ tin của khách' }))
  expect(cfgOf(probe, T).guestsOnly).toBe(false)
  expect(screen.getByText('Bot của kênh vẫn trả lời như cũ')).toBeTruthy()
})

test('tin kênh: kênh đã chọn không còn trong danh sách thì báo; lỗi đọc phòng được báo', async () => {
  setup(trig(mk(T, 'trigger.channel', 'Tin nhắn trong kênh', { channelId: 'ch9', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true })), T, {
    rpc: (f) => {
      f.rpc.channels = { ...f.rpc.channels, list: async () => ({ mine: [chan('ch1', 'Zalo CSKH', 's2')], staffed: [] }) } as never
      f.rpc.workflows = { ...f.rpc.workflows, channelTargets: async () => { throw new Error('Không tìm thấy kênh') } } as never
    },
  })
  const sel = await screen.findByRole('combobox', { name: 'Kênh' })
  expect(await within(sel).findByRole('option', { name: 'Kênh bạn không xem được hoặc không còn' })).toBeTruthy()
  expect(await screen.findByText(/Không tải được danh sách phòng/)).toBeTruthy()
})

test('gửi tin tới kênh: chọn cuộc trò chuyện từ danh sách, vẫn nhập được biến', async () => {
  const { probe, f } = setup(solo(mk(MSG, 'send.message', 'Gửi tin', { to: 'channel', channelId: '', threadId: '', text: 'x' })), MSG, {
    rpc: (f) => {
      f.rpc.channels = { ...f.rpc.channels, list: async () => ({ mine: [chan('ch1', 'Zalo CSKH', 's2')], staffed: [] }) } as never
      f.rpc.workflows = { ...f.rpc.workflows, channelTargets: async (i: unknown) => { f.calls.push(['workflows.channelTargets', i]); return { rooms: [], threads: [{ id: 'th1', name: 'Nhóm VIP', kind: 'group' }, { id: 'th2', name: 'Khách A', kind: 'direct' }] } } } as never
    },
  })
  const sel = await screen.findByRole('combobox', { name: 'Kênh' })
  await within(sel).findByRole('option', { name: 'Zalo CSKH' })
  await userEvent.selectOptions(sel, 'ch1')
  const th = await screen.findByRole('combobox', { name: 'Chọn cuộc trò chuyện' })
  await within(th).findByRole('option', { name: 'Khách A (cá nhân)' })
  expect(f.calls.some(([n, i]) => n === 'workflows.channelTargets' && (i as any).channelId === 'ch1' && (i as any).id === 'w1')).toBe(true)
  await userEvent.selectOptions(th, 'th2')
  expect(cfgOf(probe, MSG).threadId).toBe('th2')
  await userEvent.clear(screen.getByRole('combobox', { name: 'Cuộc trò chuyện (mã hoặc biến)' }))
  await userEvent.type(screen.getByRole('combobox', { name: 'Cuộc trò chuyện (mã hoặc biến)' }), 'abc')
  expect(cfgOf(probe, MSG).threadId).toBe('abc')
})

test('lịch: dùng lại bộ chọn lịch của routine, đổi ghi vào config.schedule', async () => {
  const { probe } = setup(trig(mk(T, 'trigger.schedule', 'Theo lịch', { schedule: { kind: 'schedule', every: 'day', at: '09:00' }, timezone: 'Asia/Ho_Chi_Minh' })), T)
  await userEvent.selectOptions(await screen.findByLabelText('Lặp'), 'week')
  await userEvent.selectOptions(screen.getByLabelText('Thứ'), '3')
  expect(cfgOf(probe, T).schedule).toMatchObject({ kind: 'schedule', every: 'week', weekday: 3, at: '09:00' })
  await userEvent.selectOptions(screen.getByLabelText('Múi giờ'), 'Asia/Tokyo')
  expect(cfgOf(probe, T).timezone).toBe('Asia/Tokyo')
  await userEvent.selectOptions(screen.getByLabelText('Lặp'), 'minutes')
  const m = screen.getByLabelText('Mỗi (phút)') as HTMLInputElement
  await userEvent.clear(m)
  await userEvent.type(m, '15')
  expect(cfgOf(probe, T).schedule).toMatchObject({ every: 'minutes', minutes: 15 })
})

test('dòng bảng: chọn bảng, lọc dùng bảng lọc của NC18, lưu filters', async () => {
  const { probe } = setup(trig(mk(T, 'trigger.table_row', 'Dòng mới', { tableId: '', filters: [] })), T)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  expect(cfgOf(probe, T)).toMatchObject({ tableId: 't1', filters: [] })
  await userEvent.click(await screen.findByRole('button', { name: '+ Thêm điều kiện' }))
  // Điều kiện chưa điền giá trị chưa vào config (workflow sẽ không bao giờ khớp), nhưng vẫn hiện trong ô để gõ tiếp.
  expect(cfgOf(probe, T).filters).toEqual([])
  expect(screen.getByRole('combobox', { name: 'Cột' })).toBeTruthy()
  await userEvent.type(screen.getByRole('textbox', { name: 'Giá trị' }), 'An')
  expect(cfgOf(probe, T).filters).toEqual([{ column: 'c_customer', op: 'contains', value: 'An' }])
  expect(screen.queryByText(/dạng xem/)).toBeNull()
})

test('thủ công: thêm trường đầu vào', async () => {
  const { probe } = setup(trig(mk(T, 'trigger.manual', 'Chạy tay', { fields: [] })), T)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm trường đầu vào' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Tên trường 1' }), 'Họ tên')
  expect(cfgOf(probe, T).fields[0]).toMatchObject({ key: 'ho_ten', name: 'Họ tên' })
})

// ---------- đổi tên bước ----------

test('đổi tên bước: chặn . { } có lời báo; tên hợp lệ lưu khi rời ô và biến theo tên mới', async () => {
  const { probe } = setup(branchy(), LAN)
  const box = await screen.findByRole('textbox', { name: 'Tên bước' })
  await userEvent.clear(box)
  await userEvent.type(box, 'A.B')
  expect((await screen.findByRole('alert')).textContent).toMatch(/dấu chấm/)
  await userEvent.tab()
  expect(probe.graph.steps.find((s) => s.id === LAN)!.name).toBe('Bot Lan')
  expect((screen.getByRole('textbox', { name: 'Tên bước' }) as HTMLInputElement).value).toBe('Bot Lan')
  await userEvent.clear(box)
  await userEvent.type(box, 'Bot Hai')
  await userEvent.tab()
  expect(probe.graph.steps.find((s) => s.id === LAN)!.name).toBe('Bot Hai')
  expect((cfgOf(probe, IF).conditions[0] as { left: string }).left).toBe('{{Bot Hai.so_tien}}')
})

test('đổi tên bước: trùng tên bước khác và tên dành riêng đều có lời báo', async () => {
  setup(branchy(), LAN)
  const box = await screen.findByRole('textbox', { name: 'Tên bước' })
  await userEvent.clear(box)
  await userEvent.type(box, 'Nếu')
  expect((await screen.findByRole('alert')).textContent).toMatch(/đã có bước/i)
  await userEvent.clear(box)
  await userEvent.type(box, 'Lần chạy')
  expect((await screen.findByRole('alert')).textContent).toMatch(/dành riêng/)
})

// ---------- trong Editor ----------

const draft = () => ({
  steps: [
    mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }),
    mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: 'Soạn thư', fields: [], timeoutMin: 60 }, 140),
  ],
  edges: [{ from: T, port: 'next', to: LAN }],
})
const wfDetail = () => ({
  id: 'w1', name: 'Duyệt đơn', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: draft(), draftRevision: 3, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1', canDelete: true, trigger: { webhookUrl: null, formUrl: null, routineId: null },
})

test('trong canvas: chọn bước mở form, gõ thêm chữ, tự lưu xong thì chữ vẫn còn và đồ lưu dạng mã', async () => {
  const f = fakeRpc({ dataTables, spaceMembers: spaceMembers as never })
  const saves: any[] = []
  f.rpc.workflows = { ...f.rpc.workflows, saveDraft: async (i: { revision: number }) => { saves.push(i); return { revision: i.revision + 1 } } } as never
  mountWith(f, <Editor workflow={wfDetail() as never} />)
  // fireEvent: userEvent gửi mousedown không có `view`, d3-drag của canvas ném lỗi trong jsdom.
  fireEvent.click((await screen.findByText('Bot Lan', { selector: '.wf-node-name' })).closest('[data-step]')!)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  expect(box.value).toBe('Soạn thư')
  await userEvent.type(box, ' cho {{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Lần chạy.id' }))
  expect(box.value).toBe('Soạn thư cho {{Lần chạy.id}}')
  await waitFor(() => expect(saves).toHaveLength(1), { timeout: 3000 })
  expect(saves[0].graph.steps.find((s: Step) => s.id === LAN).config.instruction).toBe('Soạn thư cho {{run.id}}')
  expect(box.value).toBe('Soạn thư cho {{Lần chạy.id}}')
  // đổi sang bước kích hoạt rồi về: form theo bước mới
  fireEvent.click(screen.getByText('Chạy tay', { selector: '.wf-node-name' }).closest('[data-step]')!)
  expect(await screen.findByText('Chạy tay', { selector: '.wf-side-kind' })).toBeTruthy()
  expect(screen.queryByRole('combobox', { name: 'Lời giao' })).toBeNull()
})

// ---------- vòng sửa 1 ----------

test('lịch: hoàn tác đưa ô nhập về theo config; "Mỗi N phút" kẹp 5–1440 khi rời ô', async () => {
  const { probe } = setup(trig(mk(T, 'trigger.schedule', 'Theo lịch', { schedule: { kind: 'schedule', every: 'day', at: '09:00' }, timezone: 'Asia/Ho_Chi_Minh' })), T)
  const at = (await screen.findByRole('textbox', { name: 'Lúc' })) as HTMLInputElement
  await userEvent.clear(at)
  await userEvent.type(at, '10:30')
  expect(cfgOf(probe, T).schedule.at).toBe('10:30')
  await userEvent.click(screen.getByRole('button', { name: 'hoàn tác' }))
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'Lúc' }) as HTMLInputElement).value).toBe('09:00'))
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Lặp' }), 'minutes')
  const n = screen.getByRole('textbox', { name: 'Mỗi (phút)' }) as HTMLInputElement
  await userEvent.clear(n)
  await userEvent.type(n, '2')
  await userEvent.tab()
  expect(n.value).toBe('5')
  expect(cfgOf(probe, T).schedule.minutes).toBe(5)
})

test('chờ một khoảng: hoàn tác đổi số phút thì đơn vị suy lại từ số phút', async () => {
  const { probe } = setup(solo(mk(LAN, 'wait.delay', 'Chờ', { mode: 'for', minutes: 120 })), LAN)
  const unit = (await screen.findByRole('combobox', { name: 'Đơn vị' })) as HTMLSelectElement
  expect(unit.value).toBe('hour')
  await userEvent.selectOptions(unit, 'minute')
  await userEvent.click(screen.getByRole('button', { name: 'hoàn tác' }))
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Đơn vị' }), 'day')
  expect(cfgOf(probe, LAN).minutes).toBe(2880)
  await userEvent.click(screen.getByRole('button', { name: 'hoàn tác' }))
  await waitFor(() => expect((screen.getByRole('combobox', { name: 'Đơn vị' }) as HTMLSelectElement).value).toBe('hour'))
  expect((screen.getByRole('spinbutton', { name: 'Chờ trong' }) as HTMLInputElement).value).toBe('2')
})

test('chờ tới lúc: nêu múi giờ và cách máy chủ đọc chuỗi ISO', async () => {
  setup(solo(mk(LAN, 'wait.delay', 'Chờ', { mode: 'until', at: '' })), LAN)
  expect(await screen.findByText(/Asia\/Ho_Chi_Minh/)).toBeTruthy()
  expect(screen.getAllByText(/giờ máy chủ/).length).toBeGreaterThan(0)
})

test('lịch sử: các lần sửa liền nhau của một bước gộp thành một mục; rời form thì tách mục mới', async () => {
  const { probe } = setup(branchy(), NEXT)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  await userEvent.type(box, 'Xin chào')
  expect(probe.past).toBe(1)
  await userEvent.click(screen.getByRole('button', { name: 'làm mới' }))
  await userEvent.type(box, ' anh')
  expect(probe.past).toBe(2)
  await userEvent.click(screen.getByRole('button', { name: 'hoàn tác' }))
  expect(cfgOf(probe, NEXT).instruction).toBe('Xin chào')
})

test('reducer: gộp lịch sử theo mốc giờ ≤ 1 giây cùng bước; quá 1 giây hoặc khác bước thì tách', () => {
  const g = branchy()
  let s: EditorState = { graph: g, past: [], future: [], selected: [] }
  const cfg = (id: string, n: number, at: number) => ({ t: 'config' as const, id, config: { botId: 'b2', instruction: String(n), fields: [], timeoutMin: 60 }, at })
  s = reduce(s, cfg(NEXT, 1, 1000)); s = reduce(s, cfg(NEXT, 2, 1500)); s = reduce(s, cfg(NEXT, 3, 2400))
  expect(s.past).toHaveLength(1)
  s = reduce(s, cfg(NEXT, 4, 4000))
  expect(s.past).toHaveLength(2)
  s = reduce(s, cfg(LAN, 5, 4100))
  expect(s.past).toHaveLength(3)
  s = reduce(s, cfg(LAN, 6, 4200)); s = reduce(s, { t: 'cfgBreak' }); s = reduce(s, cfg(LAN, 7, 4300))
  expect(s.past).toHaveLength(4)
})

test('mã trường bị bước sau dùng qua {{tên.mã}} thì khoá; chưa dùng thì vẫn tự sinh theo tên', async () => {
  const g = branchy()
  ;(g.steps.find((s) => s.id === LAN)!.config as any).fields.push({ key: 'ghi_chu', name: 'Ghi chú', type: 'text', description: '', required: true })
  const { probe } = setup(g, LAN)
  const n1 = await screen.findByRole('textbox', { name: 'Tên trường 1' })
  await userEvent.type(n1, ' mới')
  expect(cfgOf(probe, LAN).fields[0]).toMatchObject({ key: 'so_tien', name: 'Số tiền mới' })
  expect(screen.getByText(/Mã: so_tien \(đang được bước sau dùng/)).toBeTruthy()
  await userEvent.type(screen.getByRole('textbox', { name: 'Tên trường 2' }), ' x')
  expect(cfgOf(probe, LAN).fields[1].key).toBe('ghi_chu_x')
})

test('Theo giá trị: ô mã nhánh đã nối cổng bị khoá kèm lời báo', async () => {
  const SW = 's_switch01'
  const g: Graph = {
    steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), mk(SW, 'logic.switch', 'Theo giá trị', { value: '', cases: [{ key: 'a', equals: 'a' }, { key: 'b', equals: 'b' }] }, 140), mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: '', fields: [], timeoutMin: 60 }, 280)],
    edges: [{ from: T, port: 'next', to: SW }, { from: SW, port: 'a', to: LAN }],
  }
  setup(g, SW)
  const a = (await screen.findByRole('textbox', { name: 'Tên nhánh 1' })) as HTMLInputElement
  const b = screen.getByRole('textbox', { name: 'Tên nhánh 2' }) as HTMLInputElement
  expect(a.readOnly).toBe(true)
  expect(b.readOnly).toBe(false)
  expect(screen.getAllByText(/đã nối sang bước khác/)).toHaveLength(1)
})

test('ghi vào bảng: cột đã lưu trữ trong values và match hiện "Cột không còn" kèm nút gỡ', async () => {
  const { probe } = setup(solo(mk(LAN, 'table.write', 'Ghi vào bảng', { tableId: 't1', mode: 'update_by_match', values: { c_cu: 'x', c_customer: 'y' }, match: { columnId: 'c_cu', value: 'z' } })), LAN)
  await userEvent.click(await screen.findByRole('button', { name: /Gỡ giá trị của cột không còn c_cu/ }))
  expect(cfgOf(probe, LAN).values).toEqual({ c_customer: 'y' })
  const sel = screen.getByRole('combobox', { name: 'Cột đối chiếu' })
  expect(within(sel).getByRole('option', { name: 'Cột không còn' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ cột đối chiếu không còn' }))
  expect(cfgOf(probe, LAN).match).toEqual({ columnId: '', value: 'z' })
})

test('hộp người: báo đang tải, giới hạn 20 người', async () => {
  const many = Array.from({ length: 22 }, (_, i) => ({ userId: `u${i}`, name: `Người ${i}`, email: `n${i}@a.vn`, role: 'member', bots: [] }))
  setup(solo(mk(LAN, 'send.message', 'Gửi tin', { to: 'member', userIds: many.slice(0, 20).map((m) => m.userId), text: 'x' })), LAN, {
    rpc: (f) => { f.data.spaceMembers = { s2: many as never } },
  })
  expect(await screen.findByText(/Đã chọn đủ 20 người/)).toBeTruthy()
  expect(((await screen.findByRole('checkbox', { name: 'Người 21' })) as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('checkbox', { name: 'Người 21' }) as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('checkbox', { name: 'Người 3' }) as HTMLInputElement).disabled).toBe(false)
})

test('tên bước sai: rời ô thì giữ tên cũ và vẫn báo lý do', async () => {
  setup(branchy(), NEXT)
  const name = await screen.findByRole('textbox', { name: 'Tên bước' })
  await userEvent.clear(name)
  await userEvent.type(name, 'Bot Lan')
  await userEvent.tab()
  expect((name as HTMLInputElement).value).toBe('Bot Tín')
  expect(screen.getByRole('alert').textContent).toMatch(/Chưa đổi tên.*Đã có bước khác tên này/)
})

test('trường kết quả của bot có ô mô tả; bộ lọc nhúng không phải hộp thoại; link biểu mẫu chỉ hiện khi bật', async () => {
  const { probe } = setup(solo(mk(LAN, 'bot.task', 'Bot Lan', { botId: 'b2', instruction: 'x', fields: [{ key: 'tien', name: 'Tiền', type: 'text', description: '', required: true }], timeoutMin: 60 })), LAN)
  await userEvent.type(await screen.findByRole('textbox', { name: 'Mô tả của Tiền' }), 'Số VND')
  expect(cfgOf(probe, LAN).fields[0].description).toBe('Số VND')
})

test('bộ lọc dòng mới nhúng trong form: không có role=dialog', async () => {
  setup(trig(mk(T, 'trigger.table_row', 'Dòng mới', { tableId: 't1', filters: [] })), T)
  await screen.findByRole('group', { name: 'Lọc' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('biểu mẫu chưa bật (không có formUrl): không hiện link kể cả sau khi đổi', async () => {
  setup(trig(mk(T, 'trigger.form', 'Biểu mẫu', FORM_CFG)), T, { wf: { trigger: { webhookUrl: null, formUrl: null, routineId: null } } })
  expect(await screen.findByText(/Bật workflow để có link biểu mẫu/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Đổi link' })).toBeNull()
})

test('gợi ý biến lấy đầu ra của nhiều lần chạy thử gần nhất', async () => {
  const items = [{ id: 'r2' }, { id: 'r1' }]
  const runs: Record<string, unknown> = {
    r2: { steps: [{ stepId: LAN, seq: 1, status: 'succeeded', output: { moi: 1 } }] },
    r1: { steps: [{ stepId: LAN, seq: 1, status: 'succeeded', output: { cu: 1 } }, { stepId: T, seq: 0, status: 'succeeded', output: { ten_cu: 'a' } }] },
  }
  setup(branchy(), NEXT, {
    rpc: (f) => {
      f.rpc.workflows = { ...f.rpc.workflows, runs: { ...f.rpc.workflows.runs, list: async () => ({ items, nextBefore: null, nextBeforeId: null }), get: async ({ runId }: { runId: string }) => runs[runId] } } as never
    },
  })
  const box = await screen.findByRole('combobox', { name: 'Lời giao' })
  await userEvent.click(box)
  await waitFor(async () => {
    await userEvent.clear(box)
    await userEvent.type(box, '{{{{')
    const labels = within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)
    expect(labels).toEqual(expect.arrayContaining(['Bot Lan.moi', 'Chạy tay.ten_cu']))
  })
})

// ---------- vòng sửa 2 ----------

test('hộp người: khi danh sách chưa tải được thì không gọi ai là "đã rời space"', async () => {
  setup(solo(mk(LAN, 'send.message', 'Gửi tin', { to: 'member', userIds: ['u1'], text: 'x' })), LAN, {
    rpc: (f) => { f.rpc.spaces = { ...f.rpc.spaces, members: async () => { throw new Error('lỗi mạng') } } as never },
  })
  expect(await screen.findByText(/Không tải được danh sách người/)).toBeTruthy()
  expect(screen.queryByText('Người đã rời space')).toBeNull()
})

test('biểu mẫu: workflow chưa bật thì không hiện link dù formUrl có sẵn', async () => {
  setup(trig(mk(T, 'trigger.form', 'Biểu mẫu', FORM_CFG)), T, { wf: { status: 'off', trigger: { webhookUrl: null, formUrl: 'https://aris.test/f/cu', routineId: null } } })
  expect(await screen.findByText(/Bật workflow để có link biểu mẫu/)).toBeTruthy()
  expect(screen.queryByText('https://aris.test/f/cu')).toBeNull()
})

test('gợi ý biến: bấm con trỏ vào giữa biến đã đóng không tự mở danh sách; gõ trong đó thì mở', async () => {
  const g = branchy()
  g.steps.find((s) => s.id === NEXT)!.config = { botId: 'b2', instruction: 'Chào {{Chạy tay.ten}} nhé', fields: [], timeoutMin: 60 }
  setup(g, NEXT)
  const box = (await screen.findByRole('combobox', { name: 'Lời giao' })) as HTMLTextAreaElement
  await userEvent.click(box)
  box.setSelectionRange(11, 11); fireEvent.select(box)
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.type(box, ' ', { initialSelectionStart: 11, initialSelectionEnd: 11 })
  expect(await screen.findByRole('listbox')).toBeTruthy()
})

test('gửi tin tới kênh: ô tìm gửi q lên máy chủ sau một nhịp', async () => {
  const seen: unknown[] = []
  setup(solo(mk(MSG, 'send.message', 'Gửi tin', { to: 'channel', channelId: 'ch1', threadId: '', text: 'x' })), MSG, {
    rpc: (f) => {
      f.rpc.channels = { ...f.rpc.channels, list: async () => ({ mine: [chan('ch1', 'Zalo CSKH', 's2')], staffed: [] }) } as never
      f.rpc.workflows = { ...f.rpc.workflows, channelTargets: async (i: unknown) => { seen.push(i); return { rooms: [], threads: [{ id: 'th2', name: 'Khách A', kind: 'direct' }] } } } as never
    },
  })
  await userEvent.type(await screen.findByRole('searchbox', { name: 'Tìm cuộc trò chuyện' }), 'Khách')
  await waitFor(() => expect(seen).toContainEqual({ id: 'w1', channelId: 'ch1', q: 'Khách' }))
})

test('gửi tin tới kênh: đổi kênh khi đang tải không hiện cuộc trò chuyện của kênh cũ; giá trị đã chọn luôn có option', async () => {
  let release: () => void = () => {}
  setup(solo(mk(MSG, 'send.message', 'Gửi tin', { to: 'channel', channelId: 'ch1', threadId: 'th_cu', text: 'x' })), MSG, {
    rpc: (f) => {
      f.rpc.channels = { ...f.rpc.channels, list: async () => ({ mine: [chan('ch1', 'Kênh 1', 's2'), chan('ch2', 'Kênh 2', 's2')], staffed: [] }) } as never
      f.rpc.workflows = { ...f.rpc.workflows, channelTargets: async (i: { channelId: string }) => {
        if (i.channelId === 'ch2') await new Promise<void>((r) => { release = r })
        return { rooms: [], threads: i.channelId === 'ch1' ? [{ id: 'th1', name: 'Của kênh 1', kind: 'group' }] : [{ id: 'th2', name: 'Của kênh 2', kind: 'group' }] }
      } } as never
    },
  })
  const th = await screen.findByRole('combobox', { name: 'Chọn cuộc trò chuyện' })
  await within(th).findByRole('option', { name: /Của kênh 1/ })
  expect(within(th).getByRole('option', { name: 'Cuộc trò chuyện đã chọn' })).toBeTruthy()
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Kênh' }), 'ch2')
  await waitFor(() => expect(within(screen.getByRole('combobox', { name: 'Chọn cuộc trò chuyện' })).queryByRole('option', { name: /Của kênh 1/ })).toBeNull())
  release()
  await within(screen.getByRole('combobox', { name: 'Chọn cuộc trò chuyện' })).findByRole('option', { name: /Của kênh 2/ })
})
