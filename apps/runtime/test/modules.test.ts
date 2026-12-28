import { expect, test } from 'vitest'
import type { ModuleKey } from '@aris/contracts/modules'
import { isModuleCall, moduleCallDenied, moduleToolsOff } from '../src/modules.ts'

const all = new Set<ModuleKey>(['tables', 'workflows', 'apps', 'kb', 'customer_care', 'email_channel', 'office'])
const noTables = new Set([...all].filter((k) => k !== 'tables'))

test('lời gọi của module đang có: qua; của module tắt: [DENIED] có tên module', () => {
  expect(moduleCallDenied(all, 'table.add', {})).toBeNull()
  expect(moduleCallDenied(noTables, 'table.add', {})).toBe('[DENIED] Module Bảng dữ liệu đang tắt cho bot này.')
  expect(moduleCallDenied(noTables, 'shell', {})).toBeNull()
  expect(moduleCallDenied(noTables, 'publish_app', {})).toBeNull()
})

test('approval.check: xét tên tool trong args', () => {
  expect(moduleCallDenied(noTables, 'approval.check', { tool: 'create_table' })).toBe('[DENIED] Module Bảng dữ liệu đang tắt cho bot này.')
  expect(moduleCallDenied(noTables, 'approval.check', { tool: 'shell' })).toBeNull()
})

test('moduleToolsOff: tên tool của module tắt', () => {
  expect([...moduleToolsOff(noTables)].sort()).toEqual(['add_rows', 'change_table_columns', 'claim_issue', 'create_issue', 'create_table', 'delete_rows', 'describe_table', 'get_issue', 'get_row', 'list_issues', 'list_tables', 'query_table', 'start_issue_work', 'update_issue', 'update_row'])
  expect(moduleToolsOff(all).size).toBe(0)
})

test('isModuleCall: chỉ lời gọi của module mới cần tra DB', () => {
  expect(isModuleCall('table.add', {})).toBe(true)
  expect(isModuleCall('approval.check', { tool: 'create_table' })).toBe(true)
  expect(isModuleCall('approval.check', { tool: 'shell' })).toBe(false)
  expect(isModuleCall('computer.cancel', {})).toBe(false)
  expect(isModuleCall('shell', {})).toBe(false)
})
