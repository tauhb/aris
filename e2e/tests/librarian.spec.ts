import { expect, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC6b: bật Thủ thư (model giả) → Chưng cất ngay → thấy trang có chú thích → sửa trang → thay nguồn → Chưng cất ngay → thấy đề xuất → Nhận đề xuất;
// hỏi bot thấy trích "Trang wiki". Stack e2e: Thủ thư chạy mỗi 3 giây (ARIS_KB_LIBRARIAN_TICK_MS), "Chưng cất ngay" cách nhau 1 giây (ARIS_KB_RUN_NOW_GAP_MS).
test('NC6b: Thủ thư viết trang, người sửa, Thủ thư đề xuất, nhận đề xuất, bot trích trang', async ({ page }) => {
  test.setTimeout(240_000)
  await signUp(page, 'Ngọc Hà', 'thuthu@anphat.vn')
  await onboard(page)

  // Model phụ của công ty: /admin → Tổng quan → thẻ Model phụ (chọn model đầu tiên của khoá công ty).
  await page.goto('/admin')
  const helper = page.getByRole('combobox', { name: /Dùng cho tóm tắt hội thoại/ })
  await expect(helper.locator('option')).not.toHaveCount(1)
  await helper.selectOption({ index: 1 })
  await expect(helper).not.toHaveValue('')

  // Tạo bộ, thêm mục soạn tay, chờ nạp xong.
  await page.goto('/app/knowledge')
  await page.getByRole('button', { name: 'Tạo bộ tài liệu' }).first().click()
  const form = page.getByRole('dialog', { name: 'Tạo bộ tài liệu' })
  await form.getByLabel('Tên bộ').fill('Sổ tay')
  await form.getByRole('button', { name: 'Tạo bộ' }).click()
  await expect(form).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Sổ tay' }).first()).toBeVisible()
  const colUrl = page.url()
  await page.getByRole('button', { name: 'Thêm nguồn' }).click()
  await page.getByRole('tab', { name: 'Soạn tay' }).click()
  await page.getByLabel('Tiêu đề').fill('Quy định nghỉ phép')
  await page.getByLabel('Nội dung (Markdown)').fill('## Nghỉ phép\nNhân viên có 12 ngày phép năm.')
  await page.getByRole('button', { name: 'Lưu' }).click()
  const srcRow = page.locator('.kb-table tr', { hasText: 'Quy định nghỉ phép' })
  await expect(srcRow.locator('.kb-stc')).toContainText(/^Xong/, { timeout: 60_000 })

  // Tab Thủ thư: bật, Chưng cất ngay; tab Trang wiki có trang có chú thích.
  await page.getByRole('tab', { name: 'Thủ thư' }).click()
  await expect(page).toHaveURL(/\/librarian$/)
  await page.getByRole('switch', { name: 'Tự viết trang wiki mỗi đêm' }).click()
  await page.getByRole('button', { name: 'Chưng cất ngay' }).click()
  const pageBtn = page.getByRole('button', { name: 'Chế độ nghỉ phép' })
  await expect(async () => {
    await page.reload()
    await page.getByRole('tab', { name: /Trang wiki/ }).click()
    await expect(pageBtn).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 60_000 })
  await expect(page).toHaveURL(/\/pages$/)
  await pageBtn.click()
  await expect(page.getByRole('button', { name: 'Chú thích 1' })).toBeVisible()
  await expect(page.getByText('Thủ thư viết', { exact: true })).toBeVisible()

  // Người sửa trang: từ đây Thủ thư chỉ đề xuất.
  await page.getByRole('button', { name: 'Sửa', exact: true }).click()
  await page.getByLabel('Nội dung (Markdown)').fill('## Nghỉ phép năm\nNhân viên có 12 ngày phép năm[^1], báo trước 3 ngày.')
  await page.getByRole('button', { name: /^Lưu bản/ }).click()
  await expect(page.getByText('Đã sửa tay', { exact: true })).toBeVisible()

  // Thay nguồn (12 → 14 ngày), chờ nạp xong, Chưng cất ngay lần hai → đề xuất.
  await page.goto(colUrl)
  await srcRow.getByRole('link', { name: 'Quy định nghỉ phép' }).click()
  await page.getByLabel('Nội dung (Markdown)').fill('## Nghỉ phép\nNhân viên có 14 ngày phép năm.')
  await page.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(page.getByText('Đã lưu, đang xử lý lại.')).toBeVisible()
  await page.goto(colUrl)
  await expect(srcRow.locator('.kb-stc')).toContainText(/^Xong/, { timeout: 60_000 })
  await page.goto(`${colUrl}/librarian`)
  await page.getByRole('button', { name: 'Chưng cất ngay' }).click()
  const review = page.getByRole('button', { name: /^Xem và duyệt/ })
  await expect(async () => { await page.reload(); await expect(review).toBeVisible({ timeout: 2_000 }) }).toPass({ timeout: 60_000 })
  await review.click()
  await expect(page.locator('.lib-diff .add').first()).toContainText('14 ngày')
  // Đề xuất viết dựa trên bản đã sửa tay, sau đó trang không đổi: không có cảnh báo "đã có người sửa", Nhận áp dụng thẳng (ProposalView: p.changed = false).
  await expect(page.getByText('Trang đã có người sửa sau khi Thủ thư viết đề xuất này')).toHaveCount(0)
  await page.getByRole('button', { name: 'Nhận đề xuất' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  // Tín hiệu chỉ có sau khi nhận: về màn xem trang, thân trang là bản đề xuất, đề xuất đã hết.
  await expect(page).toHaveURL(/\/pages\/[^/]+$/)
  await expect(page.getByRole('button', { name: 'Nhận đề xuất' })).toHaveCount(0)
  await expect(page.getByText('Nhân viên có 14 ngày phép năm', { exact: false }).first()).toBeVisible()
  await expect(page.getByText('báo trước 3 ngày')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Xem và duyệt/ })).toHaveCount(0)

  // Nhận đề xuất xong trang được nạp lại ở nền: chờ tìm ra bản mới rồi mới hỏi bot, không thì bot trích đoạn cũ.
  await page.goto('/app/knowledge')
  const tryBox = page.getByRole('region', { name: 'Thử tìm' })
  const hits = tryBox.getByRole('list', { name: /^Kết quả thử tìm/ })
  await expect(async () => {
    await page.reload()
    await tryBox.getByRole('searchbox').first().fill('phép năm')
    await tryBox.getByRole('button', { name: 'Tìm', exact: true }).click()
    await expect(hits).toContainText('Chế độ nghỉ phép', { timeout: 2_000 })
    await expect(hits).not.toContainText('12 ngày', { timeout: 500 })
  }).toPass({ timeout: 60_000 })

  // Gán bộ cho bot, hỏi: chip trích dẫn của đoạn trang wiki; panel ghi "Trang wiki · …" và có "Mở trang".
  await page.goto('/app')
  await page.getByRole('button', { name: 'Mở thông tin Aris' }).click()
  const panel = page.getByRole('complementary', { name: 'Ngăn của Aris' })
  await panel.getByRole('tab', { name: 'Cài đặt' }).click()
  const pick = panel.getByRole('checkbox', { name: /Sổ tay/ })
  await pick.click()
  await expect(pick).toBeChecked()
  await page.getByRole('button', { name: 'Đóng thông tin Aris' }).click()
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('THU_THU_HOI phép năm được mấy ngày')
  await box.press('Enter')
  const chip = page.locator('.transcript .msg-row.bot').last().getByRole('button', { name: /Trích dẫn 1/ })
  await expect(chip).toBeVisible({ timeout: 60_000 })
  await chip.click()
  const cite = page.getByRole('complementary', { name: 'Trích dẫn' })
  await expect(cite.getByText(/Trang wiki · /).first()).toBeVisible()
  // Đoạn trích là thân trang sau khi nhận đề xuất (14 ngày), không phải bản cũ (12 ngày).
  await expect(cite).toContainText('14 ngày')
  await expect(cite).not.toContainText('12 ngày')
  await expect(cite.getByRole('link', { name: 'Mở trang' })).toBeVisible()
})
