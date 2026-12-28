import { beforeEach, expect, test, vi } from 'vitest'

const made: Array<Record<string, unknown>> = []
// Lớp lỗi lấy từ zca-js thật (tên thật "ZcaApiError"); chỉ giả Zalo để không gọi mạng.
vi.mock('zca-js', async () => {
  const real = await vi.importActual<typeof import('zca-js')>('zca-js')
  return {
    ThreadType: { User: 0, Group: 1 },
    LoginQRCallbackEventType: { QRCodeGenerated: 0, QRCodeExpired: 1, QRCodeScanned: 2, QRCodeDeclined: 3, GotLoginInfo: 4 },
    ZaloApiError: real.ZaloApiError, ZaloApiLoginQRAborted: real.ZaloApiLoginQRAborted,
    Zalo: class { constructor(o: Record<string, unknown>) { made.push(o) } async login() { throw new real.ZaloApiError('Đăng nhập thất bại') } },
  }
})
const { ZaloApiError, ZaloApiLoginQRAborted } = await vi.importActual<typeof import('zca-js')>('zca-js')
const { classifyLoginError, toGroupEvent, toRaw, withTimeout, zcaClient, ZCA_OPTIONS } = await import('../src/zalo/zca.ts')
const { toSendError, ZALO_SEND_CODES } = await import('../src/adapters/zalo-personal.ts')
beforeEach(() => { made.length = 0 })

test('zca-js luôn tắt log, tắt kiểm bản mới, nghe tin của chính tài khoản', async () => {
  expect(ZCA_OPTIONS).toEqual({ logging: false, checkUpdate: false, selfListen: true })
  await expect(zcaClient().login({ uid: '1', cookie: [], imei: 'i', userAgent: 'u' })).rejects.toMatchObject({ kind: 'auth' })
  expect(made).toEqual([ZCA_OPTIONS])
})

test('lỗi đăng nhập (lớp lỗi thật của zca-js): chỉ ba thông điệp phiên hỏng là auth; lỗi HTTP tạm là mạng; huỷ là aborted; không giữ thông điệp gốc', () => {
  expect(new ZaloApiError('x').name).toBe('ZcaApiError')
  expect(classifyLoginError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))).toMatchObject({ kind: 'network', message: 'Không gọi được Zalo' })
  for (const m of ['Đăng nhập thất bại', 'Khởi tạo ngữ cảnh thất bại.', 'Missing required params']) expect(classifyLoginError(new ZaloApiError(m))).toMatchObject({ kind: 'auth' })
  for (const m of ['Failed to fetch login info: Bad Gateway', 'Failed to fetch server info: lỗi', 'Missing signkey', 'Invalid context {"cookie":"zpw_sek=bi-mat"}']) {
    const r = classifyLoginError(new ZaloApiError(m))
    expect(r).toMatchObject({ kind: 'network' })
    expect(r.message).not.toContain('zpw_sek')
  }
  // Lỗi khác bundle (không cùng lớp) vẫn nhận theo tên thật.
  expect(classifyLoginError(Object.assign(new Error('Đăng nhập thất bại'), { name: 'ZcaApiError' }))).toMatchObject({ kind: 'auth' })
  expect(classifyLoginError(new ZaloApiLoginQRAborted())).toMatchObject({ kind: 'aborted' })
  expect(classifyLoginError(new Error('lạ'))).toMatchObject({ kind: 'network' })
})

test('lỗi gửi: kiểm tra cục bộ của zca-js là vĩnh viễn; mã đã biết theo bảng; mã lạ, mạng, hết giờ là tạm; không nối thông điệp gốc', async () => {
  for (const m of ['File extension "exe" is not allowed', 'File a.pdf size exceed maximum size of 1MB', 'Exceed maximum file of 10', 'Missing message content']) {
    const e = toSendError(new ZaloApiError(m))
    expect([e.kind, e.code]).toEqual(['permanent', 'bad_request'])
    expect(e.message).not.toContain(m)
  }
  expect(toSendError(new ZaloApiError('lạ', 999))).toMatchObject({ kind: 'temporary', code: 'upstream' })
  Object.assign(ZALO_SEND_CODES, { 901: 'blocked', 902: 'gone', 903: 'rate' })
  try {
    expect([toSendError(new ZaloApiError('a', 901))].map((e) => [e.kind, e.code])).toEqual([['permanent', 'blocked']])
    expect([toSendError(new ZaloApiError('a', 902))].map((e) => [e.kind, e.code])).toEqual([['permanent', 'gone']])
    expect([toSendError(new ZaloApiError('a', 903))].map((e) => [e.kind, e.code])).toEqual([['temporary', 'rate']])
  } finally { for (const k of ['901', '902', '903']) delete ZALO_SEND_CODES[k] }
  expect(toSendError(new TypeError('fetch failed'))).toMatchObject({ kind: 'temporary', code: 'network' })
  const late: unknown = await withTimeout(new Promise(() => {}), 5).catch((e: unknown) => e)
  expect(late).toMatchObject({ name: 'TimeoutError' })
  expect(toSendError(late)).toMatchObject({ kind: 'temporary', code: 'network' })
})

test('tin zca-js thành ZaloRawMessage: nhóm, nhắc tên, trích tin, giờ', () => {
  expect(toRaw({ type: 1, threadId: 'g1', isSelf: false, data: { msgId: '77', uidFrom: 'u2', dName: 'Anh Quân', msgType: 'webchat', content: '@Shop giá sỉ?', mentions: [{ uid: 'me', pos: 0, len: 5 }], quote: { ownerId: 'me' }, ts: '1700000000000' } }))
    .toEqual({ threadId: 'g1', group: true, isSelf: false, msgId: '77', fromUid: 'u2', fromName: 'Anh Quân', msgType: 'webchat', content: '@Shop giá sỉ?', mentionUids: ['me'], quoteOwnerUid: 'me', ts: 1700000000000 })
  expect(toRaw({ type: 0, threadId: 'u3', data: {} })).toBeNull()
})

test('sự kiện nhóm: chỉ join/leave/remove_member, lấy id thành viên', () => {
  expect(toGroupEvent({ type: 'join', threadId: 'g1', isSelf: false, data: { groupName: 'Đại lý miền Nam', updateMembers: [{ id: 'me', dName: 'Shop' }] } }))
    .toEqual({ type: 'join', groupId: 'g1', title: 'Đại lý miền Nam', memberUids: ['me'] })
  expect(toGroupEvent({ type: 'block_member', threadId: 'g1', data: { updateMembers: ['me'] } })).toMatchObject({ type: 'remove_member', memberUids: ['me'] })
  expect(toGroupEvent({ type: 'update_avatar', threadId: 'g1', data: {} })).toBeNull()
})

test('huỷ lượt quét trước sự kiện QR đầu: huỷ ngay khi zca-js đưa actions, không báo QR', async () => {
  // Giả lập loginQR: sự kiện đầu tới sau khi người dùng đã huỷ.
  const { Zalo } = await import('zca-js') as unknown as { Zalo: { prototype: Record<string, unknown> } }
  let aborts = 0
  Zalo.prototype.loginQR = async (_o: unknown, cb: (ev: unknown) => void) => {
    await new Promise((r) => setTimeout(r, 5))
    cb({ type: 0, data: { image: 'x' }, actions: { abort: () => { aborts++ }, retry: () => {} } })
    throw new ZaloApiLoginQRAborted()
  }
  const events: unknown[] = []
  const q = zcaClient().loginQr((e) => events.push(e))
  q.abort()
  await expect(q.done).rejects.toMatchObject({ kind: 'aborted' })
  expect(aborts).toBe(1)
  expect(events).toEqual([])
})
