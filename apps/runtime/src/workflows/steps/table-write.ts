// NC19: bước "Ghi vào bảng" (spec 6.x): thêm dòng hoặc sửa dòng (theo mã, hoặc theo cột khớp) bằng danh nghĩa workflow.
// Ghi trong giao dịch của bước nên dữ liệu và kết quả bước cùng commit. Chạy thử cũng ghi thật (cửa duyệt là hộp "Kiểm lại" ở bước trước).
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { createRows, getTable, lockTable, namesToPatch, normalizePatch, schema, spacePeople, TableError, updateRow, type Tx } from '@aris/db'
import type { Column, Member } from '@aris/contracts/tables'
import type { StepHandler, StepResult } from '../types.ts'

type Cfg = {
  tableId: string; mode: 'add' | 'update_by_id' | 'update_by_match'; rowId?: string
  match?: { columnId: string; value: string }; values: Record<string, string>
}
type Failure = Extract<StepResult, { error: unknown }>

const fail = (code: Failure['error']['code'], message: string): Failure => ({ error: { code, message } })
const gone = (what: string) => fail('TABLE_CHANGED', `Bảng hoặc cột không còn: ${what}`)
const TABLE_GONE = 'bảng đã lưu trữ, bị xoá hoặc không thuộc space của workflow'

/** Giá trị người dùng/khách điền nằm trong dấu nháy kép của lời lỗi NC18; lời lỗi lên bước (lưu 90 ngày, hiện cho mọi người xem lần chạy) nên giấu hết, giữ tên cột và danh sách nhãn cho phép (B4). */
const HIDDEN = '(giá trị đã ẩn)'
// Tham lam, từ nháy đầu tới nháy cuối: giá trị có dấu nháy kép bên trong (Nguyễn "Tèo") cũng che hết.
const hideValues = (m: string) => m.replace(/".*"/s, HIDDEN)

/** Lời lỗi theo spec mục 10: "Cột {tên}: …". Lời gốc của NC18 bắt đầu bằng `Cột "tên" ` thì bỏ phần đó cho khỏi lặp. */
function invalid(col: Column | undefined, message: string): Failure {
  if (!col) return fail('INVALID_VALUE', hideValues(message))
  const head = `Cột "${col.name}" `
  return fail('INVALID_VALUE', `Cột ${col.name}: ${hideValues(message.startsWith(head) ? message.slice(head.length) : message.split(`"${col.name}"`).join(col.name))}`)
}

/** Cột chưa xoá theo mã; không có thì báo tên (cột xoá mềm vẫn còn tên) hoặc mã. */
function liveOrGone(cols: Column[], id: string): Column | Failure {
  const col = cols.find((c) => c.id === id)
  return col && !col.archived ? col : gone(`cột ${col?.name ?? id}`)
}
const isFailure = (x: Column | Failure): x is Failure => 'error' in x

/** Giá trị chữ → dạng lưu (đúng như tool bot): tên/nhãn → mã, rồi chuẩn hoá lần cuối như lúc ghi. Ô trống → null. */
function stored(cols: Column[], col: Column, raw: string, members: Member[]): unknown {
  const named = namesToPatch([col], { [col.id]: raw }, { members })
  return normalizePatch(cols, named, { members: new Set(members.filter((m) => !m.archived).map((m) => m.id)), files: new Set() })[col.id] ?? null
}

export const tableWrite: StepHandler = {
  kind: 'table.write',

  async run(ctx) {
    const c = ctx.config as Cfg
    const wf = ctx.workflow
    // Đọc nhanh (không khoá) để loại bảng khác space trước khi đụng khoá; cột và trạng thái lưu trữ lấy lại sau khi khoá.
    const peek = await getTable(ctx.tx, c.tableId, { includeArchived: false })
    if (!peek || peek.spaceId !== wf.spaceId) return gone(TABLE_GONE)
    // Savepoint: lỗi giữa chừng thì hoàn tác phần đã ghi của bước, giao dịch của lần chạy vẫn dùng được.
    let cols: Column[] = peek.columns
    try {
      return await ctx.tx.transaction(async (sp): Promise<StepResult> => {
        const tx = sp as unknown as Tx
        // Khoá bảng TRƯỚC khi đọc cột và tìm dòng: giao dịch khác đang đổi bảng (lưu trữ, đổi cột, sửa/xoá dòng) commit xong ta mới đọc.
        let t
        try { t = await lockTable(tx, c.tableId) } catch (e) {
          if (e instanceof TableError && e.code === 'NOT_FOUND') return gone(TABLE_GONE)
          throw e
        }
        cols = t.columns
        const members = await spacePeople(tx, t.spaceId)
        const patch: Record<string, unknown> = {}
        for (const [id, raw] of Object.entries(c.values)) {
          const col = liveOrGone(cols, id)
          if (isFailure(col)) return col
          try { patch[col.id] = stored(cols, col, raw, members) } catch (e) {
            if (e instanceof TableError && e.code === 'INVALID') return invalid(col, e.message)
            throw e
          }
        }
        const actor = `workflow:${wf.id}`
        // Routine ẩn của workflow: sự kiện dòng (tạo và sửa) mang mã này để bộ giao không kích hoạt lại chính workflow (spec 5).
        // NC25: sự kiện mang chuỗi của lần chạy (cả lần chạy con) để workflow bị kích hoạt tiếp nối chuỗi, vòng qua bảng bị chặn.
        const [hidden] = await tx.select({ id: schema.routine.id }).from(schema.routine)
          .where(and(eq(schema.routine.workflowId, wf.id), isNull(schema.routine.archivedAt)))
        // `run?.`: gọi thẳng bước (không qua engine) có thể không kèm lần chạy.
        const src = { master: ctx.master, chain: ctx.run?.chain ?? null, originRoutineId: hidden?.id ?? null }
        if (c.mode === 'add') {
          const [rowId] = await createRows(tx, { tableId: t.id, rows: [patch], actor, originRoutineId: src.originRoutineId, chain: src.chain })
          return { port: 'done', output: { rowId } }
        }
        let rowId = c.mode === 'update_by_id' ? c.rowId : undefined
        if (c.mode === 'update_by_match' && c.match) {
          const col = liveOrGone(cols, c.match.columnId)
          if (isFailure(col)) return col
          let want: unknown
          try { want = stored(cols, col, c.match.value, members) } catch (e) {
            if (e instanceof TableError && e.code === 'INVALID') return invalid(col, e.message)
            throw e
          }
          if (want !== null) {
            // Cột chọn nhiều/người nhiều lưu mảng: khớp khi mảng đó chứa mọi giá trị muốn tìm (@>); cột một giá trị thì bằng nhau.
            const multi = (col.type === 'select' && col.select?.multi) || (col.type === 'person' && col.person?.multi)
            const cell = sql`${schema.dataTableRow.values} -> ${col.id}`
            const json = JSON.stringify(want)
            ;[rowId] = (await tx.select({ id: schema.dataTableRow.id }).from(schema.dataTableRow)
              .where(and(eq(schema.dataTableRow.tableId, t.id), multi ? sql`${cell} @> ${json}::jsonb` : sql`${cell} = ${json}::jsonb`))
              .orderBy(desc(schema.dataTableRow.createdAt), desc(schema.dataTableRow.id)).limit(1)).map((r) => r.id)
          }
        }
        if (!rowId) return fail('ROW_NOT_FOUND', 'Không thấy dòng khớp')
        try { await updateRow(tx, { tableId: t.id, rowId, values: patch, actor, ...src }) } catch (e) {
          if (e instanceof TableError && e.code === 'NOT_FOUND') return fail('ROW_NOT_FOUND', 'Không thấy dòng khớp')
          throw e
        }
        return { port: 'done', output: { rowId } }
      })
    } catch (e) {
      if (!(e instanceof TableError)) throw e
      // INVALID từ createRows/updateRow (bắt buộc, quá lớn...): đưa tên cột nếu biết.
      if (e.code === 'INVALID') return invalid(typeof e.data?.field === 'string' ? cols.find((x) => x.id === e.data!.field) : undefined, e.message)
      return fail('OTHER_ERROR', hideValues(e.message))
    }
  },
}
