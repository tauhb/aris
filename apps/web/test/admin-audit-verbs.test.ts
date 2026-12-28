// @vitest-environment node
import { readFileSync } from 'node:fs'
import { isValidElement, type ReactNode } from 'react'
import { expect, test } from 'vitest'
import { kindOf, sentence } from '../src/admin/AuditLog.tsx'
import { AUDIT_VERB } from '../src/admin/util.ts'

// Danh sách mã lấy thẳng từ kiểu AuditAction: API và runtime chỉ ghi được mã có trong kiểu này.
const source = readFileSync(new URL('../../../packages/db/src/audit.ts', import.meta.url), 'utf8')
const union = source.slice(source.indexOf('export type AuditAction'), source.indexOf('export type AuditTarget'))
const ACTIONS = [...union.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]!)

const text = (n: ReactNode): string => {
  if (typeof n === 'string') return n
  if (Array.isArray(n)) return n.map(text).join('')
  if (!isValidElement<{ children?: ReactNode; t?: string }>(n)) return ''
  return n.props.t ?? text(n.props.children)
}

test('mã nhật ký nào API ghi được cũng có câu và nhóm riêng', () => {
  expect(ACTIONS.length).toBeGreaterThan(60)
  expect(ACTIONS.filter((a) => !(a in AUDIT_VERB))).toEqual([])
  expect(ACTIONS.filter((a) => kindOf(a) === 'Khác')).toEqual([])
})

// Máy chủ trả targetName là id thô (không có tên trong detail) hay tên công ty (không phải đối tượng bị đổi): câu không chèn đối tượng.
test.each([
  'api_key.revoked', 'budget.money', 'channel.audience', 'channels.connect', 'channels.reconnect', 'chat_share.create', 'chat_share.revoke',
  'notification_pref.set', 'notification_digest_hour.set',
  'workflows.restore_draft', 'workflows.set_alert', 'workflows.bot_draft',
])('%s không hiện đối tượng', (action) => {
  const out = text(sentence(action, 'id-tho-123'))
  expect(out).not.toContain('id-tho-123')
  expect(out).not.toContain(action)
})

test.each([
  ['feature.set', 'Chăm sóc khách', 'bật hoặc tắt module Chăm sóc khách'],
  ['price.set', 'mock-a', 'đặt giá mock-a'],
  ['price.reset', 'mock-a', 'đưa giá mock-a về giá có sẵn'],
  ['budget.set', 'mỗi người (mức chung)', 'đổi trần chi phí của mỗi người (mức chung)'],
])('%s nêu đối tượng máy chủ trả', (action, target, out) => {
  expect(text(sentence(action, target))).toBe(out)
})
