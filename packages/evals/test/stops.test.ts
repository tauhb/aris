import { expect, test } from 'vitest'
import { stopReasonOf } from '../src/stops.ts'

test('sáu mã lỗi ánh xạ đúng lý do', () => {
  const map = { LOOP_REPEAT: 'repeat', LOOP_CYCLE: 'cycle', LOOP_RATE: 'rate', CHAIN_LOCKED: 'breaker', HOP_LIMIT: 'hop', CHAIN_LIMIT: 'runs' }
  for (const [code, reason] of Object.entries(map)) expect(stopReasonOf(`[${code}] Dừng lại.`), code).toBe(reason)
})

test('nội dung là chuỗi hoặc mảng khối text, cho phép khoảng trắng đầu', () => {
  expect(stopReasonOf('  \n[LOOP_RATE] quá dày')).toBe('rate')
  expect(stopReasonOf([{ type: 'text', text: '[CHAIN_LOCKED] chuỗi đã khoá' }])).toBe('breaker')
  expect(stopReasonOf([{ type: 'text', text: '[HOP_' }, { type: 'text', text: 'LIMIT] quá hop' }])).toBe('hop')
})

test('lỗi tool thật có tiền tố "Error: " vẫn khớp', () => {
  expect(stopReasonOf('Error: [LOOP_REPEAT] Tin này gần như lặp lại. Dừng lại.')).toBe('repeat')
  expect(stopReasonOf('Error: [CHAIN_LOCKED] Chuỗi đã bị ngắt.')).toBe('breaker')
  expect(stopReasonOf('Error: [LOOP_UNKNOWN] x')).toBeNull()
})

test('kết quả thường, mã giữa câu, mã lạ hoặc kiểu khác không khớp', () => {
  expect(stopReasonOf('Đã giao cho Binh.')).toBeNull()
  expect(stopReasonOf('Lỗi: [LOOP_REPEAT] xảy ra')).toBeNull()
  expect(stopReasonOf('[LOOP_UNKNOWN] x')).toBeNull()
  expect(stopReasonOf([{ type: 'text', text: 'ok [HOP_LIMIT]' }])).toBeNull()
  expect(stopReasonOf(null)).toBeNull()
  expect(stopReasonOf(undefined)).toBeNull()
})
