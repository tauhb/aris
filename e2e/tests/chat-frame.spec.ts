import { expect, type Locator, type Page, test } from '@playwright/test'
import { setTheme } from './audit.ts'
import { type Bag, capture as frameCapture, newBag, setHelperModel, SHOTS, SIZES, start, verdict } from './frame-audit.ts'
import { setAskMode } from './helpers.ts'

// Khung phần Trò chuyện: dựng đủ cảnh để chụp trước/sau khi đổi giao diện và đo tiêu chí.
// ARIS_E2E_SHOTS=<thư mục> thì chụp 1440x900 và 390x844, sáng và tối. Đo thì luôn chạy. Kịch bản model giả: scriptChatFrame và các script sẵn có ở global-setup.ts.
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000, viewport: { width: 1440, height: 900 } })

/** Tiêu chí 4: tin bot trong chat riêng không nền, tin người có nền. */
const messageBackgrounds = (p: Page) => p.evaluate(() => {
  const out: string[] = []
  const clear = (c: string) => c === 'transparent' || /(,\s*0|\/\s*0)\)$/.test(c)
  for (const e of document.querySelectorAll('.chat:not(.group-chat) .transcript .msg.bot, .chat:not(.group-chat) .transcript .msg.user')) {
    const bg = getComputedStyle(e).backgroundColor, bot = e.classList.contains('bot')
    if (bot !== clear(bg)) out.push(`${bot ? '.msg.bot có nền' : '.msg.user không có nền'}: ${bg}`)
  }
  return out
})

/** Đo và chụp một cảnh của phần Trò chuyện. */
const capture = (p: Page, bag: Bag, name: string, focus?: Locator) => frameCapture(p, bag, name, {
  focus, roots: '.chat, aside.panel, .pc-viewer', boxes: '.transcript',
  extra: { 'Tiêu chí 4: tin bot không nền, tin người có nền': messageBackgrounds },
})

/** Tin bot đã chấm 👍: thanh thao tác nằm trên tin, không đè xuống chữ; cả lúc nghỉ lẫn lúc rê chuột. */
async function ratedActionsAbove(p: Page, row: Locator) {
  for (const [width, height] of SIZES) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(400)
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    for (const hover of [false, true]) {
      if (hover) await row.locator('.msg.bot').hover()
      else {
        await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await p.mouse.move(width - 2, 2)
      }
      await p.waitForTimeout(300)
      const gap = await row.evaluate((el) => el.querySelector('.msg.bot')!.getBoundingClientRect().top - el.querySelector('.msg-actions')!.getBoundingClientRect().bottom)
      expect.soft(gap, `đỉnh .msg.bot trừ đáy .msg-actions ở ${width} (${hover ? 'rê chuột' : 'lúc nghỉ'}), âm là đè lên tin`).toBeGreaterThanOrEqual(-0.5)
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 })
}

/** URL dài không làm khung chat cuộn ngang; bảng rộng cuộn trong khung của nó, chữ trong ô không bị ngắt giữa từ. */
async function wideContentContained(p: Page, table: Locator) {
  for (const [width, height] of SIZES) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(400)
    const m = await table.evaluate((el) => {
      const t = el.closest('.transcript')!, box = el.getBoundingClientRect()
      const broken: string[] = []
      for (const cell of el.querySelectorAll('th, td')) {
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const word of node.textContent!.matchAll(/\S+/g)) {
            const range = document.createRange()
            range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length)
            if (range.getClientRects().length > 1) broken.push(word[0])
          }
        }
      }
      el.scrollLeft = el.scrollWidth
      const scrolled = el.scrollLeft
      el.scrollLeft = 0
      return { scroll: t.scrollWidth, client: t.clientWidth, right: box.right, frameRight: t.getBoundingClientRect().right, tableScroll: el.scrollWidth, tableClient: el.clientWidth, scrolled, broken }
    })
    expect.soft(m.scroll, `.transcript cuộn ngang ở ${width}: scrollWidth ${m.scroll}, clientWidth ${m.client}`).toBeLessThanOrEqual(m.client)
    expect.soft(m.right, `bảng tràn khỏi khung chat ở ${width}: ${m.right} > ${m.frameRight}`).toBeLessThanOrEqual(m.frameRight + 0.5)
    if (m.tableScroll > m.tableClient) expect.soft(m.scrolled, `bảng rộng hơn khung ở ${width} mà không cuộn được`).toBeGreaterThan(0)
    if (width === 390) expect.soft(m.tableScroll, `bảng ở 390 phải rộng hơn khung của nó (đang ${m.tableScroll}/${m.tableClient})`).toBeGreaterThan(m.tableClient)
    expect.soft(m.broken, `chữ trong ô bảng bị ngắt giữa từ ở ${width}`).toEqual([])
  }
  await p.setViewportSize({ width: 1440, height: 900 })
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
  await p.getByRole('button', { name: 'Tạo', exact: true }).click()
  await expect(p.getByRole('heading', { level: 1, name })).toBeVisible()
  await p.getByRole('button', { name: 'Chọn model' }).click()
  await p.getByRole('listbox', { name: 'Model' }).getByRole('option', { name: /mock-a/ }).first().click()
  await expect(p.getByRole('button', { name: /^Model: / })).toBeVisible()
}

test('chat riêng: tin, thẻ, vạch chia phiên, ngăn bot và Hỏi ngang', async ({ page: p }) => {
  test.setTimeout(480_000)
  const bag = newBag()
  await start(p, 'Minh Anh', 'chatframe@anphat.vn')
  const botUrl = p.url()
  await setHelperModel(p)
  await p.goto(botUrl)
  const chat = p.locator('.transcript')

  // a. Tin người, tin bot có markdown, bảng, khối mã; trả lời, cảm xúc, tệp đính kèm.
  await send(p, 'CF-E2E bảng tồn kho giúp chị')
  const table = chat.locator('.msg-row.bot', { hasText: 'Tồn kho tuần này' })
  await expect(table.locator('table')).toBeVisible({ timeout: 60_000 })
  await expect(table.getByRole('button', { name: 'Sao chép', exact: true })).toBeVisible({ timeout: 30_000 })
  await table.hover()
  await table.getByRole('button', { name: 'Thả cảm xúc' }).click()
  await p.getByRole('menuitem', { name: '👍' }).click()
  await expect(table.getByRole('button', { name: '👍 1' })).toBeVisible()
  await table.hover()
  await table.getByRole('button', { name: 'Trả lời', exact: true }).click()
  await p.getByLabel('Chọn tệp đính kèm').setInputFiles(`${import.meta.dirname}/../fixtures/quote.txt`)
  await expect(p.locator('.att-chip')).toContainText('quote.txt')
  await capture(p, bag, 'a-composer-reply', p.locator('.composer'))
  await p.getByLabel('Tin nhắn', { exact: true }).fill('đọc giúp chị báo giá này')
  await p.getByRole('button', { name: 'Gửi', exact: true }).click()
  await expect(chat.getByText('Đã đọc tệp trong uploads/ ạ.')).toBeVisible({ timeout: 30_000 })
  await expect(chat.locator('.msg.bot').first(), 'tiêu chí 4 có tin bot để đo').toBeVisible()
  await expect(chat.locator('.msg.user').first(), 'tiêu chí 4 có tin người để đo').toBeVisible()
  await capture(p, bag, 'a-chat-markdown', table)
  await capture(p, bag, 'a-chat-reply-file', chat.locator('.msg-row').filter({ hasText: 'Đã đọc tệp trong uploads/' }))

  // Chấm 👍 tin bot, rồi gửi một tin có URL 140 ký tự.
  await table.hover()
  await table.getByRole('button', { name: 'Câu trả lời tốt' }).click()
  await expect(table).toHaveClass(/rated/)
  await capture(p, bag, 'a-chat-rated', table)
  await ratedActionsAbove(p, table)
  const longUrl = 'https://example.com/bao-cao/'.padEnd(140, 'tonkhothang10binhduong')
  await send(p, `xem giúp chị ${longUrl}`)
  await expect(chat.locator('.msg-row.user', { hasText: longUrl })).toBeVisible()
  await expect(chat.locator('.msg-row.bot').last()).toContainText('tonkhothang10', { timeout: 60_000 })
  await capture(p, bag, 'a-chat-long-url', chat.locator('.msg-row.user', { hasText: longUrl }))
  await wideContentContained(p, table.locator('table'))

  // c. Chip gợi ý, thẻ hỏi người, thẻ bản nháp, thẻ biểu đồ.
  await send(p, 'TIC-E2E hỏi tồn kho')
  const chips = p.getByRole('group', { name: 'Gợi ý bước tiếp' })
  await expect(chips.getByRole('button')).toHaveCount(2, { timeout: 60_000 })
  await capture(p, bag, 'c-chips', chips)

  await send(p, 'CF-E2E hỏi phần lương')
  const ask = chat.getByRole('article', { name: /hỏi bạn/ })
  await expect(ask.getByRole('radio', { name: 'Ngày trả lương' })).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'c-ask-waiting', ask)
  await ask.getByRole('radio', { name: 'Ngày trả lương' }).check()
  await ask.getByRole('button', { name: 'Gửi', exact: true }).click()
  await expect(chat.getByText('Dạ, công ty trả lương vào ngày 5 hằng tháng.')).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'c-ask-answered', chat.getByText('Dạ, công ty trả lương vào ngày 5 hằng tháng.'))

  await send(p, 'TIC-E2E soạn email nhắc công nợ')
  const drafts = chat.locator('.dr-card')
  await expect(drafts).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByText('Em đã soạn 3 bản nháp, chị chọn một bản nhé.')).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'c-drafts', drafts)

  await send(p, 'vẽ doanh thu 6 tháng của ba chi nhánh giúp chị')
  const plot = chat.locator('.plot-card')
  await expect(plot.locator('svg[data-chart]')).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByText(/TP.HCM tăng đều từ tháng 7/)).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'c-plot', plot)

  // f. Vạch chia phiên và ghi chú bàn giao. Làm trước thẻ duyệt: lời nhắc viết ghi chú chứa cả đoạn chat, mà "Gửi báo giá cho chị Hạnh" khớp kịch bản gọi tool.
  const fresh = p.getByRole('button', { name: 'Phiên mới', exact: true })
  await expect(fresh).toBeEnabled({ timeout: 30_000 })
  await fresh.click()
  const divider = chat.getByRole('separator', { name: 'Phiên mới' })
  await expect(divider).toBeVisible({ timeout: 60_000 })
  await divider.getByRole('button', { name: 'Xem ghi chú bàn giao' }).click()
  const note = chat.getByRole('article', { name: 'Ghi chú bàn giao' })
  await expect(note).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'f-session-divider', note)

  // b. Thẻ duyệt đang chờ rồi đã xử lý.
  await setAskMode(p, 'Aris')
  await send(p, 'Gửi báo giá cho chị Hạnh')
  const allow = chat.getByRole('button', { name: 'Cho phép một lần' })
  await expect(allow).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'b-approval-waiting', allow)
  await allow.click()
  const done = chat.getByText('Em đã lưu báo giá cho chị Hạnh ạ.')
  await expect(done).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'b-approval-done', done)

  // e. Ngăn bot (tab đầu, tab Cài đặt) và ngăn Hỏi ngang.
  await p.getByRole('button', { name: 'Mở thông tin Aris' }).click()
  const panel = p.getByRole('complementary', { name: 'Ngăn của Aris' })
  await expect(panel).toBeVisible()
  // Tab đầu là Cài đặt; đưa ngăn về đầu trang (setAskMode đã cuộn xuống mục duyệt), rồi chụp thêm tab Hoạt động.
  await expect(panel.getByRole('tab', { name: 'Cài đặt' })).toHaveAttribute('aria-selected', 'true')
  await panel.evaluate((el) => { for (const x of [el, ...el.querySelectorAll('*')]) x.scrollTop = 0 })
  await capture(p, bag, 'e-bot-settings', panel.getByRole('tab', { name: 'Cài đặt' }))
  await panel.getByRole('tab', { name: 'Hoạt động' }).click()
  await expect(panel.getByRole('tab', { name: 'Hoạt động' })).toHaveAttribute('aria-selected', 'true')
  await capture(p, bag, 'e-bot-activity', panel.getByRole('tab', { name: 'Hoạt động' }))
  await p.getByRole('button', { name: 'Đóng thông tin Aris' }).click()

  await p.locator('button[title="Hỏi ngang"]:not(.side-btn)').click()
  const side = p.getByRole('complementary', { name: 'Hỏi ngang' })
  await side.locator('#side-input').fill('HN-E2E đang làm gì')
  await side.locator('#side-input').press('Enter')
  await expect(side.getByText('Bot đang soạn báo cáo tồn kho, chưa xong.')).toBeVisible({ timeout: 60_000 })
  await capture(p, bag, 'e-side-ask', side)

  verdict(bag)
})

test('nhóm: cụm tác giả, chuyển việc, hai bot đang làm, Cài đặt nhóm', async ({ page: p }) => {
  test.setTimeout(360_000)
  const bag = newBag()
  await start(p, 'Thu Trang', 'chatframe-group@anphat.vn')
  for (const name of ['Tín', 'Hà', 'Mai']) await newBot(p, name)
  await setHelperModel(p)
  await p.goto('/app')
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Nhóm mới' }).click()
  const dlg = p.getByRole('dialog', { name: 'Nhóm mới' })
  await dlg.getByLabel('Tên nhóm').fill('Chốt sổ tháng 10')
  for (const name of ['Tín', 'Hà', 'Mai']) await dlg.getByRole('checkbox', { name, exact: true }).check()
  await dlg.getByRole('button', { name: 'Tạo nhóm' }).click()
  await expect(p).toHaveURL(/\/app\/g\//)

  const chat = p.locator('.transcript')
  const running = p.getByRole('region', { name: 'Đang làm' })
  await send(p, 'Chào cả nhóm, ai đang rảnh?')
  await expect(chat.getByText('Tín đang rảnh')).toBeVisible({ timeout: 30_000 })
  await expect(running).toHaveCount(0, { timeout: 30_000 })
  await send(p, 'Tín ơi, nhờ Hà đối chiếu sổ kho giúp chị')
  await expect(chat.locator('.handoff')).toContainText('Tín chuyển việc cho Hà', { timeout: 30_000 })
  await expect(chat.getByText('Hà đối chiếu xong')).toBeVisible({ timeout: 30_000 })
  await expect(running).toHaveCount(0, { timeout: 30_000 })
  await capture(p, bag, 'd-group-handoff', chat.locator('.handoff'))

  await send(p, '@Hà @Mai tổng hợp giúp số đơn CF-E2E cùng làm')
  await expect(chat.locator('.msg.bot.draft')).toHaveCount(2, { timeout: 30_000 })
  await expect(running.getByRole('button', { name: 'Dừng Hà' })).toBeVisible()
  await expect(running.getByRole('button', { name: 'Dừng Mai' })).toBeVisible()
  await capture(p, bag, 'd-group-two-running', running)
  for (const name of ['Hà', 'Mai']) await running.getByRole('button', { name: `Dừng ${name}` }).click()
  await expect(running).toHaveCount(0, { timeout: 30_000 })

  await p.getByRole('button', { name: 'Cài đặt nhóm' }).click()
  const settings = p.getByRole('complementary', { name: 'Cài đặt nhóm' })
  await expect(settings.getByRole('listitem', { name: 'Tín' })).toBeVisible()
  await capture(p, bag, 'd-group-settings', settings)

  verdict(bag)
})

/** Ảnh mốc giả của máy bot: màn 1024x640 có một "cửa sổ trình duyệt". */
const FRAME = '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="640"><rect width="1024" height="640" fill="#dfe3ea"/><rect x="80" y="60" width="864" height="520" rx="10" fill="#fff"/><rect x="80" y="60" width="864" height="44" fill="#c7ccd6"/><text x="120" y="170" font-size="30" fill="#222">Sổ chi tiết công nợ tháng 10</text></svg>'

/** Stack e2e không có máy thật: giả các lời gọi /rpc/computer/* và tệp ảnh mốc (hình dạng theo apps/web/test/computer.test.tsx). */
async function fakeComputer(p: Page) {
  const at = (min: number) => new Date(Date.UTC(2026, 10, 2, 1, min)).toISOString()
  const event = (seq: number, kind: string, data: unknown, frameFileId: string | null = null) => ({ id: `e${seq}`, seq, kind, data, frameFileId, createdAt: at(seq) })
  const events = [
    event(1, 'navigate', { args: { url: 'https://vi.wikipedia.org/wiki/K%E1%BA%BF_to%C3%A1n' } }), event(2, 'observe', {}, 'f1'),
    event(3, 'act', { args: { action: 'click', ref: 'nut-dang-nhap' } }), event(4, 'human', { start: true }), event(5, 'human', {}, 'f2'), event(6, 'human', { end: true }),
    event(7, 'act', { args: { action: 'type', text: 'công nợ tháng 10' } }), event(8, 'observe', {}, 'f3'),
  ]
  const status = { online: true, state: 'running', external: false, canControl: true, computerId: 'c1', activity: null, frameFileId: 'f3', lease: null, teach: null, today: { actions: 8, frames: 3, minutes: 7 }, files: [] }
  await p.route('**/rpc/computer/status', (r) => r.fulfill({ json: { json: status } }))
  await p.route('**/rpc/computer/events', (r) => r.fulfill({ json: { json: events } }))
  // Luồng màn hình: để treo, không trả lời, nên khung đen mà không hiện câu mất kết nối.
  await p.route('**/rpc/computer/session', () => undefined)
  // Glob của Playwright không hiểu lớp ký tự [123] nên phải dùng biểu thức chính quy.
  await p.route(/\/api\/files\/f[123]$/, (r) => r.fulfill({ contentType: 'image/svg+xml', body: FRAME }))
  const entries = Array.from({ length: 40 }, (_, i) => (i < 4
    ? { path: `thu-muc-${i + 1}`, type: 'dir', size: 0, mtime: 0 }
    : { path: `doi-soat-cong-no-thang-10-chi-nhanh-${String(i + 1).padStart(2, '0')}.xlsx`, type: 'file', size: 4096 * i, mtime: 0 }))
  await p.route('**/rpc/computer/files', (r) => r.fulfill({ json: { json: { entries, truncated: false } } }))
}

/** Cửa sổ thấp 1280x680: khung màn máy nằm gọn trong sân khấu (không đè thanh dưới). */
async function frameInStage(p: Page, name: string) {
  await p.setViewportSize({ width: 1280, height: 680 })
  await p.waitForTimeout(500)
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}-1280x680.png` })
  const m = await p.evaluate(() => ({ frame: document.querySelector('.pc-frame')!.getBoundingClientRect().bottom, stage: document.querySelector('.pc-stage')!.getBoundingClientRect().bottom }))
  expect.soft(m.frame, `${name} 1280x680: đáy .pc-frame ${m.frame} vượt đáy .pc-stage ${m.stage}`).toBeLessThanOrEqual(m.stage + 0.5)
}

/** Ngăn Tệp: 40 mục nằm trong sân khấu và cuộn bên trong; tới được mục cuối. */
async function filesScrollInside(p: Page) {
  for (const [width, height] of [...SIZES, [1280, 680]] as const) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(400)
    const m = await p.locator('.pc-files-dock').evaluate((dock) => {
      const stage = dock.closest('.pc-stage')!.getBoundingClientRect(), box = dock.getBoundingClientRect()
      dock.scrollTop = dock.scrollHeight
      const last = dock.querySelector('li:last-child')!.getBoundingClientRect()
      const out = { top: box.top, bottom: box.bottom, stageTop: stage.top, stageBottom: stage.bottom, scroll: dock.scrollHeight, client: dock.clientHeight, lastTop: last.top, lastBottom: last.bottom }
      dock.scrollTop = 0
      return out
    })
    const at = `ngăn Tệp ${width}x${height}: ${JSON.stringify(m)}`
    expect.soft(m.top, at).toBeGreaterThanOrEqual(m.stageTop - 0.5)
    expect.soft(m.bottom, at).toBeLessThanOrEqual(m.stageBottom + 0.5)
    expect.soft(m.scroll, `${at} (phải cuộn bên trong)`).toBeGreaterThan(m.client)
    expect.soft(m.lastBottom, `${at} (mục cuối sau khi cuộn)`).toBeLessThanOrEqual(m.bottom + 0.5)
  }
  await p.setViewportSize({ width: 1440, height: 900 })
}

test('máy tính của bot: trang xem máy và xem lại phiên', async ({ page: p }) => {
  test.setTimeout(240_000)
  const bag = newBag()
  await start(p, 'Hải Yến', 'chatframe-pc@anphat.vn')
  const botPath = new URL(p.url()).pathname
  await fakeComputer(p)
  await p.goto(`${botPath}/computer`)
  await expect(p.getByRole('heading', { level: 1, name: 'Máy của Aris' })).toBeVisible()
  await expect(p.locator('.pc-events li').first()).toBeVisible()
  await capture(p, bag, 'g-computer-viewer')
  await frameInStage(p, 'g-computer-viewer')
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.getByRole('navigation', { name: 'Ngăn dưới' }).getByRole('button', { name: 'Tệp' }).click()
  await expect(p.locator('.pc-files-dock li')).toHaveCount(40)
  await capture(p, bag, 'g-computer-files')
  await filesScrollInside(p)
  await p.setViewportSize({ width: 1280, height: 680 })
  await p.waitForTimeout(400)
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/g-computer-files-1280x680.png` })
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.goto(`${botPath}/replay`)
  await expect(p.getByRole('heading', { level: 1, name: 'Xem lại phiên của Aris' })).toBeVisible()
  await expect(p.locator('.pc-frame img')).toBeVisible()
  await expect.poll(() => p.locator('.pc-frame img').evaluate((img: HTMLImageElement) => img.naturalWidth), { message: 'ảnh mốc tải được' }).toBe(1024)
  await capture(p, bag, 'g-computer-replay')
  await frameInStage(p, 'g-computer-replay')
  const play = p.locator('.pc-play')
  const box = (await play.boundingBox())!
  expect.soft(box.y + box.height, 'nút Phát nằm trong cửa sổ 1280x680').toBeLessThanOrEqual(680)
  await play.click({ timeout: 5_000 })
  await expect(play).toHaveAccessibleName('Tạm dừng')
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.unrouteAll({ behavior: 'ignoreErrors' })
  verdict(bag)
})

test('chat việc nền: dải đầu cuộc và kết quả', async ({ page: p }) => {
  test.setTimeout(300_000)
  const bag = newBag()
  const TITLE = 'GD4W-E2E kiểm kho máy in'
  await start(p, 'Minh Anh', 'chatframe-work@anphat.vn')
  await p.goto('/app/tables')
  await p.getByRole('button', { name: /^Tạo bảng/ }).click()
  await p.getByRole('menuitem', { name: 'Issues' }).click()
  await p.getByRole('dialog', { name: 'Bảng Issues mới' }).getByRole('button', { name: 'Tạo bảng' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Issues' })).toBeVisible()
  const drawer = p.getByRole('complementary', { name: 'Chi tiết dòng' })
  await p.getByRole('region', { name: 'Làn Cần làm' }).getByRole('button', { name: '+ Thêm' }).click()
  await drawer.getByText('Issue mới', { exact: true }).last().click()
  await drawer.getByLabel('Sửa ô Tiêu đề').fill(TITLE)
  await drawer.getByLabel('Sửa ô Tiêu đề').press('Enter')
  const work = drawer.getByRole('region', { name: 'Bot làm việc' })
  await work.getByRole('button', { name: 'Nhờ bot làm' }).click()
  const dlg = p.getByRole('dialog', { name: 'Nhờ bot làm' })
  await expect(dlg.getByLabel('Tiêu đề')).toHaveValue(TITLE)
  await dlg.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(work.getByText('Xong', { exact: true })).toBeVisible({ timeout: 90_000 })
  await work.getByRole('link', { name: 'Mở cuộc chat' }).click()
  await expect(p.locator('.work-notice')).toContainText(`Việc nền: ${TITLE}`)
  const notice = p.locator('.work-notice')
  await expect(notice).toContainText(`Việc nền: ${TITLE}`)
  await expect(p.locator('.transcript .msg-row.bot').last()).toContainText('Kho còn 12 máy in')
  await capture(p, bag, 'h-work-chat', notice)
  verdict(bag)
})
