import { expect, test } from 'vitest'
import { GOOGLE_TOOL_KINDS, kindOf } from '../src/connectors/kinds.ts'

test('Gmail: danh sách đặt sẵn, đè lên chú thích của máy chủ', () => {
  expect(kindOf('google_gmail', { name: 'search_messages' })).toBe('read')
  expect(kindOf('google_gmail', { name: 'get_message' })).toBe('read')
  expect(kindOf('google_gmail', { name: 'send_message' })).toBe('write')
  // Máy chủ khai đọc nhưng danh sách nói ghi: danh sách thắng.
  expect(kindOf('google_gmail', { name: 'send_message', annotations: { readOnlyHint: true } })).toBe('write')
  expect(kindOf('google_gmail', { name: 'get_message', annotations: { readOnlyHint: false } })).toBe('read')
})

test('Lịch Google: danh sách đặt sẵn', () => {
  expect(kindOf('google_calendar', { name: 'list_events' })).toBe('read')
  expect(kindOf('google_calendar', { name: 'create_event' })).toBe('write')
  expect(kindOf('google_calendar', { name: 'delete_event' })).toBe('write')
})

test('Gmail, Lịch: thao tác ngoài danh sách thì theo chú thích, không có thì ghi', () => {
  expect(kindOf('google_gmail', { name: 'thao_tac_moi', annotations: { readOnlyHint: true } })).toBe('read')
  expect(kindOf('google_calendar', { name: 'thao_tac_moi' })).toBe('write')
})

test('Nguồn khác: readOnlyHint === true thì đọc, còn lại ghi', () => {
  expect(kindOf('mcp', { name: 'search', annotations: { readOnlyHint: true } })).toBe('read')
  expect(kindOf('mcp', { name: 'search', annotations: { readOnlyHint: false } })).toBe('write')
  expect(kindOf('mcp', { name: 'search' })).toBe('write')
  expect(kindOf('mcp', { name: 'search', annotations: { readOnlyHint: 'true' } })).toBe('write')
  expect(kindOf('mcp', { name: 'search', annotations: null })).toBe('write')
  expect(kindOf('composio_app', { name: 'GMAIL_SEND_EMAIL', annotations: { readOnlyHint: true, destructiveHint: true } })).toBe('read')
  // Tên trùng thao tác Gmail nhưng là nguồn MCP dán tay: không áp danh sách Gmail.
  expect(kindOf('mcp', { name: 'get_message' })).toBe('write')
})

test('bảng đặt sẵn không có tên vừa đọc vừa ghi', () => {
  for (const table of Object.values(GOOGLE_TOOL_KINDS)) for (const [name, k] of Object.entries(table)) expect(['read', 'write'], name).toContain(k)
})
