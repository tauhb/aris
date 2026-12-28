// NC16: rpcFail ánh xạ đúng từng mã lỗi đã biết; mã lạ là INTERNAL_SERVER_ERROR (không lộ chi tiết), lỗi ngoài các lớp ném lại nguyên.
import { ORPCError } from '@orpc/server'
import { describe, expect, test } from 'vitest'
import { BotApplyError, DraftError, TestCaseError } from '@aris/db'
import { rpcFail } from '../src/bot-version-common.ts'

const caught = (e: unknown): unknown => { try { rpcFail(e) } catch (x) { return x } throw new Error('rpcFail không ném') }
const codeOf = (e: unknown) => (caught(e) as ORPCError<string, unknown>).code

describe('rpcFail', () => {
  test('BotApplyError: từng mã', () => {
    expect(codeOf(new BotApplyError('CONFLICT', 'x'))).toBe('CONFLICT')
    expect(codeOf(new BotApplyError('NOT_FOUND', 'x'))).toBe('NOT_FOUND')
    const w = caught(new BotApplyError('WIDEN_NOT_ACCEPTED', 'x')) as ORPCError<string, { code: string }>
    expect(w.code).toBe('BAD_REQUEST')
    expect(w.data).toEqual({ code: 'WIDEN_NOT_ACCEPTED' })
  })
  test('DraftError: từng mã', () => {
    expect(codeOf(new DraftError('DRAFT_EXISTS', 'x'))).toBe('CONFLICT')
    expect(codeOf(new DraftError('NOT_FOUND', 'x'))).toBe('NOT_FOUND')
    expect(codeOf(new DraftError('NO_DRAFT', 'x'))).toBe('NOT_FOUND')
  })
  test('TestCaseError: từng mã', () => {
    expect(codeOf(new TestCaseError('LIMIT', 'x'))).toBe('BAD_REQUEST')
    expect(codeOf(new TestCaseError('INVALID', 'x'))).toBe('BAD_REQUEST')
    expect(codeOf(new TestCaseError('NOT_FOUND', 'x'))).toBe('NOT_FOUND')
    expect(codeOf(new TestCaseError('NO_DRAFT', 'x'))).toBe('NOT_FOUND')
  })
  test('mã lạ là INTERNAL_SERVER_ERROR, không lộ lời nhắn gốc', () => {
    for (const e of [new BotApplyError('LẠ' as never, 'chi tiết nội bộ'), new DraftError('LẠ' as never, 'chi tiết nội bộ'), new TestCaseError('LẠ' as never, 'chi tiết nội bộ')]) {
      const x = caught(e) as ORPCError<string, unknown>
      expect(x.code).toBe('INTERNAL_SERVER_ERROR')
      expect(x.message).not.toContain('chi tiết nội bộ')
    }
  })
  test('lỗi ngoài các lớp: ném lại nguyên', () => {
    const e = new Error('lạ')
    expect(caught(e)).toBe(e)
  })
})
