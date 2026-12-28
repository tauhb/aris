import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// GĐ 6D2 Zalo cá nhân, bản vẽ docs/design/cham-soc-khach (mục 6D2). Zalo giả chạy trong tiến trình channels (ARIS_ZALO_FAKE_PORT), kịch bản model ở global-setup.ts.
const A = '9000000001'
const B = '9000000002'
type Sent = { fromUid: string; threadId: string; text?: string }
const ctl = async (op: string, body: unknown = {}) => {
  const r = await fetch(`${process.env.ARIS_E2E_ZALO_URL}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`Zalo giả /_ctl/${op}: ${r.status} ${await r.text()}`)
  return r.json()
}
const sentBy = async (uid: string) => ((await ctl('sent')) as Sent[]).filter((s) => s.fromUid === uid && s.text === 'Dạ áo thun giá 150.000đ ạ.')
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

const dialog = (p: Page) => p.getByRole('dialog', { name: 'Nối Zalo cá nhân' })
async function openConnect(p: Page) {
  await p.getByRole('button', { name: 'Nối kênh' }).click()
  await p.getByRole('menuitem', { name: /Zalo cá nhân/ }).click()
  await expect(dialog(p).getByAltText('Mã QR đăng nhập Zalo')).toBeVisible()
}

test('nối hai số Zalo bằng QR, khách nhắn cả hai, bot trả lời đúng số, lọc kênh, bị đăng xuất, quét nhầm số', async ({ page, browser }) => {
  test.setTimeout(300_000)
  await signUp(page, 'Lan', 'lan@anphat-zalo.vn')
  await onboard(page)
  await newBot(page, 'Bot CSKH')
  await settings(page, 'channels')

  // Nối kênh → menu → Zalo cá nhân: mã QR, cảnh báo khoá số.
  await page.getByRole('button', { name: 'Nối kênh' }).click()
  await expect(page.getByRole('menuitem', { name: /Telegram/ })).toBeVisible()
  await shots(page, 'zalo-chon-kenh')
  await page.getByRole('menuitem', { name: /Zalo cá nhân/ }).click()
  await expect(dialog(page).getByAltText('Mã QR đăng nhập Zalo')).toBeVisible()
  await expect(dialog(page).getByText('Zalo có thể khoá số dùng tự động. Nên dùng số riêng cho bán hàng.')).toBeVisible()
  await shots(page, 'zalo-qr')
  await ctl('scan', { uid: A })
  await expect(dialog(page).getByText('Xác nhận đăng nhập trên điện thoại')).toBeVisible({ timeout: 8_000 })
  await shots(page, 'zalo-cho-xac-nhan')
  await ctl('confirm', { uid: A })
  await expect(page.getByRole('heading', { name: 'An Phát Shop' })).toBeVisible({ timeout: 15_000 })
  expect(await page.content()).not.toContain('zpw_sek')
  // Kênh mới lấy bot đang mở làm mặc định (Bot CSKH): kênh A chuyển về bot đầu tiên (Aris).
  const botA = (await page.getByLabel('Bot mặc định').locator('option:not(:has-text("Bot CSKH"))').first().getAttribute('value'))!
  await page.getByLabel('Bot mặc định').selectOption(botA)
  await expect(page.getByLabel('Bot mặc định')).toHaveValue(botA)
  await expect(page.getByRole('switch', { name: 'Tự trả lời người lạ' })).not.toBeChecked()
  await page.getByRole('switch', { name: 'Tự trả lời người lạ' }).click()
  await expect(page.getByRole('switch', { name: 'Tự trả lời người lạ' })).toBeChecked()
  await page.getByRole('button', { name: 'Quay lại' }).click()
  await expect(page.locator('.ch-row', { hasText: 'An Phát Shop' }).getByText('Zalo cá nhân · 0912 *** 456')).toBeVisible()

  // Bị đá ra: Bị đăng xuất + Quét lại; quét lại cùng số thì Đã nối.
  await ctl('kick', { code: 3000, uid: A })
  await settings(page, 'channels')
  const rowA = page.locator('.ch-row', { hasText: 'An Phát Shop' })
  await expect(rowA.getByText('Bị đăng xuất')).toBeVisible({ timeout: 15_000 })
  await shots(page, 'zalo-kenh')
  await rowA.getByRole('button', { name: 'Quét lại' }).click()
  await expect(dialog(page).getByAltText('Mã QR đăng nhập Zalo')).toBeVisible()
  await ctl('scan', { uid: A }); await ctl('confirm', { uid: A })
  await expect(rowA.getByText('Đã nối')).toBeVisible({ timeout: 15_000 })

  // Số Zalo thứ hai là một kênh riêng, gắn bot khác.
  await ctl('addAccount', { uid: B, name: 'An Phát CSKH', phone: '84987654321' })
  await openConnect(page)
  await ctl('scan', { uid: B }); await ctl('confirm', { uid: B })
  await expect(page.getByRole('heading', { name: 'An Phát CSKH' })).toBeVisible({ timeout: 15_000 })
  const sel = page.getByLabel('Bot mặc định')
  const botB = await sel.locator('option', { hasText: 'Bot CSKH' }).getAttribute('value')
  expect(botB).toBeTruthy()
  await sel.selectOption(botB!)
  await expect(sel).toHaveValue(botB!)
  await page.getByRole('switch', { name: 'Tự trả lời người lạ' }).click()
  await expect(page.getByRole('switch', { name: 'Tự trả lời người lạ' })).toBeChecked()
  await page.getByRole('button', { name: 'Quay lại' }).click()
  const rowB = page.locator('.ch-row', { hasText: 'An Phát CSKH' })
  await expect(rowB.getByText('Zalo cá nhân · 0987 *** 321')).toBeVisible()
  await rowA.click()
  await expect(page.getByLabel('Bot mặc định')).toHaveValue(botA)
  expect(botA).not.toBe(botB)
  await page.getByRole('button', { name: 'Quay lại' }).click()
  await shots(page, 'zalo-nhieu-kenh')

  // Quét lại kênh B bằng số A: câu OTHER_ACCOUNT; quét đúng số B thì nối lại.
  await ctl('kick', { code: 3000, uid: B })
  await settings(page, 'channels')
  await expect(rowB.getByText('Bị đăng xuất')).toBeVisible({ timeout: 15_000 })
  await rowB.getByRole('button', { name: 'Quét lại' }).click()
  await expect(dialog(page).getByAltText('Mã QR đăng nhập Zalo')).toBeVisible()
  await ctl('scan', { uid: A }); await ctl('confirm', { uid: A })
  await expect(dialog(page).getByText('Đây là số Zalo khác. Quét bằng số đã nối kênh này.')).toBeVisible({ timeout: 15_000 })
  await shots(page, 'zalo-so-khac')
  await dialog(page).getByRole('button', { name: 'Lấy mã mới' }).click()
  await expect(dialog(page).getByAltText('Mã QR đăng nhập Zalo')).toBeVisible()
  await ctl('scan', { uid: B }); await ctl('confirm', { uid: B })
  await expect(rowB.getByText('Đã nối')).toBeVisible({ timeout: 15_000 })

  // Cùng người, cùng space quét lại số A ở "Nối kênh": làm mới kênh cũ, không thêm kênh (apps/channels/src/zalo/login.ts).
  await openConnect(page)
  await ctl('scan', { uid: A }); await ctl('confirm', { uid: A })
  await expect(page.getByRole('heading', { name: 'An Phát Shop' })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Quay lại' }).click()
  await expect(page.locator('.ch-row').filter({ hasText: 'Zalo cá nhân' })).toHaveCount(2)

  // Người khác (công ty khác) quét số A đã nối: câu DUPLICATE, không lộ kênh ở đâu.
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p2 = await ctx2.newPage()
  await signUp(p2, 'Minh', 'minh@khac-zalo.vn')
  await onboard(p2)
  await settings(p2, 'channels')
  await openConnect(p2)
  await ctl('scan', { uid: A }); await ctl('confirm', { uid: A })
  await expect(dialog(p2).getByText('Số Zalo này đã được nối ở aris')).toBeVisible({ timeout: 15_000 })
  await shots(p2, 'zalo-trung-so')
  await dialog(p2).getByRole('button', { name: 'Đóng' }).click()
  await ctx2.close()

  // Cùng một khách nhắn cả hai số: mỗi bot trả lời qua đúng số của mình.
  await ctl('dm', { fromUid: '7001', name: 'Chị Hạnh', text: 'Zalo hỏi giá áo thun', to: A })
  await ctl('dm', { fromUid: '7001', name: 'Chị Hạnh', text: 'Zalo hỏi giá áo thun', to: B })
  await expect.poll(async () => (await sentBy(A)).length, { timeout: 40_000 }).toBe(1)
  await expect.poll(async () => (await sentBy(B)).length, { timeout: 40_000 }).toBe(1)
  expect((await sentBy(A))[0]!.threadId).toBe('7001')
  expect((await sentBy(B))[0]!.threadId).toBe('7001')

  // Hộp thư: hai dòng cùng khách, tên kênh khác nhau; lọc theo kênh.
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await page.getByRole('link', { name: /Hội thoại khách/ }).click()
  await page.getByRole('tab', { name: /Tất cả/ }).click()
  const rows = page.locator('.ib-row', { hasText: 'Chị Hạnh' })
  await expect(rows).toHaveCount(2, { timeout: 20_000 })
  await expect(rows.filter({ hasText: 'An Phát Shop' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'An Phát CSKH' })).toHaveCount(1)
  await rows.filter({ hasText: 'An Phát CSKH' }).click()
  await page.locator('.ib-conv-name').click()
  await shots(page, 'zalo-hop-thu')
  // Ô lọc ở danh sách (điện thoại: hội thoại là màn riêng): quay về danh sách, không chọn hội thoại nào.
  await page.goto('/app/inbox')
  await page.getByRole('tab', { name: /Tất cả/ }).click()
  await expect(page.locator('.ib-row', { hasText: 'Chị Hạnh' })).toHaveCount(2)
  await page.getByRole('button', { name: 'Kênh' }).click()
  await expect(page.getByRole('menuitemradio', { name: /An Phát Shop/ })).toBeVisible()
  await shots(page, 'zalo-hop-thu-loc')
  await page.getByRole('menuitemradio', { name: /An Phát CSKH/ }).click()
  await expect(page.locator('.ib-row', { hasText: 'Chị Hạnh' })).toHaveCount(1)
  await expect(page.locator('.ib-row', { hasText: 'An Phát Shop' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Kênh' }).click()
  await page.getByRole('menuitemradio', { name: 'Mọi kênh' }).click()
  await expect(page.locator('.ib-row', { hasText: 'Chị Hạnh' })).toHaveCount(2)
})
