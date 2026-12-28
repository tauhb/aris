import { Fragment } from 'react'
import { Icon } from '../components/Icon.tsx'
import { ProviderLogo } from '../components/ProviderLogo.tsx'
import { planLabel, providerById, providerOfCred, shortModelName } from '../lib/providers.ts'
import { usePopover } from '../lib/usePopover.ts'
import { AGENTS, agentGroups, type AgentOption } from './agentModels.ts'

/** Tên model trên máy; hai máy trở lên thì nói rõ máy nào. */
export function AgentModelName({ options, o }: { options: AgentOption[]; o: AgentOption }) {
  const many = new Set(options.map((x) => x.computerId)).size > 1
  return <span className="mm-plan"><span>{o.model}</span>{many && <small>Trên {o.machineName}</small>}</span>
}

interface Cred { id: string; label: string; baseUrl: string | null; models: string[]; scope?: 'org' | 'personal'; spaceId?: string | null; active?: boolean; deepseek?: boolean; authKind?: 'api_key' | 'chatgpt' | 'supergrok' | 'copilot'; planOwnerName?: string | null; /** Model chỉ trò chuyện (trượt bài thử công cụ): vẫn chọn được, chuỗi xếp nó sau. */ noTools?: string[] }

/** Tên model, kèm nhãn chủ gói nếu là gói ChatGPT. */
const OptionName = ({ c, name, title }: { c: Cred; name: string; title?: string }) => (c.authKind && c.authKind !== 'api_key'
  ? <span className="mm-plan" title={title}><span>{name}</span><small>{planLabel(c.planOwnerName, c.label)}</small></span>
  : <span title={title}>{name}</span>)

export const NO_TOOLS = 'Chỉ trò chuyện'
/** Model chỉ trò chuyện (trượt bài thử công cụ): có nhãn, vẫn chọn được. */
export const lacksTools = (c: { noTools?: string[] } | undefined, m: string) => !!c?.noTools?.includes(m)
const Locked = () => <small className="mm-locked">{NO_TOOLS}</small>

/** Mức suy luận: null là mặc định của model. Nhãn theo bản vẽ. */
const LEVELS: Array<{ value: 'off' | 'high' | 'max' | null; label: string }> = [
  { value: null, label: 'Mặc định' }, { value: 'off', label: 'Tắt' }, { value: 'high', label: 'Cao' }, { value: 'max', label: 'Tối đa' },
]

/**
 * Chọn model của bot ngay trên header; đổi có hiệu lực từ lượt sau.
 * Có `onThinking` và model đang chọn thuộc kết nối DeepSeek thì thêm mục Suy luận. Mức là của bot, không của model:
 * đổi model không đụng tới nó, và nó hiện lại khi quay về model DeepSeek.
 * Bot có chuỗi từ hai model trở lên (`chain`, dạng `<credentialId>/<model>`, đúng thứ tự): model đầu chuỗi là model của bot, danh sách
 * chia thành "Chuỗi của <bot>, theo thứ tự" và "Model khác". Chọn model vẫn là `onChange`; luật đổi chỗ trong chuỗi nằm ở máy chủ.
 */
export function ModelMenu({ creds, spaceId, shared = false, value, onChange, onManage, thinking = null, onThinking, chain = [], botName = 'bot', agent, agentOptions = [], onAgent }: {
  creds: Cred[]; spaceId?: string; shared?: boolean; value: string; onChange: (cred: string, model: string) => void; onManage: () => void
  thinking?: 'off' | 'high' | 'max' | null; onThinking?: (level: 'off' | 'high' | 'max' | null) => void
  chain?: string[]; botName?: string
  /** Bot đang chạy bằng CLI: CLI nào, model trên máy nào. Khi đó không có chuỗi. */
  agent?: Pick<AgentOption, 'agent' | 'computerId' | 'model'> | null
  agentOptions?: AgentOption[]; onAgent?: (o: AgentOption) => void
}) {
  const pop = usePopover()
  const chained = chain.length >= 2
  const head = chained ? chain[0]! : value
  const cut = head.indexOf('/')
  const cred = creds.find((c) => c.id === head.slice(0, cut))
  const model = cut > 0 ? head.slice(cut + 1) : ''
  // Cả chuỗi bị tắt mới báo; còn model khác chạy được thì nút không tô cảnh báo.
  const stopped = chained ? chain.every((v) => creds.find((c) => c.id === v.slice(0, v.indexOf('/')))?.active === false) : cred?.active === false
  const shown = agent ? agent.model : chained ? shortModelName(model) : model
  // Chọn được: model công ty, và model riêng ở đúng space cá nhân khi công ty còn cho phép. Gateway kiểm lại.
  const usable = creds.filter((c) => c.scope !== 'personal' || (c.active !== false && (!spaceId || c.spaceId === spaceId)))
  const groups: Array<[string, Cred[]]> = creds.some((c) => c.scope === 'personal')
    ? [['Của công ty', usable.filter((c) => c.scope !== 'personal')], ['Của bạn', usable.filter((c) => c.scope === 'personal')]]
    : usable.map((c) => [c.label, [c]])
  return (
    <div className="model-wrap" ref={pop.ref}>
      <button type="button" className={stopped ? 'model-btn stopped' : 'model-btn'} aria-haspopup="listbox" aria-expanded={pop.open} aria-label={shown ? `Model: ${shown}` : 'Chọn model'} onClick={() => pop.setOpen(!pop.open)}>
        {agent ? <Icon name="laptop" /> : cred && <ProviderLogo provider={providerOfCred(cred)} />}
        <span className={shown ? 'n' : 'n none'}>{shown || 'Chọn model'}</span>
        <Icon name="down" />
      </button>
      {pop.open && (
        <div className="menu model-menu">
          {chained ? (
            <ChainGroups creds={creds} usable={usable} chain={chain} botName={botName} shared={shared} onPick={(c, m) => { if (`${c}/${m}` !== head) onChange(c, m); pop.setOpen(false) }} />
          ) : (
            <div className="menu-list" role="listbox" aria-label="Model">
              {groups.map(([label, list]) => list.some((c) => c.models.length > 0) && [
                <p key={`g-${label}`} className="menu-group">{label}</p>,
                ...list.flatMap((c) => c.models.map((m) => {
                  const v = `${c.id}/${m}`
                  const chat = lacksTools(c, m)
                  return <button key={v} type="button" role="option" aria-selected={v === value} onClick={() => { if (v !== value) onChange(c.id, m); pop.setOpen(false) }}>
                    <ProviderLogo provider={providerOfCred(c)} /><span className="mm-col"><OptionName c={c} name={m} />{chat && <Locked />}</span>{v === value && <Icon name="check" />}</button>
                })),
              ])}
              {shared && <p className="menu-note">Space chung chỉ dùng model của công ty.</p>}
            </div>
          )}
          {agentOptions.length > 0 && (
            <div className="menu-sec">
              {agentGroups(agentOptions).map((g) => <Fragment key={g.agent}>
                <p className="menu-group">{g.head}</p>
                <div className="menu-list" role="listbox" aria-label={g.head}>
                  {g.options.map((o) => {
                    const on = agent?.agent === o.agent && agent.computerId === o.computerId && agent.model === o.model
                    return <button key={`${o.agent}/${o.computerId}/${o.model}`} type="button" role="option" aria-selected={on} onClick={() => { if (!on) onAgent?.(o); pop.setOpen(false) }}>
                      <ProviderLogo provider={providerById(AGENTS[o.agent].provider)} /><AgentModelName options={agentOptions} o={o} />{on && <Icon name="check" />}</button>
                  })}
                </div>
              </Fragment>)}
            </div>
          )}
          {onThinking && !agent && cred?.deepseek && (
            <div className="menu-sec">
              <p className="menu-group">Suy luận</p>
              <div className="menu-list" role="listbox" aria-label="Suy luận">
                {LEVELS.map((l) => <button key={l.label} type="button" role="option" aria-selected={l.value === thinking} onClick={() => { if (l.value !== thinking) onThinking(l.value); pop.setOpen(false) }}>
                  <span>{l.label}</span>{l.value === thinking && <Icon name="check" />}</button>)}
              </div>
            </div>
          )}
          <button type="button" className="menu-none" onClick={() => { pop.setOpen(false); onManage() }}>{usable.length || agentOptions.length ? 'Quản lý model' : 'Kết nối model'}</button>
        </div>
      )}
    </div>
  )
}

/** Danh sách theo chuỗi: các model của chuỗi đánh số theo thứ tự, model đầu có dấu chọn; các model còn lại ở nhóm "Model khác". */
function ChainGroups({ creds, usable, chain, botName, shared, onPick }: {
  creds: Cred[]; usable: Cred[]; chain: string[]; botName: string; shared: boolean; onPick: (cred: string, model: string) => void
}) {
  const inChain = chain.flatMap((v) => {
    const c = creds.find((x) => x.id === v.slice(0, v.indexOf('/')))
    return c ? [{ c, m: v.slice(v.indexOf('/') + 1) }] : []
  })
  const taken = new Set(chain)
  const others = usable.flatMap((c) => c.models.filter((m) => !taken.has(`${c.id}/${m}`)).map((m) => ({ c, m })))
  const option = ({ c, m }: { c: Cred; m: string }, rank: number | null, first: boolean) => {
    // Chọn ở đây là đưa lên làm model đầu; model chỉ trò chuyện vẫn chọn được, chuỗi xếp nó sau khi chạy.
    const chat = lacksTools(c, m)
    return (
      <button key={`${c.id}/${m}`} type="button" role="option" aria-selected={first} onClick={() => onPick(c.id, m)}>
        <span className="rank" aria-hidden="true">{rank}</span><ProviderLogo provider={providerOfCred(c)} /><span className="mm-col"><OptionName c={c} name={shortModelName(m)} title={m} />{chat && <Locked />}</span>{first && <Icon name="check" />}</button>
    )
  }
  return (
    <>
      <p className="menu-group">Chuỗi của {botName}, theo thứ tự</p>
      <div className="menu-list" role="listbox" aria-label={`Chuỗi của ${botName}`}>{inChain.map((e, i) => option(e, i + 1, i === 0))}</div>
      {others.length > 0 && (
        <>
          <p className="menu-group">Model khác</p>
          <div className="menu-list" role="listbox" aria-label="Model khác">{others.map((e) => option(e, null, false))}</div>
        </>
      )}
      {shared && <p className="menu-note">Space chung chỉ dùng model của công ty.</p>}
    </>
  )
}
