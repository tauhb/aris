import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { onboard, setTheme, signUp } from './helpers.ts'

// Model giả: bot nhận việc trong nhóm theo scriptGroup ở global-setup.ts (có câu riêng cho Bin (2)).
const SHOTS = `${import.meta.dirname}/../shots`
const GROUP = 'Báo cáo tuần'
const NOTES = ['Khách An Phát nợ 128 triệu.', 'Gửi báo cáo trước 8 giờ.']

/** Chụp ở giao diện sáng; `dark` thì chụp thêm bản tối (như groups.spec.ts) rồi trả về sáng. */
async function shot(p: Page, name: string, dark = false) {
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
  if (!dark) return
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(400)
  await p.screenshot({ path: `${SHOTS}/${name}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(400)
}

/** Ảnh để người xem tự soát (tab Hoạt động, ngăn nhóm…), không commit: nằm trong thư mục kết quả của test. */
async function peek(p: Page, name: string) {
  await p.waitForTimeout(300)
  await p.screenshot({ path: test.info().outputPath(`${name}.png`) })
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

const botRow = (p: Page, name: string) => p.locator('.bot-row').filter({ has: p.locator('.name').getByText(name, { exact: true }) })
const panelOf = (p: Page, name: string) => p.getByRole('complementary', { name: `Ngăn của ${name}` })
const botIdOf = (p: Page) => /\/app\/([^/?]+)/.exec(p.url())![1]

async function openBot(p: Page, name: string) {
  await botRow(p, name).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
}

/** Mở ngăn bot (nếu chưa mở) và trả về ngăn. */
async function openPanel(p: Page, name: string) {
  const panel = panelOf(p, name)
  if (!(await panel.isVisible())) await p.getByRole('button', { name: `Mở thông tin ${name}` }).click()
  await expect(panel).toBeVisible()
  return panel
}

/** Khối Ghi chú trong ngăn bot (thu gọn sẵn): mở ra. */
async function openNotes(p: Page, name: string) {
  const panel = await openPanel(p, name)
  const sec = panel.locator('section.psec').filter({ has: p.getByRole('button', { name: 'Ghi chú của bạn', exact: true }) })
  const t = sec.getByRole('button', { name: 'Ghi chú của bạn', exact: true })
  if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click()
  return sec
}

async function addNote(p: Page, name: string, text: string) {
  const sec = await openNotes(p, name)
  const n = await sec.locator('.mem-item').count()
  await sec.getByLabel('Thêm ghi chú').fill(text)
  await sec.getByRole('button', { name: 'Thêm', exact: true }).click()
  await expect(sec.locator('.mem-item')).toHaveCount(n + 1)
}

async function openArchived(p: Page) {
  // Nút tài khoản mở menu Tài khoản (từ trang quản trị), Cài đặt là một mục trong đó.
  await p.getByRole('button', { name: /^Tài khoản/ }).click()
  await p.getByRole('menu', { name: 'Tài khoản' }).getByRole('menuitem', { name: 'Cài đặt' }).click()
  const st = p.getByRole('dialog', { name: 'Cài đặt' })
  await st.getByRole('button', { name: 'Đã lưu trữ' }).click()
  await expect(st.getByRole('heading', { name: 'Đã lưu trữ' })).toBeVisible()
  return st
}

test('quản lý bot: nhân bản, export, nhập, lưu trữ, khôi phục, xoá hẳn', async ({ browser }) => {
  test.setTimeout(360_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const p = await ctx.newPage()

  // 1. Đăng nhập, bot Bin có model giả và hai ghi chú riêng; thêm bot Tín.
  await signUp(p, 'Nguyễn Thu Trang', 'quanly@anphat.vn')
  await onboard(p)
  await setTheme(p, 'light')
  await newBot(p, 'Bin')
  const binId = botIdOf(p)
  for (const t of NOTES) await addNote(p, 'Bin', t)
  await newBot(p, 'Tín')

  // 2. Chuột phải Bin: Nhân bản, Lưu trữ, các mục section, Xoá Bin.
  await openBot(p, 'Bin')
  await botRow(p, 'Bin').click({ button: 'right' })
  const menu = p.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['Nhân bản', 'Lưu trữ', 'Section mới', 'Xoá Bin'])
  await shot(p, '4d-menu-1440', true)

  // 3. Nhân bản: tên gợi ý "Bin (bản sao)", chép cả 2 ghi chú.
  await menu.getByRole('menuitem', { name: 'Nhân bản' }).click()
  const dup = p.getByRole('dialog', { name: 'Nhân bản Bin' })
  await expect(dup.getByLabel('Tên bot mới')).toHaveValue('Bin (bản sao)')
  const copyMem = dup.getByRole('checkbox', { name: 'Chép cả 2 ghi chú riêng' })
  await expect(copyMem).toBeVisible()
  await shot(p, '4d-duplicate-1440', true)
  await copyMem.check()
  await dup.getByRole('button', { name: 'Nhân bản' }).click()
  await expect(dup).toHaveCount(0)
  await expect(p.getByRole('heading', { level: 1, name: 'Bin (bản sao)' })).toBeVisible()
  const copyNotes = await openNotes(p, 'Bin (bản sao)')
  await expect(copyNotes.locator('.mem-item')).toHaveCount(2)
  await expect(copyNotes.locator('.mem-item').first()).toContainText(NOTES[0]!)

  // 4. Ngăn Bin, menu ⋯ → Export cấu hình…: export kèm 2 ghi chú, tệp không có id hay bí mật.
  await openBot(p, 'Bin')
  const panel = await openPanel(p, 'Bin')
  await panel.getByRole('button', { name: 'Thêm thao tác với Bin' }).click()
  await expect(p.getByRole('menu', { name: 'Thao tác với Bin' }).getByRole('menuitem')).toHaveText(['Nhân bản…', 'Export cấu hình…', 'Lưu trữkhôi phục được', 'Xoá Bin…'])
  await shot(p, '4d-bot-drawer-1440', true)
  await p.getByRole('menuitem', { name: 'Export cấu hình…' }).click()
  const manage = p.getByRole('dialog', { name: 'Export cấu hình Bin' })
  await expect(manage.getByText('bin.aris.json')).toBeVisible()
  await manage.getByRole('checkbox', { name: /Kèm 2 ghi chú riêng/ }).check()
  const [download] = await Promise.all([p.waitForEvent('download'), manage.getByRole('button', { name: 'Tải về' }).click()])
  expect(download.suggestedFilename()).toBe('bin.aris.json')
  const file = test.info().outputPath('bin.aris.json')
  await download.saveAs(file)
  const text = readFileSync(file, 'utf8')
  const json = JSON.parse(text) as { format: string; bot: { name: string }; memory?: Array<{ text: string }> }
  expect(json.format).toBe('aris.bot')
  expect(json.bot.name).toBe('Bin')
  expect(json.memory?.map((m) => m.text)).toEqual(NOTES)
  expect(text).not.toContain('sk-')
  expect(text).not.toContain(binId)

  // Tab Hoạt động của ngăn bot (soát bố cục sau khi ngăn thành cột flex), không commit.
  await panel.getByRole('tab', { name: 'Hoạt động' }).click()
  await peek(p, 'ngan-bot-hoat-dong-1440')
  await panel.getByRole('tab', { name: 'Cài đặt' }).click()
  // Đóng ngăn thì ngăn ẩn hẳn, không hiện dưới khung chat.
  await p.getByRole('button', { name: 'Đóng ngăn của Bin' }).click()
  await expect(panel).toBeHidden()
  await peek(p, 'chat-ngan-dong-1440')
  await openPanel(p, 'Bin')

  // 5. Nút +: Nhập bot từ tệp, hai bước, bỏ Ghi chú riêng: mở "Bin (2)" không ghi chú.
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await expect(p.getByRole('menu', { name: 'Tạo mới' }).getByRole('menuitem', { name: 'Nhập bot từ tệp' })).toBeVisible()
  await shot(p, '4d-plus-button-1440', true)
  await p.getByRole('menuitem', { name: 'Nhập bot từ tệp' }).click()
  const imp = p.getByRole('dialog', { name: 'Nhập bot từ tệp' })
  await imp.getByLabel('Chọn tệp bot').setInputFiles(file)
  await expect(imp.locator('.imp-file')).toContainText('Bot Bin')
  await expect(imp.locator('.imp-file')).toContainText('bin.aris.json')
  await shot(p, '4d-draft-1-1440', true)
  await imp.getByRole('button', { name: 'Tiếp' }).click()
  await expect(imp.getByText('Bước 2 / 2 · Chọn phần muốn lấy')).toBeVisible()
  await expect(imp.locator('.imp-who')).toContainText('Bin (2)')
  const memPick = imp.getByRole('checkbox', { name: 'Ghi chú riêng' })
  // Ghi chú riêng mặc định không tick (như bản vẽ); tick rồi bỏ để chắc ô bấm được, nhập không kèm ghi chú.
  await expect(memPick).not.toBeChecked()
  await expect(imp.locator('.imp-who .mascot')).toHaveCSS('width', '34px')
  await shot(p, '4d-draft-2-1440', true)
  await memPick.check()
  await memPick.uncheck()
  await imp.getByRole('button', { name: 'Nhập bot' }).click()
  await expect(imp).toHaveCount(0)
  await expect(p.getByRole('heading', { level: 1, name: 'Bin (2)' })).toBeVisible()
  const bin2Id = botIdOf(p)
  const bin2Notes = await openNotes(p, 'Bin (2)')
  await expect(bin2Notes.locator('.mem-item')).toHaveCount(0)
  await expect(bin2Notes.getByText(/Chưa có ghi chú/)).toBeVisible()

  // 6. Lưu trữ "Bin (bản sao)" từ menu chuột phải: dòng mất, thông báo Hoàn tác đưa dòng về; lưu trữ lại.
  const archive = async () => {
    await botRow(p, 'Bin (bản sao)').click({ button: 'right' })
    await p.getByRole('menu').getByRole('menuitem', { name: 'Lưu trữ' }).click()
    await expect(botRow(p, 'Bin (bản sao)')).toHaveCount(0)
    await expect(p.locator('.undo-toast')).toContainText('Đã lưu trữ Bin (bản sao)')
  }
  await archive()
  await shot(p, '4d-archive-1440', true)
  await p.locator('.undo-toast').getByRole('button', { name: 'Hoàn tác' }).click()
  await expect(botRow(p, 'Bin (bản sao)')).toBeVisible()
  await archive()

  // 7. Nhóm "Báo cáo tuần" gồm Bin, Tín và Bin (2); mỗi bot nói một câu (để sau thấy "Bot đã xoá"), rồi lưu trữ nhóm.
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Nhóm mới' }).click()
  const ng = p.getByRole('dialog', { name: 'Nhóm mới' })
  await ng.getByLabel('Tên nhóm').fill(GROUP)
  for (const name of ['Bin', 'Tín', 'Bin (2)']) await ng.getByRole('checkbox', { name, exact: true }).check()
  await ng.getByRole('button', { name: 'Tạo nhóm' }).click()
  await expect(p.getByRole('heading', { level: 1, name: GROUP })).toBeVisible()
  const groupUrl = p.url()
  const chat = p.locator('.transcript')
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill('@everyone báo cáo tuần này')
  await box.press('Enter')
  for (const t of ['Bin có mặt, đang kiểm.', 'Dạ, Tín nhận việc.', 'Bin (2) nhận việc ạ.']) await expect(chat.getByText(t)).toBeVisible({ timeout: 20_000 })
  await expect(p.getByRole('region', { name: 'Đang làm' })).toHaveCount(0, { timeout: 20_000 })
  await p.getByRole('button', { name: 'Cài đặt nhóm' }).click()
  const gs = p.getByRole('complementary', { name: 'Cài đặt nhóm' })
  await peek(p, 'cai-dat-nhom-1440')
  await gs.getByRole('button', { name: 'Lưu trữ nhóm' }).click()
  await gs.getByRole('button', { name: 'Lưu trữ', exact: true }).click()
  await expect(p.locator('.group-row', { hasText: GROUP })).toHaveCount(0)

  // 8. Cài đặt → Đã lưu trữ: bot "Bin (bản sao)" và nhóm; ảnh 1440 và 390; khôi phục cả hai.
  let st = await openArchived(p)
  const arcBot = st.locator('.arc-row', { hasText: 'Bin (bản sao)' })
  const arcGroup = st.locator('.arc-row', { hasText: GROUP })
  await expect(arcBot).toBeVisible()
  await expect(arcGroup).toBeVisible()
  await shot(p, '4d-archived-1440', true)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await shot(p, '4d-archived-390', true)
  await p.setViewportSize({ width: 1440, height: 900 })
  await arcBot.getByRole('button', { name: 'Khôi phục' }).click()
  await expect(arcBot.locator('.arc-done')).toHaveText('Đã khôi phục')
  await arcGroup.getByRole('button', { name: 'Khôi phục' }).click()
  await expect(arcGroup.locator('.arc-done')).toHaveText('Đã khôi phục')
  await st.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await expect(p.locator('.group-row', { hasText: GROUP })).toBeVisible()
  await expect(botRow(p, 'Bin (bản sao)')).toBeVisible()

  // 9. Xoá hẳn "Bin (2)" (có một ghi chú để hiện lựa chọn): câu không khôi phục được, gợi ý Lưu trữ, xoá luôn ghi chú.
  await openBot(p, 'Bin (2)')
  await addNote(p, 'Bin (2)', 'Ghi chú tạm của Bin (2).')
  await botRow(p, 'Bin (2)').click({ button: 'right' })
  await p.getByRole('menu').getByRole('menuitem', { name: 'Xoá Bin (2)' }).click()
  const del = p.getByRole('alertdialog', { name: 'Xoá Bin (2)?' })
  await expect(del).toContainText('không khôi phục được')
  await expect(del.getByRole('button', { name: 'Lưu trữ' })).toBeVisible()
  await shot(p, '4d-delete-1440', true)
  await del.getByRole('radio', { name: /Xoá luôn ghi chú/ }).check()
  await del.getByRole('button', { name: 'Xoá Bin (2)' }).click()
  await expect(del).toHaveCount(0)
  await expect(botRow(p, 'Bin (2)')).toHaveCount(0)
  st = await openArchived(p)
  await expect(st.locator('.arc-row', { hasText: 'Bin (bản sao)' })).toHaveCount(0)
  await expect(st.getByText('Bin (2)')).toHaveCount(0)
  await st.getByRole('button', { name: 'Đóng cài đặt' }).click()
  await p.goto(`/app/${bin2Id}`)
  await p.waitForTimeout(800)
  await expect(p.getByRole('heading', { level: 1, name: 'Bin (2)' })).toHaveCount(0)

  // Nhóm còn Bin và Tín; tin cũ của Bin (2) ghi "Bot đã xoá".
  await p.goto(groupUrl)
  await expect(p.getByRole('heading', { level: 1, name: GROUP })).toBeVisible()
  await expect(chat.locator('.msg-row.bot', { hasText: 'Bin (2) nhận việc ạ.' }).locator('.msg-author')).toHaveText('Bot đã xoá', { timeout: 20_000 })
  await peek(p, 'nhom-bot-da-xoa-1440')

  // 10. Aris (bot mặc định): menu không có Lưu trữ, không có Xoá.
  await botRow(p, 'Aris').click({ button: 'right' })
  const arisMenu = p.getByRole('menu')
  await expect(arisMenu.getByRole('menuitem', { name: 'Nhân bản' })).toBeVisible()
  await expect(arisMenu.getByRole('menuitem', { name: 'Lưu trữ' })).toHaveCount(0)
  await expect(arisMenu.getByRole('menuitem', { name: /^Xoá/ })).toHaveCount(0)
  await p.keyboard.press('Escape')

  // Ngăn bot ở điện thoại: cả hai tab (ảnh Cài đặt commit, Hoạt động chỉ để soát).
  await openBot(p, 'Bin')
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  const phonePanel = await openPanel(p, 'Bin')
  await phonePanel.getByRole('button', { name: 'Thêm thao tác với Bin' }).click()
  await expect(p.getByRole('menu', { name: 'Thao tác với Bin' }).getByRole('button', { name: 'Đóng' })).toBeVisible()
  await shot(p, '4d-bot-drawer-390', true)
  await p.getByRole('menu', { name: 'Thao tác với Bin' }).getByRole('button', { name: 'Đóng' }).click()
  await phonePanel.getByRole('tab', { name: 'Hoạt động' }).click()
  await peek(p, 'ngan-bot-hoat-dong-390')
  await phonePanel.getByRole('tab', { name: 'Cài đặt' }).click()
  await phonePanel.evaluate((el) => { el.scrollTop = 0 })
  await peek(p, 'ngan-bot-dau-390')
  await p.setViewportSize({ width: 1440, height: 900 })
  await ctx.close()
})
