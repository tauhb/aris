import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC19 Workflow: dựng workflow trên canvas (chạy tay → giao việc cho bot → Nếu → chờ duyệt → ghi bảng), xuất bản, chạy thật (nút Chạy) và chạy thử, duyệt ở Hôm nay,
// chạy lại từ bước lỗi, thử bước với dữ liệu ghim, biểu mẫu công khai và canvas chỉ đọc trên điện thoại. Kịch bản model giả: scriptWorkflow ở global-setup.ts.
// Các test chạy NỐI TIẾP và dùng chung trạng thái: không chạy riêng một test bằng -g. Cùng một tài khoản, một bảng và hai workflow.
// Engine chạy theo tick của scheduler và bot trả lời qua model giả: mọi chỗ chờ dùng expect có timeout dài, không sleep cứng.
const SHOTS = `${import.meta.dirname}/../shots`
/** Chụp `nc19-<tên>.png` (giao diện sáng) và `nc19-<tên>-dark.png` (tối, đặt data-theme trên <html>), rồi trả giao diện về như cũ. */
async function shot(p: Page, name: string) {
  const prev = await p.evaluate(() => document.documentElement.dataset.theme ?? null)
  for (const [theme, file] of [['light', `nc19-${name}`], ['dark', `nc19-${name}-dark`]] as const) {
    await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
    await p.waitForTimeout(500) // đổi giao diện có chuyển màu; chờ xong mới chụp
    await p.screenshot({ path: `${SHOTS}/${file}.png` })
  }
  await p.evaluate((t) => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme }, prev)
}

/** Trang công khai: chưa có giao diện tối nên chỉ chụp bản sáng. */
async function shotPublic(p: Page, name: string) {
  await p.emulateMedia({ colorScheme: 'light' })
  await p.screenshot({ path: `${SHOTS}/nc19-${name}.png` })
  await p.emulateMedia({ colorScheme: null })
}

/** Chạm thật ≥ 44px: đo hộp đã bố cục (CSS thật), không chỉ đọc luật CSS. */
async function expectTouch(l: Locator, what: string) {
  const n = await l.count()
  expect(n, `${what}: không có phần tử để đo`).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) {
    const b = await l.nth(i).boundingBox()
    expect(b, `${what} #${i}: không có hộp`).not.toBeNull()
    expect(b!.height, `${what} #${i} cao ${b!.height}px`).toBeGreaterThanOrEqual(43.5)
  }
}

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

const EMAIL = 'chi@anphat-wf.vn'
const ME = 'Lan Chi'
const TABLE = 'Khiếu nại e2e'
const WF = 'Xử lý khiếu nại e2e'
const FORM_WF = 'Biểu mẫu e2e'
const BOT_STEP = 'Giao việc cho bot'

let ctx: BrowserContext
let page: Page
let tableUrl = ''
let wfUrl = ''
let formWfUrl = ''
let realRunId = ''

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, ME, EMAIL)
  await onboard(page)
})
test.afterAll(async () => { await ctx.close() })

// ---- bảng ----
const grid = () => page.getByRole('grid', { name: 'Dữ liệu bảng' })
const gridRows = () => grid().locator('[role=row][data-row]')

async function addColumn(name: string, type: 'Chữ' | 'Số' | 'Chọn', options: string[] = []) {
  await page.getByRole('button', { name: 'Thêm cột' }).click()
  const dlg = page.getByRole('dialog', { name: 'Thêm cột' })
  await dlg.getByLabel('Tên cột').fill(name)
  await dlg.getByRole('group', { name: 'Kiểu cột' }).getByRole('button', { name: type }).click()
  for (const label of options) {
    await dlg.getByRole('button', { name: '+ Thêm lựa chọn' }).click()
    await dlg.getByLabel('Nhãn lựa chọn').last().fill(label)
  }
  await dlg.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(dlg).toBeHidden()
  await expect(page.getByRole('columnheader', { name: new RegExp(name) })).toBeVisible()
}

/** Đổi nhãn một lựa chọn của cột "Mức độ" trên trang bảng (hộp "Sửa cột"). */
async function renameOption(from: string, to: string) {
  await page.goto(tableUrl)
  await expect(page.getByRole('columnheader', { name: /Mức độ/ })).toBeVisible()
  await page.getByRole('button', { name: 'Menu cột Mức độ' }).click()
  await page.getByRole('menuitem', { name: 'Đổi kiểu và định dạng…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Sửa cột "Mức độ"' })
  const labels = dlg.getByLabel('Nhãn lựa chọn')
  const i = await labels.evaluateAll((els, f) => (els as HTMLInputElement[]).findIndex((e) => e.value === f), from)
  expect(i).toBeGreaterThanOrEqual(0)
  await labels.nth(i).fill(to)
  await dlg.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(dlg).toBeHidden()
}

// ---- canvas ----
const node = (name: string) => page.locator('.wf-node').filter({ has: page.locator('.wf-node-name').getByText(name, { exact: true }) })
const side = () => page.getByRole('complementary', { name: 'Cấu hình bước' })
/** Ô chữ có gợi ý biến (VarInput) trong bảng bên: chọn theo vai trò ô, tách khỏi danh sách gợi ý cùng nhãn. */
const vi = (label: string) => side().getByRole('combobox', { name: label, exact: true })
const saved = () => expect(page.locator('.wf-save')).toHaveText('Đã lưu', { timeout: 20_000 })

/** "+" dưới một cổng của một bước → chọn loại bước trong popover; bước mới được chọn và bảng bên mở. */
async function addAfter(from: string, port: string, kind: string) {
  await node(from).getByRole('button', { name: `Thêm bước sau cổng ${port}` }).click()
  const pop = page.getByRole('dialog', { name: `Thêm bước sau cổng ${port}` })
  await pop.getByRole('button', { name: kind, exact: true }).click()
  await expect(side().getByRole('textbox', { name: 'Tên bước' })).toHaveValue(new RegExp(`^${kind}`))
}

/** Gõ `{{` vào ô có gợi ý biến rồi chọn đúng gợi ý. */
async function varInto(box: Locator, option: string) {
  await box.click()
  await box.pressSequentially('{{')
  await page.getByRole('option', { name: option, exact: true }).click()
}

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

async function openRuns(url: string) {
  await page.goto(`${url}/runs`)
  await expect(page.getByRole('region', { name: 'Lịch sử chạy' })).toBeVisible()
}

/** Chạy thử từ canvas: nhập "Nội dung", xác nhận bước làm thật; mở trang chi tiết lần chạy vừa tạo. */
async function runTest(content: string) {
  await page.getByRole('button', { name: 'Chạy thử' }).click()
  const dlg = page.getByRole('dialog', { name: 'Chạy thử workflow' })
  await dlg.getByLabel('Nội dung').fill(content)
  await dlg.getByRole('button', { name: 'Chạy thử' }).click()
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/)
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
}

/** Chạy thật từ nút "Chạy" (bản đã xuất bản N): nhập "Nội dung"; mở trang chi tiết lần chạy vừa tạo và trả mã lần chạy. */
async function runReal(content: string, version = 1) {
  await page.getByRole('button', { name: 'Chạy', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: `Chạy thật bản đã xuất bản ${version}` })
  await dlg.getByLabel('Nội dung').fill(content)
  await dlg.getByRole('button', { name: 'Chạy', exact: true }).click()
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]+$/)
  await expect(page.getByRole('region', { name: 'Chi tiết lần chạy' })).toBeVisible()
  return page.url().split('/').pop()!
}

/** Thẻ cuối của đồ phải nằm trọn trong khung nhìn (fitView đo đúng, không lệch ra ngoài). */
const lastCardInView = (scope: string) => expect(page.locator(`${scope} .wf-node`).filter({ has: page.locator('.wf-node-name').getByText('Ghi vào bảng', { exact: true }) })).toBeInViewport({ ratio: 0.95 })

/** Thẻ duyệt còn chờ của workflow ở Hôm nay (thẻ đã quyết cùng tên không tính). Tải lại tới khi thẻ hiện: engine chạy theo tick. */
async function pendingCard() {
  const card = page.getByRole('article', { name: new RegExp(WF) }).filter({ has: page.getByRole('button', { name: 'Duyệt', exact: true }) })
  await expect(async () => {
    await page.goto('/app/today')
    await expect(card).toHaveCount(1, { timeout: 4_000 })
  }).toPass({ timeout: 120_000, intervals: [2_000] })
  return card
}

test('đăng ký, onboard, dựng bảng "Khiếu nại e2e"', async () => {
  await page.goto('/app/tables')
  await page.getByRole('button', { name: /^Tạo bảng/ }).click()
  await page.getByRole('menuitem', { name: 'Bảng trống' }).click()
  const dlg = page.getByRole('dialog', { name: 'Bảng mới' })
  await dlg.getByLabel('Tên bảng').fill(TABLE)
  await dlg.getByRole('button', { name: 'Tạo bảng' }).click()
  await expect(page).toHaveURL(/\/app\/tables\/[0-9a-f-]+/)
  await expect(page.getByRole('heading', { level: 1, name: TABLE })).toBeVisible()
  tableUrl = page.url()
  // Cột chữ đầu tiên đổi tên "Tên" → "Mã".
  await page.getByRole('button', { name: 'Menu cột Tên' }).click()
  await page.getByRole('menuitem', { name: 'Đổi tên' }).click()
  const colName = page.getByLabel('Tên cột')
  await colName.fill('Mã')
  await colName.press('Enter')
  await expect(page.getByRole('columnheader', { name: /Mã/ })).toBeVisible()
  await addColumn('Mức độ', 'Chọn', ['gấp', 'thường'])
  await addColumn('Số tiền', 'Số')
  await page.reload()
  await expect(page.getByRole('columnheader', { name: /Số tiền/ })).toBeVisible()
  await expect(gridRows()).toHaveCount(0)
})

test('tạo workflow trên canvas: chạy tay, bot, Nếu, chờ duyệt, ghi bảng', async () => {
  test.setTimeout(240_000)
  wfUrl = await newWorkflow(WF)

  // Kích hoạt chạy tay có trường "Nội dung".
  await node('Kích hoạt').locator('.wf-node-main').click()
  await side().getByRole('button', { name: 'Thêm trường đầu vào' }).click()
  await side().getByLabel('Tên trường 1', { exact: true }).fill('Nội dung')
  await expect(side().getByText('Mã: noi_dung')).toBeVisible()

  // "+" dưới cổng của kích hoạt → Giao việc cho bot.
  await page.getByRole('button', { name: /^Thêm bước sau cổng/ }).click()
  await page.getByRole('dialog', { name: /^Thêm bước sau cổng/ }).getByRole('button', { name: BOT_STEP, exact: true }).click()
  const bots = side().getByLabel('Bot', { exact: true })
  await bots.selectOption({ index: 1 })
  const instruction = vi('Lời giao')
  await instruction.fill('Đánh giá khiếu nại KN-E2E: ')
  await varInto(instruction, 'Kích hoạt.noi_dung')
  await expect(instruction).toHaveValue(/Đánh giá khiếu nại KN-E2E: \{\{Kích hoạt\.noi_dung\}\}/)
  // Trường kết quả: muc_do (lựa chọn gấp/thường) và so_tien (số).
  await side().getByRole('button', { name: 'Thêm trường kết quả' }).click()
  await side().getByLabel('Tên trường 1', { exact: true }).fill('muc_do')
  await side().getByLabel('Kiểu của muc_do', { exact: true }).selectOption('choice')
  await side().getByLabel('Lựa chọn 1 của muc_do', { exact: true }).fill('gấp')
  await side().getByRole('button', { name: 'Thêm lựa chọn cho muc_do' }).click()
  await side().getByLabel('Lựa chọn 2 của muc_do', { exact: true }).fill('thường')
  await side().getByRole('button', { name: 'Thêm trường kết quả' }).click()
  await side().getByLabel('Tên trường 2', { exact: true }).fill('so_tien')
  await side().getByLabel('Kiểu của so_tien', { exact: true }).selectOption('number')
  await expect(side().getByText('Mã: so_tien')).toBeVisible()

  // "+" dưới cổng Xong của bước bot → Nếu: {{bot.muc_do}} bằng "gấp".
  await addAfter(BOT_STEP, 'Xong', 'Nếu')
  await varInto(vi('Giá trị trái của điều kiện 1'), `${BOT_STEP}.muc_do`)
  await vi('Giá trị phải của điều kiện 1').fill('gấp')

  // Đúng → Chờ duyệt (người duyệt chọn ở bước xuất bản, để thấy lỗi thiếu người duyệt).
  await addAfter('Nếu', 'Đúng', 'Chờ duyệt')
  const proposal = vi('Đề xuất')
  await proposal.fill('Khiếu nại KN-E2E mức ')
  await varInto(proposal, `${BOT_STEP}.muc_do`)

  // Duyệt → Ghi vào bảng (thêm dòng).
  await addAfter('Chờ duyệt', 'Duyệt', 'Ghi vào bảng')
  await side().getByLabel('Bảng', { exact: true }).selectOption({ label: TABLE })
  await expect(vi('Số tiền')).toBeVisible()
  await varInto(vi('Mã'), 'Lần chạy.id')
  await varInto(vi('Mức độ'), `${BOT_STEP}.muc_do`)
  await varInto(vi('Số tiền'), `${BOT_STEP}.so_tien`)

  await saved()
  await page.getByRole('button', { name: 'Sắp gọn' }).click()
  await saved()
  await lastCardInView('.wf-canvas')
  await expect(page.locator('.react-flow__minimap')).toBeVisible()
  await shot(page, 'canvas')
})

test('xuất bản: lỗi thiếu người duyệt, bấm lỗi mở đúng bước, sửa rồi xuất bản phiên bản 1', async () => {
  await page.goto(wfUrl)
  await expect(page.getByRole('region', { name: `Canvas ${WF}` })).toBeVisible()
  await expect(node('Chờ duyệt')).toBeVisible()
  await lastCardInView('.wf-canvas')
  await page.getByRole('button', { name: 'Xuất bản', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: 'Xuất bản workflow' })
  const issue = dlg.getByRole('list', { name: 'Cần sửa trước' }).getByRole('button')
  await expect(issue).toHaveCount(1)
  await expect(issue).toContainText(/duyệt/i)
  await expect(dlg.getByRole('button', { name: 'Xuất bản', exact: true }).last()).toBeDisabled()
  await shot(page, 'publish-error')
  await issue.click()
  await expect(dlg).toBeHidden()
  // Bảng bên mở đúng bước Chờ duyệt.
  await expect(side().getByRole('textbox', { name: 'Tên bước' })).toHaveValue('Chờ duyệt')
  await side().getByRole('group', { name: 'Người duyệt' }).getByLabel(ME).check()
  await saved()

  await page.getByRole('button', { name: 'Xuất bản', exact: true }).click()
  await dlg.getByLabel('Ghi chú phiên bản (không bắt buộc)').fill('Bản đầu')
  await expect(dlg.getByRole('list', { name: 'Cần sửa trước' })).toHaveCount(0)
  await dlg.getByRole('button', { name: 'Xuất bản', exact: true }).last().click()
  await expect(dlg).toBeHidden({ timeout: 30_000 })
  await expect(page.getByText('Đã xuất bản phiên bản 1.')).toBeVisible()
  await shot(page, 'publish')
})

test('chạy thật bằng nút Chạy: lịch sử chạy thấy "Đang chờ: Chờ duyệt"', async () => {
  test.setTimeout(180_000)
  await page.goto(wfUrl)
  await expect(page.getByRole('region', { name: `Canvas ${WF}` })).toBeVisible()
  await lastCardInView('.wf-canvas')
  // Nút Chạy chỉ có khi đã xuất bản và kích hoạt của bản đã xuất bản là thủ công; hộp ghi rõ bản nào.
  await page.getByRole('button', { name: 'Chạy', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: 'Chạy thật bản đã xuất bản 1' })
  await expect(dlg).toContainText('không phải bản nháp')
  await shot(page, 'real-run')
  await dlg.getByRole('button', { name: 'Huỷ', exact: true }).click()
  await expect(dlg).toBeHidden()
  realRunId = await runReal('Khách báo hàng vỡ')
  await lastCardInView('.wf-rd-canvas')
  await page.getByRole('link', { name: 'Lịch sử chạy' }).first().click()
  const row = page.getByRole('link', { name: /Đang chờ: Chờ duyệt/ })
  await expect(row).toHaveCount(1, { timeout: 120_000 })
  await expect(row).not.toContainText('Chạy thử')
  await expect(row).toContainText('Chạy tay')
  await shot(page, 'history')
})

test('Hôm nay: sửa đề xuất, Duyệt; lần chạy Xong, bảng có dòng mới', async () => {
  test.setTimeout(240_000)
  const card = await pendingCard()
  await expect(card).toContainText('Workflow chờ duyệt')
  const text = card.getByRole('textbox', { name: new RegExp(`^Đề xuất của ${WF}`) })
  await expect(text).toHaveValue(/Khiếu nại KN-E2E mức gấp/)
  await text.fill('Khiếu nại KN-E2E mức gấp, ưu tiên xử lý trong ngày.')
  await shot(page, 'today')
  // M12: cùng thẻ chưa quyết ở 390px, nút lựa chọn và link Xem lần chạy cao đủ 44px
  const mobile = await ctx.browser()!.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })
  try {
    const mp = await mobile.newPage()
    await mp.goto('/app/today')
    const mcard = mp.getByRole('article', { name: new RegExp(WF) }).filter({ has: mp.getByRole('button', { name: 'Duyệt', exact: true }) })
    await expect(mcard).toHaveCount(1, { timeout: 30_000 })
    await expectTouch(mcard.getByRole('button'), 'nút thẻ duyệt')
    await expectTouch(mcard.getByRole('link', { name: 'Xem lần chạy' }), 'link Xem lần chạy')
  } finally { await mobile.close() }
  await card.getByRole('button', { name: 'Duyệt', exact: true }).click()
  await expect(page.getByRole('article', { name: new RegExp(WF) }).getByText(/^Đã chọn Duyệt/)).toBeVisible({ timeout: 30_000 })

  await openRuns(wfUrl)
  await expect(page.getByRole('link', { name: /Chạy tay/ }).first().getByText('Xong', { exact: true })).toBeVisible({ timeout: 120_000 })

  // Đề xuất đã sửa ở thẻ nằm ở đầu ra của bước Chờ duyệt.
  await page.goto(`${wfUrl}/runs/${realRunId}`)
  const approval = page.locator('.wf-rs').filter({ hasText: 'Chờ duyệt' })
  await approval.getByRole('button', { name: /Chờ duyệt/ }).click()
  await expect(approval.locator('.wf-data').filter({ has: page.getByRole('heading', { name: 'Đầu ra' }) })).toContainText('ưu tiên xử lý trong ngày')

  await page.goto(tableUrl)
  await expect(gridRows()).toHaveCount(1, { timeout: 30_000 })
  const row = gridRows().first()
  await expect(row).toContainText('gấp')
  await expect(row).toContainText('450.000')
  // Cột Mã nhận mã lần chạy ({{Lần chạy.id}}).
  await expect(row).toContainText(realRunId)
})

test('chạy lại từ bước lỗi: cột đổi lựa chọn, ghi bảng lỗi INVALID_VALUE, sửa cột rồi chạy lại', async () => {
  test.setTimeout(300_000)
  await renameOption('gấp', 'khẩn')
  await page.goto(wfUrl)
  await expect(page.getByRole('region', { name: `Canvas ${WF}` })).toBeVisible()
  await runReal('Khách báo giao thiếu hàng')
  const runUrl = page.url()
  const card = await pendingCard()
  await card.getByRole('button', { name: 'Duyệt', exact: true }).click()
  await expect(card).toHaveCount(0, { timeout: 30_000 })

  // Lần chạy mới lỗi ở bước Ghi vào bảng.
  await page.goto(runUrl)
  const detail = page.getByRole('region', { name: 'Chi tiết lần chạy' })
  await expect(detail.locator('.wf-rd-head').getByText('Lỗi', { exact: true })).toBeVisible({ timeout: 120_000 })
  await expect(detail.getByRole('button', { name: 'Chạy lại từ bước lỗi' })).toBeVisible()
  const step = detail.locator('.wf-rs').filter({ hasText: 'Ghi vào bảng' })
  await step.getByRole('button', { name: /Ghi vào bảng/ }).click()
  await expect(step).toContainText('INVALID_VALUE')
  // B4: câu lỗi không lộ giá trị người điền (đã ẩn), chỉ còn tên cột và danh sách nhãn.
  await expect(step).toContainText('giá trị đã ẩn')
  // Chụp có mã lỗi nằm trọn trong khung.
  await step.scrollIntoViewIfNeeded()
  await expect(step.getByText(/INVALID_VALUE/)).toBeInViewport()
  await shot(page, 'error')

  // Sửa cột lại "gấp" rồi chạy lại từ bước lỗi.
  await renameOption('khẩn', 'gấp')
  await page.goto(runUrl)
  await expect(detail.getByRole('button', { name: 'Chạy lại từ bước lỗi' })).toBeVisible()
  await detail.getByRole('button', { name: 'Chạy lại từ bước lỗi' }).click()
  // Bước đã đổi trong bản đang chạy thì hỏi dùng cấu hình nào; giữ cấu hình cũ (cột đã sửa nên chạy được).
  // Đồ không đổi từ lúc xuất bản nên không có hộp "Dùng cấu hình mới?": chạy lại thẳng.
  await expect(page.getByRole('dialog').filter({ hasText: 'Dùng cấu hình mới?' })).toHaveCount(0)
  await expect(detail.locator('.wf-rd-head').getByText('Xong', { exact: true })).toBeVisible({ timeout: 120_000 })
  // Chạy lại chỉ chạy lại bước lỗi: bot và chờ duyệt vẫn một mục, Ghi vào bảng hai lần thử.
  const steps = (name: string) => detail.locator('.wf-rs').filter({ has: page.locator('.wf-rs-name').getByText(name, { exact: true }) })
  await expect(steps(BOT_STEP)).toHaveCount(1)
  await expect(steps('Chờ duyệt')).toHaveCount(1)
  await expect(steps('Ghi vào bảng')).toHaveCount(2)
  await page.goto(tableUrl)
  await expect(gridRows()).toHaveCount(2, { timeout: 30_000 })
  // Dòng mới do lần chạy lại ghi: mức độ gấp (cột đã sửa lại) và số tiền 450.000, mã là mã lần chạy.
  const retried = gridRows().filter({ hasText: runUrl.split('/').pop()! })
  await expect(retried).toHaveCount(1)
  await expect(retried).toContainText('gấp')
  await expect(retried).toContainText('450.000')
})

test('thử bước với dữ liệu ghim: Nếu cho result false khi bot "thường"', async () => {
  test.setTimeout(180_000)
  await page.goto(wfUrl)
  await expect(page.getByRole('region', { name: `Canvas ${WF}` })).toBeVisible()
  // Ghim đầu ra bước bot.
  await node(BOT_STEP).locator('.wf-node-main').click()
  await side().getByRole('tab', { name: 'Dữ liệu thử' }).click()
  await side().getByLabel('JSON ghim', { exact: true }).fill('{ "muc_do": "thường" }')
  await side().getByRole('button', { name: 'Lưu ghim' }).click()
  await expect(side().getByText('Bước này đang có dữ liệu ghim.')).toBeVisible({ timeout: 20_000 })
  // Thử bước "Nếu": đầu ra result false.
  await node('Nếu').locator('.wf-node-main').click()
  await side().getByRole('tab', { name: 'Dữ liệu thử' }).click()
  await side().getByRole('button', { name: 'Thử bước này' }).click()
  const out = side().locator('.wf-data').filter({ has: page.getByRole('heading', { name: 'Đầu ra' }) })
  await expect(out).toContainText('"result": false', { timeout: 90_000 })
  await shot(page, 'test-data')
  // Chạy thử cả workflow (hộp Chạy thử), rồi huỷ ngay: không để lại thẻ duyệt chờ ở Hôm nay.
  await runTest('Khách hỏi giờ mở cửa')
  const detail = page.getByRole('region', { name: 'Chi tiết lần chạy' })
  await expect(detail.locator('.wf-rd-head').getByText('Chạy thử', { exact: true })).toBeVisible()
  await detail.getByRole('button', { name: 'Huỷ', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Huỷ lần chạy' }).click()
  await expect(detail.locator('.wf-rd-head').getByText('Đã huỷ', { exact: true })).toBeVisible({ timeout: 60_000 })
})

test('biểu mẫu công khai: gửi ở ngữ cảnh không đăng nhập, lịch sử có lần chạy form Xong', async ({ browser }) => {
  test.setTimeout(240_000)
  formWfUrl = await newWorkflow(FORM_WF)
  // Kích hoạt Biểu mẫu thay chạy tay: trường "Tên" bắt buộc.
  await page.getByRole('complementary', { name: 'Bảng chọn bước' }).getByRole('button', { name: 'Biểu mẫu', exact: true }).click()
  await node('Kích hoạt').locator('.wf-node-main').click()
  await side().getByLabel('Nhãn trường 1', { exact: true }).fill('Tên')
  await expect(side().getByText('Mã: ten')).toBeVisible()
  await expect(side().getByRole('checkbox', { name: 'Bắt buộc' })).toBeChecked()
  // → Gửi tin cho thành viên (chính mình).
  await page.getByRole('button', { name: /^Thêm bước sau cổng/ }).click()
  await page.getByRole('dialog', { name: /^Thêm bước sau cổng/ }).getByRole('button', { name: 'Gửi tin', exact: true }).click()
  await side().getByRole('group', { name: 'Người nhận' }).getByLabel(ME).check()
  const msg = vi('Nội dung tin')
  await msg.fill('Có người gửi biểu mẫu e2e: ')
  await varInto(msg, 'Kích hoạt.ten')
  await saved()

  await page.getByRole('button', { name: 'Xuất bản', exact: true }).click()
  const dlg = page.getByRole('dialog', { name: 'Xuất bản workflow' })
  await dlg.getByRole('button', { name: 'Xuất bản', exact: true }).last().click()
  await expect(dlg).toBeHidden({ timeout: 30_000 })
  await page.getByRole('switch', { name: 'Bật workflow' }).click()
  await expect(page.getByRole('switch', { name: 'Bật workflow' })).toBeChecked({ timeout: 20_000 })

  // Link biểu mẫu hiện ở bảng bên của kích hoạt khi workflow đã bật.
  await node('Kích hoạt').locator('.wf-node-main').click()
  await expect(side().locator('.wf-copy .wf-url')).toHaveText(/^https?:/)
  const formUrl = (await side().locator('.wf-copy .wf-url').textContent())!.trim()

  // Người ngoài (không cookie đăng nhập) mở link và gửi.
  const anon = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  try {
    const p = await anon.newPage()
    await p.goto(formUrl)
    await expect(p.getByRole('heading', { name: 'Biểu mẫu' })).toBeVisible()
    await shotPublic(p, 'form')
    await p.getByLabel(/^Tên/).fill('Trần Văn Khách')
    await p.getByRole('button', { name: 'Gửi' }).click()
    await expect(p.getByRole('heading', { name: 'Đã gửi' })).toBeVisible()
    await shotPublic(p, 'form-thanks')
  } finally { await anon.close() }

  await openRuns(formWfUrl)
  const run = page.getByRole('link', { name: /Biểu mẫu/ }).filter({ hasText: 'Xong' })
  await expect(run).toHaveCount(1, { timeout: 120_000 })
  await expect(run).not.toContainText('Chạy thử')
  await shot(page, 'form-history')
  // Tin gửi tới người nhận chứa tên người điền biểu mẫu.
  await run.click()
  const sendStep = page.locator('.wf-rs').filter({ has: page.locator('.wf-rs-name').getByText('Gửi tin', { exact: true }) })
  await sendStep.getByRole('button', { name: /Gửi tin/ }).click()
  await expect(sendStep).toContainText('Trần Văn Khách')
  // N3: tin tới người nhận thật sự nằm trong chuông Thông báo (không chỉ ở nhật ký bước).
  await page.getByRole('button', { name: /^Thông báo/ }).click()
  // Giới hạn trong ngăn Thông báo (không khớp nhầm nhật ký bước còn nằm ở trang phía sau).
  const drawer = page.getByRole('region', { name: 'Thông báo' })
  await expect(drawer.getByText('Có người gửi biểu mẫu e2e: Trần Văn Khách').first()).toBeVisible({ timeout: 30_000 })
})

test('điện thoại 390: canvas chỉ đọc có băng "Sửa workflow trên máy tính"', async ({ browser }) => {
  const mobile = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() })
  try {
    const p = await mobile.newPage()
    await p.goto(wfUrl)
    await expect(p.getByRole('region', { name: `Canvas ${WF}` })).toBeVisible()
    await expect(p.getByText(/Sửa workflow trên máy tính/)).toBeVisible()
    await expect(p.getByRole('button', { name: /^Thêm bước sau cổng/ })).toHaveCount(0)
    // M12: thanh công cụ và nút phóng thu của canvas cao đủ 44px
    await expectTouch(p.getByRole('toolbar', { name: 'Thanh công cụ workflow' }).getByRole('button', { name: /^(Chạy thử|Chạy|Xuất bản)$/ }), 'nút thanh công cụ canvas')
    await expectTouch(p.locator('.react-flow__controls-button'), 'nút phóng thu canvas')
    await shot(p, 'phone-canvas')
  } finally { await mobile.close() }
})
