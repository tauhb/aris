import { expect, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// GĐ 4 đợt 1: Issues trên Bảng dữ liệu. Kịch bản model giả: scriptIssues ở global-setup.ts.
const shot = (name: string) => `${import.meta.dirname}/../shots/gd4-${name}.png`

test('issues: tạo từ mẫu, người làm trên Kanban, bot làm qua chat, lọc nhanh, bỏ mẫu', async ({ page }) => {
  test.setTimeout(300_000)
  await signUp(page, 'Mai Anh', 'mai@anphat-issues.vn')
  await onboard(page)

  await page.goto('/app/tables')
  await page.getByRole('button', { name: /^Tạo bảng/ }).click()
  await page.getByRole('menuitem', { name: 'Issues' }).click()
  const name = page.getByRole('dialog', { name: 'Bảng Issues mới' })
  await expect(name.getByLabel('Tên bảng')).toHaveValue('Issues')
  await name.getByRole('button', { name: 'Tạo bảng' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Issues' })).toBeVisible()
  const tableUrl = page.url()
  const lanes = page.locator('.tb-lane')
  await expect(lanes).toHaveCount(7) // 6 trạng thái và làn "Chưa có"
  const lane = (n: string) => page.getByRole('region', { name: `Làn ${n}` })
  const card = (l: string, text: string) => lane(l).getByRole('article').filter({ hasText: text })
  const panel = page.getByRole('complementary', { name: 'Chi tiết dòng' })
  const botRows = () => page.locator('.transcript .msg-row.bot')

  // Người: thêm thẻ, sửa tiêu đề, giao cho bot, kéo làn. Không có lượt bot nào.
  await lane('Cần làm').getByRole('button', { name: '+ Thêm' }).click()
  await expect(panel).toBeVisible()
  await panel.getByText('Issue mới', { exact: true }).last().click()
  await panel.getByLabel('Sửa ô Tiêu đề').fill('Gửi hợp đồng')
  await panel.getByLabel('Sửa ô Tiêu đề').press('Enter')
  await expect(card('Cần làm', 'Gửi hợp đồng')).toBeVisible()
  await panel.getByRole('button', { name: /Người nhận/ }).click()
  await page.getByRole('option', { name: /Aris/ }).click()
  await expect(card('Cần làm', 'Gửi hợp đồng')).toContainText('Aris')
  await panel.getByRole('button', { name: /Đóng/ }).first().click()
  await card('Cần làm', 'Gửi hợp đồng').dragTo(lane('Đang làm'))
  await expect(card('Đang làm', 'Gửi hợp đồng')).toBeVisible()
  await page.waitForTimeout(3000)
  await page.goto('/app')
  await expect(page.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  await expect(botRows()).toHaveCount(0)

  // Bot: tạo, nhận, chuyển "Đang làm".
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('GD4-E2E nhận việc soạn báo giá')
  await box.press('Enter')
  await expect(botRows().last()).toContainText('Em đã nhận việc soạn báo giá', { timeout: 60_000 })
  await page.goto(tableUrl)
  await expect(card('Đang làm', 'Soạn báo giá')).toContainText('Aris')

  // Đổi tên cột Trạng thái và nhãn "Đang làm": bot vẫn ghi đúng làn.
  await page.getByRole('tab', { name: 'Lưới' }).click()
  await page.getByRole('button', { name: 'Menu cột Trạng thái' }).click()
  await page.getByRole('menuitem', { name: 'Đổi kiểu và định dạng…' }).click()
  const colDlg = page.getByRole('dialog', { name: 'Sửa cột "Trạng thái"' })
  await colDlg.getByLabel('Tên cột').fill('Tiến độ')
  await colDlg.getByLabel('Nhãn lựa chọn').nth(2).fill('Đang xử lý')
  await colDlg.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(colDlg).toBeHidden()
  await page.goto('/app')
  await box.fill('GD4-E2E ghi việc gọi khách đang làm')
  await box.press('Enter')
  await expect(botRows().last()).toContainText('Em đã ghi việc gọi khách', { timeout: 60_000 })
  await page.goto(tableUrl)
  await expect(card('Đang xử lý', 'Gọi khách')).toContainText('Aris')

  // Lọc nhanh: chỉ trong phiên xem.
  const bar = page.getByRole('toolbar', { name: 'Công cụ bảng' })
  await bar.getByRole('button', { name: 'Của tôi' }).click()
  await expect(page.getByRole('article')).toHaveCount(0)
  await bar.getByRole('button', { name: 'Của bot' }).click()
  await expect(page.getByRole('article')).toHaveCount(3)
  await bar.getByRole('button', { name: 'Của bot' }).click()
  await bar.getByRole('button', { name: 'Chờ xem' }).click()
  await expect(page.getByRole('article')).toHaveCount(0)
  await bar.getByRole('button', { name: 'Chờ xem' }).click()
  await expect(page.getByRole('article')).toHaveCount(3)
  await expect(page.getByRole('button', { name: /Đặt lại/ })).toHaveCount(0)

  await page.screenshot({ path: shot('kanban-light') })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: shot('kanban-dark') })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(card('Đang xử lý', 'Gọi khách')).toBeAttached()
  await card('Đang xử lý', 'Gọi khách').scrollIntoViewIfNeeded()
  await page.screenshot({ path: shot('kanban-390') })
  await page.setViewportSize({ width: 1440, height: 900 })

  // Xoá cột "Hạn" giữ vai: hộp thay vai, bỏ mẫu thì mất lọc nhanh.
  await page.getByRole('tab', { name: 'Lưới' }).click()
  await page.getByRole('button', { name: 'Menu cột Hạn' }).click()
  await page.getByRole('menuitem', { name: 'Xoá cột' }).click()
  await page.getByRole('dialog', { name: 'Xoá cột "Hạn"?' }).getByRole('button', { name: 'Xoá cột' }).click()
  // Dạng xem Kanban không nhóm theo "Hạn" nên không vướng IN_USE: hiện thẳng hộp thay vai.
  const roles = page.getByRole('dialog', { name: 'Mẫu Issues cần cột thay' })
  await expect(roles).toBeVisible()
  await page.screenshot({ path: shot('roles-dialog') })
  await roles.getByRole('button', { name: 'Bỏ mẫu Issues' }).click()
  await roles.getByRole('button', { name: 'Xác nhận bỏ mẫu' }).click()
  await expect(roles).toBeHidden()
  await expect(bar.getByRole('button', { name: 'Của tôi' })).toHaveCount(0)
})
