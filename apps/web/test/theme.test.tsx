import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { setMotion, useMotion } from '../src/lib/motion.ts'
import { setTheme, toggleTheme, useTheme } from '../src/lib/theme.ts'

const listeners = new Map<string, Set<() => void>>()
const system = { light: false, reduced: false }
/** Giả máy: đổi giá trị rồi báo cho người nghe như trình duyệt. */
function fakeSystem() {
  window.matchMedia = ((q: string) => {
    const set = listeners.get(q) ?? listeners.set(q, new Set()).get(q)!
    return { get matches() { return q.includes('reduced-motion') ? system.reduced : system.light }, media: q, addEventListener: (_: string, f: () => void) => set.add(f), removeEventListener: (_: string, f: () => void) => set.delete(f) }
  }) as unknown as typeof window.matchMedia
}
const change = () => act(() => { for (const s of listeners.values()) for (const f of s) f() })

afterEach(() => {
  cleanup(); listeners.clear(); localStorage.clear(); system.light = false; system.reduced = false
  delete (window as { matchMedia?: unknown }).matchMedia
  delete document.documentElement.dataset.theme; delete document.documentElement.dataset.motion
})

test('chưa chọn hay giá trị lạ thì theo máy, đổi theo khi máy đổi, không tự ghi khoá', () => {
  fakeSystem(); system.light = true; localStorage.setItem('aris.theme', 'sepia')
  const { result } = renderHook(useTheme)
  expect(result.current).toEqual({ choice: 'system', theme: 'light' })
  expect(document.documentElement.dataset.theme).toBe('light')
  system.light = false; change()
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(localStorage.getItem('aris.theme')).toBe('sepia')
})

test('người đã chọn thì giữ, bất kể máy; nút bật tắt ghi giá trị rõ ràng', () => {
  fakeSystem(); system.light = true; localStorage.setItem('aris.theme', 'dark')
  const { result } = renderHook(useTheme)
  expect(result.current.theme).toBe('dark')
  act(() => toggleTheme())
  expect(localStorage.getItem('aris.theme')).toBe('light')
  act(() => setTheme('system'))
  expect(result.current).toEqual({ choice: 'system', theme: 'light' })
})

test('localStorage bị chặn: vẫn đổi được trong tab', () => {
  const get = Storage.prototype.getItem, set = Storage.prototype.setItem
  Storage.prototype.getItem = () => { throw new Error('blocked') }
  Storage.prototype.setItem = () => { throw new Error('blocked') }
  try {
    const { result } = renderHook(useTheme)
    act(() => setTheme('light'))
    expect(result.current.theme).toBe('light')
    act(() => setTheme('system'))
  } finally { Storage.prototype.getItem = get; Storage.prototype.setItem = set }
})

test('hiệu ứng mặc định vừa phải, đổi là áp ngay; máy giảm chuyển động thì luôn tắt', () => {
  fakeSystem()
  const { result } = renderHook(useMotion)
  expect(document.documentElement.dataset.motion).toBe('normal')
  act(() => setMotion('full'))
  expect(document.documentElement.dataset.motion).toBe('full')
  expect(localStorage.getItem('aris.motion')).toBe('full')
  system.reduced = true; change()
  expect(result.current).toEqual({ motion: 'off', reduced: true })
  expect(document.documentElement.dataset.motion).toBe('off')
})
