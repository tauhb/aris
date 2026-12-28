import { expect, test } from 'vitest'
import { MAX_REPEAT_FAILS, RepeatGuard, shellExitFailed } from '../src/approvals/repeat-guard.ts'

const call = (g: RepeatGuard, run: string, id: string, args: unknown, outcome: 'ok' | 'error' | 'denied') => { g.register(run, id, 'shell', args); g.result(run, id, outcome) }

test('lỗi liên tiếp đủ ngưỡng thì lần sau bị chặn', () => {
  const g = new RepeatGuard()
  for (let i = 0; i < MAX_REPEAT_FAILS; i++) { expect(g.blocked('r1', 'shell', { command: 'ls /x' })).toBe(false); call(g, 'r1', `c${i}`, { command: 'ls /x' }, 'error') }
  expect(g.blocked('r1', 'shell', { command: 'ls /x' })).toBe(true)
})

test('thành công xoá bộ đếm: lỗi hai lần rồi sửa được thì không bị chặn', () => {
  const g = new RepeatGuard()
  call(g, 'r1', 'a', { command: 'make' }, 'error'); call(g, 'r1', 'b', { command: 'make' }, 'error'); call(g, 'r1', 'c', { command: 'make' }, 'ok')
  call(g, 'r1', 'd', { command: 'make' }, 'error')
  expect(g.blocked('r1', 'shell', { command: 'make' })).toBe(false)
})

test('tham số khác nhau là khoá khác nhau; JSON khác thứ tự khoá vẫn là một khoá', () => {
  const g = new RepeatGuard()
  for (let i = 0; i < 3; i++) call(g, 'r1', `c${i}`, { a: 1, b: 2 }, 'error')
  expect(g.blocked('r1', 'shell', { b: 2, a: 1 })).toBe(true)
  expect(g.blocked('r1', 'shell', { a: 1, b: 3 })).toBe(false)
})

test('bị từ chối không tính lỗi; mỗi lượt đếm riêng; end xoá', () => {
  const g = new RepeatGuard()
  for (let i = 0; i < 5; i++) call(g, 'r1', `c${i}`, { command: 'rm x' }, 'denied')
  expect(g.blocked('r1', 'shell', { command: 'rm x' })).toBe(false)
  for (let i = 0; i < 3; i++) call(g, 'r1', `e${i}`, { command: 'ls' }, 'error')
  expect(g.blocked('r2', 'shell', { command: 'ls' })).toBe(false)
  g.end('r1')
  expect(g.blocked('r1', 'shell', { command: 'ls' })).toBe(false)
})

test('shellExitFailed: exit 0 không phải lỗi, exit khác 0 là lỗi, không có tiền tố thì không tính', () => {
  expect(shellExitFailed([{ type: 'text', text: 'exit 0 · 0.1s\n--- stdout ---\nok' }])).toBe(false)
  expect(shellExitFailed([{ type: 'text', text: 'exit 2 · 0.0s\n--- stderr ---\nls: lỗi' }])).toBe(true)
  expect(shellExitFailed('exit 127 · 0.0s')).toBe(true)
  expect(shellExitFailed([{ type: 'text', text: 'lệnh in ra exit 2 giữa dòng' }])).toBe(false)
  expect(shellExitFailed(undefined)).toBe(false)
})

test('exit N trong nội dung chỉ tính lỗi với shell: tool khác (read_file) không bị chặn, shell thì bị chặn', () => {
  const g = new RepeatGuard()
  const text = [{ type: 'text', text: 'exit 1 · 0.0s' }]
  for (let i = 0; i < 3; i++) {
    g.register('r1', `f${i}`, 'read_file', { path: '/a' }); g.result('r1', `f${i}`, 'ok', text)
    g.register('r1', `s${i}`, 'shell', { command: 'false' }); g.result('r1', `s${i}`, 'ok', text)
  }
  expect(g.blocked('r1', 'read_file', { path: '/a' })).toBe(false)
  expect(g.blocked('r1', 'shell', { command: 'false' })).toBe(true)
})
