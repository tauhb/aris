import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useThread } from '../chat/useThread.ts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { ApplyDialog, TestResultsTable } from './ApplyDialog.tsx'
import { BotDraftBar, flushDraft, type Draft } from './BotDraftBar.tsx'
import { BotTests } from './BotTests.tsx'
import { draftKey, testsKey } from './bot-version-keys.ts'
import { Composer } from './Composer.tsx'
import { ThreadAccess } from './ThreadAccess.tsx'
import { FileStates } from './FileItem.tsx'
import { Transcript } from './Transcript.tsx'

const TABS = [['chat', 'Chat thử'], ['draft', 'Sửa nháp'], ['tests', 'Bộ thử']] as const

/**
 * Khung Chạy thử thay vùng chat khi nháp đang mở (bản vẽ màn 3 trái, màn 8): chat với bot bằng cấu hình nháp trên thread thử riêng,
 * chạy bộ câu thử với nháp, xoá cuộc thử. Dưới 768px là tấm toàn màn với ba tab và nút Áp dụng… ở dải trên.
 */
export function BotTryPanel({ bot, draft, meId, onClose }: { bot: { id: string; name: string; mascot: string }; draft: Draft; meId?: string; onClose: () => void }) {
  const phone = useMedia(MQ.phone)
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('chat')
  const [applying, setApplying] = useState(false)
  if (!phone) return <TryChat bot={bot} draft={draft} meId={meId} onClose={onClose} />
  return (
    <div className="try-full" role="dialog" aria-modal="true" aria-label={`Chạy thử nháp ${bot.name}`}>
      <header className="try-top">
        <div className="try-top-t"><b>{`Chạy thử nháp · ${bot.name}`}</b><span className="faint small">{`Bot vẫn chạy bản ${draft.liveVersion}`}</span></div>
        <button type="button" className="btn-primary sm" onClick={() => { void flushDraft(bot.id).then((ok) => { if (ok) setApplying(true) }) }}>Áp dụng…</button>
        <button type="button" className="icon-btn" aria-label="Đóng khung chạy thử" onClick={onClose}><Icon name="x" /></button>
      </header>
      <div className="try-tabs" role="tablist" aria-label="Chạy thử nháp">
        {TABS.map(([v, l]) => <button type="button" role="tab" key={v} aria-selected={tab === v} onClick={() => setTab(v)}>{l}</button>)}
      </div>
      <div className="try-body" role="tabpanel">
        {tab === 'chat' && <TryChat bot={bot} draft={draft} meId={meId} onClose={onClose} embedded />}
        {tab === 'draft' && <BotDraftBar botId={bot.id} botName={bot.name} draft={draft} />}
        {tab === 'tests' && <BotTests botId={bot.id} canControl live={draft.liveVersion} />}
      </div>
      {applying && <ApplyDialog botId={bot.id} botName={bot.name} mode={{ kind: 'draft' }} onClose={() => setApplying(false)} />}
    </div>
  )
}

function TryChat(props: { bot: { id: string; name: string; mascot: string }; draft: Draft; meId?: string; onClose: () => void; embedded?: boolean }) {
  // Không có thread thử thì không vẽ chat: useThread và gửi không bao giờ nhận '' (sẽ rơi về thread thật của người xem).
  if (!props.draft.testThreadId) return <p className="form-error small" role="alert">Nháp chưa có luồng thử. Mở lại nháp để tạo luồng mới.</p>
  return <TryChatReady {...props} />
}

function TryChatReady({ bot, draft, meId, onClose, embedded = false }: { bot: { id: string; name: string; mascot: string }; draft: Draft; meId?: string; onClose: () => void; embedded?: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const threadId = draft.testThreadId
  const thread = useThread(bot.id, undefined, undefined, undefined, threadId)
  const tests = useQuery({ queryKey: testsKey(bot.id), queryFn: () => rpc.bots.tests.list({ botId: bot.id }) })
  const count = tests.data?.length ?? 0
  const [sheet, setSheet] = useState(false)

  const reset = useMutation({
    mutationFn: () => rpc.bots.draft.resetChat({ botId: bot.id }),
    onSuccess: ({ testThreadId }) => { qc.setQueryData(draftKey(bot.id), { ...draft, testThreadId }); void qc.invalidateQueries({ queryKey: draftKey(bot.id) }) },
  })
  // Tiến độ hỏi mỗi 2 giây chỉ khi lần chạy còn running và tấm kết quả đang mở.
  const run = useMutation({ mutationFn: async () => { if (!(await flushDraft(bot.id))) throw new Error('Chưa lưu được nháp, nên chưa chạy bộ thử.'); return rpc.bots.tests.run({ botId: bot.id, candidate: 'draft' }) }, onSuccess: () => setSheet(true) })
  const runId = run.data?.runId ?? null
  const status = useQuery({
    queryKey: [...testsKey(bot.id), 'status', runId], enabled: !!runId && sheet, gcTime: 0,
    queryFn: () => rpc.bots.tests.status({ botId: bot.id, runId: runId! }),
    refetchInterval: (s) => (s.state.data?.status === 'running' ? 2000 : false),
  })
  const stop = useMutation({ mutationFn: () => rpc.bots.tests.stop({ botId: bot.id, runId: runId! }) })
  const st = status.data
  const stopRun = () => { void rpc.threads.stop({ botId: bot.id, testThreadId: threadId }) }

  return (
    <div className={`try${embedded ? ' embedded' : ''}`}>
      {!embedded && (
        <header className="try-head">
          <div className="try-title"><h2>{`Chạy thử · nháp của ${bot.name}`}</h2><span className="try-tag">Luồng thử</span></div>
          <div className="try-btns">
            <button type="button" className="ghost sm" disabled={count === 0 || run.isPending} onClick={() => run.mutate()}>{`Chạy bộ thử (${count})`}</button>
            <button type="button" className="ghost sm" disabled={reset.isPending} onClick={() => reset.mutate()}>Xoá cuộc thử</button>
            <button type="button" className="icon-btn" aria-label="Đóng khung chạy thử" onClick={onClose}><Icon name="x" /></button>
          </div>
        </header>
      )}
      {embedded && (
        <div className="try-btns embedded-btns">
          <button type="button" className="ghost sm" disabled={count === 0 || run.isPending} onClick={() => run.mutate()}>{`Chạy bộ thử (${count})`}</button>
          <button type="button" className="ghost sm" disabled={reset.isPending} onClick={() => reset.mutate()}>Xoá cuộc thử</button>
        </div>
      )}
      <p className="try-note">Bot trả lời bằng cấu hình nháp. Đọc trí nhớ và tài liệu như thật nhưng không ghi nhớ gì, không gửi ra kênh; thao tác có tác động bên ngoài luôn hỏi duyệt. Lượt thử tính vào ngân sách.</p>
      {(reset.error || run.error) && <p className="form-error small" role="alert">{((reset.error ?? run.error) as Error).message}</p>}
      <div className="try-chatbox">
        <ThreadAccess.Provider value={{ readOnly: false, personName: null, canControl: true }}>
          <FileStates messages={thread.messages}>
            <Transcript botName={bot.name} botMascot={bot.mascot} state={thread} meId={meId} onStop={stopRun} />
          </FileStates>
        </ThreadAccess.Provider>
        {sheet && (
          <aside className="try-sheet" aria-label="Kết quả bộ thử">
            <header>
              <h3>{!st ? 'Bộ câu thử' : st.status === 'running' ? `Bộ câu thử · đang chạy ${st.done}/${st.total}` : `Bộ câu thử · ${st.summary.candidatePass}/${st.results.length} đạt · bản ${st.baselineVersion} ${st.summary.baselinePass}/${st.results.length}`}</h3>
              <button type="button" className="icon-btn sm" aria-label="Đóng kết quả" onClick={() => setSheet(false)}><Icon name="x" /></button>
            </header>
            {run.data?.caseCount === 0 && <p className="muted small">Thêm câu thử để aris tự kiểm khi đổi cấu hình</p>}
            {st && st.total > 0 && <div role="progressbar" className="ap-bar" aria-label="Tiến độ bộ thử" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((st.done / st.total) * 100)}><div style={{ width: `${(st.done / st.total) * 100}%` }} /></div>}
            {st?.stopReason && <p className="muted small">{`Đã dừng: ${st.stopReason}`}</p>}
            {st && <TestResultsTable st={st} candidateLabel="Nháp" />}
            {st?.status === 'running' && <button type="button" className="ghost sm" disabled={stop.isPending} onClick={() => stop.mutate()}>Dừng bộ thử</button>}
            {status.isError && <p className="form-error small" role="alert">{(status.error as Error).message}</p>}
          </aside>
        )}
      </div>
      <Composer botId={bot.id} botName={bot.name} running={!!thread.activeRunId} storageKey={`aris.draft.test.${threadId}`} placeholder="Tin nhắn thử"
        onSend={async (text) => { await rpc.threads.send({ botId: bot.id, text, clientNonce: crypto.randomUUID(), testThreadId: threadId }) }}
        onStop={stopRun} />
    </div>
  )
}
