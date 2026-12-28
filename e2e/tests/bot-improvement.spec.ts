import { expect, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC20 Vòng cải thiện bot: chê một câu → chấm "Cần xem" → thêm vào bộ câu thử → Cải thiện bot (Model phụ giả) → nháp chạy thử → áp dụng.
// Kịch bản model giả: scriptCaiThien ở global-setup.ts.
const ASK = 'Gói Pro có hoàn tiền không?'
const shot = (n: string) => `${import.meta.dirname}/../shots/nc20-${n}.png`

test('cải thiện bot: 👎 → Cần xem → bộ câu thử → phân tích → chạy thử Tốt hơn → áp dụng → hết Cần xem', async ({ page }) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await signUp(page, 'Hà', 'ha@nc20.vn')
  await onboard(page)

  // 1. Model phụ: mock-a (khoá công ty của onboarding), như kb-gaps.spec.ts.
  await page.goto('/admin')
  const helper = page.getByRole('region', { name: 'Model phụ' })
  await expect(helper).toBeVisible()
  const sel = helper.getByRole('combobox')
  await expect(sel.locator('option', { hasText: 'mock-a' })).toHaveCount(1)
  await sel.selectOption({ label: 'mock-a' })
  await expect(sel).toHaveValue(/mock-a$/)
  await page.goto('/app')

  // 2. Tạo bot, chọn mock-a, hỏi câu có đáp án sai.
  await page.getByRole('button', { name: 'Tạo mới' }).click()
  await page.getByRole('menuitem', { name: 'Bot mới' }).click()
  await page.getByLabel('Tên bot').fill('Tín')
  await page.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  await page.getByRole('button', { name: 'Chọn model' }).click()
  await page.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(page.getByRole('button', { name: /^Model: / })).toBeVisible()
  const composer = page.getByLabel('Tin nhắn', { exact: true })
  await composer.fill(ASK)
  await page.keyboard.press('Enter')
  const chat = page.getByRole('region', { name: 'Trò chuyện với Tín' })
  await expect(chat.getByText('Gói Pro không hoàn tiền trong mọi trường hợp.')).toBeVisible({ timeout: 60_000 })

  // 3. Chê câu trả lời kèm nhận xét.
  // Chỉ bot Tín có thể có chấm; Aris và Tín cùng ở Sidebar nên chọn theo lớp chấm, không theo tên.
  const dot = page.locator('a.bot-row .review-dot')
  await expect(dot).toHaveCount(0)
  await chat.getByText('Gói Pro không hoàn tiền trong mọi trường hợp.').hover()
  await page.getByRole('button', { name: 'Câu trả lời chưa ổn' }).click()
  const pop = page.getByRole('dialog', { name: /Chưa ổn ở đâu/ })
  await pop.getByRole('textbox').fill('Sai chính sách, phải có hoàn tiền')
  await pop.getByRole('button', { name: 'Gửi' }).click()

  // 4. Sidebar có chấm Cần xem.
  await expect(dot).toHaveCount(1, { timeout: 15_000 })

  // 5. Ngăn bot, tab Đánh giá: thấy nhận xét; thêm vào bộ câu thử.
  await page.getByRole('button', { name: 'Mở thông tin Tín' }).click()
  const panel = page.getByRole('complementary', { name: 'Ngăn của Tín' })
  await expect(panel).toBeVisible()
  await panel.getByRole('tab', { name: /^Đánh giá/ }).click()
  await expect(panel).toContainText('Sai chính sách, phải có hoàn tiền')
  await panel.getByRole('button', { name: 'Thêm vào bộ câu thử' }).click()
  const caseDlg = page.getByRole('dialog')
  await expect(caseDlg.getByLabel('Tin nhắn của khách')).toHaveValue(ASK)
  await caseDlg.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(caseDlg).toBeHidden()
  await page.screenshot({ path: shot('ratings') })

  // 6. Cải thiện bot: phân tích → thay đổi chỉ dẫn → nháp và chạy thử → Tốt hơn.
  await panel.getByRole('button', { name: 'Cải thiện bot' }).first().click()
  const im = page.getByRole('dialog', { name: /Cải thiện Tín/ })
  await im.getByRole('button', { name: 'Bắt đầu phân tích' }).click()
  await expect(im.getByRole('region', { name: 'Thay đổi đề xuất' })).toContainText('HOAN-14-NGAY', { timeout: 60_000 })
  await page.screenshot({ path: shot('changes') })
  await im.getByRole('button', { name: 'Tạo nháp và chạy thử' }).click()
  await expect(im.getByRole('region', { name: 'Kết luận' })).toContainText('Tốt hơn', { timeout: 120_000 })
  await page.screenshot({ path: shot('conclusion') })

  // 7. Áp dụng → phiên đã áp.
  await im.getByRole('button', { name: 'Áp dụng…' }).click()
  const ap = page.getByRole('dialog', { name: /Áp dụng/ })
  await ap.getByRole('button', { name: 'Áp dụng', exact: true }).click()
  await expect(ap).toBeHidden({ timeout: 30_000 })
  await expect(im.getByText(/Đã áp phiên bản \d+/)).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: shot('applied') })

  // 8. Hết chấm Cần xem.
  await expect(dot).toHaveCount(0, { timeout: 15_000 })
})
