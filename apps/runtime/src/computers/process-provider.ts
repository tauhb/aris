import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ComputerProvider, StartSpec } from './provider.ts'

/** CHỈ dùng cho test và dev: lệnh của bot chạy thẳng trên máy host, trong thư mục riêng của máy. */
export class ProcessProvider implements ComputerProvider {
  readonly name = 'process' as const
  private kids = new Map<string, ChildProcess>()
  constructor(private o: { dataDir: string; handBin: string | (() => string) }) {}

  homeOf(computerId: string) { return join(this.o.dataDir, 'computers', computerId, 'home') }
  pidOf(computerId: string) { return this.kids.get(computerId)?.pid }

  async start(s: StartSpec) {
    await this.stop(s.computerId)
    const home = this.homeOf(s.computerId)
    mkdirSync(home, { recursive: true })
    const bin = typeof this.o.handBin === 'function' ? this.o.handBin() : this.o.handBin
    const k = spawn(bin, [], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ARIS_HUB_URL: s.hubUrl, ARIS_MACHINE_ID: s.computerId, ARIS_MACHINE_TOKEN: s.token, ARIS_ROOT: home },
      stdio: 'ignore',
    })
    this.kids.set(s.computerId, k)
    k.once('exit', () => { if (this.kids.get(s.computerId) === k) this.kids.delete(s.computerId) })
  }

  async stop(computerId: string) {
    const k = this.kids.get(computerId)
    if (!k || k.exitCode !== null) return
    await new Promise<void>((r) => { k.once('exit', () => r()); k.kill('SIGTERM'); setTimeout(() => k.kill('SIGKILL'), 3000).unref() })
  }

  async setMemory() { /* tiến trình trên host: không giới hạn RAM */ }
  async currentImageId() { return null }
  async running() { return [...this.kids.keys()].map((computerId) => ({ computerId, imageId: null })) }

  async stopAll() { await Promise.all([...this.kids.keys()].map((id) => this.stop(id))) }

  async destroy(computerId: string) {
    await this.stop(computerId)
    rmSync(join(this.o.dataDir, 'computers', computerId), { recursive: true, force: true })
  }
}
