// NC25: bước "Trả kết quả" (flow.return): kết thúc lần chạy thành công; đầu ra là kết quả của bước Gọi workflow ở cha (childOutput).
// Ô chỉ gồm đúng một biến giữ kiểu gốc (số, đúng sai, danh sách); ô ghép chữ thành chữ. Engine kết thúc lần chạy ngay sau bước này.
import { varsIn } from '@aris/contracts/workflows'
import type { StepHandler } from '../types.ts'
import { resolveText, valueOf, VarMissing } from '../vars.ts'

type RetField = { key: string; name: string; value: string }

export const flowReturn: StepHandler = {
  kind: 'flow.return',
  async run(ctx) {
    const fields = ((ctx.step.config as { fields?: RetField[] } | null)?.fields ?? [])
    const scope = { outputs: ctx.outputs, runVars: ctx.runVars }
    const out: Record<string, unknown> = {}
    for (const f of fields) {
      const raw = typeof f.value === 'string' ? f.value : ''
      const refs = varsIn(raw)
      if (refs.length === 1 && raw.trim() === refs[0]!.raw) {
        const v = valueOf(refs[0]!, scope)
        if (v === null || v === undefined) throw new VarMissing(refs[0]!.raw)
        out[f.key] = v
      } else out[f.key] = resolveText(raw, scope)
    }
    return { port: null, output: out } // không có cổng: engine kết thúc lần chạy ngay sau bước này
  },
}
