import { expect, test, type Page } from '@playwright/test'
import { inviteMember, onboard, signUp } from './helpers.ts'

const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
const shot = (name: string) => `${import.meta.dirname}/../../docs/design/goi-chatgpt/${name}.png`

test('gói ChatGPT: admin kết nối cho cả công ty, thành viên thấy nhãn và bot trả lời qua gói', async ({ browser }) => {
  test.setTimeout(300_000)
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctxA.newPage()
  await signUp(a, 'Trần Minh Anh', 'admin-goi@anphat.vn')
  await onboard(a)

  await settings(a, 'models')
  await a.getByRole('button', { name: 'Thêm nhà cung cấp' }).click()
  await expect(a.getByText('Gói dịch vụ')).toBeVisible()
  await a.screenshot({ path: shot('app-1-danh-sach') })
  await a.getByRole('button', { name: /^ChatGPT/ }).click()

  await expect(a.getByRole('heading', { name: 'ChatGPT Plus' })).toBeVisible()
  const add = a.getByRole('button', { name: 'Thêm 2 model' })
  await expect(add).toBeDisabled()
  await a.screenshot({ path: shot('app-2-chon-model') })
  await a.getByRole('radio', { name: /Cho cả công ty/ }).check()
  await expect(add).toBeEnabled()
  await add.click()
  const label = 'Dùng gói ChatGPT của Trần Minh Anh'
  await expect(a.getByText(label)).toBeVisible()
  await a.screenshot({ path: shot('app-3-the-goi') })

  await inviteMember(a, 'ha-goi@anphat.vn')

  const ctxH = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const h = await ctxH.newPage()
  await signUp(h, 'Lê Thu Hà', 'ha-goi@anphat.vn')
  await h.getByRole('button', { name: 'Công việc' }).click()
  await h.getByRole('button', { name: '2–10' }).click()
  await h.getByRole('button', { name: 'Tiếp tục' }).click()
  await h.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(h.getByLabel('Tin nhắn', { exact: true })).toBeVisible()

  // Bộ chọn model có nhãn; chọn model theo gói rồi gửi tin đi hết đường: runner, gateway, OpenAI giả.
  await h.getByRole('button', { name: /^Model:/ }).click()
  await expect(h.getByRole('option', { name: /gpt-6.1-sol/ })).toContainText(label)
  await h.screenshot({ path: shot('app-4-bo-chon') })
  await h.getByRole('option', { name: /gpt-6.1-sol/ }).click()
  await h.getByLabel('Tin nhắn', { exact: true }).fill('chào gói')
  await h.keyboard.press('Enter')
  await expect(h.locator('.transcript').getByText('OK: chào gói')).toBeVisible({ timeout: 60_000 })

  // Thẻ gói có hạn mức đọc từ phản hồi; thành viên không thấy URL.
  await settings(h, 'models')
  await expect(h.getByText(label)).toBeVisible()
  await h.getByRole('button', { name: /^Mở ChatGPT/ }).click()
  await expect(h.getByText('5 giờ: đã dùng 2%')).toBeVisible()
  await expect(h.getByText(/chatgpt\.com|127\.0\.0\.1/)).toBeHidden()
  await h.screenshot({ path: shot('app-5-thanh-vien') })
})
