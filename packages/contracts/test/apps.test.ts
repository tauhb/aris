import { describe, expect, it } from 'vitest'
import { AppSlugZ, appCsp, assetNameOk, assetMime, APP_LIMITS, APP_LIB_VERSION } from '../src/apps.ts'

describe('apps', () => {
  it('slug', () => {
    expect(AppSlugZ.safeParse('doanh-so-tuan').success).toBe(true)
    expect(AppSlugZ.safeParse('-sai').success).toBe(false)
    expect(AppSlugZ.safeParse('Hoa').success).toBe(false)
    expect(AppSlugZ.safeParse('a'.repeat(65)).success).toBe(false)
  })
  it('tên tài sản', () => {
    expect(assetNameOk('bieu-do.png')).toBe(true)
    expect(assetNameOk('font.woff2')).toBe(true)
    expect(assetNameOk('../x.png')).toBe(false)
    expect(assetNameOk('x.js')).toBe(false)
    expect(assetNameOk('x.html')).toBe(false)
  })
  it('mime tài sản', () => {
    expect(assetMime('a.png')).toBe('image/png')
    expect(assetMime('a.jpg')).toBe('image/jpeg')
    expect(assetMime('a.svg')).toBe('image/svg+xml')
    expect(assetMime('a.woff2')).toBe('font/woff2')
  })
  it('CSP: sandbox không same-origin, không mạng ra ngoài', () => {
    const c = appCsp({ lib: 'https://app.aris.vn/a-lib/1/', asset: 'https://app.aris.vn/a/K/asset/', embed: ['https://an-phat.vn'] })
    expect(c).toContain('sandbox allow-scripts allow-modals;')
    expect(c).not.toContain('allow-same-origin')
    expect(c).toContain("connect-src 'none'")
    expect(c).toContain("form-action 'none'")
    expect(c).toContain('frame-ancestors https://an-phat.vn')
    expect(appCsp({ lib: 'l', asset: 'a', embed: null })).toContain("frame-ancestors 'none'")
    expect(appCsp({ lib: 'l', asset: 'a', embed: [] })).toContain("frame-ancestors 'none'")
  })
  it('giới hạn', () => { expect(APP_LIMITS.keepVersions).toBe(20) })
  it('phiên bản thư viện', () => { expect(APP_LIB_VERSION).toBe('1') })
})
