import { mkdirSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { audit, hoverAudit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// Rà giao diện mọi màn ở hai chế độ sáng, tối: nút và ô nhập còn kiểu mặc định của trình duyệt, chữ chìm vào nền (cả khi rê chuột),
// chữ nút xuống dòng hay tràn, trang cuộn ngang, hai khối trong trang quản trị dính nhau. Màn mới thì thêm đường dẫn vào PAGES.
// ARIS_E2E_SHOTS=<thư mục> thì chụp từng màn để xem bằng mắt.
const PAGES = ['/app', '/app/today', '/app/routines', '/app/memory', '/app/skills', '/app/skills/mine', '/app/skills/company', '/app/skills/builtin', '/app/skills/connections', '/app/skills/plugin', '/app/knowledge', '/app/app-pages', '/app/tables', '/app/workflow', '/app/inbox',
  '/admin', ...['members', 'skill', 'knowledge', 'connections', 'plugin-api', 'member-assets', 'usage', 'ratings', 'budget', 'pricing', 'notifications', 'audit-log'].map((s) => `/admin/${s}`)]
const SHOTS = process.env.ARIS_E2E_SHOTS
test.use({ actionTimeout: 20_000, navigationTimeout: 30_000 })

/** Hai chế độ màu của màn đang mở; trả danh sách lỗi kèm tên màn. */
async function checkBoth(page: Page, where: string) {
  const bad: string[] = []
  for (const t of ['dark', 'light'] as const) {
    await setTheme(page, t)
    await page.waitForTimeout(450)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${where.replace(/[^\p{L}\d-]+/gu, '_')}-${t}.png` })
    for (const x of [...await audit(page), ...await hoverAudit(page)]) bad.push(`[${where} · ${t}] ${x}`)
  }
  return bad
}

test('mọi màn: không có kiểu mặc định của trình duyệt, chữ đọc được, khối không dính, hai chế độ màu', async ({ page }) => {
  test.setTimeout(600_000)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  await signUp(page, 'Hoa Rà', `ra-${Date.now()}@anphat.test`)
  await onboard(page)
  const bad: string[] = []
  const check = async (where: string) => { bad.push(...await checkBoth(page, where)) }
  for (const path of PAGES) {
    await page.goto(path, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(1500)
    await check(path)
  }
  // NC25a: canvas có Song song (khung nhánh, nhãn nhánh), Gộp và Lặp từng phần tử chưa chọn workflow con.
  const sp = (await (await page.request.post('/rpc/spaces/list', { data: { json: undefined } })).json() as { json: Array<{ id: string }> }).json[0]!.id
  const S = (id: string, kind: string, name: string, config: unknown, x: number, y: number) => ({ id, kind, name, config, pos: { x, y } })
  const graph = {
    steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }, 400, 40), S('s_par00001', 'flow.parallel', 'Song song', { branches: [{ key: 'a', name: 'Công nợ' }, { key: 'b', name: 'Tồn kho' }] }, 400, 200),
      S('s_tfa00001', 'data.transform', 'Tính nợ', { fields: [{ key: 'n', name: 'Nợ', formula: '1 + 1' }] }, 200, 380), S('s_each0001', 'flow.each', 'Lặp từng kho', { list: '', workflowId: '', inputs: {}, parallel: 1, onError: 'continue', maxItems: 100 }, 620, 380),
      S('s_join0001', 'flow.join', 'Gộp', { parallelId: 's_par00001' }, 400, 580)],
    edges: [{ from: 's_trig0001', port: 'next', to: 's_par00001' }, { from: 's_par00001', port: 'a', to: 's_tfa00001' }, { from: 's_par00001', port: 'b', to: 's_each0001' }, { from: 's_tfa00001', port: 'done', to: 's_join0001' }, { from: 's_each0001', port: 'done', to: 's_join0001' }],
  }
  const made = await page.request.post('/rpc/workflows/create', { data: { json: { spaceId: sp, name: 'Rà canvas NC25', graph } } })
  expect(made.ok(), await made.text()).toBe(true)
  await page.goto(`/app/workflow/${((await made.json()) as { json: { id: string } }).json.id}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('Nhánh: Công nợ')).toBeVisible()
  await page.waitForTimeout(800)
  await check('/app/workflow/<canvas NC25>')
  // NC25b: kích hoạt Được gọi mở ngăn cấu hình (màn 6: ai được gọi, khối Trang App).
  const called = await page.request.post('/rpc/workflows/create', { data: { json: { spaceId: sp, name: 'Rà Được gọi NC25b', graph: {
    steps: [S('s_trig0001', 'trigger.call', 'Được gọi', { fields: [{ key: 'ten_khach', name: 'Tên khách', type: 'text', description: '', required: true }] }, 400, 40)], edges: [] } } } })
  expect(called.ok(), await called.text()).toBe(true)
  await page.goto(`/app/workflow/${((await called.json()) as { json: { id: string } }).json.id}`, { waitUntil: 'domcontentloaded' })
  await page.locator('.wf-node').filter({ hasText: 'Được gọi' }).first().click()
  await expect(page.getByRole('complementary', { name: 'Cấu hình bước' }).getByRole('group', { name: 'Ai được gọi' })).toBeVisible()
  await page.waitForTimeout(800)
  await check('/app/workflow/<Được gọi NC25b>')
  for (const k of ['account', 'general', 'models', 'voice', 'notifications', 'channels', 'usage', 'spaces', 'secrets', 'api-keys', 'computers', 'approvals', 'archived']) {
    await page.goto(`/app?settings=${k}`)
    await expect(page.locator('.settings-nav button').first()).toBeVisible()
    await page.waitForTimeout(900)
    await check(`cai-dat-${k}`)
  }
  expect(bad, bad.join('\n')).toEqual([])
})

test('hộp thoại, menu và ngăn: bấm từng nút chính ở mọi màn rồi rà', async ({ page }) => {
  test.setTimeout(1_200_000)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  await signUp(page, 'Hoa Mở', `mo-${Date.now()}@anphat.test`)
  await onboard(page)
  const bad: string[] = []
  const seen = new Set<string>()
  const places = [...PAGES, ...['account', 'models', 'voice', 'channels', 'spaces', 'secrets', 'api-keys', 'computers', 'approvals'].map((k) => `/app?settings=${k}`)]
  for (const path of places) {
    const open = async () => { await page.goto(path, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(1300) }
    await open()
    const scope = path.includes('settings=') ? '.settings-body ' : ''
    const sel = `${scope}:is(.btn-primary, .btn-secondary, .ghost, .topbar .icon-btn, .text-act):visible:not(:disabled)`
    const n = Math.min(await page.locator(sel).count(), 10)
    for (let i = 0; i < n; i++) {
      if (i) await open()
      const b = page.locator(sel).nth(i)
      const label = ((await b.innerText().catch(() => '')) || (await b.getAttribute('aria-label').catch(() => '')) || '').trim().slice(0, 30)
      const key = `${path} ${label}`
      if (seen.has(key) || /Đăng xuất|Nhắn|Bật thông báo|desktop/.test(label) || !label) continue
      seen.add(key)
      await b.click({ timeout: 4000 }).catch(() => undefined)
      await page.waitForTimeout(700)
      if (!page.url().startsWith(new URL(page.url()).origin) || !(await page.locator('#root').count())) continue
      bad.push(...await checkBoth(page, `${path} bam ${label}`))
    }
  }
  expect(bad, bad.join('\n')).toEqual([])
})
