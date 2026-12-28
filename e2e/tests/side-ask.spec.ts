import { expect, type Page, test } from '@playwright/test'
import { onboard, setTheme, signUp } from './helpers.ts'

// NC23b Hỏi ngang: khung hỏi nhanh bên phải chat riêng, không chen vào lượt đang chạy và không ghi vào chat chính.
// Kịch bản model giả: scriptHoiNgang ở global-setup.ts. Bản vẽ: docs/design/nc23. Ảnh: e2e/shots/nc23b-*.png.
const SHOTS = `${import.meta.dirname}/../shots`

/** Chụp sáng rồi tối ở cỡ hiện tại. Chuột rời khỏi nút vừa bấm, kẻo ảnh có hover. */
async function snap(p: Page, file: string) {
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${file}.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(350)
  await p.screenshot({ path: `${SHOTS}/${file}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(350)
}

/** Ảnh 1440 rồi 390 (điện thoại), sáng và tối, rồi về 1440. */
async function both(p: Page, name: string) {
  await snap(p, `nc23b-${name}-1440`)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await snap(p, `nc23b-${name}-390`)
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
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

test('hỏi ngang: hỏi giữa lượt chậm, không lẫn vào chat chính, giữ sau khi tải lại, lỗi tool, huỷ', async ({ browser }) => {
  test.setTimeout(240_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Hải Yến', `haiyen${Date.now()}@hoingang-nc23b.vn`)
  await onboard(p)
  await setTheme(p, 'light')
  await newBot(p, 'Ngang')
  const chat = p.getByRole('region', { name: 'Trò chuyện với Ngang' })
  const panel = p.getByRole('complementary', { name: 'Hỏi ngang' })
  const input = panel.locator('#side-input')
  const ask = async (q: string) => { await input.fill(q); await input.press('Enter') }

  // 1. Bot chạy lượt chậm. Mở khung bằng nút ở thanh trên, hỏi, thấy câu trả lời trong lúc lượt chính còn chạy.
  await send(p, 'HN-E2E chạy lâu: soạn báo cáo tồn kho')
  // Chờ bot bắt đầu trả lời (chunk đầu đã tới, lượt còn dừng): lúc này phiên đã có lượt gọi model nên hỏi ngang không bị "nhắn bot một lần trước".
  await expect(chat.locator('.msg.bot')).toHaveCount(1, { timeout: 60_000 })
  await expect(chat.getByText('Em đã soạn xong báo cáo')).toBeHidden()
  await p.locator('button[title="Hỏi ngang"]:not(.side-btn)').click()
  await expect(panel).toBeVisible()
  await expect(input).toBeFocused()
  await ask('HN-E2E đang làm gì')
  // Câu trả lời ngang tới trong lúc lượt chính còn dừng (14s): hỏi ngang xếp hàng sau lượt chính thì quá hạn 10s và test đỏ.
  await expect(panel.getByText('Bot đang soạn báo cáo tồn kho, chưa xong.')).toBeVisible({ timeout: 10_000 })
  await expect(chat.getByText('Em đã soạn xong báo cáo')).toBeHidden()
  await expect(p.getByRole('button', { name: 'Dừng', exact: true })).toBeVisible()
  await expect(panel.locator('.side-q')).toHaveText('HN-E2E đang làm gì')
  await expect(panel.getByRole('button', { name: /^Xoá cuộc / })).toHaveCount(1)
  await both(p, 'hoi-ngang-giua-luot')

  // 2. Lượt chính xong: tin cuối của chat chính là câu của bot, không có câu hỏi ngang và không có câu trả lời ngang.
  await expect(chat.getByText('Em đã soạn xong báo cáo tồn kho tuần này, tổng cộng 120 thùng.')).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByText('HN-E2E đang làm gì')).toHaveCount(0)
  await expect(chat.getByText('Bot đang soạn báo cáo tồn kho, chưa xong.')).toHaveCount(0)

  // 3. Hỏi tiếp trong cùng cuộc: vẫn một tab.
  await ask('HN-E2E hỏi tiếp')
  await expect(panel.getByText('Báo cáo đang ở bước tổng hợp số thùng theo kho.')).toBeVisible({ timeout: 30_000 })
  await expect(panel.locator('.side-entry')).toHaveCount(2)
  await expect(panel.locator('.side-tab')).toHaveCount(1)

  // 4. Tải lại trang: cuộc vẫn còn (mở lại khung bằng nút cạnh nút Gửi).
  await p.reload()
  await expect(chat.getByText('Em đã soạn xong báo cáo tồn kho tuần này')).toBeVisible({ timeout: 30_000 })
  await p.locator('.side-btn').click()
  await expect(panel).toBeVisible()
  await expect(panel.getByText('Bot đang soạn báo cáo tồn kho, chưa xong.')).toBeVisible()
  await expect(panel.getByText('Báo cáo đang ở bước tổng hợp số thùng theo kho.')).toBeVisible()
  await expect(panel.locator('.side-tab')).toHaveCount(1)

  // 5. Cuộc mới, model giả trả tool_call cả hai lần: hiện câu lỗi `tool`.
  await panel.getByRole('button', { name: 'Cuộc hỏi ngang mới' }).click()
  await ask('HN-E2E gọi tool')
  await expect(panel.locator('.side-pill')).toHaveText('Không trả lời được', { timeout: 60_000 })
  await expect(panel.locator('.side-why')).toHaveText('Bot cố gọi tool trong câu hỏi ngang. Muốn bot làm việc này thì nhắn ở chat chính.')
  await expect(panel.locator('.side-tab')).toHaveCount(2)
  await both(p, 'hoi-ngang-loi-tool')

  // 6. Cuộc mới, hỏi rồi huỷ: "Đã huỷ", ô nhập mở lại.
  await panel.getByRole('button', { name: 'Cuộc hỏi ngang mới' }).click()
  await ask('HN-E2E hỏi rồi huỷ')
  await expect(panel.locator('.side-wait')).toBeVisible()
  await both(p, 'hoi-ngang-dang-tra-loi')
  await panel.locator('.side-wait .side-cancel').click()
  await expect(panel.getByText('Đã huỷ')).toBeVisible({ timeout: 15_000 })
  await expect(input).toBeEnabled()
  await both(p, 'hoi-ngang-da-huy')

  // 7. Xoá một cuộc cần xác nhận; "Giữ lại" không xoá, "Xoá" xoá.
  await expect(panel.locator('.side-tab')).toHaveCount(3)
  await panel.getByRole('button', { name: /^Xoá cuộc / }).last().click()
  await panel.getByRole('button', { name: 'Giữ lại' }).click()
  await expect(panel.locator('.side-confirm')).toHaveCount(0)
  await expect(panel.locator('.side-tab')).toHaveCount(3)
  await panel.getByRole('button', { name: /^Xoá cuộc / }).last().click()
  await panel.getByRole('button', { name: 'Xoá', exact: true }).click()
  await expect(panel.locator('.side-tab')).toHaveCount(2)

  // 8. Chat chính vẫn sạch sau tất cả.
  await expect(chat.getByText('HN-E2E hỏi rồi huỷ')).toHaveCount(0)
  await expect(chat.getByText('HN-E2E gọi tool')).toHaveCount(0)
})
