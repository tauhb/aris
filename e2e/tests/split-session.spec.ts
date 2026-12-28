import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { onboard, setTheme, signUp } from './helpers.ts'

/** NC17 Phiên tách: nút Phiên mới, vạch chia phiên kèm ghi chú bàn giao, đồng hồ ngữ cảnh. Kịch bản model giả: scriptNc17 trong global-setup.ts. */
const SHOTS = resolve(import.meta.dirname, '../../docs/design/nc17-phien-tach/sau')

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

async function shot(p: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true })
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}.jpg`, type: 'jpeg', quality: 85 })
}

test('Phiên tách: Phiên mới, vạch chia với ghi chú bàn giao, đồng hồ ngữ cảnh', async ({ browser }) => {
  test.setTimeout(240_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Trần Minh Anh', 'nc17-phien@anphat.vn')
  await onboard(p)
  const chat = p.locator('.transcript')

  // 1. Một lượt rồi bấm Phiên mới: vạch chia, lý do "anh bấm Phiên mới", ghi chú bàn giao do model viết.
  await send(p, 'Gửi báo giá cho anh Tùng')
  await expect(chat.getByText('Em đã gửi báo giá cho anh Tùng ạ.')).toBeVisible({ timeout: 30_000 })
  const fresh = p.getByRole('button', { name: 'Phiên mới', exact: true })
  await expect(fresh).toBeEnabled({ timeout: 15_000 })
  await fresh.click()
  const divider = chat.getByRole('separator', { name: 'Phiên mới' })
  await expect(divider).toBeVisible({ timeout: 30_000 })
  await expect(divider).toContainText('anh bấm Phiên mới')
  await shot(p, '01-vach-chia-toi')
  await divider.getByRole('button', { name: 'Xem ghi chú bàn giao' }).click()
  const note = chat.getByRole('article', { name: 'Ghi chú bàn giao' })
  await expect(note).toBeVisible({ timeout: 30_000 })
  await expect(note).toContainText('Đã gửi báo giá cho anh Tùng')
  await shot(p, '02-ghi-chu-toi')

  // 2. Lượt có usage 115000 token (88% cửa sổ 131072): đồng hồ gần đầy và dòng báo sẽ tự sang phiên mới.
  await send(p, 'ghi nhận phiên dài nc17')
  await expect(chat.getByText('Em ghi nhận rồi ạ, phiên này đã khá dài.')).toBeVisible({ timeout: 30_000 })
  const gauge = p.getByRole('button', { name: 'Ngữ cảnh phiên: đã dùng 88%, gần đầy' })
  await expect(gauge).toBeVisible({ timeout: 30_000 })
  await expect(p.getByRole('status').filter({ hasText: 'Ngữ cảnh phiên đã dùng 88%. Tin sau sẽ tự sang phiên mới, kèm ghi chú bàn giao.' })).toBeVisible()
  await setTheme(p, 'light')
  await expect(p.locator('html')).toHaveAttribute('data-theme', 'light')
  await shot(p, '03-gan-day-sang')
  await gauge.click()
  await expect(p.getByRole('dialog', { name: 'Ngữ cảnh phiên' })).toBeVisible()
  await p.keyboard.press('Escape')

  // 3. Điện thoại 390×844.
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await expect(p.getByRole('button', { name: /^Ngữ cảnh phiên: đã dùng/ })).toBeVisible()
  await shot(p, '04-dien-thoai')
  await p.setViewportSize({ width: 1440, height: 900 })
})
