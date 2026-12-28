import { CHANNEL_GLYPH, CHANNEL_GLYPH_VIEWBOX } from './channel-logos.ts'
import { Icon } from './Icon.tsx'

const LETTER = { telegram: 'T', zalo_personal: 'Z', zalo_bot: 'ZB', slack: 'S', lark: 'L', messenger: 'M', instagram: 'I', zalo_oa: 'Z', web_widget: 'W', email: '@' } as const
/**
 * Logo loại kênh trong ô nền xám: glyph một màu (Simple Icons, xem channel-logos.ts) tô bằng currentColor theo màu chữ phụ của app.
 * Kênh chưa có glyph (Slack, Lark không có trong Simple Icons) giữ ô chữ S, L, không vẽ logo giả.
 * Ba kênh Zalo dùng chung một glyph; loại kênh được phân biệt bằng nhãn chữ cạnh tên ("Zalo OA", "Zalo Bot"; Cài đặt có tên loại đầy đủ).
 * Dùng chung cho Cài đặt → Kênh (28px), hộp thư khách (16px, 20px) và nhãn "qua Slack" (14px). Luôn aria-hidden.
 */
export function ChannelLogo({ kind, size = 28 }: { kind: keyof typeof LETTER; size?: number }) {
  const small = size <= 20
  const radius = small ? 5 : undefined
  // Website: quả địa cầu nét mỏng của app (không thuộc hãng nào, nên không có glyph Simple Icons).
  if (kind === 'web_widget') {
    return (
      <span className="ch-logo" style={{ width: size, height: size, borderRadius: radius }} aria-hidden="true">
        <span style={{ display: 'grid', width: Math.round(size * (small ? 0.68 : 0.6)), height: Math.round(size * (small ? 0.68 : 0.6)) }}><Icon name="globe" /></span>
      </span>
    )
  }
  const glyph = CHANNEL_GLYPH[kind as keyof typeof CHANNEL_GLYPH]
  if (glyph) {
    const g = Math.round(size * (small ? 0.68 : 0.6))
    return (
      <span className="ch-logo" style={{ width: size, height: size, borderRadius: radius }} aria-hidden="true">
        <svg viewBox={CHANNEL_GLYPH_VIEWBOX} width={g} height={g} fill="currentColor" focusable="false"><path d={glyph} /></svg>
      </span>
    )
  }
  const k = LETTER[kind]
  const fs = Math.round(size * (small ? 0.55 : 0.45) * (k.length > 1 ? 0.82 : 1))
  return (
    <span className="ch-logo" style={{ width: size, height: size, fontSize: fs, borderRadius: radius }} aria-hidden="true">
      {k}
    </span>
  )
}
