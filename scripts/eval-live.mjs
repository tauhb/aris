// pnpm eval:live [--id nc5-repeated-failing-command]
// Chạy các kịch bản có `live` với model thật qua gateway thật. Cần ARIS_EVAL_LIVE_GATEWAY (URL /v1) và ARIS_EVAL_LIVE_MODEL;
// ARIS_EVAL_LIVE_KEY tuỳ chọn. Thiếu ARIS_EVAL_LIVE_GATEWAY thì test tự bỏ qua. Cần Docker như eval thường.
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const i = args.indexOf('--id')
const id = i >= 0 ? args[i + 1] : undefined
if (!process.env.ARIS_EVAL_LIVE_GATEWAY) console.warn('Chưa đặt ARIS_EVAL_LIVE_GATEWAY: bộ chạy thật sẽ bị bỏ qua (chạy khô).')
const r = spawnSync('pnpm', ['--filter', '@aris/runtime', 'exec', 'vitest', 'run', 'test/evals-live.test.ts', ...(id ? ['-t', id] : [])], { stdio: 'inherit', env: { ...process.env, ARIS_DOCKER_TESTS: '1' } })
process.exit(r.status ?? 1)
