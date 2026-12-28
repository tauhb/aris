import { sql } from 'drizzle-orm'
import { type AnyPgColumn, bigint, bigserial, boolean, check, customType, date, doublePrecision, index, integer, jsonb, numeric, pgTable, primaryKey, real, smallint, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import type { LibrarianRun, LintKind, PageCite, PageInput, ReviewSections, RouteReason } from '@aris/contracts'
import type { ContactInfo, WidgetConfig } from '@aris/contracts/widget'
import type { Column, IssueTemplateMap, StoredBinding, ViewConfig } from '@aris/contracts/tables'
import type { Chain } from '@aris/contracts/workflow-chain'
import type { Callers, Graph } from '@aris/contracts/workflows'
import { organization, user } from './auth.ts'
import type { KbSyncConfig, KbSyncKind, KbSyncRunItem, KbSyncSchedule, KbSyncStats, KbSyncStatus } from '../kb/sync-schedule.ts'

const ts = (name: string) => timestamp(name, { withTimezone: true })
const id = () => text('id').primaryKey().default(sql`gen_random_uuid()::text`)
const orgId = () => text('org_id').notNull().references(() => organization.id, { onDelete: 'cascade' })

export const space = pgTable('space', {
  id: id(),
  orgId: orgId(),
  name: text('name').notNull(),
  isPersonal: boolean('is_personal').notNull().default(false),
  ownerId: text('owner_id').notNull().references(() => user.id),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export const spaceMember = pgTable('space_member', {
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  role: text('role').notNull().default('member'),
}, (t) => [primaryKey({ columns: [t.spaceId, t.userId] })])

/** Data key của space (32 byte) được bọc bằng ARIS_MASTER_KEY. */
export const spaceKey = pgTable('space_key', {
  spaceId: text('space_id').primaryKey().references(() => space.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  wrappedKey: text('wrapped_key').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

/** Section ở sidebar để gom bot cho gọn; không ảnh hưởng quyền. Tên không trùng (không phân biệt hoa thường) trong một space. */
export const botSection = pgTable('bot_section', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('bot_section_name_uidx').on(t.spaceId, sql`lower(${t.name})`)])

export const bot = pgTable('bot', {
  id: id(),
  /** NC20: người quản lý bấm "Đã xem" ở tab Đánh giá; mốc tính nhãn "Cần xem". */
  reviewClearedAt: ts('review_cleared_at'),
  /** NC15b: báo chi phí lượt: 'off' | 'always' | 'near_limit'. */
  costReport: text('cost_report').$type<'off' | 'always' | 'near_limit'>().notNull().default('near_limit'),
  orgId: orgId(),
  /** NC6: "Chỉ trả lời theo tài liệu, không nhớ". */
  kbDocsOnly: boolean('kb_docs_only').notNull().default(false),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  ownerId: text('owner_id').notNull().references(() => user.id),
  name: text('name').notNull(),
  mascot: text('mascot').notNull().default('aris'),
  description: text('description').notNull().default(''),
  instructions: text('instructions').notNull().default(''),
  modelProvider: text('model_provider'),
  modelId: text('model_id'),
  thinking: text('thinking'),
  disabledTools: text('disabled_tools').array().notNull().default(sql`'{}'::text[]`),
  segment: integer('segment').notNull().default(1),
  /** Máy bot dùng: 'team' (chung space) hoặc 'private' (riêng bot). */
  computerKind: text('computer_kind').notNull().default('team'),
  /** Máy ngoài gán cho bot; null thì dùng Team/Private. */
  computerId: text('computer_id').references((): AnyPgColumn => computer.id, { onDelete: 'set null' }),
  /** Khi máy ngoài offline: 'wait' | 'sandbox' | 'fail'. */
  offlineMode: text('offline_mode').notNull().default('wait'),
  /** Chế độ duyệt thao tác: 'ask' | 'risky' | 'auto' | 'never'. */
  approvalMode: text('approval_mode').notNull().default('ask'),
  /** Bot được quản lý bot con. Mặc định tắt. */
  fleetEnabled: boolean('fleet_enabled').notNull().default(false),
  /** Chỉ dùng skill được gán (cộng skill bắt buộc và có sẵn). Gán bằng tay skill đầu tiên thì bật; gỡ hết thì tắt. */
  skillsOnlyAssigned: boolean('skills_only_assigned').notNull().default(false),
  /** Chỉ dùng kết nối được gán (bot_connection). */
  connectorsOnlyAssigned: boolean('connectors_only_assigned').notNull().default(false),
  /** Bot tự nhớ điều chủ bot nói (GĐ 5F); chỉ chủ bot đổi. Công ty tắt ở org_policy thì không rà dù cột này bật. */
  memoryReview: boolean('memory_review').notNull().default(true),
  /** Bot đã tạo bot này; null là bot thường. Cha bị xoá thì con thành bot thường. */
  createdByBotId: text('created_by_bot_id').references((): AnyPgColumn => bot.id, { onDelete: 'set null' }),
  /** Bot chạy bằng gì: 'dsh' (runner của aris) hoặc 'agent' (CLI trên máy đã ghép). */
  engine: text('engine').notNull().default('dsh'),
  /** Khoá giọng của bot (GĐ 6B); null là theo giọng mặc định của công ty. Xoá khoá thì về null. */
  voiceCredentialId: text('voice_credential_id').references((): AnyPgColumn => voiceCredential.id, { onDelete: 'set null' }),
  /** Mã giọng của hãng trong khoá trên. */
  voiceId: text('voice_id'),
  /** CLI nào, trên máy nào; máy mất thì bot báo lỗi tới khi chọn model khác. */
  agent: text('agent'),
  agentComputerId: text('agent_computer_id').references((): AnyPgColumn => computer.id, { onDelete: 'set null' }),
  agentModel: text('agent_model'),
  /** Section ở sidebar, chỉ để gọn danh sách, không ảnh hưởng quyền. */
  sectionId: text('section_id').references(() => botSection.id, { onDelete: 'set null' }),
  archivedAt: ts('archived_at'),
  /** Xoá hẳn: bot không hiện ở đâu nữa, RLS ẩn nó khỏi aris_app. Luôn đi cùng archived_at. */
  deletedAt: ts('deleted_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('bot_space_idx').on(t.spaceId), index('bot_created_by_idx').on(t.createdByBotId)])

/** Máy tính của bot: Team (một máy cho cả space) hoặc Private (một máy cho một bot). */
export const computer = pgTable('computer', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull().default('team'),
  botId: text('bot_id').references(() => bot.id, { onDelete: 'cascade' }),
  target: text('target').notNull().default('sandbox'),
  provider: text('provider').notNull().default('docker'),
  state: text('state').notNull().default('stopped'),
  /** sha256 của token máy; token mới được cấp mỗi lần khởi động. */
  tokenHash: text('token_hash'),
  image: text('image'),
  imageId: text('image_id'),
  /** Trần RAM hiện tại (MB) khi máy chạy. */
  ramMb: integer('ram_mb'),
  /** Lý do dừng gần nhất: idle, update, reset, restart, admin, lost. */
  stoppedReason: text('stopped_reason'),
  lastActiveAt: ts('last_active_at'),
  /** Lúc mất kết nối ngoài ý muốn gần nhất; chỉ có nghĩa khi state 'stopped' và stoppedReason 'lost'. null: rớt do runtime đang tắt. */
  lostAt: ts('lost_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('computer_team_space_uidx').on(t.spaceId).where(sql`${t.kind} = 'team' and ${t.target} = 'sandbox'`),
  uniqueIndex('computer_private_bot_uidx').on(t.botId).where(sql`${t.kind} = 'private' and ${t.target} = 'sandbox'`),
])

/** CLI phát hiện trên máy đã ghép; chỉ hệ thống đọc ghi. Không lưu email hay token: đăng nhập nằm trong CLI trên máy đó. */
export const machineAgent = pgTable('machine_agent', {
  computerId: text('computer_id').notNull().references(() => computer.id, { onDelete: 'cascade' }),
  agent: text('agent').notNull(),
  orgId: orgId(),
  found: boolean('found').notNull(),
  version: text('version'),
  accountType: text('account_type'),
  planType: text('plan_type'),
  models: text('models').array().notNull().default(sql`'{}'::text[]`),
  rateLimits: jsonb('rate_limits').$type<{ shortPercent: number; shortResetAt: number; weekPercent: number; weekResetAt: number }>(),
  policyBlocks: boolean('policy_blocks').notNull().default(false),
  checkedAt: ts('checked_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.computerId, t.agent] })])

/** Phiên CLI của bot để nối lại mạch; chỉ hệ thống đọc ghi. */
export const botAgentSession = pgTable('bot_agent_session', {
  botId: text('bot_id').primaryKey().references(() => bot.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  threadId: text('thread_id').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

/** Mã ghép đôi máy ngoài; chỉ lưu sha256, dùng một lần. */
export const computerPairCode = pgTable('computer_pair_code', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  target: text('target').notNull(),
  codeHash: text('code_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  computerId: text('computer_id').references(() => computer.id, { onDelete: 'set null' }),
}, (t) => [uniqueIndex('computer_pair_code_hash_uidx').on(t.codeHash)])

/** Thông tin máy ngoài (device/remote) đã ghép đôi. */
export const computerDevice = pgTable('computer_device', {
  computerId: text('computer_id').primaryKey().references(() => computer.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  os: text('os').notNull(),
  arch: text('arch').notNull(),
  hostname: text('hostname').notNull(),
  pairedAt: ts('paired_at').notNull().defaultNow(),
  pausedAt: ts('paused_at'),
  revokedAt: ts('revoked_at'),
  sharedBotIds: text('shared_bot_ids').array().notNull().default(sql`'{}'::text[]`),
})

/** Luật "luôn cho phép" trên máy ngoài: kind 'command' | 'dir' (đọc) | 'write' (ghi và đọc) | 'site'. */
export const computerRule = pgTable('computer_rule', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  computerId: text('computer_id').notNull().references(() => computer.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  pattern: text('pattern').notNull(),
  createdBy: text('created_by').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('computer_rule_uidx').on(t.computerId, t.botId, t.kind, t.pattern)])

/** Space cho phép loại máy ngoài nào; mặc định tắt cả hai. */
export const spaceComputerPolicy = pgTable('space_computer_policy', {
  spaceId: text('space_id').primaryKey().references(() => space.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  allowDevice: boolean('allow_device').notNull().default(false),
  allowRemote: boolean('allow_remote').notNull().default(false),
})

/** Màn của một bot trong máy (display, Chromium riêng). */
export const computerScreen = pgTable('computer_screen', {
  id: id(),
  orgId: orgId(),
  computerId: text('computer_id').notNull().references(() => computer.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  display: integer('display').notNull(),
  state: text('state').notNull().default('open'),
  openedAt: ts('opened_at').notNull().defaultNow(),
  lastActiveAt: ts('last_active_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('computer_screen_bot_uidx').on(t.computerId, t.botId)])

/** Bản ghi thao tác của bot trên máy; data là seal(space key, json, 'computer_event:<id>:<spaceId>'). */
export const computerEvent = pgTable('computer_event', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  computerId: text('computer_id').notNull().references(() => computer.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  runId: text('run_id'),
  seq: integer('seq').notNull(),
  kind: text('kind').notNull(),
  data: text('data').notNull(),
  frameFileId: text('frame_file_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('computer_event_bot_seq_uidx').on(t.botId, t.seq), index('computer_event_bot_time_idx').on(t.botId, t.createdAt)])

/** Người đang điều khiển máy của bot (takeover); hết expires_at thì máy tự trả cho bot. */
export const computerLease = pgTable('computer_lease', {
  botId: text('bot_id').primaryKey().references(() => bot.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  computerId: text('computer_id').notNull().references(() => computer.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  startedAt: ts('started_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  note: text('note'),
})

/** Bí mật của space (mật khẩu, token); value là seal(space key, giá trị, 'secret:<id>:<spaceId>'). */
export const secret = pgTable('secret', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  value: text('value').notNull(),
  createdBy: text('created_by').notNull().references(() => user.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastUsedAt: ts('last_used_at'),
  /** 'text' | 'bearer' | 'header' | 'basic' | 'login' | 'env' */
  kind: text('kind').notNull().default('text'),
  /** Origin HTTPS được dùng bí mật; rỗng chỉ hợp với text/env. */
  origins: text('origins').array().notNull().default(sql`'{}'::text[]`),
  /** null: cả space dùng được; có giá trị: chỉ bot đó. */
  botId: text('bot_id').references(() => bot.id, { onDelete: 'cascade' }),
  headerName: text('header_name'),
  envName: text('env_name'),
  /** seal(space key, json [{label, selectorHint, type?, totp?, value}], 'secret-fields:<id>:<spaceId>'), chỉ cho login. */
  fields: text('fields'),
  /** Có một trường mã 2 lớp (TOTP): danh sách hiện "· 2 lớp" mà không phải giải mã. */
  hasTotp: boolean('has_totp').notNull().default(false),
}, (t) => [uniqueIndex('secret_space_name_uidx').on(t.spaceId, t.name)])

/** Nhật ký xem giá trị bí mật. */
export const secretAccess = pgTable('secret_access', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  // Xoá bí mật không xoá nhật ký xem: giữ dòng, bỏ liên kết, còn tên để tra.
  secretId: text('secret_id').references(() => secret.id, { onDelete: 'set null' }),
  secretName: text('secret_name').notNull().default(''),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  action: text('action').notNull().default('reveal'),
  at: ts('at').notNull().defaultNow(),
})

/**
 * Skill cá nhân (owner_kind 'user'): hiệu lực trong space; body là seal(space key, markdown, 'skill:<id>:<spaceId>').
 * Skill công ty (owner_kind 'org'): space_id null; body là seal(khoá công ty, markdown, 'skill:<id>:org:<orgId>').
 */
export const skill = pgTable('skill', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').references(() => space.id, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  body: text('body').notNull(),
  /** 'taught' | 'manual' | 'bot' | 'github' | 'plugin' */
  source: text('source').notNull(),
  /** Đường dẫn GitHub gốc khi source = 'github'. */
  sourceUrl: text('source_url'),
  /** true: có hiệu lực ở mọi space chủ là thành viên; false: chỉ các space trong skill_space. */
  allSpaces: boolean('all_spaces').notNull().default(false),
  teachSessionId: text('teach_session_id').references((): AnyPgColumn => teachSession.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
  /** 'user': skill cá nhân (khoá space gốc). 'org': skill công ty (space_id null, khoá công ty, owner_user_id là tác giả). */
  ownerKind: text('owner_kind').$type<'user' | 'org'>().notNull().default('user'),
  /** Skill công ty bắt buộc: luôn có ở bot khớp phạm vi, không gỡ được. */
  mandatory: boolean('mandatory').notNull().default(false),
  /** Quản trị tắt (áp cho cả skill cá nhân). */
  disabledAt: ts('disabled_at'),
  disabledBy: text('disabled_by'),
  /** Skill của bản cài plugin: chỉ đọc (muốn sửa thì nhân bản). Chỉ hệ thống đặt. */
  installId: text('install_id').references((): AnyPgColumn => pluginInstall.id),
}, (t) => [
  uniqueIndex('skill_owner_name_uidx').on(t.ownerUserId, t.name).where(sql`${t.archivedAt} is null and ${t.ownerKind} = 'user'`),
  uniqueIndex('skill_org_name_uidx').on(t.orgId, t.name).where(sql`${t.archivedAt} is null and ${t.ownerKind} = 'org'`),
  index('skill_space_idx').on(t.spaceId),
  check('skill_owner_kind_chk', sql`${t.ownerKind} in ('user','org') and ((${t.ownerKind} = 'user') = (${t.spaceId} is not null))`),
])

/** Các space skill có hiệu lực (space gốc luôn có hàng); chỉ tính khi chủ còn là thành viên space đó. */
export const skillSpace = pgTable('skill_space', {
  skillId: text('skill_id').notNull().references(() => skill.id, { onDelete: 'cascade' }),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  orgId: orgId(),
}, (t) => [primaryKey({ columns: [t.skillId, t.spaceId] }), index('skill_space_space_idx').on(t.spaceId)])

/** Bản cũ của skill (giữ 10 bản gần nhất); body là seal(khoá space gốc, markdown, 'skill_revision:<skillId>:<revision>:<spaceId>'). */
export const skillRevision = pgTable('skill_revision', {
  skillId: text('skill_id').notNull().references(() => skill.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  revision: integer('revision').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  body: text('body').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** Bot đã ghi đè bản này (save_skill); null khi người sửa. */
  createdByBot: text('created_by_bot'),
}, (t) => [primaryKey({ columns: [t.skillId, t.revision] })])

/** Gán skill cho bot. */
export const skillBot = pgTable('skill_bot', {
  skillId: text('skill_id').notNull().references(() => skill.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** Người gán bằng tay ở ngăn bot; null: bot tự gán (save_skill, dạy việc) hoặc gán trước 5D. */
  assignedBy: text('assigned_by'),
}, (t) => [primaryKey({ columns: [t.skillId, t.botId] }), index('skill_bot_bot_idx').on(t.botId)])

/** Phiên dạy việc; draft là seal(space key, json, 'teach_session:<id>:<spaceId>'). */
export const teachSession = pgTable('teach_session', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  computerId: text('computer_id').notNull().references(() => computer.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  /** 'recording' | 'drafting' | 'draft' | 'trial' | 'saved' | 'discarded' */
  state: text('state').notNull().default('recording'),
  startedAt: ts('started_at').notNull().defaultNow(),
  endedAt: ts('ended_at'),
  steps: integer('steps').notNull().default(0),
  draft: text('draft'),
  trialRunId: text('trial_run_id'),
  skillId: text('skill_id').references((): AnyPgColumn => skill.id, { onDelete: 'set null' }),
  error: text('error'),
}, (t) => [index('teach_session_bot_idx').on(t.botId, t.startedAt)])

/** Memory: tài liệu 'bot' (riêng bot) hoặc 'shared' (chung space); body là seal(space key, markdown, 'memory_document:<id>:<spaceId>'). */
export const memoryDocument = pgTable('memory_document', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  /** 'bot' | 'shared' */
  scope: text('scope').notNull(),
  botId: text('bot_id').references(() => bot.id, { onDelete: 'cascade' }),
  /** Người sở hữu ghi chú riêng của bot (scope 'bot'); null với memory chung. */
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull().default(0),
  body: text('body').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  /** 'bot:<id>' | 'user:<id>' */
  updatedBy: text('updated_by').notNull(),
  /** NC7: lần dọn đêm gần nhất (đặt lúc giữ chỗ) và revision sau lần dọn đó. */
  sweptAt: ts('swept_at'),
  sweptRevision: integer('swept_revision'),
}, (t) => [
  uniqueIndex('memory_document_bot_uidx').on(t.spaceId, t.botId, t.userId).where(sql`${t.scope} = 'bot'`),
  uniqueIndex('memory_document_shared_uidx').on(t.spaceId).where(sql`${t.scope} = 'shared'`),
])

/** Các bản cũ của memory (giữ 20 bản gần nhất); body là seal(space key, markdown, 'memory_revision:<documentId>:<revision>:<spaceId>'). */
export const memoryRevision = pgTable('memory_revision', {
  documentId: text('document_id').notNull().references(() => memoryDocument.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  body: text('body').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  createdBy: text('created_by').notNull(),
}, (t) => [primaryKey({ columns: [t.documentId, t.revision] })])

/**
 * Nhật ký sửa memory (NC7): mỗi thao tác một dòng, một lần ghi là một lô (batch_id), `pos` là thứ tự trong lô.
 * body là seal(space key, JSON ChangeBody, 'memory_change:<id>:<spaceId>'). Dòng `suggest` là đề xuất "Cần xem" (item_id = '<keep>><drop,…>').
 * Giữ 90 ngày (việc nền mỗi giờ của runtime).
 */
export const memoryChange = pgTable('memory_change', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  documentId: text('document_id').notNull().references(() => memoryDocument.id, { onDelete: 'cascade' }),
  batchId: text('batch_id').notNull(),
  pos: integer('pos').notNull().default(0),
  /** Revision của sổ sau lần ghi. */
  revision: integer('revision').notNull(),
  /** 'user' | 'bot' | 'review' | 'forget' | 'sweep' | 'expire' | 'undo' */
  source: text('source').notNull(),
  /** 'user:<id>' | 'bot:<id>' | 'review:<botId>' | 'system' */
  actor: text('actor').notNull(),
  /** 'add' | 'edit' | 'remove' | 'forget_add' | 'forget_remove' | 'suggest' */
  kind: text('kind').notNull(),
  itemId: text('item_id').notNull(),
  body: text('body').notNull(),
  /** Chỉ cho 'suggest': 'pending' | 'accepted' | 'dismissed' | 'stale' (mục của đề xuất đã mất). */
  state: text('state'),
  undoneAt: ts('undone_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('memory_change_doc_idx').on(t.documentId, t.createdAt),
  index('memory_change_batch_idx').on(t.batchId),
  index('memory_change_created_idx').on(t.createdAt),
])

/** Việc đang làm của bot; title và note là seal(space key, text, 'open_work:<id>:<spaceId>'). */
export const openWork = pgTable('open_work', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  /** NC21a: người của lượt ghi việc (personOfSession); null là việc trước NC21, không hiện ở Hôm nay. */
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  note: text('note'),
  /** 'open' | 'done' */
  state: text('state').notNull().default('open'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  doneAt: ts('done_at'),
  /** GĐ 4 đợt 3: hạn của lời hứa. Có hạn thì `source` là 'promise'. */
  dueAt: ts('due_at'),
  /** 'manual' | 'promise' */
  source: text('source').notNull().default('manual'),
  /** Lượt ghi việc: nhiễm thì lượt đánh thức cũng nhiễm. */
  runId: text('run_id').references(() => run.id, { onDelete: 'set null' }),
  /** Lượt đánh thức. Không khoá ngoại: lượt bị xoá mà cột về trống thì bot bị đánh thức lần hai. */
  checkRunId: text('check_run_id'),
  /** Đã báo người (hoặc đã xét mà không báo). */
  notifiedAt: ts('notified_at'),
}, (t) => [
  index('open_work_bot_idx').on(t.botId, t.state), index('open_work_user_idx').on(t.userId, t.state),
  index('open_work_due_idx').on(t.dueAt).where(sql`${t.state} = 'open' and ${t.dueAt} is not null and ${t.notifiedAt} is null`),
  check('open_work_source_chk', sql`${t.source} in ('manual','promise')`),
])

/** Routine của bot; instruction là seal(space key, text, 'routine:<id>:<spaceId>'), githubSecret là seal(..., 'routine_secret:<id>:<spaceId>'). */
export const routine = pgTable('routine', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  instruction: text('instruction').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  /** Trigger (xem schedule.ts). */
  trigger: jsonb('trigger').notNull(),
  model: text('model'),
  /** 'always' | 'when_new' */
  notify: text('notify').notNull().default('always'),
  timezone: text('timezone').notNull(),
  nextRunAt: ts('next_run_at'),
  lastRunAt: ts('last_run_at'),
  failCount: integer('fail_count').notNull().default(0),
  backoffUntil: ts('backoff_until'),
  /** Hash nội dung lần kiểm tra watch gần nhất. */
  watchState: text('watch_state'),
  webhookKeyHash: text('webhook_key_hash'),
  githubSecret: text('github_secret'),
  /** 'user:<id>' | 'bot:<id>' */
  createdBy: text('created_by').notNull(),
  /** Người bot đặt lịch hộ (phiên riêng của người đó); null: không lần ra người (phiên nhóm, lịch cũ) thì chạy ở thread chủ bot. */
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
  /** NC21b: 'routine' | 'watch_account' (Theo dõi của tôi) | 'workflow' (NC19, routine ẩn). */
  kind: text('kind').notNull().default('routine'),
  /** NC21b: số lượt tối đa của lượt Theo dõi; null với routine thường. */
  maxTurns: integer('max_turns'),
  /** Tăng mỗi khi chỉ dẫn hoặc lịch đổi (trigger trong DB): quyền duyệt trước tạm ngưng, thẻ cũ không tạo được quyền mới. */
  permitEpoch: integer('permit_epoch').notNull().default(0),
  /** NC19: routine ẩn của workflow (kind = 'workflow'); xoá workflow thì xoá theo. */
  workflowId: text('workflow_id').references((): AnyPgColumn => workflow.id, { onDelete: 'cascade' }),
}, (t) => [
  index('routine_bot_idx').on(t.botId),
  uniqueIndex('routine_workflow_uidx').on(t.workflowId).where(sql`${t.workflowId} is not null and ${t.archivedAt} is null`),
  index('routine_due_idx').on(t.nextRunAt).where(sql`${t.enabled} and ${t.archivedAt} is null`),
  // NC25b: kiểm "bảng có kích hoạt nghe dòng sửa" mỗi lần sửa dòng (hasRowUpdateListener).
  index('routine_table_row_idx').on(sql`(${t.trigger}->>'tableId')`).where(sql`${t.trigger}->>'kind' = 'table_row' and ${t.enabled} and ${t.archivedAt} is null`),
  check('routine_kind_chk', sql`${t.kind} in ('routine','watch_account','workflow')`),
  check('routine_max_turns_chk', sql`${t.maxTurns} is null or ${t.maxTurns} between 1 and 10`),
])

/** Một lượt chạy của routine; payload là seal(space key, text, 'routine_run:<id>:<spaceId>'). */
export const routineRun = pgTable('routine_run', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  routineId: text('routine_id').notNull().references(() => routine.id, { onDelete: 'cascade' }),
  runId: text('run_id').references((): AnyPgColumn => run.id, { onDelete: 'set null' }),
  scheduledFor: ts('scheduled_for').notNull(),
  startedAt: ts('started_at'),
  /** 'queued' | 'running' | 'done' | 'tool_error' | 'skipped' | 'failed' | 'missed' */
  status: text('status').notNull().default('queued'),
  /** 'schedule' | 'watch' | 'webhook' | 'github' | 'manual' | 'reminder' */
  trigger: text('trigger').notNull(),
  missedCount: integer('missed_count').notNull().default(0),
  note: text('note'),
  payload: text('payload'),
  /** NC25: chuỗi gọi mà lượt này kế thừa (routine thường đứng giữa vẫn chuyển tiếp chuỗi). */
  chain: jsonb('chain').$type<Chain>(),
  /** `routine.permit_epoch` lúc lấy chỉ dẫn để gửi lượt; null thì không quyền nào áp dụng. */
  permitEpoch: integer('permit_epoch'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('routine_run_slot_uidx').on(t.routineId, t.scheduledFor),
  index('routine_run_run_idx').on(t.runId),
])

export const thread = pgTable('thread', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').references(() => bot.id, { onDelete: 'cascade' }),
  /** Người của thread riêng (bot, người); null với thread nhóm và thread cũ chưa gắn người (coi là của chủ bot). */
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  /**
   * 'bot' | 'group' | 'channel' | 'room' | 'api' | 'test' | 'work' | 'sealed' (thread channel là thread hệ thống của lượt khách, aris_app không đọc). Thread nhóm có bot_id NULL nên thread_bot_user_uidx không chặn.
   * GĐ 6E3 'room': thread phòng của nhóm Slack/Lark chế độ Thành viên — của chủ phòng (user_id) với bot chính (bot_id), tách khỏi thread riêng; chỉ chủ phòng đọc;
   * chỉ hệ thống tạo (API qua systemDb sau khi kiểm). Phiên luôn `<bot>+<thread>`.
   * NC11 'api': hội thoại API của người tạo khoá với một bot, chỉ hệ thống tạo, chỉ chủ đọc. Phiên luôn `<bot>+<thread>`.
   * NC16 'test': thread thử của bot (nháp hoặc bộ thử), chỉ hệ thống tạo; spec phiên ở bot_test_thread. Phiên luôn `<bot>+<thread>`.
   * GĐ 1 'work': phiên làm việc nền của một người (chủ bot hay người giao việc) với một bot, chỉ hệ thống tạo, chỉ người đó đọc. Phiên luôn `<bot>+<thread>`.
   * GĐ 3 'sealed': trò chuyện mật của một người với một bot, chỉ hệ thống tạo, chỉ người đó đọc; việc nền không đọc (message.sealed). Phiên luôn `<bot>+<thread>`.
   * Loại mới thêm sau này mặc định là riêng tư: policy chỉ cho chủ bot, quản trị đọc 'bot' và 'test'.
   */
  kind: text('kind').notNull().default('bot'),
  /** GĐ 6E3: phòng của thread 'room' đang dùng; null khi đã thôi dùng (đổi chủ phòng / bot chính) — thread cũ giữ lịch sử cho người của nó. Chỉ hệ thống ghi. */
  roomId: text('room_id').references((): AnyPgColumn => channelRoom.id, { onDelete: 'set null' }),
  /** Segment phiên riêng của người khác chủ bot. */
  segment: integer('segment').notNull().default(1),
  nextSeq: bigint('next_seq', { mode: 'number' }).notNull().default(1),
  nextEventSeq: bigint('next_event_seq', { mode: 'number' }).notNull().default(1),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** Thread của chủ cũ sau khi chuyển chủ bot: chủ bot (khác người của thread) không xem được. Chỉ hệ thống đặt. */
  ownerHidden: boolean('owner_hidden').notNull().default(false),
}, (t) => [
  uniqueIndex('thread_bot_user_uidx').on(t.botId, t.userId).where(sql`${t.kind} = 'bot'`),
  /** Một thread phòng đang dùng mỗi (phòng, bot). */
  uniqueIndex('thread_room_uidx').on(t.roomId, t.botId).where(sql`${t.kind} = 'room' and ${t.roomId} is not null`),
  /** Một cuộc mật mỗi (bot, người). */
  uniqueIndex('thread_sealed_uq').on(t.botId, t.userId).where(sql`${t.kind} = 'sealed'`),
  check('thread_sealed_chk', sql`${t.kind} <> 'sealed' or (${t.botId} is not null and ${t.userId} is not null)`),
  check('thread_api_chk', sql`${t.kind} <> 'api' or (${t.botId} is not null and ${t.userId} is not null)`),
  check('thread_work_chk', sql`${t.kind} <> 'work' or (${t.botId} is not null and ${t.userId} is not null)`),
  check('thread_room_chk', sql`(${t.kind} <> 'room' or (${t.botId} is not null and ${t.userId} is not null)) and (${t.roomId} is null or ${t.kind} = 'room')`),
])

/** NC17: mỗi phiên (segment dsh) của một thread chat riêng (kind 'bot' | 'api'). Ghi chú bàn giao nằm ở thẻ session_divider trong thread. */
export const chatSession = pgTable('chat_session', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  segment: integer('segment').notNull(),
  reason: text('reason').notNull(),
  handoffSource: text('handoff_source'),
  startedAt: ts('started_at').notNull().defaultNow(),
  lastTurnAt: ts('last_turn_at'),
  lastInputTokens: integer('last_input_tokens'),
  contextWindow: integer('context_window'),
  /** NC23a: phiên của nhánh rẽ (reason 'fork'): tin của thread gốc mà nhánh rẽ từ đó. */
  forkMessageId: text('fork_message_id'),
}, (t) => [
  uniqueIndex('chat_session_thread_segment_uidx').on(t.threadId, t.segment),
  check('chat_session_reason_chk', sql`${t.reason} in ('first','user','idle','full','route','fork')`),
  check('chat_session_handoff_chk', sql`${t.handoffSource} is null or ${t.handoffSource} in ('helper','fallback')`),
])

/** NC23a: link chia sẻ chỉ đọc một đoạn thread (phiên hiện tại hoặc cả thread). Đọc theo key cho trang công khai đi bằng systemDb. */
export const threadShare = pgTable('thread_share', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  key: text('key').notNull().unique(),
  createdBy: text('created_by').notNull().references(() => user.id, { onDelete: 'cascade' }),
  scope: text('scope').$type<'session' | 'all'>().notNull(),
  fromSeq: bigint('from_seq', { mode: 'number' }).notNull(),
  toSeq: bigint('to_seq', { mode: 'number' }).notNull(),
  expiresAt: ts('expires_at'),
  revokedAt: ts('revoked_at'),
  viewCount: integer('view_count').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('thread_share_thread_idx').on(t.threadId),
  check('thread_share_scope_chk', sql`${t.scope} in ('session','all')`),
  check('thread_share_seq_chk', sql`${t.fromSeq} <= ${t.toSeq}`),
])

/** NC23b: cuộc hỏi ngang của một người trên thread riêng với bot. title mã hoá; org/space/user nhân bản để RLS đơn giản. */
export const sideChat = pgTable('side_chat', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  index('side_chat_thread_user_idx').on(t.threadId, t.userId),
  index('side_chat_updated_idx').on(t.updatedAt),
])

/** NC23b: một câu hỏi ngang và câu trả lời. question/answer mã hoá; answer null khi chưa có. */
export const sideEntry = pgTable('side_entry', {
  id: id(),
  sideChatId: text('side_chat_id').notNull().references(() => sideChat.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  question: text('question').notNull(),
  answer: text('answer'),
  status: text('status').$type<'answering' | 'done' | 'failed' | 'cancelled'>().notNull().default('answering'),
  error: text('error'),
  model: text('model'),
  createdAt: ts('created_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
}, (t) => [
  uniqueIndex('side_entry_chat_seq_uq').on(t.sideChatId, t.seq),
  check('side_entry_status_chk', sql`${t.status} in ('answering','done','failed','cancelled')`),
])

/** Nhóm chat: một thread chung của 2–10 bot cùng space. Không phải ranh giới quyền. */
export const botGroup = pgTable('bot_group', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  mainBotId: text('main_bot_id').references(() => bot.id, { onDelete: 'set null' }),
  createdBy: text('created_by').notNull(),
  archivedAt: ts('archived_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('bot_group_thread_uidx').on(t.threadId), index('bot_group_space_idx').on(t.spaceId)])

/** Bot trong nhóm. segment là session dsh của cặp (bot, nhóm); read_seq là tin cuối bot đã đọc (plan 2 dùng). */
export const groupMember = pgTable('group_member', {
  groupId: text('group_id').notNull().references(() => botGroup.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  position: integer('position').notNull(),
  segment: integer('segment').notNull().default(1),
  readSeq: bigint('read_seq', { mode: 'number' }).notNull().default(0),
  removedAt: ts('removed_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** GĐ 2: tắt thì bot chỉ trả lời khi được gọi. */
  autoReply: boolean('auto_reply').notNull().default(true),
}, (t) => [primaryKey({ columns: [t.groupId, t.botId] })])

/** blocks là ciphertext v1 (JSON MessageBlock[] đã mã hoá). */
export const message = pgTable('message', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  role: text('role').notNull(),
  blocks: text('blocks').notNull(),
  runId: text('run_id'),
  replyToId: text('reply_to_id'),
  authorId: text('author_id'),
  clientNonce: text('client_nonce'),
  /** Tin người dùng gửi từ Slack/Lark (chế độ Thành viên, GĐ 6E1); còn lại null. */
  via: text('via'),
  /** Tin của thread mật. Chỉ trigger `aris_message_sealed` ghi; hàm lấy chữ cho việc nền bỏ qua dòng này. */
  sealed: boolean('sealed').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [check('message_via_chk', sql`${t.via} is null or ${t.via} in ('slack','lark','telegram','zalo_bot','zalo_personal')`), uniqueIndex('message_thread_seq_uidx').on(t.threadId, t.seq), uniqueIndex('message_nonce_uidx').on(t.threadId, t.clientNonce), index('message_run_idx').on(t.runId),
  // Tìm tin quét mới tới cũ theo (created_at, id) trong một công ty (quét ngược index).
  index('message_org_time_idx').on(t.orgId, t.createdAt, t.id)])

/** Cảm xúc người dùng thả lên tin nhắn; mỗi người một emoji một lần. */
export const messageReaction = pgTable('message_reaction', {
  messageId: text('message_id').notNull().references(() => message.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  emoji: text('emoji').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })])

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' })

/**
 * Tệp đính kèm. Tệp nhỏ: data là ciphertext v1 của nội dung (khoá space, AAD file:<id>:<spaceId>).
 * Tệp theo mảnh (chunkCount khác null): data rỗng, nội dung nằm ở file_chunk.
 */
export const file = pgTable('file', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  botId: text('bot_id').references(() => bot.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  data: text('data').notNull(),
  /** Người tải lên; null khi bot gửi tệp từ máy tính của nó (attach_file). */
  createdBy: text('created_by').references(() => user.id),
  /** Thư mục của tệp chủ bot tải lên: 'guest-docs' là tài liệu khách đọc được (GĐ 6D); null là tệp thường. */
  folder: text('folder'),
  /** NC18: tệp trong ô bảng (folder 'table'). */
  tableId: text('table_id').references((): AnyPgColumn => dataTable.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  chunkCount: integer('chunk_count'),
  /** false: đang tải lên dở, chưa ai đọc được. */
  ready: boolean('ready').notNull().default(true),
  /** Tải lên từ ô soạn tin mà chưa gắn vào tin nào; gửi tin thì bỏ cờ. Còn cờ quá 24 giờ thì dọn. */
  unsent: boolean('unsent').notNull().default(false),
  /** Khác null: tệp nằm trong thùng rác, hết 30 ngày thì xoá hẳn. */
  deletedAt: ts('deleted_at'),
  deletedBy: text('deleted_by').references(() => user.id, { onDelete: 'set null' }),
}, (t) => [check('file_owner_chk', sql`${t.botId} is not null or coalesce(${t.folder}, '') = 'table'`), index('file_table_idx').on(t.tableId).where(sql`${t.tableId} is not null`), index('file_trash_idx').on(t.deletedAt).where(sql`${t.deletedAt} is not null`)])

/** Một mảnh 1 MiB của tệp lớn: iv | ciphertext | tag (khoá space, AAD file:<id>:<spaceId>:<idx>/<total>). */
export const fileChunk = pgTable('file_chunk', {
  fileId: text('file_id').notNull().references(() => file.id, { onDelete: 'cascade' }),
  idx: integer('idx').notNull(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  data: bytea('data').notNull(),
}, (t) => [primaryKey({ columns: [t.fileId, t.idx] })])

/** Trạng thái riêng của từng người với từng bot: ghim, đã đọc tới đâu. */
export const botUserState = pgTable('bot_user_state', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  pinnedAt: ts('pinned_at'),
  lastReadSeq: bigint('last_read_seq', { mode: 'number' }).notNull().default(0),
  /** Báo trình duyệt: 'all' | 'needs' | 'off'. */
  notify: text('notify').notNull().default('all'),
}, (t) => [primaryKey({ columns: [t.userId, t.botId] })])

/** Trạng thái riêng của từng người với từng nhóm: đã đọc tới đâu. */
export const groupUserState = pgTable('group_user_state', {
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  groupId: text('group_id').notNull().references(() => botGroup.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  lastReadSeq: bigint('last_read_seq', { mode: 'number' }).notNull().default(0),
}, (t) => [primaryKey({ columns: [t.userId, t.groupId] })])

/** Log sự kiện append-only theo thread; payload là ciphertext v1. */
export const event = pgTable('event', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  seq: bigint('seq', { mode: 'number' }).notNull(),
  type: text('type').notNull(),
  payload: text('payload').notNull(),
  runId: text('run_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('event_thread_seq_uidx').on(t.threadId, t.seq)])

export const run = pgTable('run', {
  id: id(),
  /** NC15b: 'budget_exceeded' khi lượt dừng vì chạm trần (status vẫn 'failed'). */
  endReason: text('end_reason'),
  /** NC15b: chi phí của lượt lúc kết thúc. */
  cost: jsonb('cost').$type<{ usd: number; tokens: number; estimated: boolean; unpriced: boolean; share: number | null; show: boolean }>(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  /** Người của thread riêng mà lượt chạy trong đó; null với lượt nhóm. */
  userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
  /** Người nhắn đã khởi động lượt nhóm (null với lượt không do tin người ở nhóm). */
  startedBy: text('started_by'),
  /** Lời của người khác ngoài người khởi động đã vào lượt nhóm (steer hoặc đọc lúc chạy): lượt mất quyền dùng thứ riêng của started_by tới hết lượt; personOfTurn trả null. */
  othersJoined: boolean('others_joined').notNull().default(false),
  /** Người có tin đã đưa vào lượt nhóm (ghi lúc đọc): không được tự duyệt việc của lượt. */
  readAuthors: text('read_authors').array().notNull().default(sql`'{}'::text[]`),
  status: text('status').notNull().default('queued'),
  /** 'user' | ... | NC16 'test' (lượt thử của bot, ép duyệt `ask`). */
  trigger: text('trigger').notNull().default('user'),
  dshTurn: integer('dsh_turn'),
  /** Lượt đã đọc nội dung từ ngoài; đã bật thì không tắt trong lượt đó. */
  tainted: boolean('tainted').notNull().default(false),
  taintSource: text('taint_source'),
  error: jsonb('error'),
  /** Câu đầu của yêu cầu hoặc tên routine, đã che bí mật; ciphertext v1 (AAD run_title:<id>:<spaceId>). */
  title: text('title'),
  toolCount: integer('tool_count').notNull().default(0),
  /** Tool cuối cùng của lượt bị lỗi. */
  hadToolError: boolean('had_tool_error').notNull().default(false),
  /** NC5: lượt `done_check` này nhắc cho lượt nào. Thay Map trong bộ nhớ của DoneGuard để runtime khởi động lại vẫn leo thang đúng. */
  nudgeOf: text('nudge_of').references((): AnyPgColumn => run.id, { onDelete: 'set null' }),
  /** NC11: lượt do khoá API này tạo; null với lượt không đến từ khoá. */
  apiKeyId: text('api_key_id').references((): AnyPgColumn => apiKey.id, { onDelete: 'set null' }),
  /**
   * Chỉ trigger `aris_run_private_to` ghi, lấy từ thread: thread khách (channel) là '' (aris_app không ai đọc), thread phòng/API là user_id
   * của chủ thread, thread khác null. Policy run_tenant so cột này thay cho danh sách thread ẩn, để chi phí không tăng theo số thread.
   */
  privateTo: text('private_to'),
  /** Lượt routine đã gọi routine_skip: xong nhưng không có gì để báo. */
  skipped: boolean('skipped').notNull().default(false),
  /** GĐ 4: lượt đã đọc dữ liệu riêng của người (kết nối riêng, trí nhớ, lịch sử, lời bot khác); đã bật thì không tắt. */
  readPrivate: boolean('read_private').notNull().default(false),
  /** GĐ 4: lượt do bot khác giao mà chuỗi giao việc bắt đầu từ một việc nền; đi theo cùng `readPrivate`. */
  fromWork: boolean('from_work').notNull().default(false),
  /** Mức duyệt sàn của lượt do bot khác giao: 'ask' | 'risky' | 'auto' | 'never'. */
  approvalFloor: text('approval_floor'),
  /** Lượt xong không báo "xong" lên trình duyệt. */
  quiet: boolean('quiet').notNull().default(false),
  /** NC21b: trần số lần gọi model của lượt (Theo dõi); null: không giới hạn. */
  maxModelCalls: integer('max_model_calls'),
  /** NC21b: số lần đã gọi model trong lượt. */
  modelCalls: integer('model_calls').notNull().default(0),
  /** Lượt đang đỗ (`parked`) từ lúc nào; null khi không đỗ. */
  parkedSince: ts('parked_since'),
  /** Tổng thời gian (ms) lượt đã đỗ ở các lần trước; hạn của bước workflow không tính khoảng này. */
  parkedMs: bigint('parked_ms', { mode: 'number' }).notNull().default(0),
  /** Vì sao đang đỗ: chờ người duyệt hay chờ ngân sách. Ba cột này chỉ hệ thống ghi (trigger). */
  parkReason: text('park_reason').$type<'approval' | 'budget' | 'model_outage'>(),
  /** Hạn đỗ chờ ngân sách; giữ qua các lần đỗ lại. */
  parkExpiresAt: ts('park_expires_at'),
  /** Số tiền lời gọi bị từ chối cần: đánh thức chỉ khi trần còn đủ. */
  budgetNeedUsd: numeric('budget_need_usd', { precision: 14, scale: 6 }),
  /** Đỗ vì model gián đoạn: lần đỗ đầu (hạn 24 giờ tính từ đây), giờ thử lại, số lần đã đỗ, chuỗi model lúc đỗ và tin mang dòng trạng thái. Chỉ hệ thống ghi (trigger). */
  outageSince: ts('outage_since'),
  outageRetryAt: ts('outage_retry_at'),
  outageAttempts: integer('outage_attempts').notNull().default(0),
  outageChain: text('outage_chain'),
  outageCardId: text('outage_card_id'),
  startedAt: ts('started_at'),
  firstResponseAt: ts('first_response_at'),
  endedAt: ts('ended_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** GĐ 2: lượt này được gọi pass (không gọi đích danh và chưa đăng gì). */
  mayPass: boolean('may_pass').notNull().default(false),
}, (t) => [index('run_bot_created_idx').on(t.botId, t.createdAt, t.id), index('run_user_idx').on(t.botId, t.userId, t.createdAt), index('run_user_time_idx').on(t.userId, t.createdAt), index('run_outage_idx').on(t.botId).where(sql`${t.status} = 'parked' AND ${t.parkReason} = 'model_outage'`), check('run_park_reason_chk', sql`${t.parkReason} in ('approval','budget','model_outage')`)])

/** Tin giữa hai bot cùng space; text, result là seal(space key, 'bot_message:<id>:<spaceId>[:result]'). */
export const botMessage = pgTable('bot_message', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  /** Cả chuỗi giao việc dùng chung một id, để xem luồng ngang. */
  chainId: text('chain_id').notNull(),
  hop: integer('hop').notNull(),
  /** 'ask' | 'reply' | 'stopped' */
  kind: text('kind').notNull(),
  fromBotId: text('from_bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  toBotId: text('to_bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  fromRunId: text('from_run_id'),
  toRunId: text('to_run_id'),
  text: text('text').notNull(),
  /** Của tin 'ask': 'completed' | 'failed' | 'cancelled', ghi khi lượt của bot nhận kết thúc. */
  resultStatus: text('result_status'),
  result: text('result'),
  finishedAt: ts('finished_at'),
  /** Lượt đã đưa kết quả này về bot gửi. */
  deliveredRunId: text('delivered_run_id'),
  /** Người đứng sau việc giao (người nhắn bot gửi); null khi không lần ra người. */
  originUserId: text('origin_user_id').references(() => user.id, { onDelete: 'set null' }),
  /** NC5: mã lời gọi tool (toolCallId) của lời giao; (from_run_id, call_id) duy nhất nên lời gọi phát lại không tạo thêm dòng. */
  callId: text('call_id'),
  /** NC5: chuỗi bắt đầu từ tin của người (lượt gốc trigger user/channel). Luật tần suất cặp bỏ qua các dòng này. */
  fromHuman: boolean('from_human').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('bot_message_chain_idx').on(t.chainId, t.createdAt), index('bot_message_to_run_idx').on(t.toRunId), index('bot_message_from_run_idx').on(t.fromRunId),
  uniqueIndex('bot_message_call_uidx').on(t.fromRunId, t.callId).where(sql`${t.fromRunId} is not null and ${t.callId} is not null`),
])

/** Lịch sử đổi cài đặt bot; before/after là ciphertext v1 theo khoá space. */
export const botRevision = pgTable('bot_revision', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  field: text('field').notNull(),
  before: text('before').notNull(),
  after: text('after').notNull(),
  /** 'bot:<id>' | 'user:<id>'. */
  by: text('changed_by').notNull(),
  runId: text('run_id').references(() => run.id, { onDelete: 'set null' }),
  /** Không khoá ngoại: bản gốc có thể đã bị dọn khi quá 50 bản. */
  undoOf: text('undo_of'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('bot_revision_bot_rev_uidx').on(t.botId, t.revision)])

/** NC16: bản chụp cấu hình bot; spec = seal(khoá space, JSON BotSpec, 'bot_version:<id>:<spaceId>'). Không sửa sau khi ghi. */
export const botVersion = pgTable('bot_version', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  spec: text('spec').notNull(),
  specHash: text('spec_hash').notNull(),
  /** `skillId:contentHash` của các skill trong spec; không bí mật, để dọn bot_version_skill. */
  skillRefs: text('skill_refs').array().notNull().default(sql`'{}'::text[]`),
  source: text('source').notNull(),
  restoredFrom: integer('restored_from'),
  by: text('changed_by').notNull(),
  note: text('note').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('bot_version_bot_ver_uidx').on(t.botId, t.version), index('bot_version_bot_created_idx').on(t.botId, t.createdAt)])

/** NC16: nội dung skill dùng trong phiên bản; body = seal(khoá space, JSON {name, description, body}, 'bot_version_skill:<botId>:<skillId>:<hash>:<spaceId>'). */
export const botVersionSkill = pgTable('bot_version_skill', {
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  skillId: text('skill_id').notNull(),
  contentHash: text('content_hash').notNull(),
  body: text('body').notNull(),
}, (t) => [primaryKey({ columns: [t.botId, t.skillId, t.contentHash] })])

/** NC16: nháp, tối đa một mỗi bot; spec và skill_overrides mã hoá ('bot_draft:<botId>:spec|skills:<spaceId>'). */
export const botDraft = pgTable('bot_draft', {
  botId: text('bot_id').primaryKey().references(() => bot.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  spec: text('spec').notNull(),
  skillOverrides: text('skill_overrides').notNull(),
  baseVersion: integer('base_version').notNull(),
  source: text('source').notNull().default('manual'),
  note: text('note').notNull().default(''),
  createdBy: text('created_by').notNull(),
  testThreadId: text('test_thread_id').references((): AnyPgColumn => thread.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

/** NC16: thread loại 'test' và spec runtime dựng phiên từ đó ('bot_test_thread:<threadId>:spec|skills:<spaceId>'). */
export const botTestThread = pgTable('bot_test_thread', {
  threadId: text('thread_id').primaryKey().references(() => thread.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  purpose: text('purpose').notNull(), // 'draft' | 'run'
  runId: text('test_run_id'),
  spec: text('spec').notNull(),
  skillOverrides: text('skill_overrides').notNull(),
  autoDeny: boolean('auto_deny').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('bot_test_thread_run_idx').on(t.runId)])

/** NC16: câu thử của bot; message, rubric mã hoá ('bot_test_case:<id>:message|rubric:<spaceId>'). */
export const botTestCase = pgTable('bot_test_case', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  message: text('message').notNull(),
  mustInclude: text('must_include').array().notNull().default(sql`'{}'::text[]`),
  mustExclude: text('must_exclude').array().notNull().default(sql`'{}'::text[]`),
  rubric: text('rubric').notNull(),
  source: text('source').notNull().default('manual'),
  /** NC20: câu thử thêm từ đánh giá 👎 (source='feedback'). */
  ratingId: text('rating_id').references((): AnyPgColumn => botRating.id, { onDelete: 'set null' }),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [index('bot_test_case_bot_idx').on(t.botId), uniqueIndex('bot_test_case_rating_uidx').on(t.ratingId).where(sql`${t.ratingId} is not null`)])

export const botTestRun = pgTable('bot_test_run', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  candidateKind: text('candidate_kind').notNull(), // 'draft' | 'version'
  candidateVersion: integer('candidate_version'),
  baselineVersion: integer('baseline_version').notNull(),
  /** Spec ứng viên đóng băng lúc bắt đầu (nháp có thể đổi tiếp); 'bot_test_run:<id>:candidate:<spaceId>'. */
  candidateSpec: text('candidate_spec').notNull(),
  candidateSkills: text('candidate_skills').notNull(),
  status: text('status').notNull().default('running'), // running | done | stopped | failed
  stopReason: text('stop_reason'),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
  attachedVersion: integer('attached_version'),
  by: text('started_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
}, (t) => [index('bot_test_run_bot_idx').on(t.botId)])

export const botTestResult = pgTable('bot_test_result', {
  runId: text('run_id').notNull().references(() => botTestRun.id, { onDelete: 'cascade' }),
  caseId: text('case_id').notNull().references(() => botTestCase.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  side: text('side').notNull(), // 'candidate' | 'baseline'
  /** null: chưa chấm được (thiếu Model phụ). */
  passed: boolean('passed'),
  reply: text('reply').notNull(),
  reasons: text('reasons').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.runId, t.caseId, t.side] })])

/** NC20: đánh giá 👍/👎 câu trả lời của bot; comment mã hoá khoá space ('bot_rating:<id>:comment:<spaceId>'). */
export const botRating = pgTable('bot_rating', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  runId: text('run_id'),
  messageId: text('message_id').references(() => message.id, { onDelete: 'cascade' }),
  channelMessageId: text('channel_message_id').references(() => channelMessage.id, { onDelete: 'cascade' }),
  rater: text('rater').notNull(),
  userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
  value: smallint('value').notNull(),
  comment: text('comment'),
  surface: text('surface').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(), updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  check('bot_rating_target_chk', sql`(${t.messageId} is null) <> (${t.channelMessageId} is null)`),
  check('bot_rating_value_chk', sql`${t.value} in (1, -1)`),
  check('bot_rating_surface_chk', sql`${t.surface} in ('web','widget','telegram','slack','lark')`),
  uniqueIndex('bot_rating_msg_uidx').on(t.messageId, t.rater).where(sql`${t.messageId} is not null`),
  uniqueIndex('bot_rating_cmsg_uidx').on(t.channelMessageId, t.rater).where(sql`${t.channelMessageId} is not null`),
  index('bot_rating_bot_idx').on(t.botId, t.createdAt),
  index('bot_rating_org_idx').on(t.orgId, t.createdAt),
])

/** NC20: phiên "Cải thiện bot"; inputs/result/selection mã hoá khoá space ('bot_improvement:<id>:<field>:<spaceId>'). */
export const botImprovement = pgTable('bot_improvement', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('analyzing'),
  attempt: integer('attempt').notNull().default(1),
  baseVersion: integer('base_version').notNull(),
  windowDays: integer('window_days').notNull().default(30),
  inputs: text('inputs'),
  result: text('result'),
  selection: text('selection'),
  note: text('note').notNull().default(''),
  testRunId: text('test_run_id').references(() => botTestRun.id, { onDelete: 'set null' }),
  appliedVersion: integer('applied_version'),
  error: text('error'),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(), updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  check('bot_improvement_status_chk', sql`${t.status} in ('analyzing','ready','testing','tested','applied','discarded','failed','stale')`),
  uniqueIndex('bot_improvement_open_uidx').on(t.botId).where(sql`${t.status} in ('analyzing','ready','testing','tested')`),
  index('bot_improvement_bot_idx').on(t.botId, t.createdAt),
])

/** Chế độ duyệt tối thiểu của space; bot không được lỏng hơn mức này. */
export const spaceApprovalPolicy = pgTable('space_approval_policy', {
  spaceId: text('space_id').primaryKey().references(() => space.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  /** 'ask' | 'risky' | 'auto' | 'never' */
  minMode: text('min_mode').notNull().default('never'),
})

/** Luật cho phép/chặn tool; botId null là luật của cả space. */
export const approvalRule = pgTable('approval_rule', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').references(() => bot.id, { onDelete: 'cascade' }),
  /** 'allow' | 'block' */
  effect: text('effect').notNull(),
  /** Tên tool hoặc '*'. */
  tool: text('tool').notNull(),
  pattern: text('pattern'),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('approval_rule_space_idx').on(t.spaceId, t.botId)])

/** Quyết định duyệt cho một lần gọi tool; summary và reason là seal(space key, text, 'approval_decision:<id>:<spaceId>'). */
export const approvalDecision = pgTable('approval_decision', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull().references(() => run.id, { onDelete: 'cascade' }),
  toolCallId: text('tool_call_id').notNull(),
  tool: text('tool').notNull(),
  summary: text('summary').notNull(),
  /** 'allow' | 'deny' | 'ask' */
  verdict: text('verdict').notNull(),
  /** 'rule' | 'mode' | 'auto' | 'user' | 'taint' | 'shell_guard' | 'timeout' | 'cancelled' */
  source: text('source').notNull(),
  reason: text('reason'),
  cardMessageId: text('card_message_id'),
  decidedBy: text('decided_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  decidedAt: ts('decided_at'),
  /** Tool đổi cài đặt đã áp dụng quyết định này; mỗi quyết định chỉ áp dụng một lần. */
  appliedAt: ts('applied_at'),
  /** HMAC-SHA256 (khoá space) của {tool, tham số chuẩn hoá, tóm tắt, khoá luật}: quyền đã duyệt của thẻ đỗ chỉ dùng được cho đúng thao tác này. */
  actionHash: text('action_hash'),
  /** Thẻ đỗ được: bot chính, đăng lên chat, không phải subagent hay phiên thử. */
  resumable: boolean('resumable').notNull().default(false),
  /** Lúc thẻ được đỗ. Điều kiện bắt buộc để làm quyền dùng một lần: duyệt nóng (parked_at trống) có thể đang chạy dở nên không bao giờ tự chạy lại. */
  parkedAt: ts('parked_at'),
  /** Lượt tiếp nối đã báo kết quả của thẻ đỗ này cho bot (ghi chú gửi phiên khi thẻ bị từ chối hoặc hết hạn). */
  reportedAt: ts('reported_at'),
  /** Người gốc khi người bấm là người duyệt thay (`decided_by`). */
  decidedFor: text('decided_for'),
  /** Ghi chú của người duyệt thẻ `request_approval`, mã hoá; AAD 'approval_decision:<id>:<spaceId>:note'. */
  note: text('note'),
  /** `request_approval` có nêu người: chỉ những người này bấm được. Đọc từ đây, không đọc từ thẻ. */
  approverIds: text('approver_ids').array(),
  /** Người của chat riêng đã đồng ý gửi thẻ cho người được nêu. */
  forwardedAt: ts('forwarded_at'),
  /** Thẻ có chuyển cho người duyệt thay được không: 'never' | 'critical' | 'normal'. Mặc định 'never': quên khai thì không chuyển. */
  delegation: text('delegation').notNull().default('never'),
  /** Khoá quyền routine (chuỗi đã HMAC) và nhãn (mã hoá, AAD 'approval_decision:<id>:<spaceId>:permit') cho nút "Luôn trong routine này". */
  permitKey: text('permit_key'),
  permitLabel: text('permit_label'),
}, (t) => [uniqueIndex('approval_decision_call_uidx').on(t.runId, t.toolCallId), index('approval_decision_space_time_idx').on(t.spaceId, t.createdAt.desc()),
  index('approval_decision_parked_idx').on(t.runId).where(sql`${t.parkedAt} is not null and ${t.appliedAt} is null`),
  check('approval_decision_delegation_check', sql`${t.delegation} in ('never','critical','normal')`)])

/** Khoá model của tổ chức; apiKey là ciphertext seal(master, key, 'model_credential:<id>'). */
export const modelCredential = pgTable('model_credential', {
  id: id(),
  orgId: orgId(),
  /** NC6: model embedding của khoá này (null: không có). */
  embeddingModel: text('embedding_model'),
  ownerId: text('owner_id').notNull().references(() => user.id),
  /** null: của công ty. Có giá trị: nhà cung cấp riêng, chỉ bot trong space cá nhân này của chủ dùng được. */
  spaceId: text('space_id').references(() => space.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  baseUrl: text('base_url').notNull(),
  apiKey: text('api_key').notNull(),
  models: text('models').array().notNull(),
  /** Model nhận được ảnh (thị giác); runtime khai báo input image cho các model này. */
  visionModels: text('vision_models').array().notNull().default(sql`'{}'::text[]`),
  /** 4 ký tự cuối của khoá để người dùng nhận ra khoá nào; không phải bí mật. */
  keyHint: text('key_hint').notNull().default(''),
  /** 'chatgpt': apiKey là JSON mã hoá (access, refresh, expires, accountId) của gói ChatGPT, chỉ gateway mở và không được gửi tới /chat/completions. */
  authKind: text('auth_kind').notNull().default('api_key'),
  /** sha256 của account id gói ChatGPT, để đăng nhập lại cùng tài khoản thì cập nhật dòng cũ. */
  accountRef: text('account_ref'),
  /** Context window theo model, lấy từ danh sách model của hãng; thiếu thì dùng mặc định. */
  contextWindows: jsonb('context_windows').$type<Record<string, number>>().notNull().default({}),
  /** Kết quả thử công cụ theo model: { [model]: { ok, at } }, `at` là lúc bắt đầu thử (ms); quá 7 ngày coi như chưa thử. */
  toolsOk: jsonb('tools_ok').$type<Record<string, { ok: boolean; at: number }>>().notNull().default({}),
  /** Hạn mức gói đọc từ phản hồi gần nhất. */
  planUsage: jsonb('plan_usage').$type<{ shortPercent: number; shortResetAt: number; weekPercent: number; weekResetAt: number }>(),
  lastCheckAt: ts('last_check_at'),
  lastCheckOk: boolean('last_check_ok'),
  createdAt: ts('created_at').notNull().defaultNow(),
})

/** Model đang nghỉ (hết lượt hay khoá hỏng), chung cả tổ chức; key là credentialId hoặc `<credentialId>/<model>`. Chỉ systemDb. */
export const modelRest = pgTable('model_rest', {
  orgId: text('org_id').notNull().references(() => organization.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  credentialId: text('credential_id').notNull().references(() => modelCredential.id, { onDelete: 'cascade' }),
  until: ts('until').notNull(),
  kind: text('kind').$type<'limit' | 'auth'>().notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ name: 'model_rest_pk', columns: [t.orgId, t.key] }), check('model_rest_kind_chk', sql`${t.kind} in ('limit','auth')`)])

/** Khoá giọng (GĐ 6B), cùng khuôn model_credential; apiKey là ciphertext seal(master, key, 'voice_credential:<id>'). */
export const voiceCredential = pgTable('voice_credential', {
  id: id(),
  orgId: orgId(),
  ownerId: text('owner_id').notNull().references(() => user.id),
  /** null: của công ty. Có giá trị: khoá riêng, chỉ bot trong space cá nhân này của chủ dùng được. */
  spaceId: text('space_id').references(() => space.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  /** 'openai' | 'elevenlabs' | 'openai_compat' | 'fpt'. */
  kind: text('kind').notNull(),
  /** Chỉ 'openai_compat' có; các hãng khác địa chỉ cố định. */
  baseUrl: text('base_url'),
  apiKey: text('api_key').notNull(),
  keyHint: text('key_hint').notNull().default(''),
  canSpeak: boolean('can_speak').notNull().default(true),
  canListen: boolean('can_listen').notNull().default(false),
  /** Danh sách giọng lần kiểm gần nhất. `own`: giọng của chính tài khoản hãng (nhân bản, tự thiết kế). */
  voices: jsonb('voices').$type<Array<{ id: string; name: string; language?: string; gender?: string; accent?: string; own?: boolean }>>().notNull().default([]),
  /** Khoá riêng: giọng mặc định cho bot trong space cá nhân của chủ khoá. Khoá công ty dùng org_policy.voice_*. */
  defaultVoiceId: text('default_voice_id'),
  voicesAt: ts('voices_at'),
  lastCheckAt: ts('last_check_at'),
  lastCheckOk: boolean('last_check_ok'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [check('voice_credential_kind_chk', sql`${t.kind} in ('openai','elevenlabs','openai_compat','fpt')`)])

/** Cách đọc to và nhận giọng của từng người (GĐ 6B). stt_with: 'org' | 'browser' | <voice_credential.id>. */
export const userVoicePref = pgTable('user_voice_pref', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  readWith: text('read_with').notNull().default('bot'),
  sttWith: text('stt_with').notNull().default('org'),
  sttLang: text('stt_lang').notNull().default('vi-VN'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

/** Âm thanh đọc to lưu tạm 30 ngày; data là sealBytes(master, mp3, 'voice_cache:<key>'). Chỉ hệ thống đọc ghi. */
export const voiceCache = pgTable('voice_cache', {
  key: text('key').primaryKey(),
  orgId: orgId(),
  data: text('data').notNull(),
  mime: text('mime').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('voice_cache_created_idx').on(t.createdAt)])

/** Model dự phòng của bot, từ thứ hai trở đi; model đầu nằm ở bot.model_provider và bot.model_id. credential_id null: provider đã bị xoá, giữ dòng để hiện Không khả dụng. */
export const botModel = pgTable('bot_model', {
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  credentialId: text('credential_id').references(() => modelCredential.id, { onDelete: 'set null' }),
  modelId: text('model_id').notNull(),
  orgId: orgId(),
}, (t) => [primaryKey({ columns: [t.botId, t.position] })])

/** Runner đang sống theo space; chỉ hệ thống đọc ghi (RLS bật, không có policy). */
export const runner = pgTable('runner', {
  scopeId: text('scope_id').primaryKey(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  state: text('state').notNull(),
  pid: integer('pid'),
  startedAt: ts('started_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at'),
})

/** NC11: khoá API cá nhân theo space. Chạy dưới danh nghĩa user_id, bó trong space_id và level. secret_hash = sha256 hex của cả chuỗi khoá; aris_app không đọc cột này. */
export const apiKey = pgTable('api_key', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  secretHash: text('secret_hash').notNull(),
  /** 'read' | 'run' | 'manage' */
  level: text('level').notNull(),
  expiresAt: ts('expires_at'),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('api_key_prefix_uidx').on(t.prefix),
  uniqueIndex('api_key_hash_uidx').on(t.secretHash),
  index('api_key_space_user_idx').on(t.spaceId, t.userId),
  check('api_key_level_chk', sql`${t.level} in ('read', 'run', 'manage')`),
])

export const usageRecord = pgTable('usage_record', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  botId: text('bot_id').notNull(),
  runId: text('run_id'),
  kind: text('kind').notNull().default('turn'),
  model: text('model').notNull(),
  inputTokens: integer('input_tokens').notNull(),
  outputTokens: integer('output_tokens').notNull(),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  /** 'metered': tính tiền theo token. 'plan': nằm trong hạn mức gói, không tính tiền. */
  billing: text('billing').notNull().default('metered'),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** Người khởi động lượt; lượt lịch việc và lượt không có người: chủ bot. Null ở dữ liệu cũ (quy về chủ bot lúc xem). */
  userId: text('user_id'),
  /** Dòng giọng (GĐ 6B): số ký tự hoặc giây; dòng token để null. */
  units: integer('units'),
  /** 'char' | 'second'. */
  unit: text('unit'),
  /** NC15b: tiền USD tính lúc ghi, theo giá lúc đó. */
  costUsd: numeric('cost_usd', { precision: 14, scale: 6 }).notNull().default('0'),
  /** false: model chưa có giá (tính 0). */
  priced: boolean('priced').notNull().default(true),
  /** true: số token là ước tính (lượt bị cắt mà hãng không trả usage). */
  estimated: boolean('estimated').notNull().default(false),
  /** NC15b: true chỉ ở dòng ghi trước khi nâng cấp, chờ tính bù một lần theo giá có sẵn; dòng recordSpend ghi luôn false và không bao giờ bị tính lại. */
  backfillPending: boolean('backfill_pending').notNull().default(false),
}, (t) => [index('usage_record_org_time_idx').on(t.orgId, t.createdAt), index('usage_record_org_user_time_idx').on(t.orgId, t.userId, t.createdAt),
  index('usage_record_backfill_idx').on(t.orgId, t.id).where(sql`backfill_pending`)])

export const userProfile = pgTable('user_profile', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  survey: jsonb('survey'),
  onboardedAt: ts('onboarded_at'),
  introPostedAt: ts('intro_posted_at'),
  /** Múi giờ IANA cho lịch routine; null thì dùng Asia/Ho_Chi_Minh. */
  timezone: text('timezone'),
})

export type ConnectorKind = 'google_gmail' | 'google_calendar' | 'google_drive' | 'composio_app' | 'mcp' | 'openapi' | 'graphql'

/** Kiểu đăng nhập của nguồn API (GĐ 5E). Không có OAuth2. */
export type ApiAuthType = 'none' | 'api_key' | 'bearer' | 'basic'
export interface ApiAuth { type: ApiAuthType; in?: 'header' | 'query'; name?: string }
/** Một thao tác của nguồn API; mô tả do nguồn ngoài viết (đã cắt 500 ký tự). */
export interface ApiOperation {
  id: string; name: string; description: string; kind: 'read' | 'write'; enabled: boolean
  method?: string; path?: string
  /** JSON Schema object cho bot: tham số path/query/header phẳng, thân JSON ở khoá `body`. */
  params: Record<string, unknown>
  /** OpenAPI: chỗ đặt từng tham số khi dựng request. */
  bind?: { path: string[]; query: string[]; header: string[]; body: boolean }
  /** GraphQL: trường gốc, kiểu đối số và chọn mặc định (trường vô hướng sâu 2 tầng) tính lúc thêm nguồn. */
  graphql?: { op: 'query' | 'mutation'; field: string; args: Array<{ name: string; type: string }>; selection: string }
  tags?: string[]
}
export interface ApiSpec { baseUrl: string; auth: ApiAuth; operations: ApiOperation[]; /** Nhóm tags người dùng chọn khi tệp quá 200 thao tác. */ tagFilter?: string[] }
/** Phạm vi đồ công ty: toàn công ty, hoặc space và phòng ban được tích. */
export interface OrgScopeJson { all: boolean; spaceIds: string[]; departmentIds: string[] }

/** Nguồn kết nối. owner_user_id null: của công ty; có giá trị: thành viên tự thêm, chỉ chủ nguồn dùng. */
export const connector = pgTable('connector', {
  id: id(),
  orgId: orgId(),
  kind: text('kind').$type<ConnectorKind>().notNull(),
  label: text('label').notNull(),
  /** URL máy chủ MCP. */
  url: text('url'),
  /** Cấu hình OAuth (client, scope, đường dẫn). Bí mật duy nhất được phép là client secret MCP đã mã hoá (AAD `connector:<id>:client_secret`). */
  oauth: jsonb('oauth').$type<Record<string, unknown>>(),
  ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'cascade' }),
  composioApp: text('composio_app'),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
  /** Nguồn API (openapi, graphql): địa chỉ gốc, kiểu đăng nhập, thao tác kèm công tắc. Không chứa bí mật. */
  spec: jsonb('spec').$type<ApiSpec>(),
  /** Đường dẫn tệp mô tả (null nếu dán nội dung); endpoint với GraphQL. */
  specSourceUrl: text('spec_source_url'),
  specHash: text('spec_hash'),
  specFetchedAt: ts('spec_fetched_at'),
  /** Bản cài plugin sinh ra nguồn MCP này; null nếu thêm tay. */
  installId: text('install_id').references((): AnyPgColumn => pluginInstall.id),
  /** Phạm vi nguồn của công ty (null = toàn công ty). Nguồn cá nhân luôn null. */
  scope: jsonb('scope').$type<OrgScopeJson>(),
}, (t) => [index('connector_org_idx').on(t.orgId), index('connector_install_idx').on(t.installId),
  check('connector_kind_chk', sql`${t.kind} in ('google_gmail','google_calendar','google_drive','composio_app','mcp','openapi','graphql')`)])

export interface ToolsCache { tools: Array<{ name: string; description?: string; inputSchema?: unknown; kind: 'read' | 'write' }>; fetchedAt: string }

/** Kết nối của một người với một nguồn. Token là ciphertext v1 (AAD connection:<id>:access / :refresh); Composio không giữ token nên null. */
export const connection = pgTable('connection', {
  id: id(),
  orgId: orgId(),
  connectorId: text('connector_id').notNull().references(() => connector.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  accountLabel: text('account_label').notNull().default(''),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  expiresAt: ts('expires_at'),
  scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
  status: text('status').$type<'ok' | 'needs_reauth' | 'revoked'>().notNull().default('ok'),
  toolsCache: jsonb('tools_cache').$type<ToolsCache>(),
  toolsFetchedAt: ts('tools_fetched_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** Kết nối dùng chung của công ty: chỉ quản trị đặt, chỉ trên nguồn của công ty. */
  shared: boolean('shared').notNull().default(false),
  /** Quyền khi bot dùng như kết nối dùng chung của công ty. */
  permissions: text('permissions').array().$type<Perm[]>().notNull().default(sql`'{read}'::text[]`),
  /** Phạm vi kết nối dùng chung: toàn công ty; hoặc connection_space / connection_department. */
  connectionAll: boolean('connection_all').notNull().default(false),
  disabledAt: ts('disabled_at'),
  disabledBy: text('disabled_by'),
}, (t) => [
  uniqueIndex('connection_connector_user_uidx').on(t.connectorId, t.userId),
  check('connection_status_chk', sql`${t.status} in ('ok','needs_reauth','revoked')`),
  check('connection_permissions_chk', sql`${t.permissions} <@ array['read','write','send']::text[] and cardinality(${t.permissions}) > 0`),
])

/** Kết nối dùng chung gắn cho bot: thắng kết nối của người của lượt. */
export const botConnection = pgTable('bot_connection', {
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  connectorId: text('connector_id').notNull().references(() => connector.id, { onDelete: 'cascade' }),
  connectionId: text('connection_id').notNull().references(() => connection.id, { onDelete: 'cascade' }),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('bot_connection_bot_connector_uidx').on(t.botId, t.connectorId)])

/** State OAuth dùng một lần; chỉ systemDb đọc ghi (không cấp cho aris_app). code_verifier là ciphertext v1. */
export const oauthState = pgTable('oauth_state', {
  state: text('state').primaryKey(),
  orgId: orgId(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  connectorId: text('connector_id').notNull().references(() => connector.id, { onDelete: 'cascade' }),
  codeVerifier: text('code_verifier').notNull(),
  redirectAfter: text('redirect_after'),
  expiresAt: ts('expires_at').notNull(),
})

export type Perm = 'read' | 'write' | 'send'

/** Data key của công ty (32 byte) bọc bằng ARIS_MASTER_KEY, AAD org_key:<orgId>. Chỉ hệ thống đọc (aris_org_key). */
export const orgKey = pgTable('org_key', {
  orgId: text('org_id').primaryKey().references(() => organization.id, { onDelete: 'cascade' }),
  wrappedKey: text('wrapped_key').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

/** Phòng ban; tên không trùng (không phân biệt hoa thường) trong công ty. */
export const department = pgTable('department', {
  id: id(), orgId: orgId(), name: text('name').notNull(), createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('department_name_uidx').on(t.orgId, sql`lower(${t.name})`)])

/** Một người thuộc nhiều phòng ban. */
export const memberDepartment = pgTable('member_department', {
  orgId: orgId(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  departmentId: text('department_id').notNull().references(() => department.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.userId, t.departmentId] }), index('member_department_department_idx').on(t.departmentId)])

/** Phòng ban được tích của skill công ty. */
export const skillDepartment = pgTable('skill_department', {
  skillId: text('skill_id').notNull().references(() => skill.id, { onDelete: 'cascade' }),
  departmentId: text('department_id').notNull().references(() => department.id, { onDelete: 'cascade' }),
  orgId: orgId(),
}, (t) => [primaryKey({ columns: [t.skillId, t.departmentId] })])

/** Đề xuất đưa skill cá nhân lên công ty; mỗi skill tối đa một đề xuất đang chờ. */
export const skillPromotionRequest = pgTable('skill_promotion_request', {
  id: id(), orgId: orgId(),
  skillId: text('skill_id').notNull().references(() => skill.id, { onDelete: 'cascade' }),
  requestedBy: text('requested_by').notNull().references(() => user.id, { onDelete: 'cascade' }),
  status: text('status').$type<'pending' | 'approved' | 'rejected'>().notNull().default('pending'),
  reason: text('reason'),
  decidedBy: text('decided_by'),
  decidedAt: ts('decided_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('skill_promotion_pending_uidx').on(t.skillId).where(sql`${t.status} = 'pending'`),
  check('skill_promotion_status_chk', sql`${t.status} in ('pending','approved','rejected')`),
])

/** Space được tích của kết nối dùng chung. */
export const connectionSpace = pgTable('connection_space', {
  connectionId: text('connection_id').notNull().references(() => connection.id, { onDelete: 'cascade' }),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  orgId: orgId(),
}, (t) => [primaryKey({ columns: [t.connectionId, t.spaceId] })])

/** Phòng ban được tích của kết nối dùng chung. */
export const connectionDepartment = pgTable('connection_department', {
  connectionId: text('connection_id').notNull().references(() => connection.id, { onDelete: 'cascade' }),
  departmentId: text('department_id').notNull().references(() => department.id, { onDelete: 'cascade' }),
  orgId: orgId(),
}, (t) => [primaryKey({ columns: [t.connectionId, t.departmentId] })])

/** Chính sách từng app của công ty. app_key: kind (Gmail/Lịch), composio:<app>, mcp:<connector_id>. */
export const orgAppPolicy = pgTable('org_app_policy', {
  orgId: orgId(),
  appKey: text('app_key').notNull(),
  blocked: boolean('blocked').notNull().default(false),
  companyOnly: boolean('company_only').notNull().default(false),
  noMemberConnect: boolean('no_member_connect').notNull().default(false),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.orgId, t.appKey] })])

/** Nhật ký quản trị: mỗi thao tác ghi trong /admin một dòng, cùng giao dịch. detail không chứa khoá, token, thân skill. */
export const auditEvent = pgTable('audit_event', {
  id: id(), orgId: orgId(),
  actorUserId: text('actor_user_id').notNull(),
  action: text('action').notNull(),
  targetKind: text('target_kind').notNull(),
  targetId: text('target_id').notNull(),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('audit_event_org_time_idx').on(t.orgId, t.createdAt)])

export type PluginTaken =
  | { type: 'skill'; path: string; name: string; description: string; hash: string; renamedFrom?: string }
  | { type: 'mcp'; path: string; name: string; url: string; transport: 'http' | 'sse' }
/** Phần lấy và phần bỏ qua của một bản cài; không chứa thân skill. */
export interface PluginManifest { description: string; taken: PluginTaken[]; skipped: Array<{ path: string; reason: string }> }

/** Bản cài plugin từ GitHub, ghim commit. owner_user_id null: của công ty (kèm phạm vi). Không chạy mã nào của plugin. */
export const pluginInstall = pgTable('plugin_install', {
  id: id(), orgId: orgId(),
  ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'cascade' }),
  repoUrl: text('repo_url').notNull(),
  /** Nhánh/tag người chọn (hoặc nhánh mặc định). */
  ref: text('ref').notNull(),
  subdir: text('subdir').notNull().default(''),
  commitSha: text('commit_sha').notNull(),
  name: text('name').notNull(),
  version: text('version').notNull().default(''),
  manifest: jsonb('manifest').$type<PluginManifest>().notNull(),
  scope: jsonb('scope').$type<OrgScopeJson>(),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
}, (t) => [index('plugin_install_org_idx').on(t.orgId), check('plugin_install_sha_chk', sql`${t.commitSha} ~ '^[0-9a-f]{40}$'`)])

/** Đề xuất đưa plugin hay nguồn (API, MCP) cá nhân lên công ty; mỗi đồ tối đa một đề xuất đang chờ. */
export const installPromotionRequest = pgTable('install_promotion_request', {
  id: id(), orgId: orgId(),
  targetKind: text('target_kind').$type<'plugin' | 'connector'>().notNull(),
  targetId: text('target_id').notNull(),
  requestedBy: text('requested_by').notNull().references(() => user.id, { onDelete: 'cascade' }),
  status: text('status').$type<'pending' | 'approved' | 'rejected'>().notNull().default('pending'),
  reason: text('reason'),
  decidedBy: text('decided_by'),
  decidedAt: ts('decided_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('install_promotion_pending_uidx').on(t.targetKind, t.targetId).where(sql`${t.status} = 'pending'`),
  check('install_promotion_status_chk', sql`${t.status} in ('pending','approved','rejected')`),
  check('install_promotion_kind_chk', sql`${t.targetKind} in ('plugin','connector')`),
])

/** Chính sách cài đặt của công ty (một dòng mỗi công ty; không có dòng là mặc định). */
export const orgPolicy = pgTable('org_policy', {
  orgId: text('org_id').primaryKey().references(() => organization.id, { onDelete: 'cascade' }),
  /** NC6: '<credentialId>/<model>' embedding cho Kho; null là chỉ tìm toàn văn. */
  kbEmbedding: text('kb_embedding'),
  /** NC6d: xếp hạng lại kết quả tìm Kho bằng Model phụ. */
  kbRerank: boolean('kb_rerank').notNull().default(false),
  /** Nhân sự tự cài plugin và thêm nguồn API. */
  memberInstall: boolean('member_install').notNull().default(true),
  /** NC15b: đơn vị tiền hiển thị và nhập trần. */
  currency: text('currency').$type<'USD' | 'VND'>().notNull().default('USD'),
  vndPerUsd: numeric('vnd_per_usd', { precision: 10, scale: 2 }),
  budgetNudgeDismissed: boolean('budget_nudge_dismissed').notNull().default(false),
  /** Tên miền hoặc CIDR nội bộ được phép gọi; địa chỉ của aris luôn chặn. */
  internalAllow: text('internal_allow').array().notNull().default(sql`'{}'::text[]`),
  /** Bot tự nhớ cho cả công ty (GĐ 5F). */
  memoryReview: boolean('memory_review').notNull().default(true),
  /** Model phụ cho lượt rà memory: `<credentialId>/<model>` của khoá công ty; null là theo chuỗi model của bot. */
  helperModel: text('helper_model'),
  /** Giọng mặc định của bot (GĐ 6B): khoá công ty và mã giọng. */
  voiceCredentialId: text('voice_credential_id').references((): AnyPgColumn => voiceCredential.id, { onDelete: 'set null' }),
  voiceId: text('voice_id'),
  /** Khoá nhận giọng mặc định của công ty. */
  sttCredentialId: text('stt_credential_id').references((): AnyPgColumn => voiceCredential.id, { onDelete: 'set null' }),
  /** Cho thành viên thêm khoá giọng riêng. */
  memberVoiceKeys: boolean('member_voice_keys').notNull().default(true),
  /** NC15a: múi giờ của công ty (tháng ngân sách, giờ email tóm tắt). */
  timezone: text('timezone').notNull().default('Asia/Ho_Chi_Minh'),
  /** NC15a: giờ gửi email tóm tắt thông báo (0–23, theo timezone). */
  digestHour: integer('digest_hour').notNull().default(8),
  /** NC21a: bật trợ lý chủ động (đề xuất đêm, báo cáo ngày) cho công ty. */
  proactiveEnabled: boolean('proactive_enabled').notNull().default(false),
  /** NC21a: model kiểm đề xuất `<credentialId>/<model>`; null là dùng helper_model với ngữ cảnh mới. */
  proactiveVerifierModel: text('proactive_verifier_model'),
  /** NC23a: gợi ý hành động sau câu trả lời. */
  chatSuggest: boolean('chat_suggest').notNull().default(true),
  /** NC23a: cho nhân sự tạo link chia sẻ hội thoại. */
  chatShare: boolean('chat_share').notNull().default(true),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

/** Kênh nhắn tin với người ngoài (GĐ 6D). credential: sealJson(master, ChannelCredential, 'channel:<id>'); aris_app không có quyền đọc cột này. */
export const channel = pgTable('channel', {
  id: id(),
  /** NC20: scope Slack đã cấp (header x-oauth-scopes của auth.test); null = chưa biết. */
  grantedScopes: text('granted_scopes').array(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  /** Người nối kênh: người duy nhất sửa cài đặt, thêm người trực. */
  ownerId: text('owner_id').notNull().references(() => user.id),
  /** 'telegram' | 'zalo_personal' | 'zalo_bot' | 'slack' | 'lark' | 'messenger' | 'instagram' | 'zalo_oa' | 'web_widget' | 'email'. */
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  defaultBotId: text('default_bot_id').references(() => bot.id, { onDelete: 'set null' }),
  /** Mặc định khi nối: Telegram true, Zalo cá nhân false. */
  autoReplyStrangers: boolean('auto_reply_strangers').notNull(),
  docsOnly: boolean('docs_only').notNull().default(false),
  approveBeforeSend: boolean('approve_before_send').notNull().default(false),
  handoffPhrases: text('handoff_phrases').array().notNull().default(sql`'{"gặp nhân viên","người thật","khiếu nại","hoàn tiền"}'::text[]`),
  limitPerHour: integer('limit_per_hour').notNull().default(20),
  limitPerDay: integer('limit_per_day').notNull().default(100),
  /** "Chi phí" đo bằng token vào + ra mỗi ngày (aris chưa có bảng giá mô hình). */
  tokenCapDay: integer('token_cap_day').notNull().default(200000),
  /** NC4: giờ làm việc theo múi giờ người nối kênh ('HH:MM'); cả hai null = cả ngày. Kênh cũ giữ null. */
  hoursFrom: text('hours_from'),
  hoursTo: text('hours_to'),
  /** 'reply' (bot vẫn trả lời) | 'rest' (bot nghỉ ngoài giờ). */
  afterHours: text('after_hours').notNull().default('reply'),
  afterHoursText: text('after_hours_text'),
  remindMin: integer('remind_min').notNull().default(15),
  yieldMin: integer('yield_min').notNull().default(10),
  batchSec: integer('batch_sec').notNull().default(5),
  voiceListen: boolean('voice_listen').notNull().default(true),
  credential: text('credential').notNull(),
  /** Username bot Telegram (@ten_bot) / uid tài khoản Zalo cá nhân (chống nối trùng, đối chiếu khi quét lại). */
  externalRef: text('external_ref'),
  /** Chữ hiển thị cạnh loại kênh: số Zalo che giữa "0912 *** 456". Không bao giờ lưu số đầy đủ. Telegram: null. */
  externalLabel: text('external_label'),
  /** Người nhắn là: guest (khách, như 6D) | member (thành viên công ty, chỉ Slack/Lark; GĐ 6E1). */
  audience: text('audience').notNull().default('guest'),
  /** Zalo OA (GĐ 6E2): hạn mã làm mới, đặt lúc nối/nối lại (+90 ngày). Còn ≤ 7 ngày thì email "Nối lại Zalo OA". */
  refreshExpiresAt: ts('refresh_expires_at'),
  /** Đã gửi email nhắc nối lại Zalo OA lúc nào (một lần mỗi lần nối; nối lại thì về null). */
  refreshNoticedAt: ts('refresh_noticed_at'),
  /** 'connected' | 'disconnected' | 'kicked'. */
  status: text('status').notNull().default('connected'),
  statusDetail: text('status_detail'),
  /** NC8a: khoá công khai của kênh web_widget (24 byte base64url); null với kênh khác. */
  publicKey: text('public_key').unique(),
  /** NC8a: website được nhúng (mẫu origin, xem originPatternOk). Trống: không nơi nào nhúng được. */
  allowedOrigins: text('allowed_origins').array().notNull().default(sql`'{}'::text[]`),
  /** NC8a: cấu hình hiển thị WidgetConfig. */
  widget: jsonb('widget').$type<WidgetConfig>(),
  /** NC4 Email: chữ ký thêm cuối thư trả lời (kênh email); null = không ký. */
  signature: text('signature'),
  /** NC4 Email: các địa chỉ khác cùng hộp thư (alias) để nhận ra thư gửi tới/đi từ chính mình. */
  mailAliases: text('mail_aliases').array().notNull().default(sql`'{}'::text[]`),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  check('channel_kind_chk', sql`${t.kind} in ('telegram','zalo_personal','zalo_bot','slack','lark','messenger','instagram','zalo_oa','web_widget','email')`),
  check('channel_widget_chk', sql`(${t.kind} = 'web_widget') = (${t.publicKey} is not null)`),
  check('channel_audience_chk', sql`${t.audience} = 'guest' or (${t.audience} = 'member' and ${t.kind} in ('slack','lark','telegram','zalo_bot','zalo_personal'))`),
  check('channel_status_chk', sql`${t.status} in ('connected','disconnected','kicked')`),
  check('channel_care_chk', sql`${t.afterHours} in ('reply','rest') and ${t.remindMin} between 0 and 240 and ${t.yieldMin} between 1 and 120 and ${t.batchSec} between 0 and 30
    and (${t.hoursFrom} is null or ${t.hoursFrom} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and (${t.hoursTo} is null or ${t.hoursTo} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')`),
  /** Kênh nối bằng đăng nhập luôn có mã Page/IG/OA: unique index coi NULL khác nhau nên NULL lách được chống nối trùng. */
  check('channel_ref_chk', sql`${t.kind} not in ('messenger','instagram','zalo_oa') or ${t.externalRef} is not null`),
  uniqueIndex('channel_ref_uidx').on(t.kind, t.externalRef),
  /** Một số Zalo chỉ nối được một lần trong toàn aris (hai nơi cùng giữ một tài khoản sẽ đá nhau). */
  uniqueIndex('channel_zalo_ref_uidx').on(t.kind, t.externalRef).where(sql`${t.kind} = 'zalo_personal'`),
  index('channel_space_idx').on(t.spaceId),
])

/** Người trực của kênh (ngoài người nối). */
export const channelMember = pgTable('channel_member', {
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  addedBy: text('added_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.channelId, t.userId] })])

/** Người ngoài nhắn tới kênh (cả thành viên nhóm). state: 'new' | 'allowed' | 'blocked'. */
export const channelContact = pgTable('channel_contact', {
  id: id(),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  externalId: text('external_id').notNull(),
  displayName: text('display_name').notNull(),
  state: text('state').notNull().default('new'),
  firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  /** Chế độ Thành viên: lần cuối trả câu từ chối người không khớp email; tối đa một lần mỗi giờ. */
  refusedAt: ts('refused_at'),
  /** GĐ 6E2: giờ tin cuối của khách (mốc thời hạn trả lời Messenger/Instagram/Zalo OA). */
  lastInboundAt: ts('last_inbound_at'),
  /** GĐ 6E2: số tin OA đã gửi từ tin cuối của khách (Zalo OA: 8 tin miễn phí); về 0 khi khách nhắn. */
  freeSent: integer('free_sent').notNull().default(0),
  /** GĐ 6E2: ảnh đại diện khách tải về kho tệp (thư mục guest-uploads); địa chỉ của Meta/Zalo hết hạn nên không lưu URL. */
  avatarFileId: text('avatar_file_id').references(() => file.id, { onDelete: 'set null' }),
  /** GĐ 6E2: lần cuối lấy tên/ảnh từ nền tảng (làm mới sau 7 ngày). */
  profileAt: ts('profile_at'),
  /** GĐ 6E3: người gửi tự động — 'platform' (nền tảng báo là bot) | 'manual' (người trực đánh dấu) | null. */
  automated: text('automated'),
  /** NC8a: thông tin khách để lại trên widget (tên, email, điện thoại). */
  contactInfo: jsonb('contact_info').$type<ContactInfo>(),
  /** NC8a: trang khách đang xem lần nhắn gần nhất. */
  lastPage: text('last_page'),
}, (t) => [
  uniqueIndex('channel_contact_ext_uidx').on(t.channelId, t.externalId),
  check('channel_contact_state_chk', sql`${t.state} in ('new','allowed','blocked')`),
  check('channel_contact_automated_chk', sql`${t.automated} is null or ${t.automated} in ('platform','manual')`),
])

/**
 * GĐ 6E3: phòng nhóm — một nhóm của nền tảng có nhiều bot aris (mỗi bot một kênh). Hội thoại nhóm của các kênh (channel_thread.room_id) trỏ về một phòng.
 * instructions: seal(khoá space, chữ, 'channel_room:<id>'). digest_due_at, digest_fails, pass_count, aris_thread_id: chỉ apps/channels ghi.
 * owner_id, owner_accepted_at, aris_thread_id: chỉ nhóm Thành viên (chủ phòng, đã nhận chưa, thread phòng kind 'room' của chủ phòng với bot chính — API ghi qua systemDb).
 */
export const channelRoom = pgTable('channel_room', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  /** = channel.kind của các kênh trong phòng. */
  platform: text('platform').notNull(),
  /** Mã nhóm của nền tảng; Slack `<team>:<channel>`. */
  externalId: text('external_id').notNull(),
  audience: text('audience').notNull(),
  title: text('title').notNull(),
  primaryChannelId: text('primary_channel_id').references((): AnyPgColumn => channel.id, { onDelete: 'set null' }),
  listen: text('listen').notNull().default('mention'),
  instructions: text('instructions'),
  autoPolicy: text('auto_policy').notNull().default('ignore'),
  digestHours: integer('digest_hours').notNull().default(6),
  digestDueAt: ts('digest_due_at'),
  digestFails: integer('digest_fails').notNull().default(0),
  ownerId: text('owner_id').references(() => user.id, { onDelete: 'set null' }),
  /** Chủ phòng đã tự bấm Nhận (null = chưa nhận: không chạy lượt phòng, không bật được "Mọi tin"). Đổi chủ phòng → null, trừ khi người nối chọn chính mình. */
  ownerAcceptedAt: ts('owner_accepted_at'),
  arisThreadId: text('aris_thread_id').references((): AnyPgColumn => thread.id, { onDelete: 'set null' }),
  passCount: integer('pass_count').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('channel_room_ext_uidx').on(t.orgId, t.platform, t.externalId),
  index('channel_room_digest_idx').on(t.digestDueAt).where(sql`${t.digestDueAt} is not null`),
  check('channel_room_platform_chk', sql`${t.platform} in ('telegram','zalo_personal','slack','lark')`),
  check('channel_room_audience_chk', sql`${t.audience} = 'guest' or (${t.audience} = 'member' and ${t.platform} in ('slack','lark'))`),
  check('channel_room_listen_chk', sql`${t.listen} in ('mention','all')`),
  check('channel_room_policy_chk', sql`${t.autoPolicy} in ('ignore','digest','always','human')`),
  check('channel_room_digest_chk', sql`${t.digestHours} in (1,3,6,12,24) and ${t.digestFails} >= 0 and ${t.passCount} >= 0`),
  check('channel_room_owner_chk', sql`${t.ownerId} is null or ${t.audience} = 'member'`),
  check('channel_room_accepted_chk', sql`${t.ownerAcceptedAt} is null or ${t.ownerId} is not null`),
])

/**
 * Hội thoại với một khách (direct) hoặc một nhóm (group). state: 'bot' | 'human' | 'limited' | 'pending_group' | 'needs_human'.
 * aris_thread_id: thread kind 'channel' runtime dùng cho run và phiên khách (tạo ở lượt đầu, đổi bot thì tạo thread mới).
 * turn_due_at: hẹn chạy lượt khách (gom tin 5 giây); turn_started_at: lượt đang chạy (khoá mềm giữa các tiến trình).
 */
export const channelThread = pgTable('channel_thread', {
  id: id(),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  externalId: text('external_id').notNull(),
  title: text('title'),
  contactId: text('contact_id').references(() => channelContact.id, { onDelete: 'set null' }),
  botId: text('bot_id').references(() => bot.id, { onDelete: 'set null' }),
  assigneeId: text('assignee_id').references(() => user.id, { onDelete: 'set null' }),
  state: text('state').notNull().default('bot'),
  humanUntil: ts('human_until'),
  /** 'YYYY-MM-DD' theo múi giờ của người nối: ngày được "Cho tiếp hôm nay". */
  limitOverrideDay: text('limit_override_day'),
  arisThreadId: text('aris_thread_id').references(() => thread.id, { onDelete: 'set null' }),
  turnDueAt: ts('turn_due_at'),
  turnStartedAt: ts('turn_started_at'),
  /** Lần cuối gửi email báo về hội thoại này (gom tối đa một email mỗi 15 phút). */
  notifiedAt: ts('notified_at'),
  /** NC4: ngày (YYYY-MM-DD theo múi giờ người nối) đã gửi câu "ngoài giờ" (chế độ bot nghỉ): một lần mỗi ngày mỗi hội thoại. */
  afterHoursDay: text('after_hours_day'),
  /** NC4: người trực đang soạn tin trong hộp thư aris: bot không nhận lượt tới lúc này. */
  staffTypingUntil: ts('staff_typing_until'),
  /** NC4: tin chưa đọc đầu tiên của loạt đang gom (trần gom 30 giây). */
  turnFirstAt: ts('turn_first_at'),
  lastMessageAt: ts('last_message_at'),
  /** GĐ 6E3: phòng của hội thoại nhóm (null với hội thoại riêng và nhóm không ghép phòng). */
  roomId: text('room_id').references((): AnyPgColumn => channelRoom.id, { onDelete: 'set null' }),
  /** GĐ 6E3: lúc hội thoại vào phòng (joinRoom đặt, leaveRoom xoá): thứ tự bot của phòng, bot thay bot chính. Chỉ systemDb ghi. */
  roomJoinedAt: ts('room_joined_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('channel_thread_ext_uidx').on(t.channelId, t.externalId),
  index('channel_thread_due_idx').on(t.turnDueAt).where(sql`${t.turnDueAt} is not null`),
  index('channel_thread_room_idx').on(t.roomId).where(sql`${t.roomId} is not null`),
  check('channel_thread_kind_chk', sql`${t.kind} in ('direct','group')`),
  check('channel_thread_state_chk', sql`${t.state} in ('bot','human','limited','pending_group','needs_human')`),
])

/** Tin trong hội thoại kênh. text: seal(khoá space của kênh, chữ, 'channel_message:<id>'); tin chỉ có tệp thì text null. */
export const channelMessage = pgTable('channel_message', {
  id: id(),
  /** NC20: lượt sinh ra tin bot này (tin out của bot); null với tin cũ và tin không do lượt sinh. */
  runId: text('run_id'),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => channelThread.id, { onDelete: 'cascade' }),
  /** 'in' | 'out'. */
  direction: text('direction').notNull(),
  /** 'contact' | 'bot' | 'staff'. */
  sender: text('sender').notNull(),
  contactId: text('contact_id').references(() => channelContact.id, { onDelete: 'set null' }),
  staffId: text('staff_id').references(() => user.id, { onDelete: 'set null' }),
  text: text('text'),
  fileId: text('file_id').references(() => file.id, { onDelete: 'set null' }),
  externalId: text('external_id'),
  draft: boolean('draft').notNull().default(false),
  mentionsBot: boolean('mentions_bot').notNull().default(false),
  seenByBot: boolean('seen_by_bot').notNull().default(false),
  /** Thẻ gửi ra Slack/Lark ở chế độ Thành viên: JSON `MemberCard`, mã hoá bằng khoá space (AAD như text). */
  card: text('card'),
  /** Tin này sửa tin đã gửi (thẻ đã xử lý): id channel_message gốc; outbox gọi update theo external_id của tin gốc. */
  replacesId: text('replaces_id').references((): AnyPgColumn => channelMessage.id, { onDelete: 'set null' }),
  /** GĐ 6E2: người trực đã bấm xác nhận "Tin này Zalo tính phí"; hàng đợi chỉ gửi tin ngoài khoảng miễn phí khi cờ này bật. */
  paidOk: boolean('paid_ok').notNull().default(false),
  /** NC4: tin thoại — 'pending' | 'done' | 'failed' (null: không phải tin thoại). transcript mã hoá như text. */
  voiceState: text('voice_state'),
  voiceSec: integer('voice_sec'),
  transcript: text('transcript'),
  /** GĐ 6E3: tin của phòng (mọi tài khoản bot trong nhóm); chống trùng theo (room_id, external_msg_id). */
  roomId: text('room_id').references((): AnyPgColumn => channelRoom.id, { onDelete: 'set null' }),
  /** Mã tin của nền tảng (giống nhau giữa các bot trong cùng nhóm). */
  externalMsgId: text('external_msg_id'),
  /** Bot (kênh) được chọn trả lời tin này; null: chỉ là ngữ cảnh. Tin bot chuyển lượt: kênh của bot nhận lượt. */
  targetChannelId: text('target_channel_id').references((): AnyPgColumn => channel.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('channel_message_run_idx').on(t.runId).where(sql`${t.runId} is not null`),
  uniqueIndex('channel_message_in_uidx').on(t.threadId, t.externalId).where(sql`${t.direction} = 'in' and ${t.externalId} is not null`),
  index('channel_message_thread_idx').on(t.threadId, t.createdAt),
  uniqueIndex('channel_message_room_uidx').on(t.roomId, t.externalMsgId).where(sql`${t.roomId} is not null and ${t.externalMsgId} is not null`),
  index('channel_message_room_idx').on(t.roomId, t.createdAt).where(sql`${t.roomId} is not null`),
  check('channel_message_voice_chk', sql`${t.voiceState} is null or ${t.voiceState} in ('pending','done','failed')`),
])

/** Hàng đợi gửi ra kênh. state: 'queued' | 'sent' | 'failed'. */
export const channelOutbox = pgTable('channel_outbox', {
  id: id(),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  messageId: text('message_id').notNull().references(() => channelMessage.id, { onDelete: 'cascade' }),
  attempts: integer('attempts').notNull().default(0),
  nextAt: ts('next_at').notNull().defaultNow(),
  lastError: text('last_error'),
  state: text('state').notNull().default('queued'),
  /** NC5: số phần của tin nhiều phần đã gửi xong ở các lần thử trước; thử lại gửi tiếp từ phần này. */
  partsSent: integer('parts_sent').notNull().default(0),
  /** Mã tin nền tảng của các phần đã gửi, cách bằng dấu cách (để echo/lấy bù nhận ra đủ mọi phần). */
  partsIds: text('parts_ids'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('channel_outbox_msg_uidx').on(t.messageId), index('channel_outbox_due_idx').on(t.state, t.nextAt)])

/** NC4: mỗi lần chuyển người một dòng (lịch sử); tối đa một dòng mở (closed_at null) mỗi hội thoại. summary/suggested_reply mã hoá bằng khoá space (AAD như text tin). */
export const channelHandoff = pgTable('channel_handoff', {
  id: id(),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => channelThread.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull(),
  /** 'bot' | 'system'. */
  source: text('source').notNull(),
  summary: text('summary'),
  suggestedReply: text('suggested_reply'),
  /** 'ready' | 'pending' (đang tóm tắt) | 'none'. */
  briefState: text('brief_state').notNull().default('none'),
  createdAt: ts('created_at').notNull().defaultNow(),
  remindedAt: ts('reminded_at'),
  remindStage: integer('remind_stage').notNull().default(0),
  answeredAt: ts('answered_at'),
  answeredBy: text('answered_by').references(() => user.id, { onDelete: 'set null' }),
  closedAt: ts('closed_at'),
}, (t) => [
  uniqueIndex('channel_handoff_open_uidx').on(t.threadId).where(sql`${t.closedAt} is null`),
  index('channel_handoff_remind_idx').on(t.createdAt).where(sql`${t.closedAt} is null and ${t.answeredAt} is null`),
  check('channel_handoff_chk', sql`${t.source} in ('bot','system') and ${t.briefState} in ('ready','pending','none')
    and ${t.reason} in ('buying','angry','cant_do','sensitive','unknown','asked','keyword','error','stale','window','left','room_cap','after_hours','budget','cc_only','no_reply','mail_cap')`),
])

/** NC4 Email: phần thư của một channel_message (một hàng mỗi thư, kể cả thư gửi đi). subject/fullText mã hoá bằng khoá space (AAD 'channel_mail:<messageId>'). folder: 'inbox' | 'sent' | 'outbox'. */
export const channelMail = pgTable('channel_mail', {
  messageId: text('message_id').primaryKey().references(() => channelMessage.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => channelThread.id, { onDelete: 'cascade' }),
  /** Message-ID theo RFC 5322 (gồm cả dấu < >). */
  rfcId: text('rfc_id').notNull(),
  inReplyTo: text('in_reply_to'),
  refs: text('refs').array().notNull().default(sql`'{}'::text[]`),
  subject: text('subject'),
  fullText: text('full_text'),
  replyTo: text('reply_to'),
  fromAddr: text('from_addr').notNull(),
  toAddrs: text('to_addrs').array().notNull().default(sql`'{}'::text[]`),
  ccAddrs: text('cc_addrs').array().notNull().default(sql`'{}'::text[]`),
  /** Địa chỉ của kênh chỉ nằm ở Cc (không ở To): chỉ đọc, chuyển người. */
  ccOnly: boolean('cc_only').notNull().default(false),
  folder: text('folder').notNull(),
  /** Ngày trong header Date của thư. */
  sentAt: ts('sent_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('channel_mail_rfc_uidx').on(t.channelId, t.rfcId),
  index('channel_mail_thread_idx').on(t.threadId, t.createdAt),
  check('channel_mail_folder_chk', sql`${t.folder} in ('inbox','sent','outbox')`),
])

/** NC4 Email: con trỏ IMAP mỗi (kênh, thư mục). folder là tên logic 'inbox' | 'sent', không phải đường dẫn IMAP. Chỉ apps/channels (systemDb) đọc ghi. */
export const channelMailCursor = pgTable('channel_mail_cursor', {
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  folder: text('folder').notNull(),
  uidvalidity: bigint('uidvalidity', { mode: 'number' }).notNull(),
  lastUid: bigint('last_uid', { mode: 'number' }).notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.channelId, t.folder] }), check('channel_mail_cursor_folder_chk', sql`${t.folder} in ('inbox','sent')`)])

/** NC4: tính năng bật/tắt theo công ty. Không có dòng = theo defaultEnabled trong @aris/contracts (FEATURES). */
export const orgFeature = pgTable('org_feature', {
  orgId: text('org_id').notNull().references(() => organization.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  enabled: boolean('enabled').notNull(),
  config: jsonb('config').notNull().default(sql`'{}'::jsonb`),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.orgId, t.key] })])

/** Lớp Module: ghi đè module theo bot. Không có dòng = theo botDefault trong @aris/contracts (MODULES). Chỉ systemDb ghi. */
export const botModule = pgTable('bot_module', {
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  moduleKey: text('module_key').notNull(),
  enabled: boolean('enabled').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.botId, t.moduleKey] })])

/** Đếm giới hạn theo giờ: riêng theo khách (contact_id), nhóm theo hội thoại (contact_id = ''). Chuỗi rỗng thay null để khoá duy nhất đơn giản. */
export const channelUsage = pgTable('channel_usage', {
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => channelThread.id, { onDelete: 'cascade' }),
  contactId: text('contact_id').notNull().default(''),
  hour: ts('hour').notNull(),
  messages: integer('messages').notNull().default(0),
  tokens: integer('tokens').notNull().default(0),
}, (t) => [uniqueIndex('channel_usage_uidx').on(t.threadId, t.contactId, t.hour), index('channel_usage_contact_idx').on(t.contactId, t.hour)])

/** GĐ 6E1: tài khoản Slack/Lark đã khớp email với thành viên aris (chế độ Thành viên). Ghi: apps/channels (systemDb). */
export const channelMemberLink = pgTable('channel_member_link', {
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  externalUserId: text('external_user_id').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  email: text('email').notNull(),
  linkedAt: ts('linked_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.channelId, t.externalUserId] }), index('channel_member_link_user_idx').on(t.userId), uniqueIndex('channel_member_link_user_uidx').on(t.channelId, t.userId)])

/** GĐ 6E1: link tệp tạm cho Zalo Bot (nền tảng chỉ nhận ảnh/giọng nói bằng URL công khai). Chỉ lưu băm của token. */
export const channelFileLink = pgTable('channel_file_link', {
  tokenHash: text('token_hash').primaryKey(),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  fileId: text('file_id').notNull().references(() => file.id, { onDelete: 'cascade' }),
  expiresAt: ts('expires_at').notNull(),
  uses: integer('uses').notNull().default(0),
  /** Trần lượt tải: 3 cho ảnh/âm thanh (link sống 10 phút), 10 cho tệp khác gửi bằng chữ kèm link (sống 24 giờ). */
  maxUses: integer('max_uses').notNull().default(3),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('channel_file_link_exp_idx').on(t.expiresAt),
  check('channel_file_link_uses_chk', sql`${t.maxUses} in (3, 10) and ${t.uses} >= 0 and ${t.uses} <= ${t.maxUses}`),
  check('channel_file_link_exp_chk', sql`${t.expiresAt} > ${t.createdAt}`),
])

/** GĐ 6E1: lượt aris chạy từ tin Slack/Lark (chế độ Thành viên): đẩy trả lời về đúng hội thoại; `after_seq` là con trỏ sự kiện đã đẩy. */
export const channelMemberRun = pgTable('channel_member_run', {
  runId: text('run_id').primaryKey().references(() => run.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  channelThreadId: text('channel_thread_id').notNull().references(() => channelThread.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  externalUserId: text('external_user_id').notNull(),
  arisThreadId: text('aris_thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  afterSeq: bigint('after_seq', { mode: 'number' }).notNull(),
  doneAt: ts('done_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('channel_member_run_open_idx').on(t.arisThreadId).where(sql`${t.doneAt} is null`)])

/**
 * GĐ 6E2: lượt nối bằng đăng nhập (Meta, Zalo). Chỉ apps/channels đọc ghi (RLS chặn aris_app).
 * state: chỉ lưu sha256. code_verifier (Zalo PKCE) và pages (danh sách Page kèm token Page sau callback Meta) mã hoá bằng khoá chủ.
 * Sống 10 phút, dùng một lần (used_at); xoá khi nối xong hoặc lượt sau của cùng người dọn.
 */
export const channelOAuth = pgTable('channel_oauth', {
  id: id(),
  stateHash: text('state_hash').notNull(),
  provider: text('provider').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  /** Kênh mới: bot mặc định. Nối lại: null. */
  botId: text('bot_id').references(() => bot.id, { onDelete: 'cascade' }),
  /** Nối lại kênh đã có (cùng Page/OA). */
  channelId: text('channel_id').references(() => channel.id, { onDelete: 'cascade' }),
  codeVerifier: text('code_verifier'),
  pages: text('pages'),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('channel_oauth_state_uidx').on(t.stateHash),
  index('channel_oauth_exp_idx').on(t.expiresAt),
  check('channel_oauth_provider_chk', sql`${t.provider} in ('meta','zalo')`),
])

/** Mỗi người trực đã đọc hội thoại tới lúc nào (đếm chưa đọc). */
export const channelRead = pgTable('channel_read', {
  threadId: text('thread_id').notNull().references(() => channelThread.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  readAt: ts('read_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.threadId, t.userId] })])

/** NC15a: một thông báo cho một người. Hệ thống ghi (systemDb); người nhận đọc và đánh dấu đã đọc. */
export const notification = pgTable('notification', {
  id: id(),
  orgId: orgId(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  /** Mã loại trong NOTIFICATION_TYPES, vd 'budget.exceeded'. */
  type: text('type').notNull(),
  /** 'info' | 'warning' | 'critical', chép từ loại lúc tạo. */
  severity: text('severity').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  link: text('link'),
  actions: jsonb('actions').$type<Array<{ id: string; label: string; link?: string }>>().notNull().default(sql`'[]'::jsonb`),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  dedupeKey: text('dedupe_key').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  readAt: ts('read_at'),
  resolvedAt: ts('resolved_at'),
}, (t) => [
  uniqueIndex('notification_dedupe_uidx').on(t.orgId, t.userId, t.dedupeKey),
  index('notification_user_time_idx').on(t.userId, t.createdAt),
  index('notification_open_critical_idx').on(t.userId).where(sql`${t.resolvedAt} is null and ${t.severity} = 'critical'`),
])

/** NC15a: hàng đợi gửi, mỗi kênh một dòng. Chỉ hệ thống đọc/ghi. */
export const notificationDelivery = pgTable('notification_delivery', {
  id: id(),
  orgId: orgId(),
  notificationId: text('notification_id').notNull().references(() => notification.id, { onDelete: 'cascade' }),
  /** 'in_app' | 'email' (sau này 'zalo', 'telegram'...). */
  channel: text('channel').notNull(),
  /** 'pending' | 'sent' | 'skipped' | 'failed' */
  state: text('state').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  nextAt: ts('next_at').notNull().defaultNow(),
  /** true: chờ gom vào email tóm tắt. */
  digest: boolean('digest').notNull().default(false),
  error: text('error'),
  sentAt: ts('sent_at'),
}, (t) => [
  uniqueIndex('notification_delivery_uidx').on(t.notificationId, t.channel),
  index('notification_delivery_due_idx').on(t.state, t.nextAt),
])

/** NC15a: bật/tắt loại × kênh. user_id null: mặc định của công ty. */
export const notificationPref = pgTable('notification_pref', {
  orgId: orgId(),
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  channel: text('channel').notNull(),
  enabled: boolean('enabled').notNull(),
}, (t) => [uniqueIndex('notification_pref_uidx').on(t.orgId, sql`coalesce(${t.userId}, '')`, t.type, t.channel)])

/** NC15b: giá do công ty sửa hoặc thêm. credential_id null: mọi khoá. */
export const modelPrice = pgTable('model_price', {
  id: id(),
  orgId: orgId(),
  /** Tên đã chuẩn hoá (normalizeModel()[0]). Dòng giọng: mã kind của voice_credential. */
  model: text('model').notNull(),
  credentialId: text('credential_id'),
  input: numeric('input', { precision: 14, scale: 6 }),
  output: numeric('output', { precision: 14, scale: 6 }),
  cacheRead: numeric('cache_read', { precision: 14, scale: 6 }),
  cacheWrite: numeric('cache_write', { precision: 14, scale: 6 }),
  perThousandChars: numeric('per_thousand_chars', { precision: 14, scale: 6 }),
  perMinute: numeric('per_minute', { precision: 14, scale: 6 }),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('model_price_uidx').on(t.orgId, t.model, sql`coalesce(${t.credentialId}, '')`)])

/** NC15b: trần tháng. scope 'org' | 'department' | 'user' | 'user_default' | 'bot'. */
export const budget = pgTable('budget', {
  id: id(),
  orgId: orgId(),
  scope: text('scope').$type<'org' | 'department' | 'user' | 'user_default' | 'bot'>().notNull(),
  scopeId: text('scope_id'),
  monthlyUsd: numeric('monthly_usd', { precision: 14, scale: 6 }),
  unlimited: boolean('unlimited').notNull().default(false),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('budget_uidx').on(t.orgId, t.scope, sql`coalesce(${t.scopeId}, '')`),
  check('budget_amount_chk', sql`(${t.unlimited} and ${t.monthlyUsd} is null and ${t.scope} = 'user') or (not ${t.unlimited} and ${t.monthlyUsd} is not null and ${t.monthlyUsd} > 0)`),
])

/**
 * GĐ 3 đợt 3: phần ngân sách một lời gọi model đang chạy giữ trước, mỗi phạm vi có trần một dòng. Chỉ hệ thống đọc ghi.
 * `runId` không có FK: FK khoá chia sẻ dòng `run` trong lúc giữ khoá ngân sách công ty.
 */
export const budgetHold = pgTable('budget_hold', {
  callId: text('call_id').notNull(),
  orgId: orgId(),
  scope: text('scope').$type<'org' | 'department' | 'user' | 'bot'>().notNull(),
  scopeId: text('scope_id').notNull(),
  runId: text('run_id'),
  month: text('month').notNull(),
  usd: numeric('usd', { precision: 14, scale: 6 }).notNull(),
  expiresAt: ts('expires_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.callId, t.scope, t.scopeId] }),
  index('budget_hold_scope_idx').on(t.orgId, t.scope, t.scopeId, t.expiresAt),
  check('budget_hold_usd_chk', sql`${t.usd} > 0`),
])

/** NC15b: tiền cộng dồn theo tháng (múi giờ công ty). */
export const spendMonth = pgTable('spend_month', {
  orgId: orgId(),
  month: text('month').notNull(),
  scope: text('scope').$type<'org' | 'department' | 'user' | 'bot'>().notNull(),
  scopeId: text('scope_id').notNull(),
  usd: numeric('usd', { precision: 14, scale: 6 }).notNull().default('0'),
  warned80: boolean('warned_80').notNull().default(false),
  warned100: boolean('warned_100').notNull().default(false),
}, (t) => [primaryKey({ columns: [t.orgId, t.month, t.scope, t.scopeId] })])

/** pgvector 1.024 chiều (NC6). Ghi bằng chuỗi '[a,b,…]', đọc ra mảng số. */
export const vector1024 = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector(1024)',
  toDriver: (v) => `[${v.join(',')}]`,
  fromDriver: (v) => (typeof v === 'string' ? v.slice(1, -1).split(',').map(Number) : (v as number[])),
})
/** Ghi bằng sql`to_tsvector('simple', …)`; không gán chuỗi thô. */
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

/** NC6: bộ tài liệu. scope 'space' (space_id có giá trị, khoá space) hoặc 'org' (space_id null, khoá công ty, org_scope). */
export const kbCollection = pgTable('kb_collection', {
  id: id(),
  orgId: orgId(),
  scope: text('scope').$type<'space' | 'org'>().notNull(),
  spaceId: text('space_id').references(() => space.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  forGuests: boolean('for_guests').notNull().default(false),
  showSourcesToGuests: boolean('show_sources_to_guests').notNull().default(false),
  orgScope: jsonb('org_scope').$type<OrgScopeJson>(),
  /** NC6b: bộ công ty bắt buộc cho mọi bot trong phạm vi (không cần dòng bot_kb_collection). */
  required: boolean('required').notNull().default(false),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
  /** NC6d: lần cuối tập nguồn của bộ đổi (thêm, xoá, sửa nội dung). */
  sourcesChangedAt: ts('sources_changed_at'),
}, (t) => [
  uniqueIndex('kb_collection_space_name_uidx').on(t.spaceId, sql`lower(${t.name})`).where(sql`${t.archivedAt} is null and ${t.scope} = 'space'`),
  uniqueIndex('kb_collection_org_name_uidx').on(t.orgId, sql`lower(${t.name})`).where(sql`${t.archivedAt} is null and ${t.scope} = 'org'`),
  check('kb_collection_scope_chk', sql`(${t.scope} = 'space' and ${t.spaceId} is not null and ${t.orgScope} is null) or (${t.scope} = 'org' and ${t.spaceId} is null and ${t.orgScope} is not null)`),
  check('kb_collection_required_chk', sql`not ${t.required} or ${t.scope} = 'org'`),
])

/** NC6c: một đồng bộ định kỳ của bộ. secret: token GitHub mã hoá (kbKey, AAD kb_sync:<id>:<seat>); aris_app không đọc được cột này. */
export const kbSync = pgTable('kb_sync', {
  id: id(),
  orgId: orgId(),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  spaceId: text('space_id'),
  kind: text('kind').$type<KbSyncKind>().notNull(),
  title: text('title').notNull(),
  config: jsonb('config').$type<KbSyncConfig>().notNull(),
  connectionId: text('connection_id').references(() => connection.id, { onDelete: 'set null' }),
  secret: text('secret'),
  hasSecret: boolean('has_secret').generatedAlwaysAs(sql`secret IS NOT NULL`).notNull(),
  schedule: jsonb('schedule').$type<KbSyncSchedule>().notNull(),
  paused: boolean('paused').notNull().default(false),
  nextRunAt: ts('next_run_at'),
  runRequestedAt: ts('run_requested_at'),
  lockedUntil: ts('locked_until'),
  lastRunAt: ts('last_run_at'),
  lastStatus: text('last_status').$type<KbSyncStatus>(),
  lastError: text('last_error'),
  lastStats: jsonb('last_stats').$type<KbSyncStats>(),
  failStreak: integer('fail_streak').notNull().default(0),
  notified: boolean('notified').notNull().default(false),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  index('kb_sync_collection_idx').on(t.collectionId),
  index('kb_sync_due_idx').on(t.nextRunAt).where(sql`not ${t.paused}`),
  check('kb_sync_kind_chk', sql`${t.kind} in ('drive','github','website')`),
  check('kb_sync_conn_chk', sql`${t.connectionId} is null or ${t.kind} = 'drive'`),
  check('kb_sync_secret_chk', sql`${t.secret} is null or ${t.kind} = 'github'`),
])

/** NC6c: nhật ký lần chạy; giữ 30 lần gần nhất mỗi đồng bộ. Chỉ runtime ghi. */
export const kbSyncRun = pgTable('kb_sync_run', {
  id: id(),
  orgId: orgId(),
  syncId: text('sync_id').notNull().references(() => kbSync.id, { onDelete: 'cascade' }),
  collectionId: text('collection_id').notNull(),
  spaceId: text('space_id'),
  trigger: text('trigger').$type<'schedule' | 'manual'>().notNull(),
  status: text('status').$type<KbSyncStatus>().notNull(),
  stats: jsonb('stats').$type<KbSyncStats>().notNull(),
  error: text('error'),
  items: jsonb('items').$type<KbSyncRunItem[]>().notNull().default(sql`'[]'::jsonb`),
  startedAt: ts('started_at').notNull(),
  finishedAt: ts('finished_at').notNull(),
}, (t) => [index('kb_sync_run_sync_idx').on(t.syncId, t.startedAt)])

/** NC6: nguồn của bộ. data: bytes gốc của tệp (sealBytes, khoá theo chỗ ở bộ, AAD 'kb_source:<id>:<spaceId|org:orgId>'). body: Markdown của mục soạn tay (mã hoá cùng khoá). NC6b: kind 'page' là trang wiki do Thủ thư viết (body Markdown có chú thích [^k]). */
export const kbSource = pgTable('kb_source', {
  id: id(),
  orgId: orgId(),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  spaceId: text('space_id'),
  kind: text('kind').$type<'file' | 'url' | 'note' | 'page'>().notNull(),
  title: text('title').notNull(),
  data: text('data'),
  url: text('url'),
  mime: text('mime'),
  body: text('body'),
  contentHash: text('content_hash'),
  status: text('status').$type<'pending' | 'processing' | 'ready' | 'ready_lexical' | 'error'>().notNull().default('pending'),
  error: text('error'),
  attempts: integer('attempts').notNull().default(0),
  lockedUntil: ts('locked_until'),
  nextTryAt: ts('next_try_at'),
  chunkCount: integer('chunk_count').notNull().default(0),
  charCount: integer('char_count').notNull().default(0),
  addedBy: text('added_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  processedAt: ts('processed_at'),
  /** NC6c: nguồn con của một đồng bộ; null với nguồn thêm tay. Xoá đồng bộ thì xoá theo. */
  syncId: text('sync_id').references((): AnyPgColumn => kbSync.id, { onDelete: 'cascade' }),
  externalId: text('external_id'),
  externalVersion: text('external_version'),
  externalUrl: text('external_url'),
  externalPath: text('external_path'),
  /** NC6d: lần cuối nội dung đổi. */
  contentUpdatedAt: ts('content_updated_at'),
  /** NC6d: chủ đề lỗ hổng mà nguồn này lấp; FK thêm bằng tay trong SQL (on delete set null) để tránh vòng tham chiếu khai báo. */
  gapTopicId: text('gap_topic_id'),
}, (t) => [
  index('kb_source_collection_idx').on(t.collectionId),
  uniqueIndex('kb_source_sync_ext_uidx').on(t.syncId, t.externalId).where(sql`${t.syncId} is not null`),
  index('kb_source_queue_idx').on(t.status, t.nextTryAt),
  index('kb_source_gap_topic_idx').on(t.gapTopicId).where(sql`${t.gapTopicId} is not null`),
  check('kb_source_kind_chk', sql`${t.kind} in ('file','url','note','page')`),
  check('kb_source_status_chk', sql`${t.status} in ('pending','processing','ready','ready_lexical','error')`),
])

/** NC6: đoạn. body mã hoá ('kb_chunk:<id>:<spaceId|org:orgId>'); tsv và embedding để trần (spec mục 4.4). */
export const kbChunk = pgTable('kb_chunk', {
  id: id(),
  orgId: orgId(),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => kbSource.id, { onDelete: 'cascade' }),
  spaceId: text('space_id'),
  ord: integer('ord').notNull(),
  body: text('body').notNull(),
  loc: jsonb('loc').$type<{ page?: number; sheet?: string; slide?: number; heading?: string }>().notNull().default(sql`'{}'::jsonb`),
  tsv: tsvector('tsv').notNull(),
  embedding: vector1024('embedding'),
  embedModel: text('embed_model'),
}, (t) => [
  index('kb_chunk_collection_idx').on(t.collectionId),
  index('kb_chunk_source_idx').on(t.sourceId, t.ord),
  index('kb_chunk_tsv_idx').using('gin', t.tsv),
  index('kb_chunk_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
])

export const botKbCollection = pgTable('bot_kb_collection', {
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.botId, t.collectionId] })])

/** NC6: nhật ký tìm (dữ liệu cho 6d). query mã hoá bằng khoá space của bot; giữ 90 ngày. */
export const kbSearchLog = pgTable('kb_search_log', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  botId: text('bot_id').notNull(),
  runId: text('run_id'),
  query: text('query').notNull(),
  collectionIds: text('collection_ids').array().notNull(),
  hits: integer('hits').notNull(),
  topSimilarity: real('top_similarity'),
  guest: boolean('guest').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** NC6d: câu trả lời của bot có trích Kho hay không (null là chưa biết). */
  answerCited: boolean('answer_cited'),
  queryEmbedding: vector1024('query_embedding'),
  queryEmbedModel: text('query_embed_model'),
  /** FK thêm bằng tay trong SQL (on delete set null). */
  gapTopicId: text('gap_topic_id'),
  groupedAt: ts('grouped_at'),
  reranked: boolean('reranked').notNull().default(false),
}, (t) => [
  index('kb_search_log_org_time_idx').on(t.orgId, t.createdAt),
  index('kb_search_log_ungrouped_idx').on(t.orgId, t.createdAt).where(sql`${t.groupedAt} is null`),
  index('kb_search_log_topic_idx').on(t.gapTopicId),
  index('kb_search_log_run_idx').on(t.runId),
])

/** NC6d: chủ đề lỗ hổng tri thức; title/draft mã hoá khoá space ('kb_gap_topic:<id>:<field>:<spaceId>'). Không chép câu hỏi: đếm từ kb_search_log.gap_topic_id. */
export const kbGapTopic = pgTable('kb_gap_topic', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  collectionIds: text('collection_ids').array().notNull().default(sql`'{}'::text[]`),
  title: text('title').notNull(),
  centroid: vector1024('centroid'),
  embedModel: text('embed_model'),
  /** Số vector đã cộng vào centroid. */
  memberCount: integer('member_count').notNull().default(0),
  status: text('status').$type<'open' | 'dismissed' | 'covered'>().notNull().default('open'),
  coveredSourceId: text('covered_source_id').references(() => kbSource.id, { onDelete: 'set null' }),
  statusBy: text('status_by'),
  statusAt: ts('status_at'),
  draftTitle: text('draft_title'),
  draftBody: text('draft_body'),
  draftNote: text('draft_note'),
  draftState: text('draft_state').$type<'none' | 'queued' | 'drafting' | 'ready' | 'error'>().notNull().default('none'),
  draftError: text('draft_error'),
  draftBy: text('draft_by'),
  draftAt: ts('draft_at'),
  draftModel: text('draft_model'),
  draftEdited: boolean('draft_edited').notNull().default(false),
  draftLockedUntil: ts('draft_locked_until'),
  draftAttempts: integer('draft_attempts').notNull().default(0),
  draftNextTryAt: ts('draft_next_try_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  index('kb_gap_topic_space_idx').on(t.spaceId, t.status),
  index('kb_gap_topic_draft_q_idx').on(t.draftState, t.draftNextTryAt),
  check('kb_gap_topic_status_chk', sql`${t.status} in ('open','dismissed','covered')`),
  check('kb_gap_topic_draft_chk', sql`${t.draftState} in ('none','queued','drafting','ready','error')`),
])

/** NC6d: dữ kiện bắt buộc của bộ; question/expected/keywords/reason mã hoá khoá chỗ ở bộ ('kb_fact:<id>:<field>:<spaceId|org:orgId>'). */
export const kbFact = pgTable('kb_fact', {
  id: id(),
  orgId: orgId(),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  spaceId: text('space_id'),
  position: integer('position').notNull(),
  question: text('question').notNull(),
  expected: text('expected').notNull(),
  keywords: text('keywords').notNull(),
  status: text('status').$type<'unchecked' | 'queued' | 'checking' | 'covered' | 'partial' | 'missing' | 'error'>().notNull().default('unchecked'),
  verdictBy: text('verdict_by').$type<'model' | 'keywords'>(),
  reason: text('reason'),
  evidence: jsonb('evidence').$type<Array<{ chunkId: string; sourceId: string; title: string; loc: Record<string, unknown> }>>().notNull().default(sql`'[]'::jsonb`),
  checkedAt: ts('checked_at'),
  checkModel: text('check_model'),
  checkBy: text('check_by'),
  lockedUntil: ts('locked_until'),
  attempts: integer('attempts').notNull().default(0),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  index('kb_fact_collection_idx').on(t.collectionId, t.position),
  index('kb_fact_queue_idx').on(t.status),
  check('kb_fact_status_chk', sql`${t.status} in ('unchecked','queued','checking','covered','partial','missing','error')`),
])

/** NC6b: trạng thái Thủ thư mỗi bộ (một dòng, tạo khi lint lần đầu hoặc khi bật). history giữ 20 lần chạy gần nhất. */
export const kbLibrarian = pgTable('kb_librarian', {
  collectionId: text('collection_id').primaryKey().references(() => kbCollection.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id'),
  enabled: boolean('enabled').notNull().default(false),
  distilledAt: ts('distilled_at'),
  lintedAt: ts('linted_at'),
  reviewedWeek: date('reviewed_week', { mode: 'string' }),
  lockedUntil: ts('locked_until'),
  runRequestedAt: ts('run_requested_at'),
  lastRun: jsonb('last_run').$type<LibrarianRun>(),
  history: jsonb('history').$type<LibrarianRun[]>().notNull().default(sql`'[]'::jsonb`),
  dismissedTopics: text('dismissed_topics').array().notNull().default(sql`'{}'::text[]`),
})

/** NC6b: người phụ trách bộ space (nhận review tuần). Bộ công ty: mọi admin/owner, không ghi dòng. */
export const kbCollectionSteward = pgTable('kb_collection_steward', {
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
}, (t) => [primaryKey({ columns: [t.collectionId, t.userId] })])

/** NC6b: thông tin riêng của trang wiki; chữ trang ở kb_source.body (kind 'page'). summary mã hoá (AAD 'kb_page:<id>:…'). */
export const kbPage = pgTable('kb_page', {
  sourceId: text('source_id').primaryKey().references(() => kbSource.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  spaceId: text('space_id'),
  topicKey: text('topic_key').notNull(),
  summary: text('summary'),
  cites: jsonb('cites').$type<PageCite[]>().notNull().default(sql`'[]'::jsonb`),
  humanEditedAt: ts('human_edited_at'),
  humanEditedBy: text('human_edited_by'),
  revision: integer('revision').notNull().default(1),
  distilledAt: ts('distilled_at'),
}, (t) => [uniqueIndex('kb_page_topic_uidx').on(t.collectionId, t.topicKey)])

/** NC6b: nguồn đầu vào của trang và hash lúc viết. Không khoá ngoại tới kb_source: nguồn bị xoá vẫn còn dòng để lint thấy. */
export const kbPageInput = pgTable('kb_page_input', {
  pageId: text('page_id').notNull().references(() => kbPage.sourceId, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull(),
  contentHash: text('content_hash').notNull(),
  orgId: orgId(),
  collectionId: text('collection_id').notNull(),
}, (t) => [primaryKey({ columns: [t.pageId, t.sourceId] }), index('kb_page_input_source_idx').on(t.sourceId)])

/** NC6b: lịch sử bản của trang, giữ 50 bản mới nhất. body mã hoá (AAD 'kb_page_revision:<id>:…'). */
export const kbPageRevision = pgTable('kb_page_revision', {
  id: id(),
  pageId: text('page_id').notNull().references(() => kbPage.sourceId, { onDelete: 'cascade' }),
  orgId: orgId(),
  collectionId: text('collection_id').notNull(),
  spaceId: text('space_id'),
  revision: integer('revision').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  cites: jsonb('cites').$type<PageCite[]>().notNull().default(sql`'[]'::jsonb`),
  author: text('author').notNull(),
  note: text('note').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('kb_page_revision_uidx').on(t.pageId, t.revision), index('kb_page_revision_coll_time_idx').on(t.collectionId, t.createdAt)])

/** NC6b: đề xuất của Thủ thư cho trang đã sửa tay hoặc bị sửa trong lúc chờ model. Mỗi trang tối đa một đề xuất pending. */
export const kbPageProposal = pgTable('kb_page_proposal', {
  id: id(),
  pageId: text('page_id').notNull().references(() => kbPage.sourceId, { onDelete: 'cascade' }),
  orgId: orgId(),
  collectionId: text('collection_id').notNull(),
  spaceId: text('space_id'),
  baseRevision: integer('base_revision').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  cites: jsonb('cites').$type<PageCite[]>().notNull().default(sql`'[]'::jsonb`),
  inputs: jsonb('inputs').$type<PageInput[]>().notNull().default(sql`'[]'::jsonb`),
  reason: text('reason').$type<'stale' | 'conflict'>().notNull(),
  status: text('status').$type<'pending' | 'accepted' | 'rejected' | 'superseded'>().notNull().default('pending'),
  decidedBy: text('decided_by'),
  decidedAt: ts('decided_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('kb_page_proposal_pending_uidx').on(t.pageId).where(sql`${t.status} = 'pending'`),
  check('kb_page_proposal_reason_chk', sql`${t.reason} in ('stale','conflict')`),
  check('kb_page_proposal_status_chk', sql`${t.status} in ('pending','accepted','rejected','superseded')`),
])

/** NC6b: vấn đề lint. detail mã hoá (AAD 'kb_lint_issue:<id>:…') vì có thể chứa đường dẫn hay chữ tài liệu. */
export const kbLintIssue = pgTable('kb_lint_issue', {
  id: id(),
  orgId: orgId(),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  spaceId: text('space_id'),
  kind: text('kind').$type<LintKind>().notNull(),
  subjectId: text('subject_id').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  detail: text('detail'),
  refs: text('refs').array().notNull().default(sql`'{}'::text[]`),
  status: text('status').$type<'open' | 'resolved' | 'dismissed'>().notNull().default('open'),
  firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  resolvedAt: ts('resolved_at'),
  dismissedBy: text('dismissed_by'),
}, (t) => [
  uniqueIndex('kb_lint_issue_dedupe_uidx').on(t.collectionId, t.dedupeKey),
  check('kb_lint_issue_kind_chk', sql`${t.kind} in ('stale','missing_source','broken_link','source_error','duplicate','conflict')`),
  check('kb_lint_issue_status_chk', sql`${t.status} in ('open','resolved','dismissed')`),
])

/** NC6b: nhớ kết quả kiểm link 7 ngày theo (công ty, sha256 đường dẫn). Không lưu đường dẫn trần. */
export const kbLinkCheck = pgTable('kb_link_check', {
  orgId: orgId(),
  urlHash: text('url_hash').notNull(),
  ok: boolean('ok').notNull(),
  status: integer('status').notNull().default(0),
  checkedAt: ts('checked_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.orgId, t.urlHash] })])

/** NC6b: review tuần. week là thứ Hai đầu tuần được review (giờ địa phương). sections chỉ có id và số, không có chữ tài liệu. */
export const kbReview = pgTable('kb_review', {
  id: id(),
  orgId: orgId(),
  collectionId: text('collection_id').notNull().references(() => kbCollection.id, { onDelete: 'cascade' }),
  spaceId: text('space_id'),
  week: date('week', { mode: 'string' }).notNull(),
  sections: jsonb('sections').$type<ReviewSections>().notNull(),
  notifiedAt: ts('notified_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('kb_review_week_uidx').on(t.collectionId, t.week)])

/** NC8b: trang App do bot viết (HTML tự chứa). Ghi qua db hệ thống sau khi kiểm quyền; thành viên space chỉ đọc. */
export const appPage = pgTable('app_page', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  slug: text('slug').notNull(),
  title: text('title').notNull(),
  latestVersionId: text('latest_version_id'),
  /** null = link công khai hiện bản mới nhất. */
  pinnedVersionId: text('pinned_version_id'),
  /** null = chưa công khai; 24 byte ngẫu nhiên. */
  publicKey: text('public_key').unique(),
  passwordHash: text('password_hash'),
  /** aris_app không đọc được password_hash; chỉ đọc cờ này. */
  hasPassword: boolean('has_password').generatedAlwaysAs(sql`password_hash IS NOT NULL`).notNull(),
  expiresAt: ts('expires_at'),
  embedOrigins: text('embed_origins').array().notNull().default(sql`'{}'::text[]`),
  viewCount: bigint('view_count', { mode: 'number' }).notNull().default(0),
  lastViewedAt: ts('last_viewed_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
}, (t) => [uniqueIndex('app_page_bot_slug_uidx').on(t.botId, t.slug), index('app_page_space_idx').on(t.spaceId)])

export interface AppVersionAsset { name: string; fileId: string; mime: string; size: number; sha?: string }

/** NC8b: một bản của trang. `html` lưu chữ thường, không mã hoá: trang công khai được thiết kế để phục vụ ra ngoài; trang riêng tư vẫn chỉ đọc qua RLS hoặc db hệ thống. */
export const appVersion = pgTable('app_version', {
  id: id(),
  pageId: text('page_id').notNull().references(() => appPage.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull(),
  n: integer('n').notNull(),
  html: text('html').notNull(),
  sha256: text('sha256').notNull(),
  size: integer('size').notNull(),
  assets: jsonb('assets').$type<AppVersionAsset[]>().notNull().default(sql`'[]'::jsonb`),
  runId: text('run_id'),
  userId: text('user_id'),
  restoredFrom: integer('restored_from'),
  /** NC18: khai báo đọc bảng của trang; null là trang không đọc bảng. */
  bindings: jsonb('bindings').$type<StoredBinding[]>(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('app_version_page_n_uidx').on(t.pageId, t.n)])

/** NC18: bảng dữ liệu của space. Cột trong `columns` (JSONB), giá trị dòng khoá theo mã cột, không mã hoá. */
export const dataTable = pgTable('data_table', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  columns: jsonb('columns').$type<Column[]>().notNull(),
  schemaRev: integer('schema_rev').notNull().default(1),
  rowCount: integer('row_count').notNull().default(0),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  /** GĐ 4: 'issues' khi bảng tạo từ mẫu; templateMap giữ mã cột, mã lựa chọn theo vai. Cả hai cùng null hoặc cùng có. */
  template: text('template').$type<'issues'>(),
  templateMap: jsonb('template_map').$type<IssueTemplateMap>(),
  createdByBot: text('created_by_bot').references(() => bot.id, { onDelete: 'set null' }),
  archivedAt: ts('archived_at'),
  createdAt: ts('created_at').notNull().defaultNow(), updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('data_table_name_uidx').on(t.spaceId, sql`lower(${t.name})`).where(sql`${t.archivedAt} is null`),
  index('data_table_space_idx').on(t.spaceId, t.updatedAt),
  check('data_table_template_chk', sql`(${t.template} is null and ${t.templateMap} is null) or (${t.template} is not distinct from 'issues' and ${t.templateMap} is not null)`),
])

export const dataTableRow = pgTable('data_table_row', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull(),
  tableId: text('table_id').notNull().references(() => dataTable.id, { onDelete: 'cascade' }),
  values: jsonb('values').$type<Record<string, unknown>>().notNull(),
  position: doublePrecision('position').notNull(),
  revision: integer('revision').notNull().default(1),
  createdBy: text('created_by').notNull(), updatedBy: text('updated_by').notNull(),
  originRoutineId: text('origin_routine_id'),
  createdAt: ts('created_at').notNull().defaultNow(), updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  index('data_table_row_pos_idx').on(t.tableId, t.position),
  index('data_table_row_created_idx').on(t.tableId, t.createdAt),
  index('data_table_row_updated_idx').on(t.tableId, t.updatedAt),
  index('data_table_row_values_gin').using('gin', sql`${t.values} jsonb_path_ops`),
])

/**
 * GĐ 4 đợt 2: một lần bot làm nền một issue. `rowId`, `tableId` không có khoá ngoại: dấu dừng phải sống sau khi dòng mất.
 * snapshot, result: seal(space key, 'issue_work:<id>:<spaceId>[:result]'). Chỉ hệ thống ghi; người bấm đọc được dòng của mình.
 */
export const issueWork = pgTable('issue_work', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  tableId: text('table_id').notNull(),
  rowId: text('row_id').notNull(),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull().references(() => run.id, { onDelete: 'cascade' }),
  requestedBy: text('requested_by').notNull().references(() => user.id, { onDelete: 'cascade' }),
  state: text('state').$type<'open' | 'done' | 'failed' | 'cancelled'>().notNull().default('open'),
  /** Mã trong ISSUE_WORK_REASONS, không chứa nội dung. */
  reason: text('reason'),
  snapshot: text('snapshot').notNull(),
  result: text('result'),
  resultPrivate: boolean('result_private').notNull().default(false),
  publishedAt: ts('published_at'),
  stopRequestedAt: ts('stop_requested_at'),
  stopReason: text('stop_reason'),
  startedAt: ts('started_at'),
  endedAt: ts('ended_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('issue_work_open_row_uidx').on(t.rowId).where(sql`${t.endedAt} is null`),
  uniqueIndex('issue_work_run_uidx').on(t.runId),
  index('issue_work_open_idx').on(t.spaceId).where(sql`${t.endedAt} is null`),
  index('issue_work_row_idx').on(t.tableId, t.rowId, t.createdAt),
  check('issue_work_state_chk', sql`${t.state} in ('open','done','failed','cancelled')`),
])

export const dataTableView = pgTable('data_table_view', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull(),
  tableId: text('table_id').notNull().references(() => dataTable.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind').$type<'grid' | 'kanban'>().notNull(),
  config: jsonb('config').$type<ViewConfig>().notNull(),
  position: integer('position').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(), updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [check('data_table_view_kind_chk', sql`${t.kind} in ('grid','kanban')`), index('data_table_view_table_idx').on(t.tableId, t.position)])

/** Lịch sử sửa; table_id không khoá ngoại (xoá hẳn bảng thì dọn bằng mã). */
export const dataTableHistory = pgTable('data_table_history', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  orgId: orgId(), spaceId: text('space_id').notNull(),
  tableId: text('table_id').notNull(), rowId: text('row_id'),
  op: text('op').$type<'create' | 'update' | 'delete' | 'schema' | 'import'>().notNull(),
  actor: text('actor').notNull(),
  before: jsonb('before').$type<Record<string, unknown>>(), after: jsonb('after').$type<Record<string, unknown>>(),
  at: ts('at').notNull().defaultNow(),
}, (t) => [
  check('data_table_history_op_chk', sql`${t.op} in ('create','update','delete','schema','import')`),
  index('data_table_history_row_idx').on(t.tableId, t.rowId, t.at),
  index('data_table_history_table_idx').on(t.tableId, t.at),
])

export const dataTableEvent = pgTable('data_table_event', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  orgId: orgId(), spaceId: text('space_id').notNull(),
  tableId: text('table_id').notNull(), rowId: text('row_id').notNull(),
  kind: text('kind').$type<'row_created' | 'row_updated'>().notNull(),
  originRoutineId: text('origin_routine_id'),
  /** NC25: chuỗi gọi của workflow (hoặc lượt bot do workflow khởi) đã ghi dòng này; null: người sửa tay, bắt đầu chuỗi mới. */
  chain: jsonb('chain').$type<Chain>(),
  /** NC25b, `row_updated`: mã cột đổi thật (hợp của các lần sửa đã gộp). */
  changed: text('changed').array(),
  /** NC25b, `row_updated`: giá trị cũ của cột đổi ở lần sửa đầu, niêm (khoá space, AAD `data_table_event:<id>:<spaceId>:before`). */
  before: text('before'),
  /** NC25b, `row_updated`: sớm nhất được giao = lần sửa đầu + 10 giây, không trượt. Null: giao ngay (row_created). */
  dueAt: ts('due_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  dispatchedAt: ts('dispatched_at'),
}, (t) => [
  index('data_table_event_pending_idx').on(t.createdAt).where(sql`${t.dispatchedAt} is null`),
  check('data_table_event_kind_chk', sql`${t.kind} in ('row_created','row_updated')`),
  /** Mỗi dòng chỉ một sự kiện sửa chưa giao: hai lần sửa (kể cả hai giao dịch song song) gộp vào cùng một dòng. */
  uniqueIndex('data_table_event_updated_uq').on(t.tableId, t.rowId).where(sql`${t.kind} = 'row_updated' and ${t.dispatchedAt} is null`),
])

// ---------- NC19: Workflow ----------
// Cột ghi chú "sealed" là text chứa bản mã (sealJson, khoá space, AAD <bảng>:<id>:<spaceId>[:<trường>]). Đồ workflow là JSONB thường.

export const workflow = pgTable('workflow', {
  id: id(), orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  name: text('name').notNull(), description: text('description'),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  status: text('status').$type<'draft' | 'on' | 'off'>().notNull().default('draft'),
  draft: jsonb('draft').$type<Graph>().notNull(),
  draftRevision: integer('draft_revision').notNull().default(1),
  draftPins: text('draft_pins'),                                            // sealed: Record<stepId, unknown>
  currentVersionId: text('current_version_id'),                             // FK viết tay trong SQL (vòng tham chiếu)
  runAs: text('run_as').references(() => user.id, { onDelete: 'set null' }),
  formCode: text('form_code'),
  failStreak: integer('fail_streak').notNull().default(0),
  /** NC24: ai được báo khi lần chạy lỗi. Null là `first`, chỉ báo `run_as`. */
  alert: jsonb('alert').$type<{ mode: 'first' | 'every' | 'off'; userIds: string[] }>(),
  /** NC24: danh sách kết nối đã được `run_as` đồng ý (Task 9). */
  consent: jsonb('consent'),
  /** NC25b: ai được gọi workflow này (`CallersZ`). Không nằm trong đồ, không theo tệp xuất/nhập. */
  callers: jsonb('callers').$type<Callers>().notNull().default(sql`'{"workflows":true,"bots":[]}'::jsonb`),
  /** NC25b: cho trang App đọc kết quả Trả kết quả. */
  appOutput: boolean('app_output').notNull().default(false),
  /** NC25b Email tới: mốc bắt đầu nhận thư (lúc bật, lúc người xuất bản thành người bật mới, hay lúc bản đang bật chuyển sang Email tới). Null: không phải Email tới.
   *  Runtime đặt lại con trỏ quét theo mốc này mỗi khi nó đổi (con trỏ chỉ runtime ghi). */
  mailSince: ts('mail_since'),
  createdAt: ts('created_at').notNull().defaultNow(), updatedAt: ts('updated_at').notNull().defaultNow(), archivedAt: ts('archived_at'),
}, (t) => [
  index('workflow_space_idx').on(t.spaceId, t.updatedAt),
  uniqueIndex('workflow_form_code_uidx').on(t.formCode).where(sql`${t.formCode} is not null`),
  check('workflow_status_chk', sql`${t.status} in ('draft','on','off')`),
])

export const workflowVersion = pgTable('workflow_version', {
  id: id(), orgId: orgId(), spaceId: text('space_id').notNull(),
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(), graph: jsonb('graph').$type<Graph>().notNull(), note: text('note'),
  /** NC25: bản con đã ghim lúc xuất bản, `{stepId của Gọi/Lặp: versionId}`. */
  children: jsonb('children').$type<Record<string, string>>(),
  publishedBy: text('published_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('workflow_version_uidx').on(t.workflowId, t.version)])

export const workflowRun = pgTable('workflow_run', {
  id: id(), orgId: orgId(), spaceId: text('space_id').notNull(),
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  versionId: text('version_id').references(() => workflowVersion.id, { onDelete: 'set null' }),
  graphSnapshot: jsonb('graph_snapshot').$type<Graph>(),
  mode: text('mode').$type<'real' | 'test'>().notNull(),
  trigger: text('trigger').notNull(),
  status: text('status').notNull().default('queued'),
  input: text('input'),                                                     // sealed
  tainted: boolean('tainted').notNull().default(false),
  /** NC24: seq của bước nhiễm gần nhất (kích hoạt ngoài là 0). Thẻ duyệt hợp lệ khi seq của nó lớn hơn. */
  taintSeq: integer('taint_seq'),
  /** NC24: ảnh chụp danh sách đồng ý của `run_as` lúc bắt đầu chạy. */
  consent: jsonb('consent'),
  runAs: text('run_as').references(() => user.id, { onDelete: 'set null' }),
  testedStepId: text('tested_step_id'),
  /** Khoá chống chạy đôi (biểu mẫu công khai: mã lần gửi do trang sinh); trùng trong cùng workflow thì không tạo lần chạy mới. */
  dedupeKey: text('dedupe_key'),
  /** Số phiên bản mà lần chạy lại (retry) đã lấy config của bước lỗi; null nếu chạy lại không dùng config mới. */
  configFromVersion: integer('config_from_version'),
  /** NC25: lần chạy con (call, item, branch) trỏ về cha; xoá cha xoá con. */
  parentRunId: text('parent_run_id').references((): AnyPgColumn => workflowRun.id, { onDelete: 'cascade' }),
  parentStepId: text('parent_step_id'),
  childKind: text('child_kind').$type<'call' | 'item' | 'branch'>(),
  childIndex: integer('child_index'),
  /** Gốc của cây lần chạy: null ở lần chạy gốc, mọi con mang mã của gốc. */
  rootRunId: text('root_run_id'),
  chain: jsonb('chain').$type<Chain>(),
  chainId: text('chain_id'),
  entryStepId: text('entry_step_id'),
  stopStepId: text('stop_step_id'),
  /** Người bấm (khác `run_as` khi chạy lại hay duyệt hộ). */
  triggeredBy: text('triggered_by'),
  /** Giấy phép duyệt lô, niêm phong (wfAad.grants). */
  grants: text('grants'),
  /** Con giữ lại, chưa cho chạy (chờ cha mở). */
  held: boolean('held').notNull().default(false),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(), startedAt: ts('started_at'), endedAt: ts('ended_at'),
}, (t) => [
  uniqueIndex('workflow_run_child_uq').on(t.parentRunId, t.parentStepId, t.childIndex),
  index('workflow_run_root_idx').on(t.rootRunId),
  index('workflow_run_chain_idx').on(t.chainId).where(sql`${t.parentRunId} is null`),
  index('workflow_run_wf_idx').on(t.workflowId, t.createdAt),
  uniqueIndex('workflow_run_dedupe_uq').on(t.workflowId, t.dedupeKey),
  index('workflow_run_active_idx').on(t.spaceId, t.status).where(sql`${t.status} in ('queued','running')`),
  // Dọn lịch sử 90 ngày: tìm lần chạy đã kết thúc cũ mà không quét cả bảng.
  index('workflow_run_ended_idx').on(t.endedAt).where(sql`${t.endedAt} is not null`),
  check('workflow_run_child_kind_chk', sql`${t.childKind} is null or ${t.childKind} in ('call','item','branch')`),
  // Lần chạy gốc không có dấu vết con; con có đủ cha, bước, kiểu, thứ tự và gốc.
  check('workflow_run_child_shape_chk', sql`(${t.parentRunId} is null and ${t.childKind} is null and ${t.parentStepId} is null and ${t.childIndex} is null and ${t.rootRunId} is null) or (${t.parentRunId} is not null and ${t.childKind} is not null and ${t.parentStepId} is not null and ${t.childIndex} is not null and ${t.rootRunId} is not null)`),
  check('workflow_run_mode_chk', sql`${t.mode} in ('real','test')`),
  check('workflow_run_status_chk', sql`${t.status} in ('queued','running','waiting','succeeded','failed','cancelled')`),
])

export const workflowStepRun = pgTable('workflow_step_run', {
  id: id(), orgId: orgId(), spaceId: text('space_id').notNull(),
  runId: text('run_id').notNull().references(() => workflowRun.id, { onDelete: 'cascade' }),
  stepId: text('step_id').notNull(), seq: integer('seq').notNull(), attempt: integer('attempt').notNull().default(1),
  status: text('status').notNull(), waitReason: text('wait_reason'), dueAt: ts('due_at'),
  input: text('input'), output: text('output'), state: text('state'),       // sealed
  port: text('port'),
  /** NC24: số lần thử lại còn lại (chỉ lần chạy thật). */
  retryLeft: integer('retry_left'),
  botRunId: text('bot_run_id').references((): AnyPgColumn => run.id, { onDelete: 'set null' }),
  errorCode: text('error_code'), error: text('error'),
  startedAt: ts('started_at').notNull().defaultNow(), endedAt: ts('ended_at'),
}, (t) => [
  uniqueIndex('workflow_step_run_seq_uidx').on(t.runId, t.seq),
  index('workflow_step_run_due_idx').on(t.dueAt).where(sql`${t.status} = 'waiting' and ${t.dueAt} is not null`),
  index('workflow_step_run_bot_idx').on(t.botRunId).where(sql`${t.botRunId} is not null`),
  /** NC25a: lưới an toàn `waitingParents` (sweeper mỗi 15 giây) quét bước đợi con theo thứ tự này. */
  index('workflow_step_run_children_idx').on(t.startedAt, t.id).where(sql`${t.status} = 'waiting' and ${t.waitReason} = 'children'`),
  check('workflow_step_run_status_chk', sql`${t.status} in ('running','waiting','succeeded','failed','skipped','cancelled')`),
  check('workflow_step_run_wait_chk', sql`${t.waitReason} is null or ${t.waitReason} in ('bot','approval','timer','link','email','retry','children')`),
])

export const workflowApproval = pgTable('workflow_approval', {
  id: id(), orgId: orgId(), spaceId: text('space_id').notNull(),
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  stepRunId: text('step_run_id').notNull().references(() => workflowStepRun.id, { onDelete: 'cascade' }),
  approvers: text('approvers').array().notNull(),
  proposal: text('proposal').notNull(),                                     // sealed
  choices: jsonb('choices').$type<Array<{ key: string; name: string; allow?: boolean }>>().notNull(),
  expiresAt: ts('expires_at').notNull(),
  decision: text('decision'), editedProposal: text('edited_proposal'),      // sealed
  decidedBy: text('decided_by').references(() => user.id, { onDelete: 'set null' }), decidedAt: ts('decided_at'),
  closedReason: text('closed_reason'),                                      // 'expired' | 'cancelled' | null
  /** NC24: các lời gọi ghi đã khoá lúc mở thẻ (sealed, AAD wfAad.bindings). */
  bindings: text('bindings'),
  /** NC25: duyệt cả lô. `items` là danh sách dòng (niêm phong, wfAad.items); `columns` là cột hiện (tối đa 6); `picked` là chỉ số dòng được chọn. */
  items: text('items'),
  columns: jsonb('columns').$type<Array<{ key: string; name: string }>>(),
  picked: integer('picked').array(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('workflow_approval_step_uidx').on(t.stepRunId), index('workflow_approval_open_idx').on(t.spaceId).where(sql`${t.decision} is null and ${t.closedReason} is null`)])

/** NC24: bản sao nháp trước khi bot sửa, để hoàn tác. Giữ 10 bản mới nhất mỗi workflow; aris_app chỉ đọc. */
export const workflowDraftBackup = pgTable('workflow_draft_backup', {
  id: id(), orgId: orgId(), spaceId: text('space_id').notNull(),
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  graph: jsonb('graph').$type<Graph>().notNull(), revision: integer('revision').notNull(),
  botId: text('bot_id').notNull(), byUserId: text('by_user_id').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(), restoredAt: ts('restored_at'),
}, (t) => [index('workflow_draft_backup_wf_idx').on(t.workflowId, t.createdAt)])

export const workflowEvent = pgTable('workflow_event', {
  id: bigserial('id', { mode: 'number' }).primaryKey(), orgId: orgId(), spaceId: text('space_id').notNull(),
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  payload: text('payload').notNull(),                                       // sealed
  /** Khoá chống trùng bền: mã tin ổn định (kênh + mã tin ngoài; phòng: mã tin của phòng). null: không chống trùng. Giữ cùng dòng sự kiện (dọn sau 7 ngày). */
  sourceKey: text('source_key'),
  createdAt: ts('created_at').notNull().defaultNow(), dispatchedAt: ts('dispatched_at'),
}, (t) => [index('workflow_event_pending_idx').on(t.createdAt).where(sql`${t.dispatchedAt} is null`), index('workflow_event_dispatched_idx').on(t.dispatchedAt).where(sql`${t.dispatchedAt} is not null`), uniqueIndex('workflow_event_source_uidx').on(t.workflowId, t.sourceKey)])

export type EvidenceKind = 'memory' | 'message' | 'open_work' | 'routine'
export interface EvidenceRow { kind: EvidenceKind; sourceId: string; quote: string }

/** NC21a: đề xuất ban đêm cho từng người (spec mục 2). Chữ không mã hoá: chỉ chính người đó đọc qua RLS. */
export const assistantSuggestion = pgTable('assistant_suggestion', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  draft: text('draft').notNull(),
  evidence: jsonb('evidence').$type<EvidenceRow[]>().notNull(),
  /** 'open' | 'accepted' | 'dismissed' | 'expired' */
  state: text('state').notNull().default('open'),
  dismissReason: text('dismiss_reason'),
  night: date('night').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  decidedAt: ts('decided_at'),
}, (t) => [
  index('assistant_suggestion_user_idx').on(t.userId, t.state, t.night),
  check('assistant_suggestion_state_chk', sql`${t.state} in ('open','accepted','dismissed','expired')`),
])

/** NC21a: báo cáo ngày (hôm qua) của từng người. */
export const dailyReport = pgTable('daily_report', {
  orgId: orgId(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  body: jsonb('body').$type<Record<string, unknown>>().notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.day] })])

/** NC21a: khoá chạy job đêm và số lượt model đã gọi. */
export const proactiveNight = pgTable('proactive_night', {
  orgId: orgId(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  night: date('night').notNull(),
  /** 'running' | 'done' | 'skipped_budget' | 'failed' */
  state: text('state').notNull().default('running'),
  turns: integer('turns').notNull().default(0),
  note: text('note'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.night] }),
  check('proactive_night_state_chk', sql`${t.state} in ('running','done','skipped_budget','failed')`),
])

/** NC21a: người tự tắt trợ lý cho mình; không có dòng là theo công ty. */
export const proactivePref = pgTable('proactive_pref', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  enabled: boolean('enabled').notNull(),
})

/** NC21b: mục Theo dõi của tôi do lượt Theo dõi báo lên. Chỉ owner DB ghi; người dùng chỉ đọc và đổi state. */
export const watchItem = pgTable('watch_item', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  routineId: text('routine_id').notNull().references(() => routine.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  runId: text('run_id'),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  urgent: boolean('urgent').notNull().default(false),
  /** 'open' | 'done' */
  state: text('state').notNull().default('open'),
  dedupeKey: text('dedupe_key'),
  createdAt: ts('created_at').notNull().defaultNow(),
  doneAt: ts('done_at'),
}, (t) => [
  index('watch_item_user_idx').on(t.userId, t.state, t.createdAt),
  uniqueIndex('watch_item_dedupe_uidx').on(t.userId, t.dedupeKey),
  check('watch_item_state_chk', sql`${t.state} in ('open','done')`),
])

/** NC21b: mã 6 số nối tài khoản kênh chat (chỉ băm). aris_app không đọc; owner DB ghi. */
export const channelLinkCode = pgTable('channel_link_code', {
  id: id(),
  orgId: orgId(),
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  codeHash: text('code_hash').notNull(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('channel_link_code_user_uidx').on(t.channelId, t.userId),
  index('channel_link_code_hash_idx').on(t.channelId, t.codeHash),
])

/** NC21b: đếm lần nhập sai mã nối theo người ngoài kênh (chống dò mã). */
export const channelLinkFail = pgTable('channel_link_fail', {
  channelId: text('channel_id').notNull().references(() => channel.id, { onDelete: 'cascade' }),
  externalUserId: text('external_user_id').notNull(),
  windowStart: ts('window_start').notNull(),
  count: integer('count').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.channelId, t.externalUserId] })])

// ---------- NC25b: kích hoạt mới ----------

/** Trang App được gắn workflow để gọi. Chủ trang gắn (ghi qua db hệ thống); thành viên space chỉ đọc. */
export const appPageWorkflow = pgTable('app_page_workflow', {
  pageId: text('page_id').notNull().references(() => appPage.id, { onDelete: 'cascade' }),
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  /** Mã ngắn trang dùng trong `aris.runWorkflow('<mã>')`. */
  key: text('key').notNull(),
  orgId: orgId(), spaceId: text('space_id').notNull(),
  addedBy: text('added_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.pageId, t.workflowId] }),
  uniqueIndex('app_page_workflow_key_uidx').on(t.pageId, t.key),
  index('app_page_workflow_wf_idx').on(t.workflowId),
])

/** Đồng ý của người chat khi bot gọi workflow (R1): `items` là `{key, sig}[]`. Của riêng từng người, không dùng chung với `workflow.consent`. */
export const workflowUserConsent = pgTable('workflow_user_consent', {
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(), spaceId: text('space_id').notNull(),
  items: jsonb('items').$type<Array<{ key: string; sig: string | null }>>().notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.workflowId, t.userId] })])

/** Con trỏ quét thư của kích hoạt Email tới. Ghi qua db hệ thống (runtime). */
export const workflowMailCursor = pgTable('workflow_mail_cursor', {
  workflowId: text('workflow_id').primaryKey().references(() => workflow.id, { onDelete: 'cascade' }),
  orgId: orgId(), spaceId: text('space_id').notNull(),
  /** Kết nối Gmail dùng ở lượt quét gần nhất (null: chưa quét được). */
  connectionId: text('connection_id'),
  /** `workflow.mail_since` lúc đặt con trỏ: khác mốc hiện tại của workflow thì đặt lại (bật lại, đổi người bật). */
  startedAt: ts('started_at').notNull(),
  /** Chỉ lấy thư đến sau mốc này; tiến tới thư đã xử lý. */
  since: ts('since').notNull(),
  lastScanAt: ts('last_scan_at'),
  /** Lỗi quét gần nhất (không chứa nội dung thư); null: ổn. */
  error: text('error'),
  failCount: integer('fail_count').notNull().default(0),
  /** Lùi dần khi lỗi: chưa quét trước mốc này. */
  retryAt: ts('retry_at'),
  /** Đã báo chủ về chuỗi lỗi hiện tại (báo một lần). */
  errorNotified: boolean('error_notified').notNull().default(false),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

/** Thư đã xử lý, chống trùng theo mã thư; dọn sau 30 ngày. */
export const workflowMailSeen = pgTable('workflow_mail_seen', {
  workflowId: text('workflow_id').notNull().references(() => workflow.id, { onDelete: 'cascade' }),
  messageId: text('message_id').notNull(),
  orgId: orgId(), spaceId: text('space_id').notNull(),
  seenAt: ts('seen_at').notNull().defaultNow(),
  /** Băm sha256 địa chỉ người gửi (chữ thường) của thư đã tạo lần chạy: trần lần chạy mỗi giờ theo người gửi. Không lưu địa chỉ rõ. */
  sender: text('sender'),
}, (t) => [primaryKey({ columns: [t.workflowId, t.messageId] }), index('workflow_mail_seen_at_idx').on(t.seenAt), index('workflow_mail_seen_sender_idx').on(t.workflowId, t.sender, t.seenAt)])

/** Thư do bước workflow gửi (và luồng của nó): kích hoạt Email tới bỏ qua. */
export const workflowMailSent = pgTable('workflow_mail_sent', {
  orgId: orgId(), spaceId: text('space_id').notNull(),
  /** Hộp thư (kết nối) đã gửi: mã thư chỉ có nghĩa trong một hộp thư, hai hộp thư không lẫn nhau. */
  connectionId: text('connection_id').notNull(),
  messageId: text('message_id').notNull(),
  threadId: text('thread_id').notNull(),
  runId: text('run_id').notNull().references(() => workflowRun.id, { onDelete: 'cascade' }),
  /** 'wait': bước Gửi email và chờ trả lời (trả lời trong luồng về bước đó khi còn đợi); 'send': bước Gửi tin (trả lời trong luồng vẫn kích hoạt, mang chuỗi). */
  kind: text('kind').$type<'wait' | 'send'>().notNull().default('send'),
  /** Chỉ cho 'wait': dòng bước đang đợi luồng này (chạy lại thì trỏ sang dòng mới); trả lời trong luồng chỉ bị bỏ khi đúng dòng đó còn đợi. */
  stepRunId: text('step_run_id'),
  sentAt: ts('sent_at').notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.orgId, t.connectionId, t.messageId] }), index('workflow_mail_sent_thread_idx').on(t.orgId, t.connectionId, t.threadId), index('workflow_mail_sent_run_idx').on(t.runId)])

/** Chỉ mục thẻ đang chờ người (GĐ 1). KHÔNG chứa nội dung thẻ; nội dung đọc từ tin. Chỉ hệ thống ghi. */
export const waitingCard = pgTable('waiting_card', {
  messageId: text('message_id').primaryKey().references(() => message.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  botId: text('bot_id').notNull().references(() => bot.id, { onDelete: 'cascade' }),
  runId: text('run_id').references(() => run.id, { onDelete: 'cascade' }),
  /** 'tool-approval' | 'ask' | 'secret-request' | 'connect' | 'need' | 'approval' | 'app-public' */
  kind: text('kind').notNull(),
  /** Người được báo và thấy trong hộp "Chờ bạn". */
  assigneeUserId: text('assignee_user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  remindAt: ts('remind_at'),
  remindedAt: ts('reminded_at'),
  closedAt: ts('closed_at'),
  /** Khoá của thông báo "Cần bạn"; null = thẻ không báo (thread thử). Hết thẻ mở cùng khoá và người nhận thì trigger đóng thông báo. */
  notificationKey: text('notification_key'),
}, (t) => [
  index('waiting_card_notification_idx').on(t.notificationKey).where(sql`${t.closedAt} is null`),
  index('waiting_card_assignee_idx').on(t.assigneeUserId, t.expiresAt).where(sql`${t.closedAt} is null`),
  index('waiting_card_due_idx').on(t.expiresAt).where(sql`${t.closedAt} is null`),
  index('waiting_card_run_idx').on(t.runId).where(sql`${t.closedAt} is null`),
])

/** Lời nhắn đã nhận mà lượt chưa bắt đầu (GĐ 1): khởi động lại thì gửi lại đúng thứ tự. Nội dung mã hoá; chỉ hệ thống đọc. */
export const runPrompt = pgTable('run_prompt', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull().references(() => run.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  /** JSON StoredPrompt đã mã hoá (AAD run_prompt:<id>:<spaceId>). */
  payload: text('payload').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('run_prompt_run_seq_idx').on(t.runId, t.seq)])

/** Ai trả lời một tin của người trong nhóm và vì sao (GĐ 2). KHÔNG chứa chữ của tin. `pending` là hàng đợi bền của router. */
export const groupRoute = pgTable('group_route', {
  messageId: text('message_id').primaryKey().references(() => message.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  threadId: text('thread_id').notNull().references(() => thread.id, { onDelete: 'cascade' }),
  status: text('status').$type<'pending' | 'decided' | 'cancelled' | 'expired'>().notNull(),
  stage: text('stage').$type<'rule' | 'model' | 'fallback'>(),
  reason: text('reason').$type<RouteReason>().notNull(),
  candidateBotIds: text('candidate_bot_ids').array().notNull().default(sql`'{}'::text[]`),
  selectedBotIds: text('selected_bot_ids').array().notNull().default(sql`'{}'::text[]`),
  runIds: text('run_ids').array().notNull().default(sql`'{}'::text[]`),
  model: text('model'),
  latencyMs: integer('latency_ms'),
  errorCode: text('error_code'),
  createdAt: ts('created_at').notNull().defaultNow(),
  decidedAt: ts('decided_at'),
}, (t) => [
  index('group_route_pending_idx').on(t.createdAt).where(sql`${t.status} = 'pending'`),
  index('group_route_created_idx').on(t.createdAt),
  index('group_route_thread_idx').on(t.threadId),
  check('group_route_status_chk', sql`${t.status} in ('pending','decided','cancelled','expired')`),
])

/** Thiết bị nhận web push, mỗi trình duyệt một dòng. Endpoint và khoá mã hoá bằng khoá công ty; chỉ hệ thống ghi. */
export const pushSubscription = pgTable('push_subscription', {
  id: id(),
  orgId: orgId(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  /** sha256 của endpoint: một trình duyệt chỉ thuộc một người. */
  endpointHash: text('endpoint_hash').notNull(),
  endpointEnc: text('endpoint_enc').notNull(),
  keysEnc: text('keys_enc').notNull(),
  label: text('label').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastOkAt: ts('last_ok_at'),
}, (t) => [
  uniqueIndex('push_subscription_endpoint_uidx').on(t.endpointHash),
  index('push_subscription_user_idx').on(t.userId, t.createdAt),
])

/** GĐ 3 đợt 2: người nhận thêm của một thẻ chờ (ngoài assignee). Đọc được đúng dòng thẻ, không đọc được cuộc chat. */
export const waitingCardRecipient = pgTable('waiting_card_recipient', {
  messageId: text('message_id').notNull().references(() => waitingCard.messageId, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  /** 'named' | 'delegate' */
  reason: text('reason').notNull(),
  /** Người giao, khi reason = 'delegate'. */
  forUserId: text('for_user_id'),
  notificationKey: text('notification_key'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.messageId, t.userId] }),
  index('waiting_card_recipient_user_idx').on(t.userId),
  check('waiting_card_recipient_reason_check', sql`${t.reason} in ('named','delegate')`),
])

/** Người duyệt thay theo space. Ghi bằng hệ thống sau khi API kiểm; người trong cuộc chỉ đọc. */
export const approvalDelegate = pgTable('approval_delegate', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  fromUserId: text('from_user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  toUserId: text('to_user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  awayFrom: date('away_from'),
  awayUntil: date('away_until'),
  onReminder: boolean('on_reminder').notNull().default(true),
  includeCritical: boolean('include_critical').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  revokedAt: ts('revoked_at'),
}, (t) => [
  uniqueIndex('approval_delegate_active_uidx').on(t.spaceId, t.fromUserId).where(sql`${t.revokedAt} is null`),
  check('approval_delegate_self_check', sql`${t.fromUserId} <> ${t.toUserId}`),
  check('approval_delegate_away_check', sql`(${t.awayFrom} is null) = (${t.awayUntil} is null) and (${t.awayFrom} is null or ${t.awayUntil} >= ${t.awayFrom})`),
])

/** Quyền duyệt trước của một routine: cho đúng thao tác (khoá đã HMAC), không cho cả tool. */
export const routinePermit = pgTable('routine_permit', {
  id: id(),
  orgId: orgId(),
  spaceId: text('space_id').notNull().references(() => space.id, { onDelete: 'cascade' }),
  routineId: text('routine_id').notNull().references(() => routine.id, { onDelete: 'cascade' }),
  tool: text('tool').notNull(),
  permitKey: text('permit_key').notNull(),
  /** Nhãn cho người đọc, mã hoá; AAD 'routine_permit:<id>:<spaceId>'. */
  label: text('label').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  suspendedAt: ts('suspended_at'),
  lastUsedAt: ts('last_used_at'),
}, (t) => [uniqueIndex('routine_permit_key_uidx').on(t.routineId, t.permitKey)])
