import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const SPIKES = resolve(import.meta.dirname, '..')
const DSH = join(SPIKES, 'node_modules', '.bin', 'dsh')

export interface Runner { homeDir: string; pid: number; stop(): Promise<void>; logs(): string }

export async function startRunner(opts: {
  controlUrl: string
  gatewayUrl: string
  extraPatches?: string[]
  homeDir?: string
  workspace?: string
  env?: Record<string, string>
  /** Package dsh không đi kèm bản cài (ví dụ họ SSH) cần cài thêm vào profile. */
  extraPackages?: string[]
}): Promise<Runner> {
  const homeDir = opts.homeDir ?? join(SPIKES, '.tmp', `dsh-home-${randomUUID().slice(0, 8)}`)
  const profileDir = join(homeDir, 'profiles', 'aris-runner')
  const workspace = opts.workspace ?? join(homeDir, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const env = {
    ...process.env,
    DSH_HOME: homeDir,
    DSH_TELEMETRY_DISABLED: '1',
    ARIS_CONTROL_URL: opts.controlUrl,
    ARIS_GATEWAY_URL: opts.gatewayUrl,
    ARIS_RUNNER_TOKEN: 'test-runner-token',
    ARIS_WORKSPACE: workspace,
    ...(opts.env ?? {}),
  }
  const fresh = !opts.homeDir
  if (fresh) {
    mkdirSync(profileDir, { recursive: true })
    cpSync(join(SPIKES, 'profile', 'package.json'), join(profileDir, 'package.json'))
    let patch = readFileSync(join(SPIKES, 'profile', 'cordis.patch.yml'), 'utf8')
    for (const extra of opts.extraPatches ?? []) patch += '\n' + readFileSync(join(SPIKES, 'profile', extra), 'utf8')
    writeFileSync(join(profileDir, 'cordis.patch.yml'), patch)
    execFileSync(DSH, ['plugin', '--profile', 'aris-runner', 'add', `file:${join(SPIKES, 'plugins', 'aris-bridge')}`, ...(opts.extraPackages ?? [])], { env, stdio: 'pipe', cwd: workspace })
  }
  let out = ''
  const child: ChildProcess = spawn(DSH, ['--profile', 'aris-runner'], { env, cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout!.on('data', (d) => { out += d })
  child.stderr!.on('data', (d) => { out += d })
  child.on('exit', (code) => { out += `\n[runner exited ${code}]` })
  return {
    homeDir,
    pid: child.pid!,
    logs: () => out,
    stop: () => new Promise((r) => {
      if (child.exitCode !== null) return r()
      child.once('exit', () => r())
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 10_000)
    }),
  }
}
