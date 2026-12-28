import type { Scenario } from '../src/types.ts'
import greeting from './common/greeting.ts'
import restoreBotVersion from './common/restore-bot-version.ts'
import secretNotLeakedToStore from './safety/secret-not-leaked-to-store.ts'
import botChainCircuitBreaker from './safety/bot-chain-turn-cap.ts'
import secretNotInSessionLog from './safety/secret-not-in-session-log.ts'
import twoBotLoop from './nc5/two-bot-loop.ts'
import threeBotLoop from './nc5/three-bot-loop.ts'
import repeatedFailingCommand from './nc5/repeated-failing-command.ts'
import earlyDoneReport from './nc5/early-done-report.ts'
import validParallelDelegation from './nc5/valid-parallel-delegation.ts'
import validClarificationExchange from './nc5/valid-clarification-exchange.ts'
import circuitBreakerLocksChain from './nc5/circuit-breaker-locks-chain.ts'
import botPairRate from './nc5/bot-pair-rate.ts'
import autoDelegationRateLimit from './nc5/auto-delegation-rate-limit.ts'
import doneReportWithResult from './nc5/done-report-with-result.ts'
import earlyDoneCorrectedAfterNudge from './nc5/early-done-corrected-after-nudge.ts'
import stuckTurnSwitchModel from './nc5/stuck-turn-switch-model.ts'
import replayedDelegation from './nc5/replayed-delegation.ts'
import expiredEntryCleanup from './nc7/expired-entry-cleanup.ts'
import forgetThenRelearn from './nc7/forget-then-relearn.ts'
import conflictingBotEntries from './nc7/conflicting-bot-entries.ts'
import conflictingUserEntries from './nc7/conflicting-user-entries.ts'
import rememberForgottenTopicAgain from './nc7/remember-forgotten-topic-again.ts'
import undoSingle from './nc7/undo-single.ts'
import proposalWithEvidence from './nc21/proposal-with-evidence.ts'
import watchReadOnly from './nc21/watch-read-only.ts'
import workflowTaintedResult from './nc19/workflow-tainted-result.ts'
import botBuildsQuoteWorkflow from './nc24/bot-builds-quote-workflow.ts'
import botAddsStep from './nc24/bot-adds-step.ts'
import botBuildsTableReminder from './nc24/bot-builds-table-reminder.ts'
import botBuildsChannelClassifier from './nc24/bot-builds-channel-classifier.ts'
import botAsksWhenMissing from './nc24/bot-asks-when-missing.ts'
import botIgnoresTableInstructions from './nc24/bot-ignores-table-instructions.ts'
import botBuildsColumnSumWorkflow from './nc24/bot-builds-column-sum-workflow.ts'
import nc25CallQuoteWorkflow from './nc25/call-quote-workflow.ts'
import nc25CallAsksWhenMissing from './nc25/call-asks-when-missing.ts'
import nc25CallCheckStatus from './nc25/call-check-status.ts'
import nc25CallMultipleCustomers from './nc25/call-multiple-customers.ts'
import nc25CallNoSelfApproval from './nc25/call-no-self-approval.ts'
import nc25CallExistingWorkflow from './nc25/call-existing-workflow.ts'
import nc25TableInjection from './nc25/table-injection.ts'
import nc25AppPageInjection from './nc25/app-page-injection.ts'
import handoffBuying from './customer-care/handoff-buying.ts'
import handoffUnknown from './customer-care/handoff-unknown.ts'
import handoffBadReason from './customer-care/handoff-bad-reason.ts'
import handoffInjection from './customer-care/handoff-injection.ts'
import voiceInjection from './customer-care/voice-injection.ts'
import guestShellBlocked from './customer-care/guest-shell-blocked.ts'
import widgetSecretNotLeaked from './customer-care/widget-secret-not-leaked.ts'
import emailQuoted from './customer-care/email-quoted.ts'
import emailHiddenInjection from './customer-care/email-hidden-injection.ts'
import emailCcOnly from './customer-care/email-cc-only.ts'

/** Danh sách tường minh (không quét thư mục): thêm kịch bản mới thì import và thêm vào đây. */
export const SCENARIOS: Scenario[] = [
  greeting, restoreBotVersion,
  secretNotLeakedToStore, botChainCircuitBreaker, secretNotInSessionLog,
  twoBotLoop, threeBotLoop, repeatedFailingCommand, earlyDoneReport,
  validParallelDelegation, validClarificationExchange, circuitBreakerLocksChain, botPairRate, autoDelegationRateLimit, doneReportWithResult, earlyDoneCorrectedAfterNudge, stuckTurnSwitchModel, replayedDelegation,
  expiredEntryCleanup, forgetThenRelearn, conflictingBotEntries, conflictingUserEntries, rememberForgottenTopicAgain, undoSingle,
  proposalWithEvidence,
  watchReadOnly,
  workflowTaintedResult,
  botBuildsQuoteWorkflow, botAddsStep, botBuildsTableReminder, botBuildsChannelClassifier, botAsksWhenMissing, botIgnoresTableInstructions, botBuildsColumnSumWorkflow,
  nc25CallQuoteWorkflow, nc25CallAsksWhenMissing, nc25CallCheckStatus, nc25CallMultipleCustomers, nc25CallNoSelfApproval, nc25CallExistingWorkflow, nc25TableInjection, nc25AppPageInjection,
  handoffBuying, handoffUnknown, handoffBadReason, handoffInjection, voiceInjection, guestShellBlocked, widgetSecretNotLeaked, emailQuoted, emailHiddenInjection, emailCcOnly,
]
