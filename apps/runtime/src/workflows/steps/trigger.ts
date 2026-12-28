// NC19: mọi bước kích hoạt chỉ chuyển đầu vào của lần chạy thành đầu ra.
import { STEP_KINDS, isTriggerKind, type StepKind } from '@aris/contracts/workflows'
import type { StepHandler } from '../types.ts'

export const triggerHandlers: StepHandler[] = STEP_KINDS.filter(isTriggerKind).map((kind: StepKind) => ({
  kind,
  async run(ctx) { return { port: 'next', output: ctx.input } },
}))
