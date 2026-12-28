import { ProviderLogo } from '../../components/ProviderLogo.tsx'
import { providerById } from '../../lib/providers.ts'

export type VoiceKind = 'openai' | 'elevenlabs' | 'openai_compat' | 'fpt'
export const VOICE_KIND_LABEL: Record<VoiceKind, string> = { openai: 'OpenAI', elevenlabs: 'ElevenLabs', fpt: 'FPT.AI', openai_compat: 'Tương thích OpenAI' }
export const VOICE_KINDS: VoiceKind[] = ['openai', 'elevenlabs', 'fpt', 'openai_compat']

/** Logo hãng giọng: OpenAI dùng logo thật, server tương thích dùng biểu tượng máy chủ, hãng khác dùng ô chữ cái đầu (không vẽ logo giả). */
export function VoiceLogo({ kind }: { kind: VoiceKind }) {
  if (kind === 'openai') return <ProviderLogo provider={providerById('openai')} />
  if (kind === 'openai_compat') return <ProviderLogo provider={null} />
  return <span className="prov-logo voice-letter" aria-hidden="true">{VOICE_KIND_LABEL[kind][0]}</span>
}
