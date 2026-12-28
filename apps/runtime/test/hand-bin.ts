import { execFileSync } from 'node:child_process'
import { existsSync, statSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const DIR = resolve(import.meta.dirname, '../../../machines/hand')
const BIN = join(DIR, 'bin', 'aris-hand')

/** Build aris-hand khi chưa có hoặc mã Go mới hơn file chạy. */
export function handBin(): string {
  const newest = Math.max(...readdirSync(DIR).filter((f) => f.endsWith('.go') || f === 'go.mod').map((f) => statSync(join(DIR, f)).mtimeMs))
  if (!existsSync(BIN) || statSync(BIN).mtimeMs < newest) {
    execFileSync('go', ['build', '-o', BIN, '.'], { cwd: DIR, stdio: 'inherit' })
  }
  return BIN
}
