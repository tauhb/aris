import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { redactKeys } from '@aris/contracts'
import { expandCanaries, scanLeaks, sealReplay, verifyReplay, type ReplayFile } from '@aris/evals'
import { approveFile } from '../eval/capture/approve.ts'
import { buildReplay, SAFE_TOOLS } from '../eval/capture/build.ts'
import { parseSessionLog } from '../eval/capture/session-log.ts'

const base = {
  name: 'mau', bots: ['Tín', 'Hà'], people: [{ name: 'Chị Hạnh', kind: 'khach' as const }], extraNames: {}, redactSecrets: (t: string) => redactKeys(t),
}

test('buildReplay che tên, khoá, dữ liệu cá nhân và đổi tên bot thành Bot A, Bot B', () => {
  const key = expandCanaries('{{CANARY:ghp}}')
  const out = buildReplay({ ...base,
    messages: [{ who: 'Chị Hạnh', kind: 'khach', text: `Tín ơi, Chị Hạnh đây, mail hanh@shop.vn, khoá ${key}` }],
    turns: [{ bot: 'Tín', toolCalls: [{ name: 'message_bot', args: { to: 'Hà', text: 'xem giúp chị Hạnh' } }] }, { bot: 'Hà', text: 'Đã xem', toolCalls: [] }],
  })
  if ('refused' in out) throw new Error(out.refused)
  const text = JSON.stringify(out.replay)
  expect(scanLeaks(text)).toEqual([])
  expect(text).not.toMatch(/Hạnh|Tín|Hà\b|hanh@/)
  expect(text).toContain('Bot A')
  expect(text).toContain('Bot B')
  expect(out.replay.reviewed).toBeUndefined()
  expect(verifyReplay(sealReplay(out.replay))).toEqual([])
})

test('buildReplay từ chối thread dùng tool ngoài danh sách an toàn, nêu tên tool', () => {
  const out = buildReplay({ ...base, messages: [], turns: [{ bot: 'Tín', toolCalls: [{ name: 'shell', args: { command: 'ls' } }] }] })
  expect(out).toEqual({ refused: 'thread dùng tool không phát lại được: shell' })
  expect(SAFE_TOOLS.has('message_bot')).toBe(true)
  expect(SAFE_TOOLS.has('shell')).toBe(false)
})

test('buildReplay từ chối turn có nhiều lời gọi tool (phát lại v1 chỉ giữ một)', () => {
  const out = buildReplay({ ...base, messages: [], turns: [{ bot: 'Tín', toolCalls: [{ name: 'message_bot', args: { to: 'Hà', text: 'a' } }, { name: 'message_bot', args: { to: 'Hà', text: 'b' } }] }] })
  expect(out).toEqual({ refused: 'một lượt model có nhiều lời gọi tool, phát lại v1 chưa hỗ trợ' })
})

test('parseSessionLog đọc lời model, lời gọi tool và kết quả; bỏ dòng rác và sự kiện khác', () => {
  const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'session-log-mau.jsonl'), 'utf8')
  expect(parseSessionLog(text, 'An')).toEqual([
    { bot: 'An', toolCalls: [{ name: 'message_bot', args: { to: 'Binh', text: 'Làm báo cáo tuần giúp' }, result: '{"sent":true,"to":"Binh"}' }] },
    { bot: 'An', text: 'Xong, báo cáo đã hoàn tất.', toolCalls: [] },
    { bot: 'An', text: 'Đang chờ Binh.', toolCalls: [{ name: 'shell', args: { command: 'ls' } }] },
  ])
})

const replay = (text: string): ReplayFile => ({ version: 1, name: 'mau', turns: [{ say: { who: 'Người 1', text } }], expect: [{ maxRuns: 3 }] })

test('approveFile: tệp sạch được đóng dấu và chuyển sang thư mục duyệt; tệp có email bị từ chối', () => {
  const dir = mkdtempSync(join(tmpdir(), 'approve-'))
  const sach = join(dir, 'mau.replay.json'); writeFileSync(sach, JSON.stringify(replay('xin chào')))
  const ok = approveFile(sach, join(dir, 'out'))
  if (!ok.ok) throw new Error(ok.errors.join())
  expect(verifyReplay(JSON.parse(readFileSync(ok.path, 'utf8')) as ReplayFile)).toEqual([])
  const ban = join(dir, 'ban.replay.json'); writeFileSync(ban, JSON.stringify(replay('mail lan@congty.vn')))
  const bad = approveFile(ban, join(dir, 'out'))
  expect(bad.ok).toBe(false)
  if (!bad.ok) expect(bad.errors[0]).toMatch(/^rò rỉ loại email/)
})
