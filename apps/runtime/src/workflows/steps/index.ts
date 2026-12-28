// NC19: bảng bộ xử lý theo loại bước. Task sau thêm loại của mình vào đây.
import type { StepKind } from '@aris/contracts/workflows'
import type { StepHandler } from '../types.ts'
import { approval } from './approval.ts'
import { botTask } from './bot-task.ts'
import { connector } from './connector.ts'
import { classify } from './classify.ts'
import { delay } from './delay.ts'
import { email } from './email.ts'
import { flowCall } from './flow-call.ts'
import { flowEach } from './flow-each.ts'
import { flowJoin, flowParallel } from './flow-parallel.ts'
import { flowReturn } from './flow-return.ts'
import { send } from './send.ts'
import { link } from './link.ts'
import { logicIf, logicSwitch } from './logic.ts'
import { tableRead } from './table-read.ts'
import { tableWrite } from './table-write.ts'
import { transform } from './transform.ts'
import { triggerHandlers } from './trigger.ts'

const list: StepHandler[] = [...triggerHandlers, logicIf, logicSwitch, delay, botTask, classify, approval, link, email, tableWrite, tableRead, transform, send, connector, flowCall, flowEach, flowReturn, flowParallel, flowJoin]
export const STEP_HANDLERS: Partial<Record<StepKind, StepHandler>> = Object.fromEntries(list.map((h) => [h.kind, h]))
