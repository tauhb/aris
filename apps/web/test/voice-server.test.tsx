// GĐ 6B: đọc to qua server (đoạn nối nhau, 409 → trình duyệt, lỗi → trình duyệt kèm dòng báo) và mic ghi âm gửi server.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fallbackId, speakingId, speakViaServer, stopSpeaking } from '../src/lib/speech/speak.ts'
import { resetVoiceList, type VoiceList } from '../src/lib/speech/useVoice.ts'
import { HoldToTalk } from '../src/shell/HoldToTalk.tsx'
import { installFakeSynth, uninstallSpeech } from './speech-fakes.ts'

/** Phần tử phát dùng chung: ghi lại mỗi lần phát một nguồn blob (bỏ WAV mở khoá). */
class FakeAudio {
  static played: string[] = []
  static last: FakeAudio | null = null
  onended: null | (() => void) = null
  onerror: null | (() => void) = null
  paused = true
  src = ''
  play() { this.paused = false; if (this.src.startsWith('blob:')) { FakeAudio.played.push(this.src); FakeAudio.last = this } return Promise.resolve() }
  pause() { this.paused = true }
  end() { this.onended?.() }
}
const mp3 = (parts: number) => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg', 'x-parts': String(parts) } })
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

beforeEach(() => {
  FakeAudio.played = []; FakeAudio.last = null
  vi.stubGlobal('Audio', FakeAudio)
  let n = 0
  vi.stubGlobal('URL', Object.assign(Object.create(URL), URL, { createObjectURL: () => `blob:${++n}`, revokeObjectURL: vi.fn() }))
})
afterEach(() => { stopSpeaking(); uninstallSpeech(); vi.unstubAllGlobals(); resetVoiceList() })

const LONG = Array.from({ length: 40 }, (_, i) => `Câu số ${i + 1} của bản tin sáng nay khá dài để chia đoạn.`).join(' ')

test('đọc qua server: phát đoạn 1, xin đoạn 2 trong lúc phát, hết thì dừng trạng thái', async () => {
  const urls: string[] = []
  speakViaServer('m1', LONG, async (u) => { urls.push(u); return mp3(2) })
  expect(speakingId()).toBe('m1')
  await tick()
  expect(urls).toEqual(['/api/voice/read?messageId=m1&part=0', '/api/voice/read?messageId=m1&part=1'])
  expect(FakeAudio.played).toEqual(['blob:1'])
  FakeAudio.last!.end()
  await tick()
  expect(FakeAudio.played).toEqual(['blob:1', 'blob:2'])
  FakeAudio.last!.end()
  expect(speakingId()).toBeNull()
})

test('409: đọc bằng giọng trình duyệt, không báo lỗi', async () => {
  const f = installFakeSynth()
  speakViaServer('m1', 'Xin chào anh.', async () => new Response('{"code":"BROWSER"}', { status: 409 }))
  await tick()
  expect(f.spoken.map((u) => u.text).join(' ')).toContain('Xin chào anh')
  expect(fallbackId()).toBeNull()
  expect(speakingId()).toBe('m1')
})

test('lỗi hãng (502): đọc bằng giọng trình duyệt và báo một dòng; dừng thì hết báo', async () => {
  const f = installFakeSynth()
  speakViaServer('m1', 'Xin chào anh.', async () => new Response('{"code":"QUOTA"}', { status: 502 }))
  await tick()
  expect(f.spoken.length).toBeGreaterThan(0)
  expect(fallbackId()).toBe('m1')
  stopSpeaking()
  expect(fallbackId()).toBeNull()
  expect(speakingId()).toBeNull()
})

test('dừng giữa chừng thì ngắt âm thanh, không xin thêm đoạn', async () => {
  let n = 0
  speakViaServer('m1', LONG, async () => { n++; return mp3(3) })
  await tick()
  const a = FakeAudio.last!
  stopSpeaking()
  expect(a.paused).toBe(true)
  a.end()
  await tick()
  expect(FakeAudio.played).toHaveLength(1)
  expect(n).toBe(2)
})

// --- Mic qua server ---
const LIST = (sttWith: string): VoiceList => ({
  keys: [{ id: 'k1', label: 'ElevenLabs', kind: 'elevenlabs', keyHint: '', scope: 'org', canSpeak: true, canListen: true, baseUrl: null, canManage: true, status: 'ok', voiceCount: 1, defaultVoice: null, canSetDefault: true }],
  canAddOrg: true, canAddPersonal: true, pref: { readWith: 'bot', sttWith, sttLang: 'vi-VN' }, orgStt: { credentialId: 'k1', label: 'ElevenLabs' },
})
function installRecorder() {
  const stopTrack = vi.fn()
  class FakeRecorder {
    static isTypeSupported = (m: string) => m === 'audio/webm;codecs=opus'
    mimeType = 'audio/webm;codecs=opus'
    ondataavailable: null | ((e: { data: Blob }) => void) = null
    onstop: null | (() => void) = null
    constructor(_s: unknown, public opts: { mimeType?: string; audioBitsPerSecond?: number }) {}
    start() {}
    stop() { this.ondataavailable?.({ data: new Blob([new Uint8Array(500)], { type: this.mimeType }) }); this.onstop?.() }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) } })
  return { stopTrack }
}
const props = () => ({ onBegin: vi.fn(), onText: vi.fn(), onDone: vi.fn(), onListening: vi.fn() })

test('mic qua server: giữ → ghi, thả → "đang chuyển chữ", gửi botId và ngôn ngữ, chữ vào một lần; tắt mic sau khi xong', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { stopTrack } = installRecorder()
  resetVoiceList(LIST('org'))
  const sent: FormData[] = []
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { sent.push(init.body as FormData); return new Response(JSON.stringify({ text: 'xin chào bot' }), { status: 200 }) }))
  const p = props()
  render(<HoldToTalk {...p} botId="b1" />)
  const btn = screen.getByRole('button', { name: 'Giữ để nói' })
  fireEvent.pointerDown(btn, { button: 0, pointerId: 1 })
  await tick()
  expect(p.onListening).toHaveBeenLastCalledWith(true)
  vi.advanceTimersByTime(1500)
  fireEvent.pointerUp(btn, { pointerId: 1 })
  await waitFor(() => expect(p.onText).toHaveBeenCalledWith('xin chào bot'))
  expect(p.onListening).toHaveBeenCalledWith(true, true)
  expect(p.onListening).toHaveBeenLastCalledWith(false)
  expect(p.onDone).toHaveBeenCalled()
  expect(sent[0]!.get('botId')).toBe('b1')
  expect(sent[0]!.get('lang')).toBe('vi-VN')
  expect(Number(sent[0]!.get('seconds'))).toBeGreaterThan(1)
  expect((sent[0]!.get('audio') as File).type).toBe('audio/webm;codecs=opus')
  expect(stopTrack).toHaveBeenCalled()
  vi.useRealTimers()
})

test('mic qua server: lỗi thì báo "Không nhận được giọng, thử lại", không chèn gì; chọn trình duyệt mà trình duyệt không nghe được thì ẩn nút', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  installRecorder()
  resetVoiceList(LIST('k1'))
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"code":"UPSTREAM"}', { status: 502 })))
  const p = props()
  const { unmount } = render(<HoldToTalk {...p} groupId="g1" />)
  const btn = screen.getByRole('button', { name: 'Giữ để nói' })
  fireEvent.pointerDown(btn, { button: 0, pointerId: 1 })
  await tick()
  vi.advanceTimersByTime(1000)
  fireEvent.pointerUp(btn, { pointerId: 1 })
  expect(await screen.findByText('Không nhận được giọng, thử lại')).toBeTruthy()
  expect(p.onText).not.toHaveBeenCalled()
  unmount()
  act(() => resetVoiceList(LIST('browser')))
  render(<HoldToTalk {...props()} />)
  expect(screen.queryByRole('button', { name: 'Giữ để nói' })).toBeNull()
  vi.useRealTimers()
})

test('đăng xuất giữa lúc đang tải danh sách giọng: phản hồi cũ không ghi lại dữ liệu người trước', async () => {
  const { reloadVoiceList, useVoiceList } = await import('../src/lib/speech/useVoice.ts')
  let release!: (v: VoiceList) => void
  const p = reloadVoiceList({ voice: { list: () => new Promise<VoiceList>((r) => { release = r }) } } as never)
  resetVoiceList()
  release(LIST('k1'))
  await p
  let seen: unknown = 'x'
  function Probe() { seen = useVoiceList().data; return null }
  render(<Probe />)
  expect(seen).toBeUndefined()
})
