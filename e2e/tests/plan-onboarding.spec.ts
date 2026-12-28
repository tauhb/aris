import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

const SHOTS = resolve(import.meta.dirname, '../../docs/design/goi-nha-cung-cap/app')
const shot = (name: string) => join(SHOTS, `${name}.png`)
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)

test('gói dịch vụ: SuperGrok và Copilot đăng nhập qua server, bot trả lời qua gói; gói khoá riêng có sẵn URL', async ({ browser }) => {
  test.setTimeout(300_000)
  mkdirSync(SHOTS, { recursive: true })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctx.newPage()
  await signUp(a, 'Trần Minh Anh', 'admin-goi-moi@anphat.vn')
  await onboard(a)

  // Danh mục có đủ các gói.
  await settings(a, 'models')
  await a.getByRole('button', { name: 'Thêm nhà cung cấp' }).click()
  for (const name of ['ChatGPT', 'SuperGrok', 'GitHub Copilot', 'GLM Coding Plan', 'Kimi Code', 'MiniMax Token Plan', 'Aliyun Bailian Coding Plan', 'Volcengine Coding Plan', 'OpenCode Go', 'Meta Muse']) {
    await expect(a.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible()
  }
  await a.screenshot({ path: shot('1-danh-muc'), fullPage: false })

  // SuperGrok: máy chủ giả đã xác nhận mã, chọn model rồi chọn phạm vi.
  await a.getByRole('button', { name: /^SuperGrok/ }).click()
  await expect(a.getByRole('heading', { name: 'SuperGrok' })).toBeVisible({ timeout: 20_000 })
  await a.screenshot({ path: shot('2-chon-model') })
  await a.getByRole('radio', { name: /Cho cả công ty/ }).check()
  await a.getByRole('button', { name: /^Thêm \d model/ }).click()
  await expect(a.getByText('Dùng gói SuperGrok của Trần Minh Anh')).toBeVisible()

  // Copilot.
  await a.getByRole('button', { name: 'Thêm nhà cung cấp' }).click()
  await a.getByRole('button', { name: /^GitHub Copilot/ }).click()
  await expect(a.getByRole('heading', { name: 'GitHub Copilot' })).toBeVisible({ timeout: 20_000 })
  await a.getByRole('radio', { name: /Chỉ cho tôi/ }).check()
  await a.getByRole('button', { name: /^Thêm \d model/ }).click()
  await expect(a.getByText('Dùng gói GitHub Copilot của Trần Minh Anh')).toBeVisible()

  // Gói khoá riêng: điền sẵn URL và model gợi ý, thẻ nằm ở Gói dịch vụ.
  await a.getByRole('button', { name: 'Thêm nhà cung cấp' }).click()
  await a.getByRole('button', { name: /^GLM Coding Plan/ }).click()
  await expect(a.getByLabel('URL')).toHaveValue('https://api.z.ai/api/coding/paas/v4')
  await a.screenshot({ path: shot('3-goi-khoa-rieng') })
  await a.getByRole('button', { name: 'Nhà cung cấp' }).first().click()
  await a.getByRole('button', { name: 'Models', exact: true }).last().click()
  await a.screenshot({ path: shot('4-man-models') })

  // Chọn model của SuperGrok, gửi tin đi hết đường: runner, gateway, xAI giả.
  await a.goto(new URL(a.url()).pathname)
  await a.getByRole('button', { name: /^Model:/ }).click()
  await expect(a.getByRole('option', { name: /grok-4\.5/ })).toContainText('Dùng gói SuperGrok của Trần Minh Anh')
  await a.screenshot({ path: shot('5-bo-chon') })
  await a.getByRole('option', { name: /grok-4\.5/ }).click()
  await a.getByLabel('Tin nhắn', { exact: true }).fill('chào grok')
  await a.keyboard.press('Enter')
  await expect(a.locator('.transcript').getByText('OK: chào grok')).toBeVisible({ timeout: 60_000 })

  // Copilot cũng trả lời được.
  await a.getByRole('button', { name: /^Model:/ }).click()
  await a.getByRole('option', { name: /gemini-3\.6-flash/ }).click()
  await expect(a.getByRole('button', { name: 'Model: gemini-3.6-flash' })).toBeVisible()
  await a.getByLabel('Tin nhắn', { exact: true }).fill('chào copilot')
  await a.keyboard.press('Enter')
  await expect(a.locator('.transcript').getByText('OK: chào copilot')).toBeVisible({ timeout: 60_000 })
  await a.screenshot({ path: shot('6-chat') })

  // Điện thoại.
  await a.setViewportSize({ width: 390, height: 844 })
  await settings(a, 'models')
  await expect(a.getByRole('heading', { name: 'Gói dịch vụ' })).toBeVisible()
  await a.screenshot({ path: shot('7-dien-thoai') })
  await ctx.close()
})
