import { expect, type Locator, type Page, test } from '@playwright/test'
import { fakeProviders, inviteMember, onboard, setTheme, signUp } from './helpers.ts'

// GĐ 5A Kết nối, bản vẽ docs/design/ket-noi. Google OAuth và Composio giả ở global-setup.ts (startConnectFakes); kịch bản model ở scriptConnect.
// CONNECT_SHOTS: thư mục chụp ảnh so bản vẽ (1440 và 390, sáng và tối); không đặt thì không chụp.
const SHOTS = process.env.CONNECT_SHOTS
const LAN = 'lan-kn@anphat.vn'

async function shot(p: Page, name: string, dark = true) {
  if (!SHOTS) return
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
  if (!dark) return
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(300)
}
/** Ảnh 1440 rồi 390 (điện thoại), về lại 1440. */
async function shots(p: Page, name: string) {
  await shot(p, `${name}-1440`)
  if (!SHOTS) return
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await shot(p, `${name}-390`)
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
}

/** Bấm nút mở cửa sổ đăng nhập, chờ cửa sổ tự đóng sau khi nối xong. */
async function connectVia(p: Page, button: Locator) {
  const popup = p.waitForEvent('popup')
  await button.click()
  const w = await popup
  await w.waitForEvent('close', { timeout: 20_000 })
}

async function openSettings(p: Page, section: string, heading: string) {
  await p.goto(`${new URL(p.url()).pathname}?settings=${section}`)
  const st = p.getByRole('dialog', { name: 'Cài đặt' })
  await expect(st.getByRole('heading', { name: heading, exact: true })).toBeVisible()
  return st
}

/** GĐ 7 P1: Kết nối là mục của trang Skills và Kết nối; trả vùng nội dung của trang. */
async function openConnections(p: Page) {
  await p.goto('/app/skills/connections')
  await expect(p.getByRole('heading', { level: 1, name: 'Kết nối của tôi' })).toBeVisible()
  return p.locator('.pg-main')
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

test('kết nối: công ty đặt Google và Composio, nối qua cửa sổ đăng nhập, thẻ Nối, thẻ duyệt Gmail, nhóm chat, ngăn bot, Models', async ({ browser }) => {
  test.setTimeout(480_000)
  const web = process.env.ARIS_E2E_WEB!
  let who = 'minhanh-kn@anphat.vn'

  // 1. Minh Anh (quản trị) đăng ký, mời Lan.
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await fakeProviders(ctxA, () => who)
  const a = await ctxA.newPage()
  await signUp(a, 'Minh Anh', 'minhanh-kn@anphat.vn')
  await onboard(a)
  await setTheme(a, 'light')
  await inviteMember(a, LAN)

  // 2. Trang Skills và Kết nối → Kết nối của tôi: quản trị có dòng Quản trị công ty; chưa có khoá Composio thì có câu thêm khoá.
  let st = await openConnections(a)
  await expect(a.getByRole('region', { name: 'Mục skills và kết nối' }).getByRole('link', { name: /^Kết nối của tôi/ })).toHaveAttribute('aria-current', 'page')
  await expect(st.getByText('Bot dùng kết nối của bạn khi làm việc trong thread của bạn. Mật khẩu và token không đi qua bot.')).toBeVisible()
  await expect(st.getByText(/Công ty chưa bật Composio nên chưa nối được Slack, HubSpot và các app khác/)).toBeVisible()
  await expect(st.getByRole('button', { name: /Quản trị công ty/ })).toBeVisible()
  await expect(st.getByRole('button', { name: /Kết nối của công ty/ })).toHaveCount(0)

  // 3. Thiết lập kết nối của công ty (trang quản trị → Kết nối công ty): khoá trống, nhập khoá (dạng mật khẩu), khoá sai báo lỗi, khoá đúng lưu.
  await a.goto('/admin/connections')
  await expect(a.getByRole('heading', { level: 1, name: 'Kết nối công ty' })).toBeVisible()
  const oc = a.locator('section.adm-card').filter({ has: a.getByRole('heading', { name: 'Thiết lập kết nối', exact: true }) })
  await expect(oc.getByText('Lấy khoá ở trang Settings → API Keys của Composio. Có khoá thì mọi người nối được Slack, HubSpot và nhiều app khác.')).toBeVisible()
  await shots(a, 'khoatrong')
  await oc.getByRole('button', { name: 'Thêm khoá', exact: true }).click()
  const key = oc.getByLabel('Khoá API')
  await expect(key).toHaveAttribute('type', 'password')
  await key.fill('cp-e2e-sai')
  await shots(a, 'nhapkhoa')
  await oc.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(oc.getByRole('alert')).toHaveText('Composio không nhận khoá này. Kiểm lại khoá rồi lưu lại.')
  await expect(key).toHaveAttribute('aria-invalid', 'true')
  await key.fill('cp-e2e-sai')
  await shots(a, 'khoasai')
  await key.fill('cp-e2e-dung')
  await oc.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(oc.getByRole('button', { name: 'Thay khoá Composio' })).toBeVisible({ timeout: 15_000 })
  await oc.getByRole('button', { name: 'Thêm Client ID' }).click()
  await oc.getByLabel('Client ID').fill('482193640215-k3t9.apps.googleusercontent.com')
  await oc.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(oc.getByRole('button', { name: 'Sửa Client ID' })).toBeVisible()
  await oc.getByRole('button', { name: 'Thêm Client secret' }).click()
  await oc.getByLabel('Client secret').fill('gcs-e2e-bi-mat')
  await oc.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(oc.getByRole('button', { name: 'Thay Client secret' })).toBeVisible()
  await oc.getByRole('switch', { name: 'Thành viên tự thêm máy chủ MCP' }).click()
  await expect(oc.getByRole('switch', { name: 'Thành viên tự thêm máy chủ MCP' })).toBeChecked()
  await expect(oc.getByText(`${new URL(web).origin}/api/connect/callback`)).toBeVisible()
  await shots(a, 'congty')
  await a.goto('/app')
  st = await openConnections(a)

  // 4. Nối Gmail và Lịch Google của Minh Anh: cửa sổ đăng nhập, trang trả về báo về, danh sách làm mới.
  await expect(st.getByRole('button', { name: 'Nối Gmail' })).toBeVisible()
  await expect(st.getByPlaceholder('Tìm app, ví dụ Slack, HubSpot')).toBeVisible()
  await connectVia(a, st.getByRole('button', { name: 'Nối Gmail' }))
  await expect(st.getByText('minhanh-kn@anphat.vn · nối hôm nay')).toBeVisible({ timeout: 15_000 })
  await connectVia(a, st.getByRole('button', { name: 'Nối Lịch Google' }))
  await expect(st.getByText('minhanh-kn@anphat.vn · nối hôm nay')).toHaveCount(2, { timeout: 15_000 })

  // 5. Hộp thêm máy chủ MCP (menu Thêm nguồn → Máy chủ MCP): thử máy chủ khi rời ô đường dẫn; máy chủ không tới được thì báo, không thêm được.
  await st.getByRole('button', { name: 'Thêm nguồn' }).click()
  await st.getByRole('menuitem', { name: 'Máy chủ MCP' }).click()
  const dlg = a.getByRole('dialog', { name: 'Thêm máy chủ MCP' })
  await dlg.getByLabel('Tên').fill('Giao hàng Nhanh')
  await dlg.getByLabel('Đường dẫn').fill('http://mcp.giaohangnhanh.e2e.invalid/mcp')
  await dlg.getByLabel('Tên').focus()
  await expect(dlg.getByText('Địa chỉ máy chủ MCP phải là https.')).toBeVisible()
  await expect(dlg.getByRole('button', { name: 'Thêm và nối' })).toBeDisabled()
  await shots(a, 'mcp')
  await dlg.getByRole('button', { name: 'Huỷ' }).click()

  // 6. Lan (thành viên) đăng ký, tạo bot Tín. Kết nối: app Composio có ô tìm; nối Notion qua Composio.
  const ctxL = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await fakeProviders(ctxL, () => who)
  const l = await ctxL.newPage()
  await signUp(l, 'Lan', LAN)
  await l.getByRole('button', { name: 'Công việc' }).click()
  await l.getByRole('button', { name: '2–10' }).click()
  await l.getByRole('button', { name: 'Tiếp tục' }).click()
  await l.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(l.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  await setTheme(l, 'light')
  await newBot(l, 'Tín')
  who = LAN
  const tinUrl = l.url()
  st = await openConnections(l)
  await expect(st.getByText(/Kết nối của công ty/)).toHaveCount(0)
  await expect(st.getByRole('button', { name: 'Nối Slack' })).toBeVisible({ timeout: 15_000 })
  await expect(st.getByText('Máy chủ bạn tự thêm chỉ bạn dùng.')).toBeVisible()
  await connectVia(l, st.getByRole('button', { name: 'Nối Notion' }))
  await expect(st.getByText(/^qua Composio · nối hôm nay/)).toBeVisible({ timeout: 15_000 })
  await st.getByPlaceholder('Tìm app, ví dụ Slack, HubSpot').fill('hub')
  await expect(st.getByRole('button', { name: 'Nối Slack' })).toHaveCount(0)
  await expect(st.getByRole('button', { name: 'Nối HubSpot' })).toBeVisible()
  await st.getByPlaceholder('Tìm app, ví dụ Slack, HubSpot').fill('')
  await expect(st.getByRole('button', { name: 'Nối Slack' })).toBeVisible()
  await shots(l, 'ketnoi')
  await l.goto(tinUrl)

  // 7. Chat với Tín: Lan chưa nối Gmail → thẻ "Tín cần Gmail của bạn" trong thread của Lan; Nối Gmail → Đã nối, lượt chạy tiếp → thẻ duyệt gửi thư.
  const chat = l.locator('.transcript')
  await send(l, 'Tín tìm giúp chị thư của An Phát về hoá đơn tháng 10, rồi trả lời họ là bên mình đã nhận.')
  const ask = l.getByRole('article', { name: /Tín cần Gmail của bạn/ })
  await expect(ask).toBeVisible({ timeout: 30_000 })
  await expect(ask.getByText('Đọc, tìm và gửi thư từ hộp thư của bạn')).toBeVisible()
  await expect(ask.getByText('Kết nối là của bạn. Tín chỉ dùng nó trong thread của bạn, thư gửi đi luôn hỏi bạn trước.')).toBeVisible()
  await shots(l, 'the')
  await connectVia(l, ask.getByRole('button', { name: 'Nối Gmail' }))
  await expect(chat.locator('.apv-done', { hasText: 'Đã nối Gmail' })).toBeVisible({ timeout: 20_000 })
  const apv = l.getByRole('article', { name: /Gmail · Gửi thư · từ lan-kn@anphat\.vn/ })
  await expect(apv).toBeVisible({ timeout: 30_000 })
  await expect(apv.getByText('hung.tran@anphat.com.vn')).toBeVisible()
  await expect(apv.getByText('Re: Hoá đơn GTGT tháng 10')).toBeVisible()
  await shots(l, 'duyet')
  await apv.getByRole('button', { name: 'Cho phép một lần' }).click()
  const allowed = chat.locator('.apv-done', { hasText: 'Đã cho phép' })
  await expect(allowed).toBeVisible({ timeout: 20_000 })
  await expect(allowed).toContainText('Gmail · Gửi thư · từ lan-kn@anphat.vn')
  await expect(chat.getByText(/Em soạn thư trả lời như dưới/)).toBeVisible({ timeout: 30_000 })
  // Dòng đã duyệt trên một hàng ở chat riêng, cả 390.
  for (const width of [1440, 390]) {
    await l.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await expect.poll(async () => (await allowed.boundingBox())!.height).toBeLessThan(width === 390 ? 60 : 30)
  }
  await l.setViewportSize({ width: 1440, height: 900 })

  // 8. Không nối: thẻ Lịch Google đóng, lượt nhận "chưa nối".
  await send(l, 'Tín xem lịch họp với An Phát tuần sau giúp chị.')
  const cal = l.getByRole('article', { name: /Tín cần Lịch Google của bạn/ })
  await expect(cal).toBeVisible({ timeout: 30_000 })
  await cal.getByRole('button', { name: 'Không nối' }).click()
  await expect(chat.locator('.apv-done', { hasText: 'Đã không nối Lịch Google' })).toBeVisible({ timeout: 20_000 })
  await expect(chat.getByText('Chị chưa nối Lịch Google nên em chưa xem được lịch.')).toBeVisible({ timeout: 30_000 })

  // 9. Nhóm chat: Tín gửi thư qua Gmail của Lan; dòng "Đã cho phép …" nằm trên một hàng, không bị bóp (bản vẽ nhom-*).
  await newBot(l, 'Hà')
  await l.getByRole('button', { name: 'Tạo mới' }).click()
  await l.getByRole('menuitem', { name: 'Nhóm mới' }).click()
  const ng = l.getByRole('dialog', { name: 'Nhóm mới' })
  await ng.getByLabel('Tên nhóm').fill('Đối soát quý 3')
  for (const name of ['Tín', 'Hà']) await ng.getByRole('checkbox', { name, exact: true }).check()
  await ng.getByRole('button', { name: 'Tạo nhóm' }).click()
  await expect(l.getByRole('heading', { level: 1, name: 'Đối soát quý 3' })).toBeVisible()
  await send(l, '@Tín trả lời anh Hùng bên An Phát là mình đã nhận hoá đơn tháng 10 nhé.')
  const gapv = l.getByRole('article', { name: /Gmail · Gửi thư · từ lan-kn@anphat\.vn/ })
  await expect(gapv).toBeVisible({ timeout: 30_000 })
  await gapv.getByRole('button', { name: 'Cho phép một lần' }).click()
  const gdone = chat.locator('.apv-done', { hasText: 'Đã cho phép' })
  await expect(gdone).toBeVisible({ timeout: 20_000 })
  await expect(gdone).toContainText('Lan duyệt')
  await expect(chat.getByText(/Em gửi rồi ạ/)).toBeVisible({ timeout: 30_000 })
  // Tái hiện lỗi cũ (trước khi sửa CSS): bỏ phần kéo giãn thì dòng bị bóp thành nhiều hàng.
  const undo = await l.addStyleTag({ content: '.apv-done, .msg-row > :has(> .apv-done) { justify-self: start !important; }' })
  const squeezed = (await gdone.boundingBox())!
  if (SHOTS) await l.screenshot({ path: `${SHOTS}/nhom-truoc-sua-1440.png` })
  await undo.evaluate((el) => (el as unknown as Element).remove())
  expect(squeezed.height).toBeGreaterThan(60)
  for (const width of [1440, 390]) {
    await l.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await expect.poll(async () => (await gdone.boundingBox())!.height).toBeLessThan(width === 390 ? 60 : 30)
  }
  await l.setViewportSize({ width: 1440, height: 900 })
  await expect(l.getByRole('region', { name: 'Đang làm' })).toHaveCount(0, { timeout: 30_000 })
  await shots(l, 'nhom')

  // 10. Ngăn bot → Kết nối (Minh Anh, chủ bot Tín): Gmail của bạn, gắn Lịch Google dùng chung, Notion chưa nối có nút Nối.
  await a.goto('/')
  await newBot(a, 'Tín')
  await send(a, 'Tín xem lịch họp với An Phát tuần sau giúp anh.')
  await a.getByRole('button', { name: 'Mở thông tin Tín' }).click()
  const panel = a.getByRole('complementary', { name: 'Ngăn của Tín' })
  const kn = panel.getByRole('region', { name: 'Kết nối', exact: true })
  await expect(kn.getByText('Tín đang dùng, khi bạn nhắn')).toBeVisible()
  await expect(kn.getByText('Của người đang nhắn').first()).toBeVisible()
  await expect(kn.getByText('minhanh-kn@anphat.vn', { exact: true }).first()).toBeVisible()
  await expect(kn.getByRole('button', { name: 'Nối Notion' })).toBeVisible()
  // Gán Lịch Google của Minh Anh cho Tín (bảng chọn B2b): chọn, xem dòng Đổi, Lưu.
  await kn.getByRole('button', { name: 'Gán kết nối', exact: true }).click()
  const pick = a.getByRole('dialog', { name: 'Gán kết nối cho Tín' })
  await pick.getByRole('group', { name: 'Lịch Google' }).getByRole('radio', { name: /Lịch Google của bạn/ }).check()
  await expect(pick.getByText('Đổi: Lịch Google → Của tôi')).toBeVisible()
  await pick.getByRole('button', { name: 'Lưu', exact: true }).click()
  await expect(pick).toBeHidden()
  await expect(kn.getByText('Được gán', { exact: true })).toBeVisible()
  await expect(kn.getByText('Lịch Google của Minh Anh · minhanh-kn@anphat.vn')).toBeVisible()
  await expect(kn.getByRole('button', { name: 'Gỡ Lịch Google' })).toBeVisible()
  await shots(a, 'panel')

  // 11. Models: mỗi model có kết quả thử gọi công cụ.
  st = await openSettings(a, 'models', 'Models')
  await expect(st.getByRole('button', { name: /^Mở / }).first()).toBeVisible()
  for (const b of await st.getByRole('button', { name: /^Mở / }).all()) await b.click()
  await expect(st.getByText('Dùng được công cụ').first()).toBeVisible()
  await expect(st.getByText(/không làm model chính/)).toHaveCount(0)
  await shots(a, 'models')

  await ctxA.close(); await ctxL.close()
})
