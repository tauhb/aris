import { describe, expect, it } from 'vitest'
import { linkFromArgv, parseDeepLink } from '../src/deeplink.ts'

describe('parseDeepLink', () => {
  it('mở trang', () => {
    expect(parseDeepLink('aris://app/abc')).toEqual({ kind: 'open', path: '/app/abc' })
    expect(parseDeepLink('aris://app/routines/r1?x=1')).toEqual({ kind: 'open', path: '/app/routines/r1?x=1' })
    expect(parseDeepLink('aris://admin/members')).toEqual({ kind: 'open', path: '/admin/members' })
  })
  it('đổi máy chủ', () => {
    expect(parseDeepLink('aris://ket-noi?may-chu=https%3A%2F%2Faris.congtya.vn')).toEqual({ kind: 'connect', origin: 'https://aris.congtya.vn' })
    expect(parseDeepLink('aris://ket-noi?may-chu=http%3A%2F%2Fevil.com')).toBeNull()
  })
  it.each(['aris://khac', 'https://aris.vn/app', 'aris://app/../etc', 'aris://app/%2e%2e/etc', 'aris://app/./x'])('%s -> null', (u) => expect(parseDeepLink(u)).toBeNull())
})

describe('linkFromArgv', () => {
  it('chỉ nhận link đứng sau --', () => {
    expect(linkFromArgv(['C:\\aris\\aris.exe', '--', 'aris://app/x'])).toBe('aris://app/x')
    expect(linkFromArgv(['aris.exe', '--allow-file-access-from-files', '--', 'aris://ket-noi?may-chu=a.vn'])).toBe('aris://ket-noi?may-chu=a.vn')
    expect(linkFromArgv(['aris.exe', 'aris://app/x'])).toBeNull()
    expect(linkFromArgv(['aris.exe', '--', '--inspect', 'https://a.vn'])).toBeNull()
    expect(linkFromArgv(['aris.exe'])).toBeNull()
  })
})

it('nhận cả aris://connect?server= lẫn dạng cũ aris://ket-noi?may-chu=', () => {
  const want = { kind: 'connect', origin: 'https://aris.example.com' }
  expect(parseDeepLink('aris://connect?server=https://aris.example.com')).toEqual(want)
  expect(parseDeepLink('aris://ket-noi?may-chu=https://aris.example.com')).toEqual(want)
})
