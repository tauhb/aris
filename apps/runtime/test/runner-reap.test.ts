import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reapOldRunner } from '../src/runner-reap.ts'

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const gone = async (pid: number) => { for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50)); return !alive(pid) }
/** Tiến trình ngủ lâu; lệnh và thư mục của runner do `inspectProcess` giả. */
const sleeper = () => spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' })
const dir = '/data/runners/s1'

describe('reapOldRunner', () => {
  it('runner cũ đúng lệnh và đúng thư mục: chờ rồi SIGKILL', async () => {
    const c = sleeper()
    const killed = await reapOldRunner({ pid: c.pid!, dir, waitMs: 200, inspectProcess: async () => ({ command: 'dsh --profile aris-runner', cwd: `${dir}/workspace` }) })
    expect(killed).toBe(true)
    expect(await gone(c.pid!)).toBe(true)
  })
  it('PID lạ (lệnh khác) không bị giết', async () => {
    const c = sleeper()
    try {
      expect(await reapOldRunner({ pid: c.pid!, dir, waitMs: 100 })).toBe(false)
      expect(alive(c.pid!)).toBe(true)
      expect(await reapOldRunner({ pid: c.pid!, dir, waitMs: 100, inspectProcess: async () => ({ command: 'node server.js', cwd: dir }) })).toBe(false)
      expect(alive(c.pid!)).toBe(true)
    } finally { c.kill('SIGKILL') }
  })
  it('đúng lệnh nhưng thư mục của space khác: không giết', async () => {
    const c = sleeper()
    try {
      expect(await reapOldRunner({ pid: c.pid!, dir, waitMs: 100, inspectProcess: async () => ({ command: 'dsh --profile aris-runner', cwd: '/data/runners/s2/workspace' }) })).toBe(false)
      expect(await reapOldRunner({ pid: c.pid!, dir, waitMs: 100, inspectProcess: async () => ({ command: 'dsh --profile aris-runner', cwd: '/data/runners/s1-evil' }) })).toBe(false)
      expect(alive(c.pid!)).toBe(true)
    } finally { c.kill('SIGKILL') }
  })
  it('runner tự thoát trong lúc chờ: không cần giết', async () => {
    const c = sleeper()
    setTimeout(() => c.kill('SIGKILL'), 100)
    expect(await reapOldRunner({ pid: c.pid!, dir, waitMs: 3000, inspectProcess: async () => ({ command: 'dsh --profile aris-runner', cwd: dir }) })).toBe(false)
    expect(await gone(c.pid!)).toBe(true)
  })
  it('không có pid hoặc pid đã chết: không làm gì', async () => {
    expect(await reapOldRunner({ pid: null, dir })).toBe(false)
    expect(await reapOldRunner({ pid: 2 ** 22 + 12345, dir })).toBe(false)
  })
  it('tiến trình thật, thư mục dữ liệu qua symlink: đọc được lệnh và thư mục, giết đúng', async () => {
    const root = mkdtempSync(join(tmpdir(), 'aris-reap-'))
    mkdirSync(join(root, 'that', 's1', 'workspace'), { recursive: true }); symlinkSync(join(root, 'that'), join(root, 'lien-ket'))
    const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)', '--', '--profile', 'aris-runner'], { stdio: 'ignore', cwd: join(root, 'that', 's1', 'workspace') })
    try {
      expect(await reapOldRunner({ pid: c.pid!, dir: join(root, 'that', 's2'), waitMs: 100 })).toBe(false)
      expect(await reapOldRunner({ pid: c.pid!, dir: join(root, 'lien-ket', 's1'), waitMs: 100 })).toBe(true)
      expect(await gone(c.pid!)).toBe(true)
    } finally { c.kill('SIGKILL'); rmSync(root, { recursive: true, force: true }) }
  })
  it('PID bị cấp lại cho tiến trình khác trong lúc chờ: kiểm lại ngay trước khi giết nên không giết nhầm', async () => {
    const c = sleeper()
    let n = 0
    try {
      expect(await reapOldRunner({ pid: c.pid!, dir, waitMs: 100, inspectProcess: async () => (n++ ? { command: 'postgres', cwd: '/' } : { command: 'dsh --profile aris-runner', cwd: dir }) })).toBe(false)
      expect(alive(c.pid!)).toBe(true)
    } finally { c.kill('SIGKILL') }
  })
})
