import { elevenlabsAdapter } from './elevenlabs.ts'
import { fptAdapter } from './fpt.ts'
import { openaiAdapter } from './openai.ts'
import type { AdapterOptions, VoiceAdapter } from './types.ts'

export * from './types.ts'
export { compatBase, OPENAI_VOICES } from './openai.ts'
export { FPT_VOICES } from './fpt.ts'
export { AUDIO_MAX_BYTES } from './http.ts'

/** Bộ chuyển theo hãng. `fetch` phải là `modelFetch` đã gắn chính sách mạng. */
export function makeVoiceAdapter(o: AdapterOptions): VoiceAdapter {
  switch (o.kind) {
    case 'openai': case 'openai_compat': return openaiAdapter(o)
    case 'elevenlabs': return elevenlabsAdapter(o)
    case 'fpt': return fptAdapter(o)
  }
}

/** Hãng có nhận giọng không (FPT.AI chỉ đọc). */
export const kindCanListen = (k: AdapterOptions['kind']) => k !== 'fpt'
