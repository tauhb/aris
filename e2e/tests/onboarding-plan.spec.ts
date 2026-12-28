import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { signUp } from './helpers.ts'

const SHOTS = resolve(import.meta.dirname, '../../docs/design/nc1-onboarding')

/** Chụp một màn ở 1440 và 390, tối và sáng. Màn điện thoại chụp đúng khung nhìn để thấy cái gì nằm dưới nếp gập. */
async function snap(page: Page, name: string) {
  const back = page.viewportSize()!
  for (const [tag, size] of [['1440', { width: 1440, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(size)
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(SHOTS, `${name}-${tag}-${theme === 'dark' ? 'toi' : 'sang'}.png`) })
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await page.setViewportSize(back)
}

test('onboarding bằng gói: người mới chọn ChatGPT, xác nhận, thấy kết quả bài thử, bắt đầu và vào chat', async ({ browser }) => {
  test.setTimeout(240_000)
  mkdirSync(SHOTS, { recursive: true })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctx.newPage()
  await signUp(a, 'Trần Minh Anh', 'admin-ob-goi@anphat.vn')
  await expect(a.getByRole('heading', { name: 'Chào mừng đến với aris' })).toBeVisible()
  await a.getByRole('button', { name: 'Công việc' }).click()
  await a.getByRole('button', { name: '2–10' }).click()
  await a.getByRole('button', { name: 'Tiếp tục' }).click()

  // Bước chọn: gói trước, rồi CLI, rồi khoá API; chưa có ô nhập.
  await expect(a.getByRole('heading', { name: 'Kết nối model' })).toBeVisible()
  await expect(a.getByRole('button', { name: /^Gói dùng khoá riêng/ })).toBeVisible()
  await expect(a.getByRole('button', { name: /^Hãng khác/ })).toBeVisible()
  await expect(a.getByLabel('Khoá API')).toBeHidden()
  await snap(a, '1-chon')

  // Màn tìm.
  await a.getByRole('button', { name: /^Hãng khác/ }).click()
  await expect(a.getByRole('heading', { name: 'Hãng khác' })).toBeVisible()
  await a.getByLabel('Tìm nhà cung cấp').fill('kimi')
  await expect(a.getByRole('button', { name: /^Kimi Code/ })).toBeVisible()
  await a.getByLabel('Tìm nhà cung cấp').fill('')
  await snap(a, '2-tim')

  // Nhập khoá: nút Kết nối và bắt đầu thấy được ở màn điện thoại mà không cuộn.
  await a.getByRole('button', { name: /Kết nối model/ }).click()
  await a.getByRole('button', { name: /^DeepSeek/ }).click()
  await expect(a.getByRole('heading', { name: 'DeepSeek' })).toBeVisible()
  await a.setViewportSize({ width: 390, height: 844 })
  const box = await a.getByRole('button', { name: 'Kết nối và bắt đầu' }).boundingBox()
  expect(box!.y + box!.height).toBeLessThanOrEqual(844)
  await a.setViewportSize({ width: 1440, height: 900 })
  await snap(a, '3-nhap-khoa')

  // CLI chưa ghép máy.
  await a.getByRole('button', { name: /Kết nối model/ }).click()
  await a.getByRole('button', { name: /^Codex/ }).click()
  await expect(a.getByRole('heading', { name: 'Codex' })).toBeVisible()
  await expect(a.getByText('Chưa ghép máy nào')).toBeVisible()
  await expect(a.getByRole('link', { name: 'Tải app aris' })).toBeVisible()
  await snap(a, '6-cli-chua-ghep')

  // Gói ChatGPT: giữ trạng thái chờ để chụp khối mã; máy chủ giả tự xác nhận nên bỏ giữ là sang bước chọn model.
  const hold = '**/rpc/models/planPoll'
  await a.route(hold, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ json: { state: 'pending', message: null, planLabel: null, models: [], existing: null } }) }))
  await a.getByRole('button', { name: /Kết nối model/ }).click()
  await a.getByRole('button', { name: /^ChatGPT/ }).click()
  await expect(a.getByText('Đang chờ bạn xác nhận')).toBeVisible({ timeout: 20_000 })
  await snap(a, '4-nhap-goi')
  await a.unroute(hold)
  await expect(a.getByRole('heading', { name: 'ChatGPT Plus' })).toBeVisible({ timeout: 20_000 })
  await a.getByRole('radio', { name: /Cho cả công ty/ }).check()
  await a.getByRole('button', { name: /^Thêm \d model/ }).click()

  // Kết quả: bài thử đã chạy lúc kết nối, model đầu tiên dùng được công cụ được chọn sẵn.
  await expect(a.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await expect(a.getByText('Dùng được công cụ').first()).toBeVisible({ timeout: 60_000 })
  await expect(a.getByRole('radio', { checked: true })).toHaveCount(1)
  await snap(a, '5-ket-qua')
  await a.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(a.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  await ctx.close()
})
