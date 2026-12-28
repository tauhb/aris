import { describe, expect, it } from 'vitest'
import { trayItems } from '../src/tray-menu.ts'

describe('trayItems', () => {
  it('đủ mục', () => {
    expect(trayItems({ count: 3, update: null, openAtLogin: false })).toEqual([
      { id: 'open', label: 'Mở aris' },
      { id: 'count', label: '3 việc chờ bạn', enabled: false },
      { id: 'sep' },
      { id: 'check', label: 'Kiểm tra bản mới' },
      { id: 'login', label: 'Mở aris khi khởi động máy', checked: false },
      { id: 'sep' },
      { id: 'quit', label: 'Thoát' },
    ])
  })
  it('count 0 không có mục count', () => {
    expect(trayItems({ count: 0, update: null, openAtLogin: true }).some((i) => i.id === 'count')).toBe(false)
  })
  it('có bản mới thay check', () => {
    const items = trayItems({ count: 0, update: { version: '0.2.0' }, openAtLogin: false })
    expect(items.find((i) => i.id === 'update')).toEqual({ id: 'update', label: 'Có bản 0.2.0 — Tải về' })
    expect(items.some((i) => i.id === 'check')).toBe(false)
  })
})
