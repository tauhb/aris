// @vitest-environment node
import { expect, test } from 'vitest'
import config from '../vite.config.ts'

test('dev proxy chuyển WSS /hand của máy ngoài sang API, không nuốt đường khác', () => {
  const proxy = (config as { server: { proxy: Record<string, { ws?: boolean }> } }).server.proxy
  const key = Object.keys(proxy).find((k) => k.startsWith('^') && new RegExp(k).test('/hand'))
  expect(key).toBeTruthy()
  expect(proxy[key!]!.ws).toBe(true)
  expect(new RegExp(key!).test('/hand?x=1')).toBe(true)
  expect(new RegExp(key!).test('/handbook')).toBe(false)
})
