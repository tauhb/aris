import { expect, type Page, test } from '@playwright/test'
import { inviteMember, onboard, setTheme, signUp, setAskMode } from './helpers.ts'

// Kịch bản model giả của Tín nằm ở scriptThread trong global-setup.ts. Bản vẽ: docs/design/thread-rieng.
const SHOTS = `${import.meta.dirname}/../shots`
const SPACE = 'Kế toán'
const LAN_EMAIL = 'lan-tr@anphat.vn'

/** Chụp ở giao diện sáng; `dark` thì chụp thêm bản tối (như groups.spec.ts) rồi trả về sáng. */
async function shot(p: Page, name: string, dark = true) {
  // Chuột rời khỏi nút vừa bấm, kẻo ảnh có trạng thái hover.
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
  if (!dark) return
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(400)
  await p.screenshot({ path: `${SHOTS}/${name}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(400)
}

/** Ảnh ở điện thoại 390×844 rồi về 1440. */
async function phoneShot(p: Page, name: string, ready: () => Promise<void>) {
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await ready()
  await shot(p, name)
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
}

/** Bot mới trong space; `model` thì chọn model giả đã kết nối lúc onboard. */
async function newBot(p: Page, name: string, space: string, model = false) {
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Bot mới' }).click()
  await p.getByLabel('Tên bot').fill(name)
  await p.getByLabel('Space', { exact: true }).selectOption({ label: space })
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
  if (!model) return
  await p.getByRole('button', { name: 'Chọn model' }).click()
  await p.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(p.getByRole('button', { name: /^Model: / })).toBeVisible()
}

const botRow = (p: Page, name: string) => p.locator('.bot-row').filter({ has: p.locator('.name').getByText(name, { exact: true }) })
const panelOf = (p: Page, name: string) => p.getByRole('complementary', { name: `Ngăn của ${name}` })
const botIdOf = (p: Page) => /\/app\/([^/?]+)/.exec(p.url())![1]!

async function openBot(p: Page, name: string) {
  await botRow(p, name).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
}

async function openPanel(p: Page, name: string) {
  const panel = panelOf(p, name)
  if (!(await panel.isVisible())) await p.getByRole('button', { name: `Mở thông tin ${name}` }).click()
  await expect(panel).toBeVisible()
  return panel
}

/** Khối "Ghi chú của bạn" trong ngăn bot, mở ra nếu đang thu gọn. */
async function openNotes(p: Page, name: string) {
  const panel = await openPanel(p, name)
  const sec = panel.getByRole('region', { name: 'Ghi chú của bạn', exact: true })
  const toggle = sec.getByRole('button', { name: 'Ghi chú của bạn', exact: true })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(sec.locator('.psec-flush')).toBeVisible()
  return sec
}

/** Cài đặt → Space. */
async function openSpaces(p: Page) {
  await p.goto(`${new URL(p.url()).pathname}?settings=spaces`)
  const st = p.getByRole('dialog', { name: 'Cài đặt' })
  await expect(st.getByRole('heading', { name: 'Space', exact: true })).toBeVisible()
  return st
}

async function openSpace(p: Page, name: string) {
  const st = await openSpaces(p)
  await st.locator('button.sp-row', { hasText: name }).click()
  await expect(st.getByRole('heading', { name, exact: true })).toBeVisible()
  return st
}

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

test('space chung: thêm người qua giao diện, mỗi người một thread với bot, quản trị xem chỉ đọc', async ({ browser }) => {
  test.setTimeout(360_000)

  // 1. Minh Anh đăng ký, mời Lan; Lan đăng ký vào cùng công ty, chọn model công ty.
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctxA.newPage()
  await signUp(a, 'Minh Anh', 'minhanh-tr@anphat.vn')
  await onboard(a)
  await setTheme(a, 'light')
  await inviteMember(a, LAN_EMAIL)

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

  // 2. Minh Anh: nút + → Space mới; tạo "Kế toán" chưa thêm ai. Cài đặt → Space: 1 người, 0 bot, Chủ space.
  await a.goto('/')
  await a.getByRole('button', { name: 'Tạo mới' }).click()
  await a.getByRole('menuitem', { name: 'Space mới' }).click()
  const ns = a.getByRole('dialog', { name: 'Space mới' })
  await expect(ns.getByText('Thêm người (có thể làm sau)')).toBeVisible()
  await expect(ns.getByRole('checkbox', { name: 'Lan' })).toBeVisible()
  await ns.getByLabel('Tên space').fill(SPACE)
  await shot(a, 'tr-space-moi-1440')
  await ns.getByRole('button', { name: 'Tạo space' }).click()
  await expect(ns).toHaveCount(0)
  let st = await openSpaces(a)
  const row = st.locator('.sp-row', { hasText: SPACE })
  await expect(row).toContainText('1 người · 0 bot')
  await expect(row.locator('.sp-role')).toHaveText('Chủ space')
  await shot(a, 'tr-space-1440')

  // 3. Mở Kế toán: 1 người; Thêm người → chọn Lan, Thành viên; 2 người.
  await row.click()
  await expect(st.getByText('Người trong space · 1')).toBeVisible()
  await st.getByRole('button', { name: 'Thêm người' }).click()
  const add = a.getByRole('dialog', { name: `Thêm người vào ${SPACE}` })
  await expect(add.getByRole('checkbox', { name: 'Lan' })).toBeVisible()
  await add.getByRole('checkbox', { name: 'Lan' }).check()
  await expect(add.getByRole('radio', { name: 'Thành viên' })).toBeChecked()
  await shot(a, 'tr-them-nguoi-1440')
  await add.getByRole('button', { name: 'Thêm 1 người' }).click()
  await expect(add).toHaveCount(0)
  await expect(st.getByText('Người trong space · 2')).toBeVisible()
  const lanRow = st.locator('.sp-person', { hasText: 'Lan' })
  await expect(lanRow.getByRole('combobox', { name: 'Vai trò' })).toHaveValue('member')
  await shot(a, 'tr-space-chi-tiet-1440')
  await phoneShot(a, 'tr-space-chi-tiet-390', () => expect(st.getByText('Người trong space · 2')).toBeVisible())

  // 4. Minh Anh tạo Tín (model giả, đặt về chế độ Hỏi); Lan tạo Hà. Gỡ Lan bị chặn vì Lan còn là chủ Hà.
  await a.goto('/')
  await newBot(a, 'Tín', SPACE, true)
  const tinId = botIdOf(a)
  await setAskMode(a, 'Tín')
  await l.reload()
  await expect(l.locator('.space-head', { hasText: SPACE })).toBeVisible()
  await newBot(l, 'Hà', SPACE)
  st = await openSpace(a, SPACE)
  await st.getByRole('button', { name: 'Gỡ Lan' }).click()
  const rm = a.getByRole('dialog', { name: `Gỡ Lan khỏi ${SPACE}?` })
  await expect(rm).toContainText(`Lan còn là chủ của Hà trong ${SPACE}.`)
  await expect(rm.getByRole('button')).toHaveText(['Đã hiểu'])
  await shot(a, 'tr-go-chan-1440')
  await rm.getByRole('button', { name: 'Đã hiểu' }).click()
  await expect(rm).toHaveCount(0)
  await expect(st.getByText('Người trong space · 2')).toBeVisible()

  // 5. Mỗi người một thread: Lan không thấy câu của Minh Anh và ngược lại.
  const chatA = a.locator('.transcript')
  const chatL = l.locator('.transcript')
  await a.goto(`/app/${tinId}`)
  await expect(a.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  await send(a, 'Minh hỏi tồn kho')
  await expect(chatA.getByText('Tồn kho cho Minh Anh: 120 thùng.')).toBeVisible({ timeout: 20_000 })
  await l.reload()
  await openBot(l, 'Tín')
  await expect(l.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  await expect(chatL.locator('.msg')).toHaveCount(0)
  await expect(l.getByText('Minh hỏi tồn kho')).toHaveCount(0)
  await send(l, 'Lan hỏi đơn nhập')
  await expect(chatL.getByText('Đơn nhập cho Lan: 4 đơn đang chờ giao.')).toBeVisible({ timeout: 20_000 })
  await expect(chatL.getByText('Minh hỏi tồn kho')).toHaveCount(0)
  await a.reload()
  await expect(chatA.getByText('Tồn kho cho Minh Anh: 120 thùng.')).toBeVisible({ timeout: 20_000 })
  // Chỉ xét thread: tab Hoạt động của ngăn bot cho quản trị thấy mọi lượt (plan, quyết định J).
  await expect(chatA.getByText('Lan hỏi đơn nhập')).toHaveCount(0)
  await shot(l, 'tr-lan-thread-1440')

  // 6. Lan dặn nhớ: ghi chú nằm ở "Ghi chú của bạn" của Lan, không ở của Minh Anh.
  await send(l, 'nhớ giúp: Lan nhận hàng ở Bình Dương')
  await expect(chatL.getByText('Em đã ghi nhớ: Lan nhận hàng ở Bình Dương.')).toBeVisible({ timeout: 20_000 })
  const notesL = await openNotes(l, 'Tín')
  await expect(notesL.locator('.mem-item', { hasText: 'Lan nhận hàng ở Bình Dương' })).toHaveCount(1)
  await l.getByRole('button', { name: 'Đóng thông tin Tín' }).click()
  const notesA = await openNotes(a, 'Tín')
  await expect(notesA.locator('.mem-item')).toHaveCount(0)
  await expect(notesA.getByText('Lan nhận hàng ở Bình Dương')).toHaveCount(0)
  await a.getByRole('button', { name: 'Đóng thông tin Tín' }).click()

  // 7. Thẻ ghi tệp trong thread Lan: Lan cho phép một lần được, không đặt được "Luôn cho phép".
  await send(l, 'Lan lập nhóm')
  const card = chatL.getByRole('article', { name: /Tín muốn ghi tệp/ })
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(card).toContainText('cong-no-an-phat.xlsx')
  await expect(card.getByRole('button', { name: 'Cho phép một lần' })).toBeVisible()
  await expect(card.getByText('Luôn cho phép: chỉ chủ bot hoặc quản trị đặt được')).toBeVisible()
  await expect(card.getByRole('button', { name: 'Luôn cho phép' })).toHaveCount(0)
  await shot(l, 'tr-lan-the-1440')
  await card.getByRole('button', { name: 'Cho phép một lần' }).click()
  await expect(chatL.locator('.apv-done', { hasText: 'Đã cho phép' })).toContainText('cong-no-an-phat.xlsx', { timeout: 20_000 })
  await expect(card).toHaveCount(0)

  // 8. Minh Anh (chủ space): ngăn Tín có "Thread của người khác" với Lan; mở ra là chỉ đọc, về thread của mình thì nhắn được.
  // Tải lại để mục này lấy số tin mới: ngăn đóng vẫn giữ component, danh sách chỉ tự làm mới mỗi 30 giây.
  await a.reload()
  await expect(a.getByRole('heading', { level: 1, name: 'Tín' })).toBeVisible()
  const panelA = await openPanel(a, 'Tín')
  const others = panelA.getByRole('region', { name: 'Thread của người khác' })
  await others.scrollIntoViewIfNeeded()
  const lanThread = others.getByRole('button', { name: /Lan/ })
  await expect(lanThread).toBeVisible()
  await shot(a, 'tr-ngan-quan-tri-1440')
  await lanThread.click()
  await expect(a).toHaveURL(/\?xem=/)
  const lanId = new URL(a.url()).searchParams.get('xem')!
  await expect(a.locator('.topbar .viewing')).toHaveText('Thread của Lan · chỉ đọc')
  await expect(a.getByRole('status')).toContainText('Bạn đang xem thread của Lan với Tín.')
  await expect(chatA.getByText('Đơn nhập cho Lan: 4 đơn đang chờ giao.')).toBeVisible({ timeout: 20_000 })
  await expect(chatA.getByText('Minh hỏi tồn kho')).toHaveCount(0)
  await expect(a.getByLabel('Tin nhắn', { exact: true })).toHaveCount(0)
  const back = a.getByRole('button', { name: 'Về thread của tôi' })
  await expect(back).toBeVisible()
  if (await panelA.isVisible()) await a.getByRole('button', { name: 'Đóng thông tin Tín' }).click()
  await shot(a, 'tr-chi-doc-1440')
  await phoneShot(a, 'tr-chi-doc-390', () => expect(back).toBeVisible())
  await back.click()
  await expect(a).not.toHaveURL(/xem=/)
  await expect(chatA.getByText('Tồn kho cho Minh Anh: 120 thùng.')).toBeVisible({ timeout: 20_000 })
  await expect(chatA.getByText('Lan hỏi đơn nhập')).toHaveCount(0)
  await expect(a.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  expect(lanId).toBeTruthy()

  // 9. Lan (thành viên) mở thẳng thread của Minh Anh: không có quyền, không thấy tin.
  const session = await (await a.request.get('/api/auth/get-session')).json() as { user: { id: string } }
  await l.goto(`/app/${tinId}?xem=${session.user.id}`)
  await expect(l.getByRole('alert').filter({ hasText: 'Chỉ chủ bot hoặc quản trị space xem được thread của người khác' })).toBeVisible({ timeout: 20_000 })
  await expect(l.getByText('Minh hỏi tồn kho')).toHaveCount(0)
  await expect(l.getByText('Tồn kho cho Minh Anh')).toHaveCount(0)

  await ctxA.close(); await ctxL.close()
})
