// pnpm eval [--area nc5] [--id nc5-two-bot-loop]
// Chạy bộ kịch bản model giả: test thuần của @aris/evals rồi test nạp kịch bản của runtime (cần Docker).
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
const filter = get('--id') ?? get('--area')
const run = (cmd, a) => { const r = spawnSync(cmd, a, { stdio: 'inherit', env: { ...process.env, ARIS_DOCKER_TESTS: '1' } }); if (r.status) process.exit(r.status) }
run('pnpm', ['--filter', '@aris/evals', 'test'])
run('pnpm', ['--filter', '@aris/runtime', 'exec', 'vitest', 'run', 'test/evals.test.ts', ...(filter ? ['-t', filter] : [])])
