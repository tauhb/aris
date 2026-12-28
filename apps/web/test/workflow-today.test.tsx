// NC19 Task 27: thẻ duyệt workflow ở trang Hôm nay.
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { TodayOverview } from '@aris/contracts'
import type { WorkflowApprovalView } from '@aris/contracts/workflows'
import { TodayPage } from '../src/pages/TodayPage.tsx'
import { clearApprovalDrafts, timeLeft } from '../src/today/WorkflowApprovalsBlock.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

afterEach(() => { vi.useRealTimers(); clearApprovalDrafts(); history.replaceState(null, '', '/'); localStorage.clear() })

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
const card = (over: Partial<WorkflowApprovalView> = {}): WorkflowApprovalView => ({
  id: 'ap1', workflowId: 'w1', workflowName: 'Duyệt giá', stepName: 'Chờ sếp duyệt', runId: 'r1', proposal: 'Giảm 10% cho An Phát',
  choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], expiresAt: inHours(50), writes: [], decision: null, decidedBy: null, decidedAt: null, ...over,
})
const overview = (list: WorkflowApprovalView[]): TodayOverview => ({
  enabled: true, mine: true, isAdmin: false, night: null, report: null, cards: [], suggestions: [], openWork: [], badge: list.filter((x) => !x.decision).length, watches: [], watchItems: [], workflowApprovals: list,
})
const mount = (list: WorkflowApprovalView[]) => {
  const f = fakeRpc({ todayOverview: overview(list) })
  mountWith(f, <TodayPage />)
  return f
}
const decides = (f: ReturnType<typeof fakeRpc>) => f.calls.filter((c) => c[0] === 'workflows.approvals.decide')
const overviews = (f: ReturnType<typeof fakeRpc>) => f.calls.filter((c) => c[0] === 'today.overview').length

test('thẻ workflow: chip, tên workflow · tên bước, đề xuất sửa được, nút theo choices, còn bao lâu, link Xem lần chạy', async () => {
  mount([card()])
  const sec = await screen.findByRole('region', { name: 'Workflow chờ bạn duyệt' })
  expect(within(sec).getByText('Workflow chờ duyệt', { selector: '.wfa-chip' })).toBeTruthy()
  expect(within(sec).getByText('Duyệt giá · Chờ sếp duyệt')).toBeTruthy()
  const ta = within(sec).getByRole('textbox', { name: /Đề xuất/ }) as HTMLTextAreaElement
  expect(ta.value).toBe('Giảm 10% cho An Phát')
  const ok = within(sec).getByRole('button', { name: 'Duyệt' })
  expect(ok.className).toContain('btn-primary')
  expect(within(sec).getByRole('button', { name: 'Từ chối' }).className).not.toContain('btn-primary')
  expect(within(sec).getByText('Còn 2 ngày 2 giờ')).toBeTruthy()
  const link = within(sec).getByRole('link', { name: 'Xem lần chạy' }) as HTMLAnchorElement
  expect(link.getAttribute('href')).toBe('/app/workflow/w1/runs/r1')
  // không hiện trạng thái "Không có gì cần bạn" khi chỉ có thẻ workflow
  expect(screen.queryByText('Không có gì cần bạn')).toBeNull()
})

test('bấm Duyệt gửi decide kèm đề xuất đã sửa; xong thành "Đã chọn Duyệt lúc HH:mm" và giữ nguyên sau khi tải lại', async () => {
  const f = mount([card()])
  const ta = await screen.findByRole('textbox', { name: /Đề xuất/ })
  await userEvent.clear(ta)
  await userEvent.type(ta, 'Giảm 5%')
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  await waitFor(() => expect(screen.getByText(/Đã chọn Duyệt lúc \d{2}:\d{2}/)).toBeTruthy())
  expect(decides(f)).toEqual([['workflows.approvals.decide', { approvalId: 'ap1', choice: 'approve', proposal: 'Giảm 5%' }]])
  expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: /Đề xuất/ })).toBeNull()
  // dấu đến từ dữ liệu máy chủ (thẻ đã quyết còn trong danh sách), không chỉ trạng thái cục bộ
  expect(f.calls.filter((c) => c[0] === 'today.overview').length).toBeGreaterThan(1)
})

test('không sửa đề xuất thì không gửi proposal; chọn nút thứ hai gửi đúng key', async () => {
  const f = mount([card()])
  await userEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  await screen.findByText(/Đã chọn Từ chối lúc/)
  const [, body] = decides(f)[0]!
  expect(body).toEqual({ approvalId: 'ap1', choice: 'reject' })
})

test('thẻ đã quyết trong danh sách (sau khi tải lại trang) vẫn hiện "Đã chọn … lúc HH:mm" kèm người quyết khi không phải mình', async () => {
  mount([card({ decision: 'reject', decidedAt: (() => { const d = new Date(); d.setHours(9, 5, 0, 0); return d.toISOString() })(), decidedBy: { id: 'u-khac', name: 'Chị Lan' } })])
  expect(await screen.findByText('Đã chọn Từ chối lúc 09:05 · Chị Lan')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Xem lần chạy' })).toBeTruthy()
})

test('khoá nút tới khi danh sách mới về: bấm đúp chỉ gửi một lần, nút khoá cho tới khi tải lại xong', async () => {
  const f = mount([card()])
  await screen.findByRole('button', { name: 'Duyệt' })
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const base = f.rpc.today.overview
  f.rpc.today.overview = (async () => { await gate; return base() }) as never
  await userEvent.dblClick(screen.getByRole('button', { name: 'Duyệt' }))
  await waitFor(() => expect(decides(f)).toHaveLength(1))
  // decide đã xong nhưng danh sách chưa về: vẫn khoá, không có "Đã chọn"
  await screen.findByText(/Đã gửi Duyệt/)
  expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull()
  expect(screen.queryByText(/Đã chọn Duyệt lúc/)).toBeNull()
  release()
  await screen.findByText(/Đã chọn Duyệt lúc/)
  expect(decides(f)).toHaveLength(1)
})

test('lỗi mạng khi decide là "chưa rõ": báo chưa rõ, tải lại, thẻ vẫn bấm lại được', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async (i: unknown) => { f.calls.push(['workflows.approvals.decide', i]); throw new TypeError('Failed to fetch') }) as never
  await screen.findByRole('button', { name: 'Duyệt' })
  const n0 = overviews(f)
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toMatch(/Chưa rõ/)
  expect(alert.textContent).not.toMatch(/Failed to fetch/)
  await waitFor(() => expect(overviews(f)).toBeGreaterThan(n0))
  // bấm lại sau "chưa rõ" gửi lại được
  await waitFor(() => expect(screen.getByRole('button', { name: 'Duyệt' }).getAttribute('aria-disabled')).not.toBe('true'))
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  await waitFor(() => expect(decides(f)).toHaveLength(2))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Duyệt' }).getAttribute('aria-disabled')).not.toBe('true'))
})

test('CONFLICT: hiện "Đã có người quyết định" và tải lại; thẻ đã mất khỏi danh sách vẫn giữ dòng báo', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async (i: unknown) => {
    f.calls.push(['workflows.approvals.decide', i])
    f.data.todayOverview = overview([]) // người khác quyết xong, thẻ đóng, không còn trong danh sách
    throw Object.assign(new Error('conflict'), { code: 'CONFLICT' })
  }) as never
  const n0 = overviews(f)
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  await screen.findByText(/Đã có người quyết định/)
  await waitFor(() => expect(overviews(f)).toBeGreaterThan(n0))
  expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull()
  expect(screen.getByText(/Đã có người quyết định/)).toBeTruthy()
})

test('lỗi có mã không lọt tiếng Anh: FORBIDDEN mặc định thành câu tiếng Việt', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async () => { throw Object.assign(new Error('forbidden'), { code: 'FORBIDDEN' }) }) as never
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).not.toMatch(/forbidden/i)
  expect(alert.textContent).toMatch(/quyền/)
})

test('đang sửa đề xuất thì danh sách tự tải lại (thẻ khác được quyết) không làm mất chữ đã gõ', async () => {
  const f = mount([card(), card({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2', proposal: 'Hoàn 200k' })])
  const tas = await screen.findAllByRole('textbox', { name: /Đề xuất/ })
  await userEvent.type(tas[0]!, ' (đã sửa)')
  const before = overviews(f)
  const second = screen.getByRole('textbox', { name: /Hoàn tiền/ })
  expect(second).toBeTruthy()
  await userEvent.click(within(screen.getByRole('article', { name: /Hoàn tiền/ })).getByRole('button', { name: 'Duyệt' }))
  await waitFor(() => expect(overviews(f)).toBeGreaterThan(before))
  await screen.findByText(/Đã chọn Duyệt lúc/)
  expect((screen.getByRole('textbox', { name: /Duyệt giá/ }) as HTMLTextAreaElement).value).toBe('Giảm 10% cho An Phát (đã sửa)')
})

test('thẻ quá hạn không bấm được; còn dưới một ngày tính theo giờ', async () => {
  mount([card({ expiresAt: inHours(5) }), card({ id: 'ap2', workflowName: 'Cũ', expiresAt: new Date(Date.now() - 1000).toISOString() })])
  expect(await screen.findByText('Còn 5 giờ')).toBeTruthy()
  const old = screen.getByRole('article', { name: /Cũ/ })
  expect(within(old).getByText('Đã hết hạn')).toBeTruthy()
  expect((within(old).getByRole('button', { name: 'Duyệt' }) as HTMLButtonElement).disabled).toBe(true)
})


// ---------- vòng sửa 1 ----------

const typed = (name: RegExp) => screen.findByRole('textbox', { name })

test('I2: đề xuất đang sửa còn nguyên khi rời trang rồi quay lại (đi Xem lần chạy rồi về)', async () => {
  mount([card()])
  const ta = await typed(/Đề xuất/)
  await userEvent.type(ta, ' (sửa dở)')
  cleanup()
  mount([card()])
  expect(((await typed(/Đề xuất/)) as HTMLTextAreaElement).value).toBe('Giảm 10% cho An Phát (sửa dở)')
})

test('I2: thẻ biến mất khi đang gõ (hết hạn, huỷ, người khác quyết): dòng báo kèm chữ đã gõ, chỉ đọc để chép', async () => {
  const f = mount([card(), card({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2' })])
  const tas = await screen.findAllByRole('textbox', { name: /Đề xuất/ })
  await userEvent.type(tas[0]!, ' xin thêm 2%')
  // thẻ 1 bị đóng phía máy chủ; thẻ 2 được quyết nên danh sách tải lại
  f.data.todayOverview = overview([card({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2', decision: 'approve', decidedAt: new Date().toISOString(), decidedBy: { id: 'u1', name: 'Minh Anh' } })])
  await userEvent.click(within(screen.getByRole('article', { name: /Hoàn tiền/ })).getByRole('button', { name: 'Duyệt' }))
  const kept = await screen.findByRole('textbox', { name: /Chữ bạn đã soạn/ }) as HTMLTextAreaElement
  expect(kept.readOnly).toBe(true)
  expect(kept.value).toBe('Giảm 10% cho An Phát xin thêm 2%')
  expect(screen.getByText('Workflow đã đóng', { selector: '.wfa-chip' })).toBeTruthy()
})

test('I2: người khác quyết trong lúc mình gõ: thẻ hiện kết quả và giữ chữ đã gõ chỉ đọc', async () => {
  const f = mount([card()])
  await userEvent.type(await typed(/Đề xuất/), ' (bản của tôi)')
  f.data.todayOverview = overview([card({ decision: 'reject', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-khac', name: 'Chị Lan' } })])
  f.rpc.workflows.approvals.decide = (async () => { throw Object.assign(new Error('Đã có người quyết định'), { code: 'CONFLICT' }) }) as never
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  await screen.findByText(/Đã chọn Từ chối lúc \d{2}:\d{2} · Chị Lan/)
  const mine = screen.getByRole('textbox', { name: /Chữ bạn đã soạn/ }) as HTMLTextAreaElement
  expect(mine.readOnly).toBe(true)
  expect(mine.value).toBe('Giảm 10% cho An Phát (bản của tôi)')
})

test('I3: thẻ còn 40 giây hết hạn khi trang đang mở: tự khoá nút và đổi chữ, không cần tải lại', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  mount([card({ expiresAt: new Date(Date.now() + 40_000).toISOString() })])
  expect(await screen.findByText('Còn 1 phút')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(65_000) })
  expect(screen.getByText('Đã hết hạn')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Duyệt' }) as HTMLButtonElement).disabled).toBe(true)
})

test('I4a: đứt mạng nhưng quyết định đã ghi: sau khi tải lại chỉ còn "Đã chọn", không còn dòng "Chưa rõ", tiêu điểm sang dòng kết quả', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async () => {
    f.data.todayOverview = overview([card({ decision: 'approve', decidedAt: new Date().toISOString(), decidedBy: { id: 'u1', name: 'Minh Anh' } })])
    throw new TypeError('Failed to fetch')
  }) as never
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  const done = await screen.findByText(/Đã chọn Duyệt lúc/)
  expect(screen.queryByRole('alert')).toBeNull()
  await waitFor(() => expect(document.activeElement).toBe(done))
})

test('I4b: gửi quyết định thành công nhưng tải lại danh sách hỏng: hiện "Đã gửi Duyệt", không còn nút để bấm lại', async () => {
  const f = mount([card()])
  await screen.findByRole('button', { name: 'Duyệt' })
  f.rpc.today.overview = (async () => { throw new TypeError('Failed to fetch') }) as never
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  await screen.findByText(/Đã gửi Duyệt/)
  expect(screen.queryByRole('button', { name: 'Duyệt' })).toBeNull()
  expect(decides(f)).toHaveLength(1)
})

test('I4c: CONFLICT mà người quyết chính là mình (tab khác): không báo "Đã có người quyết định"', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async () => {
    f.data.todayOverview = overview([card({ decision: 'approve', decidedAt: new Date().toISOString(), decidedBy: { id: 'u1', name: 'Minh Anh' } })])
    throw Object.assign(new Error('Đã có người quyết định'), { code: 'CONFLICT' })
  }) as never
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  await screen.findByText(/Đã chọn Duyệt lúc/)
  expect(screen.queryByText(/Đã có người quyết định/)).toBeNull()
})

test('I5: CONFLICT thẻ còn trong danh sách do người khác quyết: hiện kết quả của họ; CONFLICT lời "Đã hết hạn duyệt" giữ nguyên lời', async () => {
  const f = mount([card(), card({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2' })])
  f.rpc.workflows.approvals.decide = (async (i: { approvalId: string }) => {
    if (i.approvalId === 'ap1') { f.data.todayOverview = overview([card({ decision: 'reject', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-khac', name: 'Chị Lan' } }), card({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2' })]); throw Object.assign(new Error('Đã có người quyết định'), { code: 'CONFLICT' }) }
    f.data.todayOverview = overview([card({ decision: 'reject', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-khac', name: 'Chị Lan' } })])
    throw Object.assign(new Error('Đã hết hạn duyệt'), { code: 'CONFLICT' })
  }) as never
  await userEvent.click(within(await screen.findByRole('article', { name: /Duyệt giá/ })).getByRole('button', { name: 'Duyệt' }))
  await screen.findByText(/Đã chọn Từ chối lúc \d{2}:\d{2} · Chị Lan/)
  await userEvent.click(within(screen.getByRole('article', { name: /Hoàn tiền/ })).getByRole('button', { name: 'Duyệt' }))
  const g = await screen.findByText('Đã hết hạn duyệt')
  await waitFor(() => expect(document.activeElement).toBe(g))
  expect(screen.getByText('Workflow đã đóng', { selector: '.wfa-chip' })).toBeTruthy()
})

test('M3: NOT_FOUND và FORBIDDEN khi quyết cũng giữ dòng báo khi thẻ rời danh sách; không "Không có gì cần bạn" cùng dòng báo', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async () => { f.data.todayOverview = overview([]); throw Object.assign(new Error('Không tìm thấy thẻ duyệt'), { code: 'NOT_FOUND' }) }) as never
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  await screen.findByText('Không tìm thấy thẻ duyệt')
  expect(screen.queryByText('Không có gì cần bạn')).toBeNull()
})

test('M7: xoá hết đề xuất đã có nội dung thì khoá nút và báo; M10: dòng kết quả có sẵn từ máy chủ không phải role=status', async () => {
  mount([card()])
  await userEvent.clear(await typed(/Đề xuất/))
  expect(screen.getByRole('button', { name: 'Duyệt' }).getAttribute('aria-disabled')).toBe('true')
  expect(screen.getByText(/Đề xuất đang trống/)).toBeTruthy()
  cleanup(); clearApprovalDrafts()
  mount([card({ decision: 'approve', decidedAt: new Date().toISOString(), decidedBy: { id: 'u1', name: 'Minh Anh' } })])
  const done = await screen.findByText(/Đã chọn Duyệt/)
  expect(done.getAttribute('role')).toBeNull()
})

test('M9: 502/504 coi như chưa rõ, không lọt chữ tiếng Anh', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async () => { throw Object.assign(new Error('bad gateway'), { code: 'BAD_GATEWAY' }) }) as never
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  const a = await screen.findByRole('alert')
  expect(a.textContent).toMatch(/Chưa rõ/)
  expect(a.textContent).not.toMatch(/bad gateway/i)
})

test('M11: thẻ quyết hôm qua ghi "hôm qua", xa hơn ghi ngày', async () => {
  const y = new Date(Date.now() - 86_400_000); y.setHours(9, 5, 0, 0)
  const old = new Date(Date.now() - 5 * 86_400_000); old.setHours(8, 30, 0, 0)
  mount([card({ decision: 'approve', decidedAt: y.toISOString() }), card({ id: 'ap2', workflowName: 'Cũ', decision: 'approve', decidedAt: old.toISOString() })])
  expect(await screen.findByText('Đã chọn Duyệt hôm qua lúc 09:05')).toBeTruthy()
  const dd = `${String(old.getDate()).padStart(2, '0')}/${String(old.getMonth() + 1).padStart(2, '0')}`
  expect(screen.getByText(`Đã chọn Duyệt ngày ${dd} lúc 08:30`)).toBeTruthy()
})

test('timeLeft: không làm tròn xuống ngày (sắp tròn 72 giờ thì là 3 ngày, không phải 2), tròn ngày thì chỉ nói ngày', () => {
  const now = Date.UTC(2026, 11, 3, 0, 0, 0)
  const at = (h: number, m = 0) => new Date(now + (h * 60 + m) * 60_000).toISOString()
  expect(timeLeft(at(71, 59), now)).toBe('Còn 3 ngày')
  expect(timeLeft(at(70, 30), now)).toBe('Còn 2 ngày 23 giờ')
  expect(timeLeft(at(72), now)).toBe('Còn 3 ngày')
  expect(timeLeft(at(24), now)).toBe('Còn 1 ngày')
  expect(timeLeft(at(25), now)).toBe('Còn 1 ngày 1 giờ')
  expect(timeLeft(at(5), now)).toBe('Còn 5 giờ')
})


// ---------- vòng sửa 2 ----------

test('N1: nháp khoá theo người: người khác đăng nhập cùng trình duyệt không thấy chữ đã gõ; clearApprovalDrafts (đăng xuất) xoá hết', async () => {
  mount([card()])
  await userEvent.type(await typed(/Đề xuất/), ' (của u1)')
  cleanup()
  const f2 = fakeRpc({ todayOverview: overview([card()]) })
  f2.rpc.me.get = (async () => ({ user: { id: 'u2', name: 'Người khác', email: 'k@x.vn' }, org: { id: 'o1', name: 'An Phát' }, role: 'member', timezone: 'Asia/Ho_Chi_Minh', chatShare: true })) as never
  mountWith(f2, <TodayPage />)
  expect(((await typed(/Đề xuất/)) as HTMLTextAreaElement).value).toBe('Giảm 10% cho An Phát')
  cleanup()
  clearApprovalDrafts()
  mount([card()])
  expect(((await typed(/Đề xuất/)) as HTMLTextAreaElement).value).toBe('Giảm 10% cho An Phát')
})

test('N1: Shell gọi clearApprovalDrafts khi đăng xuất', async () => {
  const src = (await import('node:fs')).readFileSync((await import('node:path')).join(__dirname, '../src/shell/Shell.tsx'), 'utf8')
  expect(src).toMatch(/const signOut = async \(\) => \{[^\n]*clearApprovalDrafts\(\)/)
})

test('N2: thẻ khác biến mất khi đang gõ ở thẻ 2: dòng báo không giật tiêu điểm khỏi ô đang gõ', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const f = mount([card(), card({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2', proposal: 'Hoàn 200k' })])
  const tas = await screen.findAllByRole('textbox', { name: /Đề xuất/ })
  await userEvent.type(tas[0]!, ' a')
  const second = screen.getByRole('textbox', { name: /Hoàn tiền/ })
  await userEvent.type(second, ' b')
  f.data.todayOverview = overview([card({ id: 'ap2', workflowName: 'Hoàn tiền', runId: 'r2', proposal: 'Hoàn 200k' })])
  await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
  await screen.findByRole('textbox', { name: /Chữ bạn đã soạn/ })
  expect(document.activeElement).toBe(second)
})

test('m1: thẻ đóng khi người dùng ở trang khác: về lại Hôm nay vẫn có dòng báo kèm chữ đã soạn', async () => {
  mount([card()])
  await userEvent.type(await typed(/Đề xuất/), ' (sửa dở)')
  cleanup()
  mount([])
  const kept = await screen.findByRole('textbox', { name: /Chữ bạn đã soạn/ }) as HTMLTextAreaElement
  expect(kept.value).toBe('Giảm 10% cho An Phát (sửa dở)')
  expect(screen.getByText('Workflow đã đóng', { selector: '.wfa-chip' })).toBeTruthy()
  expect(screen.queryByText('Không có gì cần bạn')).toBeNull()
})

test('m2: sau "chưa rõ" thẻ còn mở rồi người khác quyết: thẻ kết quả giữ chữ đã gõ và không có role=status; người quyết là mình thì xoá nháp', async () => {
  const f = mount([card()])
  await userEvent.type(await typed(/Đề xuất/), ' (x)')
  f.rpc.workflows.approvals.decide = (async () => { throw new TypeError('Failed to fetch') }) as never
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  await screen.findByRole('alert')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Duyệt' }).getAttribute('aria-disabled')).not.toBe('true'))
  f.rpc.workflows.approvals.decide = (async () => {
    f.data.todayOverview = overview([card({ decision: 'reject', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-khac', name: 'Chị Lan' } })])
    throw Object.assign(new Error('Đã có người quyết định'), { code: 'CONFLICT' })
  }) as never
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  const done = await screen.findByText(/Đã chọn Từ chối/)
  expect(done.getAttribute('role')).toBeNull()
  expect(((await screen.findByRole('textbox', { name: /Chữ bạn đã soạn/ })) as HTMLTextAreaElement).value).toContain('(x)')
})

test('m2: thẻ đã quyết bởi chính mình (sau chưa rõ) không giữ khung "Chữ bạn đã soạn"', async () => {
  const f = mount([card()])
  await userEvent.type(await typed(/Đề xuất/), ' (x)')
  f.rpc.workflows.approvals.decide = (async () => {
    f.data.todayOverview = overview([card({ decision: 'approve', decidedAt: new Date().toISOString(), decidedBy: { id: 'u1', name: 'Minh Anh' } })])
    throw new TypeError('Failed to fetch')
  }) as never
  await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }))
  await screen.findByText(/Đã chọn Duyệt/)
  expect(screen.queryByRole('textbox', { name: /Chữ bạn đã soạn/ })).toBeNull()
})

test('m3: nút "Khôi phục bản gốc" trả đề xuất về bản của máy chủ và mở lại nút khi đã xoá trống', async () => {
  mount([card()])
  const ta = await typed(/Đề xuất/)
  await userEvent.clear(ta)
  await userEvent.click(screen.getByRole('button', { name: 'Khôi phục bản gốc' }))
  expect((screen.getByRole('textbox', { name: /Đề xuất/ }) as HTMLTextAreaElement).value).toBe('Giảm 10% cho An Phát')
  expect(screen.queryByRole('button', { name: 'Khôi phục bản gốc' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Duyệt' }).getAttribute('aria-disabled')).not.toBe('true')
})

test('m4: chip ghost theo loại: gửi chưa xác nhận là "Workflow đã gửi", FORBIDDEN là "Workflow không quyết được"', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async () => { f.data.todayOverview = overview([]); throw Object.assign(new Error('forbidden'), { code: 'FORBIDDEN' }) }) as never
  await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  expect(await screen.findByText('Workflow không quyết được', { selector: '.wfa-chip' })).toBeTruthy()
})

test('n1: CONFLICT mà thẻ còn trong danh sách do người khác quyết: tiêu điểm sang dòng kết quả (nút đã biến mất)', async () => {
  const f = mount([card()])
  f.rpc.workflows.approvals.decide = (async () => {
    f.data.todayOverview = overview([card({ decision: 'reject', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-khac', name: 'Chị Lan' } })])
    throw Object.assign(new Error('Đã có người quyết định'), { code: 'CONFLICT' })
  }) as never
  await userEvent.click(within(await screen.findByRole('article', { name: /Duyệt giá/ })).getByRole('button', { name: 'Duyệt' }))
  const done = await screen.findByText(/Đã chọn Từ chối lúc \d{2}:\d{2} · Chị Lan/)
  await waitFor(() => expect(document.activeElement).toBe(done))
})
