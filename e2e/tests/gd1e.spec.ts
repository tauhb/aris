import { expect, test } from '@playwright/test'
import { mailCount, onboard, pw, signUp, waitOtp } from './helpers.ts'

test('đăng nhập bằng mã gửi qua email', async ({ page }) => {
  await signUp(page, 'Mã Email', 'otp@anphat.vn')
  await onboard(page)
  await page.getByRole('button', { name: /^Tài khoản/ }).click()
  // Nút tài khoản mở menu Tài khoản (từ trang quản trị), Đăng xuất là một mục trong đó.
  await page.getByRole('menu', { name: 'Tài khoản' }).getByRole('menuitem', { name: 'Đăng xuất' }).click()
  await page.getByRole('tab', { name: 'Mã qua email' }).click()
  await page.getByLabel('Email').fill('otp@anphat.vn')
  const before = mailCount('otp@anphat.vn')
  await page.getByRole('button', { name: 'Gửi mã' }).click()
  await page.getByLabel('Mã 6 số').fill(await waitOtp('otp@anphat.vn', before))
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click()
  await expect(page.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  expect(pw).toBeTruthy()
})

test('chat giàu nội dung, trả lời và thả cảm xúc', async ({ page }) => {
  await signUp(page, 'Giàu Nội Dung', 'md@anphat.vn')
  await onboard(page)
  const box = page.getByLabel('Tin nhắn', { exact: true })
  await box.fill('tổng hợp đơn trễ'); await box.press('Enter')
  const chat = page.locator('.transcript')
  await expect(chat.getByRole('heading', { level: 3, name: 'Kết quả' })).toBeVisible()
  await expect(chat.locator('li')).toHaveCount(2)
  await expect(chat.getByRole('button', { name: 'Sao chép', exact: true })).toBeVisible()

  const bot = chat.locator('.msg-row.bot').last()
  await bot.hover(); await bot.getByRole('button', { name: 'Trả lời', exact: true }).click()
  await box.fill('ok'); await box.press('Enter')
  await expect(chat.locator('.reply-quote').last()).toContainText('Kết quả')
  await bot.hover(); await bot.getByRole('button', { name: 'Thả cảm xúc' }).click()
  await page.getByRole('menuitem', { name: '👍' }).click()
  await expect(bot.getByRole('button', { name: '👍 1' })).toBeVisible()
  await page.reload()
  await expect(page.locator('.transcript').getByRole('button', { name: '👍 1' })).toBeVisible()
  await page.screenshot({ path: `${import.meta.dirname}/../shots/1e-chat-1440.png` })
})

test('đính kèm tệp, ghim bot, số chưa đọc ở sidebar', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctx.newPage()
  await signUp(a, 'Đính Kèm', 'file@anphat.vn')
  await onboard(a)
  const aris = a.url()
  await a.getByLabel('Chọn tệp đính kèm').setInputFiles(`${import.meta.dirname}/../fixtures/quote.txt`)
  await expect(a.locator('.att-chip')).toContainText('quote.txt')
  await a.getByLabel('Tin nhắn', { exact: true }).fill('đọc giúp chị'); await a.getByRole('button', { name: 'Gửi' }).click()
  await expect(a.locator('.transcript').getByText('Đã đọc tệp trong uploads/ ạ.')).toBeVisible({ timeout: 20_000 })
  await expect(a.locator('.transcript .file-chip')).toContainText('quote.txt')

  await a.locator('.bot-row').first().hover()
  await a.getByRole('button', { name: /^Ghim / }).first().click()
  await expect(a.locator('.space-head', { hasText: 'Đã ghim' })).toBeVisible()

  // Tạo bot thứ hai rồi mở nó; tin mới gửi cho Aris từ tab khác phải hiện số chưa đọc.
  await a.getByRole('button', { name: 'Tạo mới' }).click()
  await a.getByRole('menuitem', { name: 'Bot mới' }).click()
  await a.getByLabel('Tên bot').fill('Lan'); await a.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(a.getByRole('heading', { level: 1, name: 'Lan' })).toBeVisible()
  const b = await ctx.newPage(); await b.goto(aris)
  const boxB = b.getByLabel('Tin nhắn', { exact: true })
  // Đóng tab ngay khi tin đã gửi, trước khi bot trả lời: tab đang mở luồng sẽ tự đánh dấu đã đọc.
  const sent = b.waitForResponse((r) => r.url().includes('/rpc/threads/send'))
  await boxB.fill('tin từ tab khác'); await boxB.press('Enter')
  await sent
  await b.close()
  await expect(a.locator('.bot-row', { hasText: 'Aris' }).locator('.unread')).toBeVisible({ timeout: 20_000 })
  await a.screenshot({ path: `${import.meta.dirname}/../shots/1e-sidebar-1440.png` })
  await a.setViewportSize({ width: 390, height: 844 })
  await a.goto(aris); await a.waitForTimeout(800)
  await a.screenshot({ path: `${import.meta.dirname}/../shots/1e-chat-390.png` })
  await ctx.close()
})
