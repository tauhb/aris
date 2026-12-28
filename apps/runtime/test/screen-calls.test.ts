import { beforeEach, expect, test } from 'vitest'
import type { Db } from '@aris/db'
import { handleScreenCall, resetScreenHistory, type ScreenDeps, type ScreenTool } from '../src/computers/screen-calls.ts'

const JPEG = Buffer.from('ảnh giả').toString('base64')
const SNAP = { url: 'https://vd.vn', title: 'Đăng nhập', elements: [{ ref: 'e1', role: 'text', name: 'Email' }, { ref: 'e2', role: 'button', name: 'Tiếp' }], truncated: false, text: 'Chào mừng' }

function fake(o: { capture?: { jpeg: string; same: boolean }; vision: boolean; describe?: () => Promise<string> }) {
  const calls: Array<{ method: string; params: unknown }> = []
  const recorded: unknown[] = []
  const d: ScreenDeps & { calls: typeof calls; recorded: unknown[] } = {
    calls, recorded,
    manager: {
      forBot: async () => 'c1',
      call: (async (_bot: string, method: string, params: unknown) => {
        calls.push({ method, params })
        if (method === 'screen.capture') return o.capture ?? { jpeg: JPEG, same: false }
        if (method === 'browser.snapshot') return SNAP
        if (method === 'input.act') return { done: 1 }
        return { url: SNAP.url, title: SNAP.title }
      }) as ScreenDeps['manager']['call'],
    },
    db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) } as unknown as Db,
    master: Buffer.alloc(32),
    hasVision: async () => o.vision,
    describe: o.describe ?? (async () => 'mô tả'),
    record: (async (_tx: unknown, _m: Buffer, e: unknown) => { recorded.push(e); return { id: 'x', seq: recorded.length } }) as ScreenDeps['record'],
  }
  return d
}
const call = (tool: ScreenTool, args: Record<string, unknown>) => ({ botId: 'b1', tool, args })

beforeEach(() => resetScreenHistory())

test('browser_navigate trả danh sách ref và chữ trang, gửi botId cho máy', async () => {
  const d = fake({ vision: true })
  const r = await handleScreenCall(d, call('browser_navigate', { url: 'https://vd.vn' }))
  expect(r.text).toContain('[e2] button "Tiếp"')
  expect(r.text).toContain('Chào mừng')
  expect(d.calls[0]).toEqual({ method: 'browser.navigate', params: { url: 'https://vd.vn', botId: 'b1' } })
})

test('computer_observe: model có thị giác nhận ảnh, luôn chụp mới', async () => {
  const d = fake({ vision: true })
  const r = await handleScreenCall(d, call('computer_observe', {}))
  expect(r.image).toEqual({ data: JPEG, mediaType: 'image/jpeg' })
  expect(d.calls[0]).toEqual({ method: 'screen.capture', params: { force: true, botId: 'b1' } })
})

test('computer_observe: model không có thị giác nhận mô tả của mắt phụ', async () => {
  const r = await handleScreenCall(fake({ vision: false, describe: async () => 'Trang đăng nhập Gmail' }), call('computer_observe', {}))
  expect(r.image).toBeUndefined()
  expect(r.text).toContain('Trang đăng nhập Gmail')
})

test('chống lặp sau 3 lần màn không đổi', async () => {
  const d = fake({ vision: true, capture: { jpeg: '', same: true } })
  const act = call('computer_act', { actions: [{ type: 'click', x: 10, y: 10 }] })
  await handleScreenCall(d, act); await handleScreenCall(d, act)
  const r = await handleScreenCall(d, act)
  expect(r.text).toContain('3 lần')
})

test('ghi nhật ký thao tác, che chữ bí mật', async () => {
  const d = fake({ vision: true })
  await handleScreenCall(d, call('browser_act', { ref: 'e1', action: 'type', text: 'matkhau123', secret: true }))
  expect(d.recorded).toHaveLength(1)
  expect(JSON.stringify(d.recorded)).not.toContain('matkhau123')
  expect(JSON.stringify(d.recorded)).toContain('"kind":"act"')
})

test('browser_act với action fill bị từ chối BAD_PARAMS, không gọi máy', async () => {
  const d = fake({ vision: true })
  await expect(handleScreenCall(d, call('browser_act', { ref: 'e1', action: 'fill', text: 'abc' }))).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  expect(d.calls).toEqual([])
})
