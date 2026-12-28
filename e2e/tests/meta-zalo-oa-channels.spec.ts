import { expect, type Page, test } from '@playwright/test'
import { inviteMember, onboard, signUp } from './helpers.ts'

// GĐ 6E2: Messenger + Instagram và Zalo OA nối bằng cửa sổ đăng nhập với hai máy chủ giả (Meta, Zalo OA) chạy ở global-setup; test điều khiển qua /_ctl/*.
// Cả tệp dùng chung một công ty (Lan là quản trị); các test chạy lần lượt. Email riêng để không đụng bot-channels.spec.ts.
const ctl = (base: string) => async (op: string, body: unknown = {}) => (await fetch(`${base}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const metaCtl = ctl(process.env.ARIS_E2E_META_URL!)
const zoCtl = ctl(process.env.ARIS_E2E_ZO_URL!)
const REPLY = 'Dạ áo thun giá 150.000đ ạ.'
const LAN = 'lan@anphat-e2.vn'
const MINH = 'minh@anphat-e2.vn'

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

const settings = (p: Page, s: string) => p.goto(`${new URL(p.url()).pathname}?settings=${s}`)
const botIdOf = (p: Page) => /\/app\/([^/?]+)/.exec(p.url())![1]!
const dlgOf = (p: Page, name: string) => p.getByRole('dialog', { name })

let lan: Page
let botId = ''

test.describe.configure({ mode: 'serial' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  const a = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  lan = await a.newPage()
  await signUp(lan, 'Lan', LAN)
  await onboard(lan)
  await inviteMember(lan, MINH)
  const b = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const minh = await b.newPage()
  await signUp(minh, 'Minh', MINH)
  await minh.getByRole('button', { name: 'Công việc' }).click()
  await minh.getByRole('button', { name: '2–10' }).click()
  await minh.getByRole('button', { name: 'Tiếp tục' }).click()
  await expect(minh.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await minh.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(minh.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  // Space chung "Kinh doanh" có Minh, rồi bot Tín (model giả) trong space đó, như bot-channels.spec.ts.
  await lan.goto('/')
  await lan.getByRole('button', { name: 'Tạo mới' }).click()
  await lan.getByRole('menuitem', { name: 'Space mới' }).click()
  const ns = lan.getByRole('dialog', { name: 'Space mới' })
  await ns.getByLabel('Tên space').fill('Kinh doanh')
  await ns.getByRole('checkbox', { name: 'Minh' }).check()
  await ns.getByRole('button', { name: 'Tạo space' }).click()
  await expect(ns).toHaveCount(0)
  await lan.goto('/')
  await lan.getByRole('button', { name: 'Tạo mới' }).click()
  await lan.getByRole('menuitem', { name: 'Bot mới' }).click()
  await lan.getByLabel('Tên bot').fill('Tín')
  await lan.getByLabel('Space', { exact: true }).selectOption({ label: 'Kinh doanh' })
  await lan.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(lan.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  await lan.getByRole('button', { name: 'Chọn model' }).click()
  await lan.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(lan.getByRole('button', { name: 'Chế độ duyệt: Chỉ việc rủi ro' })).toBeVisible()
  botId = botIdOf(lan)
  await b.close()
})

/** Bấm nút mở cửa sổ đăng nhập; máy giả tự chuyển về callback, trang callback gửi kết quả rồi tự đóng. */
async function loginPopup(p: Page, button: string) {
  const popup = p.waitForEvent('popup')
  await p.getByRole('button', { name: button }).click()
  const w = await popup
  await w.waitForEvent('close', { timeout: 20_000 })
}

test('Messenger + Instagram: nối bằng Facebook (chọn Page + Instagram), khách nhắn → bot trả lời; khách nhắn 2 ngày trước → Cần người, người trực gửi có HUMAN_AGENT', async () => {
  test.setTimeout(240_000)
  // Kênh mới nhận bot đang mở (Tín, model giả).
  await lan.goto(`/app/${botId}`)
  await settings(lan, 'channels')
  await lan.getByRole('button', { name: 'Nối kênh' }).click()
  await lan.getByRole('menuitem', { name: /Messenger/ }).hover()
  await shots(lan, 'e2-chon-kenh')
  await lan.getByRole('menuitem', { name: /Messenger/ }).click()
  const dlg = dlgOf(lan, 'Nối Messenger')
  await shots(lan, 'e2-noi-facebook')
  await loginPopup(lan, 'Nối bằng Facebook')
  await dlg.getByRole('checkbox', { name: 'An Phát Shop' }).check()
  await dlg.getByRole('checkbox', { name: '@anphat.shop · Instagram' }).check()
  await shots(lan, 'e2-chon-page')
  await dlg.getByRole('button', { name: 'Nối các kênh đã chọn' }).click()
  await expect(lan.getByRole('heading', { name: 'An Phát Shop' })).toBeVisible({ timeout: 20_000 })
  expect(await lan.content()).not.toContain('page-token-1001')

  await metaCtl('profile', { id: 'psid-quan', name: 'Anh Quân' })
  await metaCtl('dm', { pageId: '1001', psid: 'psid-quan', text: 'Messenger hỏi giá áo thun' })
  const sent = async () => (await metaCtl('sent')) as Array<{ recipient: string; text?: string; messagingType: string; tag?: string }>
  await expect.poll(async () => (await sent()).some((s) => s.recipient === 'psid-quan' && s.text === REPLY && s.messagingType === 'RESPONSE'), { timeout: 40_000 }).toBe(true)

  await metaCtl('profile', { id: 'psid-hanh', name: 'Chị Hạnh' })
  await metaCtl('dm', { pageId: '1001', psid: 'psid-hanh', text: 'Messenger hỏi giá hôm kia', at: Date.now() - 49 * 3_600_000 })
  // Hội thoại sang Cần người sau lượt bot (bot không được gửi khi quá 24 giờ): chờ dòng có ở tab Cần người, kèm nhãn lý do, rồi mới mở, để ảnh có dòng chọn.
  await expect(async () => {
    await lan.goto('/app/inbox')
    const needs = lan.getByRole('tab', { name: /Cần người/ })
    await needs.click()
    await expect(needs).toHaveAttribute('aria-selected', 'true')
    await expect(lan.locator('.ib-row', { hasText: 'Chị Hạnh' }).filter({ hasText: 'Hết khung trả lời' })).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 40_000 })
  await lan.locator('.ib-row', { hasText: 'Chị Hạnh' }).click()
  await expect(lan.getByText('Chỉ người trực trả lời được, còn 5 ngày')).toBeVisible()
  await shots(lan, 'e2-thoi-han')
  await lan.getByPlaceholder('Trả lời thay bot').fill('Dạ em Lan đây ạ')
  await lan.getByRole('button', { name: 'Gửi', exact: true }).click()
  await expect.poll(async () => (await sent()).some((s) => s.recipient === 'psid-hanh' && s.text === 'Dạ em Lan đây ạ' && s.messagingType === 'MESSAGE_TAG' && s.tag === 'HUMAN_AGENT'), { timeout: 30_000 }).toBe(true)
})

test('Zalo OA: nối bằng Zalo, khách nhắn → bot trả lời; hết 8 tin miễn phí → người trực gửi phải xác nhận tính phí', async () => {
  test.setTimeout(240_000)
  await lan.goto(`/app/${botId}`)
  await settings(lan, 'channels')
  await lan.getByRole('button', { name: 'Nối kênh' }).click()
  await lan.getByRole('menuitem', { name: /Zalo OA/ }).click()
  const dlg = dlgOf(lan, 'Nối Zalo OA')
  await shots(lan, 'e2-noi-zalo-oa')
  await loginPopup(lan, 'Nối bằng Zalo')
  await expect(dlg.getByText('An Phát CSKH')).toBeVisible(); await expect(dlg.getByText('Đã nối')).toBeVisible()
  await dlg.getByRole('button', { name: 'Đóng' }).click()
  await expect(lan.getByRole('heading', { name: 'An Phát CSKH' })).toBeVisible({ timeout: 20_000 })
  await expect(lan.getByText(/Mã Zalo hết hạn sau \d+ ngày/)).toBeVisible()
  await shots(lan, 'e2-chi-tiet-zalo-oa')

  await zoCtl('user', { id: 'zu-hanh', name: 'Chị Hạnh' })
  await zoCtl('dm', { userId: 'zu-hanh', text: 'Zalo OA hỏi giá áo thun' })
  const zsent = async () => (await zoCtl('sent')) as Array<{ userId: string; text?: string }>
  await expect.poll(async () => (await zsent()).some((s) => s.userId === 'zu-hanh' && s.text === REPLY), { timeout: 40_000 }).toBe(true)
  // 1 tin bot + 7 tin OA gõ từ Zalo = 8 tin miễn phí đã dùng.
  for (let i = 1; i <= 7; i++) await zoCtl('echo', { userId: 'zu-hanh', text: `Tin OA ${i}` })
  await lan.goto('/app/inbox')
  await lan.locator('.ib-row', { hasText: 'Chị Hạnh' }).filter({ hasText: 'Zalo OA' }).click({ timeout: 30_000 })
  // Hết lượt miễn phí: dòng thời hạn nói rõ Zalo tính phí; tin OA gõ thẳng từ Zalo đứng tên "Gõ từ Zalo OA".
  await expect(lan.getByText(/^Zalo tính phí mỗi tin, còn \d+ ngày để trả lời$/)).toBeVisible()
  await expect(lan.getByText('Gõ từ Zalo OA').first()).toBeVisible()
  await lan.getByPlaceholder('Trả lời thay bot').fill('Dạ em gửi báo giá')
  await lan.getByRole('button', { name: 'Gửi', exact: true }).click()
  const box = lan.getByRole('alertdialog', { name: 'Tin này Zalo tính phí' })
  await expect(box.getByText('Khách nhắn đã quá 48 giờ, hoặc OA đã gửi đủ 8 tin miễn phí.')).toBeVisible()
  await shots(lan, 'e2-tinh-phi')
  await box.getByRole('button', { name: 'Gửi' }).click()
  await expect.poll(async () => (await zsent()).some((s) => s.text === 'Dạ em gửi báo giá'), { timeout: 30_000 }).toBe(true)
})
