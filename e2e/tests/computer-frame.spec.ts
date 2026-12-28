import { expect, type Page, test } from '@playwright/test'
import { type Bag, capture, newBag, PHONE, start, verdict } from './frame-audit.ts'

// Thanh trên của trang máy và trang Xem lại ở ba cỡ, sáng và tối: máy ngủ, đang xem, còn dưới 1 phút, đang dạy.
// Stack e2e không có máy thật nên giả các lời gọi /rpc/computer/* (như chat-frame.spec.ts).
const SIZES = [[1440, 900], [768, 1024], PHONE] as const
const BAR = 'Thanh máy không cuộn ngang, không đè nhau'
const TARGETS = 'Ở 390 nút trên thanh rộng và cao từ 44px'
// Tên dài để thấy chỗ cắt gọn.
const BOT = 'Trợ lý đối soát công nợ chi nhánh miền Nam'

const idle = { online: true, state: 'running', external: false, canControl: true, computerId: 'c1', activity: null, frameFileId: null, lease: null, teach: null, today: { actions: 8, frames: 3, minutes: 7 }, files: [] }
// Tính lại hạn mỗi lần hỏi để đồng hồ luôn còn dưới 1 phút trong lúc đo.
const lease = () => ({ mine: true, userName: 'Hải Yến', expiresAt: new Date(Date.now() + 45_000).toISOString() })
const SCENES: Array<[string, () => object, string[]]> = [
  ['may-ngu', () => ({ ...idle, online: false, state: 'stopped' }), ['Đánh thức', 'Chỉ tay', 'Xem lại', 'Điều khiển']],
  ['dang-xem', () => idle, ['Chỉ tay', 'Xem lại', 'Điều khiển']],
  ['con-duoi-1-phut', () => ({ ...idle, lease: lease() }), ['Thêm 15 phút', `Trả lại cho ${BOT}`]],
  ['dang-day', () => ({ ...idle, lease: lease(), teach: { mine: true, sessionId: 's1' } }), ['Xem lại']],
]

/** Cuộn ngang, phần tử lòi ra ngoài thanh, hai phần tử đè nhau; ở 390 thêm vùng bấm cả hai chiều. */
async function measureBar(p: Page, bag: Bag, name: string) {
  for (const [width, height] of SIZES) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(400)
    const found = await p.evaluate((phone) => {
      const bar = document.querySelector('.pc-bar')!, box = bar.getBoundingClientRect()
      const layout: string[] = [], small: string[] = []
      for (const e of [document.documentElement, bar]) if (e.scrollWidth > e.clientWidth) layout.push(`${e === bar ? '.pc-bar' : 'document'} rộng ${e.scrollWidth} > ${e.clientWidth}`)
      const items = [...bar.querySelectorAll<HTMLElement>('button, select, h1, .pc-who, .pc-lease')].filter((e) => e.checkVisibility())
      const label = (e: HTMLElement) => (e.getAttribute('aria-label') || e.innerText).trim().slice(0, 30)
      for (const [i, a] of items.entries()) {
        const x = a.getBoundingClientRect()
        if (x.left < box.left - 0.5 || x.right > box.right + 0.5 || x.bottom > box.bottom + 0.5) layout.push(`"${label(a)}" lòi khỏi thanh`)
        for (const b of items.slice(i + 1)) {
          if (a.contains(b) || b.contains(a)) continue
          const y = b.getBoundingClientRect()
          if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 0.5 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 0.5) layout.push(`"${label(a)}" đè "${label(b)}"`)
        }
        if (phone && a.matches('button, select') && (x.width < 43.5 || x.height < 43.5)) small.push(`"${label(a)}" ${Math.round(x.width)}x${Math.round(x.height)}`)
      }
      return { layout, small }
    }, width === 390)
    for (const [title, list] of [[BAR, found.layout], [TARGETS, found.small]] as const) {
      const set = bag.extra.get(title) ?? new Set<string>()
      bag.extra.set(title, set)
      for (const x of list) set.add(`[${name} · ${width}] ${x}`)
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 })
}

test('máy tính của bot: thanh trên ở ba cỡ, ba trạng thái và lúc đang dạy', async ({ page: p }) => {
  test.setTimeout(300_000)
  const bag = newBag()
  await start(p, 'Hải Yến', 'computerframe@anphat.vn')
  const botPath = new URL(p.url()).pathname
  const rename = await p.request.post('/rpc/bots/update', { data: { json: { id: botPath.split('/').at(-1), patch: { name: BOT } } } })
  expect(rename.ok(), await rename.text()).toBe(true)

  let status = SCENES[0]![1]
  const json = (value: unknown) => ({ json: { json: value } })
  await p.route('**/rpc/computer/status', (r) => r.fulfill(json(status())))
  let events: object[] = []
  await p.route('**/rpc/computer/events', (r) => r.fulfill(json(events)))
  await p.route(/\/api\/files\/f1$/, (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="640"><rect width="1024" height="640" fill="#dfe3ea"/></svg>' }))
  await p.route('**/rpc/computer/session', () => undefined)
  await p.route('**/rpc/teach/get', (r) => r.fulfill(json({ state: 'recording', steps: [] })))
  await p.route('**/rpc/computer/restart', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ json: { defined: false, code: 'INTERNAL_SERVER_ERROR', status: 500, message: 'Không đánh thức được máy. Thử lại sau.' } }) }))

  const bar = p.locator('.pc-bar')
  for (const [name, next, buttons] of SCENES) {
    status = next
    await p.goto(`${botPath}/computer`)
    for (const [width, height] of SIZES) {
      await p.setViewportSize({ width, height })
      for (const b of buttons) await expect(bar.getByRole('button', { name: b, exact: true }), `${name} ở ${width}`).toBeVisible()
      // Dạy việc chỉ có ở màn lớn (khi không cầm máy).
      if (name === 'may-ngu' || name === 'dang-xem') await expect(bar.getByRole('button', { name: 'Dạy việc' }), `${name} ở ${width}`).toBeVisible({ visible: width > 820 })
    }
    await p.setViewportSize({ width: 1440, height: 900 })
    if (name === 'dang-day') await expect(p.locator('.tc-rec')).toBeVisible()
    await capture(p, bag, `may-${name}`, { roots: '.pc-viewer', boxes: '.pc-viewer, .pc-bar', sizes: SIZES })
    await measureBar(p, bag, name)
  }

  status = SCENES[0]![1]
  await p.setViewportSize({ width: 390, height: 844 })
  await p.goto(`${botPath}/computer`)
  await bar.getByRole('button', { name: 'Đánh thức' }).click()
  await expect(p.getByRole('alert')).toHaveText('Không đánh thức được máy. Thử lại sau.')
  await capture(p, bag, 'may-loi-danh-thuc', { roots: '.pc-viewer', boxes: '.pc-viewer, .pc-bar', sizes: SIZES })

  // Hai phiên (cách nhau hơn 20 phút) để thanh Xem lại có cả ô chọn phiên.
  events = [0, 1, 40, 41].map((min, i) => ({ id: `e${i}`, seq: i + 1, kind: 'observe', data: {}, frameFileId: 'f1', createdAt: new Date(Date.UTC(2026, 10, 2, 1, min)).toISOString() }))
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.goto(`${botPath}/replay`)
  await expect(p.getByRole('heading', { level: 1, name: `Xem lại phiên của ${BOT}` })).toBeVisible()
  await expect(bar.getByRole('combobox', { name: 'Chọn phiên' })).toBeVisible()
  for (const [width, height] of SIZES) {
    await p.setViewportSize({ width, height })
    await expect(bar.getByRole('button', { name: 'Dạy thành việc mẫu' }), `xem-lai ở ${width}`).toBeVisible({ visible: width > 820 })
  }
  await p.setViewportSize({ width: 1440, height: 900 })
  await capture(p, bag, 'may-xem-lai', { roots: '.pc-viewer', boxes: '.pc-viewer, .pc-bar', sizes: SIZES })
  await measureBar(p, bag, 'xem-lai')

  await p.unrouteAll({ behavior: 'ignoreErrors' })
  verdict(bag)
})
