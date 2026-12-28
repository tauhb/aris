import { expect, type Page, test } from '@playwright/test'
import pg from 'pg'
import { inviteMember, onboard, setTheme, signUp } from './helpers.ts'

// GĐ 3 đợt 4, tiêu chí 10. Kịch bản model giả ở scriptSealed trong global-setup.ts.
const SHOTS = process.env.ARIS_E2E_SHOTS ?? `${import.meta.dirname}/../shots`
const LAN_EMAIL = 'lan-mat@anphat.vn'
const SPACE = 'Hành chính'
const NOTICE = 'Chỉ mình bạn đọc được cuộc trò chuyện này. Nhà cung cấp model vẫn nhận nội dung và người quản trị máy chủ vẫn đọc được. Tự xoá sau 60 ngày không có tin mới; bản sao lưu cũ có thể còn giữ bản mã hoá.'
const GENERIC = 'Bạn có tin mới trong cuộc trò chuyện mật'
const LAN = 'MAT_LAN_7731'
const BINH = 'MAT_BINH_5524'
/** Tool model được thấy trong lượt mật (apps/runtime/src/sealed/policy.ts). */
const SEALED_TOOLS = ['list_files', 'read_file', 'read_result', 'recall_memory', 'search_history', 'read_history', 'kb_search', 'list_tables', 'describe_table', 'query_table', 'get_row', 'ask_user']

async function shot(p: Page, name: string) {
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(400)
  await p.screenshot({ path: `${SHOTS}/gd3-dot4-${name}.png` })
}
const requestsWith = async (q: string) => await (await fetch(`${process.env.ARIS_E2E_MAIL_CTL}/sealed-requests?q=${q}`)).json() as Array<{ tools: string[]; results: string[] }>
/** Mọi lời gọi model có chuỗi kín phải là lượt mật: có tool, và chỉ tool trong danh sách. */
async function onlySealedTurns(q: string) {
  const all = await requestsWith(q)
  expect(all.length).toBeGreaterThan(0)
  for (const r of all) {
    expect(r.tools.length).toBeGreaterThan(0)
    expect(r.tools.filter((t) => !SEALED_TOOLS.includes(t))).toEqual([])
  }
  return all
}
async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}
async function newBot(p: Page, name: string) {
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Bot mới' }).click()
  await p.getByLabel('Tên bot').fill(name)
  await p.getByLabel('Space', { exact: true }).selectOption({ label: SPACE })
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
  await p.getByRole('button', { name: 'Chọn model' }).click()
  await p.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(p.getByRole('button', { name: /^Model: / })).toBeVisible()
}

test('trò chuyện mật: chủ bot và quản trị không thấy, chỉ tool đọc và hỏi người, xoá là hết', async ({ browser }) => {
  test.setTimeout(360_000)

  // 1. Bình (chủ công ty, chủ bot Tín) mời Lan, mở space chung có Lan.
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const b = await ctxB.newPage()
  await signUp(b, 'Bình', 'binh-mat@anphat.vn')
  await onboard(b)
  await setTheme(b, 'light')
  await inviteMember(b, LAN_EMAIL)
  const ctxL = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const l = await ctxL.newPage()
  await signUp(l, 'Lan', LAN_EMAIL)
  await l.getByRole('button', { name: 'Công việc' }).click()
  await l.getByRole('button', { name: '2–10' }).click()
  await l.getByRole('button', { name: 'Tiếp tục' }).click()
  await expect(l.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await l.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(l.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  await setTheme(l, 'light')

  await b.goto('/')
  await b.getByRole('button', { name: 'Tạo mới' }).click()
  await b.getByRole('menuitem', { name: 'Space mới' }).click()
  const ns = b.getByRole('dialog', { name: 'Space mới' })
  await ns.getByLabel('Tên space').fill(SPACE)
  await ns.getByRole('checkbox', { name: 'Lan' }).check()
  await ns.getByRole('button', { name: 'Tạo space' }).click()
  await expect(ns).toHaveCount(0)
  await newBot(b, 'Tín')
  const tin = /\/app\/([^/?]+)/.exec(b.url())![1]!

  // 2. Lan mở cuộc mật từ thanh trên.
  await l.goto(`/app/${tin}`)
  const open = l.getByRole('button', { name: 'Trò chuyện mật', exact: true })
  await expect(open).toBeVisible()
  await shot(l, 'nut-thanh-tren-1440')
  await l.setViewportSize({ width: 390, height: 844 })
  await expect(open).toBeInViewport()
  expect(await l.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await shot(l, 'nut-thanh-tren-390')
  // Tên bot không bị cắt còn "T…".
  expect(await l.getByRole('heading', { level: 1, name: 'Tín' }).evaluate((h) => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(0)
  await l.setViewportSize({ width: 1440, height: 900 })
  await open.click()
  await expect(l).toHaveURL(/\?sealed=/)
  const lanLink = new URL(l.url()).pathname + new URL(l.url()).search
  await expect(l.getByText(NOTICE)).toBeVisible()
  for (const name of ['Chia sẻ', 'Hỏi ngang', 'Phiên mới', 'Đính kèm tệp']) await expect(l.getByRole('button', { name, exact: true })).toHaveCount(0)
  await shot(l, 'chat-mat-moi-1440')

  // 3. Bot hỏi lại bằng ask_user; Lan bỏ sang chat khác, thẻ vẫn chờ.
  await send(l, `${LAN} em muốn hỏi về lương`)
  const chatL = l.locator('.transcript')
  const card = chatL.getByRole('article', { name: /Tín hỏi bạn/ })
  await expect(card).toBeVisible({ timeout: 30_000 })
  await shot(l, 'the-hoi-1440')

  // 4. Trong lúc thẻ chờ: Bình không thấy gì; thông báo của Lan chỉ có câu chung.
  await b.goto('/app/waiting')
  await expect(b.getByRole('heading', { level: 1, name: 'Chờ bạn' })).toBeVisible()
  await expect(b.getByText('Chị muốn em xem phần nào?')).toHaveCount(0)
  await expect(b.getByText('Trò chuyện mật')).toHaveCount(0)
  const l2 = await ctxL.newPage()
  await l2.goto('/app/today')
  await l2.getByRole('button', { name: /^Thông báo/ }).click()
  const drawer = l2.getByRole('region', { name: 'Thông báo' })
  await expect(drawer.getByText(GENERIC).first()).toBeVisible({ timeout: 20_000 })
  await expect(drawer).not.toContainText('Chị muốn em xem phần nào?')
  await expect(drawer).not.toContainText('Tín')
  await shot(l2, 'thong-bao-1440')
  await l2.close()

  // 5. Lan trả lời thẻ ngay trong cuộc mật.
  await card.getByRole('radio', { name: 'Ngày trả lương' }).check()
  await card.getByRole('button', { name: 'Gửi', exact: true }).click()
  await expect(chatL.getByText('Dạ, em chỉ xem phần ngày trả lương: công ty trả vào ngày 5 hằng tháng.')).toBeVisible({ timeout: 30_000 })

  // 6. web_fetch, message_bot, remember đều không chạy được.
  await send(l, `${LAN} nhắn hộ chị ra ngoài`)
  await expect(chatL.getByText('Trong trò chuyện mật em không mở web, không nhắn bot khác và không ghi nhớ được.')).toBeVisible({ timeout: 30_000 })
  await expect(chatL.getByRole('button', { name: /Cho phép/ })).toHaveCount(0)
  const lanCalls = await onlySealedTurns(LAN)
  const results = lanCalls.at(-1)!.results.slice(-3)
  expect(results).toHaveLength(3)
  for (const r of results) expect(r).toMatch(/Trò chuyện mật chỉ đọc được|not found|not available|unknown|không/i)
  await shot(l, 'chat-mat-1440')

  // 7. Màn hẹp.
  await l.setViewportSize({ width: 390, height: 844 })
  await expect(l.getByText(NOTICE)).toBeVisible()
  await shot(l, 'chat-mat-390')
  expect(await l.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await l.getByRole('button', { name: 'Xoá ngay' }).click()
  await expect(l.getByRole('dialog', { name: 'Xoá cuộc trò chuyện mật?' })).toBeVisible()
  await shot(l, 'xac-nhan-xoa-390')
  await l.getByRole('button', { name: 'Huỷ' }).click()
  await l.setViewportSize({ width: 1440, height: 900 })

  // 8. Bình (chủ bot, quản trị): không thấy ở thread người khác, Hoạt động, tìm ⌘K, Đánh giá; dùng thẳng id cuộc của Lan cũng không mở được.
  await b.goto(`/app/${tin}`)
  await b.getByRole('button', { name: 'Mở thông tin Tín' }).click()
  const panel = b.getByRole('complementary', { name: 'Ngăn của Tín' })
  await expect(panel).toBeVisible()
  // Lan có chat thường trống (mở trang bot là có): dòng của chị không đếm tin hay thẻ của cuộc mật.
  const lanRow = panel.getByRole('region', { name: 'Thread của người khác' }).getByRole('button', { name: /Lan/ })
  await expect(lanRow).toContainText('0 tin')
  await expect(lanRow).not.toContainText('thẻ đang chờ')
  for (const tab of ['Hoạt động', 'Đánh giá']) {
    await panel.getByRole('tab', { name: tab }).click()
    await b.waitForTimeout(800)
    await expect(panel).not.toContainText(LAN)
    await expect(panel).not.toContainText('lương')
  }
  await b.getByRole('button', { name: 'Đóng thông tin Tín' }).click()
  await b.keyboard.press('ControlOrMeta+k')
  const cmdk = b.locator('.cmdk')
  await cmdk.locator('input').fill(LAN)
  await b.waitForTimeout(1500)
  await expect(cmdk.getByRole('option').filter({ hasText: 'lương' })).toHaveCount(0)
  await b.keyboard.press('Escape')
  await b.goto('/admin/ratings')
  await b.waitForTimeout(1000)
  await expect(b.getByText(LAN)).toHaveCount(0)
  await b.goto(lanLink)
  await expect(b.getByText('Không mở được cuộc trò chuyện mật này. Có thể nó đã bị xoá.')).toBeVisible({ timeout: 20_000 })
  await expect(b.getByText(LAN)).toHaveCount(0)

  // 9. Bình chat mật với bot của mình: chat thường và ghi chú của Bình không có chuỗi đó.
  await b.goto(`/app/${tin}`)
  await b.getByRole('button', { name: 'Trò chuyện mật', exact: true }).click()
  await expect(b.getByText(NOTICE)).toBeVisible()
  await send(b, `${BINH} chuyện riêng của anh`)
  await expect(b.locator('.transcript').getByText('Em nghe anh. Chuyện này chỉ nằm ở đây.')).toBeVisible({ timeout: 30_000 })
  await b.getByRole('button', { name: 'Về chat thường' }).click()
  await expect(b.getByText(NOTICE)).toHaveCount(0)
  await send(b, 'Bình hỏi việc thường')
  await expect(b.locator('.transcript').getByText('Dạ, hôm nay có 3 đơn chờ giao.')).toBeVisible({ timeout: 30_000 })
  await expect(b.locator('.transcript')).not.toContainText(BINH)
  // Chờ việc nền sau lượt thường (soát trí nhớ) kịp gọi model, rồi mới xét.
  await b.waitForTimeout(5000)
  await onlySealedTurns(BINH)
  await onlySealedTurns(LAN)
  await b.goto('/app/today')
  await expect(b.getByText(BINH)).toHaveCount(0)

  // 10. Lan xoá: về chat thường, mở lại link cũ không còn, DB chỉ còn cuộc của Bình.
  await l.getByRole('button', { name: 'Xoá ngay' }).click()
  const dlg = l.getByRole('dialog', { name: 'Xoá cuộc trò chuyện mật?' })
  await expect(dlg).toContainText('không khôi phục được')
  await shot(l, 'xac-nhan-xoa-1440')
  await dlg.getByRole('button', { name: 'Xoá hẳn' }).click()
  await expect(dlg).toHaveCount(0, { timeout: 30_000 })
  await expect(l).not.toHaveURL(/sealed=/)
  await l.goto(lanLink)
  await expect(l.getByText('Không mở được cuộc trò chuyện mật này. Có thể nó đã bị xoá.')).toBeVisible({ timeout: 20_000 })
  await expect(l.getByLabel('Tin nhắn', { exact: true })).toHaveCount(0)
  const db = new pg.Client({ connectionString: process.env.ARIS_E2E_DB })
  await db.connect()
  const left = await db.query("select count(*)::int as n from thread where kind = 'sealed'")
  await db.end()
  expect(left.rows[0].n).toBe(1)

  await ctxB.close(); await ctxL.close()
})
