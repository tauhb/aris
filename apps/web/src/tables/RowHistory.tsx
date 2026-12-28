import type { ReactNode } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Column, HistoryItem, Member } from '@aris/contracts/tables'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { actorText, isAutomated, fmtAt, fmtCell } from './format.ts'

export interface FileMeta { id: string; name: string; mime: string; size: number }

/** Mã tệp trong ô tệp (giá trị lưu là mảng mã; chấp nhận cả phần tử dạng `{ id }`). */
export const fileIds = (v: unknown): string[] => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).flatMap((x) => {
  const id = x && typeof x === 'object' ? (x as { id?: unknown }).id : x
  return typeof id === 'string' && id ? [id] : []
})

export type FileLookup = (id: string) => FileMeta | null | undefined

/** Hợp đồng `tables.files` nhận tối đa 200 mã mỗi lần. */
const FILES_BATCH = 200

/**
 * Tên, kiểu, cỡ của các tệp trong ô bảng, hỏi bằng `tables.files` (không tải nội dung tệp), chia lô tối đa 200 mã.
 * Tệp vừa tải lên hoặc đã hỏi nằm sẵn trong bộ nhớ (khoá `['table-file', id]`); tệp đã hỏi mà không có được nhớ là không còn (`['table-file-gone', tableId, id]`) nên không hỏi lại.
 * Tra: có → thông tin, `null` → tệp không còn, `undefined` → đang tải.
 */
export function useFileMetas(tableId: string, ids: string[]): FileLookup {
  const rpc = useRpc()
  const qc = useQueryClient()
  const seeded = (id: string) => qc.getQueryData<FileMeta>(['table-file', id])
  const gone = (id: string) => qc.getQueryData<true>(['table-file-gone', tableId, id]) === true
  const unknown = [...new Set(ids)].filter((id) => !seeded(id) && !gone(id)).sort()
  const q = useQuery({
    queryKey: ['table-files', tableId, unknown.join(',')], enabled: unknown.length > 0, staleTime: Infinity, retry: false,
    queryFn: async () => {
      const found = new Set<string>()
      for (let i = 0; i < unknown.length; i += FILES_BATCH) {
        const list = await rpc.tables.files({ tableId, ids: unknown.slice(i, i + FILES_BATCH) })
        for (const m of list) { qc.setQueryData(['table-file', m.id], m); found.add(m.id) }
      }
      for (const id of unknown) if (!found.has(id)) qc.setQueryData(['table-file-gone', tableId, id], true)
      return unknown
    },
  })
  // đọc isSuccess cả lúc render để hook còn vẽ lại khi hỏi xong (react-query chỉ báo thuộc tính đã đọc)
  const failed = q.isError, settled = q.isSuccess
  return (id) => seeded(id) ?? (gone(id) ? null : unknown.includes(id) ? (failed ? null : settled ? null : undefined) : null)
}

/** Mọi mã tệp xuất hiện trong các mục lịch sử (cột tệp), để hỏi tên một lần. */
export function historyFileIds(items: HistoryItem[], columns: Column[]): string[] {
  const fileCols = columns.filter((c) => c.type === 'file').map((c) => c.id)
  return items.flatMap((i) => fileCols.flatMap((c) => [...fileIds(i.before?.[c]), ...fileIds(i.after?.[c])]))
}
function FileName({ id, files }: { id: string; files: FileLookup }) {
  const m = files(id)
  return <>{m ? m.name : m === null ? 'Tệp không còn' : '…'}</>
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Các dòng "Cột: cũ → mới" của một mục sửa dòng; ô tệp ghi "thêm"/"gỡ" từng tệp. */
function ChangeLines({ item, columns, members, files }: { item: HistoryItem; columns: Column[]; members: Map<string, Member>; files: FileLookup }) {
  const before = item.before ?? {}, after = item.after ?? {}
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !sameJson(before[k], after[k]))
  return (
    <>
      {keys.map((k) => {
        const col = columns.find((c) => c.id === k)
        const name = col?.name ?? 'Cột đã xoá'
        if (col?.type === 'file') {
          const b = fileIds(before[k]), a = fileIds(after[k])
          return (
            <li key={k}>
              {a.filter((id) => !b.includes(id)).map((id) => <span key={`+${id}`}>{`${name}: thêm `}<FileName id={id} files={files} />{' '}</span>)}
              {b.filter((id) => !a.includes(id)).map((id) => <span key={`-${id}`}>{`${name}: gỡ `}<FileName id={id} files={files} />{' '}</span>)}
            </li>
          )
        }
        const show = (v: unknown) => {
          if (!col) return typeof v === 'string' ? v : JSON.stringify(v ?? null)
          const t = fmtCell(col, v, { members })
          return !t && col.type === 'select' && v != null && !(Array.isArray(v) && !v.length) && v !== '' ? 'Lựa chọn đã xoá' : t
        }
        const old = show(before[k]), now = show(after[k])
        return (
          <li key={k}>
            {`${name}: `}{old ? <s>{old}</s> : <span className="tb-dim">trống</span>}{' → '}{now || <span className="tb-dim">trống</span>}
          </li>
        )
      })}
    </>
  )
}

/** Nội dung các dòng của một mục lịch sử (dùng chung cho bảng bên và hộp lịch sử bảng). */
export function HistoryLines({ item, columns, members, files }: { item: HistoryItem; columns: Column[]; members: Map<string, Member>; files: FileLookup }) {
  const after = item.after ?? {}
  if (item.op === 'create') return <ul className="tb-hlines"><li>Tạo dòng</li></ul>
  if (item.op === 'delete') return <ul className="tb-hlines"><li>Xoá dòng</li></ul>
  if (item.op === 'import') return <ul className="tb-hlines"><li>{`Nhập CSV: ${String(after.file ?? '')}, ${String(after.rows ?? 0)} dòng`}</li></ul>
  if (item.op === 'schema') {
    const list = (k: string) => (Array.isArray(after[k]) ? (after[k] as unknown[]) : [])
    const lines = [
      ...list('added').map((n) => `Thêm cột "${String(n)}"`),
      ...list('removed').map((n) => `Xoá cột "${String(n)}"`),
      ...list('renamed').map((p) => `Đổi tên cột "${String((p as unknown[])[0])}" thành "${String((p as unknown[])[1])}"`),
      ...list('retyped').map((p) => `Đổi kiểu cột "${String((p as unknown[])[0])}"`),
      ...list('optionsChanged').map((n) => `Sửa lựa chọn của cột "${String(n)}"`),
    ]
    return <ul className="tb-hlines">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
  }
  return <ul className="tb-hlines"><ChangeLines item={item} columns={columns} members={members} files={files} /></ul>
}

/** Một mục: "<người/bot> · <lúc>" rồi các dòng thay đổi. */
export function HistoryEntry({ item, columns, members, files, children }: { item: HistoryItem; columns: Column[]; members: Map<string, Member>; files: FileLookup; children?: ReactNode }) {
  return (
    <li className="tb-hitem">
      <div className="tb-hhead">{isAutomated(item.actor) && <span className="tb-bot-dot" aria-hidden="true" />}{`${actorText(item.actor)} · ${fmtAt(item.at)}`}</div>
      <HistoryLines item={item} columns={columns} members={members} files={files} />
      {children}
    </li>
  )
}

/** Tab Lịch sử của bảng bên: mới trước, "Xem thêm" lấy trang kế bằng `before`. */
export function RowHistory({ tableId, rowId, columns, members, version }: { tableId: string; rowId: string; columns: Column[]; members: Map<string, Member>; version: number }) {
  const rpc = useRpc()
  const q = useInfiniteHistory(rpc, tableId, rowId, version)
  const files = useFileMetas(tableId, historyFileIds(q.items, columns))
  if (q.isPending) return <p className="tb-pop-note">Đang tải lịch sử…</p>
  if (q.isError) return <p className="form-error" role="alert">Không tải được lịch sử. Thử lại sau.</p>
  return (
    <div className="tb-history">
      {q.items.length === 0 ? <p className="tb-pop-note">Chưa có thay đổi nào.</p> : <ul className="tb-hlist">{q.items.map((it) => <HistoryEntry key={it.id} item={it} columns={columns} members={members} files={files} />)}</ul>}
      {q.hasNext && <button type="button" className="btn-text" disabled={q.more} onClick={q.fetchNext}>Xem thêm</button>}
    </div>
  )
}

/** Lịch sử theo trang (`next` là mốc `before` của trang sau). `version` đổi thì tải lại (sau khi sửa dòng). */
export function useInfiniteHistory(rpc: Rpc, tableId: string, rowId: string | undefined, version = 0) {
  const q = useInfiniteQuery({
    queryKey: ['table-history', tableId, rowId ?? null, version],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => rpc.tables.history.list({ tableId, ...(rowId ? { rowId } : {}), ...(pageParam ? { before: pageParam } : {}) }),
    getNextPageParam: (last) => last.next ?? undefined,
  })
  return {
    items: q.data?.pages.flatMap((p) => p.items) ?? [],
    isPending: q.isPending, isError: q.isError, hasNext: !!q.hasNextPage, more: q.isFetchingNextPage,
    fetchNext: () => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage() },
  }
}
