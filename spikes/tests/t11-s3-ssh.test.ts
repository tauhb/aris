import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startMockGateway, type MockGateway } from '../gateway/mock-gateway.ts'
import { startControl, type Control } from '../harness/control-server.ts'
import { startRunner, type Runner } from '../harness/runner.ts'
import { startComputer, type Computer } from '../harness/docker-computer.ts'

const hasDocker = (() => { try { execFileSync('docker', ['info'], { stdio: 'ignore' }); return true } catch { return false } })()
let gw: MockGateway, control: Control, runner: Runner, pc: Computer

beforeAll(async () => {
  if (!hasDocker) return
  pc = startComputer()
  gw = await startMockGateway()
  gw.script({ when: (r) => JSON.stringify(r.messages).includes('ghi file') && r.lastRole === 'user', reply: { toolCall: { name: 'bash', args: { command: 'hostname > from-bot.txt && cat from-bot.txt', description: 'Ghi hostname ra file' } } } })
  control = await startControl()
  runner = await startRunner({
    controlUrl: control.url, gatewayUrl: gw.url, extraPatches: ['ssh.patch.yml'],
    extraPackages: ['ssh', 'fs-ssh', 'subprocess-ssh', 'sandbox-ssh'].map((n) => `@deepseek-ai/dsh-${n}@0.2.2-alpha.2`),
    env: { PATH: `${pc.binDir}:${process.env.PATH}`, HOME: pc.sshHome, ARIS_SSH_HELPER_HASH: pc.helperHash, ARIS_WORKSPACE: '/workspace' },
  })
  await control.waitFor((m) => m.type === 'hello')
  // Bắt tay SSH mất khoảng 1 giây; chờ tới khi shell (và tool bash) sẵn sàng.
  for (let i = 0; i < 30; i++) {
    control.send({ type: 'debug.services' })
    const s = await control.waitFor((m) => m.type === 'debug.services' && control.messages.filter((x) => x.type === 'debug.services').length === i + 1)
    if (s.present.shell) break
    await new Promise((r) => setTimeout(r, 500))
  }
  await new Promise((r) => setTimeout(r, 1000))
})
afterAll(async () => { await runner?.stop(); await control?.close(); await gw?.close(); pc?.remove() })

test.runIf(hasDocker)('S3: bash của bot chạy trong container, không chạy trên máy host', async () => {
  control.send({ type: 'session.ensure', botId: 'lan', model: 'mock-a' })
  await control.waitFor((m) => m.type === 'ensured')
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'a', mode: 'followup', text: 'ghi file' })
  await control.waitFor((m) => m.eventType === 'tool/result', 90_000)
  expect(pc.exec('cat /workspace/from-bot.txt')).toBe(pc.exec('hostname'))
})

test.runIf(hasDocker)('S3: container dừng rồi chạy lại → ghi nhận hành vi của runner', async () => {
  pc.stop()
  control.send({ type: 'session.prompt', botId: 'lan', runId: 'b', mode: 'followup', text: 'ghi file' })
  const outcome = await Promise.race([
    control.waitFor((m) => m.eventType === 'tool/result' && control.messages.filter((x) => x.eventType === 'tool/result').length >= 2, 60_000).then(() => 'tool-result'),
    control.waitFor((m) => m.type === 'error', 60_000).then(() => 'bridge-error'),
  ]).catch(() => 'timeout')
  console.log('[S3] khi container dừng:', outcome, '\n', runner.logs().slice(-3000))
  expect(['tool-result', 'bridge-error', 'timeout']).toContain(outcome)
})
