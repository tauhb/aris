import { Icon } from '../components/Icon.tsx'
import { usePopover } from '../lib/usePopover.ts'

/** Nút viền "Thêm nguồn" mở menu bốn mục (bản vẽ cd-them-nguon): app, máy chủ MCP, API OpenAPI, API GraphQL. */
export function AddSourceMenu(p: { canAddMcp: boolean; canInstall: boolean; onApps(): void; onMcp(): void; onApi(kind: 'openapi' | 'graphql'): void }) {
  const pop = usePopover()
  const pick = (fn: () => void) => () => { pop.setOpen(false); fn() }
  return (
    <div className="kn-more src-add" ref={pop.ref}>
      <button type="button" className="kn-btn" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <Icon name="plus" />Thêm nguồn<Icon name="down" />
      </button>
      {pop.open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={pick(p.onApps)}><span>App Google, Composio</span></button>
          {p.canAddMcp && <button type="button" role="menuitem" onClick={pick(p.onMcp)}><span>Máy chủ MCP</span></button>}
          {p.canInstall && <button type="button" role="menuitem" onClick={pick(() => p.onApi('openapi'))}><span>API OpenAPI</span></button>}
          {p.canInstall && <button type="button" role="menuitem" onClick={pick(() => p.onApi('graphql'))}><span>API GraphQL</span></button>}
        </div>
      )}
    </div>
  )
}
