import { useContext, useEffect, useSyncExternalStore } from 'react'
import { RpcContext, type Rpc } from '../rpc.ts'

export type VoiceList = Awaited<ReturnType<Rpc['voice']['list']>>

// Một bản dùng chung cho mọi nút Đọc to và mic (nhiều tin, nhiều khung soạn): tải một lần, Cài đặt → Voice tải lại sau mỗi lần đổi.
let data: VoiceList | undefined
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }
const sub = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }

let seq = 0
/** Lần tải sau thắng: phản hồi cũ về muộn (đổi lựa chọn hai lần liền, hay đã đăng xuất) không ghi đè. */
export function reloadVoiceList(rpc: Pick<Rpc, 'voice'>): Promise<void> {
  const my = ++seq
  const p: Promise<void> = rpc.voice.list().then((d) => { if (my === seq) { data = d; emit() } }).catch(() => {}).finally(() => { if (loading === p) loading = null })
  loading = p
  return p
}

/** Đăng xuất (và test): bỏ bản đã tải và mọi lần tải đang bay. */
export function resetVoiceList(d?: VoiceList): void { seq++; data = d; loading = null; emit() }

/**
 * Khoá giọng và lựa chọn của người dùng (GĐ 6B). Không có RpcContext (ô nhắn dựng riêng trong test) thì không có dữ liệu:
 * đọc to và mic chạy bằng trình duyệt như 6A.
 */
export function useVoiceList(): { data: VoiceList | undefined } {
  const rpc = useContext(RpcContext)
  const d = useSyncExternalStore(sub, () => data, () => undefined)
  useEffect(() => { if (rpc?.voice?.list && !data && !loading) void reloadVoiceList(rpc) }, [rpc])
  return { data: d }
}

/** Mic dùng hãng khi người dùng chọn một khoá, hoặc "Theo công ty" và công ty có khoá nhận giọng. */
export function sttViaServer(v: VoiceList | undefined): boolean {
  if (!v) return false
  if (v.pref.sttWith === 'browser') return false
  if (v.pref.sttWith === 'org') return !!v.orgStt
  return v.keys.some((k) => k.id === v.pref.sttWith && k.canListen)
}
