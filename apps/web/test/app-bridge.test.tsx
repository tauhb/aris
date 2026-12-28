// NC25b Task 6: khung Aris nhận lời gọi workflow từ trang App (AppBridge) và tab Quy trình (AppWorkflows).
// Trang là nội dung không tin cậy (iframe gốc 'null'): chỉ đúng cửa sổ, đúng dạng, đúng bản; một hộp một lúc, tối đa một hộp mỗi 2 giây, tắt sau 3 lần từ chối.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AppPage, AppVersion, AppWorkflowLink } from '@aris/contracts/apps'
import { shownName, shownValue } from '../src/apps/AppBridge.tsx'
import { keyFromName } from '../src/apps/AppWorkflows.tsx'
import { AppDetailPage } from '../src/pages/AppDetailPage.tsx'
import { CalledForm } from '../src/workflows/forms/CalledForm.tsx'
import { appPath, parseRoute } from '../src/lib/route.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

const page = (over: Partial<AppPage> = {}): AppPage => ({
  id: 'p1', botId: 'b1', botName: 'Aris', slug: 'bao-gia', title: 'Báo giá nhanh', latestVersion: 7, pinnedVersion: null, public: false, hasPassword: false, expiresAt: null, expired: false,
  embedOrigins: [], viewCount: 0, lastViewedAt: null, updatedAt: '2026-12-01T01:00:00Z', archivedAt: null, publicUrl: null, ...over,
})
const ver = (n: number): AppVersion => ({ id: `v${n}`, n, size: 1000, assetCount: 0, by: { kind: 'bot', runId: 'r1' }, restoredFrom: null, createdAt: '2026-12-01T01:00:00Z', pinned: false })
const LINK: AppWorkflowLink = {
  workflowId: 'w1', key: 'gui-bao-gia', name: 'Gửi báo giá', callable: true, runAsName: 'Thu Hà', output: false,
  fields: [{ key: 'khach', name: 'Khách', type: 'text', required: true }, { key: 'email', name: 'Email', type: 'text', required: true }, { key: 'tien', name: 'Số tiền', type: 'number', required: false }],
}

let clock = 10_000
function setup(o: { links?: AppWorkflowLink[]; pg?: Partial<AppPage>; run?: (i: unknown) => Promise<unknown>; canLink?: boolean; candidates?: Array<{ id: string; name: string }>; listFail?: boolean } = {}) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  f.rpc.apps = {
    get: async () => ({ page: page(o.pg), versions: [ver(7), ver(6), ver(5)] }),
    runWorkflow: async (i: unknown) => { calls.push(['run', i]); return o.run ? o.run(i) : { runId: 'run-1', status: 'running' } },
    workflows: {
      list: async () => { if (o.listFail) throw new Error('mạng lỗi'); return { items: o.links ?? [LINK], canLink: o.canLink ?? false, candidates: o.candidates ?? [] } },
      link: async (i: unknown) => { calls.push(['link', i]); return { ok: true } },
      unlink: async (i: unknown) => { calls.push(['unlink', i]); return { ok: true } },
    },
  } as never
  return { f, calls }
}
async function open(o: Parameters<typeof setup>[0] = {}) {
  const s = setup(o)
  mountWith(s.f, <AppDetailPage pageId={o.pg?.id ?? 'p1'} tab="versions" />)
  const frame = await screen.findByTitle(/Xem trước Báo giá nhanh v7/) as HTMLIFrameElement
  const win = frame.contentWindow!
  const replies: unknown[] = []
  vi.spyOn(win, 'postMessage').mockImplementation(((m: unknown, t: unknown) => { replies.push([m, t]) }) as never)
  // Chờ danh sách quy trình gắn đã tải (khung cần để biết mã).
  await waitFor(() => expect(s.calls).toBeDefined())
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return { ...s, frame, win, replies }
}
const msg = (over: Record<string, unknown> = {}) => ({ aris: 'workflow.run', v: 1, id: 'm1', key: 'gui-bao-gia', inputs: { khach: 'Nội thất An Cư', email: 'ketoan@ancu.example', tien: 12500000 }, ...over })
const send = (data: unknown, source: unknown, origin = 'null') => act(() => { window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as Window })) })
const dialog = () => screen.queryByRole('alertdialog')
const results = (r: unknown[]) => r.map((x) => (x as [Record<string, unknown>, string])[0]).filter((m) => m.aris === 'workflow.result')
/** Tin báo nhận khung gửi trang (đang hỏi người / người đã bấm Chạy): thư viện dựa vào đây để đặt hạn chờ. */
const acks = (r: unknown[]) => r.map((x) => (x as [Record<string, unknown>, string])[0]).filter((m) => m.aris === 'workflow.ack').map((m) => [m.id, m.phase])

beforeEach(() => { clock += 10_000; vi.spyOn(performance, 'now').mockImplementation(() => clock) })
afterEach(() => { vi.restoreAllMocks() })

test('route: tab Quy trình của trang App', () => {
  expect(appPath('p1', 'workflows')).toBe('/app/app-pages/p1/workflows')
  expect(parseRoute('/app/app-pages/p1/workflows')).toEqual({ name: 'app', botId: null, page: { kind: 'app', pageId: 'p1', tab: 'workflows' } })
  expect(parseRoute('/app/app-pages/p1/share')).toEqual({ name: 'app', botId: null, page: { kind: 'app', pageId: 'p1', tab: 'share' } })
})

test('chỉ nhận tin của đúng iframe, gốc null: cửa sổ khác, iframe lồng, gốc khác đều bỏ qua, không hộp, không trả lời', async () => {
  const { win, replies } = await open()
  await send(msg(), window)
  const other = document.createElement('iframe'); document.body.append(other)
  await send(msg(), other.contentWindow)
  // iframe lồng trong trang: cửa sổ khác cửa sổ của khung.
  if (!win.document.documentElement) win.document.append(win.document.createElement('html'))
  const nested = win.document.createElement('iframe'); win.document.documentElement!.append(nested)
  expect(nested.contentWindow).not.toBeNull()
  await send(msg(), nested.contentWindow)
  await send(msg(), win, 'http://localhost:3100')
  await send(msg(), null)
  expect(dialog()).toBeNull()
  expect(replies).toEqual([])
})

test('dạng sai, thừa trường, quá 16 KB, mã chưa gắn, giá trị lồng: không hộp, trả mã', async () => {
  const { win, replies, calls } = await open()
  await send({ aris: 'workflow.run' }, win) // không có id: bỏ im lặng
  await send(msg({ v: 2 }), win)
  await send(msg({ thua: 1 }), win)
  await send(msg({ inputs: { khach: { long: 1 } } }), win)
  await send(msg({ inputs: { khach: 'x'.repeat(17 * 1024) } }), win)
  await send(msg({ key: 'chua-gan' }), win)
  await send(msg({ inputs: { la: 'x' } }), win)
  expect(dialog()).toBeNull()
  expect(results(replies).map((r) => r.code)).toEqual(['DAU_VAO_SAI', 'DAU_VAO_SAI', 'DAU_VAO_SAI', 'DAU_VAO_SAI', 'KHONG_GAN', 'DAU_VAO_SAI'])
  expect(replies.every((r) => (r as [unknown, string])[1] === '*')).toBe(true)
  expect(calls.filter(([k]) => k === 'run')).toEqual([])
})

test('bản cũ (không phải bản mới nhất hay bản ghim): BAN_CU, không hộp; bản ghim thì gọi được', async () => {
  const { f } = setup({ pg: { pinnedVersion: 6 } })
  mountWith(f, <AppDetailPage pageId="p1" tab="versions" />)
  await userEvent.click(await screen.findByRole('button', { name: /^v5/ }))
  const old = await screen.findByTitle(/v5$/) as HTMLIFrameElement
  const r5: unknown[] = []
  vi.spyOn(old.contentWindow!, 'postMessage').mockImplementation(((m: unknown) => { r5.push([m]) }) as never)
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  await send(msg(), old.contentWindow)
  expect(dialog()).toBeNull()
  expect(results(r5)).toEqual([{ aris: 'workflow.result', v: 1, id: 'm1', ok: false, code: 'BAN_CU' }])
  await userEvent.click(screen.getByRole('button', { name: /^v6/ }))
  const pinned = await screen.findByTitle(/v6$/) as HTMLIFrameElement
  await send(msg(), pinned.contentWindow)
  expect(dialog()).not.toBeNull()
})

test('gửi dồn 100 tin: một hộp; các tin còn lại DANG_BAN; hộp hiện tên, giá trị dạng chữ, chạy dưới tên ai', async () => {
  const { win, replies } = await open({ links: [{ ...LINK, name: 'Gửi‮ báo giá\u0007\u200b', runAsName: 'Thu⁦ Hà\ufeff' }] })
  await act(() => { for (let i = 0; i < 100; i++) window.dispatchEvent(new MessageEvent('message', { data: msg({ id: `m${i}`, inputs: { khach: '<b>Nội thất</b> An Cư', email: 'ke‮toan@ancu.example' } }), origin: 'null', source: win })) })
  expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
  expect(results(replies)).toHaveLength(99)
  expect(results(replies).every((r) => r.code === 'DANG_BAN')).toBe(true)
  // Một tin báo nhận "đang hỏi" cho đúng lời gọi mở hộp, gửi vào '*' của đúng cửa sổ.
  expect(acks(replies)).toEqual([['m0', 'ask']])
  const d = within(dialog()!)
  expect(d.getByRole('heading').textContent).toBe('Chạy "Gửi báo giá"?')
  expect(d.getByText('Trang "Báo giá nhanh" muốn chạy workflow này.')).toBeTruthy()
  // Giá trị là chữ thuần: không vẽ HTML; ký tự đảo chiều hiện thành mã.
  expect(d.getByText('<b>Nội thất</b> An Cư')).toBeTruthy()
  expect(dialog()!.querySelector('b')).toBeNull()
  expect(d.getByText('ke⟨U+202E⟩toan@ancu.example')).toBeTruthy()
  expect(d.getByText('(trống)')).toBeTruthy()
  expect(d.getByText('Thu Hà (người bật)')).toBeTruthy()
  // Focus đầu ở Không chạy; Chạy khoá một lúc sau khi hiện (trang không canh được cú bấm).
  expect(document.activeElement?.textContent).toBe('Không chạy')
  expect((d.getByRole('button', { name: 'Chạy' }) as HTMLButtonElement).disabled).toBe(true)
})

test('bấm Chạy: một lời gọi (bấm hai lần vẫn một), trả kết quả vào đúng cửa sổ; tối đa một hộp mỗi 2 giây', async () => {
  let release!: (v: unknown) => void
  const { win, replies, calls } = await open({ run: () => new Promise((r) => { release = r }) })
  await send(msg({ id: 'a1' }), win)
  const run = within(dialog()!).getByRole('button', { name: 'Chạy' }) as HTMLButtonElement
  await waitFor(() => expect(run.disabled).toBe(false), { timeout: 2000 })
  fireEvent.click(run); fireEvent.click(run)
  // Đang chạy: hộp báo rõ, nút khoá.
  expect(within(dialog()!).getByRole('status').textContent).toBe('Đang chạy quy trình…')
  expect(within(dialog()!).getByRole('button', { name: 'Đang chạy…' })).toHaveProperty('disabled', true)
  expect(acks(replies)).toEqual([['a1', 'ask'], ['a1', 'run']])
  await act(async () => { release({ runId: 'run-9', status: 'succeeded', output: { ma: 'BG-1' } }) })
  await waitFor(() => expect(dialog()).toBeNull())
  const runs = calls.filter(([k]) => k === 'run')
  expect(runs).toHaveLength(1)
  expect(runs[0]![1]).toEqual({ pageId: 'p1', versionId: 'v7', key: 'gui-bao-gia', inputs: { khach: 'Nội thất An Cư', email: 'ketoan@ancu.example', tien: 12500000 }, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
  expect(results(replies)).toEqual([{ aris: 'workflow.result', v: 1, id: 'a1', ok: true, runId: 'run-9', status: 'succeeded', output: { ma: 'BG-1' } }])
  expect(replies.every((r) => (r as [unknown, string])[1] === '*')).toBe(true)
  expect(screen.getByRole('status').textContent).toContain('Đã gửi chạy "Gửi báo giá"')
  // Chưa đủ 2 giây từ hộp trước: không hộp mới.
  clock += 1500
  await send(msg({ id: 'a2' }), win)
  expect(dialog()).toBeNull()
  expect(results(replies).at(-1)).toMatchObject({ id: 'a2', ok: false, code: 'DANG_BAN' })
  clock += 600
  await send(msg({ id: 'a3' }), win)
  expect(dialog()).not.toBeNull()
})

test('lỗi máy chủ: trang chỉ nhận mã, không lời chi tiết', async () => {
  const { win, replies } = await open({ run: async () => { throw Object.assign(new Error('Người bật quy trình không còn trong space.'), { data: { code: 'NGUOI_BAT_ROI' } }) } })
  await send(msg({ id: 'e1' }), win)
  const run = within(dialog()!).getByRole('button', { name: 'Chạy' }) as HTMLButtonElement
  await waitFor(() => expect(run.disabled).toBe(false), { timeout: 2000 })
  await userEvent.click(run)
  await waitFor(() => expect(results(replies)).toHaveLength(1))
  expect(results(replies)[0]).toEqual({ aris: 'workflow.result', v: 1, id: 'e1', ok: false, code: 'NGUOI_BAT_ROI' })
})

test('từ chối 3 lần liền: tắt tới khi tải lại (DA_TAT); Esc tính là từ chối; đổi tab rồi quay lại vẫn tắt', async () => {
  const { win, replies, calls, f } = await open({ pg: { id: 'p-tat' } })
  for (let i = 0; i < 3; i++) {
    clock += 2500
    await send(msg({ id: `d${i}` }), win)
    if (i === 1) await userEvent.keyboard('{Escape}')
    else await userEvent.click(within(dialog()!).getByRole('button', { name: 'Không chạy' }))
    expect(dialog()).toBeNull()
  }
  clock += 2500
  await send(msg({ id: 'd3' }), win)
  expect(dialog()).toBeNull()
  expect(results(replies).map((r) => r.code)).toEqual(['TU_CHOI', 'TU_CHOI', 'TU_CHOI', 'DA_TAT'])
  expect(screen.getByRole('status').textContent).toContain('Tải lại trang để dùng lại')
  expect(calls.filter(([k]) => k === 'run')).toEqual([])
  // Đổi tab (khung và cầu nối dựng lại) rồi quay lại: vẫn tắt, không mở lại hộp.
  cleanup()
  mountWith(f, <AppDetailPage pageId="p-tat" tab="share" />)
  cleanup()
  mountWith(f, <AppDetailPage pageId="p-tat" tab="versions" />)
  const again = (await screen.findByTitle(/Xem trước Báo giá nhanh v7/) as HTMLIFrameElement).contentWindow!
  const r2: unknown[] = []
  vi.spyOn(again, 'postMessage').mockImplementation(((m: unknown, t: unknown) => { r2.push([m, t]) }) as never)
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  clock += 2500
  await send(msg({ id: 'd4' }), again)
  expect(dialog()).toBeNull()
  expect(results(r2).map((r) => r.code)).toEqual(['DA_TAT'])
  expect(screen.getByRole('status').textContent).toContain('Tải lại trang để dùng lại')
})

test('tải danh sách quy trình gắn lỗi: trả LOI rõ ràng, không DANG_BAN mãi', async () => {
  const { win, replies } = await open({ listFail: true })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  await send(msg({ id: 'l1' }), win)
  expect(dialog()).toBeNull()
  expect(results(replies)).toEqual([{ aris: 'workflow.result', v: 1, id: 'l1', ok: false, code: 'LOI' }])
})

test('quy trình không gọi được (tắt, người bật rời): DANG_TAT, không hộp', async () => {
  const { win, replies } = await open({ links: [{ ...LINK, callable: false }] })
  await send(msg(), win)
  expect(dialog()).toBeNull()
  expect(results(replies)).toEqual([{ aris: 'workflow.result', v: 1, id: 'm1', ok: false, code: 'DANG_TAT' }])
})

test('ẩn ký tự điều khiển và đảo chiều trong tên; giá trị đúng sai hiện Có/Không', () => {
  expect(shownName('Gửi‮áig oáb\u0000')).toBe('Gửiáig oáb')
  // Ký tự định dạng (Cf), vô hình, xuống dòng Unicode: bỏ khỏi tên.
  expect(shownName('a\u200bb\u200cc\u200dd\u00ade\ufefff\u2028g\u2029h\u2060i')).toBe('abcdefghi')
  expect(shownValue('a\u200bb\u00adc\u2028d')).toBe('a⟨U+200B⟩b⟨U+00AD⟩c⟨U+2028⟩d')
  expect(shownValue(true)).toBe('Có'); expect(shownValue(false)).toBe('Không'); expect(shownValue(undefined)).toBe('(trống)')
  expect(shownValue('dòng 1\ndòng 2')).toBe('dòng 1\ndòng 2')
  expect(keyFromName('Gửi báo giá Đặc biệt!')).toBe('gui-bao-gia-dac-biet')
})

test('tab Quy trình: người điều khiển bot gắn bằng mã gợi ý từ tên; bỏ gắn; người chỉ xem không có nút', async () => {
  const { f, calls } = setup({ canLink: true, candidates: [{ id: 'w2', name: 'Nhắc công nợ' }] })
  mountWith(f, <AppDetailPage pageId="p1" tab="workflows" />)
  expect(await screen.findByText("aris.runWorkflow('gui-bao-gia', { … })")).toBeTruthy()
  await userEvent.selectOptions(screen.getByRole('combobox'), 'w2')
  expect((screen.getByLabelText('Mã') as HTMLInputElement).value).toBe('nhac-cong-no')
  await userEvent.click(screen.getByRole('button', { name: 'Gắn' }))
  await waitFor(() => expect(calls).toContainEqual(['link', { pageId: 'p1', workflowId: 'w2', key: 'nhac-cong-no' }]))
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ gắn Gửi báo giá' }))
  await waitFor(() => expect(calls).toContainEqual(['unlink', { pageId: 'p1', workflowId: 'w1' }]))
})

test('tab Quy trình chỉ xem: không gắn, không bỏ gắn', async () => {
  const { f } = setup({ canLink: false })
  mountWith(f, <AppDetailPage pageId="p1" tab="workflows" />)
  await screen.findByText("aris.runWorkflow('gui-bao-gia', { … })")
  expect(screen.queryByRole('button', { name: 'Gắn' })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Bỏ gắn/ })).toBeNull()
  expect(screen.getByText('Chỉ chủ bot của trang hoặc quản trị space gắn được quy trình.')).toBeTruthy()
})

function calledForm(o: { output?: boolean; pages?: Array<{ pageId: string; title: string; key: string }>; archived?: boolean; legacy?: boolean } = {}) {
  const f = fakeRpc()
  const sent: unknown[] = []
  let on = o.output ?? false
  f.rpc.workflows = {
    ...(f.rpc.workflows as object),
    get: async () => ({ id: 'w1', spaceId: 's1', name: 'Gửi báo giá', status: 'on', archivedAt: o.archived ? '2026-12-01T00:00:00.000Z' : null, ...(o.legacy ? {} : { appOutput: on, appPages: o.pages ?? [] }) }),
    setAppOutput: async (i: { id: string; on: boolean }) => { sent.push(i); on = i.on; return { ok: true } },
  } as never
  mountWith(f, <CalledForm {...({ step: {}, cfg: { fields: [] }, set: () => {}, replace: () => {}, spaceId: 's1', workflowId: 'w1', usedKeys: new Set() } as unknown as Parameters<typeof CalledForm>[0])} />)
  return sent
}

test('màn 6, khối Trang App: liệt kê trang đã gắn và mã; "Cho trang đọc kết quả" mặc định tắt, bật gửi setAppOutput', async () => {
  const sent = calledForm({ pages: [{ pageId: 'p1', title: 'Báo giá nhanh', key: 'gui-bao-gia' }] })
  const box = (await screen.findByText('Trang App')).closest('fieldset')!
  expect(within(box).getByText('Báo giá nhanh')).toBeTruthy()
  expect(within(box).getByText('gui-bao-gia')).toBeTruthy()
  const chk = within(box).getByRole('checkbox', { name: 'Cho trang đọc kết quả' }) as HTMLInputElement
  expect(chk.checked).toBe(false)
  await userEvent.click(chk)
  await waitFor(() => expect(sent).toEqual([{ id: 'w1', on: true }]))
  await waitFor(() => expect((within(box).getByRole('checkbox', { name: 'Cho trang đọc kết quả' }) as HTMLInputElement).checked).toBe(true))
})

test('màn 6, khối Trang App: chưa trang nào gắn thì nói cách gắn; workflow lưu trữ thì khoá; máy chủ cũ không trả thì không hiện', async () => {
  calledForm({ archived: true })
  const box = (await screen.findByText('Trang App')).closest('fieldset')!
  expect(within(box).getByText(/Chưa trang App nào gắn/)).toBeTruthy()
  expect((within(box).getByRole('checkbox', { name: 'Cho trang đọc kết quả' }) as HTMLInputElement).disabled).toBe(true)
  cleanup()
  calledForm({ legacy: true })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  expect(screen.queryByText('Trang App')).toBeNull()
})
