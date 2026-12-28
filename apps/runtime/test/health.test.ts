import { expect, test, vi } from 'vitest'
import { healthCheck, type HealthProbes } from '../src/health.ts'

const ok = (): HealthProbes => ({ db: async () => {}, docker: async () => true, runner: async () => {} })
const fail = async () => { throw new Error('bí mật trong lỗi') }

test('đủ cả ba thì ok; mỗi mục lỗi ra đúng cờ, không kèm nội dung lỗi', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await healthCheck(ok())()).toEqual({ ok: true, db: true, docker: true, runner: true })
  expect(await healthCheck({ ...ok(), db: fail })()).toEqual({ ok: false, db: false, docker: true, runner: true })
  expect(await healthCheck({ ...ok(), docker: async () => false })()).toEqual({ ok: false, db: true, docker: false, runner: true })
  expect(await healthCheck({ ...ok(), runner: fail })()).toEqual({ ok: false, db: true, docker: true, runner: false })
  log.mockRestore()
})

test('mục treo không giữ câu trả lời quá hạn', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await healthCheck({ ...ok(), db: () => new Promise(() => {}) }, 20)()).toMatchObject({ ok: false, db: false })
  log.mockRestore()
})

test('không dùng Docker (provider process) thì docker là null và không làm hỏng ok', async () => {
  expect(await healthCheck({ ...ok(), docker: null })()).toEqual({ ok: true, db: true, docker: null, runner: true })
})

test('kiểm runner một lần là nhớ; lỗi thì lần sau thử lại', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const runner = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined)
  const check = healthCheck({ ...ok(), runner })
  expect((await check()).runner).toBe(false)
  expect((await check()).runner).toBe(true)
  await check()
  expect(runner).toHaveBeenCalledTimes(2)
  log.mockRestore()
})
