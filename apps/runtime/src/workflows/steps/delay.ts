// NC19: bước Chờ (đến một thời điểm hoặc sau một khoảng).
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import type { StepHandler } from '../types.ts'

type Cfg = { mode: 'for'; minutes: number } | { mode: 'until'; at: string }

export const delay: StepHandler = {
  kind: 'wait.delay',
  async run(ctx) {
    const c = ctx.config as Cfg
    if (c.mode === 'for') return { wait: { reason: 'timer', dueAt: new Date(ctx.now.getTime() + c.minutes * 60_000) } }
    const at = Date.parse(c.at)
    if (Number.isNaN(at)) return { error: { code: 'INVALID_VALUE', message: 'Thời điểm chờ không hợp lệ, cần dạng ngày giờ như 2026-12-25T09:00:00+07:00' } }
    if (at > ctx.now.getTime() + WORKFLOW_LIMITS.waitMaxMinutes * 60_000) return { error: { code: 'INVALID_VALUE', message: 'Thời điểm chờ xa quá 30 ngày' } }
    if (at <= ctx.now.getTime()) return { port: 'next', output: { waitedUntil: new Date(at).toISOString() } }
    return { wait: { reason: 'timer', dueAt: new Date(at) } }
  },
  async resume(ctx, ev) {
    if (ev.kind !== 'due' && ev.kind !== 'skip') return { wait: { reason: 'timer', dueAt: ctx.stepRun.dueAt } }
    return { port: 'next', output: { waitedUntil: (ctx.stepRun.dueAt ?? ctx.now).toISOString() } }
  },
}
