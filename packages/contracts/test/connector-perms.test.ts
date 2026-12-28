import { expect, test } from 'vitest'
import { permText, toolPerm } from '../src/connector-perms.ts'

test('Gmail: gửi theo bảng, còn lại theo loại đọc/ghi', () => {
  expect(toolPerm('google_gmail', { name: 'send_message', kind: 'write' })).toBe('send')
  expect(toolPerm('google_gmail', { name: 'send_draft', kind: 'write' })).toBe('send')
  expect(toolPerm('google_gmail', { name: 'create_draft', kind: 'write' })).toBe('write')
  expect(toolPerm('google_gmail', { name: 'search_messages', kind: 'read' })).toBe('read')
})
test('MCP và Lịch: readOnlyHint (kind) là đọc, còn lại ghi; không bao giờ gửi', () => {
  expect(toolPerm('mcp', { name: 'send_invoice', kind: 'write' })).toBe('write')
  expect(toolPerm('mcp', { name: 'list_items', kind: 'read' })).toBe('read')
  expect(toolPerm('google_calendar', { name: 'create_event', kind: 'write' })).toBe('write')
})
test('Composio theo tên hành động; tên lạ là ghi', () => {
  expect(toolPerm('composio_app', { name: 'GMAIL_SEND_EMAIL', kind: 'write' })).toBe('send')
  expect(toolPerm('composio_app', { name: 'NOTION_SEARCH_NOTION_PAGE', kind: 'write' })).toBe('read')
  expect(toolPerm('composio_app', { name: 'SLACK_LIST_CHANNELS', kind: 'write' })).toBe('read')
  expect(toolPerm('composio_app', { name: 'GOOGLEDRIVE_FETCH_FILE', kind: 'write' })).toBe('read')
  expect(toolPerm('composio_app', { name: 'NOTION_CREATE_PAGE', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: 'SLACK_SENDS_A_MESSAGE', kind: 'write' })).toBe('send')
})
test('permText', () => {
  expect(permText(['read'])).toBe('Chỉ đọc')
  expect(permText(['read', 'write'])).toBe('Đọc, ghi')
  expect(permText(['read', 'write', 'send'])).toBe('Đọc, ghi, gửi')
})
test('Composio đóng khi không rõ: động từ ghi ở bất kỳ đâu là ghi, chỉ đọc khi động từ đầu là GET/LIST/FETCH/SEARCH', () => {
  // Có chữ LIST/GET nhưng là thao tác ghi.
  expect(toolPerm('composio_app', { name: 'GOOGLETASKS_CREATE_TASK_LIST', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: 'CLICKUP_DELETE_LIST', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: 'MAILCHIMP_ADD_MEMBER_TO_LIST', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: 'GITHUB_GET_AND_UPDATE_ISSUE', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: 'SLACK_LIST_AND_SEND_DIGEST', kind: 'read' })).toBe('send')
  // Đọc thật.
  expect(toolPerm('composio_app', { name: 'GMAIL_FETCH_EMAILS', kind: 'write' })).toBe('read')
  expect(toolPerm('composio_app', { name: 'SLACK_LIST_CHANNELS', kind: 'write' })).toBe('read')
  expect(toolPerm('composio_app', { name: 'NOTION_SEARCH_PAGES', kind: 'write' })).toBe('read')
  expect(toolPerm('composio_app', { name: 'GITHUB_GET_REPOSITORY', kind: 'write' })).toBe('read')
  // Không rõ: ghi.
  expect(toolPerm('composio_app', { name: 'NOTION_PAGE_LIST', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: 'SLACK', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: 'HUBSPOT_SYNC_CONTACTS', kind: 'read' })).toBe('write')
  expect(toolPerm('composio_app', { name: '', kind: 'read' })).toBe('write')
})
test('Composio: động từ ghi sau động từ đọc vẫn là ghi; từ chứa SEND (RESEND) là gửi', () => {
  for (const v of ['SYNC', 'SAVE', 'IMPORT', 'APPROVE', 'REFUND', 'NOTIFY', 'COMMENT', 'CLEAR', 'REVOKE']) {
    expect(toolPerm('composio_app', { name: `APP_GET_AND_${v}_ITEM`, kind: 'read' })).toBe('write')
    expect(toolPerm('composio_app', { name: `APP_LIST_${v}`, kind: 'read' })).toBe('write')
  }
  expect(toolPerm('composio_app', { name: 'GMAIL_RESEND_EMAIL', kind: 'read' })).toBe('send')
  expect(toolPerm('composio_app', { name: 'MAILCHIMP_GET_AND_RESEND_CAMPAIGN', kind: 'read' })).toBe('send')
  expect(toolPerm('composio_app', { name: 'GMAIL_GET_PROFILE', kind: 'write' })).toBe('read')
})
test('permText: mọi tổ hợp, có đọc hay không', () => {
  expect(permText(['read', 'send'])).toBe('Đọc, gửi')
  expect(permText(['send', 'read'])).toBe('Đọc, gửi')
  expect(permText(['write'])).toBe('Ghi')
  expect(permText(['write', 'send'])).toBe('Ghi, gửi')
})
