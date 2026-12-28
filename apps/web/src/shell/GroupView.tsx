import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Message, MessageRating, ProductEventT } from '@aris/contracts'
import type { GroupThreadState } from '../chat/groupReducer.ts'
import { plainOf } from '../chat/text.ts'
import { useGroupThread } from '../chat/useGroupThread.ts'
import { useMarkRead } from '../chat/useMarkRead.ts'
import { useRpc } from '../lib/rpc.ts'
import { navigate } from '../lib/route.ts'
import { GroupComposer } from './GroupComposer.tsx'
import { FileStates } from './FileItem.tsx'
import { GroupTranscript } from './GroupTranscript.tsx'
import { isBudgetAdmin } from './BudgetStopCard.tsx'
import type { GroupT } from './Sidebar.tsx'
import { textOf } from './Transcript.tsx'

/** Nhóm của mọi space cho sidebar; làm mới như danh sách bot. */
export function useGroupLists(spaceIds: string[]): GroupT[] {
  const rpc = useRpc()
  const qs = useQueries({ queries: spaceIds.map((id) => ({ queryKey: ['groups', id], queryFn: () => rpc.groups.list({ spaceId: id }), refetchInterval: 15_000 })) })
  return qs.flatMap((q) => q.data ?? [])
}

/** Sự kiện đổi dòng nhóm ở sidebar (tin cuối, đang làm, chưa đọc). Chữ đang gõ, tool, cảm xúc thì không. */
const SIDEBAR_EVENTS = new Set(['run.started', 'run.completed', 'run.cancelled', 'run.failed', 'thread.message.created', 'thread.message.updated'])

/** Làm mới danh sách nhóm nhiều nhất một lần mỗi `ms`, ở cuối khoảng: nhóm đông bot phát nhiều sự kiện liền nhau, mỗi lần làm mới là đọc lại cả space. */
export function sidebarRefresher(invalidate: () => void, ms = 2000) {
  let timer: ReturnType<typeof setTimeout> | null = null
  return {
    onEvent(e: ProductEventT) {
      if (!SIDEBAR_EVENTS.has(e.type) || timer) return
      timer = setTimeout(() => { timer = null; invalidate() }, ms)
    },
    cancel() { if (timer) clearTimeout(timer); timer = null },
  }
}

const isNotFound = (e: unknown) => (e as { code?: string } | null)?.code === 'NOT_FOUND'

/** Dữ liệu trang nhóm: thành viên, luồng tin, đánh dấu đã đọc. Nhóm không còn (đã lưu trữ) thì về /app. */
export function useGroupPage(groupId: string | null) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const group = useQuery({ queryKey: ['group', groupId], queryFn: () => rpc.groups.get({ id: groupId! }), enabled: !!groupId, refetchInterval: 15_000,
    // Nhóm đã lưu trữ thì không thử lại, về /app ngay.
    retry: (n, e) => !isNotFound(e) && n < 1 })
  useEffect(() => { if (groupId && isNotFound(group.error)) navigate(`/app${location.search}`) }, [groupId, group.error])
  // Tin mới hay lượt đổi trạng thái trong nhóm đang mở: dòng nhóm ở sidebar (tin cuối, đang làm) phải theo kịp.
  const spaceId = group.data?.spaceId
  const listKey = useRef<string[]>(['groups'])
  listKey.current = spaceId ? ['groups', spaceId] : ['groups']
  const refresher = useMemo(() => sidebarRefresher(() => { void qc.invalidateQueries({ queryKey: listKey.current }) }), [qc])
  // Đổi nhóm hay rời trang: bỏ lần làm mới đang chờ của nhóm cũ.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chạy lại khi đổi nhóm
  useEffect(() => () => refresher.cancel(), [refresher, groupId])
  const thread = useGroupThread(groupId, refresher.onEvent)

  // Đánh dấu đã đọc như chat riêng: khi có tin mới và tab đang hiển thị.
  useMarkRead(groupId, thread.messages.at(-1)?.seq ?? 0, (id, seq) =>
    rpc.groups.markRead({ id, seq }).then(() => qc.invalidateQueries({ queryKey: listKey.current })))

  // Đang tải, hay lỗi không phải NOT_FOUND (NOT_FOUND thì đã về /app): trang nhóm hiện một dòng thay vì khung trống.
  const status: 'ok' | 'loading' | 'error' = group.data ? 'ok' : group.isError && !isNotFound(group.error) ? 'error' : 'loading'
  return { group: group.data, thread, status, retry: () => { void group.refetch() } }
}

/** Phần giữa của trang nhóm: luồng tin và khung nhắn. */
export function GroupView({ group, thread, meId }: { group: GroupT; thread: GroupThreadState & { localRating: (messageId: string, rating: MessageRating | null) => void}; meId?: string }) {
  const rpc = useRpc()
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  // NC15b: thẻ chạm trần trong nhóm hiện tiền theo đơn vị công ty như chat riêng; nút Nâng trần chỉ cho admin công ty.
  const usageMonth = useQuery({ queryKey: ['usage-month'], queryFn: () => rpc.usage.month({}) })
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  // biome-ignore lint/correctness/useExhaustiveDependencies: bỏ trả lời khi đổi nhóm
  useEffect(() => { setReplyTo(null) }, [group.id])
  const whoOf = (m: Message) => {
    if (m.role === 'bot') return group.members.find((b) => b.botId === thread.runBots[m.runId ?? ''])?.name ?? 'bot'
    return m.authorId === meId ? 'bạn' : thread.people[m.authorId ?? ''] ?? 'thành viên'
  }
  return (
    <section className="chat group-chat" aria-label={`Nhóm ${group.name}`}>
      <FileStates messages={thread.messages}>
        <GroupTranscript state={thread} members={group.members} people={group.people} meId={meId} money={usageMonth.data?.money} canRaiseBudget={() => isBudgetAdmin(me.data?.role)}
          onReply={setReplyTo}
          onReact={(id, emoji, on) => { void rpc.groups.react({ id: group.id, messageId: id, emoji: emoji as never, on }) }}
          onRate={async (id, value, comment) => {
            const r = await rpc.groups.rate({ id: group.id, messageId: id, value, comment })
            thread.localRating(id, r.rating)
            return r.rating
          }}
          onSkipModel={(runId) => { void rpc.groups.skipModel({ groupId: group.id, runId }) }}
          onOpenBot={(id) => navigate(`/app/${id}`)} onOpenGroup={(id) => navigate(`/app/g/${id}`)} />
      </FileStates>
      <GroupComposer groupId={group.id} groupName={group.name} mainBotId={group.mainBotId} members={group.members} people={group.people} meId={meId} running={thread.running}
        replyTo={replyTo && { id: replyTo.id, who: whoOf(replyTo), text: plainOf(textOf(replyTo.blocks)).slice(0, 80), botId: replyTo.role === 'bot' ? thread.runBots[replyTo.runId ?? ''] ?? null : null }}
        onCancelReply={() => setReplyTo(null)}
        onSend={async (text) => { await rpc.groups.send({ id: group.id, text, clientNonce: crypto.randomUUID(), replyToId: replyTo?.id }); setReplyTo(null) }}
        onStopBot={(botId) => { void rpc.groups.stop({ id: group.id, botId }) }}
        onStopAll={() => { void rpc.groups.stop({ id: group.id }) }} />
    </section>
  )
}
