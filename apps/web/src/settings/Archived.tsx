import { type ReactNode, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Mascot } from '../components/Mascot.tsx'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { fmtDay } from '../lib/time.ts'
import { DeleteBot } from '../shell/DeleteBot.tsx'

type ArchivedBot = Awaited<ReturnType<Rpc['bots']['listArchived']>>[number]
type ArchivedGroup = Awaited<ReturnType<Rpc['groups']['listArchived']>>[number]

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
/** Ngày lưu trữ: "hôm nay", "hôm qua", còn lại dd/MM. */
export function dayLabel(d: Date, now = new Date()): string {
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000)
  if (days <= 0) return 'hôm nay'
  if (days === 1) return 'hôm qua'
  return fmtDay(d)
}

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không khôi phục được. Thử lại sau.')

/** Dòng đã khôi phục ở lại trong danh sách, đúng chỗ cũ, tới khi tải lại; danh sách làm mới thì dòng đó không còn từ máy chủ. */
function useKept<T extends { id: string }>(rows: T[] | undefined) {
  const [kept, setKept] = useState<Array<{ row: T; at: number; text: string }>>([])
  const list = [...(rows ?? [])]
  for (const k of kept) if (!list.some((r) => r.id === k.row.id)) list.splice(Math.min(k.at, list.length), 0, k.row)
  const done = (id: string) => kept.find((k) => k.row.id === id)?.text
  const keep = (row: T, text: string) => setKept((v) => [...v, { row, at: list.findIndex((r) => r.id === row.id), text }])
  return { list, done, keep }
}

function BotRow({ b, spaceName, done, onRestored }: { b: ArchivedBot; spaceName: string; done?: string; onRestored(text: string): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [deleting, setDeleting] = useState(false)
  const restore = useMutation({
    mutationFn: () => rpc.bots.restore({ id: b.id }),
    onSuccess: (r) => {
      onRestored(r.name === b.name ? 'Đã khôi phục' : `Đã khôi phục với tên ${r.name}`)
      // ['archived'] gồm cả danh sách bot và nhóm lưu trữ: nhóm có thể đổi vì thành viên vừa về.
      for (const k of [['bots'], ['groups'], ['archived']]) void qc.invalidateQueries({ queryKey: k })
    },
  })
  let sub = `Lưu trữ ${dayLabel(new Date(b.archivedAt))}`
  if (b.pausedRoutines > 0) sub += ` · ${b.pausedRoutines} lịch tạm dừng`
  if (b.groups.length) sub += ` · trong nhóm ${b.groups.join(', ')}`
  return (
    <li className="arc-row">
      <Mascot id={b.mascot} size={30} />
      <span className="arc-text"><span className="arc-name">{b.name}</span><span className="arc-sub">{sub}</span></span>
      {done ? <span className="arc-done">{done}</span> : b.canEdit && (
        <span className="arc-acts">
          <button type="button" className="cmp-btn sm" disabled={restore.isPending} onClick={() => restore.mutate()}>Khôi phục</button>
          <button type="button" className="arc-del" onClick={() => setDeleting(true)}>Xoá hẳn</button>
        </span>
      )}
      {restore.error && <p className="form-error arc-err" role="alert">{errText(restore.error)}</p>}
      {deleting && (
        <DeleteBot archived bot={{ id: b.id, name: b.name, mascot: b.mascot, spaceName }} onClose={() => setDeleting(false)}
          onDeleted={() => { setDeleting(false); for (const k of [['archived'], ['groups']]) void qc.invalidateQueries({ queryKey: k }) }} />
      )}
    </li>
  )
}

/** Chồng linh vật như MascotStack của Sidebar; thành viên đang lưu trữ mờ đi như bản vẽ. */
function Stack({ members }: { members: ArchivedGroup['members'] }) {
  return <span className="g-stack" aria-hidden="true">{members.slice(0, 3).map((m) => <span key={m.botId} className={m.archived ? 'arc-m arc-dim' : 'arc-m'}><Mascot id={m.mascot} size={20} /></span>)}</span>
}

function GroupRow({ g, done, onRestored }: { g: ArchivedGroup; done?: string; onRestored(text: string): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const restore = useMutation({
    mutationFn: () => rpc.groups.restore({ id: g.id }),
    onSuccess: () => {
      onRestored('Đã khôi phục')
      for (const k of [['groups'], ['archived', 'bots']]) void qc.invalidateQueries({ queryKey: k })
    },
  })
  let sub = `${g.members.map((m) => m.name).join(', ')} · lưu trữ ${dayLabel(new Date(g.archivedAt))}`
  for (const m of g.members) if (m.archived) sub += ` · ${m.name} đang lưu trữ, không nhận việc`
  return (
    <li className="arc-row">
      <Stack members={g.members} />
      <span className="arc-text"><span className="arc-name">{g.name}</span><span className="arc-sub">{sub}</span></span>
      {done ? <span className="arc-done">{done}</span> : g.canManage && (
        <span className="arc-acts">
          <button type="button" className="cmp-btn sm" disabled={g.members.length < 2 || restore.isPending}
            title={g.members.length < 2 ? 'Nhóm cần ít nhất 2 bot chưa bị xoá.' : undefined} onClick={() => restore.mutate()}>Khôi phục</button>
        </span>
      )}
      {restore.error && <p className="form-error arc-err" role="alert">{errText(restore.error)}</p>}
    </li>
  )
}

function Part({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (<>
    <h3 className="arc-h">{title}</h3>
    {children.length ? <ul className="arc-card">{children}</ul> : <p className="arc-empty">{empty}</p>}
  </>)
}

function Lists({ spaceId, spaceName }: { spaceId: string; spaceName: string }) {
  const rpc = useRpc()
  // Lưu trữ, xoá ở màn khác có thể vừa đổi danh sách: mở mục này là tải lại.
  const bots = useQuery({ queryKey: ['archived', 'bots', spaceId], queryFn: () => rpc.bots.listArchived({ spaceId }), refetchOnMount: 'always' })
  const groups = useQuery({ queryKey: ['archived', 'groups', spaceId], queryFn: () => rpc.groups.listArchived({ spaceId }), refetchOnMount: 'always' })
  const b = useKept(bots.data)
  const g = useKept(groups.data)
  if (!bots.data || !groups.data) return bots.isPending || groups.isPending ? <p className="arc-empty">Đang tải…</p> : null
  return (<>
    <Part title="Bot" empty="Chưa có bot nào lưu trữ.">
      {b.list.map((x) => <BotRow key={x.id} b={x} spaceName={spaceName} done={b.done(x.id)} onRestored={(t) => b.keep(x, t)} />)}
    </Part>
    <Part title="Nhóm" empty="Chưa có nhóm nào lưu trữ.">
      {g.list.map((x) => <GroupRow key={x.id} g={x} done={g.done(x.id)} onRestored={(t) => g.keep(x, t)} />)}
    </Part>
    <p className="arc-note">Xoá hẳn bot thì không khôi phục được. Nhóm chỉ khôi phục được khi còn ít nhất 2 bot chưa bị xoá.</p>
  </>)
}

/** Cài đặt → Đã lưu trữ (bản vẽ 4D màn `archived`, Phone.dc.html): khôi phục bot và nhóm, xoá hẳn bot. */
export function Archived() {
  const rpc = useRpc()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const sp = spaces.data?.find((s) => s.id === spaceId) ?? spaces.data?.[0]
  return (
    <section className="cmp arc">
      <header className="cmp-head">
        <div>
          <h2>Đã lưu trữ</h2>
          {sp && <p className="sum">{`Bot và nhóm đã lưu trữ trong ${sp.name}. Lịch tự động của bot khôi phục ở trạng thái tạm dừng.`}</p>}
        </div>
      </header>
      {(spaces.data?.length ?? 0) > 1 && (
        <div className="field mem-space"><label htmlFor="arc-space">Space</label>
          <select id="arc-space" value={sp?.id ?? ''} onChange={(e) => setSpaceId(e.target.value)}>
            {spaces.data!.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></div>
      )}
      {spaces.isPending && <p className="arc-empty">Đang tải…</p>}
      {sp && <Lists key={sp.id} spaceId={sp.id} spaceName={sp.name} />}
    </section>
  )
}
