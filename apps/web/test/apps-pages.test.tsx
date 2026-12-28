import { screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { AppPage, AppVersion } from '@aris/contracts/apps'
import { AppDetailPage } from '../src/pages/AppDetailPage.tsx'
import { AppsPage } from '../src/pages/AppsPage.tsx'
import { ShareSettings } from '../src/apps/ShareSettings.tsx'
import { VersionStrip } from '../src/apps/VersionStrip.tsx'
import { appPath, appsPath, pageListScreen, parseRoute } from '../src/lib/route.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const page = (over: Partial<AppPage> = {}): AppPage => ({
  id: 'p1', botId: 'b1', botName: 'Aris', slug: 'doanh-so', title: 'Doanh số tuần 47', latestVersion: 7, pinnedVersion: 6, public: true, hasPassword: true, expiresAt: null, expired: false,
  embedOrigins: [], viewCount: 128, lastViewedAt: '2026-11-26T01:00:00Z', updatedAt: '2026-11-26T01:00:00Z', archivedAt: null, publicUrl: 'https://app.test/a/KEY123/', ...over,
})
const ver = (n: number, over: Partial<AppVersion> = {}): AppVersion => ({ id: `v${n}`, n, size: 38_000, assetCount: 1, by: { kind: 'bot', runId: 'r1' }, restoredFrom: null, createdAt: '2026-11-20T01:00:00Z', pinned: false, ...over })

function setup(pages: AppPage[], opts: { canManage?: boolean; setShare?: (i: unknown) => unknown; versions?: AppVersion[] } = {}) {
  const f = fakeRpc()
  const botsList = f.rpc.bots.list
  if (opts.canManage === false) f.rpc.bots.list = (async (i: never) => (await botsList(i)).map((b) => ({ ...b, canManage: false }))) as never
  const calls: Array<[string, unknown]> = []
  f.rpc.apps = {
    list: async (i: unknown) => { calls.push(['list', i]); return { items: pages, totalViews: pages.reduce((s, p) => s + p.viewCount, 0) } },
    get: async (i: { pageId: string }) => ({ page: pages.find((p) => p.id === i.pageId) ?? pages[0]!, versions: opts.versions ?? [ver(7), ver(6), ver(5, { restoredFrom: 3 })] }),
    restore: async (i: unknown) => { calls.push(['restore', i]); return { version: 8 } },
    pin: async (i: unknown) => { calls.push(['pin', i]); return { ok: true } },
    setShare: async (i: unknown) => { calls.push(['setShare', i]); if (opts.setShare) return opts.setShare(i); return { page: pages[0]! } },
    rotateKey: async (i: unknown) => { calls.push(['rotateKey', i]); return { publicUrl: 'x' } },
    archive: async (i: unknown) => { calls.push(['archive', i]); return { ok: true } },
    answerPublic: async () => ({ ok: true }),
  } as never
  return { f, calls }
}
afterEach(() => { history.replaceState(null, '', '/') })

test('route: trang-app, chi tiết, chia sẻ', () => {
  expect(appsPath()).toBe('/app/app-pages')
  expect(appPath('p1')).toBe('/app/app-pages/p1')
  expect(appPath('p1', 'share')).toBe('/app/app-pages/p1/share')
  expect(parseRoute('/app/app-pages')).toEqual({ name: 'app', botId: null, page: { kind: 'apps' } })
  expect(parseRoute('/app/app-pages/p1')).toEqual({ name: 'app', botId: null, page: { kind: 'app', pageId: 'p1', tab: 'versions' } })
  expect(parseRoute('/app/app-pages/p1/share')).toEqual({ name: 'app', botId: null, page: { kind: 'app', pageId: 'p1', tab: 'share' } })
  expect(parseRoute('/app/app-pages/p1/la')).toEqual({ name: 'app', botId: null, page: { kind: 'apps' } })
  expect(pageListScreen({ kind: 'apps' })).toBe(true)
  expect(pageListScreen({ kind: 'app', pageId: 'p1', tab: 'versions' })).toBe(false)
})

test('bảng trang: lượt xem căn phải; "—" khi riêng tư; pill hết hạn; dòng tổng', async () => {
  const pages = [
    page({ id: 'p1', title: 'Doanh số tuần 47', hasPassword: true, viewCount: 128 }),
    page({ id: 'p2', title: 'Bảng giá', hasPassword: false, embedOrigins: ['https://a.vn'], viewCount: 2431, pinnedVersion: null }),
    page({ id: 'p3', title: 'Khảo sát', public: false, publicUrl: null, viewCount: 50 }),
    page({ id: 'p4', title: 'Khuyến mãi', expired: true, expiresAt: '2026-10-31T16:59:59Z', viewCount: 905 }),
  ]
  const { f } = setup(pages)
  mountWith(f, <AppsPage />)
  const row = async (t: string) => (await screen.findByText(t)).closest('[role=row]') as HTMLElement
  const r1 = await row('Doanh số tuần 47'), r2 = await row('Bảng giá'), r3 = await row('Khảo sát'), r4 = await row('Khuyến mãi')
  expect(within(r1).getByText('Công khai · mật khẩu')).toBeTruthy()
  expect(within(r1).getByText(/ghim 6/)).toBeTruthy()
  expect(within(r2).getByText('Công khai · nhúng 1 website')).toBeTruthy()
  expect(within(r3).getByText('Riêng')).toBeTruthy()
  expect(within(r3).getByText('—')).toBeTruthy()
  expect(within(r4).getByText(/^Hết hạn \d\d\/\d\d$/)).toBeTruthy()
  const views = within(r2).getByText('2.431')
  expect(views.closest('[role=cell]')?.className).toContain('r')
  // iframe thu nhỏ: sandbox không same-origin, không bắt chuột (qua lớp), id bản lấy từ apps.get
  await waitFor(() => expect(r1.querySelector('iframe')?.getAttribute('src')).toBe('/app-preview/p1/v7'))
  expect(r1.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts allow-modals')
  expect(screen.getByText('4 trang · tổng 3.464 lượt xem từ link công khai')).toBeTruthy()
  // số trên tab
  expect(screen.getByRole('tab', { name: /Công khai/ }).textContent).toContain('2')
  await userEvent.click(screen.getByRole('tab', { name: /Riêng/ }))
  expect(screen.queryByText('Doanh số tuần 47')).toBeNull()
  expect(screen.getByText('1 trang · tổng 0 lượt xem từ link công khai')).toBeTruthy()
})

test('đang tải: hiện "Đang tải…", không hiện câu trống', () => {
  const { f } = setup([])
  f.rpc.apps.list = (() => new Promise(() => {})) as never
  mountWith(f, <AppsPage />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
  expect(screen.queryByText(/Nhờ bot làm một trang|Không có trang nào khớp/)).toBeNull()
})

test('danh sách trống: câu hướng dẫn', async () => {
  const { f } = setup([])
  mountWith(f, <AppsPage />)
  expect(await screen.findByText(/Nhờ bot làm một trang, ví dụ:/)).toBeTruthy()
})

test('"Nhờ bot làm trang" điền sẵn nháp của bot rồi mở chat', async () => {
  const { f } = setup([])
  mountWith(f, <AppsPage />)
  await userEvent.click(await screen.findByRole('button', { name: /Nhờ bot làm trang/ }))
  expect(location.pathname).toBe('/app/b1')
  expect(localStorage.getItem('aris.draft.b1')).toMatch(/trang/)
  localStorage.removeItem('aris.draft.b1')
})

test('dải phiên bản: chấm "trên link" và nhãn "đang ghim" ở bản ghim, "mới nhất" ở bản cuối, ai hay lượt nào viết từng bản', async () => {
  const onPin = vi.fn()
  const p = page()
  const vs = [ver(1), ver(5, { restoredFrom: 3, by: { kind: 'user', name: 'Lê Thu Hà' } }), ver(6, { pinned: true }), ver(7, { by: { kind: 'bot', runId: 'run-abcdef123456' } })]
  const { render } = await import('@testing-library/react')
  render(<VersionStrip page={p} versions={vs} selected={7} onSelect={() => {}} canControl pending={false} onPin={onPin} />)
  expect(screen.getByText('Link công khai đang hiện v6; bot vừa viết v7')).toBeTruthy()
  expect(screen.getByRole('button', { name: /^v6, trên link, đang ghim/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^v7, mới nhất/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: /^v5, từ v3/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^v7.*đang ghim/ })).toBeNull()
  // do ai: người dùng thì tên, bot thì tên bot và lượt
  expect(within(screen.getByRole('button', { name: /^v5/ })).getByText('Lê Thu Hà')).toBeTruthy()
  expect(within(screen.getByRole('button', { name: /^v7/ })).getByText('Bot Aris · lượt run-abcd')).toBeTruthy()
})

test('ghim từ dải bản: ghim bản đang chọn khi chưa phải bản ghim; "Bỏ ghim" khi có bản ghim; chỉ người điều khiển bot', async () => {
  const onPin = vi.fn()
  const vs = [ver(1), ver(5), ver(6, { pinned: true }), ver(7)]
  const { render } = await import('@testing-library/react')
  const { rerender } = render(<VersionStrip page={page()} versions={vs} selected={5} onSelect={() => {}} canControl pending={false} onPin={onPin} />)
  await userEvent.click(screen.getByRole('button', { name: 'Ghim bản v5 lên link' }))
  expect(onPin).toHaveBeenLastCalledWith(5)
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ ghim' }))
  expect(onPin).toHaveBeenLastCalledWith(null)
  // bản đang chọn đã là bản ghim: chỉ còn Bỏ ghim
  rerender(<VersionStrip page={page()} versions={vs} selected={6} onSelect={() => {}} canControl pending={false} onPin={onPin} />)
  expect(screen.queryByRole('button', { name: /^Ghim bản/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Bỏ ghim' })).toBeTruthy()
  // chưa ghim, link hiện bản mới nhất: vẫn ghim được bản mới nhất (giữ link đứng yên khi bot viết tiếp); không có Bỏ ghim
  rerender(<VersionStrip page={page({ pinnedVersion: null })} versions={vs} selected={7} onSelect={() => {}} canControl pending={false} onPin={onPin} />)
  await userEvent.click(screen.getByRole('button', { name: 'Ghim bản v7 lên link' }))
  expect(onPin).toHaveBeenLastCalledWith(7)
  expect(screen.queryByRole('button', { name: 'Bỏ ghim' })).toBeNull()
  // trang riêng: không ghim lên link được
  rerender(<VersionStrip page={page({ public: false, publicUrl: null, pinnedVersion: null })} versions={vs} selected={5} onSelect={() => {}} canControl pending={false} onPin={onPin} />)
  expect(screen.queryByRole('button', { name: /^Ghim bản/ })).toBeNull()
  // chỉ đọc: không có nút nào
  rerender(<VersionStrip page={page()} versions={vs} selected={5} onSelect={() => {}} canControl={false} pending={false} onPin={onPin} />)
  expect(screen.queryByRole('button', { name: /^Ghim bản/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Bỏ ghim' })).toBeNull()
})

test('chi tiết: chọn bản rồi ghim gọi apps.pin; thông tin bản ghi người viết', async () => {
  const { f, calls } = setup([page()], { versions: [ver(7), ver(6, { pinned: true }), ver(5, { by: { kind: 'user', name: 'Lê Thu Hà' } })] })
  mountWith(f, <AppDetailPage pageId="p1" tab="versions" />)
  await userEvent.click(await screen.findByRole('button', { name: /^v5/ }))
  expect(screen.getByRole('complementary', { name: 'Thông tin v5' }).textContent).toContain('Lê Thu Hà')
  await userEvent.click(screen.getByRole('button', { name: 'Ghim bản v5 lên link' }))
  await waitFor(() => expect(calls).toContainEqual(['pin', { pageId: 'p1', n: 5 }]))
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ ghim' }))
  await waitFor(() => expect(calls).toContainEqual(['pin', { pageId: 'p1', n: null }]))
})

test('chi tiết: iframe sandbox, khôi phục gọi apps.restore, người chỉ đọc không có nút ghi', async () => {
  const { f, calls } = setup([page()])
  mountWith(f, <AppDetailPage pageId="p1" tab="versions" />)
  const frame = await screen.findByTitle(/Xem trước Doanh số tuần 47 v7/)
  expect(frame.getAttribute('src')).toBe('/app-preview/p1/v7')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-modals')
  expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
  await userEvent.click(await screen.findByRole('button', { name: /^v6, trên link/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Khôi phục bản này' }))
  await waitFor(() => expect(calls).toContainEqual(['restore', { pageId: 'p1', n: 6 }]))
})

test('chi tiết chỉ đọc: không có Khôi phục, Ghim, Lưu trữ', async () => {
  const { f } = setup([page()], { canManage: false })
  mountWith(f, <AppDetailPage pageId="p1" tab="versions" />)
  await screen.findByTitle(/Xem trước/)
  expect(screen.queryByRole('button', { name: 'Khôi phục bản này' })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Ghim bản/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Bỏ ghim' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Lưu trữ' })).toBeNull()
  expect(screen.getByRole('link', { name: /Mở link công khai/ }).getAttribute('href')).toBe('https://app.test/a/KEY123/')
})

test('ShareSettings: origin sai báo dòng; Thu hồi hỏi lại rồi gọi setShare({ public: false })', async () => {
  const err = Object.assign(new Error('Dòng 2: địa chỉ không hợp lệ.'), { code: 'BAD_REQUEST' })
  const { f, calls } = setup([page({ hasPassword: false })], { setShare: (i) => { if ((i as { embedOrigins?: string[] }).embedOrigins) throw err; return { page: page({ public: false, publicUrl: null }) } } })
  mountWith(f, <ShareSettings page={page({ hasPassword: false })} canControl onChanged={() => {}} />)
  await userEvent.type(screen.getByLabelText(/Website được nhúng/), 'https://an-phat.vn{enter}{enter}khong-hop-le')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Dòng 2: địa chỉ không hợp lệ.')
  // gửi nguyên các dòng, kể cả dòng trống
  const sent = calls.find((c) => c[0] === 'setShare')![1] as { embedOrigins: string[] }
  expect(sent.embedOrigins).toEqual(['https://an-phat.vn', '', 'khong-hop-le'])
  // Thu hồi: hỏi lại, chưa gọi
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi link' }))
  expect(calls.filter((c) => c[0] === 'setShare' && (c[1] as { public?: boolean }).public === false)).toHaveLength(0)
  const dlg = screen.getByRole('alertdialog')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Thu hồi' }))
  await waitFor(() => expect(calls).toContainEqual(['setShare', { pageId: 'p1', public: false }]))
})

test('ShareSettings: mật khẩu tối thiểu 8 ký tự mới lưu; chỉ đọc thì không có nút lưu', async () => {
  const { f, calls } = setup([page({ hasPassword: false })])
  mountWith(f, <ShareSettings page={page({ hasPassword: false })} canControl onChanged={() => {}} />)
  await userEvent.click(screen.getByLabelText('Cần mật khẩu'))
  const save = screen.getByRole('button', { name: 'Lưu thay đổi' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  await userEvent.type(screen.getByLabelText(/Mật khẩu \(8/), 'matkhau123')
  expect(save.disabled).toBe(false)
  await userEvent.click(save)
  await waitFor(() => expect(calls.find((c) => c[0] === 'setShare')![1]).toMatchObject({ pageId: 'p1', password: 'matkhau123', embedOrigins: [] }))
  // mật khẩu bị xoá khỏi ô sau khi gửi
  await waitFor(() => expect((screen.getByLabelText(/Mật khẩu \(8/) as HTMLInputElement).value).toBe(''))
})

test('ShareSettings chỉ đọc', () => {
  const { f } = setup([page()])
  mountWith(f, <ShareSettings page={page()} canControl={false} onChanged={() => {}} />)
  expect(screen.queryByRole('button', { name: 'Lưu thay đổi' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Thu hồi link' })).toBeNull()
  expect(screen.getByText(/Chỉ chủ bot hoặc quản trị đổi được chia sẻ/)).toBeTruthy()
})

test('trang hết hạn: tab Chia sẻ ghi "Đã hết hạn", header không có link mở', async () => {
  const p = page({ expired: true, expiresAt: '2026-10-31T16:59:59Z' })
  const { f } = setup([p])
  mountWith(f, <AppDetailPage pageId="p1" tab="versions" />)
  await screen.findByTitle(/Xem trước/)
  expect(screen.queryByRole('link', { name: /Mở link công khai/ })).toBeNull()
  expect(screen.getByText('Đã hết hạn')).toBeTruthy()
  const { cleanup } = await import('@testing-library/react')
  cleanup()
  mountWith(setup([p]).f, <ShareSettings page={p} canControl onChanged={() => {}} />)
  expect(screen.getByText('Đã hết hạn')).toBeTruthy()
  expect(screen.queryByText('Đang bật')).toBeNull()
})

test('ShareSettings: không đổi hạn thì không gửi expiresAt (lưu việc khác trên trang đã hết hạn vẫn được); đổi hạn thì gửi', async () => {
  const p = page({ hasPassword: false, expired: true, expiresAt: '2026-10-31T16:59:59Z' })
  const { f, calls } = setup([p])
  mountWith(f, <ShareSettings page={p} canControl onChanged={() => {}} />)
  await userEvent.type(screen.getByLabelText(/Website được nhúng/), 'https://an-phat.vn')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }))
  await waitFor(() => expect(calls.filter((c) => c[0] === 'setShare')).toHaveLength(1))
  expect(calls.find((c) => c[0] === 'setShare')![1]).not.toHaveProperty('expiresAt')
  await userEvent.click(screen.getByLabelText('Không hết hạn'))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }))
  await waitFor(() => expect(calls.filter((c) => c[0] === 'setShare')).toHaveLength(2))
  expect(calls.filter((c) => c[0] === 'setShare')[1]![1]).toMatchObject({ expiresAt: null })
})
