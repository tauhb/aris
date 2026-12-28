import { expect, test } from 'vitest'
import { adminKbPath, kbLibPath, MOVED_SETTINGS, pageListScreen, parseRoute, panelTabOf, ratingsTabPath, sealedViewOf, searchWithoutTab, searchWithoutView, todayPath, viewUserOf } from '../src/lib/route.ts'

test('/app/g/:id là trang nhóm, không phải bot tên g', () => {
  expect(parseRoute('/app/g/g1')).toEqual({ name: 'app', botId: null, groupId: 'g1' })
  expect(parseRoute('/app/b1')).toEqual({ name: 'app', botId: 'b1', view: undefined })
})

test('query xem: người có thread đang xem; bỏ xem giữ các query khác', () => {
  expect(viewUserOf('?xem=u-lan')).toBe('u-lan')
  expect(viewUserOf('?settings=space')).toBeNull()
  expect(viewUserOf('?xem=')).toBeNull()
  expect(searchWithoutView('?xem=u-lan&settings=space')).toBe('?settings=space')
  expect(searchWithoutView('?xem=u-lan')).toBe('')
})

test('parseRoute: /admin → tong-quan; /admin/skill; mục lạ về tong-quan', () => {
  expect(parseRoute('/admin')).toEqual({ name: 'admin', section: 'overview' })
  expect(parseRoute('/admin/skill')).toEqual({ name: 'admin', section: 'skill' })
  expect(parseRoute('/admin/plugin-api')).toEqual({ name: 'admin', section: 'plugin-api' })
  expect(parseRoute('/admin/connections')).toEqual({ name: 'admin', section: 'connections' })
  expect(parseRoute('/admin/xyz')).toEqual({ name: 'admin', section: 'overview' })
})

test('hộp thư khách: /app/inbox và /app/inbox/<id>', () => {
  expect(parseRoute('/app/inbox')).toEqual({ name: 'app', botId: null, inbox: { threadId: null } })
  expect(parseRoute('/app/inbox/t-1')).toEqual({ name: 'app', botId: null, inbox: { threadId: 't-1' } })
  expect(parseRoute('/app/b1')).toEqual({ name: 'app', botId: 'b1', view: undefined })
})

test('GĐ 7 P1: trang riêng /app/routines, /app/memory, /app/skills; đường lạ về trang không id', () => {
  const app = (page: unknown) => ({ name: 'app', botId: null, page })
  expect(parseRoute('/app/routines')).toEqual(app({ kind: 'routines', id: null }))
  expect(parseRoute('/app/routines/r1')).toEqual(app({ kind: 'routines', id: 'r1' }))
  expect(parseRoute('/app/routines/r1/x')).toEqual(app({ kind: 'routines', id: null }))
  expect(parseRoute('/app/memory')).toEqual(app({ kind: 'memory', scope: null, id: null }))
  expect(parseRoute('/app/memory/space/s1')).toEqual(app({ kind: 'memory', scope: 'space', id: 's1' }))
  expect(parseRoute('/app/memory/bot/b1')).toEqual(app({ kind: 'memory', scope: 'bot', id: 'b1' }))
  expect(parseRoute('/app/memory/xyz/b1')).toEqual(app({ kind: 'memory', scope: null, id: null }))
  expect(parseRoute('/app/skills')).toEqual(app({ kind: 'skills', section: null }))
  expect(parseRoute('/app/skills/connections')).toEqual(app({ kind: 'skills', section: 'connections' }))
  expect(parseRoute('/app/skills/xyz')).toEqual(app({ kind: 'skills', section: null }))
  expect(parseRoute('/app/memoryx')).toEqual({ name: 'app', botId: 'memoryx', view: undefined })
  expect(parseRoute('/app/b1')).toEqual({ name: 'app', botId: 'b1', view: undefined })
  expect(pageListScreen({ kind: 'skills', section: null })).toBe(true)
  expect(pageListScreen({ kind: 'skills', section: 'plugin' })).toBe(false)
  expect(pageListScreen({ kind: 'routines', id: null })).toBe(true)
  expect(pageListScreen({ kind: 'memory', scope: 'bot', id: 'b1' })).toBe(false)
  expect(MOVED_SETTINGS).toEqual({ skills: '/app/skills/mine', connections: '/app/skills/connections', memory: '/app/memory', routines: '/app/routines' })
})

test('NC6: /admin/knowledge/<bộ>[/<nguồn>] là mục Kho của quản trị kèm bộ và nguồn', () => {
  expect(parseRoute('/admin/knowledge')).toEqual({ name: 'admin', section: 'knowledge' })
  expect(parseRoute('/admin/knowledge/ko1')).toEqual({ name: 'admin', section: 'knowledge', kb: { collectionId: 'ko1', sourceId: null, sub: null } })
  expect(parseRoute('/admin/knowledge/ko1/s1')).toEqual({ name: 'admin', section: 'knowledge', kb: { collectionId: 'ko1', sourceId: 's1', sub: null } })
  expect(parseRoute('/admin/skill/x')).toEqual({ name: 'admin', section: 'skill' })
  expect(adminKbPath({ collectionId: 'ko1', sourceId: 's1' })).toBe('/admin/knowledge/ko1/s1')
})

test('NC21a: /app/today là trang Hôm nay, màn danh sách trên điện thoại', () => {
  expect(todayPath()).toBe('/app/today')
  expect(parseRoute('/app/today')).toEqual({ name: 'app', botId: null, page: { kind: 'today' } })
  expect(parseRoute('/app/today/la')).toEqual({ name: 'app', botId: null, page: { kind: 'today' } })
  expect(pageListScreen({ kind: 'today' })).toBe(true)
})

test('NC6b: đường dẫn Thủ thư ở trang Kho và trang Quản trị', () => {
  expect(parseRoute('/app/knowledge/k1/pages')).toMatchObject({ page: { kind: 'kb', collectionId: 'k1', sourceId: null, sub: { tab: 'pages' } } })
  expect(parseRoute('/app/knowledge/k1/librarian')).toMatchObject({ page: { kind: 'kb', collectionId: 'k1', sub: { tab: 'librarian' } } })
  expect(parseRoute('/app/knowledge/k1/pages/p1')).toMatchObject({ page: { kind: 'kb', collectionId: 'k1', sub: { page: 'p1', view: 'read' } } })
  expect(parseRoute('/app/knowledge/k1/pages/p1/proposal')).toMatchObject({ page: { sub: { page: 'p1', view: 'proposal' } } })
  expect(parseRoute('/app/knowledge/k1/review/r1')).toMatchObject({ page: { sub: { review: 'r1' } } })
  expect(parseRoute('/app/knowledge/k1/s9')).toMatchObject({ page: { kind: 'kb', collectionId: 'k1', sourceId: 's9', sub: null } })
  expect(parseRoute('/admin/knowledge/k1/pages/p1/history')).toMatchObject({ name: 'admin', section: 'knowledge', kb: { collectionId: 'k1', sourceId: null, sub: { page: 'p1', view: 'history' } } })
  expect(parseRoute('/admin/knowledge/k1/s9')).toMatchObject({ kb: { collectionId: 'k1', sourceId: 's9', sub: null } })
  expect(kbLibPath('k1', { page: 'p1', view: 'edit' })).toBe('/app/knowledge/k1/pages/p1/edit')
  expect(kbLibPath('k1', { tab: 'librarian' }, true)).toBe('/admin/knowledge/k1/librarian')
  expect(kbLibPath('k1', { review: 'r1' })).toBe('/app/knowledge/k1/review/r1')
})

test('query tab=ratings mở tab Đánh giá; bỏ tab giữ query khác', () => {
  expect(panelTabOf('?tab=ratings')).toBe('ratings')
  expect(panelTabOf('?tab=gaps')).toBeNull()
  expect(panelTabOf('')).toBeNull()
  expect(ratingsTabPath('b1')).toBe('/app/b1?tab=ratings')
  expect(searchWithoutTab('?tab=ratings&xem=u1')).toBe('?xem=u1')
  expect(searchWithoutTab('?tab=ratings')).toBe('')
})

test('?sealed=: cuộc mật đang mở; sang bot khác hay về thread của mình thì bỏ', () => {
  expect(sealedViewOf('?sealed=t-mat')).toBe('t-mat')
  expect(sealedViewOf('?sealed=')).toBeNull()
  expect(sealedViewOf('')).toBeNull()
  expect(searchWithoutView('?sealed=t-mat&settings=space')).toBe('?settings=space')
})
