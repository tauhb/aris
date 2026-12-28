import { expect, test } from 'vitest'
import { defaultRamMb, RamBudget, ramFor } from '../src/computers/budget.ts'
import type { DockerApi } from '../src/computers/docker-api.ts'
import { DockerProvider } from '../src/computers/docker-provider.ts'

test('đủ chỗ thì cấp ngay', async () => { const b = new RamBudget({ totalMb: 1000, waitMs: 100, reclaim: async () => false }); await b.acquire('a', 768); expect(b.used()).toBe(768) })
test('thiếu chỗ thì thu hồi trước', async () => {
  let freed = false
  const b = new RamBudget({ totalMb: 1024, waitMs: 100, reclaim: async () => { if (freed) return false; freed = true; b.set('a', 256); return true } })
  b.set('a', 768); await b.acquire('b', 768); expect(freed).toBe(true)
})
test('thu hồi không được thì chờ rồi ném CAPACITY', async () => {
  const b = new RamBudget({ totalMb: 1000, waitMs: 150, reclaim: async () => false }); b.set('a', 768)
  await expect(b.acquire('b', 768)).rejects.toMatchObject({ code: 'CAPACITY' })
})
test('nhả chỗ thì người đang chờ được cấp', async () => {
  const b = new RamBudget({ totalMb: 1000, waitMs: 2000, reclaim: async () => false }); b.set('a', 768)
  const p = b.acquire('b', 768); setTimeout(() => b.drop('a'), 100); await p
})
test('ramFor có trần 2 GB', () => expect(ramFor(5)).toBe(2048))

test('ngân sách mặc định lấy RAM của Docker, không lấy RAM máy chạy runtime', async () => {
  // Colima/Docker Desktop: Docker chạy trong VM nhỏ hơn máy Mac; ngân sách phải theo VM.
  const api = { memTotal: async () => 6 * 1024 ** 3 } as unknown as DockerApi
  const p = new DockerProvider({ api, image: 'x' })
  expect(defaultRamMb(await p.hostMemory(), 16 * 1024 ** 3)).toBe(Math.floor(6 * 1024 * 0.6))
  const hong = new DockerProvider({ api: { memTotal: async () => { throw new Error('mất socket') } } as unknown as DockerApi, image: 'x' })
  expect(defaultRamMb(await hong.hostMemory(), 16 * 1024 ** 3)).toBe(Math.floor(16 * 1024 * 0.6))
})
