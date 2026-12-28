import { expect, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// Model giả: scriptPhienBan ở global-setup.ts (bản nháp có NHAP-E2E, câu thử "Báo giá 200 áo").
async function newBot(p: import('@playwright/test').Page, name: string) {
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Bot mới' }).click()
  await p.getByLabel('Tên bot').fill(name)
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
  await p.getByRole('button', { name: 'Chọn model' }).click()
  await p.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(p.getByRole('button', { name: /^Model: / })).toBeVisible()
}

test('phiên bản bot: sửa → so sánh → câu thử → nháp → chạy thử → áp dụng → quay về', async ({ page }) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await signUp(page, 'Hà', 'ha@pb.vn')
  await onboard(page)
  await newBot(page, 'Tín')
  await page.getByRole('button', { name: 'Mở thông tin Tín' }).click()
  const panel = page.getByRole('complementary', { name: 'Ngăn của Tín' })
  await expect(panel).toBeVisible()
  const sec = (name: string) => panel.locator('section.psec').filter({ has: page.getByRole('button', { name, exact: true }) })
  const open = async (name: string) => {
    const t = panel.getByRole('button', { name, exact: true })
    if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click()
  }

  // 1. Sửa chỉ dẫn ra bản mới.
  await open('Chỉ dẫn cho Agent')
  await sec('Chỉ dẫn cho Agent').getByRole('textbox', { name: 'Chỉ dẫn cho Agent' }).fill('Anh là Tín, hỏi số lượng trước khi báo giá.')
  await sec('Chỉ dẫn cho Agent').getByRole('button', { name: 'Lưu chỉ dẫn' }).click()
  await open('Phiên bản')
  const ver = sec('Phiên bản')
  await expect(ver).toContainText('Đổi: chỉ dẫn')

  // 2. So sánh hai bản.
  const boxes = ver.getByRole('checkbox')
  await boxes.nth(0).check()
  await boxes.nth(1).check()
  await ver.getByRole('button', { name: /^So sánh/ }).click()
  const cmp = page.getByRole('dialog', { name: /So sánh/ })
  await expect(cmp).toContainText('hỏi số lượng')
  await cmp.getByRole('button', { name: 'Đóng' }).click()

  // 3. Thêm một câu thử.
  await ver.getByRole('tab', { name: /^Bộ câu thử/ }).click()
  await ver.getByRole('button', { name: 'Thêm câu thử' }).click()
  const caseDlg = page.getByRole('dialog')
  await caseDlg.getByLabel('Tin nhắn của khách').fill('Báo giá 200 áo')
  await caseDlg.getByLabel(/^Câu trả lời phải có/).fill('số lượng')
  await caseDlg.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(ver.locator('.vt-list')).toContainText('Báo giá 200 áo')
  await ver.getByRole('tab', { name: 'Phiên bản' }).click()

  // 4. Nháp: sửa chỉ dẫn, chạy thử trong khung thay vùng chat.
  await ver.getByRole('button', { name: 'Sửa thử trong nháp' }).click()
  await expect(panel.getByRole('region', { name: 'Đang sửa nháp' })).toContainText('Đang sửa nháp')
  // Chờ yêu cầu lưu nháp có NHAP-E2E trả về xong trước khi gửi tin thử.
  const saved = page.waitForResponse((r) => r.url().includes('draft') && r.request().method() === 'POST' && (r.request().postData() ?? '').includes('NHAP-E2E'), { timeout: 15_000 })
  await panel.getByLabel('Chỉ dẫn cho Agent').fill('Anh là Tín. NHAP-E2E')
  await panel.getByLabel('Chỉ dẫn cho Agent').blur()
  await saved
  const composer = page.getByPlaceholder('Tin nhắn thử')
  await composer.fill('chào nháp')
  await page.keyboard.press('Enter')
  await expect(page.locator('.try')).toContainText('Dạ, đây là bản nháp', { timeout: 60_000 })

  // 5. Áp dụng: hộp xem trước chạy bộ câu thử rồi áp.
  await panel.getByRole('button', { name: 'Áp dụng…' }).click()
  const dlg = page.getByRole('dialog', { name: /Áp dụng nháp/ })
  await expect(dlg.getByRole('region', { name: 'Bộ câu thử' })).toContainText(/Bộ câu thử/)
  await expect(dlg.getByRole('region', { name: 'Bộ câu thử' })).toContainText(/1\/1 đạt/, { timeout: 90_000 })
  await dlg.getByRole('button', { name: 'Áp dụng', exact: true }).click()
  await expect(dlg).toBeHidden()
  await open('Phiên bản')
  await expect(sec('Phiên bản')).toContainText('Áp nháp', { timeout: 30_000 })

  // 6. Quay về bản đầu.
  await sec('Phiên bản').getByRole('button', { name: 'Quay về', exact: true }).last().click()
  const back = page.getByRole('dialog', { name: /Quay về bản/ })
  await expect(back).toBeVisible()
  await back.getByRole('button', { name: 'Quay về', exact: true }).click()
  await expect(back).toBeHidden()
  await expect(sec('Phiên bản')).toContainText('Quay về bản', { timeout: 30_000 })
  await page.screenshot({ path: `${import.meta.dirname}/../shots/bot-versions.png` })
})

test('phiên bản bot ở điện thoại 390: nháp mở tấm chạy thử toàn màn, ba tab, đóng về chat', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await signUp(page, 'Hà', 'ha-dt@pb.vn')
  await onboard(page)
  await newBot(page, 'Tín')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Mở thông tin Tín' }).click()
  const panel = page.getByRole('complementary', { name: 'Ngăn của Tín' })
  await expect(panel).toBeVisible()
  const t = panel.getByRole('button', { name: 'Phiên bản', exact: true })
  if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click()
  await panel.getByRole('button', { name: 'Sửa thử trong nháp' }).click()

  // Tấm toàn màn với ba tab; mở ở tab Chat thử.
  const sheet = page.getByRole('dialog', { name: 'Chạy thử nháp Tín' })
  await expect(sheet).toBeVisible()
  const tabs = sheet.getByRole('tablist', { name: 'Chạy thử nháp' })
  await expect(tabs.getByRole('tab')).toHaveText(['Chat thử', 'Sửa nháp', 'Bộ thử'])
  await expect(tabs.getByRole('tab', { name: 'Chat thử' })).toHaveAttribute('aria-selected', 'true')
  await expect(sheet.getByPlaceholder('Tin nhắn thử')).toBeVisible()
  expect((await sheet.boundingBox())?.width).toBeCloseTo(390, 0)

  // Chuyển tab.
  await tabs.getByRole('tab', { name: 'Sửa nháp' }).click()
  await expect(tabs.getByRole('tab', { name: 'Sửa nháp' })).toHaveAttribute('aria-selected', 'true')
  await expect(sheet.getByRole('region', { name: 'Đang sửa nháp' })).toBeVisible()
  await expect(sheet.getByPlaceholder('Tin nhắn thử')).toHaveCount(0)
  await tabs.getByRole('tab', { name: 'Bộ thử' }).click()
  await expect(tabs.getByRole('tab', { name: 'Bộ thử' })).toHaveAttribute('aria-selected', 'true')
  await expect(sheet.getByRole('region', { name: 'Đang sửa nháp' })).toHaveCount(0)
  await tabs.getByRole('tab', { name: 'Chat thử' }).click()
  await expect(sheet.getByPlaceholder('Tin nhắn thử')).toBeVisible()

  // Đóng ✕ trở về chat thường.
  await sheet.getByRole('button', { name: 'Đóng khung chạy thử' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
})
