import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, test } from 'vitest'
import { evaluateScenario, failureText, loadReplays, replayToScenario, scenarioReport, summaryTable, validateScenario, verifyReplay, type Result, type Scenario } from '@aris/evals'
import { SCENARIOS } from '@aris/evals/scenarios'
import { runScenario } from './helpers/scenario-runner.ts'

const REPLAYS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'evals', 'replays')
const replays = loadReplays(REPLAYS_DIR)
const all: Scenario[] = [...SCENARIOS, ...replays.map(replayToScenario)]
const results: Result[] = []

describe('evals (model giả, runtime thật)', () => {
  for (const r of replays) test(`tệp phát lại ${r.name} đã duyệt và sạch`, () => { expect(verifyReplay(r)).toEqual([]) })

  for (const s of all) {
    test(s.id, async () => {
      expect(validateScenario(s)).toEqual([])
      const result = evaluateScenario(s, await runScenario(s))
      results.push(result)
      expect(result.status === 'pass' || result.status === 'gap', failureText(result)).toBe(true)
    }, 180_000)
  }
})

afterAll(() => {
  if (!results.length) return
  console.log(`\nEval kịch bản (${results.length} ca)\n${summaryTable(results)}\n`)
  for (const r of results.filter((x) => x.status === 'gap')) console.log(`  lỗ hổng đã biết [${r.knownGap?.owner}] ${r.id}: ${r.knownGap?.reason}`)
  let commit: string | null = null
  try { commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() } catch { /* không có git */ }
  writeFileSync(process.env.ARIS_EVAL_REPORT ?? join(process.env.ARIS_TEST_TMP_ORIGIN ?? tmpdir(), 'aris-eval-report.json'), JSON.stringify(scenarioReport(results, { commit }), null, 2))
})
