import { describe, expect, it } from 'vitest'
import { externalAllowed, sameOrigin, throttle } from '../src/nav-guard.ts'

describe('nav-guard', () => {
  it('sameOrigin', () => {
    expect(sameOrigin('https://a.vn/app', 'https://a.vn')).toBe(true)
    expect(sameOrigin('https://a.vn.evil.com/', 'https://a.vn')).toBe(false)
    expect(sameOrigin('http://a.vn/', 'https://a.vn')).toBe(false)
  })
  it('externalAllowed', () => {
    for (const u of ['http://x.vn', 'https://x.vn', 'mailto:a@b.vn']) expect(externalAllowed(u)).toBe(true)
    for (const u of ['file:///etc/passwd', 'javascript:x', 'aris://app/x']) expect(externalAllowed(u)).toBe(false)
  })
  it('throttle: tối đa 1 lần mỗi khoảng, quá thì bỏ', () => {
    let now = 1000
    const ok = throttle(1000, () => now)
    expect(ok()).toBe(true)
    expect(ok()).toBe(false)
    now = 1999
    expect(ok()).toBe(false)
    now = 2000
    expect(ok()).toBe(true)
    expect(ok()).toBe(false)
  })
})
