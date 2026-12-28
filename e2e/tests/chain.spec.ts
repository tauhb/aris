import { expect, test, type Page } from '@playwright/test'
import { MOCK, onboard, setTheme, signUp } from './helpers.ts'

const shot = (name: string) => `${import.meta.dirname}/../../docs/design/chuoi-model/${name}.png`
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)

/** Chụp một màn ở cả giao diện sáng và tối. Màn cài đặt phủ lên thanh bên nên không bấm được nút đổi giao diện: đặt bằng bộ nhớ trình duyệt rồi tải lại. */
async function bothThemes(p: Page, name: string, size: string, o: { reload?: () => Promise<void>; open?: () => Promise<void>; close?: () => Promise<void> } = {}) {
  for (const [theme, value] of [['sang', 'light'], ['toi', 'dark']] as const) {
    if (o.reload) { await p.evaluate((v) => localStorage.setItem('aris.theme', v), value); await p.reload(); await o.reload() }
    else await setTheme(p, value)
    // Đổi giao diện có chuyển màu; chờ xong mới chụp. Menu đóng khi bấm ra ngoài nên mở sau khi đổi.
    await p.waitForTimeout(500)
    await o.open?.()
    await p.screenshot({ path: shot(`${name}-${theme}-${size}`) })
    await o.close?.()
  }
}

const send = async (p: Page, text: string) => {
  await p.getByLabel('Tin nhắn', { exact: true }).fill(text)
  await p.keyboard.press('Enter')
}

test('chuỗi model: thêm model dự phòng, model đầu lỗi thì chạy bằng model sau', async ({ browser }) => {
  test.setTimeout(300_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Trần Minh Anh', 'admin-chain@anphat.vn')
  await onboard(p)

  // Nhà cung cấp thứ hai có mock-b, để chuỗi gồm hai nhà cung cấp.
  await settings(p, 'models')
  await p.getByRole('button', { name: 'Thêm nhà cung cấp' }).click()
  await p.getByRole('button', { name: /^Server tương thích OpenAI/ }).click()
  await p.getByLabel('Tên hiển thị').fill('Nhà cung cấp B')
  await p.getByLabel('URL').fill(MOCK())
  await p.getByLabel('Tên model').fill('mock-b')
  await p.getByLabel('Khoá API').fill('sk-e2e-b')
  await p.getByRole('radio', { name: /Cho cả công ty/ }).check()
  await p.getByRole('button', { name: /Thêm/ }).last().click()
  await expect(p.getByText('Nhà cung cấp B')).toBeVisible()

  // Ngăn bot: thêm mock-b vào chuỗi.
  await p.goto('/')
  await p.getByRole('button', { name: 'Mở thông tin Aris' }).click()
  await expect(p.getByText('1 / 5')).toBeVisible()
  await p.getByRole('button', { name: 'Thêm model' }).click()
  await p.getByRole('option', { name: 'mock-b' }).click()
  await expect(p.getByText('2 / 5')).toBeVisible()
  await expect(p.locator('.chain-row')).toHaveCount(2)
  await bothThemes(p, 'ngan-bot-model', '1440')

  // Model đầu lỗi 503: chạy bằng model sau, có dòng báo và câu trả lời.
  await send(p, 'hỏng model đầu')
  await expect(p.locator('.ms-line')).toContainText('Đang dùng mock-b vì mock-a không phản hồi.', { timeout: 20_000 })
  await expect(p.locator('.transcript').getByText('OK: hỏng model đầu')).toBeVisible()
  await p.getByRole('button', { name: 'Đóng thông tin Aris' }).click()
  await bothThemes(p, 'chat-dong-chuyen-model', '1440')

  // Bộ chọn model theo chuỗi.
  await bothThemes(p, 'bo-chon-model', '1440', {
    open: async () => { await p.getByRole('button', { name: /^Model:/ }).click(); await expect(p.getByText('Chuỗi của Aris, theo thứ tự')).toBeVisible() },
    close: () => p.keyboard.press('Escape'),
  })

  // Màn Models: mock-b là dự phòng của một bot.
  await settings(p, 'models')
  await p.getByRole('button', { name: /^Mở Nhà cung cấp B/ }).click()
  await expect(p.getByText('Dự phòng cho 1 bot')).toBeVisible()
  await bothThemes(p, 'man-models', '1440', { reload: async () => { await p.getByRole('button', { name: /^Mở Nhà cung cấp B/ }).click(); await expect(p.getByText('Dự phòng cho 1 bot')).toBeVisible() } })

  // Cả chuỗi lỗi: thẻ hết chuỗi, nút sửa danh sách đưa về ngăn bot.
  await p.goto('/')
  await send(p, 'hỏng cả chuỗi')
  await expect(p.getByRole('alert').filter({ hasText: 'chưa trả lời được' })).toBeVisible()
  await bothThemes(p, 'the-het-chuoi', '1440')
  await p.getByRole('button', { name: 'Sửa danh sách model' }).click()
  await expect(p.locator('.chain-row')).toHaveCount(2)
  await bothThemes(p, 'ngan-bot-model-sau-loi', '1440')

  // Điện thoại: nút đổi giao diện nằm trong thanh bên đang ẩn, nên đặt giao diện bằng bộ nhớ trình duyệt rồi tải lại.
  await p.setViewportSize({ width: 390, height: 844 })
  for (const theme of ['sang', 'toi'] as const) {
    await p.evaluate((t) => localStorage.setItem('aris.theme', t), theme === 'sang' ? 'light' : 'dark')
    await p.goto('/')
    // GĐ 7A: điện thoại mở '/' là màn danh sách (thanh dưới), chọn Aris để vào chat.
    await p.locator('.bot-row', { hasText: 'Aris' }).first().click()
    await p.getByRole('button', { name: 'Mở thông tin Aris' }).click()
    await expect(p.locator('.chain-row')).toHaveCount(2)
    await p.waitForTimeout(500)
    await p.screenshot({ path: shot(`ngan-bot-model-${theme}-390`) })
  }
  await ctx.close()
})
