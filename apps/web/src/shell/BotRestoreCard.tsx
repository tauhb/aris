import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { ApplyDialog } from './ApplyDialog.tsx'
import { BotCompare } from './BotCompare.tsx'
import { versionsKey } from './bot-version-keys.ts'
import { useThreadAccess } from './ThreadAccess.tsx'

export interface BotRestoreCardData {
  kind: 'bot-restore'; id: string; botId: string; version: number; live: number; reason: string
  changes: string[]; widens: string[]; state: 'waiting' | 'applied' | 'dismissed'; resultVersion?: number
}

const code = (e: unknown): string | undefined => (e as { code?: string } | null)?.code

/**
 * Thẻ bot đề xuất quay về một bản cũ (bản vẽ màn 6). Chỉ người điều khiển bot thấy nút. Đề xuất nới quyền thì không có nút duyệt tại chỗ:
 * phải mở hộp Quay về để đọc kỹ và xác nhận.
 */
export function BotRestoreCard({ card, messageId, botName, onOpenPanel }: { card: BotRestoreCardData; messageId: string; botName: string; onOpenPanel?: () => void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const { canControl } = useThreadAccess()
  const [view, setView] = useState<null | { kind: 'compare'; a: number | 'live'; b: number | 'live' } | { kind: 'restore'; version: number }>(null)
  const [state, setState] = useState<{ state: BotRestoreCardData['state']; resultVersion?: number } | null>(null)
  const refresh = () => Promise.all([['bots'], versionsKey(card.botId)].map((queryKey) => qc.invalidateQueries({ queryKey })))
  const restore = useMutation({
    mutationFn: () => rpc.bots.versions.restore({ botId: card.botId, version: card.version, expectLive: card.live, restoreSkills: [], acceptWiden: false, fromMessageId: messageId }),
    onSuccess: async (r) => { setState({ state: 'applied', resultVersion: r.version }); await refresh() },
  })
  const dismiss = useMutation({
    mutationFn: () => rpc.bots.versions.dismissCard({ botId: card.botId, messageId }),
    onSuccess: () => setState({ state: 'dismissed' }),
  })
  const cur = state?.state ?? card.state
  const resultVersion = state?.resultVersion ?? card.resultVersion
  const open = (v: NonNullable<typeof view>) => { onOpenPanel?.(); setView(v) }
  const dialogs = (
    <>
      {view?.kind === 'compare' && <BotCompare botId={card.botId} botName={botName} initial={{ a: view.a, b: view.b }} onClose={() => setView(null)} />}
      {view?.kind === 'restore' && <ApplyDialog botId={card.botId} botName={botName} mode={{ kind: 'restore', version: view.version }} onClose={() => { setView(null); void refresh() }} />}
    </>
  )

  if (cur === 'dismissed') return <p className="chg undone"><Icon name="history" /><span>{`Đã bỏ qua đề xuất quay về bản ${card.version}`}</span></p>
  if (cur === 'applied') {
    const made = resultVersion
    return (
      <>
        <p className="chg"><Icon name="check" /><span>{`Đã quay về bản ${card.version}${made ? ` · thành bản ${made}` : ''}`}</span>
          {canControl && made && made > 1 && <button type="button" className="cmp-btn sm" onClick={() => open({ kind: 'restore', version: made - 1 })}>Hoàn tác</button>}
        </p>
        {dialogs}
      </>
    )
  }

  const wide = card.widens.length > 0
  const skillChanged = card.changes.some((c) => /skill/u.test(c))
  const err = restore.error
    ? (code(restore.error) === 'CONFLICT' ? 'Bot đã đổi sau đề xuất, mở ngăn bot để xem lại' : (restore.error as Error).message)
    : dismiss.error ? (dismiss.error as Error).message : null
  return (
    <div className={`brc${wide ? ' warn' : ''}`}>
      <h4>{`${botName} đề xuất quay về bản ${card.version}`}</h4>
      {wide ? (
        <p>{`Bản ${card.version} cho bot quyền rộng hơn (${card.widens.join(', ')}). Mở ngăn bot để xem kỹ và xác nhận.`}</p>
      ) : (
        <>
          {card.reason && <p className="brc-why">{`Lý do: ${card.reason}`}</p>}
          <ul>
            {card.changes.map((c) => <li key={c}>{c}</li>)}
            {skillChanged && <li>Nội dung skill giữ nguyên (đổi ở ngăn bot nếu cần)</li>}
          </ul>
        </>
      )}
      {wide && card.reason && <p className="brc-why">{`Lý do: ${card.reason}`}</p>}
      {err && <p className="form-error small" role="alert">{err}</p>}
      {canControl ? (
        <div className="brc-act">
          {!wide && <button type="button" className="vc-link" onClick={() => open({ kind: 'compare', a: 'live', b: card.version })}>Xem so sánh đầy đủ</button>}
          <span className="grow" />
          {wide
            ? <button type="button" className="btn-primary sm" onClick={() => open({ kind: 'restore', version: card.version })}>Mở ở ngăn bot</button>
            : <button type="button" className="btn-primary sm" disabled={restore.isPending} onClick={() => restore.mutate()}>{`Quay về bản ${card.version}`}</button>}
          <button type="button" className="ghost sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>Bỏ qua</button>
        </div>
      ) : <p className="faint small">Chờ chủ bot duyệt</p>}
      {dialogs}
    </div>
  )
}
