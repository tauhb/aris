import { describe, expect, test } from 'vitest'
import { API_KEY_RE, BotUpdate, encodeSse, levelAllows, PublicEvent, RunCreate, SseParser, TaskCreate } from '../src/public-api.ts'
import { KEY_PATTERNS } from '../src/key-prefixes.ts'

const KEY = `aris_k7Qm2xPa_${'A'.repeat(43)}`

describe('mức khoá', () => {
  test('read < run < manage', () => {
    expect(levelAllows('manage', 'run')).toBe(true)
    expect(levelAllows('run', 'run')).toBe(true)
    expect(levelAllows('read', 'run')).toBe(false)
  })
})

describe('dạng khoá', () => {
  test('khớp đúng dạng, che được trong đầu ra bot', () => {
    expect(API_KEY_RE.test(KEY)).toBe(true)
    expect(API_KEY_RE.test('aris_short_x')).toBe(false)
    const pat = KEY_PATTERNS.find((k) => k.name === 'aris')!
    expect(`khoá: ${KEY}.`.replace(pat.re, '[đã che]')).toBe('khoá: [đã che].')
  })
})

describe('thân yêu cầu', () => {
  test('RunCreate chặt, cắt khoảng trắng, giới hạn 20.000 ký tự', () => {
    expect(RunCreate.parse({ input: '  chào  ' })).toEqual({ input: 'chào' })
    expect(RunCreate.safeParse({ input: 'x', thua: 1 }).success).toBe(false)
    expect(RunCreate.safeParse({ input: 'x'.repeat(20_001) }).success).toBe(false)
  })
  test('BotUpdate không nhận fleetEnabled hay approvalMode', () => {
    expect(BotUpdate.safeParse({ fleetEnabled: true }).success).toBe(false)
    expect(BotUpdate.safeParse({ approvalMode: 'auto' }).success).toBe(false)
    expect(BotUpdate.safeParse({ instructions: 'Xưng em.' }).success).toBe(true)
  })
  test('TaskCreate theo giới hạn bộ nhớ: tiêu đề 500, ghi chú 2000', () => {
    expect(TaskCreate.safeParse({ botId: 'b', title: 'x'.repeat(500), note: 'y'.repeat(2000) }).success).toBe(true)
    expect(TaskCreate.safeParse({ botId: 'b', title: 'x'.repeat(501) }).success).toBe(false)
    expect(TaskCreate.safeParse({ botId: 'b', title: 'x', note: 'y'.repeat(2001) }).success).toBe(false)
  })
})

describe('SSE', () => {
  test('mã hoá rồi đọc lại, kể cả khi chữ bị cắt giữa chừng', () => {
    const a = encodeSse({ id: 7, event: 'message.delta', data: { runId: 'r1', text: 'Chào\nanh' } })
    const b = encodeSse({ event: 'run.completed', data: { runId: 'r1', output: 'Chào anh' } })
    const p = new SseParser()
    const raw = `${a}: ping\n\n${b}`
    const out = [...p.push(raw.slice(0, 20)), ...p.push(raw.slice(20))]
    expect(out).toEqual([
      { id: 7, event: 'message.delta', data: JSON.stringify({ runId: 'r1', text: 'Chào\nanh' }) },
      { id: null, event: 'run.completed', data: JSON.stringify({ runId: 'r1', output: 'Chào anh' }) },
    ])
    expect(PublicEvent.parse({ event: 'message.delta', data: JSON.parse(out[0]!.data) })).toBeTruthy()
  })
})
