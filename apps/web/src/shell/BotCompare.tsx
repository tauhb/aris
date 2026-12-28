import { useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { BotVersionItem } from '@aris/contracts'
import type { z } from 'zod'
import { Icon } from '../components/Icon.tsx'
import { downloadText } from '../lib/download.ts'
import { type DiffLine, foldSame, lineDiff } from '../lib/line-diff.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtDayTime } from '../lib/time.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { draftKey, versionsKey } from './bot-version-keys.ts'

export type VersionRef = number | 'live' | 'draft'
type Item = z.infer<typeof BotVersionItem>

const enc = (r: VersionRef) => String(r)
const dec = (s: string): VersionRef => (s === 'draft' ? 'draft' : s === 'live' ? 'live' : Number(s))

/** Hộp So sánh hai bản (bản vẽ màn 2; điện thoại màn 7): quyền và máy, đếm dòng, văn bản đơn cách hai cột. */
export function BotCompare({ botId, botName, initial, onRestore, onClose }: {
  botId: string; botName: string
  initial: { a: VersionRef; b: VersionRef }
  /** Có thì chân hộp có "Quay về bản X…" (bấm thì cha mở hộp quay về); không có thì ẩn nút. */
  onRestore?: (version: number) => void
  onClose: () => void
}) {
  const rpc = useRpc()
  const phone = useMedia(MQ.phone)
  // Các bản gần nhất cho ô Từ/tới (cùng tiền tố khoá với danh sách nên được làm mới theo).
  // 50 bản mỗi trang; "Xem bản cũ hơn" nạp trang kế bằng `before`.
  const list = useInfiniteQuery({
    queryKey: [...versionsKey(botId), 'options'], initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => rpc.bots.versions.list({ botId, limit: 50, ...(pageParam === undefined ? {} : { before: pageParam }) }),
    getNextPageParam: (last) => (last.hasMore ? last.items.at(-1)?.version : undefined),
  })
  const items: Item[] = list.data?.pages.flatMap((p) => p.items) ?? []
  const live = list.data?.pages[0]?.live ?? 0
  const [a, setA] = useState<VersionRef>(initial.a)
  const [b, setB] = useState<VersionRef>(initial.b)
  const [onlyDiff, setOnlyDiff] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose })
  const draft = useQuery({ queryKey: draftKey(botId), queryFn: () => rpc.bots.draft.get({ botId }) })
  const cmp = useQuery({ queryKey: ['bot-compare', botId, a, b], queryFn: () => rpc.bots.versions.compare({ botId, a, b }) })
  const isLive = (r: VersionRef) => r === 'live' || (live > 0 && r === live)
  const hasDraft = !!draft.data || a === 'draft' || b === 'draft'
  const options = useMemo(() => {
    const o: Array<{ value: VersionRef; label: string }> = items.map((v) => ({ value: v.version, label: `Bản ${v.version} · ${v.version === live ? 'đang dùng' : fmtDayTime(new Date(v.createdAt))}` }))
    // Bản đang dùng luôn có mặt dù chưa tải tới.
    if (live > 0 && !items.some((v) => v.version === live)) o.unshift({ value: live, label: `Bản ${live} · đang dùng` })
    // Bản đang chọn chưa tải (mở từ thẻ) vẫn phải có trong danh sách để ô chọn hiển thị đúng.
    for (const r of [a, b]) if (!o.some((x) => x.value === r) && r !== 'draft') o.push({ value: r, label: r === 'live' ? 'Đang dùng' : `Bản ${r}` })
    if (hasDraft) o.push({ value: 'draft', label: 'Nháp' })
    return o
  }, [items, live, hasDraft, a, b])
  const diff = useMemo(() => (cmp.data ? lineDiff(cmp.data.a.text, cmp.data.b.text) : []), [cmp.data])
  const added = diff.filter((l) => l.kind === 'add').length, removed = diff.filter((l) => l.kind === 'del').length
  // Bản cũ hơn trong hai bản là bản để quay về; nháp và "đang dùng" không quay về được.
  const target = typeof a === 'number' && !isLive(a) ? a : typeof b === 'number' && !isLive(b) ? b : null
  const save = async () => {
    if (target === null) return
    const r = await rpc.bots.versions.export({ botId, version: target })
    downloadText(r.filename, r.text, 'text/markdown')
  }
  const select = (label: string, value: VersionRef, set: (v: VersionRef) => void) => (
    <label className="vc-sel">{label}
      <select value={enc(value)} onChange={(e) => set(dec(e.target.value))}>{options.map((o) => <option key={enc(o.value)} value={enc(o.value)}>{o.label}</option>)}</select></label>
  )
  const title = cmp.data ? `So sánh ${cmp.data.a.label} và ${cmp.data.b.label}` : `So sánh · ${botName}`
  return (
    <div className="settings-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="vc-dlg" role="dialog" aria-modal="true" aria-label={title}>
        <div className="vc-head">
          <h2>{`So sánh · ${botName}`}</h2>
          {select('Từ', a, setA)}{select('tới', b, setB)}
          {list.hasNextPage && <button type="button" className="vc-link" disabled={list.isFetchingNextPage} onClick={() => { void list.fetchNextPage() }}>Xem bản cũ hơn</button>}
          <button type="button" className="icon-btn vc-x" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button>
        </div>
        {cmp.isError && <p className="form-error" role="alert">{(cmp.error as Error).message}</p>}
        {cmp.data && <>
          {cmp.data.permissions.length > 0 && (
            <section className="vc-perm" aria-label="Quyền và máy">
              <h3>Quyền và máy</h3>
              <div className="vc-perm-grid">
                {cmp.data.permissions.map((p) => {
                  // Chặt hơn: giá trị đổi mà không nới.
                  const same = p.before === p.after
                  return (
                    <div key={p.key} className="vc-perm-row">
                      <span className="k">{p.label}</span>
                      <span>{p.before || '(không)'}</span>
                      <span className="v">{p.after || '(không)'}{!same && (p.widens ? <b className="widen">rộng hơn</b> : <b className="tight">chặt hơn</b>)}</span>
                    </div>
                  )
                })}
              </div>
            </section>
          )}
          <div className="vc-count">
            <span><b className="del">{`− ${removed} dòng`}</b> bỏ</span><span><b className="add">{`+ ${added} dòng`}</b> thêm</span>
            <span className="grow" />
            <button type="button" className="vc-link" aria-pressed={onlyDiff} onClick={() => setOnlyDiff(!onlyDiff)}>{onlyDiff ? 'Hiện đủ' : 'Chỉ hiện chỗ khác'}</button>
          </div>
          {phone
            ? <div className="vc-diff one" role="region" aria-label="Chỗ khác giữa hai bản"><DiffLines lines={onlyDiff ? foldSame(diff) : diff} prefix /></div>
            : (
              <div className="vc-cols">
                <DiffCol title={cmp.data.a.label} lines={diff.filter((l) => l.kind !== 'add')} onlyDiff={onlyDiff} full={diff} side="a" />
                <DiffCol title={cmp.data.b.label} lines={diff.filter((l) => l.kind !== 'del')} onlyDiff={onlyDiff} full={diff} side="b" />
              </div>
            )}
        </>}
        {!cmp.data && !cmp.isError && <p className="muted vc-load">Đang so sánh…</p>}
        <div className="vc-foot">
          <span className="grow faint">{cmp.data?.sharedSkills.length ? cmp.data.sharedSkills.map((s) => `Skill ${s.name} cũng đang được ${s.otherBots.join(', ')} dùng.`).join(' ') : ''}</span>
          {target !== null && <button type="button" className="cmp-btn ghost-btn" onClick={() => { void save() }}>{`Tải bản ${target} (.md)`}</button>}
          {target !== null && onRestore && <button type="button" className="btn-primary" onClick={() => onRestore(target)}>{`Quay về bản ${target}…`}</button>}
        </div>
      </div>
    </div>
  )
}

/** Một cột của chế độ hai cột. Khi gộp, mỗi cột gộp trên chính các dòng của nó (khối `same` dài như nhau ở hai cột). */
function DiffCol({ title, lines, onlyDiff, full, side }: { title: string; lines: DiffLine[]; onlyDiff: boolean; full: DiffLine[]; side: 'a' | 'b' }) {
  const shown = onlyDiff ? foldSideOf(full, side) : lines
  return (
    <div className="vc-col">
      <div className="vc-col-h">{title}</div>
      <div className="vc-diff" role="region" aria-label={title}><DiffLines lines={shown} /></div>
    </div>
  )
}

/** Gộp theo toàn bộ diff rồi bỏ dòng của phía kia, để dấu gộp khớp hai cột. */
function foldSideOf(full: DiffLine[], side: 'a' | 'b') {
  return foldSame(full).filter((l) => l.kind === 'fold' || l.kind === 'same' || l.kind === (side === 'a' ? 'del' : 'add'))
}

export function DiffLines({ lines, prefix }: { lines: Array<DiffLine | { kind: 'fold'; count: number }>; prefix?: boolean }) {
  return <>{lines.map((l, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: danh sách tĩnh theo kết quả so sánh
    <span key={i} className={`vc-line ${l.kind}`}>{l.kind === 'fold' ? `… ${l.count} dòng giống nhau` : `${prefix ? (l.kind === 'del' ? '− ' : l.kind === 'add' ? '+ ' : '') : ''}${l.text || ' '}`}</span>
  ))}</>
}
