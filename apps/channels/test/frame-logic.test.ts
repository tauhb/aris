import { describe, expect, it } from 'vitest'
import '../static/frame.js' // frame.js chỉ tự chạy khi có document và #aris-frame; test chỉ dùng globalThis.ArisFrame

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const F = (globalThis as any).ArisFrame
const bot = (id: string, text: string, createdAt = '2026-11-26T07:00:00.000Z') => ({ type: 'message.created', id, sender: 'bot', text, createdAt })

describe('ArisFrame', () => {
  it('ô nhập: Enter gửi, Shift+Enter xuống dòng, đang gõ bộ gõ thì không gửi, phím khác bỏ qua', () => {
    expect(F.keyAction({ key: 'Enter' })).toBe('send')
    expect(F.keyAction({ key: 'Enter', shiftKey: true })).toBe('newline')
    expect(F.keyAction({ key: 'Enter', isComposing: true })).toBeNull()
    expect(F.keyAction({ key: 'Enter', keyCode: 229 })).toBeNull()
    expect(F.keyAction({ key: 'a' })).toBeNull()
  })

  it('backoff', () => { expect([0, 1, 2, 3, 4, 5, 9].map(F.backoff)).toEqual([1000, 2000, 5000, 10000, 30000, 30000, 30000]) })

  it('reduce: delta rồi replaced thay bản đang chạy', () => {
    const R = F.reduce
    let s = R(undefined, { type: 'message.delta', turnId: 'r1', text: 'Dạ ' })
    s = R(s, { type: 'message.delta', turnId: 'r1', text: 'được ạ' })
    expect(s.live.r1).toBe('Dạ được ạ')
    s = R(s, { type: 'message.created', id: 'm9', sender: 'bot', text: 'Dạ được ạ.', createdAt: '2026-11-26T07:00:00Z' })
    s = R(s, { type: 'message.replaced', turnId: 'r1', id: 'm9' })
    expect(s.live.r1).toBeUndefined(); expect(s.messages.at(-1).id).toBe('m9')
  })

  it('ruling 1: gộp theo id, tin gửi lại không nhân đôi', () => {
    const R = F.reduce
    let s = R(undefined, bot('m1', 'a'))
    s = R(s, bot('m1', 'a')); s = R(s, bot('m1', 'a'))
    expect(s.messages).toHaveLength(1)
  })

  it('ruling 2: tin bot tới thì bỏ mọi bản đang chạy, dù không có replaced', () => {
    const R = F.reduce
    let s = R(undefined, { type: 'message.delta', turnId: 'r1', text: 'Dạ' })
    s = R(s, { type: 'message.delta', turnId: 'r2', text: 'Vâng' })
    s = R(s, bot('m1', 'Dạ được.'))
    expect(s.live).toEqual({})
    // tin của khách hoặc nhân viên không xoá bản đang chạy
    s = R(s, { type: 'message.delta', turnId: 'r3', text: 'x' })
    s = R(s, { type: 'message.created', id: 'm2', sender: 'contact', text: 'hỏi', createdAt: '2026-11-26T07:00:01.000Z' })
    expect(s.live.r3).toBe('x')
  })

  it('replaced với id null chỉ xoá bản đang chạy', () => {
    const R = F.reduce
    let s = R(undefined, { type: 'message.delta', turnId: 'r1', text: 'Dạ' })
    s = R(s, { type: 'message.replaced', turnId: 'r1', id: null })
    expect(s.live).toEqual({}); expect(s.messages).toEqual([])
  })

  it('typing và thread.state', () => {
    const R = F.reduce
    let s = R(undefined, { type: 'typing', who: 'staff', on: true })
    expect(s.typing.staff).toBe(true)
    s = R(s, { type: 'typing', who: 'staff', on: false })
    s = R(s, { type: 'thread.state', state: 'human' })
    expect(s.typing.staff).toBe(false); expect(s.threadState).toBe('human')
  })

  it('history: gộp theo id và xếp theo thời gian', () => {
    const R = F.reduce
    let s = R(undefined, bot('m3', 'c', '2026-11-26T07:00:03.000Z'))
    s = R(s, { type: 'history', items: [{ id: 'm1', sender: 'contact', text: 'a', createdAt: '2026-11-26T07:00:01.000Z' }, { id: 'm3', sender: 'bot', text: 'c', createdAt: '2026-11-26T07:00:03.000Z' }, { id: 'm2', sender: 'bot', text: 'b', createdAt: '2026-11-26T07:00:02.000Z' }] })
    expect(s.messages.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('tin tạm của khách: ack đổi sang id thật, SSE tới trước ack không nhân đôi', () => {
    const R = F.reduce
    let s = R(undefined, { type: 'local.add', nonce: 'n1', text: 'xin chào', createdAt: '2026-11-26T07:00:00.000Z' })
    expect(s.messages).toHaveLength(1)
    s = R(s, { type: 'local.ack', nonce: 'n1', id: 'm1' })
    s = R(s, { type: 'message.created', id: 'm1', sender: 'contact', text: 'xin chào', createdAt: '2026-11-26T07:00:00.100Z' })
    expect(s.messages).toHaveLength(1); expect(s.messages[0].id).toBe('m1')
    let t = R(undefined, { type: 'local.add', nonce: 'n2', text: 'b', createdAt: '2026-11-26T07:00:00.000Z' })
    t = R(t, { type: 'message.created', id: 'm2', sender: 'contact', text: 'b', createdAt: '2026-11-26T07:00:00.100Z' })
    t = R(t, { type: 'local.ack', nonce: 'n2', id: 'm2' })
    expect(t.messages).toHaveLength(1)
    let u = R(undefined, { type: 'local.add', nonce: 'n3', text: 'c', createdAt: '2026-11-26T07:00:00.000Z' })
    u = R(u, { type: 'local.fail', nonce: 'n3' })
    expect(u.messages[0].failed).toBe(true)
  })

  it('ruling 3: mỗi lần nối lại luồng tải lại lịch sử và gộp, tin lỡ lúc mất mạng không mất', async () => {
    const R = F.reduce
    let state = R(undefined, bot('m1', 'một', '2026-11-26T07:00:01.000Z'))
    const server = [{ id: 'm1', sender: 'bot', text: 'một', createdAt: '2026-11-26T07:00:01.000Z' }]
    const calls = { ticket: 0, history: 0 }, afters: string[] = [], delays: number[] = [], handlers: Array<{ open(): void; event(id: string, e: unknown): void; error(): void }> = []
    let closed = 0
    const timers: Array<() => void> = []
    const link = F.createLink({
      ticket: async () => { calls.ticket++; return 't' + calls.ticket },
      open: (_t: string, after: string, h: (typeof handlers)[number]) => { afters.push(after); handlers.push(h); return { close: () => { closed++ } } },
      history: async () => { calls.history++; return server.slice() },
      dispatch: (a: unknown) => { state = R(state, a) },
      wait: (ms: number, fn: () => void) => { delays.push(ms); timers.push(fn); return () => {} },
    })
    link.start(); await new Promise((r) => setTimeout(r, 0))
    handlers[0]!.open(); await new Promise((r) => setTimeout(r, 0))
    handlers[0]!.event('m:1', bot('m2', 'hai', '2026-11-26T07:00:02.000Z'))
    expect(calls.history).toBe(1)
    // mất mạng: m3 sinh ra khi khung không nghe
    server.push({ id: 'm2', sender: 'bot', text: 'hai', createdAt: '2026-11-26T07:00:02.000Z' }, { id: 'm3', sender: 'bot', text: 'ba', createdAt: '2026-11-26T07:00:03.000Z' })
    handlers[0]!.error(); handlers[0]!.error() // lỗi lặp chỉ hẹn một lần
    expect(closed).toBe(1); expect(delays).toEqual([1000])
    timers.shift()!(); await new Promise((r) => setTimeout(r, 0))
    expect(calls.ticket).toBe(2); expect(afters).toEqual(['', 'm:1'])
    handlers[1]!.open(); await new Promise((r) => setTimeout(r, 0))
    expect(calls.history).toBe(2)
    expect(state.messages.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2', 'm3'])
    // thành công thì đếm lùi về đầu
    handlers[1]!.error(); expect(delays).toEqual([1000, 1000])
  })

  /** Khung giả cho createLink: đếm vé, giữ handler, hẹn giờ do test tự chạy. */
  function fakeLink() {
    const calls = { ticket: 0, history: 0 }, delays: number[] = [], timers: Array<() => void> = [], handlers: Array<{ open(): void; event(id: string, e: unknown): void; error(): void }> = []
    const seen: Array<{ type: string }> = []
    let closed = 0
    const link = F.createLink({
      ticket: async () => { calls.ticket++; return 't' + calls.ticket },
      open: (_t: string, _a: string, h: (typeof handlers)[number]) => { handlers.push(h); return { close: () => { closed++ } } },
      history: async () => { calls.history++; return [] },
      dispatch: (a: { type: string }) => { seen.push(a) },
      wait: (ms: number, fn: () => void) => { delays.push(ms); timers.push(fn); return () => {} },
    })
    return { link, calls, delays, timers, handlers, seen, closed: () => closed }
  }
  const tick = () => new Promise((r) => setTimeout(r, 0))
  /** Cửa sổ giả: phát visibilitychange/focus, `visible` đổi được. */
  function fakeWin() {
    const ls: Record<string, Array<() => void>> = {}
    const w = { visible: false, addEventListener: (t: string, f: () => void) => { (ls[t] ??= []).push(f) }, fire: (t: string) => (ls[t] ?? []).forEach((f) => f()) }
    return w
  }

  it('stream.closed displaced: dừng hẳn, không hẹn nối lại kể cả khi EventSource báo lỗi sau đó', async () => {
    const f = fakeLink()
    f.link.start(); await tick()
    f.handlers[0]!.open(); await tick()
    f.handlers[0]!.event('', { type: 'stream.closed', reason: 'displaced' })
    f.handlers[0]!.error() // máy chủ đóng luồng: EventSource báo lỗi
    await tick()
    expect(f.delays).toEqual([]); expect(f.calls.ticket).toBe(1); expect(f.closed()).toBe(1)
    expect(f.seen.at(-1)).toEqual({ type: 'stream.closed', reason: 'displaced' })
    expect(f.link.parked()).toBe('displaced')
  })

  it('displaced: tab hiện lại thì nối lại đúng một lần (vé mới, tải lại lịch sử); visibilitychange + focus cùng lúc không nối hai lần', async () => {
    const f = fakeLink(), w = fakeWin()
    F.bindResume(f.link, w, () => w.visible)
    f.link.start(); await tick()
    f.handlers[0]!.open(); await tick()
    f.handlers[0]!.event('', { type: 'stream.closed', reason: 'displaced' })
    w.fire('focus'); w.fire('visibilitychange'); await tick() // còn ẩn: không làm gì
    expect(f.calls.ticket).toBe(1)
    w.visible = true
    w.fire('visibilitychange'); w.fire('focus'); w.fire('visibilitychange'); await tick()
    expect(f.calls.ticket).toBe(2); expect(f.handlers).toHaveLength(2)
    expect(f.seen.some((e) => e.type === 'stream.resumed')).toBe(true)
    f.handlers[1]!.open(); await tick()
    expect(f.calls.history).toBe(2)
    // Đang chạy bình thường: hiện lại / focus không mở luồng mới.
    w.fire('focus'); await tick()
    expect(f.calls.ticket).toBe(2)
    expect(f.delays).toEqual([])
  })

  it('N tab ẩn bị chen chỗ không tự nối lại; chỉ tab được focus nối lại', async () => {
    const tabs = Array.from({ length: 5 }, () => { const f = fakeLink(), w = fakeWin(); F.bindResume(f.link, w, () => w.visible); return { f, w } })
    for (const { f } of tabs) { f.link.start(); await tick(); f.handlers[0]!.open() }
    await tick()
    for (const { f } of tabs) { f.handlers[0]!.event('', { type: 'stream.closed', reason: 'displaced' }); f.handlers[0]!.error() }
    for (const { w } of tabs) { w.fire('visibilitychange'); w.fire('focus') }
    await tick()
    expect(tabs.map(({ f }) => f.calls.ticket)).toEqual([1, 1, 1, 1, 1])
    expect(tabs.every(({ f }) => f.delays.length === 0 && f.timers.length === 0)).toBe(true)
    tabs[2]!.w.visible = true; tabs[2]!.w.fire('visibilitychange'); await tick()
    expect(tabs.map(({ f }) => f.calls.ticket)).toEqual([1, 1, 2, 1, 1])
  })

  it('stream.closed key_rotated / channel_off: dừng hẳn, hiện lại cũng không nối; reduce về trạng thái off', async () => {
    for (const reason of ['key_rotated', 'channel_off']) {
      const f = fakeLink(), w = fakeWin()
      F.bindResume(f.link, w, () => w.visible)
      f.link.start(); await tick()
      f.handlers[0]!.event('', { type: 'stream.closed', reason }); f.handlers[0]!.error()
      w.visible = true; w.fire('visibilitychange'); w.fire('focus'); await tick()
      expect(f.calls.ticket).toBe(1); expect(f.delays).toEqual([])
      const s = F.reduce(undefined, { type: 'stream.closed', reason })
      expect(s.threadState).toBe('off')
    }
    let s = F.reduce(undefined, { type: 'stream.closed', reason: 'displaced' })
    expect(s.closed).toBe('displaced'); expect(s.threadState).toBe('bot')
    s = F.reduce(s, { type: 'stream.resumed' })
    expect(s.closed).toBeNull()
  })

  it('accent chỉ nhận #rrggbb thường', () => {
    expect(F.accentOk('#0f5fc2')).toBe(true)
    expect(F.accentOk('#0F5FC2')).toBe(false)
    expect(F.accentOk('red;background:url(x)')).toBe(false)
  })

  it('rating: history/message.created giữ rating (1 hoặc -1), giá trị lạ bị bỏ; sự kiện rating đặt và gỡ điểm', () => {
    const R = F.reduce
    let s = R(undefined, { type: 'history', items: [{ id: 'm1', sender: 'bot', text: 'a', createdAt: '2026-11-26T07:00:01.000Z', rating: -1 }, { id: 'm2', sender: 'bot', text: 'b', createdAt: '2026-11-26T07:00:02.000Z', rating: 7 }] })
    expect(s.messages.map((m: { rating?: number }) => m.rating)).toEqual([-1, undefined])
    s = R(s, { ...bot('m3', 'c', '2026-11-26T07:00:03.000Z'), rating: 1 })
    expect(s.messages[2].rating).toBe(1)
    s = R(s, { type: 'rating', id: 'm2', value: 1 })
    expect(s.messages[1].rating).toBe(1)
    s = R(s, { type: 'rating', id: 'm1', value: null })
    expect('rating' in s.messages[0]).toBe(false)
    // bản server không kèm rating thay bản cũ cùng id
    s = R(s, bot('m2', 'b', '2026-11-26T07:00:02.000Z'))
    expect(s.messages[1].rating).toBeUndefined()
  })
})
