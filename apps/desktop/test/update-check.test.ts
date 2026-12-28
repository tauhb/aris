import { describe, expect, it } from 'vitest'
import { newer, parseLatestYml, updateSource } from '../src/update-check.ts'

describe('update-check', () => {
  it('parseLatestYml', () => {
    expect(parseLatestYml('version: 0.2.0\npath: aris-0.2.0-arm64.dmg\n')).toEqual({ version: '0.2.0', path: 'aris-0.2.0-arm64.dmg' })
    expect(parseLatestYml('version: 0.2.0\n')).toEqual({ version: '0.2.0', path: null })
    expect(parseLatestYml('rác')).toBeNull()
  })
  it('newer', () => {
    expect(newer('0.2.0', '0.1.9')).toBe(true)
    expect(newer('0.1.0', '0.1.0')).toBe(false)
    expect(newer('0.10.0', '0.9.9')).toBe(true)
    expect(newer('0.1.0', '0.2.0')).toBe(false)
  })
  it('updateSource: chỉ kiểm bản mới ở địa chỉ gắn lúc build', () => {
    expect(updateSource('https://aris.congtya.vn', 'https://aris.congtya.vn')).toBe('https://aris.congtya.vn/api/desktop/dl/')
    expect(updateSource('http://localhost:5190', 'http://localhost:5190')).toBe('http://localhost:5190/api/desktop/dl/')
    // Máy chủ người dùng đổi sang (hộp Đổi máy chủ…, aris://ket-noi) không thành nguồn cập nhật.
    expect(updateSource('https://aris.congtya.vn', 'https://aris-hotro.evil.vn')).toBeNull()
    expect(updateSource('https://aris.congtya.vn', 'http://aris.congtya.vn')).toBeNull()
    expect(updateSource('https://aris.congtya.vn', 'https://aris.congtya.vn.evil.vn')).toBeNull()
  })
})
