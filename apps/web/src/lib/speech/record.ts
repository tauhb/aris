/** Ghi âm cho mic qua hãng (GĐ 6B): MediaRecorder, 32 kbps, tối đa 60 giây. Âm thanh chỉ gửi lên server rồi bỏ. */
export const RECORD_MAX_MS = 60_000

export function canRecord(): boolean {
  return typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

/** webm/opus (Chrome, Firefox) hay mp4 (Safari). */
export function recordMime(): string | undefined {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']) if (MediaRecorder.isTypeSupported?.(m)) return m
  return undefined
}

export interface Recording { stop(): Promise<{ blob: Blob; ms: number } | null>; abort(): void }

/** Bắt đầu ghi; quyền mic bị chặn thì ném lỗi tên `NotAllowedError`. Quá 60 giây thì tự dừng (gọi onLimit). */
export async function startRecording(onLimit: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const mime = recordMime()
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32_000 })
  const chunks: Blob[] = []
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
  const t0 = Date.now()
  const release = () => { for (const t of stream.getTracks()) t.stop() }
  const timer = setTimeout(onLimit, RECORD_MAX_MS)
  rec.start()
  let done = false
  return {
    stop: () => new Promise((resolve) => {
      if (done) { resolve(null); return }
      done = true; clearTimeout(timer)
      rec.onstop = () => { release(); resolve({ blob: new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' }), ms: Date.now() - t0 }) }
      try { rec.stop() } catch { release(); resolve(null) }
    }),
    abort: () => { if (done) return; done = true; clearTimeout(timer); rec.onstop = null; try { rec.stop() } catch { /* đã dừng */ } release() },
  }
}

/** Gửi ghi âm, trả chữ; lỗi thì null. */
export async function transcribe(blob: Blob, p: { lang: string; seconds: number; botId?: string; groupId?: string }, f: typeof fetch = fetch): Promise<string | null> {
  const form = new FormData()
  form.set('audio', blob, `ghi-am.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`)
  form.set('lang', p.lang); form.set('seconds', String(Math.round(p.seconds * 10) / 10))
  if (p.botId) form.set('botId', p.botId)
  if (p.groupId) form.set('groupId', p.groupId)
  try {
    // Hãng chờ tối đa 20 giây phía server; quá 90 giây ở đây thì coi như lỗi, không để ô soạn khoá mãi.
    const r = await f('/api/voice/transcribe', { method: 'POST', body: form, credentials: 'same-origin', signal: AbortSignal.timeout(90_000) })
    if (!r.ok) return null
    const j = await r.json() as { text?: unknown }
    return typeof j.text === 'string' ? j.text : null
  } catch { return null }
}
