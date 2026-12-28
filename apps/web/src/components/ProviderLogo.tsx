import type { ProviderDef } from '../lib/providers.ts'
import { Icon } from './Icon.tsx'

/** Logo nhà cung cấp model; server không rõ nguồn thì dùng icon máy chủ, không dùng icon "AI" chung chung. */
export function ProviderLogo({ provider }: { provider: ProviderDef | null }) {
  if (!provider) return <span className="prov-logo custom" title="Server tương thích OpenAI"><Icon name="server" /></span>
  // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG sinh từ bộ logo đã kiểm (providers.gen.ts), không phải nội dung người dùng
  return <span className="prov-logo" title={provider.label} dangerouslySetInnerHTML={{ __html: provider.svg }} />
}
