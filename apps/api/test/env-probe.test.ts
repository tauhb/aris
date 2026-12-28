import { expect, test } from 'vitest'
import { channelsInternalUrl, defaultOrgBudget, probePerMinute } from '../src/env.ts'

test('ARIS_MCP_PROBE_PER_MINUTE: thiếu, sai dạng, ≤ 0 thì 10; số dương thì dùng', () => {
  for (const raw of [undefined, '', '  ', 'abc', 'NaN', '0', '-5', 'Infinity', '0.4']) expect(probePerMinute(raw)).toBe(10)
  expect(probePerMinute('3')).toBe(3)
  expect(probePerMinute('25')).toBe(25)
  expect(probePerMinute('7.9')).toBe(7)
})

test('ARIS_CHANNELS_INTERNAL_URL mặc định trỏ listener nội bộ của channels (PORT + 1)', () => {
  // apps/channels: PORT mặc định 3340, cổng nội bộ PORT + 1 (apps/channels/src/env.ts). Cổng công khai 3340 không có route nội bộ.
  expect(channelsInternalUrl({})).toBe('http://127.0.0.1:3341')
  expect(channelsInternalUrl({ ARIS_CHANNELS_INTERNAL_URL: 'http://127.0.0.1:9000/' })).toBe('http://127.0.0.1:9000')
})

test('hạn chờ gọi apps/channels: nối và nối lại 60 giây (hai lần gọi Telegram 20 giây), phần khác 45 giây', async () => {
  const { channelsTimeoutMs } = await import('../src/channels/client.ts')
  expect(channelsTimeoutMs('/internal/telegram/connect')).toBe(60_000)
  expect(channelsTimeoutMs('/internal/channels/reconnect')).toBe(60_000)
  expect(channelsTimeoutMs('/internal/channels/remove')).toBe(45_000)
})

test('ARIS_DEFAULT_ORG_BUDGET_USD: thiếu hay rỗng thì không đặt trần (đổi theo anh 25/11/2026); số dương thì dùng; sai thì báo lỗi', () => {
  expect(defaultOrgBudget(undefined)).toBeNull()
  expect(defaultOrgBudget('')).toBeNull()
  expect(defaultOrgBudget('  ')).toBeNull()
  expect(defaultOrgBudget('100')).toBe(100)
  for (const raw of ['abc', '0', '-5']) expect(() => defaultOrgBudget(raw)).toThrow(/số dương/)
})
