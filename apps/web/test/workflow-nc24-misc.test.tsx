// NC24 Task 16: công tắc thử lại, "thử lại 2/3", hộp Báo lỗi, dải bot sửa nháp (xem thay đổi, hoàn tác có hỏi), thẻ chat Nháp,
// Từ mẫu, nhập/xuất tệp, chọn bảng cho ô bảng trống, hai lỗi nhỏ.
import { useQuery } from '@tanstack/react-query'
import { useReducer, useState, type ReactNode } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Graph, Step } from '@aris/contracts/workflows'
import { useRpc } from '../src/lib/rpc.ts'
import { reduce, type EditorState } from '../src/workflows/graph-state.ts'
import { StepPanel } from '../src/workflows/StepPanel.tsx'
import { RunsTab } from '../src/workflows/RunsTab.tsx'
import { columnRefs, varOptions } from '../src/workflows/vars.ts'
import { WorkflowMenu } from '../src/workflows/WorkflowMenu.tsx'
import { WorkflowsPage } from '../src/workflows/WorkflowsPage.tsx'
import { DraftBanner } from '../src/workflows/DraftDiff.tsx'
import { WorkflowDraftCard } from '../src/workflows/WorkflowDraftCard.tsx'
import { TablesPage } from '../src/tables/TablesPage.tsx'
import { TemplateDialog } from '../src/workflows/TemplateDialog.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
afterEach(() => { history.replaceState(null, '', '/'); try { localStorage.clear() } catch {} })

const mk = (id: string, kind: Step['kind'], name: string, config: unknown, y = 0): Step => ({ id, kind, name, config, pos: { x: 0, y } })
const T = 's_trigger1', RD = 's_tabread1', BT = 's_bottask1'
const actor = { kind: 'user' as const, id: 'u1', name: 'Lan' }
const table = (id: string, name: string, columns: unknown[]) => ({ id, name, description: null, rowCount: 3, columnCount: columns.length, updatedAt: new Date(), createdBy: actor, archivedAt: null, canDelete: true, columns, schemaRev: 1, views: [] })
const dataTables = [table('t1', 'Đơn hàng', [{ id: 'c_customer', name: 'Khách', type: 'text' }, { id: 'c_tt', name: 'Trạng thái', type: 'text' }])] as never
const WF = { id: 'w1', spaceId: 's2', name: 'Duyệt đơn', status: 'on', trigger: { webhookUrl: null, formUrl: null, routineId: null }, alert: { mode: 'first', userIds: [] }, canDelete: true }
const MEMBERS = { s2: [{ userId: 'u1', name: 'Minh Anh', email: 'm@a.vn', role: 'owner', bots: [] }, { userId: 'u2', name: 'Sếp Hùng', email: 'h@a.vn', role: 'member', bots: [] }] } as never

interface Probe { graph: Graph }
function Harness({ graph, sel, probe }: { graph: Graph; sel: string; probe: Probe }) {
  const rpc = useRpc()
  const [state, dispatch] = useReducer(reduce, { graph, past: [], future: [], selected: [sel] } as EditorState)
  const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
  probe.graph = state.graph
  const step = state.graph.steps.find((s) => s.id === sel)!
  if (!wf.data) return null
  return <StepPanel key={step.id} step={step} graph={state.graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}}
    onConfig={(config) => dispatch({ t: 'config', id: step.id, config, at: Date.now() })} onRetry={(on) => dispatch({ t: 'retry', id: step.id, on })}
    onPickTable={(id, table) => dispatch({ t: 'pickTable', id, table })} onConvertCols={(id, columns) => dispatch({ t: 'convertCols', id, columns })}
    onSettle={() => {}} onRename={() => {}} onKey={() => {}} pins={{}} onPins={() => {}} beforeRun={async () => true} />
}
function setupPanel(graph: Graph, sel: string) {
  const f = fakeRpc({ dataTables })
  const probe: Probe = { graph }
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  mountWith(f, <Harness graph={graph} sel={sel} probe={probe} />)
  return { f, probe }
}
const stepOf = (p: Probe, id: string) => p.graph.steps.find((s) => s.id === id)!
const readCfg = (over: Record<string, unknown> = {}) => ({ tableId: '', match: 'all', filters: [], sort: [], limit: 20, columns: [], ...over })
const g2 = (s: Step): Graph => ({ steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), { ...s, pos: { x: 0, y: 140 } }], edges: [{ from: T, port: 'next', to: s.id }] })

// ---------- thử lại ----------

test('Thử lại: công tắc chỉ hiện với loại bước thử lại được, mặc định bật, tắt ghi retry:false, bật lại bỏ khoá', async () => {
  const { probe } = setupPanel(g2(mk(RD, 'table.read', 'Tìm dòng', readCfg())), RD)
  const sw = (await screen.findByRole('checkbox', { name: 'Tự thử lại khi lỗi tạm thời' })) as HTMLInputElement
  expect(sw.checked).toBe(true)
  await userEvent.click(sw)
  expect(stepOf(probe, RD).retry).toBe(false)
  expect(sw.checked).toBe(false)
  await userEvent.click(sw)
  expect(stepOf(probe, RD).retry).toBeUndefined()
})

test('Thử lại: bước không thử lại được (giao bot) không có công tắc', async () => {
  setupPanel(g2(mk(BT, 'bot.task', 'Soạn', { botId: '', instruction: '', fields: [], timeoutMin: 60 })), BT)
  await screen.findByRole('tab', { name: 'Cấu hình' })
  expect(screen.queryByRole('checkbox', { name: 'Tự thử lại khi lỗi tạm thời' })).toBeNull()
})

test('Lần chạy: bước chờ thử lại hiện "Đang chờ thử lại lần 2/3, lúc HH:mm" và giữ các lần trước', async () => {
  const due = new Date(Date.now() + 120_000)
  const hhmm = due.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const now = Date.now()
  const sr = (attempt: number, over: Record<string, unknown>) => ({ id: `sr${attempt}`, stepId: RD, seq: 2, attempt, status: 'failed', waitReason: null, dueAt: null, port: null, input: {}, output: null, errorCode: 'TRANSIENT', error: 'Máy chủ bận', botRunId: null, botThreadId: null, botId: null, startedAt: new Date(now - 90_000).toISOString(), endedAt: new Date(now - 80_000).toISOString(), ...over })
  const graph = { steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1' }), 140)], edges: [{ from: T, port: 'next', to: RD }] }
  const run = { id: 'r1', mode: 'real', trigger: 'manual', status: 'waiting', error: null, createdAt: new Date(now - 100_000).toISOString(), endedAt: null, at: { stepId: RD, name: 'Tìm dòng', status: 'waiting' }, graph, input: {}, steps: [sr(1, {}), sr(2, { status: 'waiting', waitReason: 'retry', dueAt: due.toISOString(), endedAt: null, retryLeft: 2 })], versionId: 'v1', linkUrl: null, retryNeedsConfig: false, canUseCurrentConfig: true }
  const f = fakeRpc({})
  f.rpc.workflows = { ...f.rpc.workflows, runs: { ...(f.rpc.workflows as any).runs, list: async () => ({ items: [], nextBefore: null, nextBeforeId: null }), get: async () => run } } as never
  mountWith(f, <RunsTab workflow={{ ...WF, draft: graph, draftRevision: 1, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1' } as never} runId="r1" />)
  expect(await screen.findByText(`Đang chờ thử lại lần 2/3, lúc ${hhmm}`)).toBeTruthy()
  expect(screen.getByText('Lần thử 2')).toBeTruthy()
})

// ---------- báo lỗi, xuất tệp (menu) ----------

function menu(over: Record<string, unknown> = {}) {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  const calls: Array<[string, any]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows, get: async () => WF,
    setAlert: async (i: unknown) => { calls.push(['setAlert', i]); return { ok: true as const } },
    export: async (i: unknown) => { calls.push(['export', i]); return { filename: 'duyet-don.aris-workflow.json', file: { format: 'aris-workflow', version: 1, name: 'Duyệt đơn', description: '', graph: { steps: [], edges: [] }, needs: [] }, warnings: ['Kết nối dùng chung đã đổi thành kết nối của bạn'] } },
    ...over,
  } as never
  mountWith(f, <WorkflowMenu id="w1" name="Duyệt đơn" canDelete />)
  return { f, calls }
}

test('Báo lỗi: hộp theo cấu hình hiện có, chọn "Mỗi lần" và người nhận rồi lưu qua setAlert', async () => {
  const { calls } = menu()
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Báo lỗi…' }))
  const dlg = await screen.findByRole('dialog', { name: 'Báo lỗi' })
  const first = (await within(dlg).findByRole('radio', { name: /Lần đầu/ })) as HTMLInputElement
  expect(first.checked).toBe(true)
  await userEvent.click(within(dlg).getByRole('radio', { name: /Mỗi lần/ }))
  await userEvent.click(await within(dlg).findByRole('checkbox', { name: 'Sếp Hùng' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'setAlert')?.[1]).toEqual({ id: 'w1', alert: { mode: 'every', userIds: ['u2'] } }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('Báo lỗi: lỗi máy chủ hiện lời và giữ hộp; chọn Tắt thì không cần người nhận', async () => {
  const { calls } = menu({ setAlert: async () => { throw Object.assign(new Error('Người nhận phải ở trong space'), { code: 'BAD_REQUEST' }) } })
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Báo lỗi…' }))
  const dlg = await screen.findByRole('dialog', { name: 'Báo lỗi' })
  await userEvent.click(await within(dlg).findByRole('radio', { name: /Tắt/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Người nhận phải ở trong space/)
  expect(calls.length).toBe(0)
})

test('Xuất tệp: hộp nhắc nội dung tự gõ vẫn nằm trong tệp, hiện cảnh báo của máy chủ và nút Tải về', async () => {
  const create = vi.fn(() => 'blob:x'); const revoke = vi.fn()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }))
  menu()
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xuất tệp…' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất workflow ra tệp' })
  expect(within(dlg).getByText(/lời giao bot, lời đề xuất và nội dung thư/i)).toBeTruthy()
  expect(await within(dlg).findByText(/Kết nối dùng chung đã đổi thành kết nối của bạn/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tải về' }))
  expect(create).toHaveBeenCalledTimes(1)
})

// ---------- dải bot sửa nháp ----------

const A = 's_aaaaaaa1', B = 's_bbbbbbb1', C = 's_ccccccc1'
const oldG: Graph = { steps: [mk(A, 'trigger.manual', 'Chạy tay', { fields: [] }), mk(B, 'send.message', 'Gửi tin', { to: 'member', userIds: [], text: 'a' }, 140), mk(C, 'wait.delay', 'Chờ', { mode: 'for', minutes: 5 }, 280)], edges: [{ from: A, port: 'next', to: B }, { from: B, port: 'done', to: C }] }
const newG: Graph = { steps: [mk(A, 'trigger.manual', 'Chạy tay', { fields: [] }), mk(B, 'send.message', 'Gửi tin', { to: 'member', userIds: [], text: 'b' }, 140), mk('s_ddddddd1', 'table.read', 'Tìm dòng', readCfg(), 280)], edges: [{ from: A, port: 'next', to: B }] }
// Một mốc hôm nay luôn nằm trong quá khứ (0 giờ 00): không phụ thuộc giờ máy đang chạy test. Tên giữ như cũ.
const TODAY_1042 = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString() })()
const backup = (over: Record<string, unknown> = {}) => ({ id: 'bk1', revision: 4, createdAt: TODAY_1042, restoredAt: null, botId: 'b1', by: { id: 'u1', name: 'Minh Anh' }, graph: oldG, ...over })

function banner(backups: unknown[], draftRevision = 5, onRestored = vi.fn()) {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  const calls: Array<[string, any]> = []
  f.rpc.workflows = { ...f.rpc.workflows, backups: { list: async () => backups, restore: async (i: unknown) => { calls.push(['restore', i]); return { revision: 6 } } } } as never
  f.rpc.bots = { ...f.rpc.bots, list: async () => [{ id: 'b1', name: 'An', spaceId: 's2' }] } as never
  const onDiff = vi.fn()
  mountWith(f, <DraftBanner workflowId="w1" spaceId="s2" graph={newG} draftRevision={draftRevision} unsaved={false} onRestored={onRestored} onDiff={onDiff} />)
  return { calls, onRestored, onDiff }
}

test('Dải bot sửa nháp: tên bot, giờ, Xem thay đổi tô thêm/đổi/bỏ và số đường nối', async () => {
  const { onDiff } = banner([backup()])
  const hhmm = new Date(TODAY_1042).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  expect(await screen.findByText(`Bot An sửa nháp lúc ${hhmm}`)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xem thay đổi' }))
  const dlg = await screen.findByRole('dialog', { name: 'Thay đổi so với bản trước khi bot sửa' })
  const items = within(dlg).getAllByRole('listitem').map((x) => x.textContent)
  expect(items).toEqual(expect.arrayContaining([expect.stringMatching(/Thêm.*Tìm dòng/), expect.stringMatching(/Đổi.*Gửi tin/), expect.stringMatching(/Bỏ.*Chờ/)]))
  expect(within(dlg).getByText(/1 đường nối/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tô trên canvas' }))
  expect(onDiff).toHaveBeenCalledWith({ added: ['s_ddddddd1'], changed: [B] })
})

test('Hoàn tác nháp: hỏi rõ sẽ đè nháp hiện tại và sửa tay không có bản sao; đồng ý mới gọi restore kèm revision', async () => {
  const { calls, onRestored } = banner([backup()], 9)
  await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
  const dlg = await screen.findByRole('dialog', { name: 'Hoàn tác bản bot sửa' })
  expect(within(dlg).getByText(/đè.*nháp hiện tại/i)).toBeTruthy()
  expect(within(dlg).getByText(/sửa tay.*không được giữ bản sao/i)).toBeTruthy()
  expect(within(dlg).getByText(/đã sửa thêm sau khi bot sửa/i)).toBeTruthy()
  expect(calls.length).toBe(0)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Hoàn tác và đè nháp' }))
  await waitFor(() => expect(calls[0]).toEqual(['restore', { id: 'w1', backupId: 'bk1', revision: 9 }]))
  await waitFor(() => expect(onRestored).toHaveBeenCalled())
})

test('Dải bot sửa nháp: không có bản sao hay bản đã hoàn tác thì không hiện', async () => {
  banner([backup({ restoredAt: '2026-12-03T11:00:00.000Z' })])
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByRole('button', { name: 'Xem thay đổi' })).toBeNull()
})

test('Thẻ chat "Nháp": tên, số bước, chỗ thiếu và nút Mở canvas', async () => {
  mountWith(fakeRpc({}), <WorkflowDraftCard card={{ kind: 'workflow-draft', id: 'w9', name: 'Nhắc khách', steps: 7, missing: 2 }} />)
  expect(screen.getByText('Nháp: Nhắc khách, 7 bước, còn 2 chỗ thiếu')).toBeTruthy()
  const a = screen.getByRole('link', { name: 'Mở canvas' }) as HTMLAnchorElement
  expect(a.getAttribute('href')).toBe('/app/workflow/w9')
})

// ---------- mẫu và tệp ----------

const TEMPLATES = [
  { id: 'customer-request', name: 'Yêu cầu khách từ biểu mẫu', description: 'Nhận biểu mẫu rồi giao bot', stepCount: 4, needs: [
    { stepId: 's_a', path: '/botId', kind: 'bot', name: 'Bot trả lời', hint: 'Bot soạn thư' }, { stepId: 's_b', path: '/roomId', kind: 'note', name: 'Phòng', hint: 'Chọn lại phòng ở bước Gửi tin' }] },
]
function pageWith(importFile: (i: any) => unknown) {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  const calls: Array<[string, any]> = []
  f.rpc.workflows = { ...f.rpc.workflows, list: async () => [], templates: async () => TEMPLATES, importFile: async (i: any) => { calls.push(['importFile', i]); return importFile(i) } } as never
  mountWith(f, <WorkflowsPage />)
  return { f, calls }
}
const dry = { id: null, needs: TEMPLATES[0]!.needs, suggestions: [{ need: 0, id: 'b1', name: 'An' }], applied: [], warnings: [] }

test('Từ mẫu: chọn mẫu, chỗ trống kiểu ghi chú chỉ hiện lời dặn, gợi ý phải được tích mới gửi', async () => {
  const { calls } = pageWith((i) => (i.dryRun ? dry : { ...dry, id: 'w-new' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Từ mẫu' }))
  const dlg = await screen.findByRole('dialog', { name: 'Tạo từ mẫu' })
  await userEvent.click(await within(dlg).findByRole('button', { name: /Yêu cầu khách từ biểu mẫu/ }))
  await waitFor(() => expect(calls.some((c) => c[1].dryRun)).toBe(true))
  expect(await within(dlg).findByText(/Chọn lại phòng ở bước Gửi tin/)).toBeTruthy()
  // ghi chú không có ô chọn
  expect(within(dlg).queryByRole('checkbox', { name: /Phòng/ })).toBeNull()
  const sug = await within(dlg).findByRole('checkbox', { name: /Bot trả lời.*An/ })
  expect((sug as HTMLInputElement).checked).toBe(false)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo workflow nháp' }))
  await waitFor(() => expect(calls.filter((c) => !c[1].dryRun).length).toBe(1))
  expect(calls.find((c) => !c[1].dryRun)![1]).toMatchObject({ spaceId: 's1', template: 'customer-request' })
  expect(calls.find((c) => !c[1].dryRun)![1].picks ?? []).toEqual([])
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w-new'))
})

test('Từ mẫu: tích gợi ý thì gửi picks theo chỉ mục need', async () => {
  const { calls } = pageWith((i) => (i.dryRun ? dry : { ...dry, id: 'w-new' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Từ mẫu' }))
  const dlg = await screen.findByRole('dialog', { name: 'Tạo từ mẫu' })
  await userEvent.click(await within(dlg).findByRole('button', { name: /Yêu cầu khách từ biểu mẫu/ }))
  await userEvent.click(await within(dlg).findByRole('checkbox', { name: /Bot trả lời.*An/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo workflow nháp' }))
  await waitFor(() => expect(calls.find((c) => !c[1].dryRun)![1].picks).toEqual([{ need: 0, id: 'b1' }]))
})

function chooseFile(text: string, name = 'a.aris-workflow.json') {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  const file = new File([text], name, { type: 'application/json' })
  fireEvent.change(input, { target: { files: [file] } })
}

test('Nhập tệp: tệp hỏng hiện lời tiếng Việt của máy chủ, không tạo gì', async () => {
  const { calls } = pageWith(() => { throw Object.assign(new Error('Tệp không phải workflow của Aris'), { code: 'BAD_REQUEST' }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập tệp' }))
  chooseFile('{"x":1}')
  const dlg = await screen.findByRole('dialog', { name: 'Nhập workflow từ tệp' })
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Tệp không phải workflow của Aris/)
  expect(calls.every((c) => c[1].dryRun)).toBe(true)
})

test('Nhập tệp: tệp quá 1 MB bị từ chối ngay ở trình duyệt, không gọi máy chủ', async () => {
  const { calls } = pageWith(() => dry)
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập tệp' }))
  chooseFile('x'.repeat(1024 * 1024 + 1))
  const dlg = await screen.findByRole('dialog', { name: 'Nhập workflow từ tệp' })
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/quá 1 MB/)
  expect(calls.length).toBe(0)
})

test('Nhập tệp: tệp tốt đi qua xác nhận gợi ý (kênh, người, kết nối phải do người dùng tích) rồi mới tạo nháp', async () => {
  const needs = [{ stepId: 's_a', path: '/channelId', kind: 'channel', name: 'Kênh Zalo' }, { stepId: 's_b', path: '/userIds/0', kind: 'person', name: 'Chị Lan' }]
  const res = { id: null, needs, suggestions: [{ need: 0, id: 'ch1', name: 'Zalo CSKH' }, { need: 1, id: 'u2', name: 'Lan' }], applied: [], warnings: ['Phòng bị bỏ'] }
  const { calls } = pageWith((i) => (i.dryRun ? res : { ...res, id: 'w-imp', warnings: [] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập tệp' }))
  chooseFile(JSON.stringify({ format: 'aris-workflow', version: 1 }))
  const dlg = await screen.findByRole('dialog', { name: 'Nhập workflow từ tệp' })
  expect(await within(dlg).findByText(/Phòng bị bỏ/)).toBeTruthy()
  const ch = await within(dlg).findByRole('checkbox', { name: /Kênh Zalo.*Zalo CSKH/ })
  const ppl = within(dlg).getByRole('checkbox', { name: /Chị Lan.*Lan/ })
  expect((ch as HTMLInputElement).checked || (ppl as HTMLInputElement).checked).toBe(false)
  await userEvent.click(ppl)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Tạo workflow nháp' }))
  await waitFor(() => expect(calls.find((c) => !c[1].dryRun)![1]).toMatchObject({ picks: [{ need: 1, id: 'u2' }] }))
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w-imp'))
})

// ---------- chọn bảng cho ô bảng trống ----------

test('Ô bảng trống: chọn bảng nối lại cột theo tên, giữ bộ lọc và sắp xếp, hiện cảnh báo', async () => {
  const cfg = readCfg({ filters: [{ column: 'Trạng thái', op: 'eq', value: 'Mới' }, { column: 'Cột lạ', op: 'eq', value: 'x' }], sort: [{ column: 'Khách', dir: 'asc' }] })
  const { probe } = setupPanel(g2(mk(RD, 'table.read', 'Tìm dòng', cfg)), RD)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  await waitFor(() => expect(stepOf(probe, RD).config).toMatchObject({ tableId: 't1' }))
  const c = stepOf(probe, RD).config as any
  expect(c.filters).toHaveLength(2)
  expect(c.filters[0].column).toBe('c_tt')
  expect(c.sort[0].column).toBe('c_customer')
  expect((await screen.findAllByRole('status')).some((n) => /Cột lạ/.test(n.textContent ?? ''))).toBe(true)
})

// ---------- hai lỗi nhỏ ----------

test('Trang Bảng trống chỉ có một câu mô tả', async () => {
  const f = fakeRpc({ dataTables: [] as never })
  mountWith(f, <TablesPage />)
  await screen.findByText(/Tạo bảng để lưu danh sách khách/)
  expect(screen.queryByText(/Lưu danh sách khách, đơn hàng hay việc theo dõi/)).toBeNull()
})

test('Minimap ẩn ở khung hẹp (CSS có luật dưới 900 px)', async () => {
  const fs = await import('node:fs')
  const css = fs.readFileSync('src/styles/workflow.css', 'utf8')
  expect(css).toMatch(/@media \(max-width: 899px\)[^{]*\{[^}]*react-flow__minimap[^}]*display: none/s)
})
void act


// ======================= Vòng sửa 1 (T16) =======================

test('Lần chạy: thiếu retryLeft thì không đoán số lần, chỉ nói đang chờ thử lại', async () => {
  const due = new Date(Date.now() + 120_000)
  const hhmm = due.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const now = Date.now()
  const sr = { id: 'sr2', stepId: RD, seq: 2, attempt: 5, status: 'waiting', waitReason: 'retry', dueAt: due.toISOString(), port: null, input: {}, output: null, errorCode: null, error: null, botRunId: null, botThreadId: null, botId: null, startedAt: new Date(now - 9_000).toISOString(), endedAt: null }
  const graph = { steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1' }), 140)], edges: [{ from: T, port: 'next', to: RD }] }
  const run = { id: 'r1', mode: 'real', trigger: 'manual', status: 'waiting', error: null, createdAt: new Date(now - 100_000).toISOString(), endedAt: null, at: { stepId: RD, name: 'Tìm dòng', status: 'waiting' }, graph, input: {}, steps: [sr], versionId: 'v1', linkUrl: null, retryNeedsConfig: false, canUseCurrentConfig: true }
  const f = fakeRpc({})
  f.rpc.workflows = { ...f.rpc.workflows, runs: { ...(f.rpc.workflows as any).runs, list: async () => ({ items: [], nextBefore: null, nextBeforeId: null }), get: async () => run } } as never
  mountWith(f, <RunsTab workflow={{ ...WF, draft: graph, draftRevision: 1, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1' } as never} runId="r1" />)
  expect(await screen.findByText(`Đang chờ thử lại, lúc ${hhmm}`)).toBeTruthy()
})

test('Báo lỗi: chọn Tắt vẫn giữ danh sách người báo thêm; lời giải thích không mâu thuẫn', async () => {
  const { calls } = menu()
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Báo lỗi…' }))
  const dlg = await screen.findByRole('dialog', { name: 'Báo lỗi' })
  await userEvent.click(await within(dlg).findByRole('checkbox', { name: 'Sếp Hùng' }))
  await userEvent.click(within(dlg).getByRole('radio', { name: /Tắt/ }))
  expect(within(dlg).queryByText(/Người chạy workflow luôn được báo\./)).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(calls.find((c) => c[0] === 'setAlert')?.[1]).toEqual({ id: 'w1', alert: { mode: 'off', userIds: ['u2'] } }))
})

test('Báo lỗi: tối đa 10 người (đúng trần của máy chủ), và mỗi lần mở lấy cấu hình mới', async () => {
  const many = { s2: Array.from({ length: 12 }, (_, i) => ({ userId: `u${i}`, name: `Người ${i}`, email: `n${i}@a.vn`, role: 'member', bots: [] })) } as never
  const f = fakeRpc({ spaceMembers: many })
  let gets = 0
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => { gets++; return WF } } as never
  mountWith(f, <WorkflowMenu id="w1" name="Duyệt đơn" canDelete />)
  for (let round = 0; round < 2; round++) {
    await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Báo lỗi…' }))
    const dlg = await screen.findByRole('dialog', { name: 'Báo lỗi' })
    if (round === 0) {
      for (let i = 0; i < 10; i++) await userEvent.click(await within(dlg).findByRole('checkbox', { name: `Người ${i}` }))
      expect((within(dlg).getByRole('checkbox', { name: 'Người 10' }) as HTMLInputElement).disabled).toBe(true)
      expect(within(dlg).getByText(/Đã chọn đủ 10 người/)).toBeTruthy()
    }
    await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  }
  expect(gets).toBe(2)
})

function exportMenu(over: { flush?: () => Promise<boolean>; version?: unknown } = {}) {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  const calls: Array<[string, any]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows, get: async () => ({ ...WF, currentVersion: over.version === undefined ? { id: 'v7', version: 7, createdAt: '2026-12-01T10:00:00.000Z' } : over.version }),
    export: async (i: unknown) => { calls.push(['export', i]); return { filename: 'a.aris-workflow.json', file: { format: 'aris-workflow', version: 1, name: 'Duyệt đơn', description: '', graph: { steps: [], edges: [] }, needs: [] }, warnings: [] } },
  } as never
  mountWith(f, <WorkflowMenu id="w1" name="Duyệt đơn" canDelete {...(over.flush ? { flush: over.flush } : {})} />)
  return { calls }
}
async function openExport() {
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xuất tệp…' }))
  return screen.findByRole('dialog', { name: 'Xuất workflow ra tệp' })
}

test('Xuất tệp: chọn Nháp hoặc Phiên bản hiện hành (gửi versionId); nháp được lưu nốt trước khi xuất', async () => {
  const flush = vi.fn(async () => true)
  const { calls } = exportMenu({ flush })
  const dlg = await openExport()
  await waitFor(() => expect(calls[0]?.[1]).toEqual({ id: 'w1' }))
  expect(flush).toHaveBeenCalledTimes(1)
  await userEvent.click(await within(dlg).findByRole('radio', { name: /Phiên bản hiện hành \(v7\)/ }))
  await waitFor(() => expect(calls.at(-1)![1]).toEqual({ id: 'w1', versionId: 'v7' }))
  expect(flush).toHaveBeenCalledTimes(1)
})

test('Xuất tệp: chưa lưu được nháp thì báo lỗi, không xuất; chưa xuất bản thì chỉ có nháp', async () => {
  const { calls } = exportMenu({ flush: async () => false })
  const dlg = await openExport()
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Chưa lưu được bản nháp/)
  expect(calls.length).toBe(0)
})

test('Xuất tệp: workflow chưa xuất bản không có lựa chọn phiên bản', async () => {
  exportMenu({ version: null })
  const dlg = await openExport()
  await within(dlg).findByRole('button', { name: 'Tải về' })
  expect(within(dlg).queryByRole('radio')).toBeNull()
})

test('Hộp thoại: focus ban đầu nằm trong hộp (Báo lỗi, Xuất tệp)', async () => {
  menu()
  await userEvent.click(screen.getByRole('button', { name: /Thêm thao tác cho workflow/ }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Báo lỗi…' }))
  const dlg = await screen.findByRole('dialog', { name: 'Báo lỗi' })
  expect(dlg.contains(document.activeElement)).toBe(true)
})

// ---------- dải bot sửa nháp, vòng 1 ----------

function Swappable({ children }: { children(g: Graph): ReactNode }) {
  const [g, setG] = useState(newG)
  return <>{children(g)}<button type="button" onClick={() => setG(oldG)}>đổi nháp thành bản cũ</button></>
}
function banner2(opts: { backups?: unknown[]; restore?: () => Promise<unknown>; publishedAt?: string | null; onStale?: () => void } = {}) {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  f.rpc.workflows = { ...f.rpc.workflows, backups: { list: async () => opts.backups ?? [backup()], restore: opts.restore ?? (async () => ({ revision: 6 })) } } as never
  f.rpc.bots = { ...f.rpc.bots, list: async () => [{ id: 'b1', name: 'An', spaceId: 's2' }] } as never
  const onDiff = vi.fn()
  mountWith(f, <Swappable>{(g) => <DraftBanner workflowId="w1" spaceId="s2" graph={g} draftRevision={5} unsaved={false} onRestored={() => {}} onDiff={onDiff} publishedAt={opts.publishedAt ?? null} {...(opts.onStale ? { onStale: opts.onStale } : {})} />}</Swappable>)
  return { onDiff }
}

test('Dải bot sửa nháp: bản sao của hôm khác ghi cả ngày', async () => {
  const old = new Date(Date.now() - 3 * 86_400_000); old.setHours(10, 42, 0, 0)
  banner2({ backups: [backup({ createdAt: old.toISOString() })] })
  const dd = `${String(old.getDate()).padStart(2, '0')}/${String(old.getMonth() + 1).padStart(2, '0')}`
  expect(await screen.findByText(new RegExp(`Bot An sửa nháp lúc .* ngày ${dd}`))).toBeTruthy()
})

test('Dải bot sửa nháp: bấm Ẩn thì được nhớ cho lần mở sau; xuất bản sau lần bot sửa thì tự ẩn', async () => {
  banner2()
  await userEvent.click(await screen.findByRole('button', { name: 'Ẩn' }))
  expect(screen.queryByRole('button', { name: 'Xem thay đổi' })).toBeNull()
  expect(localStorage.getItem('aris.wf.botbar.hidden.w1')).toBe('bk1')
})
test('Dải bot sửa nháp: đã ẩn từ trước thì mở lại vẫn ẩn', async () => {
  localStorage.setItem('aris.wf.botbar.hidden.w1', 'bk1')
  banner2()
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByRole('button', { name: 'Xem thay đổi' })).toBeNull()
})
test('Dải bot sửa nháp: đã xuất bản sau lần bot sửa thì không hiện', async () => {
  banner2({ publishedAt: new Date(Date.now() + 60_000).toISOString() })
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByRole('button', { name: 'Xem thay đổi' })).toBeNull()
})

test('Dải bot sửa nháp: đang tô thì nháp đổi là tô lại theo nháp mới', async () => {
  const { onDiff } = banner2()
  await userEvent.click(await screen.findByRole('button', { name: 'Xem thay đổi' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Tô trên canvas' }))
  expect(onDiff).toHaveBeenLastCalledWith({ added: ['s_ddddddd1'], changed: [B] })
  await userEvent.click(screen.getByRole('button', { name: 'đổi nháp thành bản cũ' }))
  await waitFor(() => expect(onDiff).toHaveBeenLastCalledWith({ added: [], changed: [] }))
})

test('Hoàn tác nháp: máy chủ báo STALE thì đóng hộp và báo chủ bật băng "Có người vừa sửa"', async () => {
  const onStale = vi.fn()
  banner2({ restore: async () => { throw Object.assign(new Error('Nháp đã đổi'), { data: { code: 'STALE' } }) }, onStale })
  await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
  const dlg = await screen.findByRole('dialog', { name: 'Hoàn tác bản bot sửa' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Hoàn tác và đè nháp' }))
  await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('Tô thay đổi của bot: CSS có vòng màu theo token (sáng và tối), thắng .sel, không màu cứng; thẻ có nhãn chữ', () => {
  const css = readFileSync('src/styles/workflow.css', 'utf8')
  expect(css).toMatch(/\.wf-node\.sel\.diff-added \{[^}]*var\(--accent\)/)
  expect(css).not.toMatch(/#1f9d55/i)
  const node = readFileSync('src/workflows/StepNode.tsx', 'utf8')
  expect(node).toMatch(/Bot mới thêm/)
  expect(node).toMatch(/Bot đã đổi/)
})

// ---------- chọn bảng, vòng 1 ----------

function setupPick(graph: Graph, sel: string, getTable: (id: string) => Promise<unknown>) {
  const f = fakeRpc({ dataTables })
  const probe: Probe & { dispatch?: (a: any) => void } = { graph }
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  f.rpc.tables = { ...f.rpc.tables, get: async (i: any) => getTable(i.tableId) } as never
  function H() {
    const rpc = useRpc()
    const [state, dispatch] = useReducer(reduce, { graph, past: [], future: [], selected: [sel] } as EditorState)
    const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
    probe.graph = state.graph; probe.dispatch = dispatch
    const step = state.graph.steps.find((x) => x.id === sel)!
    if (!wf.data) return null
    return <StepPanel key={step.id} step={step} graph={state.graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}}
      onConfig={(config) => dispatch({ t: 'config', id: step.id, config, at: Date.now() })} onPickTable={(id, table) => dispatch({ t: 'pickTable', id, table })}
      onSettle={() => {}} onRename={() => {}} onKey={() => {}} pins={{}} onPins={() => {}} beforeRun={async () => true} />
  }
  mountWith(f, <H />)
  return { probe }
}
const BOOM = async () => { throw new Error('mạng đứt') }

test('Chọn bảng cho ô trống: tải cột lỗi thì KHÔNG đổi gì (kể cả bộ lọc), báo lỗi để chọn lại — Tìm dòng', async () => {
  const cfg = readCfg({ filters: [{ column: 'Trạng thái', op: 'eq', value: 'Mới' }], sort: [{ column: 'Khách', dir: 'asc' }] })
  const { probe } = setupPick(g2(mk(RD, 'table.read', 'Tìm dòng', cfg)), RD, BOOM)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  expect((await screen.findAllByRole('alert')).some((n) => /Chưa đổi gì/.test(n.textContent ?? ''))).toBe(true)
  expect(stepOf(probe, RD).config).toEqual(cfg)
  expect((screen.getByRole('combobox', { name: 'Bảng' }) as HTMLSelectElement).value).toBe('')
})

test('Chọn bảng cho ô trống: tải cột lỗi thì không đổi gì — Ghi vào bảng', async () => {
  const WR = 's_tabwrit1'
  const cfg = { tableId: '', mode: 'add', values: { 'Khách': 'An' } }
  const { probe } = setupPick(g2(mk(WR, 'table.write', 'Ghi', cfg)), WR, BOOM)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  expect((await screen.findAllByRole('alert')).some((n) => /Chưa đổi gì/.test(n.textContent ?? ''))).toBe(true)
  expect(stepOf(probe, WR).config).toEqual(cfg)
})

test('Chọn bảng cho ô trống: tải cột lỗi thì không đổi gì — Khi bảng có dòng mới', async () => {
  const TR = 's_trigtab1'
  const cfg = { tableId: '', filters: [{ column: 'Trạng thái', op: 'eq', value: 'Mới' }] }
  const f = fakeRpc({ dataTables })
  const probe: Probe = { graph: { steps: [mk(TR, 'trigger.table_row', 'Dòng mới', cfg)], edges: [] } }
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  f.rpc.tables = { ...f.rpc.tables, get: BOOM } as never
  mountWith(f, <Harness graph={probe.graph} sel={TR} probe={probe} />)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  expect((await screen.findAllByRole('alert')).some((n) => /Chưa đổi gì/.test(n.textContent ?? ''))).toBe(true)
  expect(stepOf(probe, TR).config).toEqual(cfg)
})

test('Chọn bảng cho ô trống: ô khoá khi đang tải, và nối vào đồ hiện hành (sửa trong lúc chờ không bị đè)', async () => {
  let release!: (v: unknown) => void
  const gate = new Promise((ok) => { release = ok })
  const tbl = (dataTables as any[])[0]
  const { probe } = setupPick(g2(mk(RD, 'table.read', 'Tìm dòng', readCfg({ filters: [{ column: 'Trạng thái', op: 'eq', value: 'Mới' }] }))), RD, async () => { await gate; return tbl })
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  await waitFor(() => expect((screen.getByRole('combobox', { name: 'Bảng' }) as HTMLSelectElement).disabled).toBe(true))
  // Người dùng đổi tên bước khác trong lúc chờ.
  act(() => { (probe as any).dispatch({ t: 'rename', id: T, name: 'Khởi động' }) })
  release(tbl)
  await waitFor(() => expect(stepOf(probe, RD).config).toMatchObject({ tableId: 't1' }))
  expect(stepOf(probe, T).name).toBe('Khởi động')
  expect((screen.getByRole('combobox', { name: 'Bảng' }) as HTMLSelectElement).disabled).toBe(false)
})

// ---------- mẫu, vòng 1 ----------

function tplPage(importFile: (i: any) => unknown) {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  const calls: Array<[string, any]> = []
  f.rpc.workflows = { ...f.rpc.workflows, templates: async () => TEMPLATES, importFile: async (i: any) => { calls.push(['importFile', i]); return importFile(i) } } as never
  mountWith(f, <TemplateDialog spaceId="s2" onClose={() => {}} />)
  return { calls }
}

test('Từ mẫu: máy chủ trả cảnh báo khi tạo thì giữ hộp, hiện danh sách và nút Mở canvas (không tự chuyển trang)', async () => {
  tplPage((i) => (i.dryRun ? dry : { ...dry, id: 'w-new', warnings: ['Phòng bị bỏ khi tạo'] }))
  const dlg = await screen.findByRole('dialog', { name: 'Tạo từ mẫu' })
  await userEvent.click(await within(dlg).findByRole('button', { name: /Yêu cầu khách từ biểu mẫu/ }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Tạo workflow nháp' }))
  expect(await within(dlg).findByText(/Phòng bị bỏ khi tạo/)).toBeTruthy()
  expect(location.pathname).not.toBe('/app/workflow/w-new')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Mở canvas' }))
  expect(location.pathname).toBe('/app/workflow/w-new')
})

test('Từ mẫu: đang tạo thì Esc không đóng hộp', async () => {
  let release!: (v: unknown) => void
  const gate = new Promise((ok) => { release = ok })
  const f = fakeRpc({ spaceMembers: MEMBERS })
  f.rpc.workflows = { ...f.rpc.workflows, templates: async () => TEMPLATES, importFile: async (i: any) => (i.dryRun ? dry : (await gate, { ...dry, id: 'w-new' })) } as never
  const onClose = vi.fn()
  mountWith(f, <TemplateDialog spaceId="s2" onClose={onClose} />)
  const dlg = await screen.findByRole('dialog', { name: 'Tạo từ mẫu' })
  await userEvent.click(await within(dlg).findByRole('button', { name: /Yêu cầu khách từ biểu mẫu/ }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Tạo workflow nháp' }))
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  release(null)
  await waitFor(() => expect(onClose).toHaveBeenCalled())
})

test('Từ mẫu: tải danh sách mẫu lỗi thì có nút Thử lại', async () => {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  let n = 0
  f.rpc.workflows = { ...f.rpc.workflows, templates: async () => { if (n++ === 0) throw new Error('mạng đứt'); return TEMPLATES } } as never
  mountWith(f, <TemplateDialog spaceId="s2" onClose={() => {}} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Thử lại' }))
  expect(await screen.findByRole('button', { name: /Yêu cầu khách từ biểu mẫu/ })).toBeTruthy()
})

test('Nhập tệp: chỗ trống nói rõ ở bước nào (stepName của máy chủ, không tra theo mã trong tệp)', async () => {
  const needs = [{ stepId: 's_moi', path: '/channelId', kind: 'channel', name: 'Kênh Zalo', stepName: 'Gửi tin Zalo' }]
  const res = { id: null, needs, suggestions: [], applied: [], warnings: [] }
  pageWith(() => res)
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập tệp' }))
  chooseFile(JSON.stringify({ format: 'aris-workflow', version: 1, graph: { steps: [{ id: 's_moi', name: 'Tên khác trong tệp' }] } }))
  const dlg = await screen.findByRole('dialog', { name: 'Nhập workflow từ tệp' })
  expect(await within(dlg).findByText(/Kênh Zalo \(bước Gửi tin Zalo\)/)).toBeTruthy()
  expect(within(dlg).queryByText(/Tên khác trong tệp/)).toBeNull()
})


// ======================= Vòng sửa 2 (T16) =======================

test('R2: action reducer pickTable điền bảng vào đồ hiện hành; bước không còn hoặc ô đã có bảng thì trả nguyên', () => {
  const graph = g2(mk(RD, 'table.read', 'Tìm dòng', readCfg({ filters: [{ column: 'Trạng thái', op: 'eq', value: 'Mới' }] })))
  const s0: EditorState = { graph, past: [], future: [], selected: [] }
  const tbl = { id: 't1', columns: [{ id: 'c_tt', name: 'Trạng thái' }] }
  const s1 = reduce(s0, { t: 'pickTable', id: RD, table: tbl } as never)
  expect((s1.graph.steps.find((x) => x.id === RD)!.config as any).tableId).toBe('t1')
  expect((s1.graph.steps.find((x) => x.id === RD)!.config as any).filters[0].column).toBe('c_tt')
  expect(s1.past.length).toBe(1)
  expect(reduce(s0, { t: 'pickTable', id: 's_khongco1', table: tbl } as never)).toBe(s0)
  expect(reduce(s1, { t: 'pickTable', id: RD, table: { id: 't2', columns: [] } } as never)).toBe(s1)
})

test('R2: đổi sang bước khác hay gỡ bảng bên phải trong lúc chờ tải cột thì kết quả bị bỏ, không ghi gì', async () => {
  let release!: (v: unknown) => void
  const gate = new Promise((ok) => { release = ok })
  const tbl = (dataTables as any[])[0]
  const f = fakeRpc({ dataTables })
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  f.rpc.tables = { ...f.rpc.tables, get: async () => { await gate; return tbl } } as never
  const onPick = vi.fn()
  const graph = g2(mk(RD, 'table.read', 'Tìm dòng', readCfg()))
  function H() {
    const rpc = useRpc()
    const [open, setOpen] = useState(true)
    const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
    if (!wf.data) return null
    return <>
      <button type="button" onClick={() => setOpen(false)}>gỡ panel</button>
      {open && <StepPanel key={RD} step={graph.steps[1]!} graph={graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}} onConfig={() => {}} onPickTable={onPick} onSettle={() => {}} onRename={() => {}} onKey={() => {}} pins={{}} onPins={() => {}} beforeRun={async () => true} />}
    </>
  }
  mountWith(f, <H />)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  await userEvent.click(screen.getByRole('button', { name: 'gỡ panel' }))
  release(tbl)
  await new Promise((r) => setTimeout(r, 80))
  expect(onPick).not.toHaveBeenCalled()
})

test('R3: dòng so nháp không sọc trái, loại thay đổi mang nền nhãn trạng thái (li.wf-diff-*) kèm chữ đầu dòng', () => {
  const css = readFileSync('src/styles/workflow.css', 'utf8')
  for (const [k, tone] of [['add', 'positive'], ['chg', 'warning'], ['del', 'negative']]) expect(css).toMatch(new RegExp(`\\.wf-diff li\\.wf-diff-${k} \\{[^}]*background: var\\(--pill-${tone}-bg\\); color: var\\(--pill-${tone}-ink\\)`))
  expect(css).not.toMatch(/\.wf-diff li[^{]*\{[^}]*border-left/)
  const diff = readFileSync('src/workflows/DraftDiff.tsx', 'utf8')
  for (const word of ['Thêm: ', 'Đổi: ', 'Bỏ: ']) expect(diff).toContain(word)
  expect(css).toMatch(/\.wf-node\.diff-added \{ box-shadow: 0 0 0 2px var\(--positive\)/)
  expect(css).toMatch(/\.wf-node\.diff-changed \{ box-shadow: 0 0 0 2px var\(--warning\)/)
  expect(css).not.toMatch(/pill-positive-ink\)[^;]*;[^}]*diff-added|diff-added[^}]*pill-positive-ink/)
})

function Pub({ children }: { children(p: string | null): ReactNode }) {
  const [p, setP] = useState<string | null>(null)
  return <>{children(p)}<button type="button" onClick={() => setP(new Date(Date.now() + 60_000).toISOString())}>xuất bản</button></>
}

test('Dải bot sửa nháp: dải biến mất (đã xuất bản) khi đang tô thì bỏ tô (onDiff null)', async () => {
  const f = fakeRpc({ spaceMembers: MEMBERS })
  f.rpc.workflows = { ...f.rpc.workflows, backups: { list: async () => [backup()], restore: async () => ({ revision: 6 }) } } as never
  f.rpc.bots = { ...f.rpc.bots, list: async () => [{ id: 'b1', name: 'An', spaceId: 's2' }] } as never
  const onDiff = vi.fn()
  mountWith(f, <Pub>{(p) => <DraftBanner workflowId="w1" spaceId="s2" graph={newG} draftRevision={5} unsaved={false} onRestored={() => {}} onDiff={onDiff} publishedAt={p} />}</Pub>)
  await userEvent.click(await screen.findByRole('button', { name: 'Xem thay đổi' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Tô trên canvas' }))
  await userEvent.click(screen.getByRole('button', { name: 'xuất bản' }))
  await waitFor(() => expect(onDiff).toHaveBeenLastCalledWith(null))
})

test('Hoàn tác nháp: đóng hộp bằng "Giữ nháp hiện tại" thì focus về nút Hoàn tác', async () => {
  banner([backup()])
  const btn = await screen.findByRole('button', { name: 'Hoàn tác' })
  await userEvent.click(btn)
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Hoàn tác bản bot sửa' })).getByRole('button', { name: 'Giữ nháp hiện tại' }))
  await waitFor(() => expect(document.activeElement).toBe(btn))
})

test('Nhập mẫu có cảnh báo: danh sách workflow được làm tươi (invalidate workflows)', async () => {
  let lists = 0
  const f = fakeRpc({ spaceMembers: MEMBERS })
  f.rpc.workflows = { ...f.rpc.workflows, list: async () => { lists++; return [] }, templates: async () => TEMPLATES, importFile: async (i: any) => (i.dryRun ? dry : { ...dry, id: 'w-new', warnings: ['Phòng bị bỏ'] }) } as never
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('button', { name: 'Từ mẫu' }))
  const dlg = await screen.findByRole('dialog', { name: 'Tạo từ mẫu' })
  await userEvent.click(await within(dlg).findByRole('button', { name: /Yêu cầu khách từ biểu mẫu/ }))
  const before = lists
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Tạo workflow nháp' }))
  await within(dlg).findByRole('button', { name: 'Mở canvas' })
  await waitFor(() => expect(lists).toBeGreaterThan(before))
})


// ======================= Vòng sửa 3 (T17) =======================

test('Nút Xoá trường khi trường khác đang dùng: chỉ icon (nhãn ở aria-label), không chữ dài; hỏi xong chữ ngắn', async () => {
  const TR = 's_transf01'
  const cfg = { fields: [{ key: 'a', name: 'Hạn mức mới', formula: '1' }, { key: 'b', name: 'Ghi chú', formula: '[a] + 1' }] }
  setupPanel(g2(mk(TR, 'data.transform', 'Tính', cfg)), TR)
  const btn = await screen.findByRole('button', { name: 'Xoá trường Hạn mức mới' })
  expect(btn.textContent).toBe('')
  expect(btn.querySelector('svg')).toBeTruthy()
  await userEvent.click(btn)
  expect(await screen.findByRole('button', { name: 'Vẫn xoá' })).toBeTruthy()
})

test('Từ mẫu/Nhập: không lặp nhãn loại khi tên chỗ trống đã mở đầu bằng nhãn đó ("Người Người duyệt chi")', async () => {
  const needs = [{ stepId: 's_a', path: '/approvers/0', kind: 'person', name: 'Người duyệt chi' }, { stepId: 's_b', path: '/tableId', kind: 'table', name: 'Bảng sổ chi' }, { stepId: 's_c', path: '/botId', kind: 'bot', name: 'Trả lời' }]
  pageWith(() => ({ id: null, needs, suggestions: [], applied: [], warnings: [] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập tệp' }))
  chooseFile(JSON.stringify({ format: 'aris-workflow', version: 1 }))
  const dlg = await screen.findByRole('dialog', { name: 'Nhập workflow từ tệp' })
  await within(dlg).findByText(/Bảng sổ chi/)
  expect(dlg.textContent).not.toMatch(/Người Người/)
  expect(dlg.textContent).not.toMatch(/Bảng Bảng/)
  expect(dlg.textContent).toMatch(/Bot Trả lời/)
})

test('Hộp thoại của workflow: hàng nút cho xuống dòng ở khung hẹp (CSS), không tràn trái', () => {
  const css = readFileSync('src/styles/workflow.css', 'utf8')
  expect(css).toMatch(/\.wf-dlg \.ng-foot \{[^}]*flex-wrap: wrap/)
})

test('Điện thoại: tiêu đề trang không bị ép sát mép trên, lề trái khớp nội dung, đáy chừa chỗ thanh tab (CSS)', () => {
  const css = readFileSync('src/styles/pages.css', 'utf8')
  const mq = css.slice(css.indexOf('@media (max-width: 767px)'))
  expect(mq).toMatch(/\.pg-top \{[^}]*align-content: flex-start/)
  expect(mq).toMatch(/\.pg-top:not\(:has\(\.top-back\)\) \.pg-head \{[^}]*padding-left: 8px/)
  expect(mq).toMatch(/\.pg-body \{[^}]*calc\(56px \+ env\(safe-area-inset-bottom\)/)
})

test('Canvas lần chạy: vẽ lại vừa khung khi khung đổi kích thước (xoay máy, đổi cỡ cửa sổ)', () => {
  const src = readFileSync('src/workflows/RunCanvas.tsx', 'utf8')
  expect(src).toMatch(/useStore\(\(s\) => s\.width\)/)
  expect(src).toMatch(/fitView\(/)
})

// ---------- NC25a task 2: biến cột theo mã ở kích hoạt dòng bảng ----------

const rowGraph = (text: string): Graph => ({
  steps: [mk(T, 'trigger.table_row', 'Kích hoạt', { tableId: 't1', filters: [] }), { ...mk(BT, 'bot.task', 'Soạn', { botId: '', instruction: text, fields: [], timeoutMin: 60 }), pos: { x: 0, y: 140 } }],
  edges: [{ from: T, port: 'next', to: BT }],
})

test('Gợi ý biến của kích hoạt dòng bảng: có cols.<mã> hiện tên cột, values theo tên vẫn còn; ô hiện tên cột cho biến cols', () => {
  const g = rowGraph('')
  const opts = varOptions(g, BT, new Map(), new Map([['t1', ['Khách', 'Trạng thái']]]), new Map(), new Map([['t1', [{ id: 'c_customer', name: 'Khách' }, { id: 'c_tt', name: 'Trạng thái' }]]]))
  const col = opts.find((o) => o.insert === '{{Kích hoạt.cols.c_customer}}')!
  expect(col.label).toBe('Kích hoạt.cols.Khách')
  expect(col.col).toEqual({ step: 'Kích hoạt', id: 'c_customer', name: 'Khách' })
  expect(opts.find((o) => o.insert === '{{Kích hoạt.values.Khách}}')).toBeTruthy()
  expect(columnRefs('Chào {{Kích hoạt.cols.c_customer}} {{Kích hoạt.cols.c_da_xoa}}', opts)).toEqual([{ raw: '{{Kích hoạt.cols.c_customer}}', name: 'Khách' }, { raw: '{{Kích hoạt.cols.c_da_xoa}}', name: null }])
})

test('Nút "Đổi sang biến theo cột (3 chỗ)": chỉ hiện khi có biến values đổi được, bấm đổi cả đồ, rồi nút biến mất', async () => {
  const { probe } = setupPanel(rowGraph('Khách {{Kích hoạt.values.Khách}} / {{Kích hoạt.values.Khách}} / {{Kích hoạt.values.Trạng thái}} / {{Kích hoạt.rowId}}'), T)
  const btn = await screen.findByRole('button', { name: 'Đổi sang biến theo cột (3 chỗ)' })
  await userEvent.click(btn)
  expect((stepOf(probe, BT).config as { instruction: string }).instruction).toBe('Khách {{Kích hoạt.cols.c_customer}} / {{Kích hoạt.cols.c_customer}} / {{Kích hoạt.cols.c_tt}} / {{Kích hoạt.rowId}}')
  await waitFor(() => expect(screen.queryByRole('button', { name: /Đổi sang biến theo cột/ })).toBeNull())
})

test('Nút đổi sang biến theo cột không hiện khi đồ chưa có biến values nào', async () => {
  setupPanel(rowGraph('Chào {{Kích hoạt.rowId}}'), T)
  await screen.findByRole('tab', { name: 'Cấu hình' })
  await screen.findByText('Bảng')
  expect(screen.queryByRole('button', { name: /Đổi sang biến theo cột/ })).toBeNull()
})

test('Gợi ý biến: khoá cols và cols.<mã> trong đầu ra lần thử của kích hoạt dòng bảng không thành gợi ý (không trùng, không lộ mã)', () => {
  const g = rowGraph('')
  const last = new Map<string, unknown>([[T, { rowId: 'r1', values: { Khách: 'An' }, cols: { c_customer: 'An' } }]])
  const opts = varOptions(g, BT, last, new Map([['t1', ['Khách']]]), new Map(), new Map([['t1', [{ id: 'c_customer', name: 'Khách' }]]]))
  expect(opts.filter((o) => /cols/.test(o.insert)).map((o) => o.insert)).toEqual(['{{Kích hoạt.cols.c_customer}}'])
  expect(opts.some((o) => o.label === 'Kích hoạt.cols' || o.label === 'Kích hoạt.cols.c_customer')).toBe(false)
})

test('Nút đổi sang biến theo cột: hai cột trùng tên thì nút kèm lời báo tên cột không đổi được', async () => {
  const dup = [table('t1', 'Đơn hàng', [{ id: 'c_a', name: 'Khách', type: 'text' }, { id: 'c_b', name: 'Khách', type: 'text' }, { id: 'c_tt', name: 'Trạng thái', type: 'text' }])] as never
  const f = fakeRpc({ dataTables: dup })
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  mountWith(f, <Harness graph={rowGraph('{{Kích hoạt.values.Khách}} {{Kích hoạt.values.Trạng thái}}')} sel={T} probe={{ graph: rowGraph('') }} />)
  await screen.findByRole('button', { name: 'Đổi sang biến theo cột (1 chỗ)' })
  expect(await screen.findByText(/1 tên cột không đổi được \(trùng tên hoặc đã xoá\): Khách/)).toBeTruthy()
})

test('Hệ Vịnh: bước không dải màu cạnh trên, chọn viền nhấn, lỗi viền đỏ; minimap không bóng', () => {
  const css = readFileSync('src/styles/workflow.css', 'utf8')
  expect(css).not.toMatch(/\.wf-node[^{]*\{[^}]*border-top/)
  expect(css).toMatch(/\n\.wf-node \{[^}]*padding-top: 3px/)
  expect(css).toMatch(/\n\.wf-node\.sel \{ border-color: var\(--accent\)/)
  expect(css).toMatch(/\n\.wf-node\.err \{ border-color: var\(--negative\); \}/)
  expect(css).toMatch(/react-flow__minimap \{[^}]*box-shadow: none/)
  expect(css).not.toMatch(/--wf-warn|--danger|:root/)
})
