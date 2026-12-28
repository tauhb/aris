import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import type { EvalReport } from '@aris/evals'

/** Tuỳ chọn dòng lệnh chuẩn: `--report` ghi `EvalReport` (khác `--out`: chi tiết riêng của từng bài). Các bài trải vào `parseArgs.options` cạnh tuỳ chọn riêng. */
export const reportOption = { report: { type: 'string' } } as const

export function emitReport(path: string | undefined, r: Omit<EvalReport, 'startedAt' | 'commit'>): void {
  if (!path) return
  let commit: string | null = null
  try { commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() } catch { /* không có git */ }
  writeFileSync(path, JSON.stringify({ ...r, startedAt: new Date().toISOString(), commit } satisfies EvalReport, null, 2))
}
