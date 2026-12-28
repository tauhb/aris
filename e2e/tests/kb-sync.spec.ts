import { expect, test } from '@playwright/test'
import pg from 'pg'
import { onboard, signUp } from './helpers.ts'

// NC6c Đồng bộ định kỳ: website giả (global-setup.ts) có 2 trang. Tạo đồng bộ trang web → runtime lấy về 2 trang → đổi chữ một trang
// → "Đồng bộ ngay" → dòng đồng bộ ghi "sửa 1". Runtime kiểm hàng đợi mỗi 30 giây nên cho chờ rộng.
test('đồng bộ trang web: lấy về, trang đổi thì Kho đổi', async ({ page }) => {
  test.setTimeout(240_000)
  const site = process.env.ARIS_E2E_SITE!
  await signUp(page, 'Ngọc Hà', 'dongbo@anphat.vn')
  await onboard(page)

  await page.getByRole('link', { name: 'Kho kiến thức' }).first().click()
  await page.getByRole('button', { name: 'Tạo bộ tài liệu' }).first().click()
  const form = page.getByRole('dialog', { name: 'Tạo bộ tài liệu' })
  await form.getByLabel('Tên bộ').fill('Hỗ trợ kỹ thuật')
  await form.getByRole('button', { name: 'Tạo bộ' }).click()
  await expect(form).toBeHidden()

  await page.getByRole('button', { name: 'Thêm nguồn' }).click()
  await page.getByRole('tab', { name: 'Đồng bộ' }).click()
  await page.getByRole('radio', { name: /Trang web/ }).check()
  await page.getByLabel('Địa chỉ bắt đầu').fill(`${site}/ho-tro`)
  await page.getByRole('button', { name: 'Kiểm', exact: true }).click()
  await expect(page.getByText(/Thấy 2 trang/)).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Tạo và đồng bộ' }).click()

  const row = page.locator('tr.kb-sy-row')
  // Web không tự làm mới dòng đồng bộ; tải lại đến khi thấy kết quả lần đầu.
  await expect(async () => { await page.reload(); await expect(row).toContainText('+2', { timeout: 3_000 }) }).toPass({ timeout: 120_000, intervals: [5_000] })

  // Trang đổi chữ ở nguồn.
  await fetch(`${site.replace('kho.test.vn', '127.0.0.1')}/_ctl/set?path=${encodeURIComponent('/ho-tro/lap-dat')}&body=${encodeURIComponent('<html><head><title>Lắp đặt</title></head><body><main>Bước 2: thay lõi</main></body></html>')}`)

  // "Đồng bộ ngay" bị chặn 5 phút sau lần chạy trước: lùi last_run_at bằng URL chủ CSDL rồi tải lại để web thấy.
  const db = new pg.Client({ connectionString: process.env.ARIS_E2E_DB }); await db.connect()
  try { await db.query(`update kb_sync set last_run_at = now() - interval '1 hour', run_requested_at = null`) } finally { await db.end() }
  await page.reload()
  await row.getByRole('button', { name: 'Đồng bộ ngay' }).click()
  await expect(async () => { await page.reload(); await expect(row).toContainText('sửa 1', { timeout: 3_000 }) }).toPass({ timeout: 120_000, intervals: [5_000] })
})
