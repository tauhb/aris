import { afterAll, beforeAll, expect, test } from 'vitest'
import { replayToScenario, scanLeaks, verifyReplay, sealReplay, evaluateScenario } from '@aris/evals'
import { captureThread } from '../eval/capture/capture.ts'
import { startGroupHarness } from './helpers/group-harness.ts'
import { runScenario } from './helpers/scenario-runner.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness() }, 120_000)
afterAll(async () => { await h?.close() })

test('xuất một thread nhóm thật: che tên bot và người, quét sạch, phát lại lại chạy được', async () => {
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('nhờ Binh'), reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'xem giúp tôi, mail lan@congty.vn' } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('xem giúp tôi'), reply: { text: 'Đã xem xong' } })
  await h.wakeUser('An, nhờ Binh xem báo cáo', ['b1'])
  await h.until(async () => (await h.msgs(h.threadId)).filter((m) => m.role === 'bot').length >= 2, 60_000)
  await new Promise((r) => setTimeout(r, 2000))

  const out = await captureThread({ db: h.db, master: h.master, dataDir: h.dataDir, threadId: h.threadId, name: 'thu-nhom' })
  if ('refused' in out) throw new Error(out.refused)
  const text = JSON.stringify(out.replay)
  expect(scanLeaks(text)).toEqual([])
  expect(text).not.toMatch(/\b(An|Binh)\b|lan@congty/)
  expect(text).toContain('Bot A')
  expect(out.replay.turns.some((t) => 'model' in t && t.model.toolCalls?.[0]?.name === 'message_bot')).toBe(true)

  const sealed = sealReplay(out.replay)
  expect(verifyReplay(sealed)).toEqual([])
  const result = evaluateScenario(replayToScenario(sealed), await runScenario(replayToScenario(sealed)))
  expect(result.status, result.failures.map((f) => f.detail).join('; ')).toBe('pass')
}, 240_000)
