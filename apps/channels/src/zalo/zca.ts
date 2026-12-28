import { LoginQRCallbackEventType, ThreadType, Zalo, ZaloApiError, ZaloApiLoginQRAborted, type API } from 'zca-js'
import { type ZaloClient, type ZaloConn, type ZaloCred, type ZaloGroupEvent, ZaloLoginError, type ZaloRawMessage } from './client.ts'

/** Không bao giờ để zca-js in ra console (cookie, mã QR) hay gọi npm kiểm bản mới; nghe cả tin của chính tài khoản (chủ gõ từ điện thoại). */
export const ZCA_OPTIONS = { logging: false, checkUpdate: false, selfListen: true } as const
/** Zalo gắn phiên với userAgent lúc quét mã; mọi lần đăng nhập lại dùng đúng chuỗi đã lưu trong phiên. */
export const ZALO_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

/** Thông điệp ZaloApiError của zca-js 2.2.0 (zalo.js) nghĩa là Zalo từ chối phiên. */
const AUTH_MESSAGES = ['Đăng nhập thất bại', 'Khởi tạo ngữ cảnh thất bại', 'Missing required params']
const isZcaError = (e: unknown) => e instanceof ZaloApiError || (e as { name?: unknown })?.name === 'ZcaApiError'

/**
 * Lỗi đăng nhập của zca-js. Lớp ZaloApiError (tên thật "ZcaApiError") dùng cho cả lỗi phiên lẫn lỗi HTTP tạm, nên phân theo thông điệp:
 * chỉ "Đăng nhập thất bại", "Khởi tạo ngữ cảnh thất bại", "Missing required params" là phiên hỏng (auth); "Failed to fetch…", "Missing signkey"
 * và mọi lỗi khác coi là mạng để thử lại (không đánh kicked nhầm). ZaloApiLoginQRAborted → aborted.
 * Không giữ thông điệp gốc (có thể chứa cookie).
 */
export function classifyLoginError(e: unknown): ZaloLoginError {
  const name = (e as { name?: unknown })?.name
  if (e instanceof ZaloApiLoginQRAborted || name === 'ZaloApiLoginQRAborted') return new ZaloLoginError('aborted', 'Đã huỷ')
  if (isZcaError(e)) {
    const msg = String((e as { message?: unknown }).message ?? '')
    if (AUTH_MESSAGES.some((m) => msg.startsWith(m))) return new ZaloLoginError('auth', 'Phiên Zalo không còn dùng được')
  }
  return new ZaloLoginError('network', 'Không gọi được Zalo')
}

/** Hạn giờ gọi Zalo: chữ 30 giây, tệp 120 giây. */
export const ZALO_CALL_MS = { text: 30_000, file: 120_000 } as const
/** Hết giờ thì ném lỗi tên TimeoutError (bộ nối coi là lỗi mạng tạm). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    t = setTimeout(() => { const e = new Error('Zalo không trả lời kịp'); e.name = 'TimeoutError'; reject(e) }, ms)
    t.unref?.()
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(t))
}

type ZcaMsg = { type?: number; threadId?: string; isSelf?: boolean; data?: { msgId?: unknown; uidFrom?: unknown; dName?: unknown; msgType?: unknown; content?: unknown; mentions?: Array<{ uid?: unknown; [k: string]: unknown }>; quote?: { ownerId?: unknown } | null; ts?: unknown } }
export function toRaw(m: ZcaMsg): ZaloRawMessage | null {
  const d = m?.data
  if (!d?.msgId || !m.threadId) return null
  return {
    threadId: String(m.threadId), group: m.type === ThreadType.Group, isSelf: !!m.isSelf, msgId: String(d.msgId),
    fromUid: String(d.uidFrom ?? ''), fromName: typeof d.dName === 'string' ? d.dName : '', msgType: String(d.msgType ?? ''), content: d.content,
    mentionUids: Array.isArray(d.mentions) ? d.mentions.map((x) => String(x?.uid ?? '')) : [],
    quoteOwnerUid: d.quote?.ownerId ? String(d.quote.ownerId) : null, ts: Number(d.ts) || 0,
  }
}

/** block_member (chặn khỏi nhóm) ánh xạ như remove_member. */
type ZcaGroupEvent = { type?: string; threadId?: string; isSelf?: boolean; data?: { groupName?: string; updateMembers?: Array<{ id?: unknown; [k: string]: unknown } | string> } }
export function toGroupEvent(e: ZcaGroupEvent): ZaloGroupEvent | null {
  const type = e?.type === 'block_member' ? 'remove_member' : e?.type
  if (type !== 'join' && type !== 'leave' && type !== 'remove_member') return null
  const ids = (e.data?.updateMembers ?? []).map((u) => (typeof u === 'string' ? u : String(u?.id ?? '')))
  return { type, groupId: String(e.threadId ?? ''), title: e.data?.groupName || 'Nhóm Zalo', memberUids: ids }
}

const threadType = (group: boolean) => (group ? ThreadType.Group : ThreadType.User)

function wrap(api: API): ZaloConn {
  let stopped = false
  return {
    async account() {
      const uid = String(api.getOwnId())
      const p = (await withTimeout(api.fetchAccountInfo(), ZALO_CALL_MS.text)).profile
      return { uid, name: p.displayName || p.zaloName || 'Zalo', phone: p.phoneNumber || null }
    },
    credentials(): ZaloCred {
      const c = api.getContext()
      return { uid: String(c.uid ?? api.getOwnId()), cookie: c.cookie.toJSON()?.cookies ?? [], imei: c.imei, userAgent: c.userAgent }
    },
    listen(h) {
      const l = api.listener
      l.on('message', (m) => { const r = toRaw(m as ZcaMsg); if (r) h.message(r) })
      l.on('old_messages', (ms, type) => h.old(ms.map((m) => toRaw(m as ZcaMsg)).filter((x): x is ZaloRawMessage => !!x), type === ThreadType.Group))
      l.on('group_event', (e) => { const g = toGroupEvent(e as ZcaGroupEvent); if (g) h.group(g) })
      l.on('cipher_key', () => h.ready())
      l.on('closed', (code) => { if (!stopped) h.closed(Number(code)) })
      l.on('error', (e) => h.error(e))
      // Tự quyết nối lại: zca-js không phân biệt bị đá với mất mạng.
      l.start({ retryOnClose: false })
    },
    requestOld(group, last) {
      try { api.listener.requestOldMessages(threadType(group), last) } catch { /* websocket chưa sẵn sàng: bỏ lượt này */ }
    },
    async groupName(id) {
      const r = await api.getGroupInfo(id)
      return String((r?.gridInfoMap as Record<string, { name?: string }> | undefined)?.[id]?.name || 'Nhóm Zalo')
    },
    async sendText(threadId, group, text) {
      const r = await withTimeout(api.sendMessage(text, threadId, threadType(group)), ZALO_CALL_MS.text)
      return { msgId: String(r.message?.msgId ?? '') }
    },
    async sendFile(threadId, group, f, caption) {
      const r = await withTimeout(api.sendMessage({ msg: caption ?? '', attachments: [{ data: f.data, filename: f.name as `${string}.${string}`, metadata: { totalSize: f.data.byteLength } }] }, threadId, threadType(group)), ZALO_CALL_MS.file)
      return { msgId: String(r.attachment?.[0]?.msgId ?? r.message?.msgId ?? '') }
    },
    async leaveGroup(id) { await withTimeout(api.leaveGroup(id), ZALO_CALL_MS.text) },
    close() { stopped = true; try { api.listener.stop() } catch { /* đã đóng */ } },
  }
}

export function zcaClient(): ZaloClient {
  return {
    loginQr(onEvent) {
      let actions: { retry(): unknown; abort(): unknown } | null = null
      let aborted = false
      const done = (async () => {
        let api: API | null = null
        try {
          api = await new Zalo(ZCA_OPTIONS).loginQR({ userAgent: ZALO_USER_AGENT }, (ev) => {
            if (ev.actions) actions = ev.actions
            // Huỷ trước khi có sự kiện QR đầu tiên: lúc đó chưa có actions để huỷ, huỷ ngay khi có.
            if (aborted) { ev.actions?.abort(); return }
            if (ev.type === LoginQRCallbackEventType.QRCodeGenerated) onEvent({ type: 'qr', image: ev.data.image })
            else if (ev.type === LoginQRCallbackEventType.QRCodeScanned) onEvent({ type: 'scanned', name: ev.data.display_name })
            else if (ev.type === LoginQRCallbackEventType.QRCodeExpired) onEvent({ type: 'expired' })
            else if (ev.type === LoginQRCallbackEventType.QRCodeDeclined) onEvent({ type: 'declined' })
          })
        } catch (e) { throw aborted ? new ZaloLoginError('aborted', 'Đã huỷ') : classifyLoginError(e) }
        if (!api || aborted) throw new ZaloLoginError('aborted', 'Đã huỷ')
        return wrap(api)
      })()
      return { done, retry: () => { actions?.retry() }, abort: () => { aborted = true; actions?.abort() } }
    },
    async login(cred) {
      try { return wrap(await new Zalo(ZCA_OPTIONS).login({ cookie: cred.cookie as never, imei: cred.imei, userAgent: cred.userAgent })) } catch (e) { throw classifyLoginError(e) }
    },
  }
}
