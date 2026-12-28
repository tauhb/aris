// Mỗi space một người dùng hệ thống cho runner (N1): trình cách ly trong container (Landlock) không chặn đọc, nên chung uid thì bot của space này đọc được dữ liệu space kia.
// Chủ của thư mục runners/<space> chính là bản ghi uid của space, không cần bảng.
import { execFile } from 'node:child_process'
import { chownSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface RunnerUser { uid: number; gid: number }

const MIN_UID_BASE = 100_000

/** Uid đầu tiên cấp cho runner (ARIS_RUNNER_UID_BASE). undefined: runner chạy cùng người dùng với runtime (dev, test). */
export function runnerUidBase(src: Record<string, string | undefined>, selfUid = process.getuid?.()): number | undefined {
  const raw = src.ARIS_RUNNER_UID_BASE
  if (!raw) {
    if (selfUid === 0) throw new Error('runtime đang chạy bằng root mà thiếu ARIS_RUNNER_UID_BASE: runner sẽ chạy bằng root')
    return undefined
  }
  const base = Number(raw)
  if (!Number.isInteger(base) || base < MIN_UID_BASE) throw new Error(`ARIS_RUNNER_UID_BASE phải là số nguyên từ ${MIN_UID_BASE}`)
  if (selfUid !== 0) throw new Error('ARIS_RUNNER_UID_BASE chỉ dùng được khi runtime chạy bằng root (để đổi uid cho runner)')
  return base
}

export const nextRunnerUid = (used: number[], base: number) => Math.max(base - 1, ...used.filter((u) => u >= base)) + 1

/** Tạo thư mục runner của space; có base thì cấp uid riêng cho space chưa có. Chạy đồng bộ nên hai space mở cùng lúc không lấy trùng uid. */
export function claimRunnerRoot(root: string, base?: number): void {
  const parent = dirname(root)
  if (base === undefined) return void mkdirSync(root, { recursive: true })
  // 0711: runner đi qua được tới thư mục của mình nhưng không liệt kê được space khác.
  mkdirSync(parent, { recursive: true, mode: 0o711 })
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (lstatSync(root).uid >= base) return
  const uid = nextRunnerUid(readdirSync(parent).map((n) => lstatSync(join(parent, n)).uid), base)
  // chown sau cùng: runtime không có CAP_FOWNER nên không chmod được thư mục đã thuộc người khác.
  chownSync(root, uid, uid)
}

/** Người dùng chạy runner là chủ thư mục runner; undefined khi trùng người chạy runtime hoặc thư mục chưa có. */
export function runnerUserOf(root: string, selfUid = process.getuid?.()): RunnerUser | undefined {
  const st = lstatSync(root, { throwIfNoEntry: false })
  return !st || st.uid === selfUid ? undefined : { uid: st.uid, gid: st.gid }
}

const sweeps = new Map<number, Promise<void>>()

/**
 * Giết mọi tiến trình còn lại của uid space: lệnh bot tách khỏi runner vẫn sống sau khi runner tắt.
 * Xếp hàng theo uid, nên runner mới (chờ lượt dọn của nó) không bị lượt dọn cũ giết nhầm.
 */
export function killUserProcesses(user: RunnerUser): Promise<void> {
  // kill(-1) giết mọi tiến trình người gọi được phép giết: tuyệt đối không chạy bằng root hay bằng chính runtime.
  if (user.uid === 0 || user.uid === process.getuid?.()) throw new Error('không dọn tiến trình bằng uid của runtime')
  const run = () => new Promise<void>((resolve) => {
    execFile(process.execPath, ['-e', "process.kill(-1,'SIGKILL')"], { uid: user.uid, gid: user.gid, cwd: '/', env: {}, timeout: 10_000, killSignal: 'SIGKILL' }, () => resolve())
  })
  const next = (sweeps.get(user.uid) ?? Promise.resolve()).then(run)
  sweeps.set(user.uid, next)
  return next
}
