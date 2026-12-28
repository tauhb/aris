import { expect, test } from 'vitest'
import { inboxNotice } from '../src/lib/notify.ts'

const a = { threadId: 't1', channelName: 'Shop An Phát', kind: 'needs' as const, at: new Date('2026-11-11T03:00:00Z') }
test('thông báo hộp thư: tên kênh và loại việc, không chữ của khách, mở đúng hội thoại', () => {
  expect(inboxNotice(a, { permission: 'granted', focused: false })).toEqual({ title: 'Shop An Phát: khách cần người', body: '', botId: '', tag: 'aris:inbox:t1:needs:1794366000000', href: '/app/inbox/t1' })
  expect(inboxNotice({ ...a, kind: 'stranger' }, { permission: 'granted', focused: false })!.title).toBe('Shop An Phát: có người lạ nhắn tới')
  expect(inboxNotice(a, { permission: 'denied', focused: false })).toBeNull()
  expect(inboxNotice(a, { permission: 'granted', focused: true })).toBeNull()
})
