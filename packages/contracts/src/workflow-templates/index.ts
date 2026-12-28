// NC24: 5 mẫu workflow (spec mục 9). Mỗi mẫu là một tệp `.aris-workflow.json` chạy cùng đường nhập: chỗ trống có nhãn ở `needs`.
import { WorkflowFileZ, type WorkflowFile } from '../workflow-file.ts'
import customerRequest from './customer-request.json' with { type: 'json' }
import customerReminder from './customer-reminder.json' with { type: 'json' }
import expenseApproval from './expense-approval.json' with { type: 'json' }
import morningDigest from './morning-digest.json' with { type: 'json' }
import channelToTask from './channel-to-task.json' with { type: 'json' }

export interface WorkflowTemplate { id: string; name: string; description: string; file: WorkflowFile }
const make = (id: string, raw: unknown): WorkflowTemplate => {
  const file = WorkflowFileZ.parse(raw)
  return { id, name: file.name, description: file.description, file }
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  make('customer-request', customerRequest), make('customer-reminder', customerReminder), make('expense-approval', expenseApproval),
  make('morning-digest', morningDigest), make('channel-to-task', channelToTask),
]
