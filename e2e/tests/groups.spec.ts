import { expect, type Locator, type Page, test } from '@playwright/test'
import { onboard, setTheme, signUp } from './helpers.ts'

// Kịch bản model giả của các bot nằm ở scriptGroup trong global-setup.ts.
const SHOTS = `${import.meta.dirname}/../shots`
const GROUP = 'Chốt sổ tháng 10'

/** Chụp ở giao diện sáng; `dark` thì chụp thêm bản tối (đặt thẳng data-theme như multi-cli.spec.ts) rồi trả về sáng. */
async function shot(p: Page, name: string, dark = false) {
  // Nút và nền có chuyển màu (vd. Tạo nhóm vừa bật): chờ xong mới chụp.
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
  if (!dark) return
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(400)
  await p.screenshot({ path: `${SHOTS}/${name}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(400)
}

async function newBot(p: Page, name: string) {
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Bot mới' }).click()
  await p.getByLabel('Tên bot').fill(name)
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
  // Bot mới chưa có model: chọn model giả đã kết nối lúc onboard, không thì bot không nhận việc trong nhóm.
  await p.getByRole('button', { name: 'Chọn model' }).click()
  await p.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(p.getByRole('button', { name: /^Model: / })).toBeVisible()
}

/** Đổi Model phụ ở /admin và chờ lưu xong (select theo giá trị máy chủ, bị disabled khi đang lưu). */
async function setHelperModel(p: Page, label: 'mock-a' | 'Theo model của bot') {
  await p.goto('/admin')
  const helper = p.getByRole('region', { name: 'Model phụ' })
  await expect(helper).toBeVisible()
  const sel = helper.getByRole('combobox')
  await expect(sel.locator('option', { hasText: label })).toHaveCount(1)
  await sel.selectOption({ label })
  await expect(sel).toHaveValue(label === 'mock-a' ? /mock-a$/ : '')
  await expect(sel).toBeEnabled()
}

/** Dòng tin bot có chữ `text`; tác giả nằm ở đầu cụm trong cùng dòng. */
const botRow = (chat: Locator, text: string) => chat.locator('.msg-row.bot', { hasText: text })

test('nhóm chat: tạo nhóm, nhắc bot, dừng từng bot, cài đặt, xác nhận 4 bot, gỡ bot, lưu trữ', async ({ browser }) => {
  test.setTimeout(360_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()

  // 1. Đăng nhập, tạo bốn bot có model giả (Bin để thêm vào nhóm ở bước 7).
  await signUp(p, 'Nguyễn Thu Trang', 'nhom@anphat.vn')
  await onboard(p)
  await setTheme(p, 'light')
  for (const name of ['Tín', 'Hà', 'Mai', 'Bin']) await newBot(p, name)

  // 2. Nút + → Nhóm mới: tên, chọn ba bot (bot đầu là bot chính), Tạo nhóm.
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Nhóm mới' }).click()
  const dlg = p.getByRole('dialog', { name: 'Nhóm mới' })
  await dlg.getByLabel('Tên nhóm').fill(GROUP)
  for (const name of ['Tín', 'Hà', 'Mai']) await dlg.getByRole('checkbox', { name, exact: true }).check()
  await expect(dlg.locator('.ng-pick', { hasText: 'Tín' }).locator('.ng-tag')).toHaveText('Bot chính')
  await shot(p, '4c-new-group-1440', true)
  await dlg.getByRole('button', { name: 'Tạo nhóm' }).click()
  await expect(p).toHaveURL(/\/app\/g\//)
  const groupUrl = p.url()
  await expect(p.getByRole('heading', { level: 1, name: GROUP })).toBeVisible()
  await expect(p.locator('.group-row', { hasText: GROUP })).toBeVisible()

  const chat = p.locator('.transcript')
  const box = p.getByLabel('Tin nhắn', { exact: true })
  const send = async (text: string) => { await box.fill(text); await box.press('Enter') }
  const running = p.getByRole('region', { name: 'Đang làm' })

  // 3. Không nhắc ai: chỉ bot chính Tín trả lời.
  await send('Chào cả nhóm, ai đang rảnh?')
  const hi = botRow(chat, 'Tín đang rảnh')
  await expect(hi).toBeVisible({ timeout: 20_000 })
  await expect(hi.locator('.msg-author')).toHaveText('Tín')
  await expect(running).toHaveCount(0)
  await expect(chat.locator('.msg-row.bot')).toHaveCount(1)

  // 3b. Tín chuyển việc cho Hà: có dải Tín → Hà, Hà trả lời thẳng vào nhóm.
  await send('Tín ơi, nhờ Hà đối chiếu sổ kho giúp chị')
  await expect(chat.locator('.handoff')).toContainText('Tín chuyển việc cho Hà', { timeout: 20_000 })
  const checked = botRow(chat, 'Hà đối chiếu xong')
  await expect(checked).toBeVisible({ timeout: 20_000 })
  await expect(checked.locator('.msg-author')).toHaveText('Hà')
  await expect(running).toHaveCount(0, { timeout: 20_000 })
  await shot(p, '4c-group-page-1440', true)

  // 4. Nhắc hai bot: hai nháp có tên cùng lúc, dải Đang làm có Hà và Mai; hai câu trả lời đúng tác giả.
  // Cần Model phụ để biết cả hai bot đều được nhờ; không có thì lượt may_pass giữ nháp.
  await setHelperModel(p, 'mock-a')
  await p.goto(groupUrl)
  await expect(p.getByRole('heading', { level: 1, name: GROUP })).toBeVisible()
  await send('@Hà @Mai tổng hợp giúp số đơn')
  await expect(chat.locator('.msg.bot.draft')).toHaveCount(2, { timeout: 20_000 })
  await expect(running.getByRole('button', { name: 'Dừng Hà' })).toBeVisible()
  await expect(running.getByRole('button', { name: 'Dừng Mai' })).toBeVisible()
  const drafts = chat.locator('.msg-row.bot', { has: p.locator('.draft') })
  for (const name of ['Hà', 'Mai']) await expect(drafts.filter({ has: p.locator('.msg-author', { hasText: name }) })).toHaveCount(1)
  await expect(drafts.filter({ hasText: 'Mai kiểm phía' })).toHaveCount(1, { timeout: 10_000 })
  await shot(p, '4c-group-1440')
  await expect(botRow(chat, '6 đơn chờ đối soát với kho').locator('.msg-author')).toHaveText('Hà', { timeout: 20_000 })
  await expect(botRow(chat, '6 đơn COD chưa về').locator('.msg-author')).toHaveText('Mai', { timeout: 20_000 })
  await expect(chat.locator('.msg.bot.draft')).toHaveCount(0)
  await expect(running).toHaveCount(0, { timeout: 20_000 })

  // Trả Model phụ về mặc định để bước 6 vẫn kiểm đường dự phòng (bot chính trả lời).
  await setHelperModel(p, 'Theo model của bot')
  await p.goto(groupUrl)
  await expect(p.getByRole('heading', { level: 1, name: GROUP })).toBeVisible()

  // 5. Hà bị giữ lượt; bấm Dừng Hà: lượt dừng, dải Đang làm trống.
  await send('@Hà làm lại')
  await expect(running.getByRole('button', { name: 'Dừng Hà' })).toBeVisible({ timeout: 20_000 })
  await expect(running.getByRole('button', { name: 'Dừng Mai' })).toHaveCount(0)
  await shot(p, '4c-in-progress-1440')
  await running.getByRole('button', { name: 'Dừng Hà' }).click()
  await expect(running).toHaveCount(0, { timeout: 20_000 })
  await expect(chat.getByText('Hà làm lại xong.')).toHaveCount(0)

  // 6. Cài đặt nhóm: đặt Hà làm bot chính; "chào" không nhắc ai thì Hà trả lời.
  await p.getByRole('button', { name: 'Cài đặt nhóm' }).click()
  const gs = p.getByRole('complementary', { name: 'Cài đặt nhóm' })
  await expect(gs.getByRole('listitem', { name: 'Tín' })).toContainText('Bot chính')
  await gs.getByRole('button', { name: 'Tuỳ chọn Hà' }).click()
  await gs.getByRole('menuitem', { name: 'Đặt làm bot chính' }).click()
  await expect(gs.getByRole('listitem', { name: 'Hà' })).toContainText('Bot chính')
  // Ba bot thì @everyone gửi luôn. Tin này gọi nhiều bot nên không bot nào đang giữ lượt nói: "chào" phải tới bot chính.
  await send('@everyone kiểm lại số cuối tháng')
  await expect(p.getByRole('alertdialog', { name: 'Xác nhận gửi' })).toHaveCount(0)
  await expect(chat.locator('.msg.user').last()).toHaveText('@everyone kiểm lại số cuối tháng')
  await expect(chat.getByText('Mai ghi nhận ạ.')).toBeVisible({ timeout: 20_000 })
  await expect(running).toHaveCount(0, { timeout: 20_000 })
  await send('chào')
  const hello = botRow(chat, 'Giờ em là bot chính')
  await expect(hello).toBeVisible({ timeout: 20_000 })
  await expect(hello.locator('.msg-author')).toHaveText('Hà')
  await expect(running).toHaveCount(0, { timeout: 20_000 })

  // 7. Thêm Bin (bốn bot) thì @everyone có thẻ xác nhận.
  await gs.getByRole('button', { name: 'Thêm bot' }).click()
  await gs.getByRole('checkbox', { name: 'Bin', exact: true }).check()
  await gs.getByRole('button', { name: 'Thêm', exact: true }).click()
  await expect(gs.getByRole('listitem', { name: 'Bin' })).toBeVisible()
  await expect(gs.locator('.gs-label')).toContainText('4 bot')
  await shot(p, '4c-group-settings-1440', true)
  await p.getByRole('button', { name: 'Cài đặt nhóm' }).click()
  await expect(gs).toHaveCount(0)

  // Gõ @: gợi ý @everyone và bốn bot, Hà là bot chính.
  await box.fill('@')
  const list = p.getByRole('listbox', { name: 'Nhắc bot' })
  await expect(list.getByRole('option')).toHaveCount(5)
  await expect(list.getByRole('option', { name: /Hà/ })).toContainText('Bot chính')
  await shot(p, '4c-suggestions-1440', true)

  await box.fill('@everyone chốt sổ tháng 10')
  await box.press('Enter')
  const confirm = p.getByRole('alertdialog', { name: 'Xác nhận gửi' })
  await expect(confirm).toContainText('Tin này sẽ đánh thức 4 bot.')
  await shot(p, '4c-confirm-1440', true)
  await confirm.getByRole('button', { name: 'Gửi' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(chat.locator('.msg.user').last()).toHaveText('@everyone chốt sổ tháng 10')
  await expect(chat.getByText('Bin có mặt, đang kiểm.')).toBeVisible({ timeout: 20_000 })
  await expect(running).toHaveCount(0, { timeout: 20_000 })

  // 8. Gỡ Mai: dòng Mai biến khỏi Cài đặt nhóm. Tin cũ của Mai lấy tên từ danh sách thành viên đang có,
  // nên ngay sau khi gỡ (chưa tải lại) đã hiện "Bot đã rời nhóm"; tải lại cũng vậy.
  await p.getByRole('button', { name: 'Cài đặt nhóm' }).click()
  await gs.getByRole('button', { name: 'Tuỳ chọn Mai' }).click()
  await gs.getByRole('menuitem', { name: 'Gỡ khỏi nhóm' }).click()
  await gs.getByRole('button', { name: 'Gỡ', exact: true }).click()
  await expect(gs.getByRole('listitem', { name: 'Mai' })).toHaveCount(0)
  await expect(botRow(chat, '6 đơn COD chưa về').locator('.msg-author')).toHaveText('Bot đã rời nhóm')
  await p.reload()
  await expect(botRow(chat, '6 đơn COD chưa về').locator('.msg-author')).toHaveText('Bot đã rời nhóm', { timeout: 20_000 })

  // 9. Ảnh: điện thoại trang nhóm, cột Cài đặt nhóm ở 1024 và 390 (phải phủ lên như ngăn bot, không bóp khung chat).
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto(groupUrl)
  await expect(p.getByRole('heading', { level: 1, name: GROUP })).toBeVisible()
  await p.waitForTimeout(800)
  await shot(p, '4c-group-390', true)
  await p.getByRole('button', { name: 'Cài đặt nhóm' }).click()
  await expect(gs).toBeVisible()
  await shot(p, '4c-group-settings-390')
  await p.setViewportSize({ width: 1024, height: 768 })
  await p.waitForTimeout(400)
  await expect(gs).toBeVisible()
  await shot(p, '4c-group-settings-1024')
  await p.setViewportSize({ width: 1440, height: 900 })

  // 10. Lưu trữ nhóm: về /app, sidebar không còn nhóm.
  await gs.getByRole('button', { name: 'Lưu trữ nhóm' }).click()
  await gs.getByRole('button', { name: 'Lưu trữ', exact: true }).click()
  await expect(p).not.toHaveURL(/\/app\/g\//)
  await expect(p.locator('.group-row', { hasText: GROUP })).toHaveCount(0)

  // Chat riêng với Tín: bot xin tạo nhóm qua thẻ duyệt; cho phép thì có thẻ "Đã tạo nhóm" và nút Mở nhóm.
  await p.locator('.bot-row', { hasText: 'Tín' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  // Tool tạo nhóm thuộc nhóm tool quản lý bot con: bật công tắc cho Tín trước.
  await p.getByRole('button', { name: 'Mở thông tin Tín' }).click()
  const fleet = p.getByRole('switch', { name: 'Quản lý bot con' })
  await fleet.click()
  await expect(fleet).toBeChecked()
  await p.getByRole('button', { name: 'Đóng thông tin Tín' }).click()
  await send('lập nhóm kế toán')
  const card = p.getByRole('article', { name: /Tín muốn tạo nhóm Kế toán tháng 11/ })
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(card).toContainText('Hà')
  await expect(card).toContainText('Bin')
  await shot(p, '4c-approve-create-1440', true)
  await card.getByRole('button', { name: 'Cho phép một lần' }).click()
  await expect(chat.getByText('Đã tạo nhóm Kế toán tháng 11')).toBeVisible({ timeout: 20_000 })
  await chat.getByRole('button', { name: 'Mở nhóm' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Kế toán tháng 11' })).toBeVisible()
  await expect(p.locator('.group-row', { hasText: 'Kế toán tháng 11' })).toBeVisible()
  await ctx.close()
})
