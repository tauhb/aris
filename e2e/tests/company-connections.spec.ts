import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { onboard, signUp } from './helpers.ts'

/** Bố cục khung Quản trị: không tràn ngang, không đè nhau ở mọi bề rộng; chụp ảnh sau để so với bản vẽ docs/design/ket-noi-cong-ty. */
const SHOTS = resolve(import.meta.dirname, '../../docs/design/ket-noi-cong-ty/sau')
const THEMES = [['sang', 'light'], ['toi', 'dark']] as const
/** 1101–1280 là khoảng hai cột từng ép nhau; 1440, 1024, 390 là ba khổ có ảnh. */
const WIDTHS = [1101, 1180, 1280, 1440, 1024, 390] as const
const SHOT_WIDTHS: readonly number[] = [1440, 1024, 390]

async function open(p: Page, path: string, w: number, heading: string) {
  await p.setViewportSize({ width: w, height: w === 390 ? 844 : 900 })
  await p.goto(path)
  await expect(p.getByRole('heading', { level: 1, name: heading })).toBeVisible()
  await p.waitForTimeout(500)
}

async function noOverflow(p: Page, label: string) {
  const o = await p.evaluate(() => { const m = document.querySelector('.adm-main') as HTMLElement; return { sw: m.scrollWidth, cw: m.clientWidth } })
  expect(o.sw, `${label}: .adm-main tràn ngang`).toBeLessThanOrEqual(o.cw)
}

async function shoot(p: Page, name: string, w: number) {
  for (const [theme, value] of THEMES) {
    await p.evaluate((v) => { document.documentElement.dataset.theme = v }, value)
    await p.waitForTimeout(300)
    await p.screenshot({ path: join(SHOTS, `${name}-${theme}-${w}.png`) })
  }
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light' })
}

test('Quản trị: Kết nối công ty, Thành viên và phòng ban, Plugin và API không vỡ bố cục', async ({ browser }) => {
  test.setTimeout(300_000)
  mkdirSync(SHOTS, { recursive: true })
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const a = await ctx.newPage()
  await signUp(a, 'Trần Minh Anh', 'ket-noi-cong-ty@anphat.vn')
  await onboard(a)

  for (const w of WIDTHS) {
    // Kết nối công ty
    await open(a, '/admin/connections', w, 'Kết nối công ty')
    await noOverflow(a, `ket-noi ${w}`)
    const rows = a.locator('.ws-row')
    await expect(rows).toHaveCount(4)
    for (let i = 0; i < 4; i++) {
      const row = rows.nth(i)
      const text = (await row.locator('.ws-text').boundingBox())!
      expect(text.width, `ket-noi ${w}: dòng nguồn ${i + 1} quá hẹp`).toBeGreaterThanOrEqual(160)
      const btn = row.locator('.ws-acts button').first()
      if (await btn.count()) {
        const b = (await btn.boundingBox())!
        const overlap = b.x < text.x + text.width && b.x + b.width > text.x && b.y < text.y + text.height && b.y + b.height > text.y
        expect(overlap, `ket-noi ${w}: nút đè lên chữ ở dòng ${i + 1}`).toBe(false)
      }
    }
    // Chưa có chính sách nào: không vẽ bảng rỗng, có câu giải thích.
    await expect(a.locator('.adm-policies')).toHaveCount(0)
    await expect(a.getByText('Chưa đặt chính sách cho app nào.')).toBeVisible()
    if (SHOT_WIDTHS.includes(w)) await shoot(a, 'ket-noi', w)

    // Thành viên và phòng ban
    await open(a, '/admin/members', w, 'Thành viên và phòng ban')
    await noOverflow(a, `thanh-vien ${w}`)
    if (w >= 768) {
      const card = (await a.locator('section.adm-card').first().boundingBox())!
      const dept = (await a.locator('.adm-cols > aside.adm-card').boundingBox())!
      const members = (await a.locator('.adm-members').boundingBox())!
      expect(members.x + members.width, `thanh-vien ${w}: bảng thành viên tràn ra ngoài thẻ`).toBeLessThanOrEqual(card.x + card.width + 1)
      const sameRow = dept.y < card.y + card.height && dept.y + dept.height > card.y
      if (sameRow) expect(dept.x, `thanh-vien ${w}: thẻ Phòng ban đè lên bảng`).toBeGreaterThanOrEqual(card.x + card.width)
    }
    if (SHOT_WIDTHS.includes(w)) await shoot(a, 'thanh-vien', w)

    // Plugin và API
    await open(a, '/admin/plugin-api', w, 'Plugin và API')
    await noOverflow(a, `plugin-api ${w}`)
    if (SHOT_WIDTHS.includes(w)) await shoot(a, 'plugin-api', w)
  }
})
