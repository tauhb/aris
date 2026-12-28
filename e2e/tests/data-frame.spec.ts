import { mkdirSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import pg from 'pg'
import { audit, setTheme } from './audit.ts'
import { type Bag, type CaptureOptions, capture, newBag, overflows, SHOTS, smallTargets, verdict } from './frame-audit.ts'
import { onboard, signUp } from './helpers.ts'

// Bước 3 đợt 3: Bảng, Kanban, Issues, Quy trình. Dựng đủ cảnh để chụp và đo tiêu chí (frame-audit.ts). Dữ liệu dựng qua RPC, thao tác trên giao diện khi mở cảnh.
// Mỗi test tự đăng ký tài khoản riêng nên chạy độc lập; một cảnh hỏng được ghi lại rồi chạy tiếp cảnh sau.
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000, viewport: { width: 1440, height: 900 } })

const W1440 = [1440, 900] as const
const W768 = [768, 1024] as const
const W390 = [390, 844] as const

// Mỗi cảnh đo trong vùng của chính nó: hộp thoại, ngăn, tấm dưới che trang phía sau (trang đó đã đo ở cảnh của nó).
const PAGE = { roots: '.pg-main', boxes: '.pg-main, .pg-body' }
const DIALOG = { roots: '[role=dialog]', boxes: '[role=dialog]' }
const DRAWER = { roots: '.tb-panel', boxes: '.tb-panel, .tb-panel-body' }
const MENU = { roots: '.tb-menu', boxes: '.tb-menu' }
const POP = { roots: '[role=dialog], .tb-sheet', boxes: '[role=dialog], .tb-sheet' }

const FAILED = 'Cảnh không dựng được'

/** Như capture nhưng chỉ một cỡ: cho cảnh chỉ có ở cỡ đó, hay popover phải mở lại ở mỗi cỡ. */
async function captureAt(p: Page, bag: Bag, name: string, [width, height]: readonly [number, number], { focus, roots, boxes, extra = {} }: CaptureOptions) {
  await p.setViewportSize({ width, height })
  await p.waitForTimeout(400)
  if (focus) {
    await expect(focus, `${name} ở ${width}`).toBeVisible()
    await focus.evaluate((el) => el.scrollIntoView({ block: el.getBoundingClientRect().height > innerHeight * 0.6 ? 'start' : 'center' }))
  }
  await p.mouse.move(width - 2, height / 2)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(p, theme)
    await p.waitForTimeout(450)
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}-${width}-${theme}.png` })
    for (const x of await audit(p)) bag.audit.add(`${x} [${name} · ${width} · ${theme}]`)
    for (const [title, measure] of Object.entries(extra)) {
      const found = bag.extra.get(title) ?? new Set<string>()
      bag.extra.set(title, found)
      for (const x of await measure(p)) found.add(`${x} [${name} · ${theme}]`)
    }
  }
  await setTheme(p, 'light')
  if (width === 390) {
    for (const x of await overflows(p, boxes)) bag.scroll.add(`[${name}] ${x}`)
    for (const x of await smallTargets(p, roots)) bag.touch.add(`[${name}] ${x}`)
  }
}

/** Một cảnh hỏng thì ghi lại (kèm ảnh), đóng những gì đang mở và đi tiếp. */
async function scene(p: Page, bag: Bag, name: string, fn: () => Promise<void>) {
  try { await fn() } catch (e) {
    const set = bag.extra.get(FAILED) ?? new Set<string>()
    bag.extra.set(FAILED, set)
    set.add(`${name}: ${String((e as Error).message).replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter(Boolean).slice(0, 6).join(' | ')}`)
    console.log(`CẢNH HỎNG ${[...set].at(-1)}`)
    if (SHOTS) await p.screenshot({ path: `${SHOTS}/hong-${name}.png` }).catch(() => undefined)
    await p.keyboard.press('Escape').catch(() => undefined)
    await p.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined)
    await setTheme(p, 'light').catch(() => undefined)
  }
}

/** Đăng ký, onboard, chạy các cảnh, khẳng định một lần ở cuối (kể cả khi phần dựng dữ liệu hỏng giữa chừng). */
async function withAccount(p: Page, email: string, body: (bag: Bag, ids: { space: string; bot: string; email: string }) => Promise<void>) {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const mail = `${Date.now()}-${email}`
  await signUp(p, 'Mai Anh', mail)
  await onboard(p)
  await setTheme(p, 'light')
  const space = (await rpc<Array<{ id: string }>>(p, 'spaces/list'))[0]!.id
  const bot = (await rpc<Array<{ id: string }>>(p, 'bots/list', { spaceId: space }))[0]!.id
  const bag = newBag()
  try { await body(bag, { space, bot, email: mail }) } finally { verdict(bag) }
}

async function rpc<T = unknown>(p: Page, path: string, input?: unknown): Promise<T> {
  const r = await p.request.post(`/rpc/${path}`, { data: { json: input } })
  const body = await r.json().catch(() => null) as { json?: T } | null
  if (!r.ok()) throw new Error(`rpc ${path} ${r.status()}: ${JSON.stringify(body)}`)
  return body!.json as T
}

async function sql<T = Record<string, unknown>>(q: string, args: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: process.env.ARIS_E2E_DB })
  await c.connect()
  try { return (await c.query(q, args)).rows as T[] } finally { await c.end() }
}

/** Chặn một RPC cho tới khi trang hiện lỗi (react-query tự thử lại vài lần). */
async function withRpcDown(p: Page, path: RegExp, body: () => Promise<void>) {
  await p.route(path, (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ json: { defined: false, code: 'INTERNAL_SERVER_ERROR', status: 500, message: 'Máy chủ đang bận. Thử lại sau.' } }) }))
  try { await body() } finally { await p.unroute(path) }
}

const COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const
const LABELS = ['Mới', 'Gấp', 'Đang gọi', 'Chờ khách', 'Đã chốt', 'Đang giao', 'Đã giao', 'Trả hàng']
const COLUMNS = [
  { id: 'c_code', name: 'Mã đơn', type: 'text' },
  { id: 'c_total', name: 'Tổng tiền', type: 'number', number: { decimals: 0, format: 'vnd' } },
  { id: 'c_due', name: 'Hạn giao', type: 'date', date: { withTime: false } },
  { id: 'c_status', name: 'Trạng thái', type: 'select', select: { multi: false, options: COLORS.map((color, i) => ({ id: `o_${color}`, label: LABELS[i], color })) } },
  { id: 'c_tags', name: 'Nhãn', type: 'select', select: { multi: true, options: COLORS.map((color) => ({ id: `o_t${color}`, label: `Nhãn ${color}`, color })) } },
  { id: 'c_owner', name: 'Phụ trách', type: 'person', person: { multi: false, bots: true } },
  { id: 'c_files', name: 'Tệp kèm', type: 'file' },
]

/** Bảng "Đơn hàng" đủ kiểu cột, tám màu nhãn, tám dòng, thêm dạng xem Kanban. */
async function seedTable(p: Page, space: string, bot: string) {
  const { id } = await rpc<{ id: string }>(p, 'tables/create', { spaceId: space, name: 'Đơn hàng', description: 'Đơn chốt qua điện thoại và Zalo trong tháng', columns: COLUMNS })
  const me = (await rpc<Array<{ id: string }>>(p, 'tables/members', { spaceId: space })).find((m) => !m.id.startsWith('bot:'))!.id
  const rows: string[] = []
  for (const [i, color] of COLORS.entries()) {
    rows.push((await rpc<{ id: string }>(p, 'tables/rows/create', { tableId: id, values: {
      c_code: `DH-129${i}`, c_total: 1_250_000 * (i + 1), c_due: `2027-01-0${i + 1}`, c_status: `o_${color}`,
      c_tags: [`o_t${color}`, `o_t${COLORS[(i + 3) % 8]}`], c_owner: i % 2 ? `bot:${bot}` : me,
    } })).id)
  }
  await rpc(p, 'tables/views/create', { tableId: id, name: 'Theo trạng thái', kind: 'kanban', config: { query: { filters: [], sort: [] }, hidden: [], order: [], groupBy: 'c_status', cardFields: ['c_total', 'c_due', 'c_owner', 'c_tags'] } })
  return { id, rows }
}

test('bảng: danh sách, lưới, menu cột, sửa cột, lọc, sắp xếp, ngăn dòng, lịch sử, CSV, Kanban', async ({ page: p }) => {
  test.setTimeout(600_000)
  await withAccount(p, 'bang@anphat-d3.vn', async (bag, { space, bot }) => {
    await scene(p, bag, 'tables-loi', () => withRpcDown(p, /\/rpc\/tables\/list(\?|$)/, async () => {
      await p.goto('/app/tables')
      const alert = p.getByRole('alert').first()
      await expect(alert).toBeVisible({ timeout: 40_000 })
      await capture(p, bag, 'tables-loi', { ...PAGE, focus: alert })
    }))
    await scene(p, bag, 'tables-trong', async () => {
      await p.goto('/app/tables')
      await expect(p.getByText(/Tạo bảng để lưu danh sách khách/)).toBeVisible()
      await capture(p, bag, 'tables-trong', PAGE)
      await p.getByRole('button', { name: /^Tạo bảng/ }).first().click()
      await expect(p.getByRole('menuitem', { name: 'Bảng trống' })).toBeVisible()
      await captureAt(p, bag, 'tables-menu-tao', W1440, { roots: '.pg-main', boxes: PAGE.boxes })
      await p.keyboard.press('Escape')
      await p.setViewportSize({ width: 390, height: 844 })
      await p.getByRole('button', { name: /^Tạo bảng/ }).first().click()
      await captureAt(p, bag, 'tables-menu-tao', W390, { roots: '[role=menu], .tb-sheet', boxes: '[role=menu], .tb-sheet' })
      await p.keyboard.press('Escape')
      await p.setViewportSize({ width: 1440, height: 900 })
    })

    const table = await seedTable(p, space, bot)
    await rpc(p, 'tables/create', { spaceId: space, name: 'Khách hàng cần gọi lại trong tuần này và tuần sau', columns: [{ id: 'c_name', name: 'Tên', type: 'text' }] })
    const gridRows = p.getByRole('grid', { name: 'Dữ liệu bảng' }).locator('[role=row][data-row]')
    const openGrid = async () => {
      await p.goto(`/app/tables/${table.id}`)
      await expect(p.getByRole('heading', { level: 1, name: 'Đơn hàng' })).toBeVisible()
    }

    await scene(p, bag, 'tables-danh-sach', async () => {
      await p.goto('/app/tables')
      await expect(p.getByText('Đơn hàng', { exact: true })).toBeVisible()
      await capture(p, bag, 'tables-danh-sach', PAGE)
    })
    await scene(p, bag, 'luoi', async () => {
      await openGrid()
      await expect(gridRows).toHaveCount(8)
      // Một tệp thật ở dòng đầu để lưới và ngăn dòng có ô tệp.
      await p.getByRole('button', { name: 'Mở dòng DH-1290' }).click()
      const panel = p.getByRole('complementary', { name: 'Chi tiết dòng' })
      const chooser = p.waitForEvent('filechooser')
      await panel.getByRole('button', { name: /^Tải tệp lên/ }).click()
      await (await chooser).setFiles({ name: 'bien-nhan.txt', mimeType: 'text/plain', buffer: Buffer.from('Biên nhận') })
      await expect(panel.getByRole('link', { name: 'bien-nhan.txt' })).toBeVisible()
      await panel.getByRole('button', { name: 'Đóng', exact: true }).click()
      await gridRows.nth(1).locator('[data-col]').nth(0).click() // ô đang chọn
      await capture(p, bag, 'luoi', PAGE)
    })
    await scene(p, bag, 'menu-cot', async () => {
      await openGrid()
      await p.getByRole('button', { name: 'Menu cột Trạng thái' }).click()
      await captureAt(p, bag, 'menu-cot', W1440, MENU)
      await p.getByRole('menuitem', { name: 'Đổi kiểu và định dạng…' }).click()
      await expect(p.getByRole('dialog', { name: 'Sửa cột "Trạng thái"' })).toBeVisible()
      await captureAt(p, bag, 'sua-cot', W1440, DIALOG)
      await p.setViewportSize({ width: 390, height: 844 })
      if (await p.getByRole('dialog').count()) await captureAt(p, bag, 'sua-cot', W390, DIALOG)
      await p.keyboard.press('Escape')
      await p.setViewportSize({ width: 1440, height: 900 })
    })
    for (const [name, button] of [['loc', /^Lọc/], ['sap-xep', /^Sắp xếp/]] as const) {
      await scene(p, bag, name, async () => {
        for (const size of [W1440, W390]) {
          await p.setViewportSize({ width: size[0], height: size[1] })
          await openGrid()
          await p.getByRole('toolbar', { name: 'Công cụ bảng' }).getByRole('button', { name: button }).click()
          // Điều kiện thêm ở cỡ trước đã lưu vào dạng xem: chỉ thêm khi chưa có.
          const field = p.getByLabel(name === 'loc' ? 'Cột' : 'Cột sắp xếp', { exact: true })
          const add = p.getByRole('button', { name: name === 'loc' ? '+ Thêm điều kiện' : '+ Thêm cột sắp xếp' })
          await expect(add).toBeVisible()
          if (!await field.count()) await add.click()
          if (name === 'loc') await field.first().selectOption({ label: 'Trạng thái' })
          await expect(field.first()).toBeVisible()
          await captureAt(p, bag, name, size, size === W390 ? { roots: '.tb-sheet', boxes: '.tb-sheet' } : POP)
        }
        await p.setViewportSize({ width: 1440, height: 900 })
      })
    }
    await scene(p, bag, 'ngan-dong', async () => {
      await openGrid()
      await p.getByRole('button', { name: 'Mở dòng DH-1290' }).click()
      const panel = p.getByRole('complementary', { name: 'Chi tiết dòng' })
      await expect(panel.getByRole('link', { name: 'bien-nhan.txt' })).toBeVisible()
      await capture(p, bag, 'ngan-dong', DRAWER)
      await panel.getByRole('button', { name: 'Sửa Mã đơn' }).click()
      await capture(p, bag, 'ngan-dong-sua-o', DRAWER)
      await panel.getByLabel('Sửa ô Mã đơn').fill('DH-1290A')
      await panel.getByLabel('Sửa ô Mã đơn').press('Enter')
      await panel.getByRole('tab', { name: 'Lịch sử' }).click()
      await expect(panel).toContainText('Tạo dòng')
      await capture(p, bag, 'lich-su-dong', DRAWER)
      await panel.getByRole('button', { name: 'Tác vụ của dòng' }).click()
      await p.getByRole('menuitem', { name: 'Xoá dòng' }).click()
      await expect(p.getByRole('dialog', { name: 'Xoá dòng này?' })).toBeVisible()
      await capture(p, bag, 'xoa-dong', DIALOG)
      await p.getByRole('dialog', { name: 'Xoá dòng này?' }).getByRole('button', { name: 'Xoá', exact: true }).click()
      await expect(gridRows).toHaveCount(7)
    })
    await scene(p, bag, 'lich-su-bang', async () => {
      await openGrid()
      await p.getByRole('button', { name: 'Tác vụ khác' }).click()
      await captureAt(p, bag, 'menu-tac-vu', W1440, MENU)
      await p.getByRole('menuitem', { name: 'Lịch sử bảng' }).click()
      await expect(p.getByRole('dialog', { name: 'Lịch sử bảng' })).toBeVisible()
      await capture(p, bag, 'lich-su-bang', DIALOG)
      await p.keyboard.press('Escape')
    })
    await scene(p, bag, 'nhap-csv', async () => {
      await p.goto('/app/tables')
      await p.getByRole('button', { name: /^Tạo bảng/ }).first().click()
      await p.getByRole('menuitem', { name: 'Từ tệp CSV…' }).click()
      const dlg = p.getByRole('dialog', { name: 'Tạo bảng từ CSV' })
      await capture(p, bag, 'csv-chon-tep', DIALOG)
      await dlg.getByLabel('Chọn tệp CSV').setInputFiles(`${import.meta.dirname}/../fixtures/customers.csv`)
      await expect(dlg).toContainText('5 dòng')
      await capture(p, bag, 'csv-xem-truoc', DIALOG)
      await p.keyboard.press('Escape')
    })
    await scene(p, bag, 'kanban', async () => {
      await openGrid()
      await p.getByRole('tab', { name: 'Theo trạng thái' }).click()
      await expect(p.getByRole('region', { name: 'Làn Gấp' })).toBeVisible()
      await capture(p, bag, 'kanban', PAGE)
      await p.getByRole('article').first().getByRole('button', { name: /^Tuỳ chọn thẻ/ }).click()
      await captureAt(p, bag, 'kanban-menu-the', W1440, { roots: '[role=menu]', boxes: '[role=menu]' })
      await p.keyboard.press('Escape')
      await p.setViewportSize({ width: 390, height: 844 })
      await p.getByRole('article').first().getByRole('button', { name: /^Tuỳ chọn thẻ/ }).click()
      await captureAt(p, bag, 'kanban-menu-the', W390, { roots: '[role=menu], .tb-sheet', boxes: '[role=menu], .tb-sheet' })
      await p.keyboard.press('Escape')
      await p.setViewportSize({ width: 1440, height: 900 })
    })
  })
})

interface IssueTable {
  issues: { columns: Record<string, string>; statuses: Record<string, string> }
}
const ISSUE_TITLE = 'GD4W-E2E kiểm kho máy in'

/** Tiêu chí riêng ở 768: hộp thoại nằm trọn trong màn hình (dài quá thì cuộn trong hộp). */
const dialogFits = (p: Page) => p.evaluate(() => [...document.querySelectorAll('[role=dialog]')].flatMap((d) => {
  const r = d.getBoundingClientRect()
  return r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 || d.scrollWidth > d.clientWidth
    ? [`.${[...d.classList].join('.')} ${Math.round(r.left)},${Math.round(r.top)} → ${Math.round(r.right)},${Math.round(r.bottom)} trong ${innerWidth}x${innerHeight}, rộng nội dung ${d.scrollWidth}/${d.clientWidth}`]
    : []
}))

test('issues: Kanban, danh sách, ngăn issue, nhờ bot làm, lúc chạy và xong, hộp thay vai cột', async ({ page: p }) => {
  test.setTimeout(600_000)
  await withAccount(p, 'issues@anphat-d3.vn', async (bag, { space, bot }) => {
    const { id } = await rpc<{ id: string }>(p, 'tables/create', { spaceId: space, name: 'Issues', template: 'issues' })
    const { issues } = await rpc<IssueTable>(p, 'tables/get', { tableId: id })
    const titles = [[ISSUE_TITLE, 'todo'], ['Gửi hợp đồng cho công ty Hòa Phát trước thứ Sáu tuần này', 'backlog'], ['Soạn báo giá', 'in_progress'], ['Gọi lại khách', 'in_review'], ['Đóng sổ tháng', 'done'], ['Việc đã huỷ', 'cancelled']] as const
    for (const [i, [title, status]] of titles.entries()) {
      await rpc(p, 'tables/rows/create', { tableId: id, values: {
        [issues.columns.title!]: title, [issues.columns.status!]: issues.statuses[status], [issues.columns.due!]: `2027-01-1${i}`, ...(i % 2 ? { [issues.columns.assignee!]: `bot:${bot}` } : {}),
      } })
    }
    const card = p.getByRole('article').filter({ hasText: ISSUE_TITLE })
    const panel = p.getByRole('complementary', { name: 'Chi tiết dòng' })
    const work = panel.getByRole('region', { name: 'Bot làm việc' })
    const open = async () => {
      await p.goto(`/app/tables/${id}`)
      await expect(p.getByRole('heading', { level: 1, name: 'Issues' })).toBeVisible()
    }

    await scene(p, bag, 'issues-kanban', async () => {
      await open()
      await expect(card).toBeVisible()
      await capture(p, bag, 'issues-kanban', PAGE)
    })
    await scene(p, bag, 'issues-danh-sach', async () => {
      await open()
      await p.getByRole('tab', { name: 'Lưới' }).click()
      await expect(p.getByText(ISSUE_TITLE)).toBeVisible()
      await capture(p, bag, 'issues-danh-sach', PAGE)
    })

    // Giữ câu trả lời "đang làm" của work/list để đo khu Bot làm việc lúc chạy đủ lâu (model giả chỉ trễ 6 giây).
    const workList = /\/rpc\/tables\/work\/list(\?|$)/
    let frozen = false, last = ''
    await p.route(workList, async (r) => {
      if (frozen) return r.fulfill({ status: 200, contentType: 'application/json', body: last })
      const res = await r.fetch()
      last = await res.text()
      await r.fulfill({ response: res, body: last })
    })
    await scene(p, bag, 'bot-lam-viec', async () => {
      await open()
      await card.getByRole('link', { name: ISSUE_TITLE }).click()
      await expect(work.getByRole('button', { name: 'Nhờ bot làm' })).toBeVisible()
      await capture(p, bag, 'issue-ngan', { ...DRAWER, focus: work })
      await work.getByRole('button', { name: 'Nhờ bot làm' }).click()
      const dlg = p.getByRole('dialog', { name: 'Nhờ bot làm' })
      await expect(dlg.getByLabel('Tiêu đề')).toHaveValue(ISSUE_TITLE)
      await capture(p, bag, 'nho-bot-lam', DIALOG)
      await dlg.getByRole('button', { name: 'Bắt đầu' }).click()
      await expect(dlg).toBeHidden()
      await expect(work.getByText('Đang làm', { exact: true })).toBeVisible({ timeout: 30_000 })
      frozen = true
      await capture(p, bag, 'bot-dang-lam', { ...DRAWER, focus: work })
      frozen = false
      await expect(work.getByText('Xong', { exact: true })).toBeVisible({ timeout: 90_000 })
      await capture(p, bag, 'bot-xong', { ...DRAWER, focus: work })
      await panel.getByRole('button', { name: 'Đóng', exact: true }).click()
      await capture(p, bag, 'issues-kanban-bot-xong', PAGE)
    })
    await p.unroute(workList)

    await scene(p, bag, 'thay-vai-cot', async () => {
      const roles = p.getByRole('dialog', { name: 'Mẫu Issues cần cột thay' })
      for (const size of [W1440, W768]) {
        await p.setViewportSize({ width: size[0], height: size[1] })
        await open()
        await p.getByRole('tab', { name: 'Lưới' }).click()
        await p.getByRole('button', { name: 'Menu cột Hạn' }).click()
        await p.getByRole('menuitem', { name: 'Xoá cột' }).click()
        await p.getByRole('dialog', { name: 'Xoá cột "Hạn"?' }).getByRole('button', { name: 'Xoá cột' }).click()
        await expect(roles).toBeVisible()
        await captureAt(p, bag, 'thay-vai-cot', size, { ...DIALOG, extra: size === W768 ? { 'Hộp thay vai vừa màn 768': dialogFits } : {} })
      }
      await p.setViewportSize({ width: 1440, height: 900 })
    })
  })
})

// ---- Quy trình ----
const T = 's_trig0001'
const step = (id: string, kind: string, name: string, config: Record<string, unknown>, x: number, y: number) => ({ id, kind, name, config, pos: { x, y } })
const manual = (name = 'Kích hoạt') => step(T, 'trigger.manual', name, { fields: [{ key: 'content', name: 'Nội dung', type: 'text', required: true }] }, 360, 40)

async function newWf(p: Page, space: string, name: string, steps: unknown[], edges: Array<[string, string, string]>) {
  return (await rpc<{ id: string }>(p, 'workflows/create', { spaceId: space, name, graph: { steps, edges: edges.map(([from, port, to]) => ({ from, port, to })) } })).id
}
const startRun = async (p: Page, id: string) => (await rpc<{ runId: string }>(p, 'workflows/runs/start', { id, input: { content: 'Khách báo hàng vỡ khi giao' } })).runId
const waitRun = (p: Page, runId: string, status: string) => expect.poll(async () => (await rpc<{ status: string }>(p, 'workflows/runs/get', { runId })).status, { timeout: 120_000, intervals: [2_000] }).toBe(status)

test('quy trình: danh sách, canvas sửa, bảng chọn bước, xuất bản, phiên bản, so sánh, canvas điện thoại', async ({ page: p }) => {
  test.setTimeout(600_000)
  await withAccount(p, 'wf@anphat-d3.vn', async (bag, { space, bot, email }) => {
    await scene(p, bag, 'wf-loi', () => withRpcDown(p, /\/rpc\/workflows\/list(\?|$)/, async () => {
      await p.goto('/app/workflow')
      const alert = p.getByRole('alert').first()
      await expect(alert).toBeVisible({ timeout: 40_000 })
      await capture(p, bag, 'wf-loi', { ...PAGE, focus: alert })
    }))
    await scene(p, bag, 'wf-trong', async () => {
      await p.goto('/app/workflow')
      await expect(p.getByRole('button', { name: 'Tạo workflow' }).first()).toBeVisible()
      await capture(p, bag, 'wf-trong', PAGE)
      await p.getByRole('button', { name: 'Tạo workflow' }).first().click()
      await expect(p.getByRole('dialog', { name: 'Workflow mới' })).toBeVisible()
      await capture(p, bag, 'wf-moi', DIALOG)
      await p.keyboard.press('Escape')
    })

    const me = (await sql<{ id: string }>('select id from "user" where email = $1', [email]))[0]!.id
    const approve = (text: string) => step('s_appr0001', 'wait.approval', 'Chờ duyệt', { approvers: [me], proposal: text, choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }, 360, 420)
    const edit = await newWf(p, space, 'Xử lý khiếu nại của khách hàng', [
      manual(),
      step('s_if000001', 'logic.if', 'Nếu khẩn', { match: 'all', conditions: [{ left: `{{${T}.content}}`, op: 'contains', right: 'vỡ' }] }, 360, 230),
      approve('Đền bù cho khách?'),
    ], [[T, 'next', 's_if000001'], ['s_if000001', 'true', 's_appr0001']])
    await rpc(p, 'workflows/publish', { id: edit, note: 'Bản đầu' })
    const draftOf = () => rpc<{ draftRevision: number; draft: { steps: Array<{ id: string; config: Record<string, unknown> }>; edges: unknown[] } }>(p, 'workflows/get', { id: edit })
    const saveDraft = async (change: (g: Awaited<ReturnType<typeof draftOf>>['draft']) => unknown) => {
      const w = await draftOf()
      await rpc(p, 'workflows/saveDraft', { id: edit, revision: w.draftRevision, graph: change(w.draft) })
    }
    await saveDraft((g) => ({ ...g, steps: g.steps.map((s) => (s.id === 's_appr0001' ? { ...s, config: { ...s.config, proposal: 'Đền bù và xin lỗi khách?' } } : s)) }))
    await rpc(p, 'workflows/publish', { id: edit, note: 'Đổi lời đề xuất: thêm xin lỗi khách trước khi đền bù' })
    await rpc(p, 'workflows/enable', { id: edit })
    await newWf(p, space, 'Nhắc công nợ cuối tháng cho toàn bộ khách mua chịu ở khu vực phía Nam', [manual()], [])

    await scene(p, bag, 'wf-danh-sach', async () => {
      await p.goto('/app/workflow')
      await expect(p.getByRole('list', { name: 'Danh sách workflow' })).toBeVisible()
      await capture(p, bag, 'wf-danh-sach', PAGE)
    })

    const node = (name: string) => p.locator('.wf-node').filter({ has: p.locator('.wf-node-name').getByText(name, { exact: true }) })
    const side = p.getByRole('complementary', { name: 'Cấu hình bước' })
    const openCanvas = async () => {
      await p.goto(`/app/workflow/${edit}`)
      await expect(p.getByRole('region', { name: /^Canvas / })).toBeVisible()
      await expect(node('Chờ duyệt')).toBeVisible()
    }
    // Bot sửa nháp: nháp có thêm bước "Gửi tin" chưa cấu hình (bước báo lỗi), bản sao trước đó chèn thẳng vào CSDL e2e.
    await sql(`insert into workflow_draft_backup (id, org_id, space_id, workflow_id, graph, revision, bot_id, by_user_id)
      select gen_random_uuid()::text, org_id, space_id, id, draft, draft_revision, $2, $3 from workflow where id = $1`, [edit, bot, me])
    await scene(p, bag, 'wf-nhap-loi', () => saveDraft((g) => ({
      steps: [...g.steps.map((s) => (s.id === 's_appr0001' ? { ...s, config: { ...s.config, proposal: 'Đền bù 10% và xin lỗi khách?' } } : s)),
        step('s_send0001', 'send.message', 'Báo quản lý', { to: 'member', userIds: [], text: '' }, 360, 640)],
      edges: [...g.edges, { from: 's_appr0001', port: 'approve', to: 's_send0001' }],
    })).then(() => undefined))

    await scene(p, bag, 'canvas-sua', async () => {
      await openCanvas()
      await node('Chờ duyệt').locator('.wf-node-main').click()
      await expect(side.getByRole('textbox', { name: 'Tên bước' })).toHaveValue('Chờ duyệt')
      await captureAt(p, bag, 'canvas-buoc-chon', W1440, PAGE)
      await node('Báo quản lý').locator('.wf-node-main').click()
      await captureAt(p, bag, 'canvas-buoc-loi', W1440, PAGE)
    })
    await scene(p, bag, 'so-sanh', async () => {
      await openCanvas()
      await p.getByRole('button', { name: 'Xem thay đổi' }).click()
      const dlg = p.getByRole('dialog', { name: 'Thay đổi so với bản trước khi bot sửa' })
      await expect(dlg.getByRole('list', { name: 'Các thay đổi' })).toBeVisible()
      // Điện thoại chỉ xem: không có dải "Bot sửa nháp" nên cảnh này chỉ có ở 1440.
      await captureAt(p, bag, 'so-sanh-thay-doi', W1440, DIALOG)
      await dlg.getByRole('button', { name: 'Tô trên canvas' }).click()
      await captureAt(p, bag, 'canvas-to-thay-doi', W1440, PAGE)
    })
    await scene(p, bag, 'bang-chon-buoc', async () => {
      await openCanvas()
      await p.getByRole('button', { name: /^Thêm bước sau cổng/ }).first().click()
      const pop = p.getByRole('dialog', { name: /^Thêm bước sau cổng/ })
      await expect(pop).toBeVisible()
      await captureAt(p, bag, 'bang-chon-buoc', W1440, DIALOG)
      await p.keyboard.press('Escape')
    })
    await scene(p, bag, 'xuat-ban', async () => {
      await openCanvas()
      await p.getByRole('button', { name: 'Xuất bản', exact: true }).click()
      const dlg = p.getByRole('dialog', { name: 'Xuất bản workflow' })
      await expect(dlg.getByRole('list', { name: 'Cần sửa trước' })).toBeVisible()
      await capture(p, bag, 'xuat-ban-loi', DIALOG)
      await dlg.getByRole('tab', { name: 'Phiên bản' }).click()
      await expect(dlg.getByRole('list', { name: 'Các phiên bản' })).toBeVisible()
      await capture(p, bag, 'phien-ban', DIALOG)
      // Canvas phiên bản chỉ canh khung lúc mở: mở lại ở từng cỡ.
      for (const size of [W390, W1440]) {
        await p.setViewportSize({ width: size[0], height: size[1] })
        await dlg.getByRole('button', { name: 'Xem phiên bản 1' }).click()
        await expect(dlg.getByRole('region', { name: 'Canvas phiên bản (chỉ đọc)' }).locator('.wf-node').first()).toBeInViewport()
        await captureAt(p, bag, 'phien-ban-xem', size, DIALOG)
        if (size === W390) await dlg.getByRole('button', { name: 'Quay lại danh sách' }).click()
      }
      await dlg.getByRole('button', { name: 'Chép sang nháp' }).click()
      await capture(p, bag, 'phien-ban-ghi-de', DIALOG)
      await p.keyboard.press('Escape')
    })
    await scene(p, bag, 'xuat-ban-ok', async () => {
      await saveDraft((g) => ({ steps: g.steps.filter((s) => s.id !== 's_send0001'), edges: (g.edges as Array<{ to: string }>).filter((e) => e.to !== 's_send0001') }))
      await openCanvas()
      await p.getByRole('button', { name: 'Xuất bản', exact: true }).click()
      await expect(p.getByRole('dialog', { name: 'Xuất bản workflow' })).toBeVisible()
      await capture(p, bag, 'xuat-ban', DIALOG)
      await p.keyboard.press('Escape')
    })
    await scene(p, bag, 'canvas-390', async () => {
      await p.setViewportSize({ width: 390, height: 844 })
      await openCanvas()
      await expect(p.getByText(/Sửa workflow trên máy tính/)).toBeVisible()
      await captureAt(p, bag, 'canvas-dien-thoai', W390, PAGE)
      await p.setViewportSize({ width: 1440, height: 900 })
    })
  })
})

test('quy trình: lịch sử chạy, chi tiết lần chạy xong, lỗi, đang chờ', async ({ page: p }) => {
  test.setTimeout(600_000)
  await withAccount(p, 'run@anphat-d3.vn', async (bag, { space, email }) => {
    const me = (await sql<{ id: string }>('select id from "user" where email = $1', [email]))[0]!.id
    const table = (await rpc<{ id: string }>(p, 'tables/create', { spaceId: space, name: 'Nhật ký khiếu nại', columns: [{ id: 'c_note', name: 'Ghi chú', type: 'text' }, { id: 'c_money', name: 'Số tiền', type: 'number', number: { decimals: 0 } }] })).id
    const write = (values: Record<string, string>) => step('s_twri0001', 'table.write', 'Ghi vào bảng', { tableId: table, mode: 'add', values }, 360, 230)
    const approval = step('s_appr0001', 'wait.approval', 'Chờ duyệt', { approvers: [me], proposal: 'Đền bù cho khách?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }, 360, 230)
    const make = async (name: string, second: unknown, secondId: string) => {
      const id = await newWf(p, space, name, [manual(), second], [[T, 'next', secondId]])
      await rpc(p, 'workflows/publish', { id })
      await rpc(p, 'workflows/enable', { id })
      return id
    }
    const done = await make('Ghi nhật ký khiếu nại', write({ c_note: `{{${T}.content}}` }), 's_twri0001')
    const failed = await make('Ghi số tiền khiếu nại', write({ c_money: `{{${T}.content}}` }), 's_twri0001')
    const waiting = await make('Duyệt đền bù', approval, 's_appr0001')

    await scene(p, bag, 'lich-su-trong', async () => {
      await p.goto(`/app/workflow/${done}/runs`)
      await expect(p.getByText('Workflow này chưa chạy lần nào.')).toBeVisible()
      await capture(p, bag, 'lich-su-trong', PAGE)
    })
    const detail = p.getByRole('region', { name: 'Chi tiết lần chạy' })
    for (const [name, wf, status, stepName] of [['chay-xong', done, 'succeeded', 'Ghi vào bảng'], ['chay-loi', failed, 'failed', 'Ghi vào bảng'], ['chay-cho', waiting, 'waiting', 'Chờ duyệt']] as const) {
      await scene(p, bag, name, async () => {
        const runId = await startRun(p, wf)
        await waitRun(p, runId, status)
        await p.goto(`/app/workflow/${wf}/runs`)
        await expect(p.getByRole('region', { name: 'Lịch sử chạy' }).getByRole('listitem').first()).toBeVisible()
        await capture(p, bag, `lich-su-${name}`, PAGE)
        await p.goto(`/app/workflow/${wf}/runs/${runId}`)
        await expect(detail.locator('.wf-rs').first()).toBeVisible()
        await expect(detail.locator('.wf-rd-canvas .wf-node').first()).toBeVisible()
        const row = detail.locator('.wf-rs').filter({ hasText: stepName })
        await row.getByRole('button', { name: new RegExp(stepName) }).click()
        await capture(p, bag, name, { roots: '.wf-rd', boxes: '.pg-main, .wf-history, .wf-rd' })
        if (name === 'chay-cho') {
          await detail.getByRole('button', { name: 'Huỷ', exact: true }).click()
          await expect(p.getByRole('dialog')).toBeVisible()
          await capture(p, bag, 'huy-lan-chay', DIALOG)
          await p.keyboard.press('Escape')
        }
      })
    }
  })
})

test('quy trình: thẻ trong chat và bước Biểu mẫu trên canvas', async ({ page: p, browser }) => {
  test.setTimeout(600_000)
  await withAccount(p, 'chat@anphat-d3.vn', async (bag, { space, bot, email }) => {
    const me = (await sql<{ id: string }>('select id from "user" where email = $1', [email]))[0]!.id
    await scene(p, bag, 'the-trong-chat', async () => {
      // Tên quy trình và tham số theo kịch bản scriptWorkflowNc25b của model giả.
      const id = await newWf(p, space, 'Gửi báo giá NC25b', [
        step(T, 'trigger.call', 'Được gọi', { fields: [{ key: 'ten_khach', name: 'Tên khách', type: 'text', description: '', required: true }] }, 360, 40),
        step('s_appr0001', 'wait.approval', 'Duyệt báo giá', { approvers: [me], proposal: `Gửi báo giá cho {{${T}.ten_khach}}?`, choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }, 360, 230),
        step('s_ret00001', 'flow.return', 'Trả kết quả', { fields: [{ key: 'ket_qua', name: 'Kết quả', value: 'Đã soạn' }] }, 360, 420),
      ], [[T, 'next', 's_appr0001'], ['s_appr0001', 'approve', 's_ret00001']])
      await rpc(p, 'workflows/publish', { id })
      await rpc(p, 'workflows/enable', { id })
      await rpc(p, 'workflows/setCallers', { id, callers: { workflows: true, bots: [{ botId: bot, auto: false }] } })
      await p.goto(`/app/${bot}`)
      const box = p.getByLabel('Tin nhắn', { exact: true })
      await box.fill('NC25B-E2E chạy báo giá cho Hòa Phát giúp chị')
      await box.press('Enter')
      const ask = p.getByRole('article', { name: /muốn chạy quy trình/ })
      await expect(ask).toBeVisible({ timeout: 60_000 })
      await ask.getByRole('button', { name: 'Cho phép một lần' }).click()
      const card = p.locator('.wf-chatcard').filter({ hasText: 'Gửi báo giá NC25b' })
      await expect(card).toContainText('đang chờ', { timeout: 60_000 })
      await capture(p, bag, 'the-quy-trinh-chat', { roots: '.wf-chatcard', boxes: '.transcript, .wf-chatcard', focus: card })
    })
    await scene(p, bag, 'canvas-bieu-mau', async () => {
      const id = await newWf(p, space, 'Biểu mẫu khiếu nại', [
        step(T, 'trigger.form', 'Biểu mẫu', { title: 'Gửi khiếu nại cho An Phát', intro: 'Anh chị điền giúp, bên em gọi lại trong ngày.', thanks: 'Cảm ơn anh/chị, đã nhận thông tin.', fields: [
          { key: 'ten', label: 'Họ và tên', type: 'text', required: true }, { key: 'email', label: 'Email', type: 'email', required: false }, { key: 'so_luong', label: 'Số lượng hàng lỗi', type: 'number', required: false },
          { key: 'loai', label: 'Loại khiếu nại', type: 'choice', choices: ['Hàng vỡ', 'Giao thiếu'], required: true }, { key: 'mo_ta', label: 'Mô tả', type: 'long', required: false },
        ] }, 360, 40),
        step('s_send0001', 'send.message', 'Gửi tin', { to: 'member', userIds: [me], text: 'Có khiếu nại mới' }, 360, 230),
      ], [[T, 'next', 's_send0001']])
      await rpc(p, 'workflows/publish', { id })
      await rpc(p, 'workflows/enable', { id })
      await p.goto(`/app/workflow/${id}`)
      await p.locator('.wf-node-main').filter({ hasText: 'Biểu mẫu' }).click()
      const url = p.getByRole('complementary', { name: 'Cấu hình bước' }).locator('.wf-copy .wf-url')
      await expect(url).toHaveText(/^https?:/)
      await captureAt(p, bag, 'canvas-bieu-mau', W1440, PAGE)
      // Trang biểu mẫu công khai do apps/api dựng HTML, thuộc nhóm Ngoài app của đợt 4: không đo ở đây.
    })
  })
})
