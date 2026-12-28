import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { DSH_BIN } from './paths.ts'
import { killUserProcesses, type RunnerUser } from './runner-user.ts'

export interface RunnerProcess { pid: number; stop(): Promise<void>; logs(): string; onExit(cb: (code: number | null) => void): void }

/**
 * Các biến DUY NHẤT tiến trình runner dsh (chạy mã của bot) nhận được; biến khác mặc định không xuống, kể cả bí mật thêm sau này.
 * PATH: tìm node và trình cách ly (bwrap, sandbox-exec). TMPDIR: thư mục tạm của dsh. Còn lại do supervisor và spawnRunner đặt.
 */
const RUNNER_ENV = ['PATH', 'TMPDIR', 'HOME', 'DSH_HOME', 'DSH_TELEMETRY_DISABLED', 'ARIS_RUNTIME_URL', 'ARIS_RUNNER_TOKEN', 'ARIS_SCOPE_ID', 'ARIS_GATEWAY_URL', 'ARIS_WORKSPACE']

/** Env tiến trình runner: phần riêng đè lên env tiến trình runtime, rồi chỉ giữ biến trong RUNNER_ENV. */
export function runnerEnv(base: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  const all: NodeJS.ProcessEnv = { ...base, ...extra }
  return Object.fromEntries(RUNNER_ENV.flatMap((k) => (all[k] === undefined ? [] : [[k, all[k]]])))
}

/** Chạy được dsh bằng người dùng của runner không (cho /health). Uid ngay dưới dải cấp cho space, không sở hữu gì. */
export async function checkRunner(uidBase?: number): Promise<void> {
  const user = uidBase === undefined ? {} : { uid: uidBase - 1, gid: uidBase - 1 }
  await promisify(execFile)(DSH_BIN, ['--version'], { ...user, cwd: '/', timeout: 10_000, env: { PATH: process.env.PATH, HOME: '/tmp', DSH_TELEMETRY_DISABLED: '1' } })
}

/** `user`: chạy runner bằng uid riêng (kernel bỏ hết nhóm phụ và capability). `tmp`: thư mục tạm riêng của space, vì dsh nạp addon native từ bộ đệm trong TMPDIR. */
export function spawnRunner(o: { dshHome: string; home: string; workspace: string; tmp?: string; user?: RunnerUser; env: Record<string, string> }): RunnerProcess {
  let out = ''
  const child: ChildProcess = spawn(DSH_BIN, ['--profile', 'aris-runner'], {
    cwd: o.workspace, stdio: ['ignore', 'pipe', 'pipe'], ...o.user,
    env: runnerEnv(process.env, { ...o.env, DSH_HOME: o.dshHome, HOME: o.home, DSH_TELEMETRY_DISABLED: '1', ARIS_WORKSPACE: o.workspace, ...(o.tmp ? { TMPDIR: o.tmp } : {}) }),
  })
  // Không mở được (hết tiến trình, thiếu dsh): báo cho nơi gọi; sự kiện 'error' đến sau không ai nghe sẽ làm sập runtime.
  child.on('error', (e) => { out = (out + e.message).slice(-20_000) })
  if (child.pid === undefined) throw new Error('không mở được tiến trình runner')
  // Đăng ký trước mọi người nghe khác: lượt dọn đã xếp hàng trước khi supervisor mở runner mới.
  const { user } = o
  if (user) child.once('exit', () => { void killUserProcesses(user) })
  child.stdout!.on('data', (d) => { out = (out + d).slice(-20_000) })
  child.stderr!.on('data', (d) => { out = (out + d).slice(-20_000) })
  return {
    pid: child.pid,
    logs: () => out,
    onExit: (cb) => { child.once('exit', cb) },
    stop: () => new Promise((resolve) => {
      // Chết vì tín hiệu (SIGKILL, OOM) thì exitCode là null, chỉ có signalCode.
      if (child.exitCode !== null || child.signalCode !== null) return resolve()
      child.once('exit', () => resolve())
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref()
    }),
  }
}
