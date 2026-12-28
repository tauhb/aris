import { expect, test, type Page } from '@playwright/test'
import { inviteMember, MOCK, onboard, signUp } from './helpers.ts'

const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
const shot = (name: string) => `${import.meta.dirname}/../../docs/design/provider-ca-nhan/${name}.png`

test('provider công ty và cá nhân: admin thêm cho công ty, thành viên thêm riêng, công tắc, chặn địa chỉ nội bộ', async ({ browser }) => {
  test.setTimeout(300_000)
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctxA.newPage()
  await signUp(a, 'Trần Minh Anh', 'admin-pv@anphat.vn')
  await onboard(a)

  await inviteMember(a, 'ha-pv@anphat.vn')

  // Thành viên mới: công ty đã có model, chọn luôn, không nhập khoá.
  const ctxH = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const h = await ctxH.newPage()
  await signUp(h, 'Lê Thu Hà', 'ha-pv@anphat.vn')
  await h.getByRole('button', { name: 'Công việc' }).click()
  await h.getByRole('button', { name: '2–10' }).click()
  await h.getByRole('button', { name: 'Tiếp tục' }).click()
  await expect(h.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await h.screenshot({ path: shot('onboarding') })
  await h.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(h.getByLabel('Tin nhắn', { exact: true })).toBeVisible()

  // Thành viên thêm nhà cung cấp riêng; không thấy URL của công ty.
  await settings(h, 'models')
  await expect(h.getByText('Do công ty cung cấp')).toBeVisible()
  await expect(h.getByText(MOCK())).toBeHidden()
  await h.getByRole('button', { name: 'Thêm nhà cung cấp' }).click()
  await expect(h.getByRole('heading', { name: 'Thêm nhà cung cấp của bạn' })).toBeVisible()
  await h.getByRole('button', { name: /^Server tương thích OpenAI/ }).click()
  await h.getByLabel('Tên hiển thị').fill('Khoá của Hà')
  await h.getByLabel('URL').fill('http://169.254.169.254/latest')
  await h.getByLabel('Khoá API').fill('sk-ha')
  await h.getByRole('button', { name: 'Kiểm tra' }).click()
  await expect(h.getByRole('alert')).toContainText('Địa chỉ này không được phép')
  await h.screenshot({ path: shot('chan-url') })
  await h.getByLabel('URL').fill(MOCK())
  await h.getByLabel('Tên model').fill('mock-a')
  await h.getByRole('button', { name: /Thêm/ }).last().click()
  await expect(h.getByText('Khoá của Hà')).toBeVisible()
  await h.screenshot({ path: shot('thanh-vien') })

  // Đổi Aris sang model riêng rồi gửi được tin.
  await h.goto('/')
  await h.getByRole('button', { name: /^Model:/ }).click()
  await expect(h.getByText('Của bạn', { exact: true })).toBeVisible()
  await h.getByRole('option', { name: 'mock-a' }).last().click()
  await h.getByLabel('Tin nhắn', { exact: true }).fill('chào riêng')
  await h.keyboard.press('Enter')
  await expect(h.locator('.transcript').getByText('OK: chào riêng')).toBeVisible()

  // Admin thấy tên, không thấy URL; tắt phải xác nhận.
  await settings(a, 'models')
  await expect(a.getByText('Lê Thu Hà · Khoá của Hà')).toBeVisible()
  await a.screenshot({ path: shot('admin') })
  await a.getByRole('switch', { name: 'Cho phép thành viên thêm nhà cung cấp riêng' }).click()
  await expect(a.getByRole('alertdialog')).toContainText('1 nhà cung cấp của 1 người')
  await a.screenshot({ path: shot('tat-xac-nhan') })
  await a.getByRole('alertdialog').getByRole('button', { name: 'Tắt' }).click()
  await expect(a.getByRole('alertdialog')).toBeHidden()

  // Thành viên: thẻ báo đã tắt, chat báo rõ, không thêm được nữa.
  await settings(h, 'models')
  await expect(h.locator('.models-view').getByText('Công ty đã tắt nhà cung cấp riêng.')).toBeVisible()
  await expect(h.getByRole('button', { name: 'Thêm nhà cung cấp' })).toBeHidden()
  await h.screenshot({ path: shot('thanh-vien-tat') })
  await h.getByRole('button', { name: 'Đổi model' }).click()
  await expect(h.getByText('chưa trả lời được')).toBeVisible()
  await h.screenshot({ path: shot('chat-tat') })

  await h.setViewportSize({ width: 390, height: 844 })
  await settings(h, 'models')
  await expect(h.locator('.models-view').getByText('Công ty đã tắt nhà cung cấp riêng.')).toBeVisible()
  await h.screenshot({ path: shot('dien-thoai') })
  await h.setViewportSize({ width: 1440, height: 900 })

  // Bật lại: chạy tiếp, không nhập lại khoá.
  await a.getByRole('switch', { name: 'Cho phép thành viên thêm nhà cung cấp riêng' }).click()
  await h.goto('/')
  await h.getByLabel('Tin nhắn', { exact: true }).fill('chào lại')
  await h.keyboard.press('Enter')
  await expect(h.locator('.transcript').getByText('OK: chào lại')).toBeVisible()

  await ctxA.close(); await ctxH.close()
})
