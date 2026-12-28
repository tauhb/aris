import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'

const rssMb = (pid: number) => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()) / 1024
let gw: MockGateway, control: Control, runner: Runner
const metrics: Record<string, number> = {}
beforeAll(async () => { gw = await startMockGateway(); control = await startControl() })
afterAll(async () => {
  writeFileSync(join(import.meta.dirname, '..', '.tmp', 's6-metrics.json'), JSON.stringify(metrics, null, 2))
  await runner?.stop(); await control?.close(); await gw?.close()
})

test('S6: thời gian khởi động runner nguội', async () => {
  const t0 = performance.now()
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url })
  await control.waitFor((m) => m.type === 'hello')
  metrics.coldStartMs = Math.round(performance.now() - t0)
  metrics.rssIdleMb = Math.round(rssMb(runner.pid))
  expect(metrics.coldStartMs).toBeGreaterThan(0)
})

test('S6: RAM với 20 bot, mỗi bot 10 lượt', async () => {
  for (let b = 0; b < 20; b++) control.send({ type: 'session.ensure', botId: `b${b}`, model: 'mock-a' })
  await control.waitFor(() => control.messages.filter((m) => m.type === 'ensured').length >= 20)
  for (let turn = 0; turn < 10; turn++) {
    for (let b = 0; b < 20; b++) control.send({ type: 'session.prompt', botId: `b${b}`, runId: `t${turn}`, mode: 'followup', text: `lượt ${turn}` })
    await control.waitFor(() => control.messages.filter((m) => m.eventType === 'turn/end').length >= 20 * (turn + 1), 120_000)
  }
  metrics.rss20BotsMb = Math.round(rssMb(runner.pid))
  metrics.perBotMb = Math.round(((metrics.rss20BotsMb - metrics.rssIdleMb) / 20) * 10) / 10
})

test('S6: resume nguội 20 bot sau restart', async () => {
  const home = runner.homeDir
  await runner.stop()
  const startedAt = control.messages.length
  runner = await startRunner({ controlUrl: control.url, gatewayUrl: gw.url, homeDir: home })
  await control.waitFor((m) => m.type === 'hello' && control.messages.indexOf(m) >= startedAt)
  for (let b = 0; b < 20; b++) control.send({ type: 'session.ensure', botId: `b${b}`, model: 'mock-a' })
  await control.waitFor(() => control.messages.slice(startedAt).filter((m) => m.type === 'ensured' && m.resumed).length >= 20)
  const resumes = control.messages.slice(startedAt).filter((m) => m.type === 'ensured').map((m) => m.ms)
  metrics.resumeMsMax = Math.max(...resumes)
  metrics.resumeMsMedian = resumes.sort((a, b) => a - b)[10]
  expect(metrics.resumeMsMax).toBeLessThan(5000)
})
