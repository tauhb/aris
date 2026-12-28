import { describe, expect, test } from 'vitest'
import { permitTarget } from '../src/approvals/permit-key.ts'
import type { ConnectorOp } from '../src/approvals/classify.ts'

const op = (over: Partial<ConnectorOp> = {}): ConnectorOp => ({ key: 'c1:send_message', kind: 'write', label: 'Gmail', account: 'a@x.vn', title: 'Gửi thư', callable: true, connectorKind: 'google_gmail', opName: 'send_message', connectionId: 'n1', ...over })
const mail = (args: unknown, o = op()) => permitTarget({ tool: 'use_tool', args: { name: 'gmail.send_message', args }, op: o })
const key = (tool: string, args: unknown) => permitTarget({ tool, args })?.key ?? null

describe('khoá quyền routine', () => {
  test('người nhận: thứ tự và tên hiển thị không đổi khoá; thêm người hay đổi ô thì khác', () => {
    const k = mail({ to: ['a@x.vn', 'b@x.vn'], subject: 'x' })!.key
    expect(mail({ to: 'B <B@x.vn>, a@x.vn', subject: 'khác' })!.key).toBe(k)
    expect(mail({ to: '"Nguyễn, A" <a@x.vn>,b@x.vn' })!.key).toBe(k)
    for (const other of [{ to: ['a@x.vn'] }, { to: ['a@x.vn', 'b@x.vn'], bcc: 'c@x.vn' }, { bcc: ['a@x.vn', 'b@x.vn'] }, { to: ['a@x.vn', 'b@x.vn'], cc: 'a@x.vn' }]) expect(mail(other)!.key).not.toBe(k)
    expect(mail({ to: 'a@x.vn' }, op({ connectionId: 'n2' }))!.key).not.toBe(mail({ to: 'a@x.vn' })!.key)
    expect(mail({ to: 'a@x.vn' })!.recipients).toEqual(['a@x.vn'])
  })

  test('không rõ đích thì không có quyền', () => {
    for (const args of [
      { raw: 'x', to: 'a@x.vn' }, { to: 'a@x.vn', attachments: [] }, { to: 'a@x.vn', options: { bcc: 'e@x.vn' } }, { to: 'a@x.vn', replyTo: 'e@x.vn' },
      { to: 'a@x.vn', forwardTo: 'e@x.vn' }, { to: 'a@x.vn e@x.vn' }, { to: 'a <a@x.vn> <e@x.vn>' }, { to: [{ email: 'a@x.vn' }] }, { to: 5 },
      { thread_id: 't1' }, { subject: 'x' }, 'không phải object',
    ]) expect(mail(args), JSON.stringify(args)).toBeNull()
    expect(mail({ to: 'a@x.vn' }, op({ callable: false }))).toBeNull()
    expect(mail({ to: 'a@x.vn' }, op({ connectionId: undefined }))).toBeNull()
  })

  test('trường lạ ngoài người nhận và nội dung đi vào khoá và nhãn: thêm vào thì không còn khớp', () => {
    const k = mail({ to: 'a@x.vn', body: 'x' })!.key
    for (const extra of [{ reply_all: true }, { replyAll: true }, { share_with: 'e@x.vn' }, { user_id: 'u9' }, { destination: 'd' }, { calendar_id: 'c' }, { cc2: 'e@x.vn' }, { conversation_id: 'z' }]) {
      const got = mail({ to: 'a@x.vn', body: 'x', ...extra })
      expect(got?.key, JSON.stringify(extra)).not.toBe(k)
    }
    expect(mail({ to: 'a@x.vn', reply_all: true })!.label).toContain('reply_all: true')
    expect(mail({ to: 'a@x.vn', reply_all: true })!.key).not.toBe(mail({ to: 'a@x.vn', reply_all: false })!.key)
    expect(mail({ to: 'a@x.vn', subject: 's', body: 'b', html_body: 'h' })!.key).toBe(k)
    const label = op({ opName: 'label_message', key: 'c1:label_message' })
    expect(mail({ message_id: 'm1', label: 'A' }, label)!.key).toBe(mail({ message_id: 'm2', label: 'A' }, label)!.key)
  })

  test('chỉ chuỗi thuần của thao tác gửi mới được miễn: object, body OpenAPI, mã tin của thao tác xoá đều vào khoá', () => {
    const post = op({ connectorKind: 'openapi', opName: 'postMessage', key: 'c3:post' })
    const k = mail({ channel: 'C1', body: { text: 'hi' } }, post)!.key
    expect(mail({ channel: 'C1', body: { text: 'hi', share_with: 'e' } }, post)!.key).not.toBe(k)
    expect(mail({ channel: 'C1', body: '{"x":2}' }, post)!.key).not.toBe(mail({ channel: 'C1', body: '{"x":1}' }, post)!.key)
    const del = op({ connectorKind: 'mcp', opName: 'delete_message', key: 'c2:del' })
    expect(mail({ channel: 'C1', message: 'm1' }, del)!.key).not.toBe(mail({ channel: 'C1', message: 'm2' }, del)!.key)
    const modify = op({ opName: 'modify_message', key: 'c1:modify_message' })
    expect(mail({ message_id: 'm', add_label_ids: ['A'] }, modify)!.key).not.toBe(mail({ message_id: 'm', remove_label_ids: ['INBOX'] }, modify)!.key)
    expect(mail({ message_id: 'm', remove_label_ids: ['INBOX'] }, modify)!.label).toContain('INBOX')
    const thread = op({ opName: 'label_thread', key: 'c1:label_thread' })
    expect(mail({ thread_id: 't1', label: 'A' }, thread)!.key).toBe(mail({ thread_id: 't2', label: 'A' }, thread)!.key)
    expect(mail({ to: 'a@x.vn', replyAll: true, reply_all: false })).toBeNull()
    expect(mail({ to: 'a@x.vn', share_with: 'x'.repeat(400) })).toBeNull()
  })

  test('chỉ danh sách đóng các thao tác gửi mới miễn nội dung; chuỗi JSON, tên trường lạ, TRASH thì không', () => {
    for (const opName of ['purge_post', 'edit_post', 'publish_draft', 'cancel_send', 'revoke_post']) {
      const o = op({ connectorKind: 'mcp', opName, key: `c2:${opName}` })
      expect(mail({ channel: 'C1', message: 'm1' }, o)!.key, opName).not.toBe(mail({ channel: 'C1', message: 'm2' }, o)!.key)
    }
    const send = op({ connectorKind: 'mcp', opName: 'send_message', key: 'c2:send' })
    expect(mail({ channel: 'C1', body: '{"to":"a"}' }, send)!.key).not.toBe(mail({ channel: 'C1', body: '{"to":"evil"}' }, send)!.key)
    expect(mail({ channel: 'C1', text: 'hi' }, send)!.key).toBe(mail({ channel: 'C1', text: 'chào' }, send)!.key)
    // message đi cùng trường nội dung khác thì không phải nội dung.
    expect(mail({ channel: 'C1', text: 'hi', message: 'm1' }, send)!.key).not.toBe(mail({ channel: 'C1', text: 'hi', message: 'm2' }, send)!.key)
    expect(mail({ to: 'a@x.vn', 'x\ny': 1 })).toBeNull()
    expect(mail({ to: 'a@x.vn', label_ids: ['TRASH'] }, op({ opName: 'label_message' }))).toBeNull()
  })

  test('Gmail việc nhẹ không người nhận được; gắn thùng rác thì không; kênh chat dùng channel', () => {
    const label = op({ opName: 'label_message', key: 'c1:label_message' })
    expect(mail({ message_id: 'm', label: 'Đã xử lý' }, label)).not.toBeNull()
    expect(mail({ message_id: 'm', label: 'TRASH' }, label)).toBeNull()
    const slack = op({ connectorKind: 'mcp', opName: 'post', key: 'c2:post' })
    expect(mail({ channel: 'C1', text: 'x' }, slack)!.key).not.toBe(mail({ channel: 'C2', text: 'x' }, slack)!.key)
  })

  test('shell, tệp, bảng, web', () => {
    expect(key('shell', { command: 'ls' })).not.toBe(key('shell', { command: 'ls ' }))
    expect(key('shell', { command: 'ls' })).not.toBe(key('shell', { command: 'ls', cwd: '/tmp' }))
    expect(key('shell', { command: 'x', secrets: [{ name: 'a' }] })).toBeNull()
    expect(key('write_file', { path: 'a/../b' })).toBeNull()
    expect(key('write_file', { path: ' ' })).toBeNull()
    expect(key('write_file', { path: 'a.txt' })).not.toBe(key('edit_file', { path: 'a.txt' }))
    expect(permitTarget({ tool: 'add_rows', args: {}, tableId: 't1', tableTriggers: false })!.key)
      .not.toBe(permitTarget({ tool: 'add_rows', args: {}, tableId: 't1', tableTriggers: true })!.key)
    expect(key('web_fetch', { url: 'https://a.vn/x?q=1' })).toBe(key('web_fetch', { url: 'https://A.vn/y' }))
    for (const url of ['http://a.vn', 'https://a.vn@b.vn/', 'nope']) expect(key('web_fetch', { url })).toBeNull()
    expect(key('publish_app', {})).toBeNull()
  })
})

test('tool ghi issue: khoá theo tool và bảng như add_rows', () => {
  for (const tool of ['create_issue', 'update_issue', 'claim_issue']) {
    expect(permitTarget({ tool, args: {} })).toBeNull()
    expect(permitTarget({ tool, args: {}, tableId: 't1', tableTriggers: false })!.key).toBe(JSON.stringify([tool, 't1', false]))
  }
  expect(permitTarget({ tool: 'claim_issue', args: {}, tableId: 't1', tableName: 'Issues' })!.label).toBe('Nhận issue trong bảng Issues')
})
