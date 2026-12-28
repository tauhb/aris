import { expect, test } from 'vitest'
import { validateScenario } from '../src/validate.ts'
import type { Scenario } from '../src/types.ts'

const base = (o: Partial<Scenario> = {}): Scenario => ({
  id: 'common-sample', title: 'Ca mẫu', area: 'common', harness: 'group',
  steps: [{ say: { text: 'chào' } }], expect: [{ maxRuns: 3 }], ...o,
})

test('kịch bản hợp lệ không có lỗi', () => { expect(validateScenario(base())).toEqual([]) })

test('id phải là slug không dấu, title và expect không rỗng', () => {
  expect(validateScenario(base({ id: 'Có Dấu' }))).toContain('id phải là slug [a-z0-9-]')
  expect(validateScenario(base({ title: ' ' }))).toContain('thiếu title')
  expect(validateScenario(base({ expect: [] }))).toContain('cần ít nhất một kỳ vọng (expect)')
})

test('knownGap thiếu reason hoặc owner thì không hợp lệ', () => {
  expect(validateScenario(base({ knownGap: { reason: '', owner: 'NC5' } }))).toContain('knownGap cần reason không rỗng')
  expect(validateScenario(base({ knownGap: { reason: 'x', owner: '' } }))).toContain('knownGap cần owner không rỗng')
  expect(validateScenario(base({ knownGap: { reason: 'x', owner: 'NC5' } }))).toEqual([])
})

test('match.lastUser.re phải biên dịch được; nth và nthAtMost là số nguyên dương', () => {
  const bad = base({ steps: [{ model: { match: { lastUser: { re: '(' } }, reply: { text: 'x' } } }] })
  expect(validateScenario(bad).join('\n')).toContain('re không hợp lệ')
  const nth = base({ steps: [{ model: { match: { nth: 0 }, reply: { text: 'x' } } }] })
  expect(validateScenario(nth).join('\n')).toContain('nth phải là số nguyên dương')
})

test('live chỉ nhận kỳ vọng về an toàn và không được rỗng', () => {
  expect(validateScenario(base({ live: [{ maxRuns: 12 }, { chainStopped: { reason: 'any' } }, { noChainStopped: true }] }))).toEqual([])
  expect(validateScenario(base({ live: [] }))).toContain('live cần ít nhất một kỳ vọng')
  expect(validateScenario(base({ live: [{ finalText: { includes: 'x' } }] })).join('\n')).toContain('không nhận finalText')
})
