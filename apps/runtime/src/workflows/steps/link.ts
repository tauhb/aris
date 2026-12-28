// NC19: bước "Chờ link tiếp tục" (spec 6.7): chờ người bấm link {{run.resume_link}} (đã gửi ở bước trước) hoặc hết hạn.
import type { StepHandler } from '../types.ts'
import { taintRun } from '../vars.ts'

type Cfg = { hours: number }

export const link: StepHandler = {
  kind: 'wait.link',
  async run(ctx) {
    return { wait: { reason: 'link', dueAt: new Date(ctx.now.getTime() + (ctx.config as Cfg).hours * 3_600_000) } }
  },
  async resume(ctx, ev) {
    if (ev.kind === 'link') {
      await taintRun(ctx) // dữ liệu do người ngoài nhập
      return { port: 'clicked', output: { data: ev.data } }
    }
    if (ev.kind === 'due') return { port: 'expired', output: { data: null } }
    if (ev.kind === 'skip') return { port: 'clicked', output: { data: {} } }
    return { wait: { reason: 'link', dueAt: ctx.stepRun.dueAt } }
  },
}
