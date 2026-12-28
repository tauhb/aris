import { expect, test } from 'vitest'
import { ROOM_KINDS } from '@aris/contracts'
import { ROOM_PLATFORMS } from '@aris/db'
import { accountKeys, mentionText } from '../src/rooms/keys.ts'

test('mã tài khoản bot theo nền tảng; chữ nhắc tên khi chuyển lượt', () => {
  expect(accountKeys({ kind: 'telegram', externalRef: '@Tin_AnPhat_Bot' })).toEqual(['@tin_anphat_bot'])
  expect(accountKeys({ kind: 'slack', externalRef: 'T1:U0TIN' })).toEqual(['U0TIN'])
  expect(accountKeys({ kind: 'zalo_personal', externalRef: '900001' })).toEqual(['900001'])
  expect(accountKeys({ kind: 'lark', externalRef: 'cli_a1' })).toEqual(['cli_a1'])
  expect(accountKeys({ kind: 'telegram', externalRef: null })).toEqual([])
  expect(mentionText({ kind: 'telegram', externalRef: '@tin_anphat_bot' }, 'Tín')).toBe('@tin_anphat_bot')
  expect(mentionText({ kind: 'slack', externalRef: 'T1:U0TIN' }, 'Tín')).toBe('@Tín')
  expect(mentionText({ kind: 'zalo_personal', externalRef: '900001' }, 'Tín')).toBe('@Tín')
})

test('ROOM_KINDS (contracts) khớp ROOM_PLATFORMS (db)', () => {
  expect([...ROOM_PLATFORMS]).toEqual([...ROOM_KINDS])
})
