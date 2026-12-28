import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC6d Chất lượng Kho: câu ngoài tài liệu → bot nói không tìm thấy → Gom ngay → chủ đề → Viết nháp FAQ (Model phụ giả)
// → Thêm vào bộ → nguồn mới nạp xong, chủ đề Đã phủ → hỏi lại, bot trích [1]. Kịch bản model giả nằm trong global-setup.ts (khối NC6d).
// Stack e2e không có embedding nên câu hỏi gom theo chữ (Jaccard) và tìm theo từ khoá.
const PDF = readFileSync(`${import.meta.dirname}/../fixtures/so-tay.pdf`)
const ASK = 'làm việc từ xa được mấy ngày'

test('NC6d: lỗ hổng → Gom ngay → nháp FAQ → Thêm vào bộ → Đã phủ → hỏi lại có chip [1]', async ({ page }) => {
  test.setTimeout(240_000)
  await signUp(page, 'Ngọc Hà', 'lo-hong@anphat.vn')
  await onboard(page)

  // Quản trị → Tổng quan → Model phụ: chọn mock-a (khoá công ty của onboarding).
  await page.goto('/admin')
  const helper = page.getByRole('region', { name: 'Model phụ' })
  await expect(helper).toBeVisible()
  const sel = helper.getByRole('combobox')
  await expect(sel.locator('option', { hasText: 'mock-a' })).toHaveCount(1)
  await sel.selectOption({ label: 'mock-a' })
  await expect(sel).toHaveValue(/mock-a$/)

  // Tạo bộ "Sổ tay", tải so-tay.pdf, chờ Xong.
  await page.goto('/app')
  await page.getByRole('link', { name: 'Kho kiến thức' }).first().click()
  await page.getByRole('button', { name: 'Tạo bộ tài liệu' }).first().click()
  const form = page.getByRole('dialog', { name: 'Tạo bộ tài liệu' })
  await form.getByLabel('Tên bộ').fill('Sổ tay')
  await form.getByLabel('Mô tả (bot đọc để biết khi nào nên tìm)').fill('Chế độ nghỉ phép, giờ làm việc của nhân viên.')
  await form.getByRole('button', { name: 'Tạo bộ' }).click()
  await expect(form).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Sổ tay' }).first()).toBeVisible()
  const collectionUrl = page.url()
  await page.getByRole('button', { name: 'Thêm nguồn' }).click()
  await page.locator('.kb-add input[type=file]').setInputFiles({ name: 'so-tay.pdf', mimeType: 'application/pdf', buffer: PDF })
  const row = page.locator('.kb-table tr', { hasText: 'so-tay.pdf' })
  await expect(row).toBeVisible({ timeout: 20_000 })
  await expect(row.locator('.kb-stc')).toContainText(/^Xong/, { timeout: 60_000 })

  // Gán bộ cho bot Aris và bật "Chỉ trả lời theo tài liệu".
  await page.goto('/app')
  await expect(page.getByRole('heading', { level: 1, name: 'Aris' })).toBeVisible()
  await page.getByRole('button', { name: 'Mở thông tin Aris' }).click()
  const panel = page.getByRole('complementary', { name: 'Ngăn của Aris' })
  await panel.getByRole('tab', { name: 'Cài đặt' }).click()
  const kb = panel.locator('section.psec').filter({ has: page.getByRole('button', { name: 'Kho kiến thức', exact: true }) })
  const pick = kb.getByRole('checkbox', { name: /Sổ tay/ })
  await pick.click()
  await expect(pick).toBeChecked()
  const docsOnly = kb.getByRole('switch', { name: /Chỉ trả lời theo tài liệu/ })
  await docsOnly.click()
  await expect(docsOnly).toBeChecked()
  await page.getByRole('button', { name: 'Đóng thông tin Aris' }).click()

  // Hỏi câu ngoài tài liệu: bot nói không tìm thấy, không có chip.
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill(ASK)
  await box.press('Enter')
  const reply = page.locator('.transcript .msg-row.bot').last()
  await expect(reply).toContainText('Không tìm thấy trong tài liệu', { timeout: 60_000 })
  await expect(reply.getByRole('button', { name: /^Trích dẫn/ })).toHaveCount(0)

  // Mở bộ → tab Lỗ hổng → Gom ngay. Chủ đề hiện ra. Lượt có thể chưa ghi dòng nhật ký ngay nên bấm lại đến khi có chủ đề.
  await page.goto(collectionUrl)
  await expect(page.getByRole('heading', { name: 'Sổ tay' }).first()).toBeVisible()
  await page.getByRole('tab', { name: /^Lỗ hổng/ }).click()
  const card = page.locator('.gap-card', { hasText: /làm việc từ xa/i })
  await expect(async () => {
    await page.getByRole('button', { name: 'Gom ngay' }).click()
    await expect(card).toBeVisible({ timeout: 4_000 })
  }).toPass({ timeout: 60_000 })
  await expect(page.getByRole('tab', { name: /^Lỗ hổng/ })).toContainText('1 mở')

  // Viết nháp FAQ: Model phụ giả trả nháp; ô soạn có nội dung.
  await card.click()
  const gap = page.getByRole('complementary', { name: 'Chủ đề lỗ hổng' })
  await gap.getByRole('button', { name: 'Viết nháp FAQ' }).click()
  const body = gap.getByLabel('Nội dung (Markdown)')
  await expect(body).toHaveValue(/tối đa 2 ngày mỗi tuần/, { timeout: 90_000 })
  await expect(gap.getByLabel('Tiêu đề')).toHaveValue('Làm việc từ xa được mấy ngày')
  await gap.getByRole('button', { name: 'Thêm vào bộ' }).click()
  await expect(gap.getByRole('status').filter({ hasText: 'Đã thêm vào bộ' })).toBeVisible()

  // Tab Nguồn có mục mới, chờ Xong; chủ đề chuyển Đã phủ.
  await page.getByRole('tab', { name: /^Nguồn/ }).click()
  const faq = page.locator('.kb-table tr', { hasText: 'Làm việc từ xa được mấy ngày' })
  await expect(faq).toBeVisible()
  await expect(faq.locator('.kb-stc')).toContainText(/^Xong/, { timeout: 60_000 })
  await page.getByRole('tab', { name: /^Lỗ hổng/ }).click()
  await page.getByRole('radio', { name: /^Đã phủ/ }).click()
  await expect(page.locator('.gap-card', { hasText: /làm việc từ xa/i })).toBeVisible()
  await expect(page.getByRole('radio', { name: /^Đã phủ/ })).toContainText('1')

  // Hỏi lại: kb_search thấy mục FAQ, bot trích [1].
  await page.goto('/app')
  const box2 = page.getByLabel('Tin nhắn', { exact: true })
  await box2.fill(ASK)
  await box2.press('Enter')
  const reply2 = page.locator('.transcript .msg-row.bot').last()
  await expect(reply2).toContainText('tối đa 2 ngày mỗi tuần', { timeout: 60_000 })
  await expect(reply2.getByRole('button', { name: /^Trích dẫn 1: / })).toBeVisible()
})
