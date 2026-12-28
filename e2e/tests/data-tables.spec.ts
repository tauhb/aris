import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { onboard, setAskMode, signUp } from './helpers.ts'

// NC18 Bảng dữ liệu: tạo bảng và cột trên lưới, lọc/sắp xếp lưu vào dạng xem, kanban, bot ghi dòng qua thẻ duyệt,
// nhập CSV tạo bảng, lịch sử dòng và khôi phục. Kịch bản model giả: scriptBang ở global-setup.ts.
// Các test chạy NỐI TIẾP và dùng chung trạng thái: không chạy riêng một test bằng -g. Cùng trên cùng một tài khoản và một bảng "Đơn hàng".
const shot = (p: Page, name: string) => p.screenshot({ path: `${import.meta.dirname}/../shots/nc18-${name}.png` })

test.describe.configure({ mode: 'serial' })

let ctx: BrowserContext
let page: Page
let csvTableUrl = ''

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, 'Mai Anh', 'mai@anphat-bang.vn')
  await onboard(page)
})
test.afterAll(async () => { await ctx.close() })

const grid = () => page.getByRole('grid', { name: 'Dữ liệu bảng' })
const gridRows = () => grid().locator('[role=row][data-row]')
const cell = (row: Locator, col: number) => row.locator('[data-col]').nth(col)

async function openTables() {
  await page.goto('/app/tables')
  await expect(page.getByRole('heading', { name: 'Bảng', exact: true })).toBeVisible()
}

async function createBlank(name: string) {
  await openTables()
  await page.getByRole('button', { name: /^Tạo bảng/ }).click()
  await page.getByRole('menuitem', { name: 'Bảng trống' }).click()
  const dlg = page.getByRole('dialog', { name: 'Bảng mới' })
  await dlg.getByLabel('Tên bảng').fill(name)
  await dlg.getByRole('button', { name: 'Tạo bảng' }).click()
  await expect(page).toHaveURL(/\/app\/tables\/[0-9a-f-]+/)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

async function addColumn(name: string, type: 'Chữ' | 'Số' | 'Ngày' | 'Chọn', options: string[] = []) {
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

async function addRow(expected: number) {
  await page.getByRole('toolbar', { name: 'Công cụ bảng' }).getByRole('button', { name: 'Thêm dòng' }).click()
  await expect(gridRows()).toHaveCount(expected)
}

async function typeCell(row: Locator, col: number, label: string, text: string) {
  await cell(row, col).dblclick()
  const box = page.getByLabel(`Sửa ô ${label}`)
  await box.fill(text)
  await box.press('Enter')
  await expect(box).toHaveCount(0)
}

async function pickCell(row: Locator, col: number, option: string) {
  await cell(row, col).dblclick()
  await page.getByRole('option', { name: option }).click()
  await expect(page.getByRole('listbox', { name: 'lựa chọn' })).toHaveCount(0)
}

async function fillOrder(n: number, code: string, who: string, total: string, status: string) {
  const row = gridRows().nth(n)
  await typeCell(row, 0, 'Mã đơn', code)
  await typeCell(row, 1, 'Khách', who)
  await typeCell(row, 2, 'Tổng', total)
  await pickCell(row, 3, status)
}

test('tạo bảng, thêm cột chọn, sửa ô trên lưới', async () => {
  await createBlank('Đơn hàng')
  // Bảng mới có sẵn cột chữ "Tên" (cột đầu): đổi tên thành "Mã đơn".
  await page.getByRole('button', { name: 'Menu cột Tên' }).click()
  await page.getByRole('menuitem', { name: 'Đổi tên' }).click()
  const colName = page.getByLabel('Tên cột')
  await colName.fill('Mã đơn')
  await colName.press('Enter')
  await expect(page.getByRole('columnheader', { name: /Mã đơn/ })).toBeVisible()
  await addColumn('Khách', 'Chữ')
  await addColumn('Tổng', 'Số')
  await addColumn('Trạng thái', 'Chọn', ['Mới', 'Đang giao', 'Đã giao'])

  await addRow(1)
  await fillOrder(0, 'DH-1290', 'Chị Thu Hà', '1250000', 'Mới')
  const row = gridRows().first()
  await expect(cell(row, 0)).toContainText('DH-1290')
  await expect(cell(row, 3)).toContainText('Mới')

  await page.reload()
  await expect(gridRows()).toHaveCount(1)
  const again = gridRows().first()
  await expect(cell(again, 0)).toContainText('DH-1290')
  await expect(cell(again, 1)).toContainText('Chị Thu Hà')
  await expect(cell(again, 2)).toContainText('1.250.000')
  await expect(cell(again, 3)).toContainText('Mới')
  await shot(page, 'grid-create-table')
})

test('lọc và sắp xếp lưu vào dạng xem', async () => {
  await addRow(2)
  await fillOrder(1, 'DH-1291', 'Cô Lan Hương', '900000', 'Đã giao')
  await addRow(3)
  await fillOrder(2, 'DH-1292', 'Anh Quân', '2000000', 'Đang giao')

  const bar = page.getByRole('toolbar', { name: 'Công cụ bảng' })
  const saved = () => page.waitForResponse((r) => /views/.test(r.url()) && /update/.test(r.url()) && r.request().method() === 'POST')

  // Lọc: Trạng thái không phải "Đã giao".
  const filterSaved = saved()
  await bar.getByRole('button', { name: 'Lọc', exact: true }).click()
  const filter = page.getByRole('dialog', { name: 'Lọc' })
  await filter.getByRole('button', { name: '+ Thêm điều kiện' }).click()
  await filter.getByLabel('Cột', { exact: true }).selectOption({ label: 'Trạng thái' })
  await filter.getByLabel('Toán tử').selectOption({ label: 'không phải' })
  await filter.getByRole('group', { name: 'Giá trị' }).getByRole('button', { name: 'Đã giao' }).click()
  await expect(gridRows()).toHaveCount(2)
  // Chưa sắp xếp: theo thứ tự thêm dòng (DH-1290 trước DH-1292).
  await expect(cell(gridRows().nth(0), 0)).toContainText('DH-1290')
  await filterSaved
  await page.keyboard.press('Escape')

  // Sắp xếp: Tổng giảm dần.
  const sortSaved = saved()
  await bar.getByRole('button', { name: /^Sắp xếp/ }).click()
  const sort = page.getByRole('dialog', { name: 'Sắp xếp' })
  await sort.getByRole('button', { name: '+ Thêm cột sắp xếp' }).click()
  await sort.getByLabel('Cột sắp xếp').selectOption({ label: 'Tổng' })
  await sort.getByLabel('Chiều sắp xếp').selectOption({ label: 'Giảm dần ↓' })
  await expect(cell(gridRows().first(), 0)).toContainText('DH-1292')
  await sortSaved
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /Khác bản đã lưu/ })).toBeVisible()

  await page.reload()
  await expect(bar.getByRole('button', { name: 'Lọc · 1' })).toBeVisible()
  await expect(bar.getByRole('button', { name: 'Sắp xếp · Tổng ↓' })).toBeVisible()
  await expect(gridRows()).toHaveCount(2)
  await expect(cell(gridRows().nth(0), 0)).toContainText('DH-1292')
  await expect(cell(gridRows().nth(1), 0)).toContainText('DH-1290')
  await expect(page.getByRole('button', { name: /Đặt lại/ })).toHaveCount(0)
  await shot(page, 'filter-sort')
})

test('kanban kéo thẻ sang làn khác', async () => {
  const tabs = page.getByRole('tablist', { name: 'Dạng xem' })
  await tabs.getByRole('button', { name: 'Thêm dạng xem' }).click()
  await page.getByRole('menuitem', { name: 'Kanban theo Trạng thái' }).click()
  await expect(tabs.getByRole('tab', { name: 'Kanban mới' })).toBeVisible()
  await page.getByRole('button', { name: 'Menu dạng xem Kanban mới' }).click()
  await page.getByRole('menuitem', { name: 'Đổi tên' }).click()
  const rename = page.getByLabel('Tên dạng xem')
  await rename.fill('Theo trạng thái')
  await rename.press('Enter')
  await expect(tabs.getByRole('tab', { name: 'Theo trạng thái' })).toBeVisible()

  const lane = (n: string) => page.getByRole('region', { name: `Làn ${n}` })
  const card = (l: string, code: string) => lane(l).getByRole('article').filter({ hasText: code })
  await expect(card('Mới', 'DH-1290')).toBeVisible()
  await expect(card('Đã giao', 'DH-1291')).toBeVisible()

  // Kéo thẻ DH-1290 từ "Mới" sang "Đang giao".
  await card('Mới', 'DH-1290').dragTo(lane('Đang giao'))
  await expect(card('Đang giao', 'DH-1290')).toBeVisible()
  await expect(card('Mới', 'DH-1290')).toHaveCount(0)

  // Thẻ khác: menu "Chuyển sang…".
  await card('Đã giao', 'DH-1291').getByRole('button', { name: /^Tuỳ chọn thẻ/ }).click()
  await page.getByRole('menu', { name: 'Chuyển sang…' }).getByRole('menuitem', { name: 'Mới' }).click()
  await expect(card('Mới', 'DH-1291')).toBeVisible()
  await shot(page, 'kanban')

  // Mở lưới: trạng thái đã đổi (lưới còn lọc "không phải Đã giao", nên DH-1291 giờ hiện).
  await tabs.getByRole('tab').first().click()
  await expect(gridRows()).toHaveCount(3)
  const byCode = (c: string) => gridRows().filter({ hasText: c })
  await expect(cell(byCode('DH-1290'), 3)).toContainText('Đang giao')
  await expect(cell(byCode('DH-1291'), 3)).toContainText('Mới')
})

test('bot thêm dòng qua thẻ duyệt', async () => {
  test.setTimeout(180_000)
  await page.goto('/app')
  await setAskMode(page, 'Aris')
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('Ghi 2 đơn vừa chốt vào bảng Đơn hàng')
  await box.press('Enter')
  // Tên thẻ là tiêu đề "<bot> muốn thêm dòng vào bảng"; nội dung "Thêm 2 dòng vào bảng Đơn hàng" nằm trong thẻ.
  const card = page.getByRole('article', { name: /muốn thêm dòng vào bảng/ })
  await expect(card).toBeVisible({ timeout: 60_000 })
  await expect(card).toContainText('Thêm 2 dòng vào bảng Đơn hàng')
  await shot(page, 'bot-approval-card')
  await card.getByRole('button', { name: 'Cho phép một lần' }).click()
  await expect(page.locator('.transcript .msg-row.bot').last()).toContainText('Em đã ghi 2 đơn vào bảng Đơn hàng.', { timeout: 60_000 })

  await openTables()
  await page.getByRole('cell', { name: /^Đơn hàng/ }).click()
  await expect(gridRows().filter({ hasText: 'DH-1295' })).toHaveCount(1)
  await expect(gridRows().filter({ hasText: 'DH-1296' })).toHaveCount(1)
  await page.getByRole('button', { name: 'Mở dòng DH-1295' }).click()
  const panel = page.getByRole('complementary', { name: 'Chi tiết dòng' })
  await expect(panel).toContainText(/Bot .+ sửa lúc/)
  await panel.getByRole('tab', { name: 'Lịch sử' }).click()
  await expect(panel).toContainText('Tạo dòng')
  await shot(page, 'bot-new-row')
})

test('nhập CSV tạo bảng', async () => {
  await openTables()
  await page.getByRole('button', { name: /^Tạo bảng/ }).click()
  await page.getByRole('menuitem', { name: 'Từ tệp CSV…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Tạo bảng từ CSV' })
  await dlg.getByLabel('Chọn tệp CSV').setInputFiles(`${import.meta.dirname}/../fixtures/customers.csv`)
  await expect(dlg).toContainText('customers.csv · 5 dòng · phân cách ";"')
  // Kiểu đoán: Doanh số là số, Ngày đăng ký là ngày. Số điện thoại để Chữ giữ số 0 đầu.
  await expect(dlg.getByLabel('Kiểu của Doanh số').locator('option:checked')).toHaveText('Số (đoán)')
  await expect(dlg.getByLabel('Kiểu của Ngày đăng ký').locator('option:checked')).toHaveText('Ngày (đoán)')
  await dlg.getByLabel('Kiểu của Số điện thoại').selectOption('text')
  await shot(page, 'csv-preview')
  await dlg.getByRole('button', { name: 'Tạo bảng 5 dòng' }).click()
  await expect(page).toHaveURL(/\/app\/tables\/[0-9a-f-]+/)
  csvTableUrl = page.url()
  await expect(page.getByRole('heading', { level: 1, name: 'customers' })).toBeVisible()
  await expect(gridRows()).toHaveCount(5)
  await expect(cell(gridRows().first(), 0)).toContainText('Nguyễn Văn An')
  await expect(cell(gridRows().first(), 1)).toContainText('0901234567')
  await shot(page, 'csv-new-table')
})

test('lịch sử dòng và khôi phục', async () => {
  await page.goto(csvTableUrl)
  await expect(gridRows()).toHaveCount(5)
  await typeCell(gridRows().first(), 0, 'Khách hàng', 'Nguyễn Văn Anh')
  await expect(cell(gridRows().first(), 0)).toContainText('Nguyễn Văn Anh')

  await page.getByRole('button', { name: 'Mở dòng Nguyễn Văn Anh' }).click()
  const panel = page.getByRole('complementary', { name: 'Chi tiết dòng' })
  await panel.getByRole('tab', { name: 'Lịch sử' }).click()
  await expect(panel).toContainText('Khách hàng: Nguyễn Văn An → Nguyễn Văn Anh')
  await shot(page, 'row-history')

  // Xoá dòng rồi khôi phục từ Lịch sử bảng.
  await panel.getByRole('button', { name: 'Tác vụ của dòng' }).click()
  await page.getByRole('menuitem', { name: 'Xoá dòng' }).click()
  await page.getByRole('dialog', { name: 'Xoá dòng này?' }).getByRole('button', { name: 'Xoá', exact: true }).click()
  await expect(gridRows()).toHaveCount(4)
  await page.getByRole('button', { name: 'Tác vụ khác' }).click()
  await page.getByRole('menuitem', { name: 'Lịch sử bảng' }).click()
  const hist = page.getByRole('dialog', { name: 'Lịch sử bảng' })
  await hist.getByRole('button', { name: 'Khôi phục dòng' }).click()
  await expect(hist).toContainText('Đã khôi phục')
  await shot(page, 'table-history')
  await hist.getByRole('button', { name: 'Đóng', exact: true }).click()
  await expect(gridRows()).toHaveCount(5)
  await expect(gridRows().filter({ hasText: 'Nguyễn Văn Anh' })).toHaveCount(1)
})
