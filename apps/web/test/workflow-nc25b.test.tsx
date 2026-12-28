// NC25b Task 5: cài đặt "ai được gọi" ở kích hoạt Được gọi (màn 6) và thẻ kết quả của workflow trong chat.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { afterEach, expect, test } from 'vitest'
import type { Message } from '@aris/contracts'
import { CalledForm } from '../src/workflows/forms/CalledForm.tsx'
import { renderCard } from '../src/shell/Transcript.tsx'
import { subagentGroups } from '../src/shell/SubagentCard.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'
import { RpcContext } from '../src/lib/rpc.ts'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

afterEach(() => { cleanup(); history.replaceState(null, '', '/') })

const base = { spaceId: 's1', mascot: 'tron' as const, modelUsable: true, description: '', instructions: '', modelProvider: 'c', modelId: 'm', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all' as const, waiting: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask' as const, canManage: true }
const BOTS = [
  { ...base, id: 'b1', name: 'Trợ lý Kinh doanh' },
  { ...base, id: 'b2', name: 'Trợ lý Kế toán' },
  { ...base, id: 'b3', name: 'Bot của người khác', canManage: false },
]
type Callers = { workflows: boolean; bots: Array<{ botId: string; name: string; auto: boolean }> }
const CALLERS: Callers = { workflows: true, bots: [{ botId: 'b1', name: 'Trợ lý Kinh doanh', auto: false }, { botId: 'b2', name: 'Trợ lý Kế toán', auto: true }] }

function setup(callers: Callers | null = CALLERS, fail?: string, o: { bots?: typeof BOTS; hold?: boolean; archived?: boolean } = {}) {
  const f = fakeRpc({ bots: (o.bots ?? BOTS) as never })
  if (o.hold) f.rpc.bots.list = (() => new Promise(() => {})) as never
  let cur: Callers | null = callers
  f.rpc.workflows = {
    ...(f.rpc.workflows as object),
    get: async () => ({ id: 'w1', spaceId: 's1', name: 'Gửi báo giá', status: 'on', archivedAt: o.archived ? '2026-12-01T00:00:00.000Z' : null, ...(cur ? { callers: cur } : {}) }),
    setCallers: async (i: { id: string; callers: { workflows: boolean; bots: Array<{ botId: string; auto: boolean }> } }) => {
      f.calls.push(['workflows.setCallers', i])
      if (fail) throw Object.assign(new Error(fail), { code: 'FORBIDDEN' })
      cur = { workflows: i.callers.workflows, bots: i.callers.bots.map((b) => ({ ...b, name: BOTS.find((x) => x.id === b.botId)!.name })) }
      return { ok: true as const }
    },
  } as never
  mountWith(f, <CalledForm {...({ step: {}, cfg: { fields: [] }, set: () => {}, replace: () => {}, spaceId: 's1', workflowId: 'w1', usedKeys: new Set() } as unknown as Parameters<typeof CalledForm>[0])} />)
  return f
}
const sentOf = (f: ReturnType<typeof setup>) => f.calls.filter(([k]) => k === 'workflows.setCallers').map(([, v]) => v)

test('màn 6: hiện ai được gọi (workflow khác, từng bot, Tự gọi) và ghi chú điều kiện; chữ tiếng Việt, không lộ mã bot', async () => {
  setup()
  const sec = await screen.findByRole('group', { name: 'Ai được gọi' })
  expect((within(sec).getByRole('checkbox', { name: 'Workflow khác trong space' }) as HTMLInputElement).checked).toBe(true)
  expect(within(sec).getByText('Trợ lý Kinh doanh')).toBeTruthy()
  expect(within(sec).getByText('Trợ lý Kế toán')).toBeTruthy()
  expect((within(sec).getByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Trợ lý Kinh doanh' }) as HTMLInputElement).checked).toBe(false)
  expect((within(sec).getByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Trợ lý Kế toán' }) as HTMLInputElement).checked).toBe(true)
  expect(within(sec).getByText(/Vẫn hiện thẻ khi người chat chưa đồng ý các thao tác ghi, hoặc cuộc chat có dữ liệu ngoài/)).toBeTruthy()
  expect(sec.textContent).not.toMatch(/\bb1\b|\bb2\b/)
  expect(screen.getByText(/workflow khác, bot hoặc trang App gọi/)).toBeTruthy() // lời cũ của form giữ nguyên
})

test('màn 6: đổi Tự gọi, bỏ bot, bỏ workflow khác: gửi đúng setCallers đầy đủ rồi hiện lại từ máy chủ', async () => {
  const f = setup()
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Trợ lý Kinh doanh' }))
  await waitFor(() => expect(sentOf(f).at(-1)).toEqual({ id: 'w1', callers: { workflows: true, bots: [{ botId: 'b1', auto: true }, { botId: 'b2', auto: true }] } }))
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ Trợ lý Kế toán' }))
  await waitFor(() => expect(sentOf(f).at(-1)).toEqual({ id: 'w1', callers: { workflows: true, bots: [{ botId: 'b1', auto: true }] } }))
  await waitFor(() => expect(screen.queryByText('Trợ lý Kế toán')).toBeNull())
  await userEvent.click(screen.getByRole('checkbox', { name: 'Workflow khác trong space' }))
  await waitFor(() => expect(sentOf(f).at(-1)).toEqual({ id: 'w1', callers: { workflows: false, bots: [{ botId: 'b1', auto: true }] } }))
})

test('màn 6: Thêm bot chọn trong bot của space chưa có trong danh sách; bot mình không điều khiển được thì khoá và nói lý do', async () => {
  const f = setup({ workflows: true, bots: [{ botId: 'b1', name: 'Trợ lý Kinh doanh', auto: false }] })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm bot' }))
  const pick = (await screen.findByRole('combobox', { name: 'Chọn bot được gọi' })) as HTMLSelectElement
  const opts = [...pick.options].map((o) => [o.textContent, o.disabled])
  expect(opts).toEqual([['Chọn bot…', false], ['Trợ lý Kế toán', false], ['Bot của người khác (chỉ chủ bot hoặc quản trị space thêm được)', true]])
  await userEvent.selectOptions(pick, 'b2')
  await waitFor(() => expect(sentOf(f).at(-1)).toEqual({ id: 'w1', callers: { workflows: true, bots: [{ botId: 'b1', auto: false }, { botId: 'b2', auto: false }] } }))
  await waitFor(() => expect(screen.getByText('Trợ lý Kế toán')).toBeTruthy())
})

test('màn 6: bot đã có mà người sửa không điều khiển: không bật được Tự gọi nhưng gỡ được; lỗi từ máy chủ hiện câu của máy chủ', async () => {
  const f = setup({ workflows: true, bots: [{ botId: 'b3', name: 'Bot của người khác', auto: false }] }, 'Chỉ chủ bot hoặc quản trị space mới thêm bot này hay bật "Cho tự gọi" cho nó')
  const auto = (await screen.findByRole('checkbox', { name: 'Tự gọi, không cần thẻ: Bot của người khác' })) as HTMLInputElement
  expect(auto.disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ Bot của người khác' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Chỉ chủ bot hoặc quản trị space')
  expect(sentOf(f)).toHaveLength(1)
  // Máy chủ báo lỗi thì danh sách vẫn là của máy chủ.
  expect(screen.getByText('Bot của người khác')).toBeTruthy()
})

test('màn 6: máy chủ cũ không trả callers thì không hiện mục này', async () => {
  setup(null)
  await screen.findByText(/workflow khác, bot hoặc trang App gọi/)
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.queryByRole('group', { name: 'Ai được gọi' })).toBeNull()
})

// ---------- thẻ kết quả trong chat ----------

const msg = (card: Record<string, unknown>) => ({ id: 'm1', role: 'bot', blocks: [{ type: 'card', card: { kind: 'workflow-run', runId: 'r9', workflowId: 'w7', name: 'Gửi báo giá', ...card } }] }) as unknown as Message
const mountCard = (m: Message, runGet?: (i: { runId: string }) => unknown) => {
  const f = fakeRpc()
  if (runGet) (f.rpc.workflows.runs as { get: unknown }).get = async (i: { runId: string }) => { f.calls.push(['workflows.runs.get', i]); return runGet(i) }
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{renderCard(m, { botName: 'Tín', botMascot: 'aris', answered: false, wf: subagentGroups([]) })}</RpcContext.Provider></QueryClientProvider>)
  return f
}

test.each([
  ['running', 'đang chạy'], ['queued', 'đang chờ tới lượt chạy'], ['waiting', 'đang chờ'], ['succeeded', 'đã chạy xong'], ['failed', 'báo lỗi'], ['cancelled', 'đã huỷ'],
])('thẻ kết quả (%s): tên quy trình, trạng thái bằng tiếng Việt và đường mở lần chạy', (status, text) => {
  mountCard(msg({ status }))
  expect(screen.getByText(`Quy trình "Gửi báo giá" ${text}`)).toBeTruthy()
  const a = screen.getByRole('link', { name: 'Xem lần chạy' }) as HTMLAnchorElement
  expect(a.getAttribute('href')).toBe('/app/workflow/w7/runs/r9')
  expect(document.body.textContent).not.toMatch(/\br9\b|succeeded|running|waiting|cancelled|failed/)
})

test('thẻ kết quả: mã trạng thái lạ không làm hỏng thẻ', () => {
  mountCard(msg({ status: 'khong-biet' }))
  expect(screen.getByText('Quy trình "Gửi báo giá" chưa rõ trạng thái')).toBeTruthy()
})

test('thẻ lưu "đang chạy" nhưng máy chủ đã xong (runtime khởi động lại): hiện trạng thái đọc được', async () => {
  const f = mountCard(msg({ status: 'running' }), () => ({ status: 'succeeded' }))
  expect(await screen.findByText('Quy trình "Gửi báo giá" đã chạy xong')).toBeTruthy()
  expect(f.calls).toContainEqual(['workflows.runs.get', { runId: 'r9' }])
})

test('thẻ đọc trạng thái lỗi hay không có quyền: giữ trạng thái đang có; thẻ đã kết thúc không đọc lại', async () => {
  const f = mountCard(msg({ status: 'waiting' }), () => { throw Object.assign(new Error('Không tìm thấy lần chạy'), { code: 'NOT_FOUND' }) })
  await waitFor(() => expect(f.calls.some(([k]) => k === 'workflows.runs.get')).toBe(true))
  expect(screen.getByText('Quy trình "Gửi báo giá" đang chờ')).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/Không tìm thấy/)
  cleanup()
  const g = mountCard(msg({ status: 'failed' }), () => ({ status: 'succeeded' }))
  await new Promise((r) => setTimeout(r, 30))
  expect(g.calls.some(([k]) => k === 'workflows.runs.get')).toBe(false)
  expect(screen.getByText('Quy trình "Gửi báo giá" báo lỗi')).toBeTruthy()
})

test('màn 6: đang tải danh sách bot thì chưa nói space hết bot; workflow đã lưu trữ thì khoá mọi ô', async () => {
  setup(CALLERS, undefined, { hold: true })
  await screen.findByRole('group', { name: 'Ai được gọi' })
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.queryByText('Space chưa có bot nào khác để thêm.')).toBeNull()
  cleanup()
  setup(CALLERS, undefined, { archived: true })
  const sec = await screen.findByRole('group', { name: 'Ai được gọi' })
  for (const c of within(sec).getAllByRole('checkbox')) expect((c as HTMLInputElement).disabled).toBe(true)
  for (const b of within(sec).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true)
})

test('Canvas sửa ở khung hẹp (chỉ đọc): vẽ lại vừa khung khi bề RỘNG khung đổi (xoay máy, thu cửa sổ), chiều cao đổi (thanh địa chỉ điện thoại) thì giữ mức phóng; khung rộng giữ góc nhìn người dùng, chỉ vẽ lại một lần lúc rời khung hẹp', () => {
  const src = readFileSync('src/workflows/Editor.tsx', 'utf8')
  expect(src).toMatch(/useStore\(\(s\) => s\.width\)/)
  expect(src).toMatch(/if \(readOnly\) \{\n\s+if \(narrowW\.current !== cw\) \{ narrowW\.current = cw; void flow\.fitView\(FIT\) \}\n\s+return\n\s+\}/)
  expect(src).toMatch(/if \(narrowW\.current === null\) return\n\s+void flow\.fitView\(FIT\)/)
})

test('form Email tới: gợi ý nói nội dung thư khớp nằm trong lịch sử chạy, cả space xem được', () => {
  const src = readFileSync('src/workflows/forms/TriggerForms.tsx', 'utf8')
  expect(src).toMatch(/Nội dung thư khớp nằm trong lịch sử chạy, mọi thành viên space xem được/)
})
