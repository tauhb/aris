import { mkdirSync } from 'node:fs'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import pg from 'pg'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// NC24 Workflow đợt 1: bot dựng workflow trong chat (model giả) → canvas → xuất bản (hộp đồng ý) → chạy; Tìm dòng, Tính toán, Gọi kết nối với REST giả
// (đọc, ghi qua thẻ duyệt, tham số dùng bước sau thẻ bị chặn NEEDS_APPROVAL); tự thử lại; bot sửa nháp (so nháp, hoàn tác); báo lỗi; mẫu, xuất, nhập; Bảng trống.
// Các test chạy NỐI TIẾP, dùng chung một tài khoản: không chạy riêng một test bằng -g. Kịch bản model giả: scriptWorkflowNc24 ở global-setup.ts.
// Không gọi dịch vụ thật: REST giả (global-setup), CSDL riêng của stack e2e (ARIS_E2E_DB, không phải db dev).
const SHOTS = `${import.meta.dirname}/../shots`
const CTRL = () => process.env.ARIS_E2E_CTRL!
const EMAIL = 'chi@anphat-nc24.vn'
const ME = 'Lan Chi'
const TABLE = 'Khách NC24'
const W1 = 'Hạn mức khách NC24'
const W2 = 'Chặn ghi NC24'
const bad: string[] = []
/** REST giả chỉ tới được khi máy có địa chỉ LAN riêng (global-setup); không có thì các test gọi thật bị bỏ qua. */
const API = process.env.ARIS_E2E_API_URL

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

let ctx: BrowserContext
let page: Page
let w1Url = ''
let tableUrl = ''

/** Ảnh một màn: sáng, tối (1440), 390 px sáng và tối, rê chuột nút chính và nút phụ (cắt quanh nút). Rà luôn chữ chìm, tràn, kiểu mặc định ở hai chủ đề, kể cả khi rê chuột. */
async function shot(p: Page, name: string, o: { mobile?: boolean; primary?: Locator; secondary?: Locator } = {}) {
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
    await p.screenshot({ path: `${SHOTS}/nc24-${name}-hover-${tag}${t === 'dark' ? '-dark' : ''}.png`, clip: { x, y, width: Math.min(vp.width - x, b.width + 320), height: Math.min(vp.height - y, b.height + 140) } })
    await p.mouse.move(0, 0)
  }
  for (const t of ['light', 'dark'] as const) {
    await setTheme(p, t)
    await p.waitForTimeout(500)
    await p.screenshot({ path: `${SHOTS}/nc24-${name}${t === 'dark' ? '-dark' : ''}.png` })
    for (const x of [...await audit(p), ...await hoverAudit(p)]) bad.push(`[${name} · ${t}] ${x}`)
    if (o.primary) await hoverShot(o.primary, 'chinh', t)
    if (o.secondary) await hoverShot(o.secondary, 'phu', t)
  }
  if (o.mobile) {
    await p.setViewportSize({ width: 390, height: 844 })
    for (const t of ['light', 'dark'] as const) {
      await setTheme(p, t)
      await p.waitForTimeout(500)
      await p.screenshot({ path: `${SHOTS}/nc24-${name}-390${t === 'dark' ? '-dark' : ''}.png` })
      for (const x of await audit(p)) bad.push(`[${name} · ${t} · 390] ${x}`)
    }
    await p.setViewportSize({ width: 1440, height: 900 })
  }
  await p.evaluate((t) => { if (t) { document.documentElement.dataset.theme = t; localStorage.setItem('aris.theme', t) } else { delete document.documentElement.dataset.theme; localStorage.removeItem('aris.theme') } }, prev)
  await p.waitForTimeout(300)
}


/** Nguồn API "Kho NC24" của công ty (không cần đăng nhập) trỏ vào REST giả của global-setup, và chính sách công ty mở 127.0.0.1. Chèn thẳng vào CSDL của stack e2e (không phải db dev). Runtime chặn loopback không điều kiện nên REST giả nghe ở địa chỉ LAN. */
async function seedSource() {
  const c = new pg.Client({ connectionString: process.env.ARIS_E2E_DB })
  await c.connect()
  try {
    const r = await c.query(`select m.organization_id as org, u.id as uid from member m join "user" u on u.id = m.user_id where u.email = $1`, [EMAIL])
    const { org, uid } = r.rows[0] as { org: string; uid: string }
    const op = (id: string, name: string, kind: string, method: string, params: unknown, bind: unknown) => ({ id, name, description: name, kind, enabled: true, method, path: '/ghi-chu', params, bind })
    const spec = { baseUrl: `${API ?? 'http://192.0.2.1:9'}/erp`, auth: { type: 'none' }, operations: [
      op('tim_ghi_chu', 'Tìm ghi chú', 'read', 'GET', { type: 'object', properties: { ten: { type: 'string', description: 'Tên khách' } } }, { path: [], query: ['ten'], header: [], body: false }),
      op('tao_ghi_chu', 'Tạo ghi chú', 'write', 'POST', { type: 'object', properties: { tieu_de: { type: 'string', description: 'Tiêu đề' }, noi_dung: { type: 'string', description: 'Nội dung' } } }, { path: [], query: ['tieu_de', 'noi_dung'], header: [], body: false }),
    ] }
    await c.query(`insert into connector (id, org_id, kind, label, created_by, spec) values ('cn-nc24-kho', $1, 'openapi', 'Kho NC24', $2, $3::jsonb)`, [org, uid, JSON.stringify(spec)])
    await c.query(`insert into org_policy (org_id, internal_allow) values ($1, $2) on conflict (org_id) do update set internal_allow = excluded.internal_allow`, [org, [API ? `${new URL(API).hostname}/32` : '192.0.2.1/32']])
  } finally { await c.end() }
}

/** Các lời gọi đã tới REST giả (máy điều khiển của global-setup). */
async function apiCalls(): Promise<Array<{ method: string; path: string; query: Record<string, string>; body: string }>> {
  return (await fetch(`${CTRL()}/api-calls`)).json() as Promise<Array<{ method: string; path: string; query: Record<string, string>; body: string }>>
}
/** Ép REST giả trả lỗi HTTP (status rỗng là bỏ). */
const apiFail = (status = '') => fetch(`${CTRL()}/api-fail?status=${status}`)

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, ME, EMAIL)
  await onboard(page)
})
test.afterAll(async () => { await ctx.close() })

const grid = () => page.getByRole('grid', { name: 'Dữ liệu bảng' })
const gridRows = () => grid().locator('[role=row][data-row]')
const cell = (row: Locator, col: number) => row.locator('[data-col]').nth(col)
const node = (name: string) => page.locator('.wf-node').filter({ has: page.locator('.wf-node-name').getByText(name, { exact: true }) })
const side = () => page.getByRole('complementary', { name: 'Cấu hình bước' })
const saved = () => expect(page.locator('.wf-save')).toHaveText('Đã lưu', { timeout: 20_000 })

async function typeCell(row: Locator, col: number, label: string, text: string) {
  await cell(row, col).dblclick()
  const box = page.getByLabel(`Sửa ô ${label}`)
  await box.fill(text)
  await box.press('Enter')
  await expect(box).toHaveCount(0)
}

/** Nhờ bot trong chat; chờ thẻ duyệt `save_workflow_draft` (tên thẻ chứa tên workflow) rồi cho phép một lần. */
async function askBot(text: string, workflow: string) {
  await page.goto('/app')
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
  const card = page.getByRole('article').filter({ hasText: workflow }).filter({ has: page.getByRole('button', { name: 'Cho phép một lần' }) })
  await expect(card).toBeVisible({ timeout: 90_000 })
  return card
}

test('nguồn REST giả "Kho NC24" (chèn vào CSDL e2e) và bảng "Khách NC24" có hai dòng', async () => {
  test.setTimeout(240_000)
  await seedSource()
  await page.goto('/app/tables')
  await page.getByRole('button', { name: /^Tạo bảng/ }).click()
  await page.getByRole('menuitem', { name: 'Bảng trống' }).click()
  const dlg = page.getByRole('dialog', { name: 'Bảng mới' })
  await dlg.getByLabel('Tên bảng').fill(TABLE)
  await dlg.getByRole('button', { name: 'Tạo bảng' }).click()
  await expect(page.getByRole('heading', { level: 1, name: TABLE })).toBeVisible()
  tableUrl = page.url()
  await page.getByRole('button', { name: 'Menu cột Tên' }).click()
  await page.getByRole('menuitem', { name: 'Đổi tên' }).click()
  const colName = page.getByLabel('Tên cột')
  await colName.fill('Khách')
  await colName.press('Enter')
  await expect(page.getByRole('columnheader', { name: /Khách/ })).toBeVisible()
  await page.getByRole('button', { name: 'Thêm cột' }).click()
  const col = page.getByRole('dialog', { name: 'Thêm cột' })
  await col.getByLabel('Tên cột').fill('Hạn mức')
  await col.getByRole('group', { name: 'Kiểu cột' }).getByRole('button', { name: 'Số' }).click()
  await col.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(col).toBeHidden()
  const tb = page.getByRole('toolbar', { name: 'Công cụ bảng' })
  for (const [i, [who, limit]] of [['Hòa Phát', '50000000'], ['Mộc Lan', '12000000']].entries()) {
    await tb.getByRole('button', { name: 'Thêm dòng' }).click()
    await expect(gridRows()).toHaveCount(i + 1)
    await typeCell(gridRows().nth(i), 0, 'Khách', who!)
    await typeCell(gridRows().nth(i), 1, 'Hạn mức', limit!)
  }
  await page.reload()
  await expect(gridRows()).toHaveCount(2)
  // Đầu ra Tìm dòng khoá theo mã cột: báo mã cột "Hạn mức" cho model giả dựng công thức.
  const c = new pg.Client({ connectionString: process.env.ARIS_E2E_DB })
  await c.connect()
  try {
    const r = await c.query(`select columns from data_table where name = $1`, [TABLE])
    const cols = r.rows[0].columns as Array<{ id: string; name: string }>
    await fetch(`${CTRL()}/nc24-cot?id=${encodeURIComponent(cols.find((x) => x.name === 'Hạn mức')!.id)}`)
  } finally { await c.end() }
})

/** Workflow mới trống (chưa có bước nào ngoài kích hoạt mặc định). */
async function newWorkflow(name: string) {
  await page.goto('/app/workflow')
  await page.getByRole('button', { name: 'Tạo workflow' }).first().click()
  const dlg = page.getByRole('dialog', { name: 'Workflow mới' })
  await dlg.getByLabel('Tên workflow').fill(name)
  await dlg.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(page).toHaveURL(/\/app\/workflow\/[0-9a-f-]+$/)
  await expect(page.getByRole('region', { name: `Canvas ${name}` })).toBeVisible()
  return new URL(page.url()).pathname
}

test('form Gọi kết nối: chọn nguồn Kho NC24: thao tác Đọc và Ghi', async () => {
  test.setTimeout(120_000)
  await newWorkflow('Khởi động kho NC24')
  await page.getByRole('button', { name: /^Thêm bước sau cổng/ }).click()
  await page.getByRole('dialog', { name: /^Thêm bước sau cổng/ }).getByRole('button', { name: 'Gọi kết nối', exact: true }).click()
  await expect(side().getByRole('textbox', { name: 'Tên bước' })).toHaveValue(/^Gọi kết nối/)
  await shot(page, 'form-connector-empty', { primary: side().getByRole('combobox', { name: 'Nguồn' }) })
  await side().getByLabel('Nguồn', { exact: true }).selectOption({ label: 'Kho NC24' })
  const ops = side().getByLabel('Thao tác', { exact: true })
  await expect(ops).toContainText('Đọc · tim_ghi_chu')
  await expect(ops).toContainText('Ghi · tao_ghi_chu')
})

test('bot dựng workflow trong chat: thẻ duyệt, thẻ nháp, mở canvas có Tìm dòng, Tính toán, Gọi kết nối', async () => {
  test.setTimeout(240_000)
  const card = await askBot('NC24-E2E dựng quy trình hạn mức giúp chị', W1)
  await expect(card).toContainText('Đọc bảng')
  await shot(page, 'bot-approval', { primary: card.getByRole('button', { name: 'Cho phép một lần' }) })
  await card.getByRole('button', { name: 'Cho phép một lần' }).click()
  const chat = page.locator('.wf-chatcard').filter({ hasText: W1 })
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await expect(chat).toContainText(/Nháp: .*6 bước/)
  await shot(page, 'chat-draft-card', { mobile: true, primary: chat.getByRole('link', { name: 'Mở canvas' }) })
  await chat.getByRole('link', { name: 'Mở canvas' }).click()
  await expect(page.getByRole('region', { name: `Canvas ${W1}` })).toBeVisible()
  w1Url = new URL(page.url()).pathname
  for (const n of ['Tìm khách', 'Tra ghi chú cũ', 'Tính hạn mức', 'Duyệt hạn mức', 'Ghi chú vào kho']) await expect(node(n)).toBeVisible()
  await shot(page, 'canvas', { mobile: true })
})

// ---- helpers dùng chung từ đây ----
/** Mở canvas workflow theo tên từ danh sách. */
async function openWorkflow(name: string) {
  await page.goto('/app/workflow')
  await page.getByRole('link', { name: new RegExp(name) }).first().click()
  await expect(page.getByRole('region', { name: `Canvas ${name}` })).toBeVisible()
  return new URL(page.url()).pathname
}

/** Nhờ bot dựng/sửa nháp (thẻ duyệt `save_workflow_draft`), cho phép, rồi mở canvas từ thẻ nháp trong chat. */
async function botBuilds(ask: string, name: string) {
  const card = await askBot(ask, name)
  await card.getByRole('button', { name: 'Cho phép một lần' }).click()
  const chat = page.locator('.wf-chatcard').filter({ hasText: name }).last()
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await chat.getByRole('link', { name: 'Mở canvas' }).click()
  await expect(page.getByRole('region', { name: `Canvas ${name}` })).toBeVisible()
  return new URL(page.url()).pathname
}

/** Xuất bản từ canvas; `consent` là có tích ô đồng ý (hộp chỉ hiện khi có thao tác ghi). Trả hộp để chụp trước khi bấm. */
async function publish(o: { consent: boolean; note?: string; shotName?: string }) {
  await page.getByRole('button', { name: 'Xuất bản', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: 'Xuất bản workflow' })
  await expect(dlg).toBeVisible()
  const ok = dlg.getByRole('button', { name: 'Xuất bản', exact: true }).last()
  if (o.consent) {
    await expect(dlg.getByRole('list', { name: 'Thao tác ghi cần đồng ý' })).toBeVisible({ timeout: 20_000 })
    await expect(ok).toBeDisabled()
    if (o.shotName) await shot(page, o.shotName, { primary: ok, secondary: dlg.getByRole('button', { name: 'Huỷ', exact: true }) })
    await dlg.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }).check()
    await expect(ok).toBeEnabled()
  }
  await ok.click()
  await expect(dlg).toBeHidden({ timeout: 30_000 })
}

/** Chạy thật từ nút "Chạy": nhập "Khách"; mở trang chi tiết lần chạy và trả mã. */
async function runReal(khach: string, o: { version?: number; shotName?: string } = {}) {
  const version = o.version ?? 1
  await page.getByRole('button', { name: 'Chạy', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: `Chạy thật bản đã xuất bản ${version}` })
  await dlg.getByLabel('Khách').fill(khach)
  await dlg.getByRole('button', { name: 'Chạy', exact: true }).click()
  // Chưa đồng ý cho lần chạy tay thì máy chủ đòi (NEED_CONSENT): hộp riêng, tích rồi đồng ý và chạy tiếp.
  const consent = page.getByRole('dialog', { name: 'Cần đồng ý trước khi chạy' })
  if (await consent.waitFor({ timeout: 6_000 }).then(() => true, () => false)) {
    const go = consent.getByRole('button', { name: 'Đồng ý và tiếp tục' })
    await expect(go).toBeDisabled()
    if (o.shotName) await shot(page, o.shotName, { mobile: true, primary: go, secondary: consent.getByRole('button', { name: 'Huỷ', exact: true }) })
    await consent.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }).check()
    await go.click()
  }
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/)
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  return page.url().split('/').pop()!
}

/** Thẻ duyệt còn chờ của workflow ở Hôm nay; tải lại tới khi thẻ hiện (engine chạy theo tick). */
async function pendingCard(workflow: string) {
  const card = page.getByRole('article', { name: new RegExp(workflow) }).filter({ has: page.getByRole('button', { name: 'Duyệt', exact: true }) })
  await expect(async () => {
    await page.goto('/app/today')
    await expect(card).toHaveCount(1, { timeout: 4_000 })
  }).toPass({ timeout: 120_000, intervals: [2_000] })
  return card
}

const stepRow = (name: string) => page.locator('.wf-rs').filter({ has: page.locator('.wf-rs-name').getByText(name, { exact: true }) })
const openStep = async (name: string) => { await side().getByRole('textbox', { name: 'Tên bước' }).waitFor().catch(() => undefined); await node(name).locator('.wf-node-main').click(); await expect(side().getByRole('textbox', { name: 'Tên bước' })).toHaveValue(name) }

test('form các bước mới do bot dựng: Tìm dòng, Tính toán, Gọi kết nối (đọc và ghi)', async () => {
  test.setTimeout(120_000)
  w1Url = await openWorkflow(W1)
  // Tìm dòng: bảng, bộ lọc "Khách là {{Bắt đầu.khach}}", số dòng 5.
  await openStep('Tìm khách')
  await expect(side().getByLabel('Bảng', { exact: true })).toContainText(TABLE)
  await shot(page, 'form-find-rows', { secondary: side().getByRole('button', { name: 'Xoá bước' }) })
  // Tính toán: hai trường, công thức hiện đủ, không báo lỗi.
  await openStep('Tính hạn mức')
  await expect(side().getByRole('alert')).toHaveCount(0)
  await shot(page, 'form-transform')
  // Gọi kết nối đọc, rồi ghi: nguồn, thao tác, tham số.
  await openStep('Tra ghi chú cũ')
  await expect(side().getByLabel('Nguồn', { exact: true })).toHaveValue('cn-nc24-kho')
  await expect(side().getByLabel('Thao tác', { exact: true })).toHaveValue('tim_ghi_chu')
  await shot(page, 'form-connector-read')
  await openStep('Ghi chú vào kho')
  await expect(side().getByLabel('Thao tác', { exact: true })).toHaveValue('tao_ghi_chu')
  await expect(side().getByText('Thao tác ghi: workflow sẽ làm thật khi chạy.')).toBeVisible()
  await shot(page, 'form-connector-write')
})

test('xuất bản: hộp Đồng ý liệt kê thao tác ghi, chưa tích thì khoá', async () => {
  test.setTimeout(120_000)
  await page.goto(w1Url)
  await expect(page.getByRole('region', { name: `Canvas ${W1}` })).toBeVisible()
  await publish({ consent: true, shotName: 'hop-dong-y' })
  await expect(page.getByText('Đã xuất bản phiên bản 1.')).toBeVisible()
})

test('chạy thật khi kết nối báo lỗi tạm: chờ thử lại, rồi thử lại thành công và dừng ở thẻ duyệt', async () => {
  test.skip(!API, 'REST giả cần địa chỉ LAN riêng của máy (runtime chặn loopback)')
  test.setTimeout(300_000)
  await apiFail('503')
  await page.goto(w1Url)
  await expect(page.getByRole('region', { name: `Canvas ${W1}` })).toBeVisible()
  const runId = await runReal('Hòa Phát', { shotName: 'hop-dong-y-chay' })
  const row = stepRow('Tra ghi chú cũ')
  await expect(page.getByText(/Đang chờ thử lại lần 1\/3, lúc \d{2}:\d{2}/)).toBeVisible({ timeout: 90_000 })
  await shot(page, 'run-waiting-retry', { mobile: true })
  // Kéo hạn thử lại về hiện tại (chờ thật là 30 giây, 2 phút, 10 phút), bỏ lỗi, rồi để bộ quét 15 giây đánh thức.
  await apiFail()
  const c = new pg.Client({ connectionString: process.env.ARIS_E2E_DB })
  await c.connect()
  try {
    const r = await c.query(`update workflow_step_run set due_at = now() where run_id = $1 and status = 'waiting' and wait_reason = 'retry'`, [runId])
    expect(r.rowCount).toBe(1)
  } finally { await c.end() }
  await expect(stepRow('Duyệt hạn mức').getByText('Đang chờ', { exact: true })).toBeVisible({ timeout: 120_000 })
  await expect(row).toHaveCount(2) // lần thử 1 lỗi, lần thử 2 xong
  const reads = (await apiCalls()).filter((x) => x.method === 'GET' && x.path === '/erp/ghi-chu')
  expect(reads.length).toBeGreaterThanOrEqual(2)
  expect(reads.at(-1)!.query.ten).toBe('Hòa Phát')
  expect((await apiCalls()).filter((x) => x.method === 'POST')).toHaveLength(0) // chưa ghi gì trước khi duyệt
})

test('thẻ duyệt ở Hôm nay hiện tham số thật sẽ gửi; duyệt xong REST giả nhận đúng một lần ghi', async () => {
  test.skip(!API, 'REST giả cần địa chỉ LAN riêng của máy (runtime chặn loopback)')
  test.setTimeout(240_000)
  const card = await pendingCard(W1)
  await expect(card).toContainText('Sau khi duyệt, workflow sẽ làm thật')
  const args = card.getByRole('table', { name: /^Tham số của bước Ghi chú vào kho/ })
  await expect(args).toContainText('tieu_de')
  await expect(args).toContainText('Hạn mức Hòa Phát')
  await expect(args).toContainText('Nâng hạn mức khách')
  await expect(args).toContainText('60.000.000')
  await expect(card.getByText('chưa có lúc duyệt')).toHaveCount(0)
  await shot(page, 'approval-params', { mobile: true, primary: card.getByRole('button', { name: 'Duyệt', exact: true }), secondary: card.getByRole('button', { name: 'Từ chối', exact: true }) })
  await card.getByRole('button', { name: 'Duyệt', exact: true }).click()
  await expect(page.getByRole('article', { name: new RegExp(W1) }).getByText(/^Đã chọn Duyệt/)).toBeVisible({ timeout: 30_000 })
  await expect(async () => {
    const posts = (await apiCalls()).filter((x) => x.method === 'POST' && x.path === '/erp/ghi-chu')
    expect(posts).toHaveLength(1)
    const body = posts[0]!.query as { tieu_de: string; noi_dung: string } // thao tác ghi gắn tham số vào query (body của kết nối là một tham số riêng)
    expect(body.tieu_de).toBe('Hạn mức Hòa Phát')
    expect(body.noi_dung).toContain('Nâng hạn mức khách Hòa Phát lên')
  }).toPass({ timeout: 120_000, intervals: [2_000] })
  await page.goto(`${w1Url}/runs`)
  await expect(page.getByRole('link', { name: /Chạy tay/ }).first().getByText('Xong', { exact: true })).toBeVisible({ timeout: 120_000 })
})

test('tham số ghi dùng bước nằm sau thẻ duyệt: kiểm đồ chặn lúc xuất bản (MISSING_APPROVAL), không có lời ghi nào', async () => {
  test.skip(!API, 'REST giả cần địa chỉ LAN riêng của máy (runtime chặn loopback)')
  test.setTimeout(300_000)
  const before = (await apiCalls()).filter((x) => x.method === 'POST').length
  await botBuilds('NC24-E2E dựng quy trình chặn ghi giúp chị', W2)
  await page.getByRole('button', { name: 'Xuất bản', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: 'Xuất bản workflow' })
  const issues = dlg.getByRole('list', { name: 'Cần sửa trước' })
  await expect(issues).toBeVisible({ timeout: 20_000 })
  // Từ bản đã sửa, giá trị của bước sau thẻ duyệt không còn đi tới thao tác ghi: người duyệt phải thấy được giá trị đó trước khi duyệt.
  await expect(issues).toContainText('nằm sau thẻ duyệt gần nhất')
  await expect(dlg.getByRole('button', { name: 'Xuất bản', exact: true }).last()).toBeDisabled()
  await shot(page, 'publish-after-approval-card', { mobile: true, secondary: dlg.getByRole('button', { name: 'Huỷ', exact: true }) })
  await dlg.getByRole('button', { name: 'Huỷ', exact: true }).click()
  await expect(dlg).toBeHidden()
  expect((await apiCalls()).filter((x) => x.method === 'POST')).toHaveLength(before)
})

test('kiểm đồ lúc xuất bản: ghi ngay sau khi đọc mà không có bước duyệt báo MISSING_APPROVAL', async () => {
  test.setTimeout(240_000)
  await botBuilds('NC24-E2E dựng quy trình thiếu duyệt giúp chị', 'Thiếu duyệt NC24')
  await page.getByRole('button', { name: 'Xuất bản', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: 'Xuất bản workflow' })
  const issues = dlg.getByRole('list', { name: 'Cần sửa trước' })
  await expect(issues).toBeVisible({ timeout: 20_000 })
  await expect(issues).toContainText(/duyệt/i)
  await expect(dlg.getByRole('button', { name: 'Xuất bản', exact: true }).last()).toBeDisabled()
  await shot(page, 'publish-missing-approval', { mobile: true, secondary: dlg.getByRole('button', { name: 'Huỷ', exact: true }) })
  await dlg.getByRole('button', { name: 'Huỷ', exact: true }).click()
  await expect(dlg).toBeHidden()
})

test('bot sửa nháp: dải "Bot sửa nháp", Xem thay đổi, Tô trên canvas, Hoàn tác có hộp hỏi rõ', async () => {
  test.setTimeout(240_000)
  const card = await askBot('NC24-E2E sửa quy trình hạn mức giúp chị', W1)
  await expect(card).toContainText('Sửa nháp')
  await card.getByRole('button', { name: 'Cho phép một lần' }).click()
  const chat = page.locator('.wf-chatcard').filter({ hasText: W1 }).last()
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await chat.getByRole('link', { name: 'Mở canvas' }).click()
  await expect(page.getByRole('region', { name: `Canvas ${W1}` })).toBeVisible()
  const bar = page.locator('.wf-botbar')
  await expect(bar).toContainText(/Bot .+ sửa nháp lúc \d{2}:\d{2}/, { timeout: 30_000 })
  await expect(node('Báo kết quả')).toBeVisible()
  await shot(page, 'draft-number-strip', { mobile: true, primary: bar.getByRole('button', { name: 'Xem thay đổi' }), secondary: bar.getByRole('button', { name: 'Hoàn tác' }) })

  await bar.getByRole('button', { name: 'Xem thay đổi' }).click()
  const diff = page.getByRole('dialog').filter({ has: page.getByRole('list', { name: 'Các thay đổi' }) })
  await expect(diff).toContainText('Báo kết quả')
  await expect(diff).toContainText('Tìm khách')
  await shot(page, 'draft-number', { primary: diff.getByRole('button', { name: 'Tô trên canvas' }), secondary: diff.getByRole('button', { name: 'Đóng', exact: true }) })
  await diff.getByRole('button', { name: 'Tô trên canvas' }).click()
  await expect(diff).toBeHidden()
  await expect(bar.getByRole('button', { name: 'Bỏ tô' })).toBeVisible()
  await shot(page, 'to-canvas', { secondary: bar.getByRole('button', { name: 'Bỏ tô' }) })

  await bar.getByRole('button', { name: 'Hoàn tác' }).click()
  const undo = page.getByRole('dialog').filter({ hasText: 'Hoàn tác và đè nháp' })
  await expect(undo).toContainText('Phiên bản đã xuất bản không bị đổi')
  await shot(page, 'undo', { primary: undo.getByRole('button', { name: 'Hoàn tác và đè nháp' }), secondary: undo.getByRole('button', { name: 'Giữ nháp hiện tại' }) })
  await undo.getByRole('button', { name: 'Giữ nháp hiện tại' }).click()
  await expect(undo).toBeHidden()
  await expect(node('Báo kết quả')).toBeVisible() // chưa hoàn tác: nháp vẫn là bản bot sửa
})

test('Báo lỗi: hộp ở menu workflow, đổi sang báo mỗi lần lỗi rồi lưu', async () => {
  test.setTimeout(120_000)
  await page.goto(w1Url)
  await expect(page.getByRole('region', { name: `Canvas ${W1}` })).toBeVisible()
  await page.getByRole('button', { name: `Thêm thao tác cho workflow ${W1}` }).click()
  await page.getByRole('menuitem', { name: 'Báo lỗi…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Báo lỗi' })
  await expect(dlg.getByRole('radio')).toHaveCount(3)
  await expect(dlg.getByRole('radio').first()).toBeChecked() // mặc định: báo lần lỗi đầu
  await shot(page, 'error-report-dialog', { mobile: true, primary: dlg.getByRole('button', { name: 'Lưu', exact: true }), secondary: dlg.getByRole('button', { name: 'Huỷ', exact: true }) })
  await dlg.getByRole('radio').nth(1).check()
  await dlg.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(dlg).toBeHidden({ timeout: 20_000 })
  // Mở lại: lựa chọn đã lưu.
  await page.getByRole('button', { name: `Thêm thao tác cho workflow ${W1}` }).click()
  await page.getByRole('menuitem', { name: 'Báo lỗi…' }).click()
  await expect(page.getByRole('dialog', { name: 'Báo lỗi' }).getByRole('radio').nth(1)).toBeChecked({ timeout: 20_000 })
  await page.getByRole('dialog', { name: 'Báo lỗi' }).getByRole('button', { name: 'Huỷ', exact: true }).click()
})

let exported = ''
test('xuất tệp: hộp nhắc lời giao vẫn nằm trong tệp; tệp không mang mã bảng, nguồn, người', async () => {
  test.setTimeout(120_000)
  await page.goto(w1Url)
  await expect(page.getByRole('region', { name: `Canvas ${W1}` })).toBeVisible()
  await page.getByRole('button', { name: `Thêm thao tác cho workflow ${W1}` }).click()
  await page.getByRole('menuitem', { name: 'Xuất tệp…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Xuất workflow ra tệp' })
  await expect(dlg).toContainText('vẫn nằm trong tệp')
  const go = dlg.getByRole('button', { name: 'Tải về' })
  await expect(go).toBeEnabled({ timeout: 20_000 })
  await shot(page, 'export-dialog', { mobile: true, primary: go, secondary: dlg.getByRole('button', { name: 'Đóng', exact: true }) })
  const dl = page.waitForEvent('download')
  await go.click()
  const file = await dl
  expect(file.suggestedFilename()).toMatch(/\.aris-workflow\.json$/)
  exported = `${test.info().outputDir}/${file.suggestedFilename()}`
  await file.saveAs(exported)
  const { readFileSync } = await import('node:fs')
  const text = readFileSync(exported, 'utf8')
  const json = JSON.parse(text) as { format: string; version: number; name: string; graph: { steps: Array<{ kind: string; config: Record<string, unknown> }> }; needs: unknown[] }
  expect(json).toMatchObject({ format: 'aris-workflow', version: 1, name: W1 })
  expect(json.graph.steps.map((s) => s.kind)).toEqual(expect.arrayContaining(['table.read', 'data.transform', 'connector.call', 'wait.approval']))
  expect(json.needs.length).toBeGreaterThan(0)
  for (const secret of [tableUrl.split('/').pop()!, 'cn-nc24-kho', EMAIL]) expect(text, `tệp xuất lộ ${secret}`).not.toContain(secret)
})

test('nhập tệp vừa xuất: hộp liệt kê chỗ cần chọn lại và gợi ý trùng tên; tạo ra workflow nháp, không bật', async () => {
  test.setTimeout(120_000)
  await page.goto('/app/workflow')
  await page.getByLabel('Chọn tệp workflow').setInputFiles(exported)
  const dlg = page.getByRole('dialog', { name: 'Nhập workflow từ tệp' })
  await expect(dlg.getByRole('list', { name: 'Chỗ cần chọn lại' })).toBeVisible({ timeout: 20_000 })
  await expect(dlg).toContainText(TABLE)
  const go = dlg.getByRole('button', { name: 'Tạo workflow nháp' })
  await shot(page, 'import-dialog', { mobile: true, primary: go, secondary: dlg.getByRole('button', { name: 'Huỷ', exact: true }) })
  await dlg.getByRole('checkbox').first().check() // nhận gợi ý bảng trùng tên
  await go.click()
  const open = dlg.getByRole('button', { name: 'Mở canvas' })
  if (await open.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await open.click()
  await expect(page).toHaveURL(/\/app\/workflow\/[0-9a-f-]+$/)
  await expect(node('Tìm khách')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Bật workflow' })).not.toBeChecked()
})

test('Từ mẫu: danh sách 5 mẫu, chọn Duyệt chi phí, hộp liệt kê chỗ trống, tạo nháp', async () => {
  test.setTimeout(120_000)
  await page.goto('/app/workflow')
  await page.getByRole('button', { name: 'Từ mẫu' }).click()
  const dlg = page.getByRole('dialog', { name: 'Tạo từ mẫu' })
  await expect(dlg.locator('.wf-tpl')).toHaveCount(5)
  await shot(page, 'from-template', { mobile: true, primary: dlg.locator('.wf-tpl').first(), secondary: dlg.getByRole('button', { name: 'Đóng', exact: true }) })
  await dlg.locator('.wf-tpl').filter({ hasText: 'Duyệt chi phí' }).click()
  const go = dlg.getByRole('button', { name: 'Tạo workflow nháp' })
  await expect(dlg.getByRole('list', { name: 'Chỗ cần chọn lại' })).toBeVisible({ timeout: 20_000 })
  await shot(page, 'from-template-picker', { mobile: true, primary: go, secondary: dlg.getByRole('button', { name: 'Chọn mẫu khác' }) })
  await go.click()
  const open = dlg.getByRole('button', { name: 'Mở canvas' })
  if (await open.waitFor({ timeout: 5_000 }).then(() => true, () => false)) await open.click()
  await expect(page).toHaveURL(/\/app\/workflow\/[0-9a-f-]+$/)
  await expect(page.getByRole('switch', { name: 'Bật workflow' })).not.toBeChecked()
})

test('Bảng trống: tài khoản mới chưa có bảng chỉ thấy một câu mô tả', async ({ browser }) => {
  test.setTimeout(180_000)
  const c2 = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  try {
    const p = await c2.newPage()
    await signUp(p, 'Hoa Trống', `trong-${Date.now()}@anphat.test`)
    await onboard(p)
    await p.goto('/app/tables')
    await expect(p.getByRole('heading', { name: 'Bảng', exact: true })).toBeVisible()
    await expect(p.locator('.pg-empty, .app-empty').first()).toBeVisible()
    // Mô tả chỉ hiện một lần: không lặp câu giới thiệu ở đầu trang và ở phần trống.
    const text = (await p.locator('.pg-main').innerText()).replace(/\s+/g, ' ')
    const sentences = text.split(/(?<=[.!?])\s/).map((x) => x.trim()).filter((x) => x.length > 25)
    expect(new Set(sentences).size, `câu lặp: ${sentences.join(' | ')}`).toBe(sentences.length)
    await shot(p, 'empty-table', { mobile: true, primary: p.getByRole('button', { name: /^Tạo bảng/ }) })
  } finally { await c2.close() }
})

test('rà giao diện: chữ đọc được, không tràn, không kiểu mặc định của trình duyệt, hai chủ đề, kể cả khi rê chuột', async () => {
  expect(bad, bad.join('\n')).toEqual([])
})
