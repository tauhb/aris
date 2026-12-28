import { expect, type Locator, type Page, test } from '@playwright/test'
import { onboard, setTheme, signUp } from './helpers.ts'

// GĐ 5B Tìm kiếm web và biểu đồ, bản vẽ docs/design/tim-kiem-bieu-do. Brave, Tavily giả và kịch bản chuyển việc dài ở global-setup.ts.
// SEARCH_SHOTS: thư mục chụp ảnh so bản vẽ (1440 và 390, sáng và tối); không đặt thì không chụp.
const SHOTS = process.env.SEARCH_SHOTS
const CTRL = () => process.env.ARIS_E2E_CTRL!

async function shot(p: Page, name: string, focus?: Locator) {
  if (!SHOTS) return
  if (focus) await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await p.mouse.move(p.viewportSize()!.width - 2, p.viewportSize()!.height / 2)
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await p.waitForTimeout(300)
  await p.screenshot({ path: `${SHOTS}/${name}-dark.png` })
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await p.waitForTimeout(300)
}
/** Ảnh 1440 rồi 390 (điện thoại), về lại 1440. `focus`: phần cần thấy, cuộn vào giữa khung trước khi chụp. */
async function shots(p: Page, name: string, focus?: Locator) {
  await shot(p, `${name}-1440`, focus)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  await shot(p, `${name}-390`, focus)
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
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

/** Bề rộng thẻ chuyển việc, hàng tin chứa nó và cột chat; cột chat không được cuộn ngang. */
async function widths(card: Locator) {
  return card.evaluate((el) => {
    const lane = el.closest('.lane')!, row = el.closest('.msg-row') ?? el.parentElement!, t = el.closest('.transcript')!
    const r = (e: Element) => e.getBoundingClientRect()
    return { cardRight: r(el).right, rowRight: r(row).right, laneRight: r(lane).right, scroll: t.scrollWidth - t.clientWidth,
      sumClipped: (() => { const s = el.querySelector('.handoff-sum') as HTMLElement; return s.scrollWidth > s.clientWidth })(),
      timeRight: r(el.querySelector('time')!).right }
  })
}

test('nhóm chat: thẻ chuyển việc tóm tắt dài co theo cột chat, cắt bằng dấu …, giờ ở mép phải', async ({ browser }) => {
  test.setTimeout(240_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Lan', 'lan-tk@anphat.vn')
  await onboard(p)
  await setTheme(p, 'light')
  for (const name of ['Tín', 'Hà']) await newBot(p, name)
  await p.getByRole('button', { name: 'Tạo mới' }).click()
  await p.getByRole('menuitem', { name: 'Nhóm mới' }).click()
  const dlg = p.getByRole('dialog', { name: 'Nhóm mới' })
  await dlg.getByLabel('Tên nhóm').fill('Đối soát quý 3')
  for (const name of ['Tín', 'Hà']) await dlg.getByRole('checkbox', { name, exact: true }).check()
  await dlg.getByRole('button', { name: 'Tạo nhóm' }).click()
  await expect(p.getByRole('heading', { level: 1, name: 'Đối soát quý 3' })).toBeVisible()

  const chat = p.locator('.transcript')
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill('@Tín đối soát hoá đơn tháng 10 rồi chuyển Hà lập báo cáo nhé.')
  await box.press('Enter')
  const card = chat.locator('.handoff')
  await expect(card).toContainText('Tín chuyển việc cho Hà', { timeout: 20_000 })
  await expect(chat.getByText(/Em lập xong báo cáo/)).toBeVisible({ timeout: 30_000 })
  await expect(p.getByRole('region', { name: 'Đang làm' })).toHaveCount(0, { timeout: 30_000 })

  // Đo cả hai bề rộng rồi mới so, để ảnh "trước khi sửa" (SEARCH_BEFORE) có đủ 1440 và 390.
  const seen: Array<[number, Awaited<ReturnType<typeof widths>>]> = []
  for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    await p.waitForTimeout(400)
    if (SHOTS && process.env.SEARCH_BEFORE) await p.screenshot({ path: `${SHOTS}/nhom-truoc-sua-${width}.png` })
    seen.push([width, await widths(card)])
  }
  for (const [width, w] of seen) {
    expect(w.scroll, `cột chat cuộn ngang ở ${width}`).toBeLessThanOrEqual(0)
    expect(w.cardRight, `thẻ rộng hơn cột chat ở ${width}`).toBeLessThanOrEqual(w.laneRight + 0.5)
    expect(w.rowRight).toBeLessThanOrEqual(w.laneRight + 0.5)
    expect(w.sumClipped, 'tóm tắt cắt bằng dấu …').toBe(true)
    expect(w.cardRight - w.timeRight, 'giờ ở mép phải thẻ').toBeLessThan(16)
  }
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
  await shots(p, 'nhom')
  await ctx.close()
})

test('kết nối của công ty: khối Tìm kiếm web đổi thứ tự, tắt nguồn, nhập khoá ba trạng thái', async ({ browser }) => {
  test.setTimeout(240_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const p = await ctx.newPage()
  await signUp(p, 'Minh Anh', 'minhanh-tk@anphat.vn')
  await onboard(p)
  await setTheme(p, 'light')
  // Tìm kiếm web nằm ở trang quản trị → Kết nối công ty (GĐ 5D).
  await p.goto('/admin/connections')
  await expect(p.getByRole('heading', { level: 1, name: 'Kết nối công ty' })).toBeVisible()

  const ws = p.getByRole('region', { name: 'Tìm kiếm web' })
  await expect(ws.getByText('Bot tìm theo thứ tự dưới đây. Nguồn tắt, chưa có khoá hay đang lỗi thì aris tự chuyển sang nguồn kế tiếp.')).toBeVisible()
  const names = () => ws.locator('.ws-name').allTextContents()
  await expect.poll(names).toEqual(['Brave', 'Tavily', 'DeepSeek', 'DuckDuckGo'])
  await expect(ws.getByText('Lấy khoá ở app.tavily.com')).toBeVisible()
  await expect(ws.getByText('Không cần khoá · hay bị DuckDuckGo chặn, nên tắt sẵn', { exact: true })).toBeVisible()
  await expect(ws.getByRole('switch', { name: 'Bật Tavily' })).toBeDisabled()

  // Khoá Tavily: đang nhập (Hiện, Lưu, Huỷ), lưu thì thành Dùng được.
  await ws.getByRole('button', { name: 'Thêm khoá Tavily' }).click()
  const tav = ws.getByLabel('Khoá Tavily', { exact: true })
  await expect(tav).toHaveAttribute('type', 'password')
  await tav.fill('tvly-e2e-khoa-dung-123456')
  await expect(ws.getByText('Bấm Lưu thì aris thử khoá với Tavily ngay. Khoá được mã hoá và không hiện lại.')).toBeVisible()
  await shots(p, 'nhapkhoa', ws.locator('.ws-row', { hasText: 'Tavily' }))
  await ws.getByRole('button', { name: 'Lưu' }).click()
  await expect(ws.getByLabel('Khoá Tavily', { exact: true })).toHaveCount(0, { timeout: 15_000 })
  await expect(ws.getByRole('switch', { name: 'Bật Tavily' })).toBeEnabled()

  // Khoá Brave sai: viền đỏ, câu của máy chủ.
  await fetch(`${CTRL()}/search-fail?side=brave&status=401`)
  await ws.getByRole('button', { name: 'Thêm khoá Brave' }).click()
  await ws.getByLabel('Khoá Brave', { exact: true }).fill('brave-e2e-khoa-sai')
  await ws.getByRole('button', { name: 'Lưu' }).click()
  await expect(ws.getByRole('alert')).toHaveText('Brave không nhận khoá này. Kiểm lại khoá rồi lưu lại.', { timeout: 15_000 })
  await expect(ws.locator('.oc-input.bad')).toBeVisible()
  await shots(p, 'khoasai', ws.locator('.ws-row', { hasText: 'Brave' }))
  await fetch(`${CTRL()}/search-fail?side=brave`)
  await ws.getByLabel('Khoá Brave', { exact: true }).fill('brave-e2e-khoa-dung')
  await ws.getByRole('button', { name: 'Lưu' }).click()
  await expect(ws.getByLabel('Khoá Brave', { exact: true })).toHaveCount(0, { timeout: 15_000 })

  // Đổi thứ tự: đưa DuckDuckGo lên trên DeepSeek, tắt Tavily; tải lại vẫn giữ.
  await ws.getByRole('button', { name: 'Đưa DuckDuckGo lên' }).click()
  await expect.poll(names).toEqual(['Brave', 'Tavily', 'DuckDuckGo', 'DeepSeek'])
  await ws.getByRole('switch', { name: 'Bật Tavily' }).click()
  await expect(ws.getByRole('switch', { name: 'Bật Tavily' })).not.toBeChecked()
  await p.reload()
  await expect.poll(names).toEqual(['Brave', 'Tavily', 'DuckDuckGo', 'DeepSeek'])
  await expect(ws.getByRole('switch', { name: 'Bật Tavily' })).not.toBeChecked()
  await ws.getByRole('button', { name: 'Đưa DuckDuckGo xuống' }).click()
  await ws.getByRole('switch', { name: 'Bật Tavily' }).click()
  await expect.poll(names).toEqual(['Brave', 'Tavily', 'DeepSeek', 'DuckDuckGo'])
  await expect(ws.getByRole('switch', { name: 'Bật Tavily' })).toBeChecked()
  await shots(p, 'timkiem', ws.locator('.kn-card'))
  await ctx.close()
})

/** Thẻ `search` như runtime đăng sau web_search (apps/runtime/src/web-search/card.ts), số liệu như bản vẽ dongtim-*. */
const SEARCH_CARD = {
  kind: 'search', id: 'e2e-search', source: 'Brave', resultCount: 8,
  queries: ['quy định hoá đơn điện tử mới thời điểm áp dụng', 'hướng dẫn chuẩn bị hoá đơn điện tử doanh nghiệp'],
  results: [
    { title: 'Hướng dẫn mới về hoá đơn điện tử cho doanh nghiệp', url: 'https://gdt.gov.vn/hoa-don-dien-tu' },
    { title: 'Những điểm cần chuẩn bị khi đổi phần mềm hoá đơn', url: 'https://thuvienphapluat.vn/phan-mem-hoa-don' },
    { title: 'Hỏi đáp: thời điểm áp dụng quy định hoá đơn mới', url: 'https://mof.gov.vn/hoi-dap' },
    { title: 'Doanh nghiệp nhỏ cần làm gì trước kỳ khai thuế quý 1', url: 'https://vnexpress.net/khai-thue-quy-1' },
    { title: 'Mẫu hoá đơn điện tử có mã của cơ quan thuế', url: 'https://gdt.gov.vn/mau-hoa-don' },
  ],
}

/**
 * Gắn thẻ search vào lịch sử thread ngay sau tin người có `after` (đường oRPC thật, chỉ thêm một tin).
 * e2e không gọi được nguồn tìm thật (runtime chặn mạng nội bộ, không có cửa test); đường runtime đăng thẻ có test ở apps/runtime/test/web-search.e2e.test.ts.
 */
async function injectSearchCard(p: Page, after: string) {
  await p.route('**/rpc/threads/history', async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { json: { messages: Array<Record<string, any>> }; meta?: Array<[number, ...Array<string | number>]> }
    const msgs = body.json.messages
    const at = msgs.findIndex((m) => m.role === 'user' && JSON.stringify(m.blocks).includes(after))
    if (at < 0) return route.fulfill({ response: res, json: body })
    const base = msgs[at]!
    // Runtime đăng thẻ bằng projector.postCard: role 'bot', cùng runId với lượt trả lời. Lấy tác giả và runId từ tin bot đầu tiên sau câu hỏi.
    const reply = msgs.slice(at + 1).find((m) => m.role === 'bot')
    const card = { ...(reply ?? base), id: 'e2e-search-msg', role: 'bot', seq: base.seq + 0.5, replyToId: null, reactions: [], blocks: [{ type: 'card', card: SEARCH_CARD }] }
    msgs.splice(at + 1, 0, card)
    // Ngày giờ của oRPC nằm ở meta theo vị trí trong mảng: dời các tin phía sau, thêm mục cho tin mới.
    const meta = (body.meta ?? []).map((e) => (e[1] === 'messages' && typeof e[2] === 'number' && e[2] > at ? [e[0], e[1], e[2] + 1, ...e.slice(3)] : e)) as Array<[number, ...Array<string | number>]>
    for (const e of body.meta ?? []) if (e[1] === 'messages' && e[2] === at) meta.push([e[0], 'messages', at + 1, ...e.slice(3)] as [number, ...Array<string | number>])
    body.meta = meta
    await route.fulfill({ response: res, json: body })
  })
}

async function ask(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

test('chat: thẻ biểu đồ từ render_plot (năm kiểu Plot và bánh, rê chuột, Xem bảng, tải CSV, PNG) và dòng tìm kiếm', async ({ browser }) => {
  test.setTimeout(300_000)
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const p = await ctx.newPage()
  await signUp(p, 'Lan', 'lan-bd@anphat.vn')
  await onboard(p)
  await setTheme(p, 'light')
  await newBot(p, 'Tín')
  const chat = p.locator('.transcript')

  // Đường: rê chuột tới T9 thấy đường dọc và hộp giá trị.
  await ask(p, 'Tín vẽ doanh thu 6 tháng của ba chi nhánh từ tệp doanh-thu.csv giúp chị.')
  const line = chat.locator('.plot-card', { hasText: 'Doanh thu 6 tháng theo chi nhánh' })
  await expect(line.locator('svg[data-chart]')).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByText(/TP.HCM tăng đều từ tháng 7/)).toBeVisible({ timeout: 30_000 })
  await expect(line.locator('.plot-legend li')).toHaveText(['Hà Nội', 'Đà Nẵng', 'TP.HCM'])
  await expect(line.getByText('Triệu đồng · 18 dòng · từ doanh-thu.csv')).toBeVisible()
  await expect(line.locator('svg[data-chart]')).toContainText('1.500')
  const hoverT9 = async () => {
    const box = (await line.locator('.plot-box').boundingBox())!
    // T9 là mốc thứ năm trên trục điểm có đệm nửa bước ở hai đầu.
    const left = 46, right = 12, step = (box.width - left - right) / 6
    await line.locator('.plot-box').scrollIntoViewIfNeeded()
    const b2 = (await line.locator('.plot-box').boundingBox())!
    await p.mouse.move(b2.x + left + step * 4.5, b2.y + b2.height / 2)
    await expect(line.locator('.plot-tip b')).toHaveText('T9')
  }
  await hoverT9()
  await expect(line.locator('.plot-tip')).toContainText('TP.HCM1.240')
  await expect(line.locator('.plot-hair')).toBeVisible()
  if (SHOTS) {
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await p.setViewportSize({ width: w, height: h })
      await p.waitForTimeout(400)
      for (const theme of ['light', 'dark'] as const) {
        await p.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
        await p.waitForTimeout(300)
        await hoverT9()
        await p.screenshot({ path: `${SHOTS}/bieudo-${w}${theme === 'dark' ? '-toi' : ''}.png` })
      }
      await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    }
    await p.setViewportSize({ width: 1440, height: 900 })
    await p.waitForTimeout(400)
  }

  // Tải CSV đúng số liệu, tên theo tiêu đề.
  const [csv] = await Promise.all([p.waitForEvent('download'), line.getByRole('button', { name: 'Tải CSV' }).click()])
  expect(csv.suggestedFilename()).toBe('Doanh thu 6 tháng theo chi nhánh.csv')
  const text = (await (await import('node:fs/promises')).readFile((await csv.path())!, 'utf8')).replace(/^﻿/, '')
  expect(text.split('\r\n').slice(0, 3)).toEqual(['Tháng,Chi nhánh,Doanh thu', 'T5,Hà Nội,820', 'T6,Hà Nội,860'])
  expect(text.trimEnd().split('\r\n')).toHaveLength(19)
  // Tải PNG ra ảnh PNG thật.
  const [png] = await Promise.all([p.waitForEvent('download'), line.getByRole('button', { name: 'Tải PNG' }).click()])
  expect(png.suggestedFilename()).toBe('Doanh thu 6 tháng theo chi nhánh.png')
  if (SHOTS) await png.saveAs(`${SHOTS}/tai-png.png`)
  const bytes = await (await import('node:fs/promises')).readFile((await png.path())!)
  expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])

  // Cột chồng, mở bảng: nút đổi thành Ẩn bảng.
  await ask(p, 'Vẽ dạng cột chồng để chị thấy tổng từng tháng nhé.')
  const stacked = chat.locator('.plot-card', { hasText: 'Doanh thu theo tháng, chồng theo chi nhánh' })
  await expect(stacked.locator('svg[data-chart] g[aria-label="bar"] rect')).toHaveCount(18, { timeout: 30_000 })
  await expect(chat.getByText(/Tháng 10 tổng doanh thu cao nhất/)).toBeVisible({ timeout: 30_000 })
  await stacked.getByRole('button', { name: 'Xem bảng' }).click()
  await expect(stacked.getByRole('button', { name: 'Ẩn bảng' })).toBeVisible()
  await expect(stacked.locator('th')).toHaveText(['Tháng', 'Hà Nội', 'Đà Nẵng', 'TP.HCM'])
  await expect(stacked.locator('tbody tr').nth(4)).toHaveText(/T9.*950.*500.*1\.240/)
  await shots(p, 'bang', stacked)

  // Bốn kiểu còn lại trong một lượt.
  await ask(p, 'Tín vẽ thêm các kiểu còn lại cho chị so.')
  await expect(chat.getByText('Em vẽ thêm bốn kiểu còn lại để chị so.')).toBeVisible({ timeout: 30_000 })
  for (const t of ['Doanh thu quý 3 theo chi nhánh', 'Tồn quỹ tiền mặt 8 tuần', 'Giá trị hoá đơn và số ngày trả chậm', 'Chi phí quý 3 theo nhóm']) {
    await expect(chat.locator('.plot-card', { hasText: t }).locator('svg[data-chart]')).toBeVisible({ timeout: 15_000 })
  }
  await expect(chat.locator('.plot-card', { hasText: 'Doanh thu quý 3 theo chi nhánh' }).locator('svg[data-chart]')).toContainText('3.410')
  await expect(chat.locator('.plot-card', { hasText: 'Giá trị hoá đơn' }).locator('g[aria-label="dot"] circle')).toHaveCount(16)
  await expect(chat.locator('.plot-card', { hasText: 'Chi phí quý 3' }).locator('svg[data-chart]')).toContainText('Lương52%')
  // Không cuộn ngang ở 390.
  await p.setViewportSize({ width: 390, height: 844 })
  await p.waitForTimeout(400)
  expect(await chat.evaluate((t) => t.scrollWidth - t.clientWidth)).toBeLessThanOrEqual(0)
  await p.setViewportSize({ width: 1440, height: 900 })
  if (SHOTS) {
    for (const t of ['Doanh thu quý 3 theo chi nhánh', 'Tồn quỹ tiền mặt 8 tuần', 'Giá trị hoá đơn và số ngày trả chậm', 'Chi phí quý 3 theo nhóm']) {
      const slug = { 'Doanh thu quý 3 theo chi nhánh': 'bar', 'Tồn quỹ tiền mặt 8 tuần': 'area', 'Giá trị hoá đơn và số ngày trả chậm': 'dot', 'Chi phí quý 3 theo nhóm': 'pie' }[t]
      await shots(p, `kieu-${slug}`, chat.locator('.plot-card', { hasText: t }))
    }
  }

  // Dòng tìm kiếm: thu gọn rồi mở ra.
  await injectSearchCard(p, 'quy định mới về hoá đơn điện tử')
  await ask(p, 'Tín xem giúp chị quy định mới về hoá đơn điện tử áp dụng từ khi nào, có gì phải chuẩn bị không?')
  await expect(chat.getByText(/Chị muốn em lập danh sách việc cần làm không\?/)).toBeVisible({ timeout: 30_000 })
  await expect(p.getByText('Tín đang làm…')).toHaveCount(0, { timeout: 30_000 })
  await p.reload()
  const sl = chat.locator('.search-line')
  const head = sl.getByRole('button', { name: 'Đã tìm 2 câu · Brave · 8 kết quả' })
  await expect(head).toBeVisible({ timeout: 15_000 })
  await shots(p, 'dongtim-thugon', sl)
  await head.click()
  await expect(sl.getByText('Câu tìm')).toHaveCount(2)
  await expect(sl.getByRole('link')).toHaveCount(4)
  await expect(sl.getByRole('link').first()).toHaveAttribute('rel', 'noopener noreferrer nofollow')
  await expect(sl.locator('.sl-host').first()).toHaveText('gdt.gov.vn')
  await expect(sl.getByRole('button', { name: 'Và 4 kết quả khác' })).toBeVisible()
  await expect(sl).not.toContainText('Bot chỉ đọc trang')
  await shots(p, 'dongtim', sl)
  await ctx.close()
})
