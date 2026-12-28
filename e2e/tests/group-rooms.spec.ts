import { expect, type Page, test } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

// GĐ 6E3 Phòng nhóm, bản vẽ docs/design/cham-soc-khach (e3-*). Telegram giả có hai bot Mai, Tín (global-setup.ts).
const tgCtl = async (op: string, body: unknown = {}) => (await fetch(`${process.env.ARIS_E2E_TG_URL!}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const G = { chatId: -100777, title: 'Khách sỉ An Phát' }
// Telegram giả dùng chung cả lượt e2e: chỉ lấy tin gửi vào nhóm của spec này (spec khác, như cham-soc-khach, gửi cùng câu vào chat khác).
const sent = async () => ((await tgCtl('sent')) as Array<{ chatId: string; text?: string; bot?: string }>).filter((s) => s.chatId === String(G.chatId))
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

let lan: Page
test.describe.configure({ mode: 'serial' })

async function newBot(p: Page, name: string) {
  await p.goto('/')
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Bot mới' }).click()
  await p.getByLabel('Tên bot').fill(name)
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
  await p.getByRole('button', { name: 'Chọn model' }).click()
  await p.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
}
async function connectTelegram(p: Page, token: string, name: string) {
  await settings(p, 'channels')
  await p.getByRole('button', { name: 'Nối kênh' }).click()
  await p.getByRole('menuitem', { name: /Telegram/ }).click()
  const dlg = p.getByRole('dialog', { name: 'Nối Telegram' })
  await dlg.getByLabel('Token từ BotFather').fill(token)
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  await expect(p.getByRole('heading', { name })).toBeVisible({ timeout: 20_000 })
  await p.getByRole('button', { name: 'Đóng cài đặt' }).click()
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  lan = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  await signUp(lan, 'Lan', 'lan@anphat-e3.vn')
  await onboard(lan)
  await newBot(lan, 'Mai'); await connectTelegram(lan, process.env.ARIS_E2E_TG_MAI!, 'Mai An Phát')
  await newBot(lan, 'Tín'); await connectTelegram(lan, process.env.ARIS_E2E_TG_TIN!, 'Tín Kỹ thuật')
})

test('hai bot cùng nhóm: duyệt Mai tạo phòng, Tín "Vào phòng sẵn có", một dòng phòng; nhắc Mai thì Mai trả lời bằng tài khoản Mai', async () => {
  test.setTimeout(240_000)
  await tgCtl('botJoin', { username: 'mai_anphat_bot', ...G })
  await lan.goto('/app/inbox')
  await lan.getByRole('tab', { name: /Nhóm chờ duyệt/ }).click()
  await lan.locator('.ib-row', { hasText: G.title }).click({ timeout: 30_000 })
  await lan.locator('.ib-conv-name').click()
  const side = lan.getByRole('complementary', { name: 'Thông tin hội thoại' })
  await side.getByLabel('Bot').selectOption({ label: 'Mai' })
  await side.getByRole('button', { name: 'Duyệt' }).click()
  // Chờ duyệt xong (hàng rời tab Nhóm chờ duyệt) rồi mới cho bot thứ hai vào nhóm.
  await expect(lan.locator('.ib-row', { hasText: G.title })).toHaveCount(0, { timeout: 15_000 })
  await tgCtl('botJoin', { username: 'tin_kythuat_bot', ...G })
  await lan.getByRole('tab', { name: /Nhóm chờ duyệt/ }).click()
  await lan.locator('.ib-row', { hasText: G.title }).filter({ hasText: 'Chờ duyệt' }).click({ timeout: 30_000 })
  await lan.locator('.ib-conv-name').waitFor()
  await lan.waitForTimeout(500)
  if (!(await side.isVisible())) await lan.locator('.ib-conv-name').click()
  await expect(side.getByText(`Vào phòng sẵn có ${G.title}`)).toBeVisible()
  await side.getByLabel('Bot').selectOption({ label: 'Tín' })
  await shots(lan, 'e3-vao-phong')
  await side.getByRole('button', { name: 'Duyệt' }).click()
  await lan.getByRole('tab', { name: /Tất cả/ }).click()
  await expect(lan.locator('.ib-row', { hasText: G.title })).toHaveCount(1)

  await tgCtl('groupAll', { ...G, fromId: 901, name: 'Anh Quân', text: 'giá sỉ bàn gỗ?', mentions: ['mai_anphat_bot'], messageId: 9001 })
  await expect.poll(async () => (await sent()).some((s) => s.bot === 'mai_anphat_bot' && s.text === 'Dạ giá sỉ từ 10 bộ giảm 8% ạ.'), { timeout: 40_000 }).toBe(true)
  expect((await sent()).filter((s) => s.text === 'Dạ giá sỉ từ 10 bộ giảm 8% ạ.')).toHaveLength(1)
})

test('khối Phòng: đổi bot chính qua menu, "Mọi tin" có dòng privacy, gom 6 giờ, đánh dấu tự động; Mai chuyển lượt cho Tín', async () => {
  test.setTimeout(240_000)
  await lan.goto('/app/inbox')
  await lan.locator('.ib-row', { hasText: G.title }).click()
  await lan.locator('.ib-conv-name').click()
  const roomBlock = lan.getByRole('region', { name: 'Phòng' })
  await roomBlock.getByRole('button', { name: /Tín/ }).click()
  await roomBlock.getByRole('menuitem', { name: 'Đặt làm bot chính' }).click()
  await expect(roomBlock.locator('.ib-room-bot', { hasText: 'Tín' }).getByText('Bot chính')).toBeVisible()
  await roomBlock.getByRole('button', { name: /Mai/ }).click()
  await roomBlock.getByRole('menuitem', { name: 'Đặt làm bot chính' }).click()
  await expect(roomBlock.locator('.ib-room-bot', { hasText: 'Mai' }).getByText('Bot chính')).toBeVisible()
  await roomBlock.getByRole('button', { name: 'Mọi tin' }).click()
  await expect(roomBlock.getByText('Bot chính cần tắt privacy mode (BotFather) hoặc là quản trị nhóm để đọc mọi tin.')).toBeVisible()
  await roomBlock.getByLabel('Hướng dẫn phòng').fill('Chỉ báo giá sỉ, không hứa ngày giao.')
  await roomBlock.getByLabel('Người gửi tự động').selectOption('digest:6')
  await expect(roomBlock.getByLabel('Người gửi tự động')).toHaveValue('digest:6')

  await tgCtl('groupAll', { ...G, fromId: 777, name: 'Bot đơn hàng', text: 'Đơn #12 đã giao', messageId: 9002 })
  await lan.locator('.ib-msg', { hasText: 'Đơn #12 đã giao' }).getByRole('button', { name: 'Đánh dấu là tự động' }).click({ timeout: 30_000 })
  await expect(roomBlock.getByRole('button', { name: 'Bỏ đánh dấu Bot đơn hàng' })).toBeVisible()

  await tgCtl('groupAll', { ...G, fromId: 901, name: 'Anh Quân', text: 'máy in kẹt giấy', mentions: ['mai_anphat_bot'], messageId: 9003 })
  await expect.poll(async () => (await sent()).some((s) => s.bot === 'mai_anphat_bot' && s.text === 'Để @Tín bên kỹ thuật giúp anh'), { timeout: 40_000 }).toBe(true)
  await expect.poll(async () => (await sent()).some((s) => s.bot === 'tin_kythuat_bot' && s.text === 'Dạ em Tín xem máy in giúp anh, anh gửi em mã máy nhé.'), { timeout: 40_000 }).toBe(true)
  // Trong khung chat (dòng hộp thư cũng có thể đang xem trước câu này).
  await expect(lan.locator('.ib-msg', { hasText: 'Để @Tín bên kỹ thuật giúp anh' })).toBeVisible({ timeout: 20_000 })
  // Mai trả lời giá sỉ đúng một lần: lượt sau (tin "Đơn #12", "máy in") không lặp câu trong ngữ cảnh phòng.
  expect((await sent()).filter((s) => s.text === 'Dạ giá sỉ từ 10 bộ giảm 8% ạ.')).toHaveLength(1)
  expect((await sent()).filter((s) => s.text?.startsWith('OK: '))).toHaveLength(0)
  await shots(lan, 'e3-phong')
})
