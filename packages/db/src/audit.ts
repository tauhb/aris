import { auditEvent } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type AuditAction =
  | 'member.invite' | 'member.role' | 'member.departments' | 'member.remove' | 'department.create' | 'department.rename' | 'department.remove'
  | 'skill.save' | 'skill.archive' | 'skill.approve' | 'skill.reject' | 'skill.promote' | 'skill.disable' | 'skill.enable'
  | 'connection.share' | 'connection.update' | 'connection.unshare' | 'connection.disable' | 'connection.enable' | 'connection.revoke'
  | 'policy.set' | 'bot.transfer' | 'org.connect' | 'org.search'
  | 'plugin.install' | 'plugin.update' | 'plugin.uninstall' | 'plugin.scope' | 'source.add' | 'source.reload' | 'source.archive' | 'source.scope'
  | 'source.operations' | 'install_promotion.approve' | 'install_promotion.reject' | 'policy.member_install' | 'policy.internal_allow' | 'policy.chat_suggest' | 'policy.chat_share' | 'chat_share.create' | 'chat_share.revoke'
  | 'org.memory_review' | 'org.helper_model' | 'org.proactive'
  | 'voice_credential.add' | 'voice_credential.remove' | 'org.voice_default' | 'org.stt_default' | 'org.member_voice_keys'
  | 'channel.audience' | 'channels.connect' | 'channels.reconnect' | 'feature.set' | 'notification_pref.set' | 'notification_digest_hour.set'
  | 'budget.set' | 'budget.money' | 'price.set' | 'price.reset' | 'bot.budget' | 'org.kb_source' | 'org.kb_sync' | 'org.kb_create' | 'org.kb_update' | 'org.kb_archive' | 'org.kb_embedding' | 'org.kb_rerank' | 'api_key.created' | 'api_key.revoked'
  | 'tables.create' | 'tables.archive' | 'tables.restore' | 'tables.delete' | 'tables.columns_save'
  | 'workflows.create' | 'workflows.publish' | 'workflows.enable' | 'workflows.disable' | 'workflows.archive' | 'workflows.delete' | 'workflows.run' | 'workflows.retry' | 'workflows.cancel' | 'workflows.decide' | 'workflows.rotate_key' | 'workflows.rotate_form' | 'workflows.set_alert' | 'workflows.callers' | 'workflows.app_output' | 'workflows.app_link' | 'workflows.app_unlink' | 'workflows.bot_draft' | 'workflows.restore_draft'
export type AuditTarget = 'user' | 'department' | 'skill' | 'connection' | 'app' | 'bot' | 'org' | 'plugin' | 'connector' | 'voice_credential' | 'channel' | 'kb_collection' | 'api_key' | 'data_table' | 'workflow' | 'thread_share'
export interface AuditInput { orgId: string; actorUserId: string; action: AuditAction; targetKind: AuditTarget; targetId: string; detail?: Record<string, unknown> }

/** Một dòng nhật ký quản trị; gọi trong cùng giao dịch với thao tác. detail chỉ chứa tên, id, cờ — không khoá, token, thân skill. */
export async function recordAudit(tx: Tx, e: AuditInput): Promise<void> {
  await tx.insert(auditEvent).values({ orgId: e.orgId, actorUserId: e.actorUserId, action: e.action, targetKind: e.targetKind, targetId: e.targetId, detail: e.detail ?? {} })
}
