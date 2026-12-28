import { expect, test } from 'vitest'
import { MODULES, MODULE_KEYS, MODULE_TOOL_ORDER, effectiveBotModules, moduleOfCall, moduleOfTool, moduleSkills, resolveModules } from '../src/modules.ts'
import { FEATURES, FEATURE_KEYS, resolveFeatures } from '../src/care.ts'

test('mặc định mọi module bật; không có dòng thì theo defaultEnabled', () => {
  const r = resolveModules([])
  for (const k of MODULE_KEYS) expect(r[k], k).toBe(true)
})

test('requires tính lúc đọc, bắc cầu nhiều bậc; bật lại gốc thì phụ thuộc hiệu lực lại', () => {
  expect(resolveModules([{ key: 'customer_care', enabled: false }]).email_channel).toBe(false)
  expect(resolveModules([{ key: 'customer_care', enabled: true }, { key: 'email_channel', enabled: true }]).email_channel).toBe(true)
})

test('bắc cầu: chuỗi giả a → b → c tắt theo khi a tắt (không phụ thuộc thứ tự khoá)', () => {
  const chain = { c: ['b'], b: ['a'], a: [] } as Record<string, string[]>
  const out = resolveModules([{ key: 'a', enabled: false }], ['c', 'b', 'a'], (k) => chain[k] ?? [])
  expect(out).toMatchObject({ a: false, b: false, c: false })
})

test('bot: không có dòng thì theo botDefault; dòng ghi đè; module org tắt thì bot không có', () => {
  const org = resolveModules([{ key: 'tables', enabled: false }])
  const s = effectiveBotModules(org, [{ moduleKey: 'workflows', enabled: false }])
  expect(s.has('tables')).toBe(false)
  expect(s.has('workflows')).toBe(false)
  expect(s.has('apps')).toBe(true)
  expect(s.has('kb')).toBe(true)
})

test('tra module theo tool và theo lời gọi', () => {
  expect(moduleOfTool('add_rows')).toBe('tables')
  expect(moduleOfTool('claim_issue')).toBe('tables')
  expect(moduleOfCall('issue.claim')).toBe('tables')
  expect(moduleOfTool('workflow_result')).toBe('workflows')
  expect(moduleOfTool('shell')).toBeNull()
  expect(moduleOfCall('table.add')).toBe('tables')
  expect(moduleOfCall('publish_app')).toBe('apps')
  expect(moduleOfCall('kb.search')).toBe('kb')
  expect(moduleOfCall('memory.remember')).toBeNull()
})

test('skill built-in thuộc module', () => {
  const m = moduleSkills()
  expect(m.get('data-tables')).toBe('tables')
  expect(m.get('office-xlsx')).toBe('office')
  expect(m.get('khong-co')).toBeUndefined()
})

test('thứ tự nhóm tool cố định; mỗi module có tool nằm trong MODULE_TOOL_ORDER', () => {
  expect([...MODULE_TOOL_ORDER]).toEqual(['tables', 'workflows', 'apps', 'kb'])
  for (const k of MODULE_KEYS) if (MODULES[k].tools.length) expect(MODULE_TOOL_ORDER as readonly string[]).toContain(k)
})

test('bước 0: chỉ customer_care available', () => {
  expect(MODULE_KEYS.filter((k) => MODULES[k].available)).toEqual(['customer_care'])
})

test('bí danh cũ: FEATURE_KEYS chỉ gồm khoá tắt được kênh khách (giữ nghĩa cho các test.each(FEATURE_KEYS) có sẵn)', () => {
  expect(FEATURE_KEYS).toEqual(['customer_care'])
  expect(FEATURES.customer_care.label).toBe('Chăm sóc khách')
  expect(resolveFeatures([{ key: 'customer_care', enabled: false }]).customer_care).toBe(false)
})
