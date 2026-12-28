import { describe, expect, it } from 'vitest'
import { classifyInbound } from '../src/email/classify.ts'

const box = { address: 'hotro@anphat.vn', aliases: ['sales@anphat.vn'], otherChannelAddrs: ['kho@anphat.vn'], systemFrom: 'no-reply@aris.vn' }
const m = (o: Partial<Parameters<typeof classifyInbound>[0]>) => ({ headers: {}, from: 'hanh@x.vn', to: ['hotro@anphat.vn'], rfcId: '<a@x>', ...o })

describe('classifyInbound', () => {
  it('thư từ chính bí danh của hộp: bỏ như thư từ hộp', () => expect(classifyInbound(m({ from: 'Sales <SALES@anphat.vn>' }), box)).toEqual({ kind: 'drop', why: 'self' }))
  it('thường', () => expect(classifyInbound(m({}), box)).toEqual({ kind: 'normal' }))
  it('bí danh tính như hộp', () => expect(classifyInbound(m({ to: ['Sales@AnPhat.vn'] }), box)).toEqual({ kind: 'normal' }))
  it('chỉ CC', () => expect(classifyInbound(m({ to: ['lan@anphat.vn'] }), box)).toEqual({ kind: 'hold', reason: 'cc_only' }))
  it('noreply', () => expect(classifyInbound(m({ from: 'noreply@shopee.vn' }), box)).toEqual({ kind: 'hold', reason: 'no_reply' }))
  it('tự động', () => expect(classifyInbound(m({ headers: { 'auto-submitted': 'auto-replied' } }), box)).toEqual({ kind: 'drop', why: 'auto' }))
  it('danh sách', () => expect(classifyInbound(m({ headers: { 'list-id': '<x>' } }), box)).toEqual({ kind: 'drop', why: 'list' }))
  it('chính hộp, kênh khác, email hệ thống', () => {
    for (const from of ['hotro@anphat.vn', 'kho@anphat.vn', 'no-reply@aris.vn']) expect(classifyInbound(m({ from }), box)).toEqual({ kind: 'drop', why: 'self' })
  })
  it('thư Aris', () => {
    expect(classifyInbound(m({ rfcId: '<ch-1@aris.channel>' }), box)).toEqual({ kind: 'drop', why: 'aris' })
    expect(classifyInbound(m({ rfcId: '<wf-1@aris.workflow>' }), box)).toEqual({ kind: 'drop', why: 'aris' })
    expect(classifyInbound(m({ headers: { 'x-aris-channel': '1' } }), box)).toEqual({ kind: 'drop', why: 'aris' })
  })
  it('thứ tự: aris trước self, self trước auto, auto trước no_reply', () => {
    expect(classifyInbound(m({ from: 'hotro@anphat.vn', rfcId: '<ch-1@aris.channel>' }), box)).toEqual({ kind: 'drop', why: 'aris' })
    expect(classifyInbound(m({ from: 'hotro@anphat.vn', headers: { 'auto-submitted': 'auto-replied' } }), box)).toEqual({ kind: 'drop', why: 'self' })
    expect(classifyInbound(m({ from: 'noreply@x.vn', headers: { 'auto-submitted': 'auto-generated' } }), box)).toEqual({ kind: 'drop', why: 'auto' })
  })
  it('địa chỉ From dạng hoa/thường', () => {
    expect(classifyInbound(m({ from: 'HOTRO@AnPhat.vn' }), box)).toEqual({ kind: 'drop', why: 'self' })
  })
})
