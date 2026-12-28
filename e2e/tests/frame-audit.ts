import { mkdirSync } from 'node:fs'
import { expect, type Locator, type Page } from '@playwright/test'
import { audit, setTheme } from './audit.ts'
import { onboard, signUp } from './helpers.ts'

// Bộ đo giao diện Vịnh dùng chung cho các bài e2e theo đợt (chat-frame, …): cuộn ngang và vùng bấm ở 390, gộp lỗi trùng.
// Dùng: newBag() → capture(p, bag, tên, { focus?, roots, boxes, extra? }) cho từng cảnh → verdict(bag) ở cuối bài.
// ARIS_E2E_SHOTS=<thư mục> thì chụp 1440x900 và 390x844, sáng và tối (thư mục do bài tự tạo). Đo thì luôn chạy.
export const SHOTS = process.env.ARIS_E2E_SHOTS
export const PHONE = [390, 844] as const
export const SIZES = [[1440, 900], PHONE] as const

/** Tài khoản mới đã qua onboarding, giao diện sáng; tạo luôn thư mục ảnh. */
export async function start(p: Page, name: string, email: string) {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  await signUp(p, name, `${Date.now()}-${email}`)
  await onboard(p)
  await setTheme(p, 'light')
}

/** Model phụ của công ty = mock-a: cần cho chip gợi ý, cho nhóm biết cả hai bot được nhờ, và cho Gom lỗ hổng. */
export async function setHelperModel(p: Page) {
  await p.goto('/admin')
  const sel = p.getByRole('region', { name: 'Model phụ' }).getByRole('combobox')
  await expect(sel.locator('option', { hasText: 'mock-a' })).toHaveCount(1)
  await sel.selectOption({ label: 'mock-a' })
  await expect(sel).toHaveValue(/mock-a$/)
  await expect(sel).toBeEnabled()
}

/** Tiêu chí 1: ở 390 không cuộn ngang. */
export const overflows = (p: Page, boxes: string) => p.evaluate((boxes) => [document.documentElement, ...document.querySelectorAll(boxes)]
  .filter((e) => e.scrollWidth > e.clientWidth)
  .map((e) => `${e === document.documentElement ? 'document' : `.${[...e.classList].join('.')}`} rộng ${e.scrollWidth} > ${e.clientWidth}`), boxes)

/** Tiêu chí 2: ở 390 nút, tab, ô chọn, ô nhập nằm trong `roots` có vùng bấm cao từ 44px (gồm phần nới bằng ::before/::after). */
export const smallTargets = (p: Page, roots: string) => p.evaluate((roots) => {
  const out: string[] = []
  const sel = 'button, a.btn-primary, a.btn-secondary, a.ghost, [role=button], [role=tab], [role=menuitem], [role=switch], select, summary, textarea, input:not([type=hidden]):not([type=file])'
  for (const root of document.querySelectorAll(roots)) {
    // Hàng tab tự cuộn ngang mà bị khung cha ép chiều cao: tab còn đó nhưng không ai thấy.
    for (const list of root.querySelectorAll<HTMLElement>('[role=tablist]')) {
      const tab = list.querySelector<HTMLElement>('[role=tab]')
      if (tab && list.clientHeight < tab.offsetHeight - 2 && list.checkVisibility()) out.push(`hàng tab "${list.getAttribute('aria-label') ?? ''}" cao ${list.clientHeight}, tab cao ${tab.offsetHeight}: bị cắt`)
    }
    for (const el of root.querySelectorAll<HTMLElement>(sel)) {
      const hit = el.matches('input[type=checkbox], input[type=radio]') ? el.closest('label') ?? (el.matches('.switch') ? el : (el as HTMLInputElement).labels?.[0] ?? el) : el
      if (!hit.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
      const r = hit.getBoundingClientRect()
      if (r.width <= 1 || r.height <= 1 || r.height >= 43.5) continue
      const cls = [...el.classList].join('.')
      const parent = [...(el.parentElement?.classList ?? [])][0]
      const label = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.closest('label')?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 40)
      // Khung nút thấp hơn 44: dò chiều cao bấm được thật bằng elementFromPoint (sai số làm tròn 1px).
      hit.scrollIntoView({ block: 'center' })
      const c = hit.getBoundingClientRect(), x = c.left + c.width / 2, mid = c.top + c.height / 2
      // Ngăn đang mở phủ kín chat ở 390: nút nằm dưới ngăn thì không bấm tới, cảnh không mở ngăn đã đo nó.
      if (!hit.closest('aside.panel') && document.elementFromPoint(x, mid)?.closest('aside.panel')) continue
      const owns = (y: number) => hit.contains(document.elementFromPoint(x, y))
      let up = 0, down = 0
      if (owns(mid)) {
        while (up < 60 && owns(mid - up - 1)) up++
        while (down < 60 && owns(mid + down + 1)) down++
      }
      if (owns(mid) && up + down + 1 >= 43) continue
      out.push(`${parent ? `.${parent} > ` : ''}${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''} "${label}" ${Math.round(r.width)}x${Math.round(r.height)} (bấm được cao ${owns(mid) ? up + down + 1 : 0})`)
    }
  }
  return out
}, roots)

/** Một dòng cho mỗi lỗi khác nhau: bỏ phần tên cảnh khi so, giữ cảnh đầu tiên gặp. */
export function unique(items: Set<string>) {
  const seen = new Map<string, string>()
  for (const x of items) {
    const key = x.replace(/^\[[^\]]*\] /, '').replace(/ \[[^\]]*\]$/, '').replace(/ \(bấm được cao \d+\)/, '')
    if (!seen.has(key)) seen.set(key, x)
  }
  return [...seen.values()].sort()
}

/** Lỗi đo gom theo tiêu chí; khẳng định một lần ở cuối bài để thấy hết. `extra`: phép đo riêng của bài, theo tên tiêu chí. */
export type Bag = { scroll: Set<string>; touch: Set<string>; audit: Set<string>; extra: Map<string, Set<string>> }
export const newBag = (): Bag => ({ scroll: new Set(), touch: new Set(), audit: new Set(), extra: new Map() })

export type CaptureOptions = {
  /** Phần phải còn thấy ở mọi cỡ, cuộn vào khung. */
  focus?: Locator
  /** Selector các vùng đo vùng bấm ở 390. */
  roots: string
  /** Selector các khung không được cuộn ngang ở 390. */
  boxes: string
  /** Tên tiêu chí → phép đo chạy ở mỗi cỡ, mỗi chế độ màu; trả về danh sách lỗi. */
  extra?: Record<string, (p: Page) => Promise<string[]>>
  /** Mặc định cả hai cỡ; [PHONE] cho màn chỉ có ở điện thoại (màn danh sách). */
  sizes?: ReadonlyArray<readonly [number, number]>
}

/** Đo (và chụp nếu có ARIS_E2E_SHOTS) cảnh đang mở ở hai cỡ, hai chế độ màu; xong trả cửa sổ về 1440x900, sáng. */
export async function capture(p: Page, bag: Bag, name: string, { focus, roots, boxes, extra = {}, sizes = SIZES }: CaptureOptions) {
  for (const [width, height] of sizes) {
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
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.waitForTimeout(400)
}

export function verdict(bag: Bag) {
  const check = (title: string, items: Set<string>) => expect.soft(unique(items), `${title}\n${unique(items).join('\n')}`).toEqual([])
  check('Tiêu chí 1: ở 390 không cuộn ngang', bag.scroll)
  check('Tiêu chí 2: ở 390 vùng bấm cao từ 44px', bag.touch)
  check('Tiêu chí 3: audit sáng và tối không lỗi', bag.audit)
  for (const [title, items] of bag.extra) check(title, items)
}
