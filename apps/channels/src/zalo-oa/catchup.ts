import { CATCHUP } from '@aris/contracts/channels'
import type { ZaloOaAdapter } from '../adapters/zalo-oa.ts'
import type { Deps } from '../deps.ts'
import { enrichInbound } from '../guest-media.ts'
import { ingest } from '../ingest.ts'
import { loadChannel } from '../store.ts'

/** Kênh Zalo OA nối lại sau "Mất kết nối": lấy bù tin 24 giờ gần nhất; trùng mã (msg_id) thì ingest bỏ. Trả số tin mới ghi. */
export async function catchUpZaloOa(d: Deps, channelId: string): Promise<number> {
  const ch = await loadChannel(d.sys, channelId)
  if (!ch || ch.kind !== 'zalo_oa' || ch.status !== 'connected') return 0
  const a = d.adapters.forChannel(ch) as ZaloOaAdapter
  let n = 0
  for (const got of await a.recent(new Date(d.now().getTime() - CATCHUP.maxAgeMs))) {
    // Câu OA trả lời trước lúc bật lại sau khôi phục: chỉ lưu (ingest).
    const ev = got.type === 'own_message' ? { ...got, restored: !!d.hold?.(got.at) } : got
    if ((await ingest(d, ch.id, ev)) === 'duplicate') continue
    n++
    await enrichInbound(d, ch.id, ev)
  }
  return n
}
