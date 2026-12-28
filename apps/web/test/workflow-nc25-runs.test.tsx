// NC25a Task 14: thẻ duyệt cả lô (Hôm nay), lịch sử lần chạy con, dòng "Bị chặn", canvas lần chạy có Song song, hộp xuất bản có thao tác của con.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { TodayOverview } from '@aris/contracts'
import type { Graph, Step, WorkflowApprovalView } from '@aris/contracts/workflows'
import { TodayPage } from '../src/pages/TodayPage.tsx'
import { clearApprovalDrafts } from '../src/today/WorkflowApprovalsBlock.tsx'
import { RunsTab } from '../src/workflows/RunsTab.tsx'
import { walkedEdges } from '../src/workflows/run-graph.ts'
import { ConsentList, consentMark } from '../src/workflows/ConsentList.tsx'
import { PublishDialog } from '../src/workflows/PublishDialog.tsx'
import Editor from '../src/workflows/Editor.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const baseStubs = () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
}
beforeAll(baseStubs)
afterEach(() => { cleanup(); clearApprovalDrafts(); history.replaceState(null, '', '/'); try { localStorage.clear() } catch {} })

// ---------- thẻ duyệt cả lô ----------

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
const ROWS = [
  ['Nội thất An Cư', 'ketoan@ancu.example', '12.500.000 đ'],
  ['Công ty Cổ phần Thương mại Dịch vụ Xuất nhập khẩu Minh Phát', 'phongketoan.congno@minhphat.example', '148.000.000 đ'],
  ['Cà phê Mộc', 'moc@cafe.example', '3.200.000 đ'],
  ['Vận tải Hoà Bình', 'hb@vantai.example', '27.900.000 đ'],
]
const write = (to: string) => ({ step: 'Gửi nhắc', source: 'cn-gmail', op: 'gui_thu', via: 'mine' as const, args: [{ name: 'to', value: to, type: 'string' as const }, { name: 'subject', value: '<b>Nhắc công nợ</b>', type: 'string' as const }] })
const batchCard = (over: Partial<WorkflowApprovalView> = {}, rows = ROWS): WorkflowApprovalView => ({
  id: 'ap1', workflowId: 'w1', workflowName: 'Nhắc công nợ tháng 12', stepName: 'Duyệt danh sách', runId: 'r1', proposal: 'Gửi email nhắc tới các khách dưới đây.',
  choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], expiresAt: inHours(71), writes: [],
  batch: { columns: ['Khách', 'Email', 'Còn nợ'], rows: rows.map((r) => ({ cells: r, writes: [write(r[1]!)] })), picked: null, allow: ['approve'] },
  decision: null, decidedBy: null, decidedAt: null, ...over,
})
const overview = (list: WorkflowApprovalView[]): TodayOverview => ({
  enabled: true, mine: true, isAdmin: false, night: null, report: null, cards: [], suggestions: [], openWork: [], badge: list.filter((x) => !x.decision).length, watches: [], watchItems: [], workflowApprovals: list,
})
const mountToday = (list: WorkflowApprovalView[]) => {
  const f = fakeRpc({ todayOverview: overview(list) })
  mountWith(f, <TodayPage />)
  return f
}
const decides = (f: ReturnType<typeof fakeRpc>) => f.calls.filter((c) => c[0] === 'workflows.approvals.decide')
const rowBox = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^Chọn dòng \\d+: ${name}`) }) as HTMLInputElement

test('thẻ lô: mọi dòng chọn sẵn, bảng có cột, nút "Duyệt 4/4"; không có ô sửa đề xuất', async () => {
  mountToday([batchCard()])
  const sec = await screen.findByRole('region', { name: 'Workflow chờ bạn duyệt' })
  const table = within(sec).getByRole('table', { name: /Danh sách cần duyệt/ })
  expect(within(table).getByRole('columnheader', { name: 'Khách' })).toBeTruthy()
  expect(within(table).getByRole('columnheader', { name: 'Còn nợ' })).toBeTruthy()
  expect(within(table).getAllByRole('checkbox').every((c) => (c as HTMLInputElement).checked)).toBe(true)
  expect(within(sec).getByRole('button', { name: 'Duyệt 4/4' })).toBeTruthy()
  expect(within(sec).queryByRole('textbox', { name: /Đề xuất/ })).toBeNull()
  expect(within(sec).getByText('Gửi email nhắc tới các khách dưới đây.')).toBeTruthy()
})

test('thẻ lô: bỏ từng dòng, ô chọn tất nửa chọn, "Duyệt 3/4" và "Bỏ qua 1 dòng"; chọn tất lại; bỏ hết thì Duyệt khoá, chỉ Từ chối', async () => {
  mountToday([batchCard()])
  await screen.findByRole('button', { name: 'Duyệt 4/4' })
  const all = screen.getByRole('checkbox', { name: 'Chọn tất cả' }) as HTMLInputElement
  await userEvent.click(rowBox('Cà phê Mộc'))
  expect(rowBox('Cà phê Mộc').checked).toBe(false)
  expect(rowBox('Cà phê Mộc').closest('tr')!.className).toContain('off')
  expect(all.checked).toBe(false)
  expect(all.indeterminate).toBe(true)
  expect(screen.getByRole('button', { name: 'Duyệt 3/4' })).toBeTruthy()
  expect(screen.getByText('Bỏ qua 1 dòng').getAttribute('aria-live')).toBe('polite')
  await userEvent.click(all)
  expect(all.checked).toBe(true)
  expect(all.indeterminate).toBe(false)
  expect(screen.getByRole('button', { name: 'Duyệt 4/4' })).toBeTruthy()
  await userEvent.click(all)
  expect(all.checked).toBe(false)
  const ok = screen.getByRole('button', { name: 'Duyệt 0/4' }) as HTMLButtonElement
  expect(ok.disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Từ chối' }) as HTMLButtonElement).disabled).toBe(false)
  expect(screen.getByText(/Chưa chọn dòng nào/)).toBeTruthy()
})

test('thẻ lô: Duyệt gửi picked đúng chỉ số đã chọn (không gửi proposal); Từ chối không gửi picked', async () => {
  const f = mountToday([batchCard()])
  await screen.findByRole('button', { name: 'Duyệt 4/4' })
  await userEvent.click(rowBox('Nội thất An Cư'))
  await userEvent.click(rowBox('Vận tải Hoà Bình'))
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt 2/4' }))
  await waitFor(() => expect(decides(f)).toHaveLength(1))
  expect(decides(f)[0]![1]).toEqual({ approvalId: 'ap1', choice: 'approve', picked: [1, 2] })
  cleanup(); clearApprovalDrafts()
  const g = mountToday([batchCard()])
  await userEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  await waitFor(() => expect(decides(g)).toHaveLength(1))
  expect(decides(g)[0]![1]).toEqual({ approvalId: 'ap1', choice: 'reject' })
})

test('thẻ lô: lựa chọn tính là duyệt theo batch.allow (không chỉ "approve")', async () => {
  mountToday([batchCard({ choices: [{ key: 'gui', name: 'Gửi' }, { key: 'thoi', name: 'Thôi' }], batch: { ...batchCard().batch!, allow: ['gui'] } })])
  expect(await screen.findByRole('button', { name: 'Gửi 4/4' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Thôi' })).toBeTruthy()
})

test('thẻ lô: mở dòng xem tham số thật là chữ thuần (không dựng HTML)', async () => {
  mountToday([batchCard()])
  await screen.findByRole('button', { name: 'Duyệt 4/4' })
  const row = rowBox('Cà phê Mộc').closest('tr')!
  const more = within(row).getByRole('button', { name: 'Xem tham số dòng 3' })
  expect(more.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(more)
  expect(more.getAttribute('aria-expanded')).toBe('true')
  const box = document.getElementById(more.getAttribute('aria-controls')!)!
  expect(box.tagName).toBe('TR')
  expect(within(box).getByText('moc@cafe.example', { selector: '.wfa-args .wfa-val' })).toBeTruthy()
  expect(within(box).getByText('<b>Nhắc công nợ</b>')).toBeTruthy()
  expect(box.querySelector('b')).toBeNull()
  await userEvent.click(within(row).getByRole('button', { name: 'Ẩn tham số dòng 3' }))
  expect(document.getElementById(box.id)).toBeNull()
})

test('thẻ lô: bàn phím: Tab tới ô chọn, Space bỏ chọn; tới nút Duyệt, Enter gửi', async () => {
  const f = mountToday([batchCard()])
  await screen.findByRole('button', { name: 'Duyệt 4/4' })
  const all = screen.getByRole('checkbox', { name: 'Chọn tất cả' })
  all.focus()
  await userEvent.tab()
  expect(document.activeElement).toBe(rowBox('Nội thất An Cư'))
  await userEvent.keyboard(' ')
  expect(rowBox('Nội thất An Cư').checked).toBe(false)
  screen.getByRole('button', { name: 'Duyệt 3/4' }).focus()
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(decides(f)).toHaveLength(1))
  expect(decides(f)[0]![1]).toMatchObject({ picked: [1, 2, 3] })
})

test('thẻ lô đã quyết: "Đã chọn Duyệt · 3/4 dòng"', async () => {
  mountToday([batchCard({ decision: 'approve', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-khac', name: 'Thu Hà' }, batch: { ...batchCard().batch!, picked: [0, 1, 3] } })])
  expect(await screen.findByText(/Đã chọn Duyệt · 3\/4 dòng lúc \d{2}:\d{2} · Thu Hà/)).toBeTruthy()
})

test('thẻ lô đóng (rời danh sách) khi đang chọn dở: giữ lựa chọn và báo chưa gửi', async () => {
  mountToday([batchCard(), batchCard({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2' })])
  await screen.findAllByRole('button', { name: 'Duyệt 4/4' })
  const first = screen.getByRole('article', { name: /Nhắc công nợ tháng 12/ })
  await userEvent.click(within(first).getByRole('checkbox', { name: /Cà phê Mộc/ }))
  await userEvent.click(within(first).getByRole('checkbox', { name: /Vận tải Hoà Bình/ }))
  // thẻ 1 đóng phía máy chủ khi người dùng rời trang
  cleanup()
  mountToday([batchCard({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2' })])
  const ghost = await screen.findByText(/Lựa chọn của bạn chưa được gửi/)
  expect(ghost.textContent).toMatch(/2\/4 dòng/)
  const card = ghost.closest('article')!
  expect(within(card).getByText('Workflow đã đóng', { selector: '.wfa-chip' })).toBeTruthy()
  const skipped = within(card).getByRole('list', { name: 'Dòng bạn đã bỏ' })
  expect(within(skipped).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Cà phê Mộc', 'Vận tải Hoà Bình'])
})

test('thẻ lô do người khác quyết khi mình đang chọn dở: kết quả của họ kèm lời báo lựa chọn chưa gửi', async () => {
  const f = mountToday([batchCard()])
  await screen.findByRole('button', { name: 'Duyệt 4/4' })
  await userEvent.click(rowBox('Cà phê Mộc'))
  f.rpc.workflows.approvals.decide = (async () => {
    f.data.todayOverview = overview([batchCard({ decision: 'reject', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-khac', name: 'Chị Lan' } })])
    throw Object.assign(new Error('Đã có người quyết định'), { code: 'CONFLICT' })
  }) as never
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt 3/4' }))
  await screen.findByText(/Đã chọn Từ chối lúc \d{2}:\d{2} · Chị Lan/)
  expect(screen.getByText(/Lựa chọn của bạn chưa được gửi: 3\/4 dòng/)).toBeTruthy()
})

test('thẻ lô: lựa chọn còn khi rời trang rồi quay lại', async () => {
  mountToday([batchCard()])
  await screen.findByRole('button', { name: 'Duyệt 4/4' })
  await userEvent.click(rowBox('Cà phê Mộc'))
  cleanup()
  mountToday([batchCard()])
  expect(await screen.findByRole('button', { name: 'Duyệt 3/4' })).toBeTruthy()
  expect(rowBox('Cà phê Mộc').checked).toBe(false)
})

test('thẻ lô 390 px: CSS đổi bảng thành danh sách dọc (bản vẽ màn 3)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/today.css'), 'utf8')
  const m = css.match(/@media \(max-width: 520px\) \{([\s\S]*?)\n\}/)
  expect(m, 'có khối @media 520px').toBeTruthy()
  expect(m![1]).toMatch(/\.wf-batch-table > tbody > tr \{[^}]*display: grid/)
  expect(m![1]).toMatch(/\.wf-batch-table > thead > tr > th:not\(:first-child\) \{[^}]*display: none/)
})

/** Các luật trong khối @media 520px: [bộ chọn, phần thân]. */
const mobileRules = () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/today.css'), 'utf8')
  const block = css.match(/@media \(max-width: 520px\) \{([\s\S]*?)\n\}/)![1]
  return [...block.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((x) => [x[1].trim(), x[2]] as const)
}

test('thẻ lô 390 px: luật ẩn/đổi dáng chỉ trúng bảng lô, bảng tham số lồng bên trong giữ nguyên đầu cột', async () => {
  mountToday([batchCard()])
  await screen.findByRole('button', { name: 'Duyệt 4/4' })
  await userEvent.click(screen.getByRole('button', { name: 'Xem tham số dòng 3' }))
  const nested = document.querySelector('.wf-batch-detail .wfa-args')!
  expect(nested).toBeTruthy()
  const heads = [...nested.querySelectorAll('thead th')]
  expect(heads.map((h) => h.textContent)).toEqual(['Tham số', 'Giá trị', 'Kiểu'])
  const inner = [nested, ...nested.querySelectorAll('*')]
  for (const [sel, body] of mobileRules()) {
    if (!/display|grid|border|padding|::before/.test(body + sel)) continue
    for (const el of inner) expect(el.matches(sel.replace(/::before/g, '')), `${sel} trúng ${el.tagName} trong bảng tham số`).toBe(false)
  }
  // đầu cột bảng lô (trừ ô chọn tất cả) vẫn bị ẩn
  const outer = [...document.querySelectorAll('.wf-batch-table > thead > tr > th')]
  const hide = mobileRules().filter(([, b]) => /display: none/.test(b)).map(([sel]) => sel)
  expect(outer.slice(1).every((th) => hide.some((sel) => th.matches(sel)))).toBe(true)
  expect(hide.some((sel) => outer[0].matches(sel))).toBe(false)
})

test('thẻ lô: vùng aria-live đếm dòng luôn được dựng (không display:none khi rỗng)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/today.css'), 'utf8')
  expect(css).not.toMatch(/\.wf-batch-count:empty\s*\{[^}]*display:\s*none/)
})

test('thẻ lô: dòng bỏ chọn không dùng màu --faint (đủ tương phản trên nền tối)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/today.css'), 'utf8')
  const off = [...css.matchAll(/([^{}]*tr\.off[^{}]*)\{([^}]*)\}/g)].map((x) => x[2])
  expect(off.length).toBeGreaterThan(0)
  for (const b of off) expect(b).not.toMatch(/--faint/)
})

// ---------- lịch sử lần chạy con ----------

test('dòng con .wf-kid có viền thấy được ở nền tối (không dùng --border trùng nền)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles/workflow.css'), 'utf8')
  const body = css.match(/\n\.wf-kid \{([^}]*)\}/)![1]
  expect(body).toMatch(/border: 1px solid color-mix\(in oklab, var\(--control\)/)
})

const T = 's_trigger1', RD = 's_tabread1', P = 's_paralle1', A = 's_brancha1', B = 's_branchb1', J = 's_joinstp1', EACH = 's_eachstp1', BE = 's_breach01'
const mk = (id: string, kind: Step['kind'], name: string, config: unknown, y = 0, x = 0): Step => ({ id, kind, name, config, pos: { x, y } })
const runGraph = (): Graph => ({
  steps: [
    mk(T, 'trigger.manual', 'Mỗi sáng', { fields: [] }),
    mk(P, 'flow.parallel', 'Chuẩn bị', { branches: [{ key: 'cong_no', name: 'Công nợ' }, { key: 'soan_loi', name: 'Soạn lời' }] }, 140),
    mk(A, 'table.read', 'Tra công nợ', { tableId: 't1', match: 'all', filters: [], sort: [], limit: 20, columns: [] }, 280, -150),
    mk(BE, 'flow.each', 'Nhắc trong nhánh', { list: '{{Mỗi sáng.ds}}', workflowId: 'wc', inputs: {}, parallel: 1, onError: 'continue', maxItems: 100 }, 420, -150),
    mk(B, 'bot.task', 'Soạn lời nhắc', { botId: 'b1', instruction: 'x', fields: [], timeoutMin: 60 }, 280, 150),
    mk(J, 'flow.join', 'Gộp', { parallelId: P }, 560),
    mk(EACH, 'flow.each', 'Nhắc từng khách', { list: '{{Mỗi sáng.ds}}', workflowId: 'wc', inputs: {}, parallel: 1, onError: 'continue', maxItems: 100 }, 700),
  ],
  edges: [{ from: T, port: 'next', to: P }, { from: P, port: 'cong_no', to: A }, { from: A, port: 'found', to: BE }, { from: P, port: 'soan_loi', to: B }, { from: J, port: 'next', to: EACH }],
})
const now = Date.now()
const iso = (ms: number) => new Date(now + ms).toISOString()
const sr = (stepId: string, seq: number, over: Record<string, unknown> = {}) => ({
  id: `sr-${stepId}-${seq}`, stepId, seq, attempt: 1, status: 'succeeded', waitReason: null, dueAt: null, port: 'next', input: {}, output: {},
  errorCode: null, error: null, botRunId: null, botThreadId: null, botId: null, startedAt: iso(-60_000), endedAt: iso(-58_000), ...over,
})
const summary = (id: string, over: Record<string, unknown> = {}) => ({ id, mode: 'real', trigger: 'manual', status: 'succeeded', error: null, createdAt: iso(-120_000), endedAt: iso(-60_000), at: null, ...over })
const detail = (id: string, steps: unknown[], over: Record<string, unknown> = {}) => ({
  ...summary(id), graph: runGraph(), input: {}, steps, versionId: 'v1', linkUrl: null, retryNeedsConfig: false, canUseCurrentConfig: true, childrenSummary: [], parent: null, ...over,
})
const child = (index: number, over: Record<string, unknown> = {}) => ({ id: `c${index}`, index, kind: 'item', status: 'succeeded', error: null, restricted: false, createdAt: iso(-50_000), endedAt: iso(-40_000), at: null, ...over })
const wf = () => ({
  id: 'w1', name: 'Nhắc công nợ', description: null, status: 'on', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: runGraph(), draftRevision: 3, pins: {}, currentVersion: null, runAs: { id: 'u1', name: 'Minh Anh' }, createdBy: 'u1', canDelete: true,
  trigger: { webhookUrl: null, formUrl: null, routineId: null },
})
const rootFailed = () => detail('r1', [
  sr(T, 1), sr(P, 2, { port: '__join' }), sr(J, 3), sr(EACH, 4, { status: 'failed', port: null, errorCode: 'CHILD_FAILED', error: '2 phần tử lỗi' }),
], { status: 'failed', error: '2 phần tử lỗi', at: { stepId: EACH, name: 'Nhắc từng khách', status: 'failed' },
  childrenSummary: [{ stepId: P, total: 2, ok: 2, failed: 0, running: 0 }, { stepId: EACH, total: 12, ok: 10, failed: 2, running: 0 }] })

type Calls = Array<[string, any]>
function setupRuns(opts: { runId?: string | null; get?: (i: any) => any; children?: (i: any) => any; list?: (i: any) => any } = {}) {
  const f = fakeRpc({ spaceMembers: { s2: [] } as never })
  const calls: Calls = []
  const rec = <R,>(name: string, fn: (i: any) => R) => async (i: any) => { calls.push([name, i]); return fn(i) }
  f.rpc.workflows = {
    ...f.rpc.workflows,
    list: async () => [{ id: 'wc', name: 'Gửi nhắc công nợ' }],
    runs: {
      ...(f.rpc.workflows as any).runs,
      list: rec('runs.list', opts.list ?? (() => ({ items: [summary('r1')], nextBefore: null, nextBeforeId: null }))),
      get: rec('runs.get', opts.get ?? (() => rootFailed())),
      children: rec('runs.children', opts.children ?? (() => ({ items: [], nextCursor: null }))),
      retry: rec('runs.retry', () => ({ ok: true })),
      cancel: rec('runs.cancel', () => ({ ok: true })),
    },
  } as never
  mountWith(f, <RunsTab workflow={wf() as never} runId={opts.runId === undefined ? 'r1' : opts.runId} />)
  return { f, calls }
}
const named = (calls: Calls, n: string) => calls.filter((c) => c[0] === n)

test('lịch sử con: bước Lặp có tóm tắt "10 xong, 2 lỗi"; mở ra thấy phần tử lỗi trước (theo trạng thái), Mở dẫn tới lần chạy con', async () => {
  const { calls } = setupRuns({ children: (i) => (i.stepId === EACH && i.status?.includes('failed')
    ? { items: [child(3, { status: 'failed', error: 'Kết nối Gmail lỗi', at: { stepId: 'x', name: 'Gửi thư', status: 'failed' } }), child(8, { status: 'failed', error: 'Bị gián đoạn' })], nextCursor: null }
    : { items: [], nextCursor: null }) })
  const box = await screen.findByRole('group', { name: /Nhắc từng khách · 10 xong, 2 lỗi/ })
  const sum = within(box).getByText(/Nhắc từng khách · 10 xong, 2 lỗi/)
  await userEvent.click(sum)
  expect(await within(box).findByText('Phần tử 4')).toBeTruthy()
  expect(within(box).getByText(/Kết nối Gmail lỗi/)).toBeTruthy()
  expect(within(box).getByText(/ở bước Gửi thư/)).toBeTruthy()
  const q = named(calls, 'runs.children').find((c) => c[1].stepId === EACH)!
  expect(q[1]).toMatchObject({ runId: 'r1', stepId: EACH })
  expect(q[1].status).not.toContain('succeeded')
  const open = within(box).getAllByRole('link', { name: /Mở phần tử 4/ })[0] as HTMLAnchorElement
  expect(open.getAttribute('href')).toBe('/app/workflow/w1/runs/c3')
})

test('lịch sử con: "Xem 10 phần tử đã xong" tải con đã xong theo trang, "Xem thêm" gửi con trỏ', async () => {
  const { calls } = setupRuns({ children: (i) => {
    if (i.status?.includes('succeeded')) return i.cursor == null ? { items: [child(0), child(1)], nextCursor: 1 } : { items: [child(2)], nextCursor: null }
    return { items: [child(3, { status: 'failed', error: 'x' })], nextCursor: null }
  } })
  const box = await screen.findByRole('group', { name: /Nhắc từng khách/ })
  await userEvent.click(within(box).getByText(/Nhắc từng khách · 10 xong, 2 lỗi/))
  await userEvent.click(await within(box).findByRole('button', { name: 'Xem 10 phần tử đã xong' }))
  expect(await within(box).findByText('Phần tử 1')).toBeTruthy()
  expect(within(box).getByText('Phần tử 2')).toBeTruthy()
  await userEvent.click(within(box).getByRole('button', { name: 'Xem thêm' }))
  expect(await within(box).findByText('Phần tử 3')).toBeTruthy()
  const ok = named(calls, 'runs.children').filter((c) => c[1].status?.includes('succeeded'))
  expect(ok.map((c) => c[1].cursor)).toEqual([undefined, 1])
  expect(within(box).queryByRole('button', { name: 'Xem thêm' })).toBeNull()
})

test('lịch sử con: nút "Chạy lại 2 phần tử lỗi" thay "Chạy lại từ bước lỗi", gọi retry của lần chạy gốc', async () => {
  const { calls } = setupRuns()
  const btn = await screen.findByRole('button', { name: 'Chạy lại 2 phần tử lỗi' })
  expect(screen.queryByRole('button', { name: 'Chạy lại từ bước lỗi' })).toBeNull()
  await userEvent.click(btn)
  await waitFor(() => expect(named(calls, 'runs.retry')).toEqual([['runs.retry', { runId: 'r1', useCurrentConfig: false }]]))
})

test('lịch sử con: bước Song song ghi "2/2 nhánh xong", cổng hiện "Các nhánh đã xong" (không lộ __join), nhánh có tên và Mở', async () => {
  setupRuns({ children: (i) => (i.stepId === P ? { items: [child(0, { id: 'b0', kind: 'branch' }), child(1, { id: 'b1', kind: 'branch' })], nextCursor: null } : { items: [], nextCursor: null }) })
  const box = await screen.findByRole('group', { name: /Chuẩn bị · 2\/2 nhánh xong/ })
  await userEvent.click(within(box).getByText(/Chuẩn bị · 2\/2 nhánh xong/))
  expect(await within(box).findByText('Nhánh: Công nợ')).toBeTruthy()
  expect(within(box).getByText('Nhánh: Soạn lời')).toBeTruthy()
  expect((within(box).getByRole('link', { name: /Mở nhánh Công nợ/ }) as HTMLAnchorElement).getAttribute('href')).toBe('/app/workflow/w1/runs/b0')
  expect(screen.getAllByText(/Các nhánh đã xong/).length).toBeGreaterThan(0)
  expect(document.body.textContent).not.toContain('__join')
})

test('lịch sử con (b): Lặp trong nhánh: gốc không có số của bước đó, lần chạy nhánh mới có và hỏi con theo lần chạy nhánh', async () => {
  const branchRun = detail('b0', [sr(A, 1, { port: 'found' }), sr(BE, 2, { status: 'failed', port: null, error: '1 phần tử lỗi' })], {
    status: 'failed', parent: { runId: 'r1', stepId: P, index: 0 }, childrenSummary: [{ stepId: BE, total: 3, ok: 2, failed: 1, running: 0 }],
  })
  const { calls } = setupRuns({ runId: 'b0', get: (i) => (i.runId === 'b0' ? branchRun : rootFailed()), children: () => ({ items: [child(1, { status: 'failed', error: 'x' })], nextCursor: null }) })
  const box = await screen.findByRole('group', { name: /Nhắc trong nhánh · 2 xong, 1 lỗi/ })
  await userEvent.click(within(box).getByText(/Nhắc trong nhánh/))
  await within(box).findByText('Phần tử 2')
  expect(named(calls, 'runs.children').every((c) => c[1].runId === 'b0' && c[1].stepId === BE)).toBe(true)
  // lần chạy con: dẫn về lần chạy cha, không có nút chạy lại hay huỷ riêng
  const up = screen.getByRole('link', { name: /Lần chạy cha/ }) as HTMLAnchorElement
  expect(up.getAttribute('href')).toBe('/app/workflow/w1/runs/r1')
  expect(screen.getByText(/Nhánh Công nợ của bước Chuẩn bị/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Chạy lại/ })).toBeNull()
  expect(screen.getByText(/chỉ chạy lại hoặc huỷ được qua lần chạy cha/)).toBeTruthy()
})

test('lịch sử con (b): gốc có Lặp trong nhánh: không có hộp con cho bước đó ở gốc', async () => {
  setupRuns({ get: () => detail('r1', [sr(T, 1), sr(P, 2, { status: 'waiting', waitReason: 'children', port: null })], { status: 'waiting', endedAt: null, childrenSummary: [{ stepId: P, total: 2, ok: 1, failed: 0, running: 1 }] }) })
  await screen.findByRole('group', { name: /Chuẩn bị · 1\/2 nhánh xong/ })
  expect(screen.queryByRole('group', { name: /Nhắc trong nhánh/ })).toBeNull()
})

test('Danh sách: "Bị chặn" theo cờ blocked của API (mã lỗi bước), không theo chữ lỗi; bị giấu nội dung vẫn hiện', async () => {
  setupRuns({ runId: null, list: () => ({ items: [
    summary('r9', { status: 'failed', blocked: true, error: 'Bị chặn: Chặn vòng: quy trình này đã nằm trong chuỗi đang chạy', at: { stepId: T, name: 'Mỗi sáng', status: 'failed' } }),
    summary('r8', { status: 'failed', error: 'Lỗi khác', at: { stepId: EACH, name: 'Nhắc từng khách', status: 'failed' } }),
    summary('r7', { status: 'failed', blocked: false, error: 'Bị chặn: chữ do bước khác ghi', at: { stepId: RD, name: 'Đọc bảng', status: 'failed' } }),
    summary('r6', { status: 'failed', blocked: true, restricted: true, error: null, at: { stepId: EACH, name: 'Nhắc từng khách', status: 'failed' } }),
  ], nextBefore: null, nextBeforeId: null }) })
  await screen.findAllByText('Bị chặn', { selector: '.wf-pill' })
  const pills = screen.getAllByText('Bị chặn', { selector: '.wf-pill' })
  expect(pills).toHaveLength(2)
  expect(pills[0].className).toContain('warn')
  const row = pills[0].closest('a')!
  expect(within(row).getByText(/quy trình này đã nằm trong chuỗi đang chạy/)).toBeTruthy()
  expect(within(row).queryByText('Lỗi', { selector: '.wf-pill' })).toBeNull()
  expect(within(pills[1].closest('a')!).getByText('Bị chặn ở: Nhắc từng khách')).toBeTruthy()
  expect(screen.getAllByText('Lỗi', { selector: '.wf-pill' })).toHaveLength(2)
})

test('Chi tiết: lần chạy bị chặn có viên "Bị chặn" và không có nút chạy lại', async () => {
  setupRuns({ get: () => detail('r1', [sr(T, 1, { status: 'failed', port: null, errorCode: 'LOOP_BLOCKED', error: 'Bị chặn: Chuỗi gọi đã sâu quá 5 tầng' })], { status: 'failed', error: 'Bị chặn: Chuỗi gọi đã sâu quá 5 tầng' }) })
  expect(await screen.findByText('Bị chặn', { selector: '.wf-rd-head .wf-pill' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Chạy lại/ })).toBeNull()
  expect(screen.getByText(/workflow không làm bước nào/)).toBeTruthy()
})

test('Chi tiết: Lặp bị chặn khi tạo lần chạy con (LOOP_BLOCKED, chữ không có "Bị chặn:") cũng không có nút chạy lại', async () => {
  setupRuns({ get: () => detail('r1', [sr(T, 1), sr(EACH, 2, { status: 'failed', port: null, errorCode: 'LOOP_BLOCKED', error: 'Không tạo được lần chạy con: vòng gọi' })], { status: 'failed', error: 'Không tạo được lần chạy con: vòng gọi' }) })
  expect(await screen.findByText('Bị chặn', { selector: '.wf-rd-head .wf-pill' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Chạy lại/ })).toBeNull()
  expect(screen.getByText(/bị chặn khi tạo lần chạy con/)).toBeTruthy()
})

test('Chi tiết: lần chạy bị giấu nội dung (error null) mà bước lỗi cuối là LOOP_BLOCKED: không có nút chạy lại', async () => {
  setupRuns({ get: () => detail('r1', [sr(T, 1, { status: 'failed', port: null, errorCode: 'LOOP_BLOCKED', error: null })], { status: 'failed', error: null, restricted: true }) })
  expect(await screen.findByText('Bị chặn', { selector: '.wf-rd-head .wf-pill' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Chạy lại/ })).toBeNull()
})

test('Chi tiết: chữ lỗi bắt đầu "Bị chặn:" nhưng mã lỗi khác: vẫn là Lỗi, có nút chạy lại', async () => {
  setupRuns({ get: () => detail('r1', [sr(T, 1), sr(RD, 2, { status: 'failed', port: null, errorCode: 'BUOC_LOI', error: 'Bị chặn: do dịch vụ ngoài' })], { status: 'failed', error: 'Bị chặn: do dịch vụ ngoài' }) })
  expect(await screen.findByText('Lỗi', { selector: '.wf-rd-head .wf-pill' })).toBeTruthy()
  expect(screen.getByRole('button', { name: /Chạy lại/ })).toBeTruthy()
})

test('Chi tiết: theo cờ blocked của API khi có (bước lỗi cuối không mang LOOP_BLOCKED mà API báo bị chặn, và ngược lại)', async () => {
  setupRuns({ get: () => detail('r1', [sr(T, 1, { status: 'failed', port: null, errorCode: null, error: null })], { status: 'failed', error: null, blocked: true }) })
  expect(await screen.findByText('Bị chặn', { selector: '.wf-rd-head .wf-pill' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Chạy lại/ })).toBeNull()
  cleanup()
  setupRuns({ get: () => detail('r2', [sr(T, 1), sr(RD, 2, { status: 'failed', port: null, errorCode: 'LOOP_BLOCKED', error: 'x' })], { status: 'failed', error: 'x', blocked: false }) })
  expect(await screen.findByText('Lỗi', { selector: '.wf-rd-head .wf-pill' })).toBeTruthy()
  expect(screen.getByRole('button', { name: /Chạy lại/ })).toBeTruthy()
})

// ---------- canvas lần chạy có Song song ----------

test('(a) cạnh đã đi: Song song ra __join vẫn tô cạnh tới các nhánh đã chạy, cạnh trong nhánh và đường ảo nhánh→Gộp', () => {
  const g = runGraph()
  const steps = [
    { stepId: T, seq: 1, attempt: 1, port: 'next' }, { stepId: P, seq: 2, attempt: 1, port: '__join' }, { stepId: J, seq: 3, attempt: 1, port: 'next' },
    // bước của các lần chạy nhánh
    { stepId: A, seq: 1, attempt: 1, port: 'not_found' }, { stepId: B, seq: 1, attempt: 1, port: 'done' },
  ]
  const w = walkedEdges(g, steps)
  expect(w.has(`${P}:cong_no`)).toBe(true)
  expect(w.has(`${P}:soan_loi`)).toBe(true)
  // đường ảo: cổng hở trong nhánh tới Gộp, đã đi khi bước ra đúng cổng đó và Gộp có chạy
  expect(w.has(`${A}:not_found`)).toBe(true)
  expect(w.has(`${B}:done`)).toBe(true)
  expect(w.has(`${A}:found`)).toBe(false)
  expect(w.has(`${P}:error`)).toBe(false)
  // nhánh chưa chạy: cạnh Song song → nhánh không tô
  const partial = walkedEdges(g, steps.filter((s) => s.stepId !== B))
  expect(partial.has(`${P}:soan_loi`)).toBe(false)
})

test('(a) màn lần chạy: khung nhánh có tên nhánh, gom bước của lần chạy nhánh, tên workflow con trên thẻ Lặp', async () => {
  const branch0 = detail('b0', [sr(A, 1, { port: 'found' }), sr(BE, 2)], { parent: { runId: 'r1', stepId: P, index: 0 } })
  const { calls } = setupRuns({
    get: (i) => (i.runId === 'b0' ? branch0 : rootFailed()),
    children: (i) => (i.stepId === P ? { items: [child(0, { id: 'b0', kind: 'branch' })], nextCursor: null } : { items: [], nextCursor: null }),
  })
  const tag = await screen.findByText('Nhánh: Công nợ', { selector: '.wf-br-tag' })
  // nhãn nằm ở lớp nhãn cạnh (trên đường nối, dưới thẻ), không ở lớp khung dưới đường nối
  expect(tag.closest('.react-flow__edgelabel-renderer')).toBeTruthy()
  expect(tag.closest('.react-flow__viewport-portal')).toBeNull()
  await waitFor(() => expect(named(calls, 'runs.get').some((c) => c[1].runId === 'b0')).toBe(true))
  // thẻ bước trong nhánh lấy trạng thái từ lần chạy nhánh
  await waitFor(() => expect(screen.getByRole('button', { name: /^Tra công nợ\..*Xong$/ })).toBeTruthy())
  expect(screen.getByRole('button', { name: /^Nhắc từng khách\. Lặp · Gửi nhắc công nợ/ })).toBeTruthy()
  expect(document.body.textContent).not.toContain('__join')
})

test('(a) bấm bước trong nhánh trên canvas gốc mở dòng Song song', async () => {
  setupRuns({ children: (i) => (i.stepId === P ? { items: [child(0, { id: 'b0', kind: 'branch' })], nextCursor: null } : { items: [], nextCursor: null }), get: (i) => (i.runId === 'b0' ? detail('b0', [sr(A, 1, { port: 'found' })]) : rootFailed()) })
  const node = await screen.findByRole('button', { name: /^Tra công nợ\./ })
  fireEvent.click(node.closest('.react-flow__node')!)
  await waitFor(() => expect(screen.getByRole('button', { name: /^Chuẩn bị/, expanded: true })).toBeTruthy())
})

test('Chi tiết: bước duyệt lô đã chọn ghi "Duyệt danh sách · 12/14 dòng" (màn 4)', async () => {
  const APR = 's_aprlist1'
  const g = runGraph()
  g.steps.push(mk(APR, 'wait.approval', 'Duyệt danh sách', { approvers: ['u1'], proposal: 'x', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }, 840))
  setupRuns({ get: () => detail('r1', [sr(T, 1), sr(APR, 2, { port: 'approve', output: { choice: 'approve', items: Array.from({ length: 12 }, (_, i) => ({ i })), skipped: 2 } })], { graph: g }) })
  expect(await screen.findByText('Duyệt danh sách · 12/14 dòng')).toBeTruthy()
  // bước không có lô: chỉ tên
  expect(screen.getByText('Mỗi sáng', { selector: '.wf-rs-name' })).toBeTruthy()
})

// ---------- hộp xuất bản ----------

const W = (over: Record<string, unknown> = {}) => ({ stepId: 's_send1', stepName: 'Gửi thư', label: 'Gmail', op: 'gui_thu', via: { kind: 'mine' as const }, key: 'k1', sig: 'sig1', args: 'to: {{Được gọi.email}}', ...over })

test('ConsentList: thao tác của con ghi "Con: <tên>"; đánh dấu Mới / Tham số đã đổi theo bản đang xuất bản', () => {
  const writes = [W({ childName: 'Gửi nhắc công nợ' }), W({ stepId: 's_note', stepName: 'Tạo ghi chú', key: 'k2', sig: 'sig2-moi', args: 'noi_dung: Đã nhắc' })]
  const before = [W({ stepId: 's_note', stepName: 'Tạo ghi chú', key: 'k2', sig: 'sig2-cu' })]
  expect(consentMark(writes[0]!, before)).toBe('Mới')
  expect(consentMark(writes[1]!, before)).toBe('Tham số đã đổi')
  // cùng mã bước nhưng nằm ở con khác thì là thao tác khác
  expect(consentMark(W({ childName: 'Con A' }), [W({ childName: 'Con B' })])).toBe('Mới')
  mountWith(fakeRpc(), <ConsentList writes={writes} checked={false} onChange={() => {}} before={before} />)
  const list = screen.getByRole('list', { name: 'Thao tác ghi cần đồng ý' })
  const items = within(list).getAllByRole('listitem')
  expect(within(items[0]!).getByText(/Con: Gửi nhắc công nợ/)).toBeTruthy()
  expect(within(items[0]!).getByText('Mới')).toBeTruthy()
  expect(within(items[1]!).getByText('Tham số đã đổi')).toBeTruthy()
  expect(within(items[1]!).queryByText(/Con:/)).toBeNull()
})

test('ConsentList: thao tác của con so theo mã workflow con (đổi tên con vẫn là cùng thao tác) và ghi "Con: <tên> v<n>"', () => {
  expect(consentMark(W({ childName: 'Tên mới', childId: 'wc', childVersion: 3 }), [W({ childName: 'Tên cũ', childId: 'wc', childVersion: 2 })])).toBeNull()
  expect(consentMark(W({ childName: 'Trùng tên', childId: 'wc1' }), [W({ childName: 'Trùng tên', childId: 'wc2' })])).toBe('Mới')
  mountWith(fakeRpc(), <ConsentList writes={[W({ childName: 'Gửi nhắc công nợ', childId: 'wc', childVersion: 3 })]} checked={false} onChange={() => {}} />)
  expect(screen.getByText('Con: Gửi nhắc công nợ v3')).toBeTruthy()
})

test('Hộp xuất bản: so thao tác ghi của nháp với bản đang xuất bản để đánh dấu, con ghi tên', async () => {
  const f = fakeRpc()
  const seen: unknown[] = []
  f.rpc.workflows = {
    ...f.rpc.workflows,
    writesOf: async (i: { versionId?: string }) => {
      seen.push(i)
      return i.versionId ? [W({ stepId: 's_note', stepName: 'Tạo ghi chú', key: 'k2', sig: 'cu' })] : [W({ childName: 'Gửi nhắc công nợ' }), W({ stepId: 's_note', stepName: 'Tạo ghi chú', key: 'k2', sig: 'moi' })]
    },
  } as never
  mountWith(f, <PublishDialog workflowId="w1" currentVersionId="v7" ctx={{ bots: new Map(), tables: new Map() }} busy={false} error={null} issues={[]} onPublish={() => {}} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} />)
  const list = await screen.findByRole('list', { name: 'Thao tác ghi cần đồng ý' })
  await waitFor(() => expect(within(list).getByText('Mới')).toBeTruthy())
  expect(within(list).getByText('Tham số đã đổi')).toBeTruthy()
  expect(within(list).getByText(/Con: Gửi nhắc công nợ/)).toBeTruthy()
  expect(seen).toEqual([{ id: 'w1' }, { id: 'w1', versionId: 'v7' }])
})

test('Hộp xuất bản: chưa có bản nào thì không đánh dấu, không đọc thêm', async () => {
  const f = fakeRpc()
  const seen: unknown[] = []
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async (i: unknown) => { seen.push(i); return [W()] } } as never
  mountWith(f, <PublishDialog workflowId="w1" currentVersionId={null} ctx={{ bots: new Map(), tables: new Map() }} busy={false} error={null} issues={[]} onPublish={() => {}} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} />)
  const list = await screen.findByRole('list', { name: 'Thao tác ghi cần đồng ý' })
  expect(within(list).queryByText('Mới')).toBeNull()
  expect(seen).toEqual([{ id: 'w1' }])
})

// ---------- (c) canvas thật: xoá Song song qua nút Xoá bước ----------

test('(c) canvas: chọn bước Song song, bấm "Xoá bước" ở bảng bên bỏ cả Gộp và khung nhánh', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  try {
    const f = fakeRpc()
    const g: Graph = {
      steps: [mk(T, 'trigger.manual', 'Mỗi sáng', { fields: [] }), mk(P, 'flow.parallel', 'Chuẩn bị', { branches: [{ key: 'cong_no', name: 'Công nợ' }, { key: 'soan_loi', name: 'Soạn lời' }] }, 140),
        mk(B, 'bot.task', 'Soạn lời nhắc', { botId: 'b1', instruction: 'x', fields: [], timeoutMin: 60 }, 280, 150), mk(J, 'flow.join', 'Gộp', { parallelId: P }, 560)],
      edges: [{ from: T, port: 'next', to: P }, { from: P, port: 'soan_loi', to: B }],
    }
    mountWith(f, <Editor workflow={{ ...wf(), status: 'off', draft: g } as never} />)
    expect((await screen.findByText('Nhánh: Soạn lời')).closest('.react-flow__edgelabel-renderer')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Gộp\./ })).toBeTruthy()
    // Bấm thẻ bằng fireEvent: user-event gửi mousedown làm d3-drag của canvas đọc window null trong jsdom.
    fireEvent.click(screen.getByRole('button', { name: /^Chuẩn bị\./ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá bước' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Chuẩn bị\./ })).toBeNull())
    expect(screen.queryByRole('button', { name: /^Gộp\./ })).toBeNull()
    expect(screen.queryByText('Nhánh: Soạn lời')).toBeNull()
    expect(screen.getByRole('button', { name: /^Soạn lời nhắc\./ })).toBeTruthy()
  } finally {
    // trả lại cầu nối toàn cục kể cả khi kỳ vọng hỏng, để test sau không thừa matchMedia giả
    vi.unstubAllGlobals()
    baseStubs()
  }
})
