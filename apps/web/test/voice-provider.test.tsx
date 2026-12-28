// GĐ 6B: Cài đặt → Voice, Thêm provider, ngăn bot dòng Giọng, thẻ Giọng quản trị, thẻ tệp âm thanh.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { resetVoiceList, type VoiceList } from '../src/lib/speech/useVoice.ts'
import { Voice } from '../src/settings/Voice.tsx'
import { BotVoice } from '../src/shell/BotVoice.tsx'
import { AudioFile } from '../src/shell/AudioFile.tsx'
import { VoiceCard } from '../src/admin/VoiceCard.tsx'

const LIST: VoiceList = {
  keys: [
    { id: 'k1', label: 'ElevenLabs', kind: 'elevenlabs', keyHint: 'ab12', scope: 'org', canSpeak: true, canListen: true, baseUrl: null, canManage: true, status: 'ok', voiceCount: 3, defaultVoice: { id: 'v1', name: 'Mai' }, canSetDefault: true },
    { id: 'k2', label: 'FPT.AI', kind: 'fpt', keyHint: 'cd34', scope: 'org', canSpeak: true, canListen: false, baseUrl: null, canManage: false, status: 'down', voiceCount: 7, defaultVoice: null, canSetDefault: false },
  ],
  canAddOrg: true, canAddPersonal: true, pref: { readWith: 'bot', sttWith: 'org', sttLang: 'vi-VN' }, orgStt: { credentialId: 'k1', label: 'ElevenLabs' },
}
const ADMIN_VIEW = { voiceCredentialId: 'k2', voiceId: 'banmai', sttCredentialId: null, memberVoiceKeys: true, speakKeys: [{ credentialId: 'k2', label: 'FPT.AI', kind: 'fpt', voices: [{ id: 'banmai', name: 'Ban Mai' }, { id: 'leminh', name: 'Lê Minh' }] }], listenKeys: [{ credentialId: 'k1', label: 'ElevenLabs' }] }
function fake(over: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown]> = []
  const rec = (name: string, out: unknown) => vi.fn(async (input?: unknown) => { calls.push([name, input]); return typeof out === 'function' ? (out as (i: unknown) => unknown)(input) : out })
  const rpc = {
    voice: {
      list: rec('list', () => LIST),
      connect: rec('connect', { ...LIST.keys[0], id: 'k9', defaultVoice: null }),
      check: rec('check', { ok: false, message: 'Khoá giọng không hợp lệ hoặc hết quyền' }),
      remove: rec('remove', { ok: true }),
      setPref: rec('setPref', (i: unknown) => ({ ...LIST.pref, ...(i as object) })),
      voices: rec('voices', {
        canEdit: true, current: { credentialId: 'k2', voiceId: 'banmai' },
        orgDefault: { credentialId: 'k2', voiceId: 'leminh', name: 'Lê Minh', label: 'FPT.AI' },
        options: [{ credentialId: 'k2', label: 'FPT.AI', kind: 'fpt', voices: [{ id: 'banmai', name: 'Ban Mai', accent: 'Bắc', gender: 'female' }, { id: 'leminh', name: 'Lê Minh', gender: 'male' }] }],
      }),
      setBotVoice: rec('setBotVoice', { ok: true }),
      keyVoices: rec('keyVoices', { current: null, voices: [{ id: 'me', name: 'Hoàng Bá Tầu', own: true }, { id: 'tt', name: 'Thuy Tien', accent: 'vietnamese', gender: 'female' }, { id: 'ro', name: 'Roger' }] }),
      setDefault: rec('setDefault', { ok: true }),
    },
    admin: { voice: {
      get: rec('admin.get', ADMIN_VIEW),
      set: rec('admin.set', () => ADMIN_VIEW),
    } },
    ...over,
  } as unknown as Rpc
  return { rpc, calls }
}
const mount = (rpc: Rpc, ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)

beforeEach(() => resetVoiceList())
afterEach(() => resetVoiceList())

test('Voice: danh sách khoá (tên, hãng, 4 ký tự cuối, trạng thái), Đọc to bằng, Nhận giọng bằng, Giọng trình duyệt', async () => {
  const f = fake()
  mount(f.rpc, <Voice />)
  expect(await screen.findByText('ElevenLabs', { selector: 'b' })).toBeTruthy()
  expect(screen.getByText(/ElevenLabs · khoá …ab12 · Công ty · Đọc, Nhận giọng/)).toBeTruthy()
  expect(screen.getByText('Không phản hồi')).toBeTruthy()
  // Khoá không quản lý được thì không có menu.
  expect(screen.queryByRole('button', { name: 'Thao tác với FPT.AI' })).toBeNull()
  const read = screen.getByRole('combobox', { name: 'Đọc to bằng' }) as HTMLSelectElement
  expect(read.value).toBe('bot')
  expect([...read.options].map((o) => o.text)).toEqual(['Giọng của bot', 'Giọng trình duyệt (miễn phí)'])
  const stt = screen.getByRole('combobox', { name: 'Nhận giọng bằng' }) as HTMLSelectElement
  expect([...stt.options].map((o) => o.text)).toEqual(['Theo công ty · ElevenLabs', 'Trình duyệt'])
  fireEvent.change(read, { target: { value: 'browser' } })
  await waitFor(() => expect(f.calls).toContainEqual(['setPref', { readWith: 'browser' }]))
  fireEvent.click(screen.getByRole('button', { name: 'Thao tác với ElevenLabs' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Kiểm lại' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Khoá giọng không hợp lệ hoặc hết quyền')
})

test('Thêm provider: 4 hãng, FPT.AI chỉ đọc; Tương thích OpenAI cần địa chỉ; Kiểm và lưu gửi khoá', async () => {
  const f = fake()
  mount(f.rpc, <Voice />)
  fireEvent.click(await screen.findByRole('button', { name: 'Thêm provider' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm provider' })
  expect(within(dlg).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['openai', 'elevenlabs', 'fpt', 'openai_compat'])
  const save = within(dlg).getByRole('button', { name: 'Kiểm và lưu' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.click(within(dlg).getByRole('radio', { name: /Tương thích OpenAI/ }))
  fireEvent.change(within(dlg).getByLabelText('Khoá API'), { target: { value: 'sk-thu-1234' } })
  expect(save.disabled).toBe(true)
  fireEvent.change(within(dlg).getByLabelText('Địa chỉ server'), { target: { value: 'https://tts.vd.vn' } })
  fireEvent.change(within(dlg).getByLabelText('Tên giọng'), { target: { value: 'lan, minh' } })
  fireEvent.click(within(dlg).getByRole('radio', { name: /FPT\.AI/ }))
  expect(within(dlg).queryByLabelText('Địa chỉ server')).toBeNull()
  fireEvent.click(save)
  await waitFor(() => expect(f.calls).toContainEqual(['connect', { kind: 'fpt', apiKey: 'sk-thu-1234', canSpeak: true, canListen: false }]))
  // Khoá đọc được: sang bước Chọn giọng; Để sau thì đóng.
  const pick = await screen.findByRole('dialog', { name: 'Chọn giọng' })
  fireEvent.click(within(pick).getByRole('button', { name: 'Để sau' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(f.calls.some(([n]) => n === 'setDefault')).toBe(false)
})

test('Thêm provider: lỗi kiểm khoá hiện ngay trong hộp, hộp không đóng', async () => {
  const f = fake()
  ;(f.rpc.voice.connect as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Khoá giọng không hợp lệ hoặc hết quyền'))
  mount(f.rpc, <Voice />)
  fireEvent.click(await screen.findByRole('button', { name: 'Thêm provider' }))
  const dlg = screen.getByRole('dialog', { name: 'Thêm provider' })
  fireEvent.change(within(dlg).getByLabelText('Khoá API'), { target: { value: 'sk-sai' } })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Kiểm và lưu' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Khoá giọng không hợp lệ hoặc hết quyền')
})

test('Ngăn bot → Giọng: hiện giọng đang chọn; danh sách có Theo công ty và giọng, chọn thì lưu; nghe thử gọi /api/voice/preview', async () => {
  const played: string[] = []
  vi.stubGlobal('Audio', class { src: string; onended: null | (() => void) = null; onerror: null | (() => void) = null; constructor(s: string) { this.src = s; played.push(s) } play() { return Promise.resolve() } pause() {} })
  try {
    const f = fake()
    mount(f.rpc, <BotVoice botId="b1" />)
    const btn = await screen.findByRole('button', { name: 'Giọng' })
    expect(btn.textContent).toBe('Ban Mai')
    fireEvent.click(btn)
    const list = screen.getByRole('listbox', { name: 'Giọng' })
    expect(within(list).getAllByRole('option').map((o) => o.querySelector('b')?.textContent)).toEqual(['Theo công ty', 'Ban Mai', 'Lê Minh'])
    expect(within(list).getByRole('option', { name: /Ban Mai/ }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(within(list).getByRole('button', { name: 'Nghe thử Lê Minh' }))
    expect(played).toEqual(['/api/voice/preview?botId=b1&credentialId=k2&voiceId=leminh'])
    fireEvent.click(within(list).getByRole('option', { name: /Theo công ty/ }))
    await waitFor(() => expect(f.calls).toContainEqual(['setBotVoice', { botId: 'b1', credentialId: null, voiceId: null }]))
  } finally { vi.unstubAllGlobals() }
})

test('Ngăn bot: không có khoá giọng nào thì không hiện dòng Giọng', async () => {
  const f = fake()
  ;(f.rpc.voice.voices as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ canEdit: true, current: null, orgDefault: null, options: [] })
  const { container } = mount(f.rpc, <BotVoice botId="b1" />)
  await waitFor(() => expect(f.rpc.voice.voices).toHaveBeenCalled())
  await act(async () => {})
  expect(container.textContent).toBe('')
})

test('Quản trị → thẻ Giọng: giọng mặc định, nhận giọng, công tắc khoá riêng; đổi là lưu', async () => {
  const f = fake()
  mount(f.rpc, <VoiceCard />)
  const card = await screen.findByRole('region', { name: 'Giọng' })
  const def = within(card).getByRole('combobox', { name: 'Giọng mặc định' }) as HTMLSelectElement
  await waitFor(() => expect(def.selectedOptions[0]!.text).toBe('Ban Mai · FPT.AI'))
  fireEvent.change(def, { target: { value: `k2\u0001leminh` } })
  await waitFor(() => expect(f.calls).toContainEqual(['admin.set', { voice: { credentialId: 'k2', voiceId: 'leminh' } }]))
  fireEvent.change(within(card).getByRole('combobox', { name: 'Nhận giọng' }), { target: { value: 'k1' } })
  await waitFor(() => expect(f.calls).toContainEqual(['admin.set', { sttCredentialId: 'k1' }]))
  fireEvent.click(within(card).getByRole('switch', { name: 'Cho thành viên thêm khoá riêng' }))
  await waitFor(() => expect(f.calls).toContainEqual(['admin.set', { memberVoiceKeys: false }]))
})

test('Thẻ tệp âm thanh: tên, nút phát, tải về; nguồn phát là ?view=1', () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event('play')); return Promise.resolve() })
  try {
    const { container } = render(<AudioFile fileId="f1" name="ban-tin-sang.mp3" />)
    expect(screen.getByText('ban-tin-sang.mp3')).toBeTruthy()
    expect(container.querySelector('audio')!.getAttribute('src')).toBe('/api/files/f1?view=1')
    expect(screen.getByRole('link', { name: 'Tải ban-tin-sang.mp3' }).getAttribute('href')).toBe('/api/files/f1')
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Phát ban-tin-sang.mp3' })) })
    expect(play).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Tạm dừng ban-tin-sang.mp3' })).toBeTruthy()
  } finally { play.mockRestore() }
})

test('Thêm provider → Chọn giọng: giọng của bạn đứng đầu và chọn sẵn, tìm không dấu, nghe thử theo khoá, Dùng giọng này đặt giọng mặc định', async () => {
  const played: string[] = []
  vi.stubGlobal('Audio', class { src: string; onended: null | (() => void) = null; onerror: null | (() => void) = null; constructor(s: string) { this.src = s; played.push(s) } play() { return Promise.resolve() } pause() {} })
  try {
    const f = fake()
    mount(f.rpc, <Voice />)
    fireEvent.click(await screen.findByRole('button', { name: 'Thêm provider' }))
    const add = screen.getByRole('dialog', { name: 'Thêm provider' })
    fireEvent.click(within(add).getByRole('radio', { name: /ElevenLabs/ }))
    fireEvent.change(within(add).getByLabelText('Khoá API'), { target: { value: 'sk-thu-9999' } })
    fireEvent.click(within(add).getByRole('button', { name: 'Kiểm và lưu' }))
    const dlg = await screen.findByRole('dialog', { name: 'Chọn giọng' })
    await waitFor(() => expect(within(dlg).getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['Hoàng Bá TầuGiọng của bạn']))
    expect(within(dlg).getAllByRole('listitem').map((li) => li.querySelector('b')?.textContent)).toEqual(['Hoàng Bá Tầu', 'Thuy Tien', 'Roger'])
    fireEvent.change(within(dlg).getByRole('searchbox'), { target: { value: 'hoang ba' } })
    expect(within(dlg).getAllByRole('listitem')).toHaveLength(1)
    fireEvent.change(within(dlg).getByRole('searchbox'), { target: { value: '' } })
    fireEvent.click(within(dlg).getByRole('button', { name: 'Nghe thử Thuy Tien' }))
    expect(played).toEqual(['/api/voice/preview?credentialId=k9&voiceId=tt'])
    fireEvent.click(within(dlg).getByRole('button', { name: /^Thuy Tien/ }))
    fireEvent.click(within(dlg).getByRole('button', { name: 'Dùng giọng này' }))
    await waitFor(() => expect(f.calls).toContainEqual(['setDefault', { credentialId: 'k9', voiceId: 'tt' }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  } finally { vi.unstubAllGlobals() }
})

test('Cài đặt → Voice: dòng Giọng mặc định dưới khoá đọc được; Đổi mở Chọn giọng; khoá không đổi được thì không có nút', async () => {
  const f = fake()
  mount(f.rpc, <Voice />)
  await screen.findByText('ElevenLabs', { selector: 'b' })
  const rows = document.querySelectorAll('.voice-default')
  expect([...rows].map((r) => r.querySelector('b, .none')?.textContent)).toEqual(['Mai', 'Chưa chọn'])
  expect(screen.queryByRole('button', { name: 'Chọn giọng mặc định của FPT.AI' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Đổi giọng mặc định của ElevenLabs' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chọn giọng' })
  await waitFor(() => expect(f.calls).toContainEqual(['keyVoices', { credentialId: 'k1' }]))
  fireEvent.click(within(dlg).getByRole('button', { name: 'Đóng' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Chọn giọng' })).toBeNull())
})
