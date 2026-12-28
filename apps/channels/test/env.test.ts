import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { loadChannelsEnv } from '../src/env.ts'

const base = { DATABASE_URL: 'postgres://x', ARIS_MASTER_KEY: randomBytes(32).toString('base64'), ARIS_CHANNELS_PUBLIC_URL: 'https://x.example/', ARIS_INTERNAL_SECRET: 'a'.repeat(32) }

test('secret nội bộ ít nhất 32 ký tự (stack sinh 32 ký tự hex); cổng nội bộ mặc định cổng + 1', () => {
  expect(() => loadChannelsEnv({ ...base, ARIS_INTERNAL_SECRET: 'ngan' })).toThrow('ít nhất 32 ký tự')
  const e = loadChannelsEnv({ ...base, PORT: '3341' })
  expect([e.port, e.internalPort, e.publicUrl]).toEqual([3341, 3342, 'https://x.example'])
  expect(loadChannelsEnv({ ...base, ARIS_CHANNELS_INTERNAL_PORT: '4000' }).internalPort).toBe(4000)
})

test('Zalo: cổng Zalo giả chỉ khi có ARIS_ZALO_FAKE_PORT cùng ARIS_E2E=1; trần kênh mỗi tiến trình mặc định 50', () => {
  expect(loadChannelsEnv({ ...base, ARIS_E2E: '1', ARIS_ZALO_FAKE_PORT: '3449' }).zaloFakePort).toBe(3449)
  expect(() => loadChannelsEnv({ ...base, ARIS_ZALO_FAKE_PORT: '3449' })).toThrow('ARIS_E2E=1')
  expect(() => loadChannelsEnv({ ...base, ARIS_E2E: '1', ARIS_ZALO_FAKE_PORT: '34x' })).toThrow('cổng hợp lệ')
  expect(loadChannelsEnv(base).zaloFakePort).toBeUndefined()
  expect(loadChannelsEnv(base).zaloMaxPerProcess).toBe(50)
  expect(loadChannelsEnv({ ...base, ARIS_ZALO_MAX_PER_PROCESS: '2' }).zaloMaxPerProcess).toBe(2)
  expect(() => loadChannelsEnv({ ...base, ARIS_ZALO_MAX_PER_PROCESS: 'nhieu' })).toThrow('số nguyên dương')
})

test('Slack/Lark: trần kênh socket mỗi tiến trình mặc định 200, giá trị sai thì ném lỗi', () => {
  expect(loadChannelsEnv(base).socketMaxPerProcess).toBe(200)
  expect(loadChannelsEnv({ ...base, ARIS_SOCKET_MAX_PER_PROCESS: '3' }).socketMaxPerProcess).toBe(3)
  expect(() => loadChannelsEnv({ ...base, ARIS_SOCKET_MAX_PER_PROCESS: '0' })).toThrow('số nguyên dương')
  expect(() => loadChannelsEnv({ ...base, ARIS_SOCKET_MAX_PER_PROCESS: 'nhieu' })).toThrow('số nguyên dương')
})

test('6E2: app Meta/Zalo chỉ bật khi đủ bộ biến; thiếu một biến coi như chưa cấu hình', () => {
  expect(loadChannelsEnv(base)).toMatchObject({ meta: undefined, zaloOa: undefined })
  const e = loadChannelsEnv({ ...base, ARIS_META_APP_ID: '1', ARIS_META_APP_SECRET: 's', ARIS_META_VERIFY_TOKEN: 'v', ARIS_ZALO_APP_ID: '2', ARIS_ZALO_APP_SECRET: 'z' })
  expect(e.meta).toEqual({ appId: '1', appSecret: 's', verifyToken: 'v', graphUrl: 'https://graph.facebook.com/v21.0', dialogUrl: 'https://www.facebook.com/v21.0/dialog/oauth' })
  expect(e.zaloOa).toEqual({ appId: '2', appSecret: 'z', oauthUrl: 'https://oauth.zaloapp.com/v4', apiUrl: 'https://openapi.zalo.me' })
  expect(loadChannelsEnv({ ...base, ARIS_META_APP_ID: '1', ARIS_META_APP_SECRET: 's' }).meta).toBeUndefined()
})

test('ARIS_MAIL_ALLOW_PRIVATE bị bỏ qua ở production', () => {
  expect(loadChannelsEnv({ ...base, ARIS_MAIL_ALLOW_PRIVATE: '1' }).mailAllowPrivate).toBe(true)
  expect(loadChannelsEnv({ ...base, ARIS_MAIL_ALLOW_PRIVATE: '1', NODE_ENV: 'production' }).mailAllowPrivate).toBe(false)
  expect(loadChannelsEnv(base).mailAllowPrivate).toBe(false)
})
