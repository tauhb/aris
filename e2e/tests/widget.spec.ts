import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, type FrameLocator, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC8a kênh Website (widget nhúng), bản vẽ màn 4 và khung chat. Website thử là trang tĩnh trên cổng ngẫu nhiên của 127.0.0.1
// (khác origin với dịch vụ kênh), chèn mã nhúng lấy từ trang cài đặt. Kịch bản model giả của lượt khách ở global-setup.ts.
const HOST_HTML = readFileSync(new URL('../fixtures/widget-host.html', import.meta.url), 'utf8')
const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
/** Thư mục chụp ảnh để so với bản vẽ (không bắt buộc). */
const SHOTS = process.env.WIDGET_SHOTS

/** Website thử: phục vụ trang có mã nhúng (đọc lúc có request, nên đổi mã sau khi đã mở cổng được). */
async function startHost(): Promise<{ origin: string; setEmbed(code: string): void; close(): Promise<void> }> {
  let embed = ''
  const server: Server = createServer((req, res) => {
    if (req.url !== '/' && !req.url?.startsWith('/?')) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(HOST_HTML.replace('<!--MA-NHUNG-->', embed))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { origin, setEmbed: (c) => { embed = c }, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }) }
}

/** Nối kênh Website từ Cài đặt → Kênh → Nối kênh → Website; trả mã nhúng hiện ở chi tiết kênh. */
async function connectWidget(page: Page, origins: string): Promise<string> {
  await settings(page, 'channels')
  await expect(page.getByRole('heading', { name: 'Kênh' })).toBeVisible()
  await page.getByRole('button', { name: 'Nối kênh' }).click()
  await page.getByRole('menuitem', { name: /Website/ }).click()
  const dlg = page.getByRole('dialog', { name: 'Nối Website' })
  await dlg.getByLabel('Tên kênh').fill('Shop An Phát')
  await dlg.getByLabel('Website được nhúng').fill(origins)
  await dlg.getByRole('button', { name: 'Nối kênh' }).click()
  await expect(page.getByRole('heading', { name: 'Shop An Phát' })).toBeVisible()
  const code = page.locator('.wg-code')
  await expect(code).toContainText('/loader.js')
  const text = (await code.textContent())!
  expect(text).toMatch(/^<script src="http:\/\/127\.0\.0\.1:\d+\/w\/[A-Za-z0-9_-]+\/loader\.js" async><\/script>$/)
  return text
}

/** Mở khung chat trên website thử (tab khách riêng, không chung cookie với nhân viên). */
async function openWidget(guest: Page, origin: string): Promise<FrameLocator> {
  await guest.goto(origin)
  await guest.getByRole('button', { name: 'Mở khung chat' }).click()
  const frame = guest.frameLocator('iframe[title="Shop An Phát"]')
  return frame
}

test('khách chat qua widget, chữ chạy dần, nhân viên tiếp quản', async ({ page, browser }) => {
  test.setTimeout(240_000)
  const host = await startHost()
  try {
    await signUp(page, 'Lan', 'lan@anphat-widget.vn')
    await onboard(page)
    host.setEmbed(await connectWidget(page, host.origin))
    if (SHOTS) {
      // Màn 4: chờ khung xem trước nạp lời chào mặc định (rỗng) và câu tiêu đề.
      await expect(page.frameLocator('iframe[title="Xem trước khung chat"]').locator('.head strong')).toHaveText('Shop An Phát')
      await page.screenshot({ path: `${SHOTS}/cai-dat-kenh-website.png`, fullPage: true })
    }

    // Tab khách: nút chat ở góc, khung chat mở trong iframe của dịch vụ kênh.
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const guest = await ctx.newPage()
    const frame = await openWidget(guest, host.origin)
    await expect(frame.getByLabel('Nhập tin nhắn')).toBeVisible()
    await frame.getByLabel('Nhập tin nhắn').fill('Cho mình hỏi giờ mở cửa showroom')
    await frame.getByRole('button', { name: 'Gửi' }).click()
    await expect(frame.locator('.row.me .bubble', { hasText: 'Cho mình hỏi giờ mở cửa showroom' })).toBeVisible()

    // Chữ bot chạy dần: bóng chat đang chạy (có con trỏ) hiện ra khi tin chính thức chưa về.
    const live = frame.locator('.bubble:has(.cursor)')
    await expect(live).toBeVisible({ timeout: 30_000 })
    await expect(live).toContainText('Dạ showroom An Phát')
    const FULL = 'Dạ showroom An Phát mở cửa từ 8 giờ sáng đến 9 giờ tối mỗi ngày, kể cả thứ bảy và chủ nhật. Anh chị ghé số 12 Lý Thường Kiệt để xem bàn gỗ sồi tận mắt nhé ạ.'
    expect((await live.textContent())!.length).toBeLessThan(FULL.length)
    // Tin chính thức về: bóng đang chạy biến mất, còn đúng một bóng với cả câu.
    await expect(frame.locator('.bubble', { hasText: FULL })).toHaveCount(1, { timeout: 30_000 })
    await expect(live).toHaveCount(0)
    if (SHOTS) await guest.screenshot({ path: `${SHOTS}/widget-tren-website.png` })

    // Nhân viên: Hội thoại khách → hội thoại "Khách web #…" → trả lời thay bot.
    await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
    await page.getByRole('link', { name: /Hội thoại khách/ }).click()
    await page.getByRole('tab', { name: /Tất cả/ }).click()
    await page.locator('.ib-row', { hasText: /Khách web #/ }).click()
    await expect(page.getByText(FULL)).toBeVisible()
    await page.locator('.ib-conv-name').click()
    const side = page.getByRole('complementary', { name: 'Thông tin hội thoại' })
    await expect(side).toBeVisible()
    // Trang khách đang xem: chỉ host + đường dẫn (không tham số); đầu khung chat có nhãn kênh Website.
    await expect(side).toContainText(`${new URL(host.origin).host}/`)
    await expect(page.locator('.ib-conv-name .ib-ch')).toHaveText('Website')
    await page.getByPlaceholder('Trả lời thay bot').fill('Dạ em Lan đây, anh chị muốn hẹn giờ ghé xem không ạ?')
    await page.getByRole('button', { name: 'Gửi', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Trả cho bot' })).toBeVisible()

    // Tab khách thấy tin nhân viên có nhãn tên (bản vẽ: "Minh · Nhân viên").
    await expect(frame.locator('.staff .name')).toHaveText('Lan · Nhân viên', { timeout: 15_000 })
    await expect(frame.locator('.staff .bubble')).toHaveText('Dạ em Lan đây, anh chị muốn hẹn giờ ghé xem không ạ?')

    // Tải lại trang khách: cùng mã khách (localStorage của iframe) nên thấy lại hội thoại cũ.
    await guest.reload()
    await guest.getByRole('button', { name: 'Mở khung chat' }).click()
    await expect(frame.locator('.bubble', { hasText: FULL })).toBeVisible()
    await expect(frame.locator('.staff .name')).toHaveText('Lan · Nhân viên')
    await ctx.close()
  } finally { await host.close() }
})

test('website ngoài danh sách không hiện được khung', async ({ page }) => {
  test.setTimeout(180_000)
  const allowed = await startHost()
  const stranger = await startHost()
  try {
    await signUp(page, 'Ngọc', 'ngoc@anphat-widget.vn')
    await onboard(page)
    const code = await connectWidget(page, allowed.origin)
    const frameSrc = /src="([^"]+)\/loader\.js"/.exec(code)![1] + '/frame'
    // Website lạ dán đúng mã nhúng: loader không đọc được cấu hình (CORS chỉ mở cho website trong danh sách) nên không có nút chat.
    stranger.setEmbed(`${code}\n<iframe id="nhung-tay" title="Nhúng tay" src="${frameSrc}"></iframe>`)
    const ancestors: string[] = [], cors: string[] = []
    page.on('console', (m) => {
      if (/frame-ancestors/i.test(m.text())) ancestors.push(m.text())
      if (/CORS|Access-Control-Allow-Origin/i.test(m.text())) cors.push(m.text())
    })
    await page.goto(stranger.origin)
    await expect(page.getByRole('heading', { name: 'Bàn gỗ sồi tự nhiên' })).toBeVisible()
    await page.waitForTimeout(2_000)
    await expect(page.getByRole('button', { name: 'Mở khung chat' })).toHaveCount(0)
    // Nhúng thẳng iframe khung chat: CSP frame-ancestors chặn, không có ô nhập tin nào hiện ra.
    await expect(page.frameLocator('#nhung-tay').locator('#aris-frame')).toHaveCount(0)
    // Hai hàng rào riêng: CSP frame-ancestors chặn iframe, CORS chặn loader đọc cấu hình.
    await expect.poll(() => ancestors.length, { timeout: 10_000 }).toBeGreaterThan(0)
    await expect.poll(() => cors.length, { timeout: 10_000 }).toBeGreaterThan(0)

    // Cùng mã trên website trong danh sách thì nút chat hiện.
    allowed.setEmbed(code)
    await page.goto(allowed.origin)
    await expect(page.getByRole('button', { name: 'Mở khung chat' })).toBeVisible()
  } finally { await allowed.close(); await stranger.close() }
})

test('form liên hệ bắt buộc: sđt sai bị báo, đúng thì vào chat; hộp thư thấy sđt', async ({ page, browser }) => {
  test.setTimeout(240_000)
  const host = await startHost()
  try {
    await signUp(page, 'Minh', 'minh@anphat-widget.vn')
    await onboard(page)
    host.setEmbed(await connectWidget(page, host.origin))
    // Hỏi thông tin khách: Bắt buộc trước khi chat (mặc định hỏi Tên và Số điện thoại).
    await page.getByRole('group', { name: 'Hỏi thông tin khách' }).getByRole('button', { name: 'Bắt buộc trước khi chat' }).click()
    await expect(page.getByRole('checkbox', { name: 'Số điện thoại' })).toBeChecked()
    await page.getByRole('button', { name: 'Lưu', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Lưu', exact: true })).toBeDisabled()

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const guest = await ctx.newPage()
    let sessions = 0
    guest.on('request', (r) => { if (r.method() === 'POST' && /\/session$/.test(new URL(r.url()).pathname)) sessions++ })
    const frame = await openWidget(guest, host.origin)
    await expect(frame.getByRole('button', { name: 'Bắt đầu chat' })).toBeVisible()
    await expect(frame.getByLabel('Nhập tin nhắn')).toHaveCount(0)
    await frame.getByLabel('Tên').fill('Chị Mai')
    await frame.getByLabel('Số điện thoại').fill('12')
    await frame.getByRole('button', { name: 'Bắt đầu chat' }).click()
    await expect(frame.getByRole('alert').filter({ hasText: 'Cần 8–15 chữ số.' })).toBeVisible()
    await expect(frame.getByLabel('Nhập tin nhắn')).toHaveCount(0)
    await frame.getByLabel('Số điện thoại').fill('0901 234 567')
    await frame.getByRole('button', { name: 'Bắt đầu chat' }).click()
    await expect(frame.getByLabel('Nhập tin nhắn')).toBeVisible()
    // Mỗi bước một lần mở phiên: lúc vào (đòi thông tin), lần gửi sđt sai (400), lần gửi đúng; gửi đúng xong không gọi lại.
    expect(sessions).toBe(3)
    // Ô nhập nhiều dòng: Shift+Enter xuống dòng (chưa gửi), Enter gửi.
    await frame.getByLabel('Nhập tin nhắn').fill('Shop có ship')
    await frame.getByLabel('Nhập tin nhắn').press('Shift+Enter')
    await frame.getByLabel('Nhập tin nhắn').pressSequentially('không?')
    await expect(frame.getByLabel('Nhập tin nhắn')).toHaveValue('Shop có ship\nkhông?')
    await frame.getByLabel('Nhập tin nhắn').press('Enter')
    await expect(frame.getByLabel('Nhập tin nhắn')).toHaveValue('')
    await expect(frame.locator('.bubble', { hasText: 'Dạ ship nội thành 2 ngày ạ.' })).toBeVisible({ timeout: 30_000 })

    // Hộp thư: hội thoại mang tên khách đã điền, cột thông tin có số điện thoại.
    await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
    await page.getByRole('link', { name: /Hội thoại khách/ }).click()
    await page.getByRole('tab', { name: /Tất cả/ }).click()
    await page.locator('.ib-row', { hasText: 'Chị Mai' }).click()
    await page.locator('.ib-conv-name').click()
    const side = page.getByRole('complementary', { name: 'Thông tin hội thoại' })
    await expect(side).toContainText('0901 234 567')
    await expect(side).toContainText('Chị Mai')
    await ctx.close()
  } finally { await host.close() }
})
