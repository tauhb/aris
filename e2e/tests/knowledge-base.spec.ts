import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC6a Kho kiến thức: tạo bộ, tải PDF, chờ runtime nạp xong, gán bộ cho bot, hỏi, thấy chip trích dẫn, mở panel đoạn gốc.
// Kịch bản model giả (gọi kb_search rồi trả lời trích [1]) nằm trong global-setup.ts. Stack e2e không cấu hình model embedding
// nên nguồn xong ở trạng thái "Xong, chỉ từ khoá" (tìm theo chữ); đường vector đã có test ở apps/runtime (kb-ingest, kb-calls, kb-eval).
const PDF = readFileSync(`${import.meta.dirname}/../fixtures/so-tay.pdf`)

test('NC6a: tạo bộ → tải PDF → Xong → gán cho bot → hỏi → chip Trích dẫn 1 → panel có đoạn gốc', async ({ page }) => {
  test.setTimeout(150_000)
  await signUp(page, 'Ngọc Hà', 'kho@anphat.vn')
  await onboard(page)

  // Kho kiến thức → Tạo bộ "Sổ tay".
  await page.getByRole('link', { name: 'Kho kiến thức' }).first().click()
  await page.getByRole('button', { name: 'Tạo bộ tài liệu' }).first().click()
  const form = page.getByRole('dialog', { name: 'Tạo bộ tài liệu' })
  await form.getByLabel('Tên bộ').fill('Sổ tay')
  await form.getByLabel('Mô tả (bot đọc để biết khi nào nên tìm)').fill('Chế độ nghỉ phép, giờ làm việc của nhân viên.')
  await form.getByRole('button', { name: 'Tạo bộ' }).click()
  await expect(form).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Sổ tay' }).first()).toBeVisible()

  // Tải so-tay.pdf; runtime nạp mỗi 5 giây. Không có embedding nên trạng thái cuối là "Xong, chỉ từ khoá".
  await page.getByRole('button', { name: 'Thêm nguồn' }).click()
  await page.locator('.kb-add input[type=file]').setInputFiles({ name: 'so-tay.pdf', mimeType: 'application/pdf', buffer: PDF })
  const row = page.locator('.kb-table tr', { hasText: 'so-tay.pdf' })
  await expect(row).toBeVisible({ timeout: 20_000 })
  await expect(row.locator('.kb-stc')).toContainText(/^Xong/, { timeout: 60_000 })
  await expect(row.locator('td.num').first()).toHaveText('2')

  // Mở bot Aris → ngăn → Cài đặt → Kho kiến thức: chọn bộ "Sổ tay".
  await page.goto('/app')
  await expect(page.getByRole('heading', { level: 1, name: 'Aris' })).toBeVisible()
  await page.getByRole('button', { name: 'Mở thông tin Aris' }).click()
  const panel = page.getByRole('complementary', { name: 'Ngăn của Aris' })
  await panel.getByRole('tab', { name: 'Cài đặt' }).click()
  const kb = panel.locator('section.psec').filter({ has: page.getByRole('button', { name: 'Kho kiến thức', exact: true }) })
  const pick = kb.getByRole('checkbox', { name: /Sổ tay/ })
  // Ô chọn bám theo dữ liệu máy chủ (bots.kb.set xong mới tích) nên bấm rồi chờ, không dùng check().
  await pick.click()
  await expect(pick).toBeChecked()
  await expect(kb.getByText('1 bộ')).toBeVisible()
  await page.getByRole('button', { name: 'Đóng thông tin Aris' }).click()

  // Hỏi: bot gọi kb_search, trả lời có [1] → chip "Trích dẫn 1: so-tay.pdf".
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('nghỉ phép năm được mấy ngày')
  await box.press('Enter')
  const reply = page.locator('.transcript .msg-row.bot').last()
  await expect(reply).toContainText('12 ngày phép năm', { timeout: 60_000 })
  const chip = reply.getByRole('button', { name: 'Trích dẫn 1: so-tay.pdf' })
  await expect(chip).toBeVisible()

  // Bấm chip: panel Trích dẫn mở, có chữ của đoạn gốc (trang 2 của PDF).
  await chip.click()
  const cite = page.getByRole('complementary', { name: 'Trích dẫn' })
  await expect(cite).toBeVisible()
  await expect(cite.locator('.cite-quote')).toContainText('12 ngay')
  await expect(cite.getByText('so-tay.pdf')).toBeVisible()
  await page.screenshot({ path: `${import.meta.dirname}/../shots/nc6a-citations-1440.png` })
})
