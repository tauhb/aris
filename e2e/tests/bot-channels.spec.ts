import { expect, type Page, test } from '@playwright/test'
import { inviteMember, onboard, setAskMode, signUp } from './helpers.ts'

// GĐ 6E1: Zalo Bot, Slack, Lark nối bằng giao diện với ba máy chủ giả. Zalo Bot giả chạy ở global-setup; Slack và Lark giả chạy trong tiến trình channels.
// Cả tệp dùng chung một công ty (Lan là quản trị, Minh là thành viên); các test chạy lần lượt.
const post = async (base: string, op: string, body: unknown = {}) => (await fetch(`${base}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const zbCtl = (op: string, body?: unknown) => post(process.env.ARIS_E2E_ZB_URL!, op, body)
const slackCtl = (op: string, body?: unknown) => post(process.env.ARIS_E2E_SLACK_URL!, op, body)
const larkCtl = (op: string, body?: unknown) => post(process.env.ARIS_E2E_LARK_URL!, op, body)
const SLACK_BOT = 'xoxb-1000000001-gia-e2e-khong-dung-that'
const SLACK_APP = 'xapp-1-A0000000001-gia-e2e-khong-dung-that'
const LARK_ID = 'cli_a1b2c3d4e5f60718'
const LARK_SECRET = 'S'.repeat(32)
const LAN = 'lan@anphat-e1.vn'
const MINH = 'minh@anphat-e1.vn'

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
let minh: Page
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
  minh = await b.newPage()
  await signUp(minh, 'Minh', MINH)
  await minh.getByRole('button', { name: 'Công việc' }).click()
  await minh.getByRole('button', { name: '2–10' }).click()
  await minh.getByRole('button', { name: 'Tiếp tục' }).click()
  await expect(minh.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await minh.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(minh.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  // Chế độ Thành viên chỉ nhận người ở space của kênh: Lan lập space chung có Minh, rồi bot Tín (model giả, chế độ Hỏi) trong space đó.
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
  await setAskMode(lan, 'Tín')
  botId = botIdOf(lan)
})

async function openConnect(p: Page, item: RegExp) {
  await settings(p, 'channels')
  await p.getByRole('button', { name: 'Nối kênh' }).click()
  await p.getByRole('menuitem', { name: item }).click()
}

test('Zalo Bot: nối bằng token, khách nhắn qua webhook, bot trả lời', async () => {
  test.setTimeout(180_000)
  await settings(lan, 'channels')
  await lan.getByRole('button', { name: 'Nối kênh' }).click()
  await shots(lan, 'e1-chon-kenh')
  await lan.getByRole('menuitem', { name: /Zalo Bot/ }).click()
  const dlg = dlgOf(lan, 'Nối Zalo Bot')
  await dlg.getByLabel('Token từ Zalo Bot Manager').fill(process.env.ARIS_E2E_ZB_TOKEN!)
  await shots(lan, 'e1-noi-zalo-bot')
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  await expect(lan.getByRole('heading', { name: 'Shop An Phát Bot' })).toBeVisible({ timeout: 20_000 })
  expect(await lan.content()).not.toContain(process.env.ARIS_E2E_ZB_TOKEN!)
  await shots(lan, 'e1-chi-tiet-zalo-bot')

  await zbCtl('dm', { chatId: 'u1', name: 'Chị Hạnh', text: 'Zalo Bot hỏi giá áo thun' })
  await expect.poll(async () => ((await zbCtl('sent')) as Array<{ chatId: string; text?: string }>).some((s) => s.chatId === 'u1' && s.text === 'Dạ áo thun giá 150.000đ ạ.'), { timeout: 40_000 }).toBe(true)
})

test('Slack chế độ Thành viên: Minh nhắn DM, thread riêng "qua Slack", thẻ duyệt có nút, Lan bấm bị từ chối, Minh bấm thì thẻ đổi', async () => {
  test.setTimeout(240_000)
  await openConnect(lan, /Slack/)
  const dlg = dlgOf(lan, 'Nối Slack')
  await dlg.getByLabel('Bot token (xoxb-…)').fill(SLACK_BOT)
  await dlg.getByLabel('App token (xapp-…)').fill(SLACK_APP)
  await shots(lan, 'e1-noi-slack')
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  await expect(lan.getByRole('button', { name: 'Thành viên công ty' })).toBeVisible({ timeout: 20_000 })
  await lan.getByRole('button', { name: 'Thành viên công ty' }).click()
  const bat = lan.getByRole('alertdialog', { name: 'Bật chế độ Thành viên?' })
  await expect(bat).toBeVisible()
  await shots(lan, 'e1-bat-thanh-vien')
  await bat.getByRole('button', { name: 'Bật', exact: true }).click()
  await expect(lan.getByRole('button', { name: 'Thành viên công ty' })).toHaveAttribute('aria-pressed', 'true')
  await shots(lan, 'e1-chi-tiet-slack')

  await slackCtl('user', { id: 'U-minh', name: 'Minh', email: MINH }); await slackCtl('user', { id: 'U-lan', name: 'Lan', email: LAN })
  await slackCtl('dm', { user: 'U-minh', text: 'Gửi báo giá cho chị Hạnh' })
  const posted = async () => (await slackCtl('posted')) as Array<{ method: string; ts: string; channel: string; text?: string; blocks?: Array<{ elements?: Array<{ value?: string }> }> }>
  await expect.poll(async () => (await posted()).some((p) => JSON.stringify(p.blocks ?? '').includes('Cho phép một lần')), { timeout: 60_000 }).toBe(true)
  await settings(lan, 'channels')
  await lan.locator('.ch-row', { hasText: 'An Phát Team' }).click()
  await expect(lan.locator('.ch-link-row', { hasText: 'Minh' })).toBeVisible()
  await shots(lan, 'e1-chi-tiet-thanh-vien')

  const card = (await posted()).findLast((p) => p.method === 'chat.postMessage' && JSON.stringify(p.blocks ?? '').includes('Cho phép'))!
  const value = card.blocks!.flatMap((b) => b.elements ?? []).find((e) => e.value?.endsWith('|once'))!.value!
  await slackCtl('click', { user: 'U-lan', channel: card.channel, messageTs: card.ts, value })
  await expect.poll(async () => (await posted()).some((p) => p.method === 'chat.postEphemeral' && p.text === 'Chỉ Minh bấm được nút này.')).toBe(true)

  await minh.goto(`/app/${botId}`)
  await expect(minh.getByText('qua Slack').first()).toBeVisible({ timeout: 20_000 })
  await expect(minh.getByText('Đã gửi nút duyệt sang Slack')).toBeVisible()
  await shots(minh, 'e1-chat-qua-slack')

  await slackCtl('click', { user: 'U-minh', channel: card.channel, messageTs: card.ts, value })
  await expect.poll(async () => (await posted()).some((p) => p.method === 'chat.update' && p.ts === card.ts && JSON.stringify(p.blocks).includes('Đã')), { timeout: 30_000 }).toBe(true)
  // Người ngoài: một câu từ chối.
  await slackCtl('user', { id: 'U-la', name: 'Lạ', email: 'la@ngoai.vn' }); await slackCtl('dm', { user: 'U-la', text: 'hi' })
  await expect.poll(async () => (await posted()).filter((p) => p.text === 'Bạn chưa là thành viên aris của công ty này.').length).toBe(1)
})

test('Lark chế độ Khách: nối (Feishu), khách nhắn vào hộp thư; hội thoại Slack thành viên không hiện', async () => {
  test.setTimeout(180_000)
  await openConnect(lan, /Lark/)
  const dlg = dlgOf(lan, 'Nối Lark')
  await dlg.getByRole('button', { name: 'Feishu' }).click()
  await dlg.getByLabel('App ID').fill(LARK_ID); await dlg.getByLabel('App Secret').fill(LARK_SECRET)
  await shots(lan, 'e1-noi-lark')
  await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
  await expect(lan.getByRole('heading', { name: 'Tín An Phát' })).toBeVisible({ timeout: 20_000 })
  await shots(lan, 'e1-chi-tiet-lark')
  await larkCtl('user', { openId: 'ou_hanh', name: 'Chị Hạnh' })
  await larkCtl('dm', { openId: 'ou_hanh', text: 'Shop ơi' })
  await lan.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await lan.getByRole('link', { name: /Hội thoại khách/ }).click()
  await lan.getByRole('tab', { name: /Tất cả/ }).click()
  await expect(lan.locator('.ib-row').first()).toBeVisible({ timeout: 40_000 })
  // Hộp thư có khách của Zalo Bot (test 1) và của Lark; không có dòng nào của Minh (kênh Slack ở chế độ Thành viên).
  await expect(lan.locator('.ib-row', { hasText: 'Chị Hạnh' })).toHaveCount(2)
  await expect(lan.locator('.ib-row', { hasText: 'Tín An Phát' })).toHaveCount(1)
  await expect(lan.locator('.ib-row', { hasText: 'Minh' })).toHaveCount(0)
  await shots(lan, 'e1-hop-thu')
})

test('6E3: nhóm Slack Thành viên — danh sách nhóm, bật Phòng (chủ phòng Lan), "Mọi tin" có hộp xác nhận rồi bot nhắn câu báo vào nhóm', async () => {
  test.setTimeout(180_000)
  await slackCtl('chan', { id: 'C-kd', name: 'kinh-doanh' }); await slackCtl('chan', { id: 'C-kt', name: 'ky-thuat' })
  await slackCtl('channel', { channel: 'C-kd', user: 'U-minh', text: 'chào cả nhà' })
  await slackCtl('channel', { channel: 'C-kt', user: 'U-minh', text: 'máy in lỗi' })
  // Lan làm chủ phòng: cần đã gắn tài khoản Slack (nhắn bot một lần).
  await slackCtl('dm', { user: 'U-lan', text: 'chào' })
  await settings(lan, 'channels')
  await lan.locator('.ch-row', { hasText: 'An Phát Team' }).click()
  await expect(lan.locator('.ch-link-row', { hasText: 'Lan' })).toBeVisible({ timeout: 30_000 })
  await expect(lan.getByText('Nhóm bot đang ở')).toBeVisible()
  await lan.getByRole('switch', { name: 'Phòng #kinh-doanh' }).click()
  await expect(lan.getByRole('switch', { name: 'Phòng #kinh-doanh' })).toBeChecked()
  await expect(lan.getByLabel('Chủ phòng')).toBeVisible()
  await expect(lan.getByRole('switch', { name: 'Phòng #ky-thuat' })).not.toBeChecked()
  await shots(lan, 'e3-nhom-thanh-vien')
  // Chủ phòng người khác: dòng có nhãn "Chờ nhận"; chưa nhận thì không bật được "Mọi tin".
  await lan.getByLabel('Chủ phòng').selectOption({ label: 'Minh' })
  await expect(lan.getByText('Chờ nhận')).toBeVisible()
  await shots(lan, 'e3-cho-nhan')
  // Minh nhận ở Cài đặt → Kênh (khối "Bạn được chọn làm chủ phòng ...").
  await settings(minh, 'channels')
  await expect(minh.getByText('Bạn được chọn làm chủ phòng #kinh-doanh')).toBeVisible({ timeout: 30_000 })
  await shots(minh, 'e3-nhan-chu-phong')
  await minh.getByRole('button', { name: 'Nhận', exact: true }).click()
  await expect(minh.getByText('Bạn được chọn làm chủ phòng #kinh-doanh')).toHaveCount(0)
  await settings(lan, 'channels')
  await lan.locator('.ch-row', { hasText: 'An Phát Team' }).click()
  await expect(lan.getByLabel('Chủ phòng')).toBeVisible({ timeout: 30_000 })
  await expect(lan.getByText('Chờ nhận')).toHaveCount(0)
  await lan.getByRole('button', { name: 'Mọi tin' }).click()
  const dlg = lan.getByRole('alertdialog', { name: 'Cho bot đọc mọi tin?' })
  await expect(dlg.getByText('Bot sẽ nhắn vào #kinh-doanh rằng bot đọc mọi tin trong nhóm.')).toBeVisible()
  await shots(lan, 'e3-cho-doc-moi-tin')
  await dlg.getByRole('button', { name: 'Bật', exact: true }).click()
  const posted = async () => (await slackCtl('posted')) as Array<{ channel: string; text?: string }>
  await expect.poll(async () => (await posted()).some((p) => p.channel === 'C-kd' && p.text === 'Bot sẽ đọc mọi tin trong nhóm này'), { timeout: 30_000 }).toBe(true)
})
