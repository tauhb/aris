import { describe, expect, test } from 'vitest'
import { TOOL_RISKS } from '@aris/contracts'
import { LEGACY_TOOL_NAMES } from '../bridge/legacy-tools.js'
import { classify, type ConnectorOp } from '../src/approvals/classify.ts'
import { TAINT_FREE } from '../src/approvals/policy.ts'
import { riskOf } from '../src/approvals/risk.ts'

const risk = (tool: string, args: unknown = {}, ctx?: Parameters<typeof riskOf>[2]) => riskOf(tool, args, ctx).risk
const gmail = (opName: string, over: Partial<ConnectorOp> = {}): ConnectorOp => ({ key: `c1:${opName}`, kind: 'write', label: 'Gmail', account: 'a@x.vn', title: opName, connectorKind: 'google_gmail', opName, ...over })
const use = (op: ConnectorOp | null | undefined, args: unknown = {}) => risk('use_tool', { source: 'g', op: 'x', args }, { op })

describe('riskOf', () => {
  test('dòng không phụ thuộc tham số trả đúng nhãn trong bảng', () => {
    for (const r of TOOL_RISKS.filter((x) => !x.byArgs)) expect(risk(r.tool), r.tool).toBe(r.risk)
  })
  test('tool lạ và tên cũ là rủi ro', () => {
    for (const t of ['khong_co', '', '__proto__', 'xem_ket_qua']) expect(risk(t)).toBe('risky')
    for (const to of Object.values(LEGACY_TOOL_NAMES as Record<string, string>)) expect(TOOL_RISKS.some((r) => r.tool === to)).toBe(true)
  })
  test('browser_act', () => {
    for (const action of ['scroll', 'back', 'tab', 'type', 'select']) expect(risk('browser_act', { action })).toBe('normal')
    for (const action of ['click', 'press', 'fill', 'CLICK', undefined, 1]) expect(risk('browser_act', { action })).toBe('risky')
  })
  test('shell', () => {
    expect(risk('shell', { command: 'ls' })).toBe('normal')
    expect(risk('shell', { command: 'curl https://a.vn' })).toBe('normal')
    expect(risk('shell', { command: 'ls', secrets: [] })).toBe('normal')
    for (const command of ['git push', 'curl -d x u', 'rm -rf /', 'gh pr create']) expect(risk('shell', { command }), command).toBe('risky')
    expect(risk('shell', { command: 'ls', secrets: ['a'] })).toBe('risky')
    expect(risk('shell', { command: 'ls', secrets: 'a' })).toBe('risky')
    expect(risk('shell', { command: ['ls'] })).toBe('risky')
    expect(risk('shell', null)).toBe('risky')
  })
  test('publish_app có dữ liệu bảng là rủi ro', () => {
    expect(risk('publish_app', {}, { publicPage: false })).toBe('safe')
    expect(risk('publish_app', { data: [] }, { publicPage: false })).toBe('safe')
    // Trang đang công khai, hoặc chưa tra được, thì là rủi ro.
    expect(risk('publish_app', {}, { publicPage: true })).toBe('risky')
    expect(risk('publish_app', {})).toBe('risky')
    expect(risk('publish_app', { data: [{ table: 't', columns: ['a'] }] })).toBe('risky')
    expect(risk('publish_app', { data: 'x' })).toBe('risky')
  })
  test('tool ghi dòng và ghi issue theo kích hoạt của bảng', () => {
    for (const t of ['add_rows', 'update_row', 'create_issue', 'update_issue', 'claim_issue']) {
      expect(risk(t, {}, { tableTriggers: false })).toBe('normal')
      expect(risk(t, {}, { tableTriggers: true })).toBe('risky')
      expect(risk(t, {})).toBe('risky')
    }
  })
  test('use_tool', () => {
    expect(use(gmail('list', { kind: 'read' }))).toBe('read')
    for (const op of ['create_draft', 'update_draft', 'label_message', 'unlabel_thread', 'mark_read', 'untrash_message']) expect(use(gmail(op), {}), op).toBe('normal')
    for (const op of ['send_message', 'trash_message', 'delete_draft', 'create_drafts', 'label_x']) expect(use(gmail(op)), op).toBe('risky')
    expect(use(gmail('modify_message'), { addLabelIds: ['UNREAD'] })).toBe('normal')
    for (const addLabelIds of [['TRASH'], ['spam'], 'TRASH', [' Trash ']]) expect(use(gmail('modify_message'), { addLabelIds })).toBe('risky')
    expect(use(gmail('modify_message'), 'TRASH')).toBe('risky')
    // Nguồn MCP tự đặt tên "Gmail" không được hưởng danh sách nhẹ.
    expect(use(gmail('create_draft', { connectorKind: 'mcp' }))).toBe('risky')
    expect(use(gmail('create_draft', { connectorKind: undefined }))).toBe('risky')
    expect(use(gmail('create_event', { connectorKind: 'google_calendar', label: 'Lịch Google' }))).toBe('risky')
    expect(use(gmail('create_draft', { owner: 'u1' }))).toBe('risky')
    expect(use(null)).toBe('risky')
    expect(use(undefined)).toBe('risky')
  })
  // decide() cho `read` và `internal` qua trước khi xét mức: việc rủi ro mà không phải `write` là đường lách.
  test('bất biến: tool có thể rủi ro thì classify trả write', () => {
    const leak = TOOL_RISKS.filter((r) => r.risk === 'risky').filter((r) => classify(r.tool) !== 'write').map((r) => r.tool)
    expect(leak).toEqual([])
  })
  test('GĐ 4: update_issue chỉ An toàn khi là trạng thái việc nền của chính lượt và bảng không kích hoạt', () => {
    expect(risk('update_issue', {}, { ownWorkStatus: true, tableTriggers: false })).toBe('safe')
    expect(risk('update_issue', {}, { ownWorkStatus: false, tableTriggers: false })).toBe('normal')
    expect(risk('update_issue', {}, { ownWorkStatus: true, tableTriggers: true })).toBe('risky')
    expect(risk('update_issue', {}, { ownWorkStatus: true })).toBe('risky')
    expect(risk('update_row', {}, { ownWorkStatus: true, tableTriggers: false })).toBe('normal')
  })
  test('bất biến: nhãn An toàn trùng TAINT_FREE (cộng handoff của lượt khách)', () => {
    const safe = TOOL_RISKS.filter((r) => riskOf(r.tool, {}, { publicPage: false }).risk === 'safe').map((r) => r.tool)
    expect(safe.sort()).toEqual([...TAINT_FREE, 'handoff'].sort())
  })
})
