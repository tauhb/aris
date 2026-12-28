import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Settings } from '../src/settings/Settings.tsx'
import { fakeRpc } from './fake-rpc.ts'

/** Thẻ nhà cung cấp đóng sẵn: mở hết để xem bảng model. */
const openCards = async () => { for (const b of await screen.findAllByRole('button', { name: /^Mở / })) await userEvent.click(b) }
const mount = (section: 'account' | 'general' | 'models' | 'members' | 'archived', f = fakeRpc(), onSignOut?: () => void, onSection?: (s: string) => void) => {
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Settings section={section} onClose={() => {}} onSignOut={onSignOut} onSection={onSection} /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('Models: bảng model không lộ khoá; thêm nhà cung cấp qua danh sách, kiểm tra khoá, chọn model bằng ô tick', async () => {
  const f = mount('models')
  await openCards()
  expect(await screen.findByText('mock-a')).toBeTruthy()
  expect(screen.getByText(/khoá …7c3d/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('sk-')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm nhà cung cấp' }))
  await userEvent.click(screen.getByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-moi')
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm tra' }))
  expect(await screen.findByText(/Kết nối được · 2 model/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Thêm 2 model' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('radio', { name: /Cho cả công ty/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Thêm 2 model' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.connect', { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-moi', models: ['deepseek-flash', 'deepseek-v4-pro'], scope: 'org' }]))
})

const cred = (over: Record<string, unknown> = {}) => ({ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash', 'mock-a'], ...over })
const rowOf = (model: string) => screen.getByText(model, { selector: 'td' }).closest('tr')!

test('Models: không còn cột Khi lỗi, chuyển sang', async () => {
  mount('models')
  await openCards()
  await screen.findByText('mock-a')
  expect(screen.queryByText('Khi lỗi, chuyển sang')).toBeNull()
  expect(screen.queryByRole('button', { name: /chuyển sang/ })).toBeNull()
  expect([...document.querySelectorAll('.models-table th')].map((th) => th.textContent)).toEqual(['Model', 'Bot đang dùng', `Token tháng ${new Date().getMonth() + 1}`])
})

test('Models: model vừa là model đầu vừa là dự phòng hiện "· dự phòng cho 2 bot" sau tên bot', async () => {
  mount('models', fakeRpc({ models: [cred({ fallbackBots: { 'mock-a': 2 } })] }))
  await openCards()
  await screen.findByText('mock-a')
  expect(rowOf('mock-a').children[1]!.textContent).toBe('Aris· dự phòng cho 2 bot')
})

test('Models: chỉ làm dự phòng thì hiện "Dự phòng cho 1 bot"; không bot nào thì hiện dấu —', async () => {
  mount('models', fakeRpc({ models: [cred({ models: ['deepseek-flash', 'mock-a', 'khac'], fallbackBots: { 'deepseek-flash': 1 } })] }))
  await openCards()
  await screen.findByText('mock-a')
  expect(rowOf('deepseek-flash').children[1]!.textContent).toBe('Dự phòng cho 1 bot')
  expect(rowOf('khac').children[1]!.textContent).toBe('—')
})

test('Models: nhà cung cấp không phản hồi không còn nói tên model dự phòng theo tổ chức', async () => {
  mount('models', fakeRpc({ models: [cred({ status: 'down', fallbackBots: { 'mock-a': 1 } })] }))
  const note = (await screen.findByText(/DeepSeek không phản hồi từ/)).parentElement!
  expect(note.textContent).toContain('Bot không có model dự phòng sẽ báo lỗi cho tới khi kết nối lại.')
  expect(note.textContent).not.toContain('đang chạy bằng')
})

test('Models: công ty tắt nhà cung cấp riêng thì bot chạy tiếp bằng model còn lại trong chuỗi', async () => {
  mount('models', fakeRpc({ role: 'member', allowPersonal: false, models: [{ id: 'c1', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['mock-a'], scope: 'personal', spaceId: 's1', active: false }] }))
  const note = (await screen.findByText('Công ty đã tắt nhà cung cấp riêng.')).parentElement!
  expect(note.textContent).toContain('Aris chạy tiếp bằng model còn lại trong chuỗi, không còn model nào thì báo lỗi.')
  expect(note.textContent).not.toContain('đổi sang model của công ty')
})

test('Tài khoản: đổi tên, đổi múi giờ gọi me.update; Đăng xuất nằm cuối; Chung không còn các mục này', async () => {
  const signOut = vi.fn()
  const f = mount('account', fakeRpc(), signOut)
  const name = await screen.findByDisplayValue('Minh Anh')
  await userEvent.clear(name); await userEvent.type(name, 'Minh Anh Trần')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(f.calls.find(([k]) => k === 'me.update')).toEqual(['me.update', { name: 'Minh Anh Trần' }]))
  expect(screen.getByText(/a@anphat\.vn · Tổ chức/)).toBeTruthy()
  await userEvent.selectOptions(screen.getByLabelText('Múi giờ'), 'UTC')
  await waitFor(() => expect(f.calls).toContainEqual(['me.update', { timezone: 'UTC' }]))
  const buttons = screen.getAllByRole('button')
  const out = screen.getByRole('button', { name: 'Đăng xuất' })
  expect(buttons.filter((b) => document.querySelector('.settings-body')!.contains(b)).at(-1)).toBe(out)
  await userEvent.click(out)
  expect(signOut).toHaveBeenCalledOnce()
})

test('Chung: chỉ còn Giao diện và Thông báo', async () => {
  mount('general')
  expect(await screen.findByText('Giao diện')).toBeTruthy()
  expect(screen.queryByLabelText('Tên hiển thị')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Đăng xuất' })).toBeNull()
})

test('Models admin: công tắc tắt phải xác nhận, nêu số bị ảnh hưởng; thấy nhóm thành viên không có URL và khoá', async () => {
  // Số bot báo lỗi lấy từ API, không suy ra từ số bot của từng nhà cung cấp: ở đây 2 bot dùng OpenRouter nhưng chỉ 1 bot hết model.
  const f = mount('models', fakeRpc({ personalOffBots: 1, others: [{ id: 'p1', label: 'OpenRouter', ownerName: 'Lê Thu Hà', modelCount: 1, botCount: 2 }] }))
  expect(await screen.findByText('Lê Thu Hà · OpenRouter')).toBeTruthy()
  expect(screen.queryByText(/openrouter\.ai/)).toBeNull()
  await userEvent.click(screen.getByRole('switch', { name: 'Cho phép thành viên thêm nhà cung cấp riêng' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('1 nhà cung cấp của 1 người ngừng dùng ngay. 1 bot sẽ báo lỗi')
  expect(f.calls).not.toContainEqual(['models.setPersonalPolicy', { allow: false }])
  await userEvent.click(within(dialog).getByRole('button', { name: 'Tắt' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.setPersonalPolicy', { allow: false }]))
})

test('Models admin: xoá của thành viên phải xác nhận', async () => {
  const f = mount('models', fakeRpc({ others: [{ id: 'p1', label: 'OpenRouter', ownerName: 'Lê Thu Hà', modelCount: 1, botCount: 1 }] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá OpenRouter của Lê Thu Hà' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('Lê Thu Hà sẽ nhận thông báo')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.remove', { credentialId: 'p1' }]))
})

test('Models admin: xoá nhà cung cấp công ty còn bot dùng thì hỏi trước, nêu số bot sẽ mất model, rồi mới gửi xác nhận', async () => {
  const f = mount('models', fakeRpc({ models: [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash'], botCount: 3, botsLosingAll: 1 }] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với DeepSeek' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá nhà cung cấp' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('3 bot có model này trong chuỗi. 1 bot trong số đó sẽ không còn model nào')
  expect(f.calls.some(([k]) => k === 'models.remove')).toBe(false)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Xoá' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.remove', { credentialId: 'c1', detach: true }]))
})

test('Models admin: xoá nhà cung cấp công ty mà mọi bot còn model khác thì không nói bot sẽ mất model', async () => {
  mount('models', fakeRpc({ models: [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash'], botCount: 2, botsLosingAll: 0 }] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thao tác với DeepSeek' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Xoá nhà cung cấp' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('2 bot có model này trong chuỗi và chạy tiếp bằng model còn lại.')
  expect(dialog.textContent).not.toContain('không còn model')
})

test('Models admin: xoá không thành công thì lỗi hiện trong hộp thoại, không nằm phía sau', async () => {
  mount('models', fakeRpc({ others: [{ id: 'p1', label: 'OpenRouter', ownerName: 'Lê Thu Hà', modelCount: 1, botCount: 1 }], removeError: new Error('Không xoá được lúc này') }))
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá OpenRouter của Lê Thu Hà' }))
  const dialog = await screen.findByRole('alertdialog')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Xoá' }))
  expect(await within(dialog).findByText('Không xoá được lúc này')).toBeTruthy()
})

test('Models admin: danh sách nhà cung cấp không hỏi phạm vi; Tự host chỉ hiện khi người vận hành đã mở', async () => {
  mount('models', fakeRpc({ internalHosts: ['localhost:11434'] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  expect(await screen.findByRole('button', { name: /^Ollama/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^LM Studio/ })).toBeNull()
  expect(screen.queryByRole('radio')).toBeNull()
})

test('Models admin: chọn model xong mới chọn phạm vi; chọn "Chỉ cho tôi" thì thêm với phạm vi cá nhân', async () => {
  const f = mount('models')
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-moi')
  await userEvent.click(screen.getByRole('radio', { name: /Chỉ cho tôi/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Thêm 2 model' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.connect', expect.objectContaining({ scope: 'personal' })]))
})

test('Models admin: chưa tích model nào thì chưa hỏi phạm vi', async () => {
  mount('models')
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  expect(screen.getByRole('radio', { name: /Cho cả công ty/ })).toBeTruthy()
  await userEvent.click(screen.getByRole('checkbox', { name: /deepseek-flash/ }))
  await userEvent.click(screen.getByRole('checkbox', { name: /deepseek-v4-pro/ }))
  expect(screen.queryByRole('radio')).toBeNull()
})

test('Models admin: đổi nhà cung cấp thì phải chọn lại phạm vi', async () => {
  mount('models')
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  await userEvent.click(screen.getByRole('radio', { name: /Cho cả công ty/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Nhà cung cấp' }))
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  expect((screen.getByRole('radio', { name: /Cho cả công ty/ }) as HTMLInputElement).checked).toBe(false)
})

test('Models admin: công ty tắt nhà cung cấp riêng thì chỉ thêm được cho công ty', async () => {
  const f = mount('models', fakeRpc({ allowPersonal: false }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await userEvent.click(await screen.findByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-moi')
  expect((screen.getByRole('radio', { name: /Cho cả công ty/ }) as HTMLInputElement).checked).toBe(true)
  expect((screen.getByRole('radio', { name: /Chỉ cho tôi/ }) as HTMLInputElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm 2 model' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.connect', expect.objectContaining({ scope: 'org' })]))
})

test('Models admin: server tự host luôn thêm cho công ty, không hỏi phạm vi', async () => {
  const f = mount('models', fakeRpc({ internalHosts: ['localhost:11434'] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await userEvent.click(await screen.findByRole('button', { name: /^Ollama/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm tra' }))
  await userEvent.click(await screen.findByRole('checkbox', { name: /deepseek-flash/ }))
  expect(screen.queryByRole('radio')).toBeNull()
  expect(screen.getByText(/server này chạy trên máy chủ của công ty/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /^Thêm \d model/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.connect', expect.objectContaining({ scope: 'org' })]))
})

test('Models thành viên: phạm vi luôn là cá nhân, dòng giải thích nằm trong form', async () => {
  const f = mount('models', fakeRpc({ role: 'member' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  expect(await screen.findByRole('heading', { name: 'Thêm nhà cung cấp của bạn' })).toBeTruthy()
  expect(screen.queryByText(/Admin không xem được khoá/)).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /^DeepSeek/ }))
  await userEvent.type(screen.getByLabelText('Khoá API'), 'sk-moi')
  expect(screen.getByText(/Admin không xem được khoá/)).toBeTruthy()
  expect(screen.queryByRole('radio')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Thêm 2 model' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.connect', expect.objectContaining({ scope: 'personal' })]))
})

test('Models thành viên: công ty chỉ đọc, không có công tắc, không chọn phạm vi', async () => {
  const f = mount('models', fakeRpc({ role: 'member', models: [{ id: 'c1', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-flash'] }, { id: 'p1', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['x/y'], scope: 'personal', spaceId: 's1' }] }))
  expect(await screen.findByText('Do công ty cung cấp')).toBeTruthy()
  expect(screen.queryByText(/api\.deepseek\.com/)).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.getAllByRole('button', { name: /^Thao tác với/ })).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm nhà cung cấp' }))
  expect(await screen.findByRole('heading', { name: 'Thêm nhà cung cấp của bạn' })).toBeTruthy()
  expect(screen.queryByRole('radio')).toBeNull()
  expect(f.calls).not.toContainEqual(['models.check', expect.anything()])
})

test('Models thành viên khi công ty tắt: không có nút thêm, thẻ báo đã tắt, vẫn xoá được của mình', async () => {
  mount('models', fakeRpc({ role: 'member', allowPersonal: false, models: [{ id: 'p1', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['x/y'], scope: 'personal', spaceId: 's1', active: false }] }))
  expect(await screen.findByText('Công ty đã tắt nhà cung cấp riêng.')).toBeTruthy()
  expect(screen.getByText('Công ty đã tắt')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Thêm nhà cung cấp' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Thao tác với OpenRouter' }))
  expect(screen.getByRole('menuitem', { name: 'Xoá nhà cung cấp' })).toBeTruthy()
})

const codexRow = (over: Record<string, unknown> = {}) => ({
  agent: 'codex', computerId: 'may1', machineName: 'MacBook của Anh', online: true, active: true, found: true, version: '0.160.0', versionTested: true, measured: true, accountType: 'chatgpt', planType: 'plus',
  rateLimits: { shortPercent: 2, shortResetAt: 0, weekPercent: 87, weekResetAt: 0 }, policyBlocks: false, checkedAt: new Date(),
  models: [{ id: 'gpt-6.1-sol', tokensThisMonth: 25281, bots: [{ id: 'b1', name: 'Aris', mascot: 'aris' }] }, { id: 'gpt-6-luna', tokensThisMonth: 0, bots: [] }], ...over,
})

test('Models: ba mục theo cách kết nối, không còn nhóm Của công ty và Của bạn', async () => {
  mount('models', fakeRpc({ machineAgents: [codexRow()], models: [cred(), { id: 'g1', label: 'ChatGPT Plus', baseUrl: null, models: ['gpt-6.1-sol'], authKind: 'chatgpt', planOwnerName: 'Minh Anh' }] }))
  expect(await screen.findByRole('heading', { name: 'Gói dịch vụ' })).toBeTruthy()
  expect([...document.querySelectorAll('.group-head h3')].map((h) => h.textContent)).toEqual(['Kho kiến thức dùng', 'Gói dịch vụ', 'Trên máy này', 'Nhà cung cấp qua API', 'Của thành viên'])
  expect(screen.queryByText('Của công ty')).toBeNull()
  expect(screen.queryByText('Của bạn')).toBeNull()
  const plan = screen.getByText('ChatGPT Plus').closest('.models-group')!
  expect(plan.textContent).toContain('Gói dịch vụ')
  expect(plan.textContent).toContain('Dùng gói ChatGPT của Minh Anh · Công ty')
  expect(screen.getByText('DeepSeek').closest('.models-group')!.textContent).toContain('Nhà cung cấp qua API')
  expect(screen.getByText('Codex trên máy này').closest('.models-group')!.textContent).toContain('Trên máy này')
})

test('Models: thẻ đóng sẵn, bấm thẻ hoặc mũi tên để mở, bấm lại để đóng', async () => {
  mount('models', fakeRpc({ machineAgents: [codexRow()] }))
  const head = await screen.findByRole('button', { name: /^DeepSeek/ })
  expect(head.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('mock-a')).toBeNull()
  await userEvent.click(head)
  expect(screen.getByText('mock-a')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Thu gọn DeepSeek' }))
  expect(screen.queryByText('mock-a')).toBeNull()
  expect(screen.queryByText('gpt-6.1-sol')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Mở Codex trên máy này' }))
  expect(screen.getByText('gpt-6.1-sol')).toBeTruthy()
  expect(screen.getByText('5 giờ: đã dùng 2%')).toBeTruthy()
  expect(screen.getByText(/hỏi bạn trước khi làm/)).toBeTruthy()
})

test('Models: thẻ Codex theo từng trạng thái', async () => {
  const cases: Array<[Record<string, unknown>, string, RegExp | null]> = [
    [{}, 'Hoạt động', null],
    [{ online: false }, 'Máy đang tắt', /sẽ dừng tới khi máy bật lại/],
    [{ accountType: null, planType: null, rateLimits: null, models: [] }, 'Chưa đăng nhập', /chưa đăng nhập/],
    [{ policyBlocks: true }, 'Không chạy được', /policy\.json/],
    [{ measured: false }, 'Chưa bật', /chưa kiểm xong Codex bản thật/],
    [{ versionTested: false, version: '0.171.0' }, 'Hoạt động', /mới kiểm với bản khác của Codex/],
    [{ active: false }, 'Công ty đã tắt', /đang tắt nhà cung cấp riêng/],
  ]
  for (const [over, tag, note] of cases) {
    const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={fakeRpc({ machineAgents: [codexRow(over)] }).rpc}><Settings section="models" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
    const open = await screen.findByRole('button', { name: 'Mở Codex trên máy này' })
    expect(within(open.closest('header')!).getByText(tag)).toBeTruthy()
    await userEvent.click(open)
    if (note) expect(screen.getByText(note)).toBeTruthy()
    unmount()
  }
})

test('Models: nhiều CLI trên một máy, mỗi CLI một thẻ theo đúng gói và hãng; chưa đăng nhập thì hướng dẫn Terminal, không có nút', async () => {
  mount('models', fakeRpc({ machineAgents: [
    codexRow(),
    codexRow({ agent: 'claude', version: '2.1.260', accountType: 'plan', planType: 'Claude Max', rateLimits: null, models: [] }),
    codexRow({ agent: 'copilot', version: '1.0.4', accountType: null, planType: null, rateLimits: null, models: [], measured: false }),
    codexRow({ agent: 'grok', version: '1.2.0', accountType: null, planType: null, rateLimits: null, models: [] }),
  ] }))
  const claude = await screen.findByRole('button', { name: 'Mở Claude Code trên máy này' })
  expect(claude.closest('.prov-card')!.textContent).toContain('Claude Max · bản 2.1.260')
  await userEvent.click(claude)
  expect(screen.getByText(/Nội dung đi tới Anthropic theo tài khoản của bạn/)).toBeTruthy()
  const copilot = screen.getByRole('button', { name: 'Mở Copilot CLI trên máy này' })
  expect(within(copilot.closest('header')!).getByText('Chưa bật')).toBeTruthy()
  const grok = screen.getByRole('button', { name: 'Mở Grok Build trên máy này' })
  expect(within(grok.closest('header')!).getByText('Chưa đăng nhập')).toBeTruthy()
  expect(grok.closest('.prov-card')!.textContent).toContain('Bản 1.2.0')
  expect(within(grok.closest('header')!).queryByRole('button', { name: 'Đăng nhập' })).toBeNull()
  await userEvent.click(grok)
  expect(screen.getByText(/Mở Terminal trên máy này, chạy grok login/)).toBeTruthy()
})

test('Models: hai máy có Codex thì thẻ ghi tên máy', async () => {
  mount('models', fakeRpc({ machineAgents: [codexRow(), codexRow({ computerId: 'may2', machineName: 'VPS An Phát' })] }))
  expect(await screen.findByText('Codex · MacBook của Anh')).toBeTruthy()
  expect(screen.getByText('Codex · VPS An Phát')).toBeTruthy()
  expect(screen.queryByText('Codex trên máy này')).toBeNull()
})

test('Models: chưa ghép máy thì mục Trên máy này mời ghép, bấm sang màn Máy tính', async () => {
  const onSection = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={fakeRpc().rpc}><Settings section="models" onClose={() => {}} onSection={onSection} /></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByText(/Chưa ghép máy nào/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Ghép máy' }))
  expect(onSection).toHaveBeenCalledWith('computers')
})

test('Models: máy chưa cài Codex thì có đường tới hướng dẫn cài và kiểm tra lại', async () => {
  const f = mount('models', fakeRpc({ machineAgents: [codexRow({ found: false, version: null, accountType: null, planType: null, rateLimits: null, models: [] })] }))
  expect(await screen.findByText(/Chưa thấy CLI nào trên máy đã ghép/)).toBeTruthy()
  expect(screen.queryByText('Codex trên máy này')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Xem cách cài' }))
  await userEvent.click(screen.getByRole('button', { name: /^Claude Code/ }))
  expect(screen.getByText('1. Cài Claude Code trên máy này')).toBeTruthy()
  expect(screen.getByText('npm install -g @anthropic-ai/claude-code')).toBeTruthy()
  expect(screen.getByText('claude auth login')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.machineAgentRefresh', { computerId: 'may1' }]))
})

test('Danh mục: ba tên mục; mỗi CLI một dòng ở Trên máy này, đúng trạng thái', async () => {
  mount('models', fakeRpc({ machineAgents: [codexRow()] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  expect(screen.getByText('Gói dịch vụ')).toBeTruthy()
  expect(screen.getByText('Nhà cung cấp qua API')).toBeTruthy()
  const row = screen.getByRole('button', { name: /^Codex/ })
  expect(row.closest('.prov-list')!.textContent).toContain('Trên máy này')
  expect(row.textContent).toContain('Dùng gói ChatGPT')
  expect(row.textContent).toContain('Trên máy này')
  for (const [name, plan] of [['Claude Code', 'Claude'], ['Grok Build', 'SuperGrok'], ['Copilot CLI', 'Copilot'], ['OpenCode', 'OpenCode Go'], ['Muse Code', 'Muse']]) {
    const other = within(row.closest('.prov-list') as HTMLElement).getByRole('button', { name: new RegExp(`^${name}`) })
    expect(other.textContent).toContain(`Dùng gói ${plan}`)
    expect(other.textContent).toContain('Chưa thấy trên máy')
  }
  await userEvent.click(row)
  expect(screen.getByText(/Bạn không cần thêm gì nữa/)).toBeTruthy()
})

test('Danh mục: công ty tắt nhà cung cấp riêng thì không có dòng CLI nào', async () => {
  mount('models', fakeRpc({ allowPersonal: false }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await screen.findByRole('button', { name: /^DeepSeek/ })
  expect(screen.queryByRole('button', { name: /^Codex/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Claude Code/ })).toBeNull()
})

test('Đăng nhập Codex: bấm nút ở thẻ thì hiện mã do máy lấy, rời màn thì huỷ', async () => {
  const f = mount('models', fakeRpc({ machineAgents: [codexRow({ accountType: null, planType: null, rateLimits: null, models: [] })] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Đăng nhập' }))
  expect(await screen.findByText('AB12-CD345')).toBeTruthy()
  expect(f.calls).toContainEqual(['models.machineAgentLogin', { computerId: 'may1', agent: 'codex' }])
  expect(screen.getByRole('link', { name: 'Mở trang xác nhận' }).getAttribute('href')).toBe('https://auth.openai.com/codex/device')
  await userEvent.click(within(document.querySelector('.models-view')!).getByRole('button', { name: 'Models' }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.machineAgentLoginCancel', { computerId: 'may1', agent: 'codex' }]))
})

test('Danh mục: Gói dịch vụ có gói đăng nhập và gói khoá riêng; bấm gói khoá riêng thì điền sẵn URL', async () => {
  mount('models', fakeRpc({ plans: ['chatgpt', 'supergrok', 'copilot'] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  const list = (await screen.findByText('Gói dịch vụ')).closest('.prov-list')!
  const names = [...list.querySelectorAll('.prov-row .name')].map((e) => e.textContent)
  expect(names).toEqual(['ChatGPT', 'SuperGrok', 'GitHub Copilot', 'GLM Coding Plan', 'Kimi Code', 'MiniMax Token Plan', 'Aliyun Bailian Coding Plan', 'Volcengine Coding Plan', 'OpenCode Go'])
  expect(screen.getByText('Nhà cung cấp qua API').closest('.prov-list')!.textContent).toContain('Meta Muse')
  await userEvent.click(within(list as HTMLElement).getByRole('button', { name: /^GLM Coding Plan/ }))
  expect((screen.getByLabelText('URL') as HTMLInputElement).value).toBe('https://api.z.ai/api/coding/paas/v4')
})

test('Danh mục: Copilot tắt trên máy chủ thì không có dòng này', async () => {
  mount('models', fakeRpc({ plans: ['chatgpt', 'supergrok'] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await screen.findByRole('button', { name: /^SuperGrok/ })
  expect(screen.queryByRole('button', { name: /^GitHub Copilot/ })).toBeNull()
})

test('Danh mục: bấm SuperGrok thì xin mã đúng gói, nói đúng tên hãng', async () => {
  const f = mount('models', fakeRpc({ plans: ['chatgpt', 'supergrok'] }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm nhà cung cấp' }))
  await userEvent.click(await screen.findByRole('button', { name: /^SuperGrok/ }))
  await waitFor(() => expect(f.calls).toContainEqual(['models.planBegin', { plan: 'supergrok' }]))
  expect(screen.getByText(/trang của xAI/)).toBeTruthy()
  expect(screen.getByText(/đăng nhập của Grok CLI/)).toBeTruthy()
  expect(screen.queryByText(/OpenAI/)).toBeNull()
})

test('Models: gói khoá riêng nằm ở Gói dịch vụ dù cùng tên miền với API thường; gói đăng nhập ghi đúng tên gói', async () => {
  mount('models', fakeRpc({ models: [
    { id: 'g1', label: 'GLM Coding Plan', baseUrl: 'https://api.z.ai/api/coding/paas/v4', models: ['GLM-5'] },
    { id: 'z1', label: 'Zhipu (GLM)', baseUrl: 'https://api.z.ai/api/paas/v4', models: ['glm-4'] },
    { id: 's1', label: 'SuperGrok', baseUrl: null, models: ['grok-4.5'], authKind: 'supergrok', planOwnerName: 'Minh Anh' },
  ] }))
  const plans = (await screen.findByRole('heading', { name: 'Gói dịch vụ' })).closest('.models-group')!
  expect(plans.textContent).toContain('GLM Coding Plan')
  expect(plans.textContent).toContain('Dùng gói SuperGrok của Minh Anh · Công ty')
  expect(plans.textContent).not.toContain('Zhipu')
  expect(screen.getByRole('heading', { name: 'Nhà cung cấp qua API' }).closest('.models-group')!.textContent).toContain('Zhipu')
})

test('Đã lưu trữ: mục cuối NAV, mở được', async () => {
  const go = vi.fn()
  mount('archived', fakeRpc(), undefined, go)
  const nav = [...document.querySelectorAll('.settings-nav button')].map((b) => b.textContent)
  expect(nav.at(-1)).toBe('Đã lưu trữ')
  expect(screen.getByRole('button', { name: 'Đã lưu trữ' }).getAttribute('aria-current')).toBe('page')
  expect(await screen.findByRole('heading', { name: 'Đã lưu trữ' })).toBeTruthy()
  expect(await screen.findByText('Chưa có bot nào lưu trữ.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Chung' }))
  expect(go).toHaveBeenCalledWith('general')
})
