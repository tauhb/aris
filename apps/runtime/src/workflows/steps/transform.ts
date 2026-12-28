// NC24: bước "Tính toán" (spec 5). Công thức không bị thay chữ: biến đi vào bộ tính dưới dạng giá trị có kiểu, nên nội dung khách không thành công thức.
// Lời lỗi của bộ tính chỉ có tên trường và vị trí; mã bước trong lời lỗi đổi sang tên bước. Trần 64 KB của đầu ra do engine áp (vượt thì bước lỗi, không cắt).
import { evalFields, FormulaError, getPath } from '@aris/contracts/formula'
import { DEFAULT_TIMEZONE } from '@aris/db'
import { idsToNames, RUN_VARS } from '@aris/contracts/workflows'
import type { StepHandler } from '../types.ts'

type Cfg = { fields: Array<{ key: string; name: string; formula: string }> }

export const transform: StepHandler = {
  kind: 'data.transform',

  async run(ctx) {
    const { fields } = ctx.config as Cfg
    try {
      const output = evalFields(fields, {
        now: ctx.now,
        timezone: DEFAULT_TIMEZONE,
        vars: (r) => {
          if (r.stepId === 'run') return r.path.length === 1 && (RUN_VARS as readonly string[]).includes(r.path[0]!) ? ctx.runVars[r.path[0] as keyof typeof ctx.runVars] : undefined
          return getPath(ctx.outputs.get(r.stepId), r.path)
        },
      })
      return { port: 'done', output }
    } catch (e) {
      if (e instanceof FormulaError) return { error: { code: 'FORMULA_INVALID', message: idsToNames(ctx.graph, e.message) } }
      throw e
    }
  },
}
