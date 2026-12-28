import { describe, expect, it } from 'vitest'
import { readConfig, writeConfig } from '../src/config.ts'

const EMPTY = { server: null, bounds: null, lastPath: null }
describe('config', () => {
  it('rỗng và hỏng', () => {
    expect(readConfig(null)).toEqual(EMPTY)
    expect(readConfig('{hỏng')).toEqual(EMPTY)
  })
  it('server không hợp lệ -> null', () => {
    expect(readConfig(JSON.stringify({ server: 'http://evil.com' })).server).toBeNull()
  })
  it('lastPath chỉ /app hoặc /admin', () => {
    expect(readConfig(JSON.stringify({ lastPath: '/khac' })).lastPath).toBeNull()
    expect(readConfig(JSON.stringify({ lastPath: '/app/x' })).lastPath).toBe('/app/x')
  })
  it('ghi rồi đọc giữ nguyên', () => {
    const c = { server: 'https://aris.congtya.vn', bounds: { x: 10, y: 20, width: 1200, height: 800 }, lastPath: '/admin/members' }
    expect(readConfig(writeConfig(c))).toEqual(c)
  })
})
