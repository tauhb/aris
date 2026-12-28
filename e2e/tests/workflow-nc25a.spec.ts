import { mkdirSync } from 'node:fs'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import pg from 'pg'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// NC25a Workflow lõi đợt 2: Tìm 5 dòng → duyệt cả lô bỏ 1 dòng → Lặp gọi workflow con, con gọi máy chủ MCP giả đúng 4 lần đúng tham số;
// một phần tử lỗi (MCP giả từ chối) rồi "Chạy lại 1 phần tử lỗi"; Song song hai nhánh rồi Gộp; vòng A ↔ B qua hai bảng bị chặn ("Bị chặn").
// Các test chạy NỐI TIẾP, dùng chung một tài khoản: không chạy riêng một test bằng -g.
// Đồ dựng qua RPC của chính trang (cookie đăng nhập); xuất bản, chạy, duyệt bằng giao diện. Không gọi dịch vụ thật: MCP giả ở global-setup,
// CSDL riêng của stack e2e (ARIS_E2E_DB, không phải db dev).
const SHOTS = `${import.meta.dirname}/../shots`
const CTRL = () => process.env.ARIS_E2E_CTRL!
const EMAIL = 'ha@anphat-nc25.vn'
const ME = 'Thu Hà'
const CHILD = 'Gửi nhắc NC25'
const PARENT = 'Nhắc khách NC25'
const PAR = 'Chuẩn bị báo cáo NC25'
const CYC_A = 'Vòng A NC25'
const CYC_B = 'Vòng B NC25'
const LONG = 'Công ty TNHH Thương mại Dịch vụ Xuất nhập khẩu Ánh Dương Phương Nam'
const ROWS: Array<[string, string]> = [
  ['Hòa Phát', 'hoaphat@khach-nc25.vn'], ['Mộc Lan', 'moclan@khach-nc25.vn'], [LONG, 'anhduong@khach-nc25.vn'],
  ['Bình Minh', 'binhminh@khach-nc25.vn'], ['An Khang', 'ankhang@khach-nc25.vn'],
]
const SKIPPED = 'moclan@khach-nc25.vn'
const FAILING = 'binhminh@khach-nc25.vn'
const bad: string[] = []

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

let ctx: BrowserContext
let page: Page
const ids = { space: '', uid: '', org: '', connector: 'cn-nc25-mcp', table: '', child: '', parent: '', par: '', a: '', b: '', t1: '', t2: '' }

/** Ảnh một màn: sáng, tối (1440), 390 px sáng và tối, rê chuột nút chính và nút phụ (cắt quanh nút). Rà chữ chìm, tràn, kiểu mặc định ở hai chủ đề, kể cả khi rê chuột. */
async function shot(p: Page, name: string, o: { mobile?: boolean; primary?: Locator; secondary?: Locator; full?: boolean } = {}) {
  mkdirSync(SHOTS, { recursive: true })
  const prev = await p.evaluate(() => document.documentElement.dataset.theme ?? null)
  const hoverShot = async (loc: Locator, tag: string, t: 'light' | 'dark') => {
    await loc.scrollIntoViewIfNeeded().catch(() => undefined)
    await loc.hover({ timeout: 4000 }).catch(() => undefined)
    await p.waitForTimeout(300)
    const b = await loc.boundingBox({ timeout: 3000 }).catch(() => null)
    if (!b) { bad.push(`[${name}] không tìm thấy nút để rê chuột (${tag})`); return }
    const vp = p.viewportSize()!
    const x = Math.max(0, b.x - 160), y = Math.max(0, b.y - 70)
    await p.screenshot({ path: `${SHOTS}/nc25-${name}-hover-${tag}${t === 'dark' ? '-dark' : ''}.png`, clip: { x, y, width: Math.min(vp.width - x, b.width + 320), height: Math.min(vp.height - y, b.height + 140) } })
    await p.mouse.move(0, 0)
  }
  for (const t of ['light', 'dark'] as const) {
    await setTheme(p, t)
    await p.waitForTimeout(500)
    await p.screenshot({ path: `${SHOTS}/nc25-${name}${t === 'dark' ? '-dark' : ''}.png`, fullPage: o.full })
    for (const x of [...await audit(p), ...await hoverAudit(p)]) bad.push(`[${name} · ${t}] ${x}`)
    if (o.primary) await hoverShot(o.primary, 'chinh', t)
    if (o.secondary) await hoverShot(o.secondary, 'phu', t)
  }
  if (o.mobile) {
    await p.setViewportSize({ width: 390, height: 844 })
    for (const t of ['light', 'dark'] as const) {
      await setTheme(p, t)
      await p.waitForTimeout(500)
      await p.screenshot({ path: `${SHOTS}/nc25-${name}-390${t === 'dark' ? '-dark' : ''}.png`, fullPage: o.full })
      for (const x of await audit(p)) bad.push(`[${name} · ${t} · 390] ${x}`)
    }
    await p.setViewportSize({ width: 1440, height: 900 })
  }
  await p.evaluate((t) => { if (t) { document.documentElement.dataset.theme = t; localStorage.setItem('aris.theme', t) } else { delete document.documentElement.dataset.theme; localStorage.removeItem('aris.theme') } }, prev)
  await p.waitForTimeout(300)
}

/** Gọi RPC của api bằng phiên đăng nhập của trang (định dạng oRPC: { json }). */
async function rpc<T = unknown>(path: string, input: unknown): Promise<T> {
  const r = await page.request.post(`/rpc/${path}`, { data: { json: input } })
  const body = await r.json().catch(() => null) as { json?: T } | null
  if (!r.ok()) throw new Error(`rpc ${path} ${r.status()}: ${JSON.stringify(body)}`)
  return body!.json as T
}
async function sql<T = Record<string, unknown>>(q: string, args: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: process.env.ARIS_E2E_DB })
  await c.connect()
  try { return (await c.query(q, args)).rows as T[] } finally { await c.end() }
}
async function mcpCalls(): Promise<Array<{ name: string; args: { email?: string; ten?: string } }>> {
  return (await fetch(`${CTRL()}/mcp-calls`)).json() as Promise<Array<{ name: string; args: { email?: string; ten?: string } }>>
}
const mcpReject = (email = '') => fetch(`${CTRL()}/mcp-reject?email=${encodeURIComponent(email)}`)

// ---- dựng đồ ----
let nPos = 0
const S = (id: string, kind: string, name: string, config: unknown, pos?: { x: number; y: number }) => ({ id, kind, name, config, pos: pos ?? { x: 360, y: 40 + 190 * nPos++ } }) // canvas đi từ trên xuống
const E = (from: string, port: string, to: string) => ({ from, port, to })
const field = (key: string, name: string) => ({ key, name, type: 'text', required: false })

async function create(name: string, graph: { steps: unknown[]; edges: unknown[] }) {
  nPos = 0
  return (await rpc<{ id: string }>('workflows/create', { spaceId: ids.space, name, graph })).id
}

const node = (name: string) => page.locator('.wf-node').filter({ has: page.locator('.wf-node-name').getByText(name, { exact: true }) })
const side = () => page.getByRole('complementary', { name: 'Cấu hình bước' })

async function openCanvas(id: string, name: string) {
  await page.goto(`/app/workflow/${id}`)
  await expect(page.getByRole('region', { name: `Canvas ${name}` })).toBeVisible()
}

/** Xuất bản từ canvas; có thao tác ghi thì tích ô đồng ý. Trả hộp để chụp trước khi bấm. */
async function publish(o: { consent: boolean; shotName?: string; expectText?: RegExp }) {
  await page.getByRole('button', { name: 'Xuất bản', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: 'Xuất bản workflow' })
  await expect(dlg).toBeVisible()
  const ok = dlg.getByRole('button', { name: 'Xuất bản', exact: true }).last()
  if (o.consent) {
    await expect(dlg.getByRole('list', { name: 'Thao tác ghi cần đồng ý' })).toBeVisible({ timeout: 20_000 })
    if (o.expectText) await expect(dlg.getByRole('list', { name: 'Thao tác ghi cần đồng ý' })).toContainText(o.expectText)
    if (o.shotName) await shot(page, o.shotName, { mobile: true, primary: ok, secondary: dlg.getByRole('button', { name: 'Huỷ', exact: true }) })
    await dlg.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }).check()
  }
  await expect(ok).toBeEnabled()
  await ok.click()
  await expect(dlg).toBeHidden({ timeout: 30_000 })
}

/** Hộp "Cần đồng ý trước khi chạy" (Bật/Chạy trả NEED_CONSENT) nếu hiện: tích rồi đồng ý. */
async function consentIfAsked() {
  const consent = page.getByRole('dialog', { name: 'Cần đồng ý trước khi chạy' })
  if (await consent.waitFor({ timeout: 5_000 }).then(() => true, () => false)) {
    await consent.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }).check()
    await consent.getByRole('button', { name: 'Đồng ý và tiếp tục' }).click()
    await expect(consent).toBeHidden({ timeout: 20_000 })
  }
}

async function enable() {
  const sw = page.getByRole('switch', { name: 'Bật workflow' })
  await expect(sw).toBeEnabled({ timeout: 20_000 })
  if (!(await sw.isChecked())) { await sw.click(); await consentIfAsked() }
  await expect(sw).toBeChecked({ timeout: 20_000 })
}

/** Chạy thật từ nút "Chạy" (kích hoạt thủ công không có trường); mở trang chi tiết lần chạy và trả mã. */
async function runReal(version = 1) {
  await page.getByRole('button', { name: 'Chạy', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: `Chạy thật bản đã xuất bản ${version}` })
  await dlg.getByRole('button', { name: 'Chạy', exact: true }).click()
  await consentIfAsked()
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/, { timeout: 20_000 })
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  return page.url().split('/').pop()!
}

const runStatus = async (runId: string) => (await sql<{ status: string }>('select status from workflow_run where id = $1', [runId]))[0]?.status

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, ME, EMAIL)
  await onboard(page)
})
test.afterAll(async () => { await ctx.close() })

test('chuẩn bị: nguồn MCP giả (kết nối riêng, chèn vào CSDL e2e), bảng "Khách NC25" có 5 dòng (một tên rất dài)', async () => {
  test.setTimeout(120_000)
  const [me] = await sql<{ org: string; uid: string }>(`select m.organization_id as org, u.id as uid from member m join "user" u on u.id = m.user_id where u.email = $1`, [EMAIL])
  ids.org = me!.org; ids.uid = me!.uid
  ids.space = (await rpc<Array<{ id: string }>>('spaces/list', undefined))[0]!.id // space đầu tiên: trang Workflow, Bảng mở space này
  await sql(`insert into connector (id, org_id, kind, label, url, owner_user_id, created_by) values ($1, $2, 'mcp', 'Nhắc khách NC25', $3, $4, $4)`, [ids.connector, ids.org, process.env.ARIS_E2E_MCP_URL, ids.uid])
  await sql(`insert into connection (id, org_id, connector_id, user_id, account_label, status) values ('cx-nc25-mcp', $1, $2, $3, 'MCP giả', 'ok')`, [ids.org, ids.connector, ids.uid])
  const t = await rpc<{ id: string }>('tables/create', { spaceId: ids.space, name: 'Khách NC25', columns: [{ id: 'c_customer', name: 'Khách', type: 'text' }, { id: 'c_email', name: 'Email', type: 'text' }] })
  ids.table = t.id
  for (const [khach, email] of ROWS) await rpc('tables/rows/create', { tableId: ids.table, values: { c_customer: khach, c_email: email } })
  const page1 = await rpc<{ rows: unknown[] }>('tables/rows/query', { tableId: ids.table, query: { filters: [], sort: [] } })
  expect(page1.rows.length).toBe(5)
})

const CT = 's_ctrig001', WR = 's_write001', RET = 's_ret00001'
const TRIG = 's_trig0001', RD = 's_read0001', APR = 's_apr00001', EACH = 's_each0001'

test('workflow con "Gửi nhắc NC25": Được gọi → Gọi kết nối MCP (ghi) → Trả kết quả; xuất bản có đồng ý, bật', async () => {
  test.setTimeout(120_000)
  ids.child = await create(CHILD, {
    steps: [
      S(CT, 'trigger.call', 'Được gọi', { fields: [field('ten', 'Tên khách'), field('email', 'Email')] }),
      S(WR, 'connector.call', 'Gửi tin nhắc', { connectorId: ids.connector, via: { kind: 'mine' }, op: 'gui_nhac', opKind: 'write', args: { email: `{{${CT}.email}}`, ten: `{{${CT}.ten}}` } }),
      S(RET, 'flow.return', 'Trả kết quả', { fields: [{ key: 'ket_qua', name: 'Kết quả', value: `{{${WR}.text}}` }] }),
    ],
    edges: [E(CT, 'next', WR), E(WR, 'done', RET)],
  })
  await openCanvas(ids.child, CHILD)
  await publish({ consent: true })
  await expect(page.getByText('Đã xuất bản phiên bản 1.')).toBeVisible()
  await enable()
})

test('workflow cha "Nhắc khách NC25": Tìm 5 dòng → Duyệt cả lô → Lặp gọi con; canvas, form Lặp, hộp xuất bản ghi "Con: … v1"', async () => {
  test.setTimeout(180_000)
  ids.parent = await create(PARENT, {
    steps: [
      S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }),
      S(RD, 'table.read', 'Tìm khách', { tableId: ids.table, match: 'all', filters: [], sort: [], limit: 5, columns: [] }),
      S(APR, 'wait.approval', 'Duyệt danh sách', {
        approvers: [ids.uid], proposal: 'Gửi tin nhắc công nợ cho các khách dưới đây?', list: `{{${RD}.rows}}`,
        columns: [{ label: 'Khách', path: 'values.c_customer' }, { label: 'Email', path: 'values.c_email' }],
        choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72,
      }),
      S(EACH, 'flow.each', 'Nhắc từng khách', { list: `{{${APR}.items}}`, workflowId: ids.child, inputs: { ten: '{{item.values.c_customer}}', email: '{{item.values.c_email}}' }, parallel: 2, onError: 'continue', maxItems: 100 }),
    ],
    edges: [E(TRIG, 'next', RD), E(RD, 'found', APR), E(APR, 'approve', EACH)],
  })
  await openCanvas(ids.parent, PARENT)
  await expect(node('Nhắc từng khách')).toBeVisible()
  await shot(page, 'canvas-loop', { mobile: true })
  await node('Nhắc từng khách').locator('.wf-node-main').click()
  await expect(side().getByRole('textbox', { name: 'Tên bước' })).toHaveValue('Nhắc từng khách')
  await shot(page, 'form-loop', { secondary: side().getByRole('button', { name: 'Xoá bước' }) })
  await node('Duyệt danh sách').locator('.wf-node-main').click()
  await expect(side().getByRole('textbox', { name: 'Tên bước' })).toHaveValue('Duyệt danh sách')
  await shot(page, 'form-batch-approval')
  await publish({ consent: true, expectText: new RegExp(`Con: ${CHILD}`), shotName: 'hop-xuat-ban' })
  await expect(page.getByText('Đã xuất bản phiên bản 1.')).toBeVisible()
})

let runId = ''
test('chạy: thẻ duyệt cả lô ở Hôm nay (5 dòng, tên dài), bỏ chọn 1 dòng → "Duyệt 4/5"', async () => {
  test.setTimeout(240_000)
  await mcpReject(FAILING)
  await openCanvas(ids.parent, PARENT)
  runId = await runReal()
  const card = page.getByRole('article', { name: new RegExp(PARENT) }).filter({ has: page.getByRole('table', { name: /^Danh sách cần duyệt/ }) })
  await expect(async () => {
    await page.goto('/app/today')
    await expect(card).toHaveCount(1, { timeout: 4_000 })
  }).toPass({ timeout: 120_000, intervals: [2_000] })
  await expect(card.getByRole('table', { name: 'Danh sách cần duyệt (5 dòng)' })).toBeVisible()
  await expect(card).toContainText(LONG)
  await expect(card.getByRole('button', { name: 'Duyệt 5/5' })).toBeEnabled()
  await shot(page, 'batch-card', { mobile: true, primary: card.getByRole('button', { name: 'Duyệt 5/5' }), secondary: card.getByRole('button', { name: 'Từ chối', exact: true }), full: true })
  await card.getByRole('checkbox', { name: /^Chọn dòng 2:/ }).uncheck()
  await expect(card.getByRole('button', { name: 'Duyệt 4/5' })).toBeEnabled()
  await expect(card).toContainText('Bỏ qua 1 dòng')
  await card.getByRole('button', { name: 'Xem tham số dòng 3' }).click()
  await shot(page, 'batch-card-deselect', { mobile: true, primary: card.getByRole('button', { name: 'Duyệt 4/5' }), full: true })
  expect(await mcpCalls()).toHaveLength(0) // chưa duyệt thì không gọi gì
  await card.getByRole('button', { name: 'Duyệt 4/5' }).click()
  await expect(page.getByRole('article', { name: new RegExp(PARENT) }).getByText(/^Đã chọn Duyệt · 4\/5 dòng/)).toBeVisible({ timeout: 30_000 })
})

test('Lặp gọi con 4 lần, MCP giả nhận đúng 4 lời gọi đúng tham số; dòng bỏ chọn không được gọi; một phần tử lỗi', async () => {
  test.setTimeout(240_000)
  await expect(async () => {
    const calls = (await mcpCalls()).filter((c) => c.name === 'gui_nhac')
    expect(calls).toHaveLength(4)
  }).toPass({ timeout: 120_000, intervals: [2_000] })
  const calls = (await mcpCalls()).filter((c) => c.name === 'gui_nhac')
  const want = ROWS.filter(([, e]) => e !== SKIPPED).map(([ten, email]) => ({ email, ten }))
  expect(calls.map((c) => c.args).sort((a, b) => a.email!.localeCompare(b.email!))).toEqual(want.sort((a, b) => a.email.localeCompare(b.email)))
  expect(calls.some((c) => c.args.email === SKIPPED)).toBe(false)
  await expect.poll(() => runStatus(runId), { timeout: 120_000 }).toBe('failed')
  await page.goto(`/app/workflow/${ids.parent}/runs/${runId}`)
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  const retry = page.getByRole('button', { name: 'Chạy lại 1 phần tử lỗi' })
  await expect(retry).toBeVisible({ timeout: 30_000 })
  const kids = page.locator('details.wf-kidbox').first()
  await kids.locator('summary').click()
  await expect(kids).toContainText('Phần tử 3') // Bình Minh: dòng thứ 3 của 4 dòng đã duyệt
  await expect(kids).toContainText(/lỗi/)
  await shot(page, 'run-loop-error', { mobile: true, primary: retry, full: true })
})

test('"Chạy lại 1 phần tử lỗi": chỉ phần tử lỗi chạy lại (MCP giả nhận thêm đúng 1 lời gọi), lần chạy xong', async () => {
  test.setTimeout(240_000)
  await mcpReject()
  await page.getByRole('button', { name: 'Chạy lại 1 phần tử lỗi' }).click()
  await expect.poll(() => runStatus(runId), { timeout: 120_000 }).toBe('succeeded')
  const calls = (await mcpCalls()).filter((c) => c.name === 'gui_nhac')
  expect(calls).toHaveLength(5)
  expect(calls.at(-1)!.args).toEqual({ email: FAILING, ten: 'Bình Minh' })
  await page.reload()
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  const kids = page.locator('details.wf-kidbox').first()
  await expect(kids.locator('summary')).toContainText('4 xong', { timeout: 30_000 })
  await kids.locator('summary').click()
  await kids.getByRole('button', { name: 'Xem 4 phần tử đã xong' }).click()
  await expect(kids.locator('a.wf-kid-open')).toHaveCount(4, { timeout: 20_000 })
  await expect(kids).toContainText('Phần tử 3')
  await shot(page, 'run-loop-done', { mobile: true, full: true })
  // Mở lần chạy con: dòng "Phần tử n của bước …", không có nút Chạy lại.
  await kids.locator('a.wf-kid-open').first().click()
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toContainText(/Phần tử \d+ của bước Nhắc từng khách/)
  await expect(page.getByRole('button', { name: /^Chạy lại/ })).toHaveCount(0)
  await shot(page, 'child-run', { mobile: true })
})

const P = 's_par00001', A1 = 's_cno00001', B1 = 's_kho00001', J = 's_join0001', AFTER = 's_ntf00001'
test('Song song hai nhánh rồi Gộp: canvas sửa có khung nhánh, chạy xong, canvas lần chạy tô hai nhánh', async () => {
  test.setTimeout(240_000)
  ids.par = await create(PAR, {
    steps: [
      S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] }, { x: 420, y: 20 }),
      S(P, 'flow.parallel', 'Chuẩn bị song song', { branches: [{ key: 'cong_no', name: 'Công nợ' }, { key: 'kho', name: 'Tồn kho cuối tháng ở mọi chi nhánh' }] }, { x: 420, y: 190 }),
      S(A1, 'data.transform', 'Tính công nợ', { fields: [{ key: 'tong_no', name: 'Tổng nợ', formula: '1200000 + 350000' }] }, { x: 180, y: 380 }),
      S(B1, 'data.transform', 'Đếm tồn kho', { fields: [{ key: 'ton', name: 'Tồn', formula: '40 + 2' }] }, { x: 660, y: 380 }),
      S(J, 'flow.join', 'Gộp', { parallelId: P }, { x: 420, y: 570 }),
      S(AFTER, 'data.transform', 'Lập báo cáo', { fields: [{ key: 'tong', name: 'Tổng', formula: `{{${A1}.tong_no}} + {{${B1}.ton}}` }] }, { x: 420, y: 740 }),
    ],
    edges: [E(TRIG, 'next', P), E(P, 'cong_no', A1), E(P, 'kho', B1), E(A1, 'done', J), E(B1, 'done', J), E(J, 'next', AFTER)],
  })
  await openCanvas(ids.par, PAR)
  await expect(page.getByText('Nhánh: Công nợ')).toBeVisible()
  await shot(page, 'canvas-parallel', { mobile: true, primary: page.getByText('Nhánh: Công nợ').first() })
  await publish({ consent: false })
  await expect(page.getByText('Đã xuất bản phiên bản 1.')).toBeVisible()
  const id = await runReal()
  await expect.poll(() => runStatus(id), { timeout: 120_000 }).toBe('succeeded')
  const outs = await sql<{ n: string }>(`select count(*)::text as n from workflow_step_run s join workflow_run r on r.id = s.run_id where (r.id = $1 or r.parent_run_id = $1) and s.status = 'succeeded'`, [id])
  expect(Number(outs[0]!.n)).toBeGreaterThanOrEqual(5) // Bắt đầu, Song song, 2 nhánh, Gộp, Lập báo cáo
  const joins = await sql<{ n: string }>(`select count(*)::text as n from workflow_step_run where run_id = $1 and step_id = $2`, [id, J])
  expect(joins[0]!.n).toBe('1') // gộp đúng một lần
  await page.reload()
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  await expect(page.locator('.wf-rs').filter({ hasText: 'Lập báo cáo' }).first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1500)
  await shot(page, 'run-parallel', { mobile: true, primary: page.getByText('Nhánh: Công nợ').first() })
})

test('vòng A ↔ B qua hai bảng: lần A thứ hai bị chặn, lịch sử A có "Bị chặn" kèm lý do', async () => {
  test.setTimeout(300_000)
  const t1 = await rpc<{ id: string }>('tables/create', { spaceId: ids.space, name: 'Hàng chờ A NC25', columns: [{ id: 'c_note', name: 'Ghi chú', type: 'text' }] })
  const t2 = await rpc<{ id: string }>('tables/create', { spaceId: ids.space, name: 'Hàng chờ B NC25', columns: [{ id: 'c_note', name: 'Ghi chú', type: 'text' }] })
  ids.t1 = t1.id; ids.t2 = t2.id
  const TR = 's_trow0001', TW = 's_twri0001'
  const loop = (from: string, to: string, text: string) => ({
    steps: [S(TR, 'trigger.table_row', 'Có dòng mới', { tableId: from, filters: [] }), S(TW, 'table.write', 'Ghi sang bảng kia', { tableId: to, mode: 'add', values: { c_note: text } })],
    edges: [E(TR, 'next', TW)],
  })
  ids.a = await create(CYC_A, loop(ids.t2, ids.t1, 'A đã xử lý'))
  ids.b = await create(CYC_B, loop(ids.t1, ids.t2, 'B đã xử lý'))
  for (const [id, name] of [[ids.a, CYC_A], [ids.b, CYC_B]] as const) {
    await openCanvas(id, name)
    await publish({ consent: false })
    await expect(page.getByText('Đã xuất bản phiên bản 1.')).toBeVisible()
    await enable()
  }
  // Người thêm một dòng vào bảng B: A chạy (ghi bảng A) → B chạy (ghi bảng B) → A lần hai bị chặn.
  await rpc('tables/rows/create', { tableId: ids.t2, values: { c_note: 'Người nhập tay' } })
  await expect.poll(async () => (await sql<{ n: string }>(`select count(*)::text as n from workflow_run r where r.workflow_id = $1 and exists (select 1 from workflow_step_run s where s.run_id = r.id and s.error_code = 'LOOP_BLOCKED')`, [ids.a]))[0]!.n, { timeout: 180_000, intervals: [3_000] }).toBe('1')
  const runsA = await sql<{ status: string }>(`select status from workflow_run where workflow_id = $1 order by created_at`, [ids.a])
  expect(runsA.map((r) => r.status)).toEqual(['succeeded', 'failed'])
  // Bảng B chỉ có dòng người nhập và đúng một dòng do B ghi: vòng không chạy tiếp.
  await page.waitForTimeout(20_000)
  const rowsB = await sql<{ n: string }>(`select count(*)::text as n from data_table_row where table_id = $1`, [ids.t2])
  expect(rowsB[0]!.n).toBe('2')
  await page.goto(`/app/workflow/${ids.a}/runs`)
  await expect(page.getByText('Bị chặn', { exact: true }).first()).toBeVisible({ timeout: 30_000 })
  await shot(page, 'history-blocked', { mobile: true })
  await page.getByRole('link').filter({ hasText: 'Bị chặn' }).first().click()
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Chạy lại/ })).toHaveCount(0)
  await shot(page, 'run-blocked', { mobile: true })
})

test('rà giao diện: chữ đọc được, không tràn, không kiểu mặc định của trình duyệt, hai chủ đề, kể cả khi rê chuột', async () => {
  expect(bad, bad.join('\n')).toEqual([])
})
