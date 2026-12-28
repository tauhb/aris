import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// NC4 Chăm sóc khách, bản vẽ docs/superpowers/specs/2026-11-17-nc4-cham-soc-khach-design.md (Phần 7, mục 13). Telegram giả và kịch bản model ở global-setup.ts.
// Chưa phủ tin thoại: stack e2e chưa có whisper giả (ARIS_WHISPER_URL); phần đó có test thành phần ở apps/web/test/care-ui.test.tsx.
const TG = () => process.env.ARIS_E2E_TG_URL!
const TOKEN = () => process.env.ARIS_E2E_TG_TOKEN!
const ctl = async (op: string, body: unknown = {}) => (await fetch(`${TG()}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const sentTexts = async () => ((await ctl('sent')) as Array<{ chatId: string; text?: string }>)
const settings = (p: Page, s: string) => p.goto(`/app?settings=${s}`)
const SHOTS = process.env.CARE_SHOTS
/** Chụp 1440 và 390, sáng và tối: `<màn>-<1440|390>-<sang|toi>.png`. */
async function shots(p: Page, name: string) {
  if (!SHOTS) return
  const back = p.viewportSize() ?? { width: 1440, height: 900 }
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(600)
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme); await p.waitForTimeout(500)
      await p.screenshot({ path: `${SHOTS}/${name}-${w}-${theme === 'light' ? 'sang' : 'toi'}.png` })
    }
  }
  await p.setViewportSize(back); await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
}
/**
 * Chỉ để chụp ảnh (CARE_SHOTS): stack e2e chưa có whisper giả nên chưa có tin thoại thật. Chèn ba tin thoại (xong, đang nghe, không nghe được) và dấu "Đã nhắc"
 * vào phản hồi của channels.thread và channels.inbox rồi chụp; dữ liệu chèn là giả, chỉ giao diện là thật. Không dùng cho khẳng định.
 */
async function shotsWithFakeVoice(p: Page, name: string) {
  const voice = (id: string, state: 'done' | 'pending' | 'failed', seconds: number, transcript: string | null, ago: number) => ({
    id, direction: 'in', sender: 'contact', senderName: 'Chị Hạnh', text: null, file: { id: `fake-${id}`, name: `${id}.ogg`, mime: 'audio/ogg', size: 1000 }, draft: false, failed: false, pending: false,
    contactId: null, createdAt: new Date(Date.now() - ago * 1000).toISOString(), failText: null, bot: null, draftMine: true, voice: { state, seconds, transcript },
  })
  const patch = (fn: (j: Record<string, any>) => void) => async (route: import('@playwright/test').Route) => {
    const res = await route.fetch(); const body = await res.json(); fn(body.json); await route.fulfill({ response: res, json: body })
  }
  await p.route('**/rpc/channels/thread', patch((j) => { j.messages.unshift(voice('v1', 'done', 23, 'Chị muốn đổi cái áo size L qua size M, chị mua hôm thứ Ba tuần trước.', 400), voice('v2', 'pending', 9, null, 300), voice('v3', 'failed', 41, null, 200)) }))
  await p.route('**/rpc/channels/inbox', patch((j) => { for (const t of j.items) t.reminded = true }))
  await p.reload(); await expect(p.getByText('Phiên âm tự động, có thể sai')).toBeVisible()
  await shots(p, name)
  await p.unroute('**/rpc/channels/thread'); await p.unroute('**/rpc/channels/inbox')
  await p.reload(); await expect(p.getByRole('region', { name: 'Bot chuyển cho bạn' })).toBeVisible()
}
/** HH:MM theo giờ Việt Nam, lệch `hours` giờ so với bây giờ. */
const vn = (hours: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(Date.now() + hours * 3_600_000))

test('chuyển người có thẻ, ngoài giờ, cài đặt chăm sóc khách, tắt và bật lại tính năng', async ({ page }) => {
  test.setTimeout(240_000)
  await signUp(page, 'Lan', 'lan@anphat-care.vn')
  await onboard(page)

  // Nối Telegram.
  await settings(page, 'channels')
  await page.getByRole('button', { name: 'Nối kênh' }).click()
  await page.getByRole('menuitem', { name: /Telegram/ }).click()
  const dlg = page.getByRole('dialog', { name: 'Nối Telegram' })
  await dlg.getByLabel('Token từ BotFather').fill(TOKEN())
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  await expect(page.getByRole('heading', { name: 'Shop An Phát' })).toBeVisible()

  // Nhóm "Chăm sóc khách" trong chi tiết kênh: mỗi dòng có giá trị; hộp Giờ làm việc lưu giờ đặt.
  await expect(page.getByText('Chăm sóc khách', { exact: true })).toBeVisible()
  for (const l of ['Giờ làm việc', 'Ngoài giờ', 'Nhắc người trực sau', 'Bot nhường khi bạn trả lời', 'Gom tin trong', 'Nghe tin thoại']) await expect(page.getByText(l, { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /Nhắc người trực sau/ })).toContainText('15 phút')
  await page.getByText('Chăm sóc khách', { exact: true }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: /Gom tin trong/ }).scrollIntoViewIfNeeded()
  await shots(page, 'chi-tiet-kenh')
  await page.getByRole('button', { name: /Giờ làm việc/ }).click()
  const hours = page.getByRole('dialog', { name: 'Giờ làm việc' })
  await expect(hours.getByText('Cả ngày')).toBeVisible()
  await shots(page, 'gio-lam-viec')
  // Giờ làm việc bắt đầu sau 2 giờ nữa, kết thúc sau 3 giờ: bây giờ là ngoài giờ.
  await hours.getByRole('switch', { name: 'Cả ngày' }).uncheck()
  await hours.getByLabel('Từ').fill(vn(2))
  await hours.getByLabel('Đến').fill(vn(3))
  await hours.getByRole('button', { name: 'Lưu' }).click()
  await expect(hours).toBeHidden()
  await expect(page.getByRole('button', { name: /Giờ làm việc/ })).toContainText(`${vn(2)} – ${vn(3)}`)
  // Ngoài giờ: Bot vẫn trả lời (mặc định) để lượt khách chạy tới tool handoff.

  // Khách xin đổi áo: bot gọi handoff → hội thoại Cần người, nhãn lý do ở danh sách.
  await ctl('dm', { chatId: 701, name: 'Chị Hạnh', text: 'cho chị hỏi đổi áo size L' })
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await page.getByRole('link', { name: /Hội thoại khách/ }).click()
  // Lượt khách mất vài giây (gom tin 5 giây): mở tab Cần người rồi chờ dòng xuất hiện (danh sách làm mới mỗi 10 giây).
  await page.getByRole('tab', { name: /Cần người/ }).click()
  const row = page.locator('.ib-row', { hasText: 'Chị Hạnh' })
  await expect(row.getByText('Khách xin gặp người')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('group', { name: 'Lọc theo lý do' }).getByRole('button', { name: 'Khách xin gặp người' })).toBeVisible()
  await shots(page, 'danh-sach')
  await row.click()

  // Thẻ chuyển người; ngoài giờ có dải và nhãn.
  const card = page.getByRole('region', { name: 'Bot chuyển cho bạn' })
  await expect(card).toBeVisible()
  await expect(card.getByText('Chị Hạnh hỏi đổi áo size L đã mua tuần trước.')).toBeVisible()
  await expect(page.getByText('Ngoài giờ làm việc')).toBeVisible()
  await shots(page, 'the-chuyen-nguoi')
  if (SHOTS) await shotsWithFakeVoice(page, 'tin-thoai')
  await card.getByRole('button', { name: 'Dùng câu này' }).click()
  const box = page.getByPlaceholder('Trả lời thay bot')
  await expect(box).toHaveValue(/xin mã đơn/)
  await expect(page.getByText('Bot đang chờ bạn gõ xong')).toBeVisible()
  // Chỉ điền, chưa gửi.
  expect((await sentTexts()).some((s) => s.chatId === '701' && /xin mã đơn/.test(s.text ?? ''))).toBe(false)
  await shots(page, 'cho-go-xong')
  await page.getByRole('button', { name: 'Gửi', exact: true }).click()
  await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === '701' && /xin mã đơn/.test(s.text ?? '')), { timeout: 15_000 }).toBe(true)
  // Người trực đã trả lời: thẻ biến mất.
  await expect(card).toBeHidden()

  // Admin tắt Chăm sóc khách: hộp xác nhận, "Huỷ" không tắt, "Tắt" mới tắt.
  await page.goto('/admin/module')
  const feat = page.getByRole('region', { name: 'Module' })
  await expect(feat.getByText('Chăm sóc khách')).toBeVisible()
  await feat.scrollIntoViewIfNeeded()
  await shots(page, 'admin-module')
  await feat.getByRole('switch', { name: /Chăm sóc khách/ }).click()
  const ask = page.getByRole('alertdialog', { name: 'Tắt Chăm sóc khách?' })
  await expect(ask).toBeVisible()
  await shots(page, 'tat-xac-nhan')
  await ask.getByRole('button', { name: 'Huỷ' }).click()
  await expect(feat.getByRole('switch', { name: /Chăm sóc khách/ })).toBeChecked()
  await feat.getByRole('switch', { name: /Chăm sóc khách/ }).click()
  await page.getByRole('alertdialog', { name: 'Tắt Chăm sóc khách?' }).getByRole('button', { name: 'Tắt' }).click()
  await expect(feat.getByRole('switch', { name: /Chăm sóc khách/ })).not.toBeChecked()

  // Thanh icon mất mục Hội thoại khách; Cài đặt → Kênh báo đang tắt.
  await expect(page.getByRole('link', { name: /Hội thoại khách/ })).toHaveCount(0, { timeout: 30_000 })
  await settings(page, 'channels')
  await expect(page.getByText('Chăm sóc khách đang tắt')).toBeVisible()
  await expect(page.getByText(/Quản trị công ty bật lại ở Quản trị → Module/)).toBeVisible()
  await shots(page, 'kenh-tat')
  await page.getByRole('button', { name: 'Đóng cài đặt' }).click()

  // Bật lại: không cần xác nhận; mục và kênh trở lại, dữ liệu còn nguyên.
  await page.goto('/admin/module')
  await page.getByRole('region', { name: 'Module' }).getByRole('switch', { name: /Chăm sóc khách/ }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Hội thoại khách/ })).toBeVisible({ timeout: 30_000 })
  await settings(page, 'channels')
  await expect(page.locator('.ch-row', { hasText: 'Shop An Phát' })).toBeVisible()

  // Dọn: gỡ kênh để token Telegram giả dùng được cho spec khác (customer-care-inbox.spec.ts nối cùng token).
  await page.locator('.ch-row', { hasText: 'Shop An Phát' }).click()
  await page.getByRole('button', { name: 'Xoá kênh' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Xoá' }).click()
  await expect(page.locator('.ch-row', { hasText: 'Shop An Phát' })).toHaveCount(0)
})
