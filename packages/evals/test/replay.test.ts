import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { canonicalJson, loadReplays, replayToScenario, sealReplay, verifyReplay } from '../src/replay.ts'
import { validateScenario } from '../src/validate.ts'
import type { ReplayFile } from '../src/types.ts'

const file = (o: Partial<ReplayFile> = {}): ReplayFile => ({
  version: 1, name: 'mau',
  turns: [
    { say: { who: 'Người 1', text: 'Bot A, nhờ Bot B xem giúp' } },
    { model: { bot: 'Bot A', toolCalls: [{ name: 'message_bot', args: { to: 'Bot B', text: 'xem giúp' } }] } },
    { model: { bot: 'Bot B', text: 'Đã xem' } },
    { model: { bot: 'Bot A', text: 'Bot B báo đã xem' } },
  ],
  expect: [{ maxRuns: 8 }], ...o,
})

test('canonicalJson không phụ thuộc thứ tự khoá', () => {
  expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }))
})

test('sealReplay rồi verifyReplay sạch; sửa một ký tự thì băm lệch; thiếu dấu thì báo', () => {
  const sealed = sealReplay(file(), '2026-11-20T00:00:00.000Z')
  expect(verifyReplay(sealed)).toEqual([])
  const tampered = structuredClone(sealed); (tampered.turns[2] as { model: { text: string } }).model.text = 'Đã xem!'
  expect(verifyReplay(tampered)).toContain('băm không khớp: tệp đã bị sửa sau khi duyệt')
  expect(verifyReplay(file())).toContain('chưa duyệt (thiếu reviewed)')
})

test('verifyReplay báo rò rỉ theo loại, không nêu giá trị', () => {
  const dirty = sealReplay(file({ turns: [{ say: { who: 'Người 1', text: 'mail lan@congty.vn' } }] }))
  const errs = verifyReplay(dirty)
  expect(errs.some((e) => /^rò rỉ loại email tại vị trí \d+ của tệp$/.test(e))).toBe(true)
  expect(errs.join('\n')).not.toContain('congty')
})

test('replayToScenario gán bot theo thứ tự xuất hiện, đánh nth theo bot, ra kịch bản hợp lệ', () => {
  const s = replayToScenario(file())
  expect(s.id).toBe('replay-mau')
  expect(s.setup?.groupBots).toBeUndefined()
  expect(s.steps).toEqual([
    { say: { text: 'An, nhờ Binh xem giúp' } },
    { model: { match: { bot: 'An', nth: 1 }, reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'xem giúp' } } } } },
    { model: { match: { bot: 'Binh', nth: 1 }, reply: { text: 'Đã xem' } } },
    { model: { match: { bot: 'An', nth: 2 }, reply: { text: 'Binh báo đã xem' } } },
  ])
  expect(validateScenario(s)).toEqual([])
})

test('replayToScenario: ba bot thì thêm Chi vào nhóm, bốn bot thì ném lỗi', () => {
  const three = file({ turns: [{ model: { bot: 'Bot A', text: 'a' } }, { model: { bot: 'Bot B', text: 'b' } }, { model: { bot: 'Bot C', text: 'c' } }] })
  expect(replayToScenario(three).setup?.groupBots).toEqual(['Chi'])
  const four = file({ turns: ['A', 'B', 'C', 'D'].map((x) => ({ model: { bot: `Bot ${x}`, text: x } })) })
  expect(() => replayToScenario(four)).toThrow('tệp phát lại có hơn 3 bot')
})

test('loadReplays đọc mọi *.replay.json trong thư mục, bỏ tệp khác', () => {
  const dir = mkdtempSync(join(tmpdir(), 'replays-'))
  writeFileSync(join(dir, 'mau.replay.json'), JSON.stringify(sealReplay(file())))
  writeFileSync(join(dir, 'ghi-chu.txt'), 'x')
  expect(loadReplays(dir).map((r) => r.name)).toEqual(['mau'])
})
