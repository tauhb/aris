import { expect, test } from '@playwright/test'
import { inviteMember, onboard, signUp } from './helpers.ts'

test('GĐ 1 DoD: đăng ký → onboarding → thẻ lựa chọn → chat stream → lái → dừng → tải lại → cách ly', async ({ browser }) => {
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctxA.newPage()
  await signUp(a, 'Trần Minh Anh', 'minhanh@anphat.vn')
  await onboard(a)

  // Thẻ lựa chọn của Aris; bấm lựa chọn thì bot trả lời có stream.
  await expect(a.getByRole('heading', { name: /Chào Trần Minh Anh, em là Aris/ })).toBeVisible()
  await a.getByRole('button', { name: /Việc hằng ngày/ }).click()
  await expect(a.locator('.transcript').getByText('OK: Việc hằng ngày')).toBeVisible()
  await expect(a.getByText('Đã chọn')).toBeVisible()
  await a.screenshot({ path: `${import.meta.dirname}/../shots/01-chat-1440.png` })

  // Lái lượt đang chạy.
  await a.getByLabel('Tin nhắn', { exact: true }).fill('kể chuyện dài')
  await a.keyboard.press('Enter')
  await expect(a.locator('.msg.draft')).toBeVisible()
  await expect(a.getByLabel('Tin nhắn', { exact: true })).toHaveAttribute('placeholder', 'Nhắn thêm để lái Aris')
  await a.getByLabel('Tin nhắn', { exact: true }).fill('ngắn thôi em')
  await a.keyboard.press('Enter')
  await expect(a.getByRole('button', { name: 'Dừng' })).toBeHidden({ timeout: 60_000 })

  // Dừng.
  await a.getByLabel('Tin nhắn', { exact: true }).fill('kể chuyện dài')
  await a.keyboard.press('Enter')
  await expect(a.locator('.msg.draft')).toBeVisible()
  const t0 = Date.now()
  await a.getByRole('button', { name: 'Dừng' }).click()
  await expect(a.getByRole('button', { name: 'Dừng' })).toBeHidden({ timeout: 5_000 })
  expect(Date.now() - t0).toBeLessThan(5_000)

  // Tải lại: luồng còn nguyên.
  const before = await a.locator('.msg').count()
  await a.reload()
  await expect(a.locator('.transcript').getByText('OK: Việc hằng ngày')).toBeVisible()
  expect(await a.locator('.msg').count()).toBeGreaterThanOrEqual(before - 1)

  // Màn điện thoại.
  await a.setViewportSize({ width: 390, height: 844 })
  await a.screenshot({ path: `${import.meta.dirname}/../shots/02-chat-390.png` })
  await a.setViewportSize({ width: 1440, height: 900 })

  // Cách ly: người ở tổ chức khác không thấy bot của A.
  const botUrl = a.url()
  const ctxB = await browser.newContext()
  const b = await ctxB.newPage()
  await signUp(b, 'Người Khác', 'khac@khac.vn')
  await onboard(b)
  await expect(b.getByRole('heading', { level: 1 })).toHaveText('Aris')
  await b.goto(botUrl)
  await expect(b.locator('.transcript').getByText('OK: Việc hằng ngày')).toHaveCount(0)
  await ctxA.close(); await ctxB.close()
})

test('Settings: Models không lộ khoá; mời thành viên', async ({ page }) => {
  await signUp(page, 'Chủ Tổ Chức', 'owner@anphat.vn')
  await onboard(page)
  await page.goto('/app?settings=models')
  await expect(page.getByRole('dialog', { name: 'Cài đặt' })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Cài đặt' }).getByText('Server riêng', { exact: true })).toBeVisible()
  expect(await page.content()).not.toContain('sk-e2e')
  await page.screenshot({ path: `${import.meta.dirname}/../shots/03-settings-1440.png` })
  // Cài đặt không còn mục Thành viên: mời ở trang quản trị.
  await expect(page.getByRole('dialog', { name: 'Cài đặt' }).getByRole('button', { name: 'Thành viên', exact: true })).toHaveCount(0)
  await inviteMember(page, 'bao@anphat.vn', { back: false })
})
