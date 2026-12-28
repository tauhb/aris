import { type Page } from '@playwright/test'

// Rà một màn đang mở (dùng chung ui.spec.ts và workflow-nc24.spec.ts): kiểu mặc định của trình duyệt, chữ chìm vào nền (cả khi rê chuột),
// chữ nút tràn, trang cuộn ngang, hai khối trong trang quản trị dính nhau.
export async function setTheme(p: Page, t: 'light' | 'dark') {
  await p.evaluate((v) => { localStorage.setItem('aris.theme', v); document.documentElement.dataset.theme = v }, t)
}

/** Mọi lỗi nhìn thấy được của trang hiện tại. */
export function audit(p: Page) {
  return p.evaluate(() => {
    const out: string[] = []
    const name = (e: Element) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')} "${((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.id || '').slice(0, 30).replace(/\n/g, ' ')}"`
    // Đổi mọi dạng màu (oklab, color-mix…) ra RGB bằng canvas.
    const cv = document.createElement('canvas'); cv.width = cv.height = 1
    const cx = cv.getContext('2d', { willReadFrequently: true })!
    const rgba = (c: string) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255] }
    const lum = (c: number[]) => { const f = (v: number) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }; return .2126 * f(c[0]!) + .7152 * f(c[1]!) + .0722 * f(c[2]!) }
    const over = (a: number[], b: number[]) => [0, 1, 2].map((i) => a[i]! * a[3]! + b[i]! * (1 - a[3]!)).concat(1)
    const bgOf = (e: Element | null): number[] => { if (!e) return [0, 0, 0, 1]; const c = rgba(getComputedStyle(e).backgroundColor); return c[3] === 1 ? c : over(c, bgOf(e.parentElement)) }
    const seen = (e: Element) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width > 1
    for (const e of document.querySelectorAll('button, select, input, textarea, a')) {
      if (!seen(e)) continue
      const s = getComputedStyle(e), bg = rgba(s.backgroundColor)
      const ua = e.tagName === 'BUTTON' ? s.borderTopStyle === 'outset' : e.matches('input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=color]), textarea') ? s.borderTopStyle === 'inset' : false
      if (ua) out.push(`kiểu mặc định của trình duyệt: ${name(e)}`)
      if (e.tagName === 'SELECT' && s.appearance !== 'none') out.push(`ô chọn còn giao diện hệ thống: ${name(e)}`)
      const text = (e as HTMLElement).innerText?.trim()
      if (e.matches('button, a') && text && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && !e.matches(':disabled')) {
        const back = bgOf(e), L1 = lum(over(rgba(s.color), back)), L2 = lum(back)
        const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05)
        if (ratio < 3 && !document.getAnimations().some((a) => a.effect && (a.effect as KeyframeEffect).target === e)) out.push(`chữ chìm vào nền (${ratio.toFixed(1)}): ${name(e)}`)
        if (e.matches('.btn-primary, .btn-secondary, .ghost, .btn-danger') && (e as HTMLElement).scrollHeight > (e as HTMLElement).clientHeight + 3) out.push(`chữ nút tràn: ${name(e)}`)
      }
      void bg
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push('trang cuộn ngang')
    for (const box of document.querySelectorAll('.adm-main, .adm-main > section')) {
      const kids = [...box.children].filter(seen).map((k) => [k, k.getBoundingClientRect()] as const)
      for (let i = 1; i < kids.length; i++) { const gap = kids[i]![1].top - kids[i - 1]![1].bottom; if (gap >= -1 && gap < 6 && !kids[i]![0].matches('section.pr-view *')) out.push(`khối dính nhau (${Math.round(gap)}px): ${name(kids[i]![0])}`) }
    }
    return [...new Set(out)]
  })
}

/** Ép :hover từng nút qua CDP rồi đo chữ trên nền; tuyệt đối không bấm. */
export async function hoverAudit(p: Page) {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'button, [role=button], a.btn-primary, a.ghost, a.btn-secondary' })
  for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] }).catch(() => undefined)
  await p.waitForTimeout(350)
  const bad = (await audit(p)).filter((x) => x.startsWith('chữ chìm')).map((x) => `rê chuột: ${x}`)
  for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }).catch(() => undefined)
  await cdp.detach()
  return bad
}
