import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Chạy frame.js thật trong jsdom (như test xem trước ở widget-settings): kiểm hàng nút 👍/👎 và ô góp ý.
const src = readFileSync(resolve(process.cwd(), '../channels/static/frame.js'), 'utf8')
type Call = { method: string; path: string; body: unknown }
let calls: Call[]
let streams: Array<{ fire(type: string, data: unknown): void }>
let feedback: (c: Call) => { ok: boolean; status: number; data: unknown }

const BOT = { id: 'b1', sender: 'bot', text: 'Dạ được ạ.', createdAt: '2026-12-01T07:00:01.000Z', files: [] }
const ME = { id: 'c1', sender: 'contact', text: 'Hỏi giá', createdAt: '2026-12-01T07:00:00.000Z', files: [] }

async function mount(o: { ratings?: boolean; items?: unknown[]; greeting?: string } = {}) {
  document.body.innerHTML = '<div id="aris-frame"></div>'
  history.pushState({}, '', '/w/k7QmX2key/frame')
  calls = []; streams = []
  feedback = () => ({ ok: true, status: 200, data: { rating: null } })
  vi.stubGlobal('EventSource', class {
    onopen: (() => void) | null = null; onerror: (() => void) | null = null
    private ls: Record<string, Array<(ev: unknown) => void>> = {}
    constructor() { const me = this; streams.push({ fire: (type, data) => (me.ls[type] ?? []).forEach((f) => f({ data: JSON.stringify({ type, ...(data as object) }), lastEventId: 'x' })) }); setTimeout(() => this.onopen?.(), 0) }
    addEventListener(t: string, f: (ev: unknown) => void) { (this.ls[t] ??= []).push(f) }
    close() {}
  })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const path = String(url).replace(/^.*\/w\/k7QmX2key/, '')
    const c: Call = { method: init?.method ?? 'GET', path, body: init?.body ? JSON.parse(init.body) : undefined }
    calls.push(c)
    const r = (data: unknown, ok = true, status = 200) => ({ ok, status, json: async () => data })
    if (path === '/config') return r({ title: 'T', accent: '#0f5fc2', position: 'right', quickReplies: [], contactForm: 'off', contactFields: [], allowFiles: false, greeting: o.greeting ?? '', state: 'bot', ...(o.ratings === undefined ? {} : { ratings: o.ratings }) })
    if (path === '/session') return r({ threadState: 'bot', needsContact: false, contactId: 'k1' })
    if (path.startsWith('/messages?') || path === '/messages') return r({ items: o.items ?? [], more: false })
    if (path === '/stream-ticket') return r({ ticket: 'tk' })
    if (path.endsWith('/feedback')) { const f = feedback(c); return r(f.data, f.ok, f.status) }
    return r({})
  }))
  new Function(src)()
  await waitFor(() => expect(document.querySelector('.list')).toBeTruthy())
}
const fb = () => calls.filter((c) => c.path.endsWith('/feedback'))
const btn = (label: string) => document.querySelector(`.rate-btn[aria-label="${label}"]`) as HTMLButtonElement
const UP = 'Câu trả lời hữu ích', DOWN = 'Câu trả lời chưa ổn'
const note = () => document.querySelector('.rate-note') as HTMLTextAreaElement | null
const clickText = (t: string) => fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent === t)!)

beforeEach(() => { vi.useRealTimers() })
afterEach(() => { vi.unstubAllGlobals(); history.pushState({}, '', '/'); document.body.innerHTML = '' })

test('nút 👍/👎 chỉ dưới tin bot có id; lời chào và tin khách không có', async () => {
  await mount({ items: [ME, BOT] })
  await waitFor(() => expect(document.querySelectorAll('.rate')).toHaveLength(1))
  expect(document.querySelector('.bot-col .rate')).toBeTruthy()
  expect(btn(UP).getAttribute('aria-pressed')).toBe('false')
  document.body.innerHTML = ''
  await mount({ items: [], greeting: 'Chào anh chị' })
  await waitFor(() => expect(document.body.textContent).toContain('Chào anh chị'))
  expect(document.querySelectorAll('.rate')).toHaveLength(0)
})

test('cfg.ratings === false: không có nút; thiếu trường (cấu hình cũ) thì có', async () => {
  await mount({ items: [BOT], ratings: false })
  await waitFor(() => expect(document.body.textContent).toContain('Dạ được ạ.'))
  expect(document.querySelectorAll('.rate')).toHaveLength(0)
  await mount({ items: [BOT] })
  await waitFor(() => expect(document.querySelectorAll('.rate')).toHaveLength(1))
})

test('lịch sử có rating: nút đã chọn hiện đúng', async () => {
  await mount({ items: [{ ...BOT, rating: -1 }] })
  await waitFor(() => expect(btn(DOWN)).toBeTruthy())
  expect(btn(DOWN).getAttribute('aria-pressed')).toBe('true')
  expect(btn(DOWN).className).toContain('down')
})

test('👍 gửi value 1 ngay; bấm lại gỡ (null)', async () => {
  await mount({ items: [BOT] })
  await waitFor(() => expect(btn(UP)).toBeTruthy())
  fireEvent.click(btn(UP))
  await waitFor(() => expect(fb()).toHaveLength(1))
  expect(fb()[0]).toMatchObject({ method: 'POST', path: '/messages/b1/feedback', body: { value: 1 } })
  expect(btn(UP).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(btn(UP))
  await waitFor(() => expect(fb()).toHaveLength(2))
  expect(fb()[1]!.body).toEqual({ value: null })
})

test('👎: gửi value -1, mở ô góp ý và đưa con trỏ vào; "Gửi góp ý" gửi kèm comment; "Bỏ qua" đóng', async () => {
  await mount({ items: [BOT] })
  await waitFor(() => expect(btn(DOWN)).toBeTruthy())
  fireEvent.click(btn(DOWN))
  await waitFor(() => expect(note()).toBeTruthy())
  expect(fb()[0]).toMatchObject({ path: '/messages/b1/feedback', body: { value: -1 } })
  expect(document.body.textContent).toContain('Chưa ổn ở đâu? (không bắt buộc)')
  expect(document.activeElement).toBe(note())
  note()!.value = 'Sai giá'; fireEvent.input(note()!)
  clickText('Gửi góp ý')
  await waitFor(() => expect(fb()).toHaveLength(2))
  expect(fb()[1]!.body).toEqual({ value: -1, comment: 'Sai giá' })
  await waitFor(() => expect(note()).toBeNull())
}, 10_000)

test('"Bỏ qua" và "Gửi góp ý" để trống đóng ô mà không gửi thêm', async () => {
  await mount({ items: [BOT] })
  await waitFor(() => expect(btn(DOWN)).toBeTruthy())
  fireEvent.click(btn(DOWN)); await waitFor(() => expect(note()).toBeTruthy())
  clickText('Bỏ qua')
  expect(note()).toBeNull()
  expect(btn(DOWN).getAttribute('aria-pressed')).toBe('true')
  // mở lại bằng cách gỡ rồi chọn lại: chọn 👎 lần nữa gỡ điểm, lần nữa mở ô
  fireEvent.click(btn(DOWN)); fireEvent.click(btn(DOWN)); await waitFor(() => expect(note()).toBeTruthy())
  const before = fb().length
  clickText('Gửi góp ý')
  expect(note()).toBeNull()
  expect(fb()).toHaveLength(before)
})

test('lỗi khi chấm: trả điểm cũ và báo; lỗi khi gửi góp ý: giữ chữ đã gõ, ô vẫn mở', async () => {
  await mount({ items: [BOT] })
  await waitFor(() => expect(btn(UP)).toBeTruthy())
  feedback = () => ({ ok: false, status: 429, data: { message: 'Bạn gửi nhanh quá, thử lại sau ít phút nhé.' } })
  fireEvent.click(btn(UP))
  await waitFor(() => expect(document.body.textContent).toContain('Bạn gửi nhanh quá'))
  expect(btn(UP).getAttribute('aria-pressed')).toBe('false')
  // 👎 thành công, nhưng gửi comment lỗi
  feedback = () => ({ ok: true, status: 200, data: { rating: { value: -1, comment: null } } })
  fireEvent.click(btn(DOWN)); await waitFor(() => expect(note()).toBeTruthy())
  note()!.value = 'Chưa đúng ý'; fireEvent.input(note()!)
  feedback = () => ({ ok: false, status: 0, data: null })
  clickText('Gửi góp ý')
  await waitFor(() => expect(document.body.textContent).toContain('Mất kết nối'))
  await waitFor(() => expect(note()?.value).toBe('Chưa đúng ý'))
  expect(btn(DOWN).getAttribute('aria-pressed')).toBe('true')
})

test('SSE dựng lại danh sách khi đang gõ: ô góp ý giữ chữ, tiêu điểm và vị trí con trỏ', async () => {
  await mount({ items: [BOT] })
  await waitFor(() => expect(btn(DOWN)).toBeTruthy())
  await waitFor(() => expect(streams.length).toBeGreaterThan(0))
  fireEvent.click(btn(DOWN)); await waitFor(() => expect(note()).toBeTruthy())
  const first = note()!
  first.value = 'abcdef'; fireEvent.input(first); first.focus(); first.setSelectionRange(2, 4)
  // Luồng đã mở khi khung tải lại lịch sử lần hai (sau onopen); gửi sự kiện ngoài waitFor vì mỗi lần dựng lại DOM lại đánh thức nó.
  await waitFor(() => expect(calls.filter((c) => c.method === 'GET' && c.path.startsWith('/messages')).length).toBeGreaterThanOrEqual(2))
  await new Promise((r) => setTimeout(r, 20))
  streams.forEach((s) => s.fire('message.created', { id: 'b2', sender: 'bot', text: 'Tin mới', createdAt: '2026-12-01T07:00:09.000Z', files: [] }))
  expect(document.body.textContent).toContain('Tin mới')
  const again = note()!
  expect(again).not.toBe(first)
  expect(again.value).toBe('abcdef')
  expect(document.activeElement).toBe(again)
  expect([again.selectionStart, again.selectionEnd]).toEqual([2, 4])
})
