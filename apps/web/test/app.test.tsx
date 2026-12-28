import { userEvent } from '@testing-library/user-event'
import { render, screen } from '@testing-library/react'
import { expect, test, } from 'vitest'
import { App } from '../src/App.tsx'
import { fakeAuth } from './fake-auth.ts'
import { fakeRpc } from './fake-rpc.ts'

test('chưa đăng nhập: vào /app bị chuyển sang trang đăng nhập', async () => {
  history.pushState(null, '', '/app')
  render(<App rpc={fakeRpc().rpc} auth={fakeAuth({ session: async () => null })} />)
  expect(await screen.findByRole('heading', { name: 'Đăng nhập aris' })).toBeTruthy()
  expect(location.pathname).toBe('/sign-in')
})

test('đã đăng nhập: / chuyển vào app và mở bot đầu tiên', async () => {
  history.pushState(null, '', '/')
  render(<App rpc={fakeRpc().rpc} auth={fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } }) })} />)
  expect(await screen.findByRole('heading', { level: 1, name: 'Aris' })).toBeTruthy()
  expect(location.pathname).toBe('/app/b1')
})
test('đăng nhập nhưng chưa onboarding → /onboarding', async () => {
  history.pushState(null, '', '/app')
  render(<App rpc={fakeRpc({ onboarded: false }).rpc} auth={fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'A', email: 'a@b.vn' } }) })} />)
  expect(await screen.findByRole('heading', { name: 'Chào mừng đến với aris' })).toBeTruthy()
})

test('đăng xuất: về trang đăng nhập và ở lại đó', async () => {
  history.pushState(null, '', '/app')
  render(<App rpc={fakeRpc().rpc} auth={fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } }) })} />)
  await userEvent.click(await screen.findByRole('button', { name: /^Tài khoản/ }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Đăng xuất' }))
  expect(await screen.findByRole('heading', { name: 'Đăng nhập aris' })).toBeTruthy()
  await new Promise((r) => setTimeout(r, 50))
  expect(location.pathname).toBe('/sign-in')
})

const subagentMessage = (state: string) => ({ id: 'm-sub', threadId: 'th-b1', seq: 1, role: 'bot', blocks: [{ type: 'card', card: { kind: 'subagent', childId: 'c1', task: 'việc nền', state } }], runId: 'r1', replyToId: null, authorId: null, createdAt: new Date(), reactions: [] })

test('thread có thẻ subagent đang chạy, không có lượt: nút Dừng hiện và gọi threads.stop', async () => {
  history.pushState(null, '', '/app/b1')
  const f = fakeRpc({ history: { b1: [subagentMessage('running')] } as never })
  render(<App rpc={f.rpc} auth={fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } }) })} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Dừng' }))
  expect(f.calls).toContainEqual(['threads.stop', { botId: 'b1' }])
})

test('thẻ subagent đã xong hoặc lỗi: không có nút Dừng', async () => {
  history.pushState(null, '', '/app/b1')
  const f = fakeRpc({ history: { b1: [subagentMessage('failed')] } as never })
  render(<App rpc={f.rpc} auth={fakeAuth({ session: async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } }) })} />)
  expect(await screen.findByText('việc nền')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Dừng' })).toBeNull()
})

const goalMessage = (state: string, round = 3) => ({ id: 'm-goal', threadId: 'th-b1', seq: 1, role: 'bot', blocks: [{ type: 'card', card: { kind: 'goal', goalId: 'g1', objective: 'Rà lại hợp đồng', round, maxRounds: 10, state } }], runId: 'r1', replyToId: null, authorId: null, createdAt: new Date(), reactions: [] })
const session = async () => ({ user: { id: 'u1', name: 'Minh Anh', email: 'a@anphat.vn' } })

test('thẻ mục tiêu đang chạy, lượt đã xong: khung nhắn vẫn có Dừng, và Dừng trên thẻ gọi đúng threads.stop như nút ở khung nhắn', async () => {
  history.pushState(null, '', '/app/b1')
  const f = fakeRpc({ history: { b1: [goalMessage('running')] } as never })
  render(<App rpc={f.rpc} auth={fakeAuth({ session })} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Dừng mục tiêu' }))
  expect(f.calls.filter(([k]) => k === 'threads.stop')).toEqual([['threads.stop', { botId: 'b1' }]])
  await userEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  expect(f.calls.filter(([k]) => k === 'threads.stop')).toEqual([['threads.stop', { botId: 'b1' }], ['threads.stop', { botId: 'b1' }]])
})

test('thẻ mục tiêu đã xong: không có nút Dừng nào', async () => {
  history.pushState(null, '', '/app/b1')
  const f = fakeRpc({ history: { b1: [goalMessage('done', 4)] } as never })
  render(<App rpc={f.rpc} auth={fakeAuth({ session })} />)
  expect(await screen.findByText('Mục tiêu · Xong ở vòng 4/10')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^Dừng/ })).toBeNull()
})

const row = (credentialId: string, modelId: string, over: Record<string, unknown> = {}) =>
  ({ credentialId, modelId, usable: true, label: 'DeepSeek', scope: 'org', restUntil: null, inUse: false, offLabel: null, planOwnerName: null, ...over }) as never

test('cả chuỗi bị tắt mới hiện "chưa trả lời được"; còn model khác thì không hiện', async () => {
  history.pushState(null, '', '/app/b1')
  const off = { usable: false, offLabel: 'OpenRouter' }
  const still = fakeRpc({ botModels: { b1: { chain: [row('c1', 'deepseek-flash', off), row('c1', 'mock-a')] } } })
  const first = render(<App rpc={still.rpc} auth={fakeAuth({ session })} />)
  expect(await screen.findByRole('button', { name: 'Model: deepseek-flash' })).toBeTruthy()
  expect(screen.queryByText('Aris chưa trả lời được.')).toBeNull()
  first.unmount()

  const all = fakeRpc({ botModels: { b1: { chain: [row('c1', 'deepseek-flash', off), row('c1', 'mock-a', off)] } } })
  render(<App rpc={all.rpc} auth={fakeAuth({ session })} />)
  expect(await screen.findByText('Aris chưa trả lời được.')).toBeTruthy()
})

test('chuỗi hết model dùng được mà không phải do công ty tắt: câu nói không còn model nào dùng được', async () => {
  history.pushState(null, '', '/app/b1')
  const f = fakeRpc({ botModels: { b1: { chain: [row('c1', 'deepseek-flash', { usable: false }), row('c1', 'mock-a', { usable: false })] } } })
  render(<App rpc={f.rpc} auth={fakeAuth({ session })} />)
  const note = (await screen.findByText('Aris chưa trả lời được.')).parentElement!
  expect(note.textContent).toBe('Aris chưa trả lời được. Không còn model nào dùng được. Chọn model khác để tiếp tục.')
})

test('chuỗi có model bị công ty tắt: giữ câu về nhà cung cấp riêng', async () => {
  history.pushState(null, '', '/app/b1')
  const f = fakeRpc({ botModels: { b1: { chain: [row('c1', 'deepseek-flash', { usable: false, offLabel: 'OpenRouter' })] } } })
  render(<App rpc={f.rpc} auth={fakeAuth({ session })} />)
  const note = (await screen.findByText('Aris chưa trả lời được.')).parentElement!
  expect(note.textContent).toBe('Aris chưa trả lời được. Công ty đã tắt nhà cung cấp riêng. Chọn một model của công ty để tiếp tục.')
})

test('thẻ hết chuỗi trong chat: "Sửa danh sách model" đưa ngăn bot về tab Cài đặt', async () => {
  history.pushState(null, '', '/app/b1')
  const failed = { id: 'm-fail', threadId: 'th-b1', seq: 1, role: 'system', blocks: [{ type: 'card', card: { kind: 'model_failed', failures: [{ model: 'c1/deepseek-flash', kind: 'limit' }, { model: 'c1/mock-a', kind: 'auth' }] } }], runId: 'r1', replyToId: null, authorId: null, createdAt: new Date(), reactions: [] }
  const f = fakeRpc({ history: { b1: [failed] } as never })
  render(<App rpc={f.rpc} auth={fakeAuth({ session })} />)
  await userEvent.click(await screen.findByRole('tab', { name: 'Hoạt động' }))
  expect(screen.getByRole('tab', { name: 'Hoạt động' }).getAttribute('aria-selected')).toBe('true')
  await userEvent.click(await screen.findByRole('button', { name: 'Sửa danh sách model' }))
  expect(screen.getByRole('tab', { name: 'Cài đặt' }).getAttribute('aria-selected')).toBe('true')
})
