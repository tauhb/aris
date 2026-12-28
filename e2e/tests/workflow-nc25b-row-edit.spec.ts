import { mkdirSync } from 'node:fs'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import pg from 'pg'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// NC25b Task 3: form kích hoạt "Dòng trong bảng" (Chạy khi, Theo dõi cột) mở thật: ảnh sáng/tối/hover/390 vào SHOTS_DIR (mặc định thư mục shots).
const SHOTS = process.env.NC25B_SHOTS ?? `${import.meta.dirname}/../shots`
const EMAIL = 'ha@anphat-nc25b.vn'
const bad: string[] = []

test.describe.configure({ mode: 'serial' })
test.use({ actionTimeout: 15_000 })

let ctx: BrowserContext
let page: Page
const ids = { space: '', table: '', wf: '' }

/** Ảnh một màn: sáng, tối (1440), 390 px sáng và tối, rê chuột nút chính và nút phụ (cắt quanh nút). Rà chữ chìm, tràn, kiểu mặc định ở hai chủ đề, kể cả khi rê chuột. */
async function shot(p: Page, name: string, o: { mobile?: boolean; primary?: Locator; secondary?: Locator; full?: boolean } = {}) {
  mkdirSync(SHOTS, { recursive: true })
  const prev = await p.evaluate(() => document.documentElement.dataset.theme ?? null)
  const hoverShot = async (loc: Locator, tag: string, t: 'light' | 'dark') => {
    await loc.scrollIntoViewIfNeeded().catch(() => undefined)
    await loc.hover({ timeout: 4000 }).catch(() => undefined)
    await p.waitForTimeout(300)
    const b = await loc.boundingBox({ timeout: 3000 }).catch(() => null)
    if (!b) { bad.push(`[${name}] không tìm thấy nút để rê chuột (${tag})`); return }
    const vp = p.viewportSize()!
    const x = Math.max(0, b.x - 160), y = Math.max(0, b.y - 70)
    await p.screenshot({ path: `${SHOTS}/nc25b-${name}-hover-${tag}${t === 'dark' ? '-dark' : ''}.png`, clip: { x, y, width: Math.min(vp.width - x, b.width + 320), height: Math.min(vp.height - y, b.height + 140) } })
    await p.mouse.move(0, 0)
  }
  for (const t of ['light', 'dark'] as const) {
    await setTheme(p, t)
    await p.waitForTimeout(500)
    await p.screenshot({ path: `${SHOTS}/nc25b-${name}${t === 'dark' ? '-dark' : ''}.png`, fullPage: o.full })
    for (const x of [...await audit(p), ...await hoverAudit(p)]) bad.push(`[${name} · ${t}] ${x}`)
    if (o.primary) await hoverShot(o.primary, 'chinh', t)
    if (o.secondary) await hoverShot(o.secondary, 'phu', t)
  }
  if (o.mobile) {
    await p.setViewportSize({ width: 390, height: 844 })
    for (const t of ['light', 'dark'] as const) {
      await setTheme(p, t)
      await p.waitForTimeout(500)
      await p.screenshot({ path: `${SHOTS}/nc25b-${name}-390${t === 'dark' ? '-dark' : ''}.png`, fullPage: o.full })
      for (const x of await audit(p)) bad.push(`[${name} · ${t} · 390] ${x}`)
    }
    await p.setViewportSize({ width: 1440, height: 900 })
  }
  await p.evaluate((t) => { if (t) { document.documentElement.dataset.theme = t; localStorage.setItem('aris.theme', t) } else { delete document.documentElement.dataset.theme; localStorage.removeItem('aris.theme') } }, prev)
  await p.waitForTimeout(300)
}

/** Gọi RPC của api bằng phiên đăng nhập của trang (định dạng oRPC: { json }). */
async function rpc<T = unknown>(path: string, input: unknown): Promise<T> {
  const r = await page.request.post(`/rpc/${path}`, { data: { json: input } })
  const body = await r.json().catch(() => null) as { json?: T } | null
  if (!r.ok()) throw new Error(`rpc ${path} ${r.status()}: ${JSON.stringify(body)}`)
  return body!.json as T
}

const side = () => page.getByRole('complementary', { name: 'Cấu hình bước' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  ctx = await browser.newContext({ baseURL: process.env.ARIS_E2E_WEB, viewport: { width: 1440, height: 900 } })
  page = await ctx.newPage()
  await signUp(page, 'Thu Hà', EMAIL)
  await onboard(page)
})
test.afterAll(async () => { await ctx.close() })

test('form "Dòng trong bảng": Sửa dòng + theo dõi cột; ảnh sáng, tối, hover, 390', async () => {
  test.setTimeout(180_000)
  ids.space = (await rpc<Array<{ id: string }>>('spaces/list', undefined))[0]!.id
  const t = await rpc<{ id: string }>('tables/create', { spaceId: ids.space, name: 'Khách hàng NC25b', columns: [
    { id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_tt', name: 'Trạng thái', type: 'text' }, { id: 'c_no', name: 'Còn nợ', type: 'number', number: { decimals: 0 } }, { id: 'c_pt', name: 'Người phụ trách', type: 'text' }] })
  ids.table = t.id
  ids.wf = (await rpc<{ id: string }>('workflows/create', { spaceId: ids.space, name: 'Theo dõi khách NC25b', graph: {
    steps: [{ id: 's_trig0001', kind: 'trigger.table_row', name: 'Dòng', config: { tableId: ids.table, filters: [], on: 'updated', watch: ['c_tt'] }, pos: { x: 360, y: 40 } }], edges: [] } })).id
  await page.goto(`/app/workflow/${ids.wf}`)
  await expect(page.getByRole('region', { name: 'Canvas Theo dõi khách NC25b' })).toBeVisible()
  await page.locator('.wf-node').filter({ hasText: 'Sửa dòng (1 cột)' }).first().click()
  await expect(side()).toBeVisible()
  const when = side().getByRole('combobox', { name: 'Chạy khi' })
  await expect(when).toHaveValue('updated')
  const grp = side().getByRole('group', { name: 'Theo dõi cột' })
  await expect(grp.getByRole('checkbox', { name: 'Trạng thái' })).toBeChecked()
  await expect(grp.getByRole('checkbox')).toHaveCount(4)
  await shot(page, 'row-edit', { mobile: true, primary: when, secondary: grp.getByRole('checkbox', { name: 'Còn nợ' }) })
  await grp.getByRole('checkbox', { name: 'Còn nợ' }).check()
  await when.selectOption('both')
  await expect(side().getByRole('combobox', { name: 'Chạy khi' })).toHaveValue('both')
  await shot(page, 'row-both')
  expect(bad, bad.join('\n')).toEqual([])
})
