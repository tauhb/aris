import { expect, type Locator, type Page, test } from '@playwright/test'
import { onboard, setTheme, signUp } from './helpers.ts'

// NC23a Tiện ích chat: menu Thêm (rẽ nhánh, lịch việc, skill), chip gợi ý, thẻ bản nháp, link chia sẻ, ⌘K tìm tin nhắn, hai công tắc admin.
// Kịch bản model giả (bot và Model phụ): scriptTienIchChat ở global-setup.ts. Bản vẽ: docs/design/nc23. Ảnh: e2e/shots/nc23a-*.png.
const SHOTS = `${import.meta.dirname}/../shots`

/** Chụp sáng rồi tối ở cỡ hiện tại; `dark=false` chỉ chụp sáng. Chuột rời khỏi nút vừa bấm, kẻo ảnh có hover. */
async function snap(p: Page, file: string, opts: { dark?: boolean; settle?: number } = {}) {
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(opts.settle ?? 300)
  await p.screenshot({ path: `${SHOTS}/${file}.png` })
  if (opts.dark === false) return
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(350)
  await p.screenshot({ path: `${SHOTS}/${file}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(350)
}

/** Ảnh 1440 rồi 390 (điện thoại), sáng và tối, rồi về 1440. `ready` chạy sau khi đổi cỡ (cuộn, mở lại phần cần thấy). */
async function both(p: Page, name: string, ready?: () => Promise<void>) {
  await snap(p, `nc23a-${name}-1440`)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await ready?.()
  await snap(p, `nc23a-${name}-390`)
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
  await ready?.()
}

async function newBot(p: Page, name: string) {
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Bot mới' }).click()
  await p.getByLabel('Tên bot').fill(name)
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
  await p.getByRole('button', { name: 'Chọn model' }).click()
  await p.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(p.getByRole('button', { name: /^Model: / })).toBeVisible()
}

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

/** Model phụ của công ty = mock-a (khoá công ty của onboarding), như bot-improvement.spec.ts. */
async function setHelperModel(p: Page) {
  await p.goto('/admin')
  const helper = p.getByRole('region', { name: 'Model phụ' })
  await expect(helper).toBeVisible()
  const sel = helper.getByRole('combobox')
  await expect(sel.locator('option', { hasText: 'mock-a' })).toHaveCount(1)
  await sel.selectOption({ label: 'mock-a' })
  await expect(sel).toHaveValue(/mock-a$/)
  return helper
}

const botRow = (p: Page, name: string) => p.locator('.bot-row').filter({ has: p.locator('.name').getByText(name, { exact: true }) })
const chatOf = (p: Page, bot: string) => p.getByRole('region', { name: `Trò chuyện với ${bot}` })
const rowOf = (chat: Locator, text: string) => chat.locator('.msg-row').filter({ hasText: text })
/** Mở menu Thêm của tin: rê chuột vào hàng tin cho thanh thao tác hiện rồi bấm nút Thêm. */
async function openMenu(row: Locator) {
  await row.hover()
  await row.getByRole('button', { name: 'Thêm' }).click()
}

test('tiện ích chat: gợi ý, rẽ nhánh, lịch việc, skill, bản nháp', async ({ browser }) => {
  test.setTimeout(480_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Minh Anh', 'minhanh@tic-nc23a.vn')
  await onboard(p)
  await setTheme(p, 'light')

  // 1. Admin: Model phụ có công tắc "Gợi ý bước tiếp" (mặc định bật); thẻ Chính sách có công tắc chia sẻ (mặc định bật).
  const helper = await setHelperModel(p)
  const suggestSw = helper.getByRole('switch', { name: /Gợi ý bước tiếp/ })
  await expect(suggestSw).toBeChecked()
  await helper.scrollIntoViewIfNeeded()
  await both(p, 'admin-model-phu', async () => { await helper.scrollIntoViewIfNeeded() })
  await p.goto('/admin/plugin-api')
  const policy = p.getByRole('region', { name: 'Chính sách' })
  await expect(policy).toBeVisible()
  await expect(policy.getByRole('switch', { name: /chia sẻ hội thoại bằng link/ })).toBeChecked()
  await policy.scrollIntoViewIfNeeded()
  await both(p, 'admin-chinh-sach', async () => { await policy.scrollIntoViewIfNeeded() })

  // 2. Bot Tín, một câu hỏi: Model phụ giả gợi ý 2 chip dưới tin cuối.
  await p.goto('/app')
  await newBot(p, 'Tín')
  const chat = chatOf(p, 'Tín')
  await send(p, 'TIC-E2E hỏi tồn kho')
  await expect(chat.getByText('Tồn kho hiện còn 120 thùng')).toBeVisible({ timeout: 60_000 })
  const chips = chat.getByRole('group', { name: 'Gợi ý bước tiếp' })
  await expect(chips.getByRole('button')).toHaveCount(2, { timeout: 30_000 })
  await expect(chips.getByRole('button', { name: 'Tóm tắt tồn kho theo kho' })).toBeVisible()
  await both(p, 'chip', async () => { await chips.scrollIntoViewIfNeeded() })

  // 3. Bấm chip = gửi đúng câu đó như người gõ; bot trả lời; chip biến mất khi có tin mới.
  await chips.getByRole('button', { name: 'Tóm tắt tồn kho theo kho' }).click()
  await expect(rowOf(chat, 'Tóm tắt tồn kho theo kho').first()).toBeVisible()
  await expect(chips).toHaveCount(0)
  await expect(chat.getByText('Kho A còn 70 thùng')).toBeVisible({ timeout: 60_000 })
  await expect(chips).toHaveCount(0)

  // 4. Menu Thêm trên tin bot: bốn mục (rẽ nhánh, lịch việc, skill, chép link).
  const first = rowOf(chat, 'Tồn kho hiện còn 120 thùng')
  const firstId = (await first.getAttribute('id'))!.replace(/^msg-/, '')
  await openMenu(first)
  const menu = p.getByRole('menu', { name: 'Thêm' })
  for (const n of ['Rẽ nhánh từ đây', 'Tạo lịch việc từ tin này', 'Lưu thành skill', 'Chép link tới tin']) await expect(menu.getByRole('menuitem', { name: n })).toBeVisible()
  await both(p, 'menu-them')

  // 5. Rẽ nhánh: hộp xác nhận (chữ có giờ của tin), xác nhận → vạch chia có "Xem tin".
  await menu.getByRole('menuitem', { name: 'Rẽ nhánh từ đây' }).click()
  const fork = p.getByRole('dialog', { name: /^Rẽ nhánh từ câu trả lời lúc \d{2}:\d{2}\?$/ })
  await expect(fork).toBeVisible()
  await both(p, 'hop-re-nhanh')
  await fork.getByRole('button', { name: 'Rẽ nhánh', exact: true }).click()
  await expect(fork).toBeHidden({ timeout: 30_000 })
  const divider = chat.getByRole('separator', { name: 'Phiên mới' })
  await expect(divider).toContainText('rẽ nhánh từ câu trả lời lúc')
  await expect(divider.getByRole('button', { name: 'Xem tin' })).toBeVisible()
  await divider.scrollIntoViewIfNeeded()
  await both(p, 'vach-re-nhanh', async () => { await divider.scrollIntoViewIfNeeded() })

  // 6. "Xem tin" cuộn về tin gốc và nháy viền (lớp msg-flash 2 giây).
  await divider.getByRole('button', { name: 'Xem tin' }).click()
  await expect(p).toHaveURL(new RegExp(`#msg-${firstId}$`))
  await expect(first).toHaveClass(/msg-flash/)
  await snap(p, 'nc23a-tin-nhay-vien-1440', { settle: 0 })

  // 7. Bot trong phiên rẽ nhánh nhớ tới mốc nhưng không thấy tin sau mốc.
  await send(p, 'TIC-E2E nhắc lại câu trước')
  await expect(chat.getByText('NHỚ: mình đang nói về tồn kho 120 thùng.')).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByText(/^LẪN/)).toHaveCount(0)

  // 8. Tạo lịch việc từ tin: mở trang Lịch việc với trình sửa có sẵn chỉ dẫn, chưa chọn "Chạy khi".
  await openMenu(rowOf(chat, 'TIC-E2E hỏi tồn kho').first())
  await p.getByRole('menuitem', { name: 'Tạo lịch việc từ tin này' }).click()
  await expect(p).toHaveURL(/\/app\/routines/)
  const rt = p.getByRole('dialog').filter({ has: p.getByLabel('Tín sẽ làm gì') })
  await expect(rt.getByLabel('Tín sẽ làm gì')).toHaveValue('TIC-E2E hỏi tồn kho')
  await expect(rt.getByLabel('Tên')).toHaveValue('TIC-E2E hỏi tồn kho')
  await expect(rt.getByText('Chọn khi nào chạy để lưu.')).toBeVisible()
  await expect(rt.getByRole('button', { name: 'Lưu', exact: true })).toBeDisabled()
  await both(p, 'lich-viec-tu-tin')
  await rt.getByRole('button', { name: 'Đóng' }).click()

  // 8b. Bấm trên tin bot: chỉ dẫn lấy từ câu hỏi của người dẫn tới tin đó.
  await p.goto('/app')
  await botRow(p, 'Tín').click()
  await expect(p.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  await openMenu(rowOf(chat, 'Tồn kho hiện còn 120 thùng'))
  await p.getByRole('menuitem', { name: 'Tạo lịch việc từ tin này' }).click()
  await expect(p).toHaveURL(/\/app\/routines/)
  const rtBot = p.getByRole('dialog').filter({ has: p.getByLabel('Tín sẽ làm gì') })
  await expect(rtBot.getByLabel('Tín sẽ làm gì')).toHaveValue('TIC-E2E hỏi tồn kho')
  await rtBot.getByRole('button', { name: 'Đóng' }).click()

  // 9. Lưu thành skill: Model phụ giả soạn nháp, mở form Skill mới có sẵn tên, mô tả, nội dung.
  await p.goto('/app')
  await botRow(p, 'Tín').click()
  await expect(p.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  await openMenu(rowOf(chat, 'Tồn kho hiện còn 120 thùng'))
  await p.getByRole('menuitem', { name: 'Lưu thành skill' }).click()
  await expect(p).toHaveURL(/\/app\/skills\/mine/, { timeout: 60_000 })
  const ske = p.getByRole('region', { name: 'Skill mới' })
  await expect(ske.getByLabel('Tên')).toHaveValue('bao-cao-ton-kho')
  await expect(ske.getByLabel('Nội dung')).toHaveValue(/Lấy số tồn kho hiện tại/)
  await expect(ske.getByText('Gán cho bot Tín.', { exact: false })).toBeVisible()
  await both(p, 'skill-tu-tin')

  // 10. Bản nháp: bot gọi draft_variants → thẻ 3 bản; sửa bản 2; Dùng bản 2 → tin người "Dùng bản 2 (Thân mật):" + bot làm tiếp.
  await p.goto('/app')
  await botRow(p, 'Tín').click()
  await expect(p.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  await send(p, 'TIC-E2E soạn email nhắc công nợ')
  const card = chat.getByRole('region', { name: 'Bản nháp: Nhắc công nợ tháng 11' })
  await expect(card).toBeVisible({ timeout: 60_000 })
  await expect(card.getByRole('tab')).toHaveCount(3)
  await expect(card.getByText('Gửi tới ketoan@hoaphat.vn')).toBeVisible()
  await expect(card.getByRole('tab', { name: '1 · Lịch sự' })).toHaveAttribute('aria-selected', 'true')
  await card.scrollIntoViewIfNeeded()
  await both(p, 'the-ban-nhap', async () => { await card.scrollIntoViewIfNeeded() })

  await card.getByRole('tab', { name: '2 · Thân mật' }).click()
  await expect(card.getByText('Chào chị,')).toBeVisible()
  await card.getByRole('button', { name: 'Sửa' }).click()
  // Email: ô đầu là tiêu đề thư, nhận focus khi mở sửa.
  await expect(card.getByLabel('Tiêu đề thư')).toBeFocused()
  const body = card.getByLabel('Nội dung bản 2')
  await body.fill('Chào chị,\n\nEm nhắc nhẹ công nợ tháng 11 là 45.000.000đ, chị chuyển giúp em trước ngày 20 nhé.\n\nCảm ơn chị.')
  await both(p, 'the-ban-nhap-dang-sua', async () => { await card.scrollIntoViewIfNeeded() })
  await card.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(card.getByRole('tab', { name: /2 · Thân mật/ })).toContainText('đã sửa')
  await expect(card.getByText('trước ngày 20 nhé')).toBeVisible()

  await card.getByRole('button', { name: 'Dùng bản này' }).click()
  await expect(rowOf(chat, 'Dùng bản 2 (Thân mật):').first()).toBeVisible()
  await expect(chat.getByText('Em sẽ dùng bản 2')).toBeVisible({ timeout: 60_000 })
  await expect(card.getByText('Đã chọn bản 2 · Thân mật')).toBeVisible()
  await expect(card.getByRole('button', { name: 'Sửa' })).toHaveCount(0)
  await card.scrollIntoViewIfNeeded()
  await both(p, 'the-ban-nhap-da-chon', async () => { await card.scrollIntoViewIfNeeded() })
  await ctx.close()
})

test('tiện ích chat: link chia sẻ (mở không cookie, thu hồi), ⌘K tìm tin nhắn, công tắc admin', async ({ browser }) => {
  test.setTimeout(420_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Lan', 'lan@tic-nc23a.vn')
  await onboard(p)
  await setTheme(p, 'light')
  await newBot(p, 'Hà')
  const chat = chatOf(p, 'Hà')
  await send(p, 'TIC-E2E tìm lại mã đơn DH-7781')
  await expect(chat.getByText('Đơn DH-7781 của khách Hòa Phát đã giao hôm qua.')).toBeVisible({ timeout: 60_000 })

  // 1. Hộp Chia sẻ: xem trước phạm vi, tạo link, chép.
  await p.getByRole('button', { name: 'Chia sẻ', exact: true }).click()
  const dlg = p.getByRole('dialog', { name: 'Chia sẻ hội thoại' })
  await expect(dlg).toBeVisible()
  await expect(dlg.getByText(/2 tin/).first()).toBeVisible()
  await both(p, 'hop-chia-se')
  await dlg.getByRole('button', { name: 'Tạo link' }).click()
  const url = await dlg.getByLabel('Link chia sẻ').inputValue()
  expect(new URL(url).pathname).toMatch(/^\/share\/[A-Za-z0-9_-]{16,64}$/)
  await both(p, 'hop-chia-se-co-link')

  // 2. Mở link ở context mới, không cookie: thấy tin, không có ô nhập, tên người chia sẻ không hiện.
  const pubCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
  const pub = await pubCtx.newPage()
  await pub.goto(new URL(url).pathname)
  await expect(pub.getByRole('heading', { level: 1, name: 'Hội thoại với Hà' })).toBeVisible()
  await expect(pub.getByText('TIC-E2E tìm lại mã đơn DH-7781')).toBeVisible()
  await expect(pub.getByText('Đơn DH-7781 của khách Hòa Phát đã giao hôm qua.')).toBeVisible()
  await expect(pub.getByLabel('Tin nhắn', { exact: true })).toHaveCount(0)
  // Không lộ người chia sẻ: chữ hiện ra không có tên, và cả HTML của trang không có email.
  await expect(pub.locator('body')).not.toContainText(/\bLan\b|lan@tic-nc23a/)
  expect(await pub.content()).not.toContain('lan@tic-nc23a')
  expect(await pubCtx.cookies()).toHaveLength(0)
  const shotPub = async (name: string) => {
    await pub.emulateMedia({ colorScheme: 'light' }); await pub.waitForTimeout(350)
    await pub.screenshot({ path: `${SHOTS}/nc23a-${name}-1440.png` })
    await pub.emulateMedia({ colorScheme: 'dark' }); await pub.waitForTimeout(350)
    await pub.screenshot({ path: `${SHOTS}/nc23a-${name}-1440-dark.png` })
    await pub.setViewportSize({ width: 390, height: 844 }); await pub.waitForTimeout(350)
    await pub.screenshot({ path: `${SHOTS}/nc23a-${name}-390-dark.png` })
    await pub.emulateMedia({ colorScheme: 'light' }); await pub.waitForTimeout(350)
    await pub.screenshot({ path: `${SHOTS}/nc23a-${name}-390.png` })
    await pub.setViewportSize({ width: 1440, height: 900 }); await pub.waitForTimeout(350)
  }
  await shotPub('chia-se-cong-khai')

  // 3. Thu hồi (hỏi lại một lần) → danh sách hết link; mở lại link cũ → "Link này không còn dùng được".
  await dlg.getByRole('button', { name: 'Thu hồi', exact: true }).click()
  await expect(dlg.getByText('Ai đang mở link sẽ không xem được nữa.')).toBeVisible()
  await dlg.getByRole('button', { name: 'Thu hồi link' }).click()
  await expect(dlg.getByText('Chưa có link nào.')).toBeVisible()
  await pub.reload()
  await expect(pub.getByRole('heading', { name: 'Link này không còn dùng được' })).toBeVisible()
  await shotPub('chia-se-het-han')
  await pubCtx.close()
  await dlg.getByRole('button', { name: 'Đóng', exact: true }).click()

  // 4. ⌘K tìm trong nội dung tin: sang bot khác, gõ mã đơn của tin cũ, mở kết quả → về đúng bot, tin được nháy viền.
  await newBot(p, 'Bin')
  const palette = p.getByRole('dialog', { name: 'Tìm nhanh' })
  await p.keyboard.press('ControlOrMeta+k')
  await expect(palette).toBeVisible()
  await palette.getByRole('combobox', { name: 'Tìm nhanh' }).fill('DH-7781')
  const group = palette.getByRole('group', { name: 'Tin nhắn' })
  await expect(group.getByRole('option').first()).toBeVisible({ timeout: 30_000 })
  await expect(group.locator('mark').first()).toContainText('DH-7781')
  await both(p, 'cmd-k-tin-nhan', async () => { await expect(palette).toBeVisible() })
  await group.getByRole('option').first().click()
  await expect(palette).toBeHidden()
  await expect(p.getByRole('heading', { level: 1, name: 'Hà' })).toBeVisible()
  await expect(p).toHaveURL(/#msg-/)
  await expect(chatOf(p, 'Hà').locator('.msg-flash')).toHaveCount(1)
  await snap(p, 'nc23a-tin-nhay-vien-tim-1440', { settle: 0, dark: false })

  // 5. Công tắc admin: tắt chia sẻ → nút Chia sẻ biến mất ở chat; bật lại thì có lại. Tắt gợi ý rồi bật lại (lưu được).
  await p.goto('/admin/plugin-api')
  const share = p.getByRole('region', { name: 'Chính sách' }).getByRole('switch', { name: /chia sẻ hội thoại bằng link/ })
  await expect(share).toBeChecked()
  await share.click()
  await expect(share).not.toBeChecked()
  await p.goto('/app')
  await botRow(p, 'Hà').click()
  await expect(p.getByRole('heading', { level: 1, name: 'Hà' })).toBeVisible()
  await expect(p.getByRole('button', { name: 'Chia sẻ', exact: true })).toHaveCount(0)
  await p.goto('/admin/plugin-api')
  await p.getByRole('region', { name: 'Chính sách' }).getByRole('switch', { name: /chia sẻ hội thoại bằng link/ }).click()
  await expect(p.getByRole('region', { name: 'Chính sách' }).getByRole('switch', { name: /chia sẻ hội thoại bằng link/ })).toBeChecked()
  await p.goto('/admin')
  const sug = p.getByRole('region', { name: 'Model phụ' }).getByRole('switch', { name: /Gợi ý bước tiếp/ })
  await sug.click()
  await expect(sug).not.toBeChecked()
  await p.reload()
  await expect(p.getByRole('region', { name: 'Model phụ' }).getByRole('switch', { name: /Gợi ý bước tiếp/ })).not.toBeChecked()
  await p.getByRole('region', { name: 'Model phụ' }).getByRole('switch', { name: /Gợi ý bước tiếp/ }).click()
  await expect(p.getByRole('region', { name: 'Model phụ' }).getByRole('switch', { name: /Gợi ý bước tiếp/ })).toBeChecked()
  await ctx.close()
})
