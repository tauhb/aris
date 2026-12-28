import { type IconName, Icon } from '../../components/Icon.tsx'
import { ProviderLogo } from '../../components/ProviderLogo.tsx'
import type { ProviderDef } from '../../lib/providers.ts'

const hostOf = (p: ProviderDef) => (p.baseUrl ? new URL(p.baseUrl).host : p.hosts[0] ?? '')

export function ProviderRow({ provider, icon, name, hint, state, connected, selected, onPick }: {
  provider: ProviderDef | null; /** Dòng không thuộc hãng nào: icon thay cho logo. */ icon?: IconName; name?: string; hint?: string; state?: string; connected?: boolean; selected?: boolean; onPick: () => void
}) {
  return (
    <button type="button" className="prov-row" aria-pressed={selected} onClick={onPick}>
      {icon ? <span className="prov-logo custom"><Icon name={icon} /></span> : <ProviderLogo provider={provider} />}
      <span className="name">{name ?? provider?.label ?? 'Server tương thích OpenAI'}</span>
      <span className="host">{hint ?? (provider ? hostOf(provider) : 'URL bạn nhập')}</span>
      {state && <span className="tag quiet">{state}</span>}
      {connected && <span className="tag quiet">Đã kết nối</span>}
      <Icon name={selected ? 'check' : 'chevron'} />
    </button>
  )
}
