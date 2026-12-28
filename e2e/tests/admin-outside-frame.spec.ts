import { mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { type Browser, type BrowserContext, expect, type Frame, type Locator, type Page, test } from '@playwright/test'
import { audit, setTheme } from './audit.ts'
import { type Bag, capture, type CaptureOptions, newBag, overflows, PHONE, SHOTS, smallTargets, verdict } from './frame-audit.ts'
import { onboard, pw, signUp } from './helpers.ts'

// Bước 3 đợt 4: Quản trị, Cài đặt, Hội thoại khách, màn ngoài app, trạng thái đang tải và lỗi còn thiếu.
// ARIS_E2E_SHOTS=<thư mục> thì chụp 1440, 768, 390, sáng và tối. Đo thì luôn chạy. Một cảnh hỏng được ghi lại rồi chạy tiếp cảnh sau.
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000, viewport: { width: 1440, height: 900 } })

const DESKTOP = [1440, 900] as const
const TABLET = [768, 1024] as const
const ALL = [DESKTOP, TABLET, PHONE] as const

const FAILED = 'Cảnh không dựng được'
const FLASH = 'Không nháy sai màu (data-theme đúng từ khung đầu)'
const FONTS = 'Không gọi Google Fonts'
const ERRORS = 'Trạng thái lỗi có câu báo'

const note = (bag: Bag, title: string, text: string) => {
  const set = bag.extra.get(title) ?? new Set<string>()
  bag.extra.set(title, set)
  set.add(text)
}

/** Đo bằng capture của khung chung ở đủ ba cỡ. */
const shot = (p: Page, bag: Bag, name: string, roots: string, boxes: string, extra: Partial<CaptureOptions> = {}) =>
  capture(p, bag, name, { roots, boxes, sizes: ALL, ...extra })

/** Đo đúng một hộp (hộp thoại nằm trong lớp phủ khác): đánh dấu hộp rồi chỉ đo trong đó. */
async function shotBox(p: Page, bag: Bag, name: string, box: Locator, extra: Partial<CaptureOptions> = {}) {
  await expect(box).toBeVisible()
  await box.evaluate((el) => el.setAttribute('data-audit', name))
  const sel = `[data-audit="${name}"]`
  await shot(p, bag, name, sel, sel, extra)
}

/**
 * Màn ngoài app (trang do API dựng, widget, trang công khai): đổi sáng tối bằng emulateMedia vì không đọc lựa chọn đã lưu hay không có data-theme.
 * `frame`: đo trong iframe (widget), ảnh vẫn chụp cả trang.
 */
async function outside(p: Page, bag: Bag, name: string, { frame, roots = 'body', boxes = 'main' }: { frame?: Frame; roots?: string; boxes?: string } = {}) {
  const target = (frame ?? p) as unknown as Page // audit, overflows, smallTargets chỉ dùng evaluate, Frame cũng có.
  for (const [width, height] of ALL) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(400)
    await p.mouse.move(width - 2, height / 2)
    for (const theme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme: theme })
      await p.waitForTimeout(450)
      if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}-${width}-${theme}.png` })
      for (const x of await audit(target)) bag.audit.add(`${x} [${name} · ${width} · ${theme}]`)
    }
    await p.emulateMedia({ colorScheme: 'light' })
    if (width === 390) {
      for (const x of await overflows(target, boxes)) bag.scroll.add(`[${name}] ${x}`)
      for (const x of await smallTargets(target, roots)) bag.touch.add(`[${name}] ${x}`)
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
}

/** Một cảnh hỏng thì ghi lại (kèm ảnh), đóng những gì đang mở và đi tiếp. */
async function scene(p: Page, bag: Bag, name: string, fn: () => Promise<void>) {
  try { await fn() } catch (e) {
    note(bag, FAILED, `${name}: ${String((e as Error).message).replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter(Boolean).slice(0, 6).join(' | ')}`)
    console.log(`CẢNH HỎNG ${[...bag.extra.get(FAILED)!].at(-1)}`)
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/hong-${name}.png` }).catch(() => undefined)
    await p.keyboard.press('Escape').catch(() => undefined)
    await p.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined)
  }
}

/** Ghi mọi request tới Google Fonts của một context. */
function watchFonts(ctx: BrowserContext, bag: Bag) {
  ctx.on('request', (r) => { if (/\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.url())) note(bag, FONTS, r.url()) })
}

/** Bài hỏng giữa chừng vẫn báo lỗi đo của các cảnh đã qua. */
async function run(p: Page, body: (bag: Bag) => Promise<void>) {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const bag = newBag()
  watchFonts(p.context(), bag)
  try { await body(bag) } finally { verdict(bag) }
}

/** Context chưa đăng nhập. */
async function visitor(browser: Browser, bag: Bag, colorScheme: 'light' | 'dark' = 'light') {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme })
  watchFonts(ctx, bag)
  const page = await ctx.newPage()
  page.setDefaultTimeout(20_000)
  return { ctx, page }
}

/** Đăng ký, qua onboarding, giao diện sáng. */
async function start(p: Page, name: string, email: string) {
  const mail = `${Date.now()}-${email}`
  await signUp(p, name, mail)
  await onboard(p)
  await setTheme(p, 'light')
  return mail
}

async function rpc<T = unknown>(p: Page, path: string, input?: unknown): Promise<T> {
  const r = await p.request.post(`/rpc/${path}`, { data: { json: input } })
  const body = await r.json().catch(() => null) as { json?: T } | null
  if (!r.ok()) throw new Error(`rpc ${path} ${r.status()}: ${JSON.stringify(body)}`)
  return body!.json as T
}

/** Mời rồi đăng ký bằng liên kết mời ở context riêng; trả trang của thành viên đã vào app. */
async function joinAsMember(browser: Browser, bag: Bag, admin: Page, name: string, email: string) {
  const mail = `${Date.now()}-${email}`
  const { inviteUrl } = await rpc<{ inviteUrl: string }>(admin, 'members/invite', { email: mail, role: 'member' })
  const u = new URL(inviteUrl)
  const { ctx, page } = await visitor(browser, bag)
  await page.goto(`${u.pathname}${u.hash}`)
  await page.getByLabel('Tên của bạn').fill(name)
  await page.getByLabel('Email').fill(mail)
  await page.getByLabel('Mật khẩu').fill(pw)
  await page.getByRole('button', { name: 'Tạo tài khoản' }).click()
  await page.getByRole('button', { name: 'Công việc' }).click()
  await page.getByRole('button', { name: '2–10' }).click()
  await page.getByRole('button', { name: 'Tiếp tục' }).click()
  await expect(page.getByRole('heading', { name: 'Chọn model cho Aris' })).toBeVisible()
  await page.getByRole('button', { name: 'Bắt đầu' }).click()
  await expect(page.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
  await setTheme(page, 'light')
  return { ctx, page }
}

async function send(p: Page, text: string) {
  const box = p.getByLabel('Tin nhắn', { exact: true })
  await box.fill(text)
  await box.press('Enter')
}

const h1 = (p: Page, name: string) => p.getByRole('heading', { level: 1, name })

const ADMIN: Array<[string, string]> = [
  ['overview', '/admin'], ['module', '/admin/module'], ['members', '/admin/members'], ['skill', '/admin/skill'], ['knowledge', '/admin/knowledge'],
  ['connections', '/admin/connections'], ['plugin-api', '/admin/plugin-api'], ['member-assets', '/admin/member-assets'], ['usage', '/admin/usage'],
  ['ratings', '/admin/ratings'], ['budget', '/admin/budget'], ['pricing', '/admin/pricing'], ['notifications', '/admin/notifications'], ['audit-log', '/admin/audit-log'],
]

test('Quản trị: mười bốn mục, hộp mời thành viên, menu mục ở điện thoại', async ({ page: p, browser }) => {
  test.setTimeout(900_000)
  await run(p, async (bag) => {
    await start(p, 'Minh Anh', 'quan-tri@anphat-d4.vn')
    await scene(p, bag, 'qt-du-lieu', async () => {
      const spaces = await rpc<Array<{ id: string }>>(p, 'spaces/list')
      await rpc(p, 'admin/departments/create', { name: 'Kế toán' })
      await rpc(p, 'admin/departments/create', { name: 'Kinh doanh và chăm sóc khách hàng khu vực phía Nam' })
      await rpc(p, 'admin/kb/create', { name: 'Quy chế công ty', description: 'Nghỉ phép, giờ làm việc, công tác phí.', scope: { all: true, spaceIds: [], departmentIds: [] } })
      await rpc(p, 'admin/budget/set', { scope: 'org', amount: 50 })
      expect(spaces.length).toBeGreaterThan(0)
    })
    // Một lượt chat có đánh giá chưa tốt: Tổng quan, Usage, Đánh giá có số.
    await scene(p, bag, 'qt-du-lieu-danh-gia', async () => {
      await p.goto('/app')
      await send(p, 'Chào Aris, tóm tắt việc hôm nay giúp chị')
      await expect(p.locator('.transcript .msg-row.bot').last()).toBeVisible({ timeout: 60_000 })
      // Hàng nút dưới tin chỉ hiện khi rê chuột.
      await p.locator('.transcript .msg-row.bot').last().hover()
      await p.getByRole('button', { name: 'Câu trả lời chưa ổn' }).last().click()
      const pop = p.getByRole('dialog', { name: /Chưa ổn ở đâu/ })
      await pop.getByRole('textbox').fill('Câu trả lời còn chung chung, chưa nêu việc nào cụ thể.')
      await pop.getByRole('button', { name: 'Gửi' }).click()
      await expect(pop).toBeHidden()
    })
    // Thành viên đề xuất skill: Thành viên có hai người, Skill công ty có mục chờ duyệt.
    await scene(p, bag, 'qt-du-lieu-thanh-vien', async () => {
      const member = await joinAsMember(browser, bag, p, 'Lan Nguyễn Thị Phương', 'lan@anphat-d4.vn')
      const lan = member.page
      await lan.goto('/app/skills/mine')
      await lan.getByRole('button', { name: 'Skill mới' }).click()
      const ed = lan.locator('.pg-main')
      await ed.getByLabel('Tên').fill('viet-email-khach')
      await ed.getByLabel(/^Mô tả/).fill('Viết email trả lời khách hỏi giá và lịch giao hàng')
      await ed.getByLabel('Nội dung').fill('# Viết email\nXưng em, gọi anh/chị.')
      await lan.getByRole('radio', { name: 'Tất cả space của bạn' }).check()
      await lan.getByRole('button', { name: 'Lưu skill' }).click()
      await lan.getByRole('button', { name: 'Đề xuất lên công ty' }).click()
      await expect(lan.getByText('Chờ duyệt').first()).toBeVisible()
      await member.ctx.close()
    })

    for (const [key, path] of ADMIN) {
      await scene(p, bag, `qt-${key}`, async () => {
        await p.goto(path)
        await expect(p.locator('.adm-main :is(h1, h2)').first()).toBeAttached()
        await p.waitForTimeout(1500)
        await shot(p, bag, `qt-${key}`, '.adm-main, .adm-top', '.adm-main')
      })
    }
    await scene(p, bag, 'qt-moi-thanh-vien', async () => {
      await p.goto('/admin/members')
      await p.getByRole('button', { name: 'Mời thành viên' }).click()
      const dlg = p.getByRole('dialog', { name: 'Mời thành viên' })
      await shotBox(p, bag, 'qt-moi-thanh-vien', dlg)
      await dlg.getByLabel('Email').fill(`moi-${Date.now()}@anphat-d4.vn`)
      await dlg.getByRole('button', { name: 'Mời', exact: true }).click()
      await expect(dlg.getByLabel('Liên kết mời')).toHaveValue(/^https?:/)
      await shotBox(p, bag, 'qt-lien-ket-moi', dlg)
      await dlg.getByRole('button', { name: 'Đóng', exact: true }).click()
    })
    await scene(p, bag, 'qt-menu-muc', async () => {
      await p.goto('/admin')
      await p.setViewportSize({ width: 390, height: 844 })
      await p.locator('.adm-top-btn').click()
      const menu = p.getByRole('menu', { name: 'Các mục quản trị' })
      await expect(menu).toBeVisible()
      await capture(p, bag, 'qt-menu-muc', { roots: '.adm-top-menu', boxes: '.adm-top-menu', sizes: [PHONE] })
    })
  })
})

const SETTINGS = ['account', 'general', 'models', 'voice', 'notifications', 'channels', 'usage', 'spaces', 'secrets', 'api-keys', 'computers', 'approvals', 'archived']

test('Cài đặt: mười ba mục, hộp khoá API, hộp nối kênh, Kết nối, Plugin, bảng tìm nhanh', async ({ page: p }) => {
  test.setTimeout(900_000)
  await run(p, async (bag) => {
    await start(p, 'Thu Trang', 'cai-dat@anphat-d4.vn')
    for (const key of SETTINGS) {
      await scene(p, bag, `cd-${key}`, async () => {
        await p.goto(`/app?settings=${key}`)
        await expect(p.locator('.settings-body :is(h1, h2, h3)').first()).toBeAttached()
        await p.waitForTimeout(1200)
        await shot(p, bag, `cd-${key}`, '.settings-overlay', '.settings, .settings-body')
      })
    }
    await scene(p, bag, 'cd-hop-khoa-api', async () => {
      await p.goto('/app?settings=api-keys')
      await p.getByRole('button', { name: /^Tạo khoá( đầu tiên)?$/ }).first().click()
      const dlg = p.getByRole('dialog', { name: 'Tạo khoá API', exact: true })
      await shotBox(p, bag, 'cd-hop-khoa-api', dlg)
    })
    await scene(p, bag, 'cd-hop-noi-kenh', async () => {
      await p.goto('/app?settings=channels')
      await p.getByRole('button', { name: 'Nối kênh' }).click()
      await expect(p.getByRole('menuitem', { name: /Telegram/ })).toBeVisible()
      await capture(p, bag, 'cd-menu-noi-kenh', { roots: '.ch-add [role=menu]', boxes: '.ch-add [role=menu]', sizes: [DESKTOP] })
      await p.getByRole('menuitem', { name: /Telegram/ }).click()
      await shotBox(p, bag, 'cd-hop-noi-kenh', p.getByRole('dialog', { name: 'Nối Telegram' }))
    })
    for (const [name, path] of [['ket-noi-cua-toi', '/app/skills/connections'], ['plugin', '/app/skills/plugin']] as const) {
      await scene(p, bag, name, async () => {
        await p.goto(path)
        await expect(p.locator('.pg-main :is(h1, h2)').first()).toBeAttached()
        await p.waitForTimeout(1500)
        await shot(p, bag, name, '.pg-main, .tabbar', '.pg-main, .pg-body')
      })
    }
    const palette = p.getByRole('dialog', { name: 'Tìm nhanh' })
    for (const [name, q] of [['tim-nhanh-ket-qua', 'Cài đặt'], ['tim-nhanh-trong', 'zzqqxx khongco']] as const) {
      await scene(p, bag, name, async () => {
        await p.goto('/app')
        await expect(p.getByLabel('Tin nhắn', { exact: true })).toBeVisible()
        await p.keyboard.press('ControlOrMeta+k')
        await palette.getByRole('combobox', { name: 'Tìm nhanh' }).fill(q)
        if (name === 'tim-nhanh-trong') await expect(palette.locator('.cmdk-none')).toBeVisible()
        else await expect(palette.getByRole('option').first()).toBeVisible()
        await p.waitForTimeout(800)
        await shot(p, bag, name, '.cmdk', '.cmdk, .cmdk-list')
      })
    }
  })
})

const ctl = async (op: string, body: unknown = {}) => (await fetch(`${process.env.ARIS_E2E_TG_URL}/_ctl/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const sentTexts = async () => ((await ctl('sent')) as Array<{ chatId: string; text?: string }>)

test('Hội thoại khách: danh sách, tin khách và bot, thẻ chuyển người, thông tin khách, trả lời', async ({ page: p }) => {
  test.setTimeout(600_000)
  await run(p, async (bag) => {
    await start(p, 'Lan', 'khach@anphat-d4.vn')
    await scene(p, bag, 'khach-trong', async () => {
      await p.goto('/app/inbox')
      await expect(p.getByRole('tab', { name: /Cần người/ })).toBeVisible()
      await shot(p, bag, 'khach-trong', '.ib-list, .tabbar, .pg-main', '.ib-list')
    })
    await p.goto('/app?settings=channels')
    await p.getByRole('button', { name: 'Nối kênh' }).click()
    await p.getByRole('menuitem', { name: /Telegram/ }).click()
    const dlg = p.getByRole('dialog', { name: 'Nối Telegram' })
    await dlg.getByLabel('Token từ BotFather').fill(process.env.ARIS_E2E_TG_TOKEN!)
    await dlg.getByRole('button', { name: 'Kiểm và nối' }).click()
    await expect(p.getByRole('heading', { name: 'Shop An Phát' })).toBeVisible()
    try {
      await scene(p, bag, 'khach-chi-tiet-kenh', async () => {
        await shot(p, bag, 'cd-chi-tiet-kenh', '.settings-overlay', '.settings, .settings-body')
        const hoursLine = p.locator('button.ch-line', { hasText: 'Giờ làm việc' })
        await hoursLine.click()
        const hours = p.getByRole('dialog', { name: 'Giờ làm việc' })
        await shotBox(p, bag, 'cd-gio-lam-viec', hours)
        await hours.getByRole('switch', { name: 'Cả ngày' }).check()
        await hours.getByRole('button', { name: 'Lưu' }).click()
        await expect(hours).toHaveCount(0)
      })
      await ctl('dm', { chatId: 801, name: 'Chị Hạnh', text: 'Cho chị hỏi giá bàn gỗ' })
      await expect.poll(async () => (await sentTexts()).some((s) => s.chatId === '801' && s.text === 'Dạ bàn gỗ sồi giá 4.500.000đ ạ.'), { timeout: 45_000 }).toBe(true)
      await ctl('dm', { chatId: 802, name: 'Công ty TNHH Nội thất An Cư chi nhánh Bình Dương', text: 'Cho hỏi giá sỉ' })
      await ctl('dm', { chatId: 801, name: 'Chị Hạnh', text: 'cho chị hỏi đổi áo size L' })

      const open = async () => {
        await p.goto('/app/inbox')
        await p.getByRole('tab', { name: /Tất cả/ }).click()
        await p.locator('.ib-row', { hasText: 'Chị Hạnh' }).click()
        await expect(p.getByPlaceholder('Trả lời thay bot')).toBeVisible()
      }
      const card = p.getByRole('region', { name: 'Bot chuyển cho bạn' })
      await scene(p, bag, 'khach-danh-sach', async () => {
        await p.goto('/app/inbox')
        await p.getByRole('tab', { name: /Cần người/ }).click()
        await expect(p.locator('.ib-row', { hasText: 'Chị Hạnh' }).getByText('Khách xin gặp người')).toBeVisible({ timeout: 90_000 })
        await p.getByRole('tab', { name: /Tất cả/ }).click()
        await expect(p.locator('.ib-row')).toHaveCount(2, { timeout: 30_000 })
        await shot(p, bag, 'khach-danh-sach', '.ib-list, .tabbar', '.ib-list')
      })
      await scene(p, bag, 'khach-the-chuyen-nguoi', async () => {
        await open()
        await expect(card).toBeVisible()
        await shot(p, bag, 'khach-the-chuyen-nguoi', '.ib, .pg-main', '.ib-list, .ib-msgs', { focus: card })
        await shot(p, bag, 'khach-tin-bot', '.ib, .pg-main', '.ib-list, .ib-msgs', { focus: p.getByText('Dạ bàn gỗ sồi giá 4.500.000đ ạ.').last() })
      })
      await scene(p, bag, 'khach-thong-tin', async () => {
        await open()
        await p.locator('.ib-conv-name').click()
        const side = p.getByRole('complementary', { name: 'Thông tin hội thoại' })
        await expect(side).toBeVisible()
        await shotBox(p, bag, 'khach-thong-tin', side)
      })
      await scene(p, bag, 'khach-tra-loi', async () => {
        await open()
        await p.getByPlaceholder('Trả lời thay bot').fill('Dạ em Lan đây, chị cho em xin mã đơn để em kiểm tra việc đổi size giúp chị nhé.')
        await p.getByRole('button', { name: 'Gửi', exact: true }).click()
        const mine = p.getByText('Dạ em Lan đây, chị cho em xin mã đơn').last()
        await expect(mine).toBeVisible()
        await shot(p, bag, 'khach-tra-loi', '.ib, .pg-main', '.ib-list, .ib-msgs', { focus: mine })
        // "Trả cho bot" nằm ở cột thông tin, mở bằng tên khách.
        await p.locator('.ib-conv-name').click()
        const side = p.getByRole('complementary', { name: 'Thông tin hội thoại' })
        await expect(side.getByRole('button', { name: 'Trả cho bot' })).toBeVisible()
        await shotBox(p, bag, 'khach-tiep-quan', side)
      })
    } finally {
      // Gỡ kênh để token Telegram giả dùng được cho bài khác.
      await scene(p, bag, 'khach-don-kenh', async () => {
        await p.goto('/app?settings=channels')
        await p.locator('.ch-row', { hasText: 'Shop An Phát' }).click()
        await p.getByRole('button', { name: 'Xoá kênh' }).click()
        await p.getByRole('alertdialog').getByRole('button', { name: 'Xoá' }).click()
        await expect(p.locator('.ch-row', { hasText: 'Shop An Phát' })).toHaveCount(0)
      })
    }
  })
})

/** data-theme đúng ngay khi app chưa chạy (chặn main.tsx) và ở mọi khung hình được vẽ khi app chạy. */
async function noFlash(browser: Browser, bag: Bag, label: string, path: string, system: 'light' | 'dark', stored: 'light' | 'dark' | null, want: 'light' | 'dark') {
  for (const blocked of [true, false]) {
    const { ctx, page } = await visitor(browser, bag, system)
    await ctx.addInitScript((s) => {
      if (s) localStorage.setItem('aris.theme', s)
      const seen: string[] = []
      ;(window as unknown as { __themes: string[] }).__themes = seen
      const tick = () => { const t = document.documentElement?.dataset.theme ?? '(không có)'; if (document.body && !seen.includes(t)) seen.push(t); requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    }, stored)
    if (blocked) await page.route('**/src/main.tsx*', (r) => r.abort())
    await page.goto(path)
    if (!blocked) await expect(page.locator('#root :is(h1, button)').first()).toBeVisible()
    await page.waitForTimeout(500)
    const seen = await page.evaluate(() => (window as unknown as { __themes: string[] }).__themes)
    if (seen.join() !== want) note(bag, FLASH, `${label} (${blocked ? 'trước khi app chạy' : 'khi app chạy'}): thấy [${seen.join(', ')}], cần ${want}`)
    await ctx.close()
  }
}

test('ngoài app: đăng nhập, đăng ký, bắt đầu, trang 404', async ({ page: p, browser }) => {
  test.setTimeout(600_000)
  await run(p, async (bag) => {
    const email = await start(p, 'Ngọc Lan', 'ngoai@anphat-d4.vn')
    const { ctx, page: v } = await visitor(browser, bag)
    await scene(v, bag, 'dang-nhap', async () => {
      await v.goto('/sign-in')
      await expect(h1(v, 'Đăng nhập aris')).toBeVisible()
      await outside(v, bag, 'dang-nhap', { boxes: '.auth, .auth-card' })
      await v.getByRole('tab', { name: 'Mã qua email' }).click()
      await outside(v, bag, 'dang-nhap-ma', { boxes: '.auth, .auth-card' })
      await v.getByLabel('Email').fill(email)
      await v.getByRole('button', { name: 'Gửi mã' }).click()
      await expect(v.getByLabel('Mã 6 số')).toBeVisible()
      await outside(v, bag, 'dang-nhap-nhap-ma', { boxes: '.auth, .auth-card' })
    })
    await scene(v, bag, 'dang-nhap-sai-mat-khau', async () => {
      await v.goto('/sign-in')
      await v.getByLabel('Email').fill(email)
      await v.getByLabel('Mật khẩu').fill('mat-khau-sai-999')
      await v.getByRole('button', { name: 'Đăng nhập', exact: true }).click()
      await expect(v.getByRole('alert')).toBeVisible()
      await outside(v, bag, 'dang-nhap-sai-mat-khau', { boxes: '.auth, .auth-card' })
    })
    await scene(v, bag, 'dang-ky', async () => {
      await v.goto('/sign-up')
      await expect(h1(v, 'Tạo tài khoản aris')).toBeVisible()
      await outside(v, bag, 'dang-ky', { boxes: '.auth, .auth-card' })
    })
    await scene(v, bag, 'bat-dau', async () => {
      await v.goto('/sign-up')
      await signUp(v, 'Hải Yến', `${Date.now()}-bat-dau@anphat-d4.vn`)
      await expect(v.getByRole('heading', { name: 'Chào mừng đến với aris' })).toBeVisible()
      await outside(v, bag, 'bat-dau-1', { boxes: '.auth, .auth-card' })
      await v.getByRole('button', { name: 'Công việc' }).click()
      await v.getByRole('button', { name: '2–10' }).click()
      await v.getByLabel('Muốn giao việc gì trước?').fill('Chăm sóc khách hàng')
      await v.getByRole('button', { name: 'Tiếp tục' }).click()
      await expect(v.getByRole('heading', { name: 'Kết nối model' })).toBeVisible()
      await v.waitForTimeout(800)
      await outside(v, bag, 'bat-dau-2', { boxes: '.auth, .auth-card' })
    })
    await ctx.close()

    await scene(p, bag, 'nhay-mau-dang-nhap', async () => {
      await noFlash(browser, bag, '/sign-in máy sáng', '/sign-in', 'light', null, 'light')
      await noFlash(browser, bag, '/sign-in máy tối', '/sign-in', 'dark', null, 'dark')
      await noFlash(browser, bag, '/sign-in đã chọn sáng, máy tối', '/sign-in', 'dark', 'light', 'light')
      await noFlash(browser, bag, '/sign-in đã chọn tối, máy sáng', '/sign-in', 'light', 'dark', 'dark')
    })

    await scene(p, bag, 'trang-404', async () => {
      const { ctx: c, page: q } = await visitor(browser, bag)
      const res = await q.goto('/a/khoa-sai-khong-ton-tai-0001/')
      expect(res!.status()).toBe(404)
      await expect(q.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeVisible()
      await outside(q, bag, 'trang-404')
      await c.close()
    })
  })
})

test('ngoài app: trang chia sẻ, biểu mẫu công khai', async ({ page: p, browser }) => {
  test.setTimeout(600_000)
  await run(p, async (bag) => {
    await start(p, 'Mai Anh', 'chia-se@anphat-d4.vn')
    const botUrl = p.url()
    await scene(p, bag, 'chia-se', async () => {
      await send(p, 'Anh Hùng bên An Phát hỏi lịch giao đợt 2, soạn giúp chị câu trả lời ngắn')
      await expect(p.locator('.transcript .msg-row.bot').last()).toBeVisible({ timeout: 60_000 })
      await p.waitForTimeout(1500)
      await p.getByRole('button', { name: 'Chia sẻ', exact: true }).click()
      const dlg = p.getByRole('dialog', { name: 'Chia sẻ hội thoại' })
      await shotBox(p, bag, 'hop-chia-se', dlg)
      await dlg.getByRole('button', { name: 'Tạo link' }).click()
      const link = new URL(await dlg.getByLabel('Link chia sẻ').inputValue()).pathname
      await shotBox(p, bag, 'hop-chia-se-co-link', dlg)

      const { ctx, page: v } = await visitor(browser, bag)
      await v.goto(link)
      await expect(v.getByRole('heading', { level: 1, name: /^Hội thoại với/ })).toBeVisible()
      await outside(v, bag, 'chia-se-noi-dung', { boxes: '.shr-page, .shr-main' })
      await v.goto('/share/khoa-sai-khong-ton-tai-0001')
      await expect(v.getByRole('heading', { name: 'Link này không còn dùng được' })).toBeVisible()
      await outside(v, bag, 'chia-se-khoa-sai', { boxes: '.shr-page, .shr-main' })
      await ctx.close()

      await noFlash(browser, bag, '/share máy sáng', link, 'light', null, 'light')
      await noFlash(browser, bag, '/share máy tối', link, 'dark', null, 'dark')
      // Trang công khai không đọc lựa chọn đã lưu.
      await noFlash(browser, bag, '/share đã lưu tối, máy sáng', link, 'light', 'dark', 'light')
    })

    await scene(p, bag, 'bieu-mau', async () => {
      const space = (await rpc<Array<{ id: string }>>(p, 'spaces/list'))[0]!.id
      const T = 's_trig0001'
      const { id } = await rpc<{ id: string }>(p, 'workflows/create', {
        spaceId: space, name: 'Biểu mẫu khiếu nại', graph: {
          steps: [
            { id: T, kind: 'trigger.form', name: 'Biểu mẫu', pos: { x: 360, y: 40 }, config: { title: 'Gửi khiếu nại cho Công ty Nội thất An Phát', intro: 'Anh chị điền giúp, bên em gọi lại trong ngày.', thanks: 'Cảm ơn anh/chị, đã nhận thông tin.', fields: [
              { key: 'ten', label: 'Họ và tên', type: 'text', required: true }, { key: 'email', label: 'Email', type: 'email', required: false }, { key: 'so_luong', label: 'Số lượng hàng lỗi', type: 'number', required: false },
              { key: 'loai', label: 'Loại khiếu nại', type: 'choice', choices: ['Hàng vỡ', 'Giao thiếu'], required: true }, { key: 'mo_ta', label: 'Mô tả', type: 'long', required: false },
            ] } },
            { id: 's_retn0001', kind: 'data.transform', name: 'Ghi nhận', pos: { x: 360, y: 230 }, config: { fields: [{ key: 'chu', name: 'Chữ', formula: '"Đã nhận"' }] } },
          ],
          edges: [{ from: T, port: 'next', to: 's_retn0001' }],
        },
      })
      await rpc(p, 'workflows/publish', { id })
      await rpc(p, 'workflows/enable', { id })
      await p.goto(botUrl)
      await p.goto(`/app/workflow/${id}`)
      await p.locator('.wf-node-main').filter({ hasText: 'Biểu mẫu' }).click()
      const url = p.getByRole('complementary', { name: 'Cấu hình bước' }).locator('.wf-copy .wf-url')
      await expect(url).toHaveText(/^https?:/)
      const path = new URL((await url.textContent())!.trim()).pathname

      const { ctx, page: v } = await visitor(browser, bag)
      await v.goto(path)
      await expect(v.getByRole('button', { name: 'Gửi' })).toBeVisible()
      await outside(v, bag, 'bieu-mau-trong')
      // Tắt kiểm của trình duyệt để thấy lỗi do máy chủ trả.
      await v.locator('form').evaluate((f) => { (f as HTMLFormElement).noValidate = true })
      await v.getByLabel('Email').fill('khong-phai-email')
      await v.getByLabel('Số lượng hàng lỗi').fill('nhiều lắm')
      await v.getByRole('button', { name: 'Gửi' }).click()
      await expect(v.getByRole('alert').first()).toBeVisible()
      await outside(v, bag, 'bieu-mau-loi')
      await v.getByLabel(/^Họ và tên/).fill('Trần Thị Hạnh')
      await v.getByLabel('Email').fill('hanh@ancu.example')
      await v.getByLabel('Số lượng hàng lỗi').fill('2')
      await v.getByLabel(/^Loại khiếu nại/).selectOption('Hàng vỡ')
      await v.getByRole('button', { name: 'Gửi' }).click()
      await expect(v.getByRole('heading', { name: 'Đã gửi' })).toBeVisible()
      await outside(v, bag, 'bieu-mau-da-gui')
      await ctx.close()
    })
  })
})

test('ngoài app: khung chat nhúng', async ({ page: p, browser }) => {
  test.setTimeout(420_000)
  const html = readFileSync(new URL('../fixtures/widget-host.html', import.meta.url), 'utf8')
  let embed = ''
  const server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html.replace('<!--MA-NHUNG-->', embed)) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await run(p, async (bag) => {
      await start(p, 'Lan', 'widget@anphat-d4.vn')
      await scene(p, bag, 'widget', async () => {
        await p.goto('/app?settings=channels')
        await p.getByRole('button', { name: 'Nối kênh' }).click()
        await p.getByRole('menuitem', { name: /Website/ }).click()
        const dlg = p.getByRole('dialog', { name: 'Nối Website' })
        await dlg.getByLabel('Tên kênh').fill('Shop An Phát')
        await dlg.getByLabel('Website được nhúng').fill(origin)
        await shotBox(p, bag, 'cd-hop-noi-website', dlg)
        await dlg.getByRole('button', { name: 'Nối kênh' }).click()
        await expect(p.locator('.wg-code')).toContainText('/loader.js')
        embed = (await p.locator('.wg-code').textContent())!
        await shot(p, bag, 'cd-kenh-website', '.settings-overlay', '.settings, .settings-body')

        const { ctx, page: guest } = await visitor(browser, bag)
        await guest.goto(origin)
        await guest.getByRole('button', { name: 'Mở khung chat' }).click()
        const inner = guest.frameLocator('iframe[title="Shop An Phát"]')
        await expect(inner.getByLabel('Nhập tin nhắn')).toBeVisible()
        const frame = await (await guest.locator('iframe[title="Shop An Phát"]').elementHandle())!.contentFrame()
        await outside(guest, bag, 'widget-moi-mo', { frame: frame!, boxes: 'body' })
        await inner.getByLabel('Nhập tin nhắn').fill('Cho mình hỏi giờ mở cửa showroom')
        await inner.getByRole('button', { name: 'Gửi' }).click()
        await expect(inner.locator('.bubble', { hasText: 'xem bàn gỗ sồi tận mắt nhé ạ.' })).toBeVisible({ timeout: 45_000 })
        await outside(guest, bag, 'widget-co-tin', { frame: frame!, boxes: 'body' })
        await ctx.close()
      })
    })
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('trạng thái đang tải và lỗi: Hôm nay, Trang App, Skills của tôi, Trí nhớ; Quản trị khi không có quyền', async ({ page: p, browser }) => {
  test.setTimeout(900_000)
  await run(p, async (bag) => {
    await start(p, 'Hải Yến', 'trang-thai@anphat-d4.vn')
    const space = (await rpc<Array<{ id: string }>>(p, 'spaces/list'))[0]!.id
    const cases: Array<[string, string, RegExp]> = [
      ['hom-nay', '/app/today', /\/rpc\/today\/overview(\?|$)/],
      ['trang-app', '/app/app-pages', /\/rpc\/apps\/list(\?|$)/],
      ['skill-cua-toi', '/app/skills/mine', /\/rpc\/skills\/list(\?|$)/],
      ['tri-nho', '/app/memory', /\/rpc\/memory\/overview(\?|$)/],
      ['tri-nho-so', `/app/memory/space/${space}`, /\/rpc\/memory\/get(\?|$)/],
    ]
    for (const [name, path, url] of cases) {
      await scene(p, bag, `tai-${name}`, async () => {
        let release = () => {}
        const gate = new Promise<void>((r) => { release = r })
        let held = 0
        await p.route(url, async (route) => { held++; await gate; await route.continue().catch(() => undefined) })
        try {
          await p.goto(path)
          await expect.poll(() => held, { message: `${name}: phải gọi ${url}` }).toBeGreaterThan(0)
          await p.waitForTimeout(800)
          await shot(p, bag, `tai-${name}`, '.pg-main, .tabbar', '.pg-main, .pg-body')
        } finally {
          release()
          await p.unroute(url)
        }
      })
      await scene(p, bag, `loi-${name}`, async () => {
        await p.route(url, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ json: { defined: false, code: 'INTERNAL_SERVER_ERROR', status: 500, message: 'Máy chủ đang bận. Thử lại sau.' } }) }))
        try {
          await p.goto(path)
          const said = name === 'hom-nay' ? p.getByText('Không tải được Hôm nay.') : p.getByRole('alert').first()
          if (!await said.waitFor({ timeout: 10_000 }).then(() => true, () => false)) note(bag, ERRORS, `${name}: API trả 500 mà trang không hiện câu báo lỗi`)
          await shot(p, bag, `loi-${name}`, '.pg-main, .tabbar', '.pg-main, .pg-body')
        } finally { await p.unroute(url) }
      })
    }
    await scene(p, bag, 'qt-khong-co-quyen', async () => {
      const member = await joinAsMember(browser, bag, p, 'Bình', 'binh@anphat-d4.vn')
      await member.page.goto('/admin')
      await expect(member.page.getByText('Chỉ chủ sở hữu và quản trị mới vào trang quản trị.')).toBeVisible()
      await shot(member.page, bag, 'qt-khong-co-quyen', '.adm-blocked, .tabbar', '.adm-blocked')
      await member.ctx.close()
    })
  })
})
