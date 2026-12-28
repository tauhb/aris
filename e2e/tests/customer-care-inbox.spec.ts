import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// GĐ 6D1 Chăm sóc khách, bản vẽ docs/design/cham-soc-khach. Telegram giả và kịch bản lượt khách ở global-setup.ts.
const TG = () => process.env.ARIS_E2E_TG_URL!
const TOKEN = () => process.env.ARIS_E2E_TG_TOKEN!
const ctl = async (op: string, body: unknown = {}) => (await fetch(`${TG()}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const sentTexts = async () => ((await ctl('sent')) as Array<{ chatId: string; text?: string }>)
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
const SHOTS = process.env.CHANNEL_SHOTS
async function shots(p: Page, name: string) {
  if (!SHOTS) return
  const back = p.viewportSize() ?? { width: 1440, height: 900 }
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(300)
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme); await p.waitForTimeout(200)
      await p.screenshot({ path: `${SHOTS}/${name}-${w}-${theme === 'light' ? 'sang' : 'toi'}.png` })
    }
  }
  await p.setViewportSize(back); await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
}

test('nối Telegram, bot trả lời khách, chuyển người, tiếp quản, người lạ, nháp, gửi lại, nhóm', async ({ page }) => {
  test.setTimeout(240_000)
  await signUp(page, 'Lan', 'lan@anphat-kenh.vn')
  await onboard(page)

  // Nối kênh: token đi một chiều, không có trong trang.
  await settings(page, 'channels')
  await expect(page.getByRole('heading', { name: 'Kênh' })).toBeVisible()
  await page.getByRole('button', { name: 'Nối kênh' }).click()
  await page.getByRole('menuitem', { name: /Telegram/ }).click()
  const dlg = page.getByRole('dialog', { name: 'Nối Telegram' })
  await dlg.getByLabel('Token từ BotFather').fill(TOKEN())
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  await expect(page.getByRole('heading', { name: 'Shop An Phát' })).toBeVisible()
  expect(await page.content()).not.toContain(TOKEN())
  await shots(page, 'chi-tiet-kenh')
  // Kênh mới làm việc 08:00–21:00: đặt "Cả ngày" để câu chuyển người không đổi theo giờ chạy bài.
  const hoursLine = page.locator('button.ch-line', { hasText: 'Giờ làm việc' })
  await hoursLine.click()
  const hoursDlg = page.getByRole('dialog', { name: 'Giờ làm việc' })
  await hoursDlg.getByRole('switch', { name: 'Cả ngày' }).check()
  await hoursDlg.getByRole('button', { name: 'Lưu' }).click()
  await expect(hoursDlg).toHaveCount(0)
  await expect(hoursLine.locator('.care-val')).toHaveText('Cả ngày')
  await page.getByRole('button', { name: 'Quay lại' }).click()
  await expect(page.locator('.ch-row').getByText('Đã nối')).toBeVisible()
  await shots(page, 'kenh')

  // Khách nhắn riêng: gom 5 giây rồi bot trả lời qua Telegram.
  await ctl('dm', { chatId: 501, name: 'Chị Hạnh', text: 'Cho chị hỏi giá bàn gỗ' })
  await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === '501' && s.text === 'Dạ bàn gỗ sồi giá 4.500.000đ ạ.'), { timeout: 30_000 }).toBe(true)

  // Cụm từ chuyển người: câu cố định, hội thoại vào Cần người.
  await ctl('dm', { chatId: 501, name: 'Chị Hạnh', text: 'cho chị gặp nhân viên' })
  await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === '501' && s.text === 'Mình đã chuyển cho nhân viên, bạn chờ chút nhé.'), { timeout: 15_000 }).toBe(true)
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await page.getByRole('link', { name: /Hội thoại khách/ }).click()
  // GĐ 7A: trên máy tính tiêu đề chỉ cho trình đọc màn hình (visually-hidden), danh sách khách là thứ nhìn thấy.
  await expect(page.getByRole('heading', { name: 'Hội thoại khách' })).toBeAttached()
  await expect(page.locator('.ib-list')).toBeVisible()
  await expect(page.getByRole('tab', { name: /Cần người/ })).toHaveAttribute('aria-selected', 'true')
  await page.locator('.ib-row', { hasText: 'Chị Hạnh' }).click()
  await expect(page.getByText('Dạ bàn gỗ sồi giá 4.500.000đ ạ.')).toBeVisible()
  // Cột thông tin khách ẩn tới khi bấm tên khách ở đầu khung chat.
  await expect(page.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeHidden()
  await page.locator('.ib-conv-name').click()
  await expect(page.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeVisible()
  await shots(page, 'hop-thu')

  // Trả lời thay bot: tin người trực đi Telegram, hội thoại tiếp quản.
  await page.getByPlaceholder('Trả lời thay bot').fill('Dạ em Lan đây, chị cần đổi mẫu nào ạ?')
  await page.getByRole('button', { name: 'Gửi', exact: true }).click()
  await expect.poll(async () => (await sentTexts()).some((s) => s.text === 'Dạ em Lan đây, chị cần đổi mẫu nào ạ?'), { timeout: 15_000 }).toBe(true)
  await expect(page.getByRole('button', { name: 'Trả cho bot' })).toBeVisible()
  await page.getByRole('button', { name: 'Trả cho bot' }).click()

  // Người lạ khi tắt "Tự trả lời người lạ": vào Ai đang nhắn tới; Cho bot trả lời thì bot trả lời.
  await settings(page, 'channels')
  await page.locator('.ch-row', { hasText: 'Shop An Phát' }).click()
  await page.getByRole('switch', { name: 'Tự trả lời người lạ' }).click()
  await expect(page.getByRole('switch', { name: 'Tự trả lời người lạ' })).not.toBeChecked()
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await ctl('dm', { chatId: 502, name: 'Ngọc Ánh', text: 'Shop ơi' })
  await page.getByRole('link', { name: /Hội thoại khách/ }).click()
  await page.getByRole('tab', { name: /Ai đang nhắn tới/ }).click()
  await page.locator('.ib-row', { hasText: 'Ngọc Ánh' }).click()
  await page.getByRole('button', { name: 'Chọn bot' }).click()
  await shots(page, 'ai-dang-nhan')
  await page.getByRole('button', { name: 'Cho bot trả lời' }).click()
  await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === '502' && s.text === 'Dạ shop chào bạn, bạn cần tư vấn gì ạ?'), { timeout: 30_000 }).toBe(true)

  // Duyệt trước khi gửi: nháp hiện trong hộp thư, bấm Gửi mới đi. Tin lỗi vĩnh viễn hiện Gửi lại.
  await settings(page, 'channels')
  await page.locator('.ch-row', { hasText: 'Shop An Phát' }).click()
  await page.getByRole('switch', { name: 'Duyệt trước khi gửi' }).click()
  // Chờ máy chủ lưu xong từng công tắc rồi mới bấm tiếp.
  await expect(page.getByRole('switch', { name: 'Duyệt trước khi gửi' })).toBeChecked()
  await page.getByRole('switch', { name: 'Tự trả lời người lạ' }).click()
  await expect(page.getByRole('switch', { name: 'Tự trả lời người lạ' })).toBeChecked()
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await ctl('dm', { chatId: 503, name: 'Anh Quân', text: 'Cho hỏi giá sỉ' })
  await page.getByRole('tab', { name: /Tất cả/ }).click()
  await page.locator('.ib-row', { hasText: 'Anh Quân' }).click()
  await expect(page.getByText('Nháp chờ duyệt')).toBeVisible({ timeout: 30_000 })
  await shots(page, 'hop-thu-nhap')
  expect((await sentTexts()).some((s) => s.chatId === '503')).toBe(false)
  await ctl('fail', { status: 403, description: 'Forbidden: bot was blocked by the user' })
  await page.locator('.ib-draft-acts').getByRole('button', { name: 'Gửi' }).click()
  await expect(page.getByRole('button', { name: 'Gửi lại' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Gửi lại' }).click()
  await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === '503' && s.text === 'Dạ giá sỉ từ 10 bộ giảm 8% ạ.'), { timeout: 15_000 }).toBe(true)

  // Nhóm: chờ duyệt, duyệt, chỉ trả lời khi được nhắc (tắt Duyệt trước khi gửi để câu trả lời đi thẳng).
  await settings(page, 'channels')
  await page.locator('.ch-row', { hasText: 'Shop An Phát' }).click()
  await page.getByRole('switch', { name: 'Duyệt trước khi gửi' }).click()
  await expect(page.getByRole('switch', { name: 'Duyệt trước khi gửi' })).not.toBeChecked()
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await page.getByRole('link', { name: /Hội thoại khách/ }).click()
  await ctl('add', { chatId: -900, title: 'Đại lý miền Nam' })
  await page.getByRole('tab', { name: /Nhóm chờ duyệt/ }).click()
  await page.locator('.ib-row', { hasText: 'Đại lý miền Nam' }).click()
  await page.getByRole('button', { name: 'Chọn bot' }).click()
  await page.getByRole('button', { name: 'Duyệt', exact: true }).click()
  await ctl('group', { chatId: -900, title: 'Đại lý miền Nam', fromId: 77, name: 'Quân', text: 'mọi người ơi nhóm hỏi giá', mention: false })
  await ctl('group', { chatId: -900, title: 'Đại lý miền Nam', fromId: 77, name: 'Quân', text: 'nhóm hỏi giá đại lý', mention: true })
  await expect.poll(async () => (await sentTexts()).filter((s) => s.chatId === '-900').length, { timeout: 30_000 }).toBe(1)

  // Điện thoại: danh sách và hội thoại là hai màn.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/app/inbox')
  await page.getByRole('tab', { name: /Tất cả/ }).click()
  await shots(page, 'dt-hop-thu')
  await page.locator('.ib-row', { hasText: 'Chị Hạnh' }).click()
  await expect(page.getByRole('button', { name: 'Quay lại' })).toBeVisible()
  await shots(page, 'dt-hoi-thoai')
})
