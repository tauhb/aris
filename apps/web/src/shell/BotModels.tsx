import { Fragment, useEffect, useState } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Rpc } from '../lib/rpc.ts'
import { Icon } from '../components/Icon.tsx'
import { ProviderLogo } from '../components/ProviderLogo.tsx'
import { planLabel, providerById, providerOfCred, shortModelName } from '../lib/providers.ts'
import { useRpc } from '../lib/rpc.ts'
import { fromUsd, parseMoneyInput, safeMoney } from '../lib/money.ts'
import { fmtUntil } from '../lib/time.ts'
import { usePopover } from '../lib/usePopover.ts'
import { AGENTS, AGENT_NAMES, agentGroups, machineLabel, useAgentOptions, useSetAgentModel } from './agentModels.ts'
import { AgentModelName } from './ModelMenu.tsx'
import { PanelSec } from './PanelSec.tsx'

type Row = Awaited<ReturnType<Rpc['bots']['models']>>['chain'][number]
type Chain = Awaited<ReturnType<Rpc['bots']['models']>>
const MAX = 5

/** Dòng phụ dưới tên model: "<nhà cung cấp> · <trạng thái>"; hết lượt, khoá hỏng, chỉ trò chuyện thì chỉ trạng thái. */
function subOf(r: Row): { text: string; tone: '' | 'warn' | 'ok' | 'bad' } {
  if (!r.credentialId) return { text: 'Không khả dụng. Nhà cung cấp đã bị xoá', tone: 'bad' }
  if (r.offLabel) return { text: `Công ty đã tắt ${r.offLabel}`, tone: 'warn' }
  if (!r.usable) return { text: 'Không khả dụng', tone: 'bad' }
  const who = r.planOwnerName ? planLabel(r.planOwnerName, r.label ?? undefined) : (r.label ?? '')
  // Trạng thái cảnh báo đứng một mình (logo đã cho biết nhà cung cấp): panel 368px không đủ chỗ cho cả hai mà không xuống dòng giữa chữ.
  if (r.restUntil) return { text: r.restKind === 'auth' ? 'Khoá không còn hiệu lực' : `Hết lượt tới ${fmtUntil(r.restUntil)}`, tone: 'warn' }
  if (r.inUse) return { text: `${who} · Đang dùng`, tone: 'ok' }
  if (r.chatOnly) return { text: 'Chỉ trò chuyện', tone: 'warn' }
  if (r.planOwnerName) return { text: who, tone: '' }
  return { text: `${who} · ${r.scope === 'personal' ? 'Của bạn' : 'Của công ty'}`, tone: '' }
}

/**
 * Chuỗi model của bot, đọc từ máy chủ. Hết lượt và đang dùng đổi theo từng lượt chạy nên đọc lại theo kỳ.
 * Đang lưu thì không đọc lại: bản đọc về trước khi lưu xong sẽ đè mất thứ tự người dùng vừa chọn.
 * Ngăn bot và thanh trên cùng dùng chung khoá nên chung một bản.
 */
export function useBotModels(botId: string | undefined) {
  const rpc = useRpc()
  const saving = useIsMutating({ mutationKey: ['bot-models-save', botId] }) > 0
  return useQuery({ queryKey: ['bot-models', botId], queryFn: () => rpc.bots.models({ id: botId! }), enabled: !!botId, refetchInterval: saving ? false : 30_000, refetchOnWindowFocus: !saving })
}

/** NC15b: ô trần chi tiêu tháng của bot, theo đơn vị công ty; blur thì lưu. Giá trị hiện tại lấy từ trần 'bot' trong usage.month (chủ bot mới thấy). */
function BotBudgetInput({ botId }: { botId: string }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const month = useQuery({ queryKey: ['usage-month'], queryFn: () => rpc.usage.month({}) })
  const money = month.data ? safeMoney(month.data.money) : null
  const cur = month.data?.limits.find((l) => l.scope === 'bot' && l.scopeId === botId)?.limitUsd ?? null
  const shown = money && cur != null ? (money.currency === 'VND' ? fromUsd(cur, money).toLocaleString('vi-VN') : cur.toLocaleString('vi-VN', { maximumFractionDigits: 2 })) : ''
  const [text, setText] = useState(shown)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { setText(shown) }, [shown])
  const save = useMutation({
    mutationFn: (amount: number | null) => rpc.bots.setBudget({ id: botId, amount }),
    onSuccess: () => { setErr(null); void qc.invalidateQueries({ queryKey: ['usage-month'] }) },
    onError: (e) => setErr((e as Error).message),
  })
  const commit = () => {
    if (!money || text.trim() === shown) return
    const v = parseMoneyInput(text, money.currency)
    if (Number.isNaN(v)) { setErr('Số tiền không hợp lệ'); return }
    save.mutate(v)
  }
  return (
    <>
      <input id="bm-cap" aria-label="Trần của bot mỗi tháng" inputMode="decimal" placeholder="Không giới hạn" value={text} disabled={!money}
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      <span className="bg-faint">{money?.currency === 'VND' ? 'đ' : 'USD'}</span>
      {err && <span className="form-error small" role="alert">{err}</span>}
    </>
  )
}

/** Chuỗi model của bot: model đầu chạy trước, lỗi thì chuyển xuống model sau. Tối đa 5 model. */
export function BotModels({ bot, readOnly, openTick = 0 }: { bot: { id: string; spaceId: string; costReport?: 'off' | 'always' | 'near_limit'; ownerId?: string; engine?: string; agent?: keyof typeof AGENT_NAMES | null; agentComputerId?: string | null; agentModel?: string | null }; readOnly: boolean; openTick?: number }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const costReport = useMutation({
    mutationFn: (v: 'off' | 'always' | 'near_limit') => rpc.bots.update({ id: bot.id, patch: { costReport: v } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['bots'] }),
  })
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const ownsBot = !!me.data && !!bot.ownerId && bot.ownerId === me.data.user.id
  const pop = usePopover()
  const key = ['bot-models', bot.id]
  const mutationKey = ['bot-models-save', bot.id]
  const q = useBotModels(bot.id)
  const creds = useQuery({ queryKey: ['models'], queryFn: () => rpc.models.list() })
  const agentOptions = useAgentOptions(bot.spaceId)
  const setAgent = useSetAgentModel(bot.id)
  const save = useMutation({
    mutationKey,
    // Mỗi lần lưu gửi cả chuỗi và máy chủ không kiểm phiên bản, nên các lần lưu chạy nối đuôi nhau theo thứ tự bấm.
    scope: { id: `bot-models:${bot.id}` },
    mutationFn: (next: Row[]) => rpc.bots.setModels({ id: bot.id, chain: next.map((r) => ({ credentialId: r.credentialId, modelId: r.modelId })) }),
    // Hiện thứ tự mới ngay để bấm liên tiếp tính trên thứ tự đang thấy.
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: key })
      const prev = qc.getQueryData<Chain>(key)
      if (prev) qc.setQueryData<Chain>(key, { ...prev, chain: next })
      return { prev }
    },
    // Còn lần lưu khác phía sau thì không trả về thứ tự cũ (sẽ xoá thay đổi sau); lần cuối đọc lại từ máy chủ.
    onError: (_e, _v, ctx) => { if (ctx?.prev && qc.isMutating({ mutationKey }) <= 1) qc.setQueryData(key, ctx.prev) },
    onSettled: () => {
      if (qc.isMutating({ mutationKey }) > 1) return
      void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['bots'] })
    },
  })
  const rows = q.data?.chain ?? []
  // Chưa đọc xong hoặc đọc lỗi thì không có chuỗi thật để sửa: gửi lên lúc này sẽ ghi đè chuỗi thật bằng chuỗi rỗng.
  const editable = !readOnly && q.data?.canEdit === true
  // Dòng nhà cung cấp đã xoá gửi lại được, giữ nguyên vị trí; chuỗi gửi đi phải còn ít nhất một model thật.
  const sendable = (list: Row[]) => list.some((r) => r.credentialId)
  // Dòng đầu phải còn nhà cung cấp: dòng đã xoá mà đứng đầu thì đưa model thật đầu tiên lên trước nó.
  const send = (list: Row[]) => {
    const first = list.findIndex((r) => r.credentialId)
    save.mutate(first > 0 ? [list[first], ...list.filter((_, j) => j !== first)] : list)
  }
  const moved = (i: number, by: number) => { const n = [...rows]; const [x] = n.splice(i, 1); n.splice(i + by, 0, x); return n }
  const move = (i: number, by: number) => send(moved(i, by))
  const inChain = new Set(rows.map((r) => `${r.credentialId}/${r.modelId}`))
  // Nhà cung cấp dùng được ở space của bot: của công ty, hoặc riêng của chính space này, và đang bật.
  const addable = (creds.data ?? []).filter((c) => c.active && (c.spaceId === null || c.spaceId === bot.spaceId))
    .flatMap((c) => c.models.filter((m) => !inChain.has(`${c.id}/${m}`)).map((m) => ({ c, m })))
  const full = rows.length >= MAX
  const add = (c: (typeof addable)[number]['c'], modelId: string) => {
    pop.setOpen(false)
    send([...rows, { credentialId: c.id, modelId, usable: true, label: c.label, scope: c.scope, restUntil: null, restKind: null, inUse: false, offLabel: null, planOwnerName: c.planOwnerName, chatOnly: c.noTools.includes(modelId) }])
  }

  const onAgent = bot.engine === 'agent'
  const machinePicks = agentOptions.filter((o) => !(onAgent && o.agent === bot.agent && o.computerId === bot.agentComputerId && o.model === bot.agentModel))
  const machineGroup = machinePicks.length > 0 && agentGroups(machinePicks).map((g) => <Fragment key={g.agent}>
    <p className="menu-group">{g.head}</p>
    {g.options.map((o) => (
      <button key={`${o.agent}/${o.computerId}/${o.model}`} type="button" role="option" aria-selected="false" onClick={() => { pop.setOpen(false); setAgent.mutate(o) }}>
        <ProviderLogo provider={providerById(AGENTS[o.agent].provider)} /><AgentModelName options={agentOptions} o={o} />
      </button>
    ))}
  </Fragment>)
  if (onAgent) {
    const here = agentOptions.find((o) => o.computerId === bot.agentComputerId)
    const name = bot.agent ? AGENT_NAMES[bot.agent] : 'CLI'
    return (
      <PanelSec title="Model" openTick={openTick}>
        <div className="chain" ref={pop.ref}>
          <div className="chain-row solo">
            <span className="prov-logo"><Icon name="laptop" /></span>
            <div className="chain-text">
              <div className="chain-name" title={bot.agentModel ?? ''}>{bot.agentModel}</div>
              <div className="chain-sub">Chạy bằng {name} trên {here ? machineLabel(agentOptions, here) : 'máy này'}</div>
            </div>
          </div>
          <p className="chain-note">Bot không có model dự phòng: phiên làm việc nằm trên máy này nên model khác không tiếp tục được. Máy tắt thì bot dừng.</p>
          <p className="chain-note">Đang dùng tool của {name}. Trí nhớ, skill, lịch việc và các tool khác của Aris chưa dùng được với bot này.</p>
          {!readOnly && <button type="button" className="ghost chain-add" aria-haspopup="listbox" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>Đổi model</button>}
          {pop.open && (
            <div className="menu chain-menu" role="listbox" aria-label="Đổi model">
              {machineGroup}
              {addable.length > 0 && <p className="menu-group">Model khác</p>}
              {addable.map(({ c, m }) => (
                <button key={`${c.id}/${m}`} type="button" role="option" aria-selected="false" onClick={() => add(c, m)}>
                  <ProviderLogo provider={providerOfCred(c)} /><span>{m}</span>
                </button>
              ))}
            </div>
          )}
          {(save.error || setAgent.error) && <p className="form-error small" role="alert">{((save.error ?? setAgent.error) as Error).message}</p>}
        </div>
      </PanelSec>
    )
  }

  return (
    <PanelSec title="Model" openTick={openTick} meta={q.data ? `${rows.length} / ${MAX}` : undefined}>
      <div className="chain" ref={pop.ref}>
        <p className="chain-note">Model đầu được dùng trước. Lỗi thì tự chuyển xuống model tiếp theo.</p>
        {rows[0]?.chatOnly && rows.slice(1).some((r) => r.usable && !r.chatOnly) && <p className="finding warn"><span className="dot" /><span>Bot cần công cụ để làm việc. {shortModelName(rows[0].modelId)} chỉ trò chuyện nên được xếp sau.</span></p>}
        {q.isError && <p className="form-error small" role="alert">Không đọc được danh sách model. Mở lại ngăn để thử lại.</p>}
        <div className="chain-list">
          {rows.map((r, i) => {
            const sub = subOf(r)
            const cred = (creds.data ?? []).find((c) => c.id === r.credentialId)
            return (
              <div className="chain-row" key={`${r.credentialId}/${r.modelId}`}>
                <span className="chain-rank">{i + 1}</span>
                {r.credentialId ? <ProviderLogo provider={providerOfCred({ baseUrl: cred?.baseUrl ?? null, label: r.label ?? '' })} /> : <span className="prov-logo custom"><Icon name="server" /></span>}
                <div className={r.credentialId ? 'chain-text' : 'chain-text gone'}>
                  <div className="chain-name" title={r.modelId}>{r.modelId}</div>
                  <div className={`chain-sub ${sub.tone}`.trim()} title={sub.text}>{sub.text}</div>
                </div>
                {editable && (
                  <div className="chain-acts">
                    <button type="button" aria-label={`Đưa ${r.modelId} lên`} disabled={i === 0 || (i === 1 && !r.credentialId) || !sendable(moved(i, -1))} onClick={() => move(i, -1)}><Icon name="up" /></button>
                    <button type="button" aria-label={`Đưa ${r.modelId} xuống`} disabled={i === rows.length - 1 || (i === 0 && !rows[1].credentialId) || !sendable(moved(i, 1))} onClick={() => move(i, 1)}><Icon name="arrow-down" /></button>
                    <button type="button" aria-label={`Bỏ ${r.modelId}`} disabled={!sendable(rows.filter((_, j) => j !== i))} onClick={() => send(rows.filter((_, j) => j !== i))}><Icon name="x" /></button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {editable && !full && (
          <button type="button" className="ghost chain-add" aria-haspopup="listbox" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="plus" />Thêm model</button>
        )}
        {editable && full && <p className="chain-full">Đã đủ {MAX} model. Bỏ một model để thêm model khác.</p>}
        {pop.open && (
          <div className="menu chain-menu" role="listbox" aria-label="Thêm model">
            {addable.length === 0 && !machineGroup && <p className="menu-note">Không còn model nào để thêm.</p>}
            {addable.map(({ c, m }) => (
              <button key={`${c.id}/${m}`} type="button" role="option" aria-selected="false" onClick={() => add(c, m)}>
                <ProviderLogo provider={providerOfCred(c)} /><span>{m}</span>
              </button>
            ))}
            {machineGroup}
          </div>
        )}
        {setAgent.error && <p className="form-error small" role="alert">{(setAgent.error as Error).message}</p>}
        {save.error && <p className="form-error small" role="alert">{(save.error as Error).message}</p>}
        <div className="bm-cost">
          <label htmlFor="bm-cost-report">Báo chi phí lượt</label>
          <select id="bm-cost-report" value={(costReport.isPending ? costReport.variables : bot.costReport) ?? 'near_limit'} disabled={readOnly} onChange={(e) => costReport.mutate(e.target.value as 'off' | 'always' | 'near_limit')}>
            <option value="near_limit">Khi gần trần (từ 80%)</option><option value="always">Luôn báo</option><option value="off">Tắt</option>
          </select>
          <p className="bg-faint">Không bao giờ báo cho khách.</p>
          {ownsBot && <label className="bg-line" htmlFor="bm-cap"><span>Trần của bot mỗi tháng</span><BotBudgetInput botId={bot.id} /></label>}
          {costReport.error && <p className="form-error small" role="alert">{(costReport.error as Error).message}</p>}
        </div>
      </div>
    </PanelSec>
  )
}
