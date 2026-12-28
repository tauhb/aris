import { execFile } from 'node:child_process'
import { readFile, readlink, realpath } from 'node:fs/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

/** Lệnh và thư mục làm việc của tiến trình; null nếu không đọc được (coi là không phải runner của mình). Linux đọc /proc vì image slim không có ps, lsof. */
async function inspect(pid: number): Promise<{ command: string; cwd: string } | null> {
  try {
    if (process.platform === 'linux') {
      const [command, cwd] = await Promise.all([readFile(`/proc/${pid}/cmdline`, 'utf8'), readlink(`/proc/${pid}/cwd`)])
      return { command: command.replaceAll('\0', ' ').trim(), cwd }
    }
    const { stdout: command } = await exec('ps', ['-o', 'command=', '-p', String(pid)])
    const { stdout } = await exec('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
    const cwd = stdout.split('\n').find((l) => l.startsWith('n'))?.slice(1)
    return cwd ? { command: command.trim(), cwd } : null
  } catch { return null }
}

/**
 * Runner của runtime cũ có thể còn sống sau khi runtime chết (nó tự thoát sau vài giây). Trước khi mở runner mới cho space,
 * chờ nó thoát rồi SIGKILL, để lệnh đang chạy dở của lượt cũ không chạy song song với lượt nối lại.
 * Chỉ giết khi pid còn sống VÀ lệnh chứa `--profile aris-runner` VÀ thư mục làm việc nằm trong thư mục runner của đúng space: pid bị tái dùng không bao giờ bị giết nhầm.
 * Trả true nếu đã giết.
 */
export async function reapOldRunner(o: { pid: number | null; dir: string; waitMs?: number; inspectProcess?: typeof inspect }): Promise<boolean> {
  const { pid } = o
  if (!pid || pid === process.pid || !alive(pid)) return false
  // Hệ điều hành trả thư mục thật; thư mục dữ liệu có thể đi qua symlink (/tmp trên macOS, ổ gắn ngoài).
  const dirs = [o.dir, await realpath(o.dir).catch(() => o.dir)]
  const isOurs = async () => {
    const info = await (o.inspectProcess ?? inspect)(pid)
    return !!info && info.command.includes('--profile aris-runner') && dirs.some((d) => info.cwd === d || info.cwd.startsWith(`${d}/`))
  }
  if (!(await isOurs())) return false
  const end = Date.now() + (o.waitMs ?? 5000)
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
  // Kiểm lại ngay trước khi giết: runner có thể đã thoát trong lúc chờ và pid được cấp cho tiến trình khác.
  if (!alive(pid) || !(await isOurs())) return false
  try { process.kill(pid, 'SIGKILL') } catch { return false }
  return true
}
