import { describe, expect, it, vi } from 'vitest'
import { makeApi } from '../src/preload-api.ts'

function setup(initialUpdate: { version: string; url: string } | null = null) {
  const sent: [string, unknown][] = []
  const listeners = new Map<string, Set<(v: unknown) => void>>()
  const api = makeApi({
    version: '0.1.0',
    send: (ch, v) => { sent.push([ch, v]) },
    on: (ch, f) => {
      const s = listeners.get(ch) ?? new Set()
      s.add(f)
      listeners.set(ch, s)
      return () => { s.delete(f) }
    },
    initialUpdate,
  })
  const emit = (ch: string, v: unknown) => { for (const f of listeners.get(ch) ?? []) f(v) }
  return { api, sent, emit }
}

describe('makeApi', () => {
  it('chỉ đúng 4 khoá', () => {
    const { api } = setup()
    expect(Object.keys(api).sort()).toEqual(['onUpdate', 'setBadge', 'update', 'version'])
    expect(api.version).toBe('0.1.0')
    expect(api.update).toBeNull()
  })
  it('update ban đầu', () => {
    const u = { version: '0.2.0', url: 'http://localhost:5190/api/desktop/dl/aris-0.2.0-arm64.dmg' }
    expect(setup(u).api.update).toEqual(u)
  })
  it('setBadge làm tròn xuống, âm hay NaN thành 0', () => {
    const { api, sent } = setup()
    api.setBadge(3.7)
    api.setBadge(-1)
    api.setBadge(Number.NaN)
    api.setBadge(Number.POSITIVE_INFINITY)
    expect(sent).toEqual([['badge', 3], ['badge', 0], ['badge', 0], ['badge', 0]])
  })
  it('onUpdate gọi lại và gỡ được', () => {
    const { api, emit } = setup()
    const cb = vi.fn()
    const off = api.onUpdate(cb)
    const u = { version: '0.2.0', url: 'http://localhost:5190/api/desktop/dl/x.dmg' }
    emit('update', u)
    expect(cb).toHaveBeenCalledWith(u)
    off()
    emit('update', null)
    expect(cb).toHaveBeenCalledTimes(1)
  })
  it('onUpdate bỏ dữ liệu sai dạng', () => {
    const { api, emit } = setup()
    const cb = vi.fn()
    api.onUpdate(cb)
    emit('update', { version: 1 })
    emit('update', null)
    expect(cb.mock.calls).toEqual([[null], [null]])
  })
})
