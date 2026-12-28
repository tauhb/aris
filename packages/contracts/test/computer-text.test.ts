import { expect, test } from 'vitest'
import { describeEvent } from '../src/computer-text.ts'

test('replay ghi rõ khi máy ngoài offline và bot chuyển sang máy sandbox', () => {
  expect(describeEvent('fallback', { from: 'm1', name: 'VPS thử' })).toEqual({ title: 'Máy ngoài mất kết nối', detail: 'VPS thử offline, chuyển sang máy sandbox' })
})

test('replay ghi quyết định duyệt lệnh trên máy ngoài', () => {
  expect(describeEvent('approval', { ask: { kind: 'command', command: 'uname -a' }, decision: 'once' })).toEqual({ title: 'Cho phép một lần', detail: 'uname -a' })
  expect(describeEvent('approval', { ask: { kind: 'read', path: '/x/.ssh' }, decision: 'deny' }).title).toBe('Từ chối')
})
