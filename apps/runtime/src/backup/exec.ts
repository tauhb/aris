// N1: nơi duy nhất gọi chương trình ngoài của dịch vụ sao lưu; test thay bằng bản giả.
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { finished } from 'node:stream/promises'

export interface ExecOptions { /** Đầu ra của lệnh cuối ghi vào tệp này. */ out?: string; env?: Record<string, string>; /** Mã thoát chấp nhận được (tar trả 1 khi tệp đổi trong lúc đọc). */ okCodes?: number[] }
/** Chạy một chuỗi lệnh nối bằng pipe (không qua shell). Trả stdout khi không ghi ra tệp. */
export type Exec = (pipeline: string[][], o?: ExecOptions) => Promise<string>

export const exec: Exec = async (pipeline, o = {}) => {
  const env = { ...process.env, ...o.env }
  const procs = pipeline.map(([cmd, ...args]) => spawn(cmd!, args, { env, stdio: ['pipe', 'pipe', 'pipe'] }))
  procs[0]!.stdin.end()
  for (let i = 1; i < procs.length; i++) {
    procs[i]!.stdin.on('error', () => {})
    procs[i - 1]!.stdout.pipe(procs[i]!.stdin)
  }
  // Bên nhận thoát thì ngắt đầu ra của bên gửi: không thì bên gửi kẹt mãi khi không còn ai đọc.
  for (let i = 1; i < procs.length; i++) procs[i]!.on('exit', () => procs[i - 1]!.stdout.destroy())
  const last = procs.at(-1)!
  let stdout = ''
  const file = o.out ? createWriteStream(o.out, { mode: 0o600 }) : null
  if (file) last.stdout.pipe(file)
  else last.stdout.on('data', (d: Buffer) => { stdout += d })
  const results = await Promise.all(procs.map((p, i) => new Promise<string | null>((resolve) => {
    let err = ''
    p.stderr.on('data', (d: Buffer) => { err = (err + d).slice(-2000) })
    p.on('error', (e) => resolve(`${pipeline[i]![0]}: ${e.message}`))
    p.on('close', (code) => resolve(code === 0 || (o.okCodes ?? []).includes(code ?? -1) ? null : `${pipeline[i]![0]} thoát mã ${code}: ${err.trim()}`))
  })))
  if (file) await finished(file)
  // Bên gửi bị ngắt cũng thành lỗi: nêu đủ, lỗi của bên nhận (nguyên nhân) đứng trước.
  const failed = results.filter(Boolean).reverse()
  if (failed.length) throw new Error(failed.join('; '))
  return stdout
}
