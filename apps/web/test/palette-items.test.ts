import { expect, test } from 'vitest'
import { buildPalette, type PaletteData } from '../src/lib/palette-items.ts'

const D: PaletteData = {
  bots: [{ id: 'b-ha', name: 'Hà', mascot: 'ha', spaceId: 's1' }, { id: 'b-tin', name: 'Tín', mascot: 'tin', spaceId: 's2' }],
  groups: [{ id: 'g1', name: 'Kho Hà Nội', spaceId: 's2', members: [{ botId: 'b-tin', mascot: 'tin' }, { botId: 'b-ha', mascot: 'ha' }] }],
  spaces: [{ id: 's1', name: 'Cá nhân' }, { id: 's2', name: 'Công ty An Phát' }],
  routines: [{ id: 'r1', name: 'Tổng hợp đơn hàng mỗi sáng', botMascot: 'ha', describe: 'Mỗi ngày lúc 08:00' }],
  memory: [{ scope: 'bot', id: 'b-ha', name: 'Hà', mascot: 'ha', count: 3 }, { scope: 'shared', id: 's2', name: 'Công ty An Phát', count: 4 }],
  guests: [{ id: 't1', title: 'Nguyễn Thu Hà', kind: 'direct', channelName: 'Zalo OA', spaceName: 'Công ty An Phát' }],
  recentGuests: [], messages: [], messageState: 'none',
  ready: { bot: true, group: true, guest: true, routine: true, memory: true },
  canAdmin: true, inbox: true, theme: 'light', density: 'normal',
}
// Khách do server lọc theo chữ nên fixture trống khi thử chữ khác; Lịch việc 'mỗi' cũng khớp 'moi'.
const N: PaletteData = { ...D, guests: [], routines: [] }
const keys = (r: ReturnType<typeof buildPalette>) => r.groups.map((g) => [g.key, g.items.map((i) => i.name)])

test('chưa gõ: Gần đây (theo dữ liệu, có nhãn loại) rồi Lệnh nhanh; mục mất vào gone', () => {
  const r = buildPalette('  ', D, [{ kind: 'bot', id: 'b-tin' }, { kind: 'routine', id: 'r1' }, { kind: 'bot', id: 'xoa-roi' }, { kind: 'memory', id: 's2', scope: 'space' }])
  expect(keys(r)).toEqual([
    ['recent', ['Tín', 'Tổng hợp đơn hàng mỗi sáng', 'Memory chung · Công ty An Phát']],
    ['commands', ['Bot mới', 'Nhóm mới', 'Lịch việc mới', 'Skill mới', 'Đổi sang giao diện tối', 'Mật độ danh sách: Gọn']],
  ])
  expect(r.groups[0]!.items.map((i) => i.kind)).toEqual(['Bot', 'Lịch việc', 'Memory'])
  expect(r.groups[0]!.items[0]).toMatchObject({ sub: 'Công ty An Phát', action: { go: '/app/b-tin' } })
  expect(r.gone).toEqual([{ kind: 'bot', id: 'xoa-roi' }])
})

test('dữ liệu loại nào chưa tải thì không coi mục loại đó là mất', () => {
  const r = buildPalette('', { ...D, ready: { ...D.ready, guest: false } }, [{ kind: 'guest', id: 't-cu' }])
  expect(r.gone).toEqual([])
})

test('gõ "ha" (không dấu): nhóm theo thứ tự Bot và nhóm, Khách, Lịch việc, Memory, Đi tới; nhóm trống không hiện', () => {
  const r = buildPalette('ha', D, [])
  expect(keys(r)).toEqual([
    ['bots', ['Hà', 'Kho Hà Nội']],
    ['guests', ['Nguyễn Thu Hà']],
    ['routines', ['Tổng hợp đơn hàng mỗi sáng']],
    ['memory', ['Ghi chú của Hà', 'Memory chung · Công ty An Phát']],
    ['goto', ['Hội thoại khách', 'Quản trị › Thành viên và phòng ban', 'Quản trị › Đồ của nhân sự', 'Quản trị › Nhật ký quản trị']],
  ])
  const it = Object.fromEntries(r.groups.flatMap((g) => g.items.map((i) => [i.name, i])))
  expect(it['Kho Hà Nội']).toMatchObject({ lead: { stack: expect.any(Array) }, action: { go: '/app/g/g1' }, sub: 'Công ty An Phát' })
  expect(it['Nguyễn Thu Hà']).toMatchObject({ sub: 'Zalo OA · Công ty An Phát', lead: { icon: 'inbox' }, action: { go: '/app/inbox/t1' } })
  expect(it['Ghi chú của Hà']).toMatchObject({ sub: '3 ghi chú', action: { go: '/app/memory/bot/b-ha' } })
})

test('Đi tới: Cài đặt › mục mở bằng settings; Quản trị chỉ khi có quyền; Hội thoại khách chỉ khi khu đó hiện', () => {
  expect(buildPalette('models', N, []).groups[0]!.items[0]).toMatchObject({ name: 'Cài đặt › Models', action: { settings: 'models' } })
  expect(buildPalette('thanh vien', { ...N, canAdmin: false }, []).groups).toEqual([])
  expect(buildPalette('hoi thoai', { ...N, inbox: false }, []).groups).toEqual([])
  expect(buildPalette('hoi thoai', N, []).groups[0]!.items[0]).toMatchObject({ name: 'Hội thoại khách', action: { go: '/app/inbox' } })
})

test('lệnh theo trạng thái: tối thì "Đổi sang giao diện sáng", Gọn thì "Mật độ danh sách: Thường"; lọc lệnh theo chữ', () => {
  const r = buildPalette('', { ...D, theme: 'dark', density: 'compact' }, [])
  expect(r.groups.at(-1)!.items.map((i) => i.name).slice(-2)).toEqual(['Đổi sang giao diện sáng', 'Mật độ danh sách: Thường'])
  expect(keys(buildPalette('moi', N, []))).toEqual([['commands', ['Bot mới', 'Nhóm mới', 'Lịch việc mới', 'Skill mới']]])
})

test('giới hạn: mỗi nhóm 5 dòng, Khách 8', () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `b${i}`, name: `Bot kho ${i}`, mascot: 'tin', spaceId: 's1' }))
  const guests = Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, title: `Khách kho ${i}`, kind: 'direct' as const, channelName: 'Messenger', spaceName: null }))
  const r = buildPalette('kho', { ...D, bots: many, groups: [], guests }, [])
  expect(r.groups.find((g) => g.key === 'bots')!.items).toHaveLength(5)
  expect(r.groups.find((g) => g.key === 'guests')!.items).toHaveLength(8)
  expect(r.groups.find((g) => g.key === 'guests')!.items[0]!.sub).toBe('Messenger')
})

const hit = (over: Partial<PaletteData['messages'][number]> = {}) => ({ messageId: 'm1', seq: 7, kind: 'bot' as const, threadId: 'th1', snippet: '…khách Minh Phát…', at: '2026-12-03T10:00:00Z', botId: 'b-tin', groupId: null, title: 'Tín', mascot: 'tin', ...over })

test('Tin nhắn: sau Bot và nhóm, chỉ khi gõ từ 2 ký tự', () => {
  const d = { ...N, messageState: 'done' as const, messages: [hit(), hit({ messageId: 'm2', kind: 'group' as const, botId: null, groupId: 'g1', title: 'Kho Hà Nội', mascot: null, members: [{ botId: 'b-tin', mascot: 'tin' }] })] }
  expect(buildPalette('h', d, []).groups.some((g) => g.key === 'messages')).toBe(false)
  const r = buildPalette('ha', d, [])
  expect(r.groups.map((g) => g.key)).toEqual(['bots', 'messages', 'memory', 'goto'])
  const g = r.groups[1]!
  expect(g.title).toBe('Tin nhắn')
  expect(g.foot).toEqual(['Đã tìm hết tin nhắn'])
  expect(g.items[0]).toMatchObject({ name: 'Tín', lead: { mascot: 'tin' }, snippet: { text: '…khách Minh Phát…', q: 'ha' }, action: { go: '/app/b-tin#msg-m1@7' } })
  expect(g.items[1]).toMatchObject({ lead: { stack: expect.any(Array) }, sub: expect.stringMatching(/^nhóm · /), action: { go: '/app/g/g1#msg-m2@7' } })
})

const msgGroup = (q: string, over: Partial<PaletteData>) => buildPalette(q, { ...N, ...over }, []).groups.find((g) => g.key === 'messages')

test('Tin nhắn: còn tin cũ thì có dòng "Tìm tiếp tin cũ hơn" sau kết quả; đang tìm, lỗi, chưa thấy đều nói rõ', () => {
  const many = Array.from({ length: 12 }, (_, i) => hit({ messageId: `m${i}` }))
  const more = msgGroup('ha', { messages: many, messageState: 'more' })!
  expect(more.items).toHaveLength(13)
  expect(more.items.at(-1)).toMatchObject({ key: 'msg:more', name: 'Tìm tiếp tin cũ hơn', action: { more: true } })
  expect(more.foot).toEqual([])
  expect(msgGroup('ha', { messages: many, messageState: 'loading' })!.items.at(-1)).toMatchObject({ key: 'msg:more', name: 'Đang tìm tin cũ hơn…' })
  expect(msgGroup('ha', { messages: many, messageState: 'failed' })!.foot).toEqual(['Không tìm tiếp được. Thử lại sau.'])
  const none = msgGroup('ha', { messageState: 'more' })!
  expect(none.items.map((i) => i.key)).toEqual(['msg:more'])
  expect(none.foot).toEqual(['Chưa thấy trong các tin đã quét'])
})

test('Tin nhắn: trang tìm tiếp rỗng thì nút đổi thành dòng mờ tại chỗ; còn tin cũ thì nói đã quét tới đâu', () => {
  const ended = msgGroup('ha', { messages: [hit()], messageState: 'done', messagePage: { hits: 0 } })!
  expect(ended.items.at(-1)).toMatchObject({ key: 'msg:more', name: 'Đã tìm hết tin nhắn', disabled: true })
  expect(ended.foot).toEqual([])
  expect(msgGroup('ha', { messages: [hit()], messageState: 'more', messagePage: { hits: 0, scannedTo: '2025-03-04T05:00:00Z' } })!.foot).toEqual(['Đã quét tới 04/03/2025, chưa thấy thêm'])
})

test('Tin nhắn: tìm hết mà không có gì thì chỉ nói trong nhóm khi còn nhóm khác (không thì câu "Không thấy gì khớp" lo)', () => {
  expect(msgGroup('ha', { messageState: 'done' })).toMatchObject({ items: [], foot: ['Không thấy tin nhắn nào khớp'] })
  expect(buildPalette('zzzz', { ...N, guests: [], messageState: 'done' }, []).groups).toEqual([])
  expect(msgGroup('ha', {})).toBeUndefined()
})
