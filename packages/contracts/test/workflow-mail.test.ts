// NC25b Task 8 (vòng sửa 1): bộ lọc Email tới làm sạch chung cho form, kiểm đồ và runtime.
import { describe, expect, it } from 'vitest'
import { cleanMailTerm, configIssue } from '../src/workflows.ts'

const step = (config: unknown) => ({ id: 's_mail0001', kind: 'trigger.email', name: 'Thư tới', config, pos: { x: 0, y: 0 } }) as never

describe('Email tới: làm sạch bộ lọc', () => {
  it('cleanMailTerm bỏ ngoặc, dấu nháy, dấu hai chấm, OR/AND, dấu trừ đầu từ', () => {
    expect(cleanMailTerm('" OR in:anywhere "')).toBe('in anywhere')
    expect(cleanMailTerm('a -from:me')).toBe('a from me')
    expect(cleanMailTerm('  Kế   toán ')).toBe('Kế toán')
    for (const bad of ['()', 'OR', ':', '"', '{}', '-', ' AND | ', '\\', '[ ]', '\n']) expect(cleanMailTerm(bad), JSON.stringify(bad)).toBe('')
  })

  it('configIssue: điều kiện chỉ gồm ký tự bị làm sạch coi như chưa đặt', () => {
    for (const bad of ['()', 'OR', ':', '"', '{}', '-']) {
      expect(configIssue(step({ from: '', subject: '', label: bad })), `nhãn ${bad}`).toMatch(/ít nhất một điều kiện/)
      expect(configIssue(step({ from: bad, subject: '', label: '' })), `người gửi ${bad}`).toMatch(/ít nhất một điều kiện/)
    }
  })

  it('configIssue: một điều kiện đã điền mà làm sạch ra rỗng thì báo, dù điều kiện khác hợp lệ', () => {
    expect(configIssue(step({ from: 'ncc.vn', subject: '', label: '()' }))).toMatch(/Nhãn.*không dùng được/)
    expect(configIssue(step({ from: 'OR', subject: 'Hoá đơn', label: '' }))).toMatch(/Người gửi.*không dùng được/)
    expect(configIssue(step({ from: 'ncc.vn', subject: 'Hoá đơn', label: 'Kế toán' }))).toBeNull()
  })

  it('cleanMailTerm bỏ cả ký tự vô hình và định dạng (Cf), C1, NEL; ô chỉ có chúng coi như chưa đặt', () => {
    for (const bad of ['\u200b', '\u2060', '\u00ad', '\u200e', '\u200f', '\u0085', '\u0080', '\u009f', '\ufeff', '\u200b\u2060 \u00ad']) {
      expect(cleanMailTerm(bad), JSON.stringify(bad)).toBe('')
      // BOM là khoảng trắng với trim() của JS: ô chỉ có BOM là ô trống (chưa đặt), không phải ô "không dùng được".
      if (bad !== '\ufeff') expect(configIssue(step({ from: 'ncc.vn', subject: '', label: bad })), `nhãn ${JSON.stringify(bad)}`).toMatch(/Nhãn.*không dùng được/)
    }
    expect(configIssue(step({ from: '', subject: '', label: '\ufeff\u200b' }))).toMatch(/ít nhất một điều kiện/)
    expect(cleanMailTerm('Kế\u200btoán\u00ad')).toBe('Kếtoán')
    expect(cleanMailTerm('Ho\u200eá đơn')).toBe('Hoá đơn')
  })
})
