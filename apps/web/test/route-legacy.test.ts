// Đường cũ còn trong email, tin nhắn, thông báo đã lưu và bookmark: phải mở đúng trang như đường mới.
import { expect, test } from 'vitest'
import { adminPath, appPath, kbLibPath, panelTabOf, parseRoute, skillsPath, tablePath, todayPath, upgradeLegacyPath, workflowPath } from '../src/lib/route.ts'

const PAIRS: Array<[string, string]> = [
  ['/app/hom-nay', '/app/today'], ['/app/lich-viec', '/app/routines'], ['/app/lich-viec/r1', '/app/routines/r1'],
  ['/app/kho-kien-thuc', '/app/knowledge'], ['/app/kho-kien-thuc/c1?tab=gaps', '/app/knowledge/c1?tab=gaps'], ['/app/kho-kien-thuc/c1/s1', '/app/knowledge/c1/s1'],
  ['/app/kho-kien-thuc/c1/trang', '/app/knowledge/c1/pages'], ['/app/kho-kien-thuc/c1/trang/sua/lich-su', '/app/knowledge/c1/pages/sua/history'],
  ['/app/kho-kien-thuc/c1/trang/p1/sua', '/app/knowledge/c1/pages/p1/edit'], ['/app/kho-kien-thuc/c1/trang/p1/de-xuat', '/app/knowledge/c1/pages/p1/proposal'],
  ['/app/kho-kien-thuc/c1/thu-thu', '/app/knowledge/c1/librarian'], ['/admin/kho/c1/thu-thu', '/admin/knowledge/c1/librarian'],
  ['/app/trang-app', '/app/app-pages'], ['/app/trang-app/p1/chia-se', '/app/app-pages/p1/share'], ['/app/trang-app/p1/quy-trinh', '/app/app-pages/p1/workflows'],
  ['/app/bang', '/app/tables'], ['/app/bang/t1/v1?dong=r%201', '/app/tables/t1/v1?row=r%201'], ['/app/workflow/w1/lan-chay/n1', '/app/workflow/w1/runs/n1'],
  ['/app/skills/cua-toi?skill=a', '/app/skills/mine?skill=a'], ['/app/skills/cong-ty', '/app/skills/company'], ['/app/skills/co-san', '/app/skills/builtin'], ['/app/skills/ket-noi', '/app/skills/connections'],
  ['/admin/thanh-vien', '/admin/members'], ['/admin/ket-noi', '/admin/connections'], ['/admin/do-nhan-su', '/admin/member-assets'], ['/admin/danh-gia', '/admin/ratings'],
  ['/admin/ngan-sach?scope=bot&id=b', '/admin/budget?scope=bot&id=b'], ['/admin/bang-gia?missing=1', '/admin/pricing?missing=1'], ['/admin/thong-bao', '/admin/notifications'], ['/admin/nhat-ky', '/admin/audit-log'],
  ['/chia-se/abc', '/share/abc'],
  ['/app/khach', '/app/inbox'], ['/app/khach/t1', '/app/inbox/t1'], ['/app/b1?tab=danh-gia', '/app/b1?tab=ratings'],
]

test.each(PAIRS)('%s mở như %s', (old, next) => {
  expect(upgradeLegacyPath(old)).toBe(next)
  expect(upgradeLegacyPath(next)).toBe(next)
  expect(parseRoute(old)).toEqual(parseRoute(next))
})

test('các hàm sinh đường dẫn trả đường mới', () => {
  expect([todayPath(), adminPath('overview'), adminPath('budget'), skillsPath('mine'), appPath('p1', 'share'), tablePath('t1', null, 'r1'), workflowPath('w1', 'runs'), kbLibPath('c1', { tab: 'librarian' })])
    .toEqual(['/app/today', '/admin', '/admin/budget', '/app/skills/mine', '/app/app-pages/p1/share', '/app/tables/t1?row=r1', '/app/workflow/w1/runs', '/app/knowledge/c1/librarian'])
})

test('?tab=danh-gia cũ vẫn mở tab Đánh giá', () => { expect(panelTabOf('?tab=danh-gia')).toBe('ratings') })
