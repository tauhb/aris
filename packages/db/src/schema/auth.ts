import { bigint, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

import type { SearchSource } from '../search-config.ts'

const ts = (name: string) => timestamp(name, { withTimezone: true })

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
  token: text('token').notNull().unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  activeOrganizationId: text('active_organization_id'),
  /** Lần cuối xác nhận lại danh tính (đăng nhập bằng mật khẩu hoặc passkey) trong phiên này. */
  reauthAt: ts('reauth_at'),
})

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: ts('access_token_expires_at'),
  refreshTokenExpiresAt: ts('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

export const organization = pgTable('organization', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  logo: text('logo'),
  createdAt: ts('created_at').notNull().defaultNow(),
  metadata: text('metadata'),
  /** Thành viên được thêm nhà cung cấp model riêng cho space cá nhân; tắt thì nhà cung cấp riêng đã có ngừng dùng. */
  allowPersonalProviders: boolean('allow_personal_providers').notNull().default(true),
  /** Khoá API Composio của công ty; ciphertext v1 (AAD org:<id>:composio). */
  composioKey: text('composio_key'),
  /** Ứng dụng OAuth Google của công ty: client id (rõ) và client secret (ciphertext v1, AAD org:<id>:google_secret). */
  googleClientId: text('google_client_id'),
  googleClientSecret: text('google_client_secret'),
  /** Thành viên được tự thêm nguồn MCP của riêng mình. */
  allowMemberMcp: boolean('allow_member_mcp').notNull().default(false),
  /** Khoá Brave Search của công ty; ciphertext v1 (AAD org:<id>:brave). */
  braveKey: text('brave_key'),
  /** Khoá Tavily của công ty; ciphertext v1 (AAD org:<id>:tavily). */
  tavilyKey: text('tavily_key'),
  /** Thứ tự và bật/tắt từng nguồn tìm kiếm web; null là mặc định (cả bốn, bật). */
  searchChain: jsonb('search_chain').$type<Array<{ source: SearchSource; enabled: boolean }>>(),
  /** Lỗi gần nhất của mỗi nguồn tìm kiếm (không chứa khoá). */
  searchErrors: jsonb('search_errors').$type<Record<string, { at: string; message: string }>>().notNull().default({}),
})

export const member = pgTable('member', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organization.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export const invitation = pgTable('invitation', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organization.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  role: text('role'),
  status: text('status').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  inviterId: text('inviter_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  /** SHA-256 của mã trong liên kết mời (N1); lời mời không có mã thì chỉ dùng được khi đăng ký mở. */
  tokenHash: text('token_hash').unique(),
})

/** Passkey (WebAuthn) của Better Auth; chỉ hệ thống đọc ghi. */
export const passkey = pgTable('passkey', {
  id: text('id').primaryKey(),
  name: text('name'),
  publicKey: text('public_key').notNull(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  credentialID: text('credential_id').notNull(),
  counter: integer('counter').notNull(),
  deviceType: text('device_type').notNull(),
  backedUp: boolean('backed_up').notNull(),
  transports: text('transports'),
  createdAt: ts('created_at'),
  aaguid: text('aaguid'),
})

/** Liên kết nhận quyền chủ của bản tự cài (N1); chỉ hệ thống đọc ghi. */
export const ownerClaim = pgTable('owner_claim', {
  tokenHash: text('token_hash').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
  usedBy: text('used_by').references(() => user.id, { onDelete: 'set null' }),
})

/** Lịch sử sao lưu của cả máy chủ (N1); chỉ hệ thống đọc ghi. */
export const backupRun = pgTable('backup_run', {
  id: text('id').primaryKey(),
  startedAt: ts('started_at').notNull(),
  finishedAt: ts('finished_at'),
  status: text('status').$type<'running' | 'ok' | 'failed'>().notNull(),
  bytes: bigint('bytes', { mode: 'number' }),
  destination: text('destination').$type<'local' | 'local+s3'>(),
  errorCode: text('error_code'),
  manifestSha256: text('manifest_sha256'),
})
